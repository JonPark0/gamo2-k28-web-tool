/**
 * Nuvoton NuMicro ISP USB HID Protocol (Gamo2 K28 / Audio Game Update V1.1)
 *
 * Verified against UpdateV1.1.exe (Nuvoton ISP AP v1.46):
 * - USB HID VID: 0x7545, PID: 0x1020
 * - 64-byte HID Input/Output reports (Report ID 0x00)
 * - Packet format:
 *   - bytes [0..3]  (LE32): Command ID (0x00000000 for continuation packets)
 *   - bytes [4..7]  (LE32): Packet Number (g_packno)
 *   - bytes [8..63] (56B) : Payload
 * - Response format:
 *   - bytes [0..1]  (LE16): 16-bit byte sum checksum of the sent 64-byte packet
 *   - bytes [4..7]  (LE32): Echoed packet number (sent packno + 1)
 *   - bytes [8..63] (56B) : Response payload
 */

export const K28_ISP_VID = 0x7545;
export const K28_ISP_PID = 0x1020;
export const NUVOTON_DEFAULT_VID = 0x0416;
export const NUVOTON_DEFAULT_PID = 0x3f00;

export const PACKET_SIZE = 64;
export const FIRST_FLASH_DATA_LEN = 48;
export const NEXT_FLASH_DATA_LEN = 56;

export const ISP_CMD = Object.freeze({
  UPDATE_APROM: 0xa0,
  UPDATE_CONFIG: 0xa1, // Intentionally unused in UI to prevent chip lock/brick
  READ_CONFIG: 0xa2,
  ERASE_ALL: 0xa3,
  SYNC_PACKNO: 0xa4,
  GET_FWVER: 0xa6,
  RUN_APROM: 0xab,
  RUN_LDROM: 0xac,
  RESET: 0xad,
  CONNECT: 0xae,
  GET_DEVICEID: 0xb1,
  UPDATE_DATAFLASH: 0xc3,
});

/**
 * Compute 16-bit unsigned byte sum checksum over a 64-byte packet.
 * @param {Uint8Array} packet
 * @returns {number}
 */
export function calcChecksum(packet) {
  let sum = 0;
  for (let i = 0; i < packet.length; i++) {
    sum = (sum + packet[i]) & 0xffff;
  }
  return sum;
}

/**
 * Build a 64-byte Nuvoton ISP command packet.
 * @param {number} cmd
 * @param {number} packno
 * @param {Uint8Array} [payload]
 * @returns {Uint8Array}
 */
export function buildPacket(cmd, packno, payload = null) {
  const buf = new Uint8Array(PACKET_SIZE);
  const view = new DataView(buf.buffer);
  view.setUint32(0, cmd >>> 0, true);
  view.setUint32(4, packno >>> 0, true);
  if (payload && payload.length > 0) {
    if (payload.length > PACKET_SIZE - 8) {
      throw new RangeError(`Payload too large: ${payload.length} > ${PACKET_SIZE - 8}`);
    }
    buf.set(payload, 8);
  }
  return buf;
}

/**
 * Verify a 64-byte ISP response against expected checksum and packet number.
 * @param {Uint8Array} response
 * @param {number} expectedChecksum
 * @param {number} expectedPackno
 * @returns {{ ok: boolean, checksum: number, packno: number, reason?: string }}
 */
export function verifyResponse(response, expectedChecksum, expectedPackno) {
  if (!response || response.length < 8) {
    return { ok: false, checksum: 0, packno: 0, reason: 'Response shorter than 8 bytes' };
  }
  const view = new DataView(response.buffer, response.byteOffset, response.byteLength);
  const checksum = view.getUint16(0, true);
  const packno = view.getUint32(4, true);

  if (checksum !== (expectedChecksum & 0xffff)) {
    return {
      ok: false,
      checksum,
      packno,
      reason: `Checksum mismatch: expected 0x${expectedChecksum.toString(16)}, got 0x${checksum.toString(16)}`,
    };
  }
  if (packno !== (expectedPackno >>> 0)) {
    return {
      ok: false,
      checksum,
      packno,
      reason: `Packet number mismatch: expected ${expectedPackno}, got ${packno}`,
    };
  }
  return { ok: true, checksum, packno };
}

/**
 * Build the sequence of 64-byte HID packets for CMD_UPDATE_APROM or CMD_UPDATE_DATAFLASH.
 * @param {number} cmd - ISP_CMD.UPDATE_APROM or ISP_CMD.UPDATE_DATAFLASH
 * @param {number} startAddress - Target flash address
 * @param {Uint8Array} data - Binary payload
 * @param {number} initialPackno - Starting packet number
 * @returns {{ packets: Uint8Array[], nextPackno: number }}
 */
export function buildFlashPackets(cmd, startAddress, data, initialPackno) {
  if (!(data instanceof Uint8Array) || data.length === 0) {
    throw new Error('Flash data must be a non-empty Uint8Array');
  }
  const packets = [];
  let packno = initialPackno >>> 0;

  // First packet: [cmd][packno][startAddress][totalSize][first <=48 bytes]
  const firstBuf = new Uint8Array(PACKET_SIZE);
  const firstView = new DataView(firstBuf.buffer);
  firstView.setUint32(0, cmd >>> 0, true);
  firstView.setUint32(4, packno, true);
  firstView.setUint32(8, startAddress >>> 0, true);
  firstView.setUint32(12, data.length >>> 0, true);

  const firstChunkLen = Math.min(FIRST_FLASH_DATA_LEN, data.length);
  firstBuf.set(data.subarray(0, firstChunkLen), 16);
  packets.push(firstBuf);
  packno = (packno + 2) >>> 0;

  // Subsequent packets: [0x00000000][packno][next <=56 bytes]
  let offset = firstChunkLen;
  while (offset < data.length) {
    const chunkLen = Math.min(NEXT_FLASH_DATA_LEN, data.length - offset);
    const pkt = buildPacket(0x00000000, packno, data.subarray(offset, offset + chunkLen));
    packets.push(pkt);
    offset += chunkLen;
    packno = (packno + 2) >>> 0;
  }

  return { packets, nextPackno: packno };
}

/**
 * Validate an ARM Cortex-M firmware image before flashing to APROM 0x00000000.
 * @param {Uint8Array} data
 * @param {number} [maxFlashBytes]
 * @returns {{ valid: boolean, initialSp: number, resetVector: number, warnings: string[], errors: string[] }}
 */
export function validateCortexMFirmware(data, maxFlashBytes = 128 * 1024) {
  const errors = [];
  const warnings = [];
  if (!data || data.length < 64) {
    return { valid: false, initialSp: 0, resetVector: 0, warnings, errors: ['파일 크기가 너무 작습니다 (최소 64바이트 필요).'] };
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const initialSp = view.getUint32(0, true);
  const resetVector = view.getUint32(4, true);

  if (initialSp < 0x20000000 || initialSp > 0x20080000) {
    errors.push(`유효하지 않은 Initial SP (0x${initialSp.toString(16)}). ARM Cortex-M 펌웨어가 아닙니다.`);
  }
  if ((resetVector & 1) === 0 || resetVector >= data.length) {
    errors.push(`유효하지 않은 Reset Vector (0x${resetVector.toString(16)}).`);
  }
  if (data.length > maxFlashBytes) {
    errors.push(`펌웨어 크기(${data.length}B)가 칩 Flash 용량(${maxFlashBytes}B)을 초과합니다.`);
  }
  if (data.length % 4 !== 0) {
    warnings.push('파일 크기가 4바이트 배수가 아닙니다.');
  }

  return { valid: errors.length === 0, initialSp, resetVector, warnings, errors };
}

/**
 * WebHID Transport wrapper for a browser HIDDevice.
 */
export class WebHidTransport {
  /**
   * @param {HIDDevice} device
   */
  constructor(device) {
    this.device = device;
    this._waiters = [];
    this._queue = [];
    this._onInputReport = (event) => {
      const bytes = new Uint8Array(
        event.data.buffer,
        event.data.byteOffset,
        event.data.byteLength
      );
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      const waiter = this._waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(copy);
      } else {
        this._queue.push(copy);
        if (this._queue.length > 32) this._queue.shift();
      }
    };
  }

  async open() {
    this._queue.length = 0;
    if (!this.device.opened) {
      await this.device.open();
    }
    this.device.addEventListener('inputreport', this._onInputReport);
  }

  async close() {
    this.device.removeEventListener('inputreport', this._onInputReport);
    this._queue.length = 0;
    while (this._waiters.length > 0) {
      const w = this._waiters.shift();
      clearTimeout(w.timer);
      w.reject(new Error('HID transport closed'));
    }
    if (this.device.opened) {
      await this.device.close();
    }
  }

  /**
   * @param {Uint8Array} packet64
   */
  async write(packet64) {
    await this.device.sendReport(0x00, packet64);
  }

  /**
   * @param {number} timeoutMs
   * @returns {Promise<Uint8Array>}
   */
  read(timeoutMs = 2000) {
    if (this._queue.length > 0) {
      return Promise.resolve(this._queue.shift());
    }
    return new Promise((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this._waiters.indexOf(entry);
          if (idx !== -1) this._waiters.splice(idx, 1);
          reject(new Error(`HID 응답 시간 초과 (${timeoutMs}ms)`));
        }, timeoutMs),
      };
      this._waiters.push(entry);
    });
  }
}

/**
 * High-level Nuvoton ISP Client over WebHID (or any compatible transport).
 */
export class NuvotonIspClient {
  /**
   * @param {{ open(): Promise<void>, close(): Promise<void>, write(p: Uint8Array): Promise<void>, read(ms?: number): Promise<Uint8Array> }} transport
   * @param {(msg: string) => void} [logger]
   */
  constructor(transport, logger = () => {}) {
    this.transport = transport;
    this.log = logger;
    this.packno = 1;
    this.deviceInfo = null;
  }

  /**
   * Request a K28 ISP device via browser WebHID picker.
   * @param {boolean} [includeDefaultNuvoton]
   * @returns {Promise<HIDDevice>}
   */
  static async requestDevice(includeDefaultNuvoton = false) {
    if (typeof navigator === 'undefined' || !navigator.hid) {
      throw new Error('이 브라우저는 WebHID API를 지원하지 않습니다. Chrome 또는 Edge를 사용해 주세요.');
    }
    const filters = [{ vendorId: K28_ISP_VID, productId: K28_ISP_PID }];
    if (includeDefaultNuvoton) {
      filters.push({ vendorId: NUVOTON_DEFAULT_VID, productId: NUVOTON_DEFAULT_PID });
    }
    const devices = await navigator.hid.requestDevice({ filters });
    if (!devices || devices.length === 0) {
      throw new Error('선택된 ISP 장치가 없습니다.');
    }
    return devices[0];
  }

  /**
   * Wait for an HID input report whose packet number matches expectedRespPackno,
   * skipping stale/idle reports (0x00 or previous command's cached IN buffer)
   * just like UpdateV1.1.exe's ReadData loop.
   * @param {number} expectedCsum
   * @param {number} expectedRespPackno
   * @param {number} timeoutMs
   * @returns {Promise<Uint8Array>}
   */
  async _waitForResponse(expectedCsum, expectedRespPackno, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let lastReason = 'No response received';

    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`응답 시간 초과 (${timeoutMs}ms, 마지막 상태: ${lastReason})`);
      }

      const resp = await this.transport.read(remaining);
      if (!resp || resp.length < 8) {
        lastReason = 'Response shorter than 8 bytes';
        continue;
      }

      const view = new DataView(resp.buffer, resp.byteOffset, resp.byteLength);
      const respPackno = view.getUint32(4, true);

      // Skip idle/stale IN reports until the MCU updates the IN buffer with our packno
      if (respPackno !== (expectedRespPackno >>> 0)) {
        lastReason = `stale packno ${respPackno} (waiting for ${expectedRespPackno})`;
        continue;
      }

      const check = verifyResponse(resp, expectedCsum, expectedRespPackno);
      if (!check.ok) {
        throw new Error(check.reason);
      }
      return resp;
    }
  }

  /**
   * Send a command packet and wait for verified response.
   * @param {number} cmd
   * @param {Uint8Array | null} payload
   * @param {number} [timeoutMs]
   * @returns {Promise<Uint8Array>}
   */
  async sendCommand(cmd, payload = null, timeoutMs = 2000) {
    const sentPackno = this.packno;
    const pkt = buildPacket(cmd, sentPackno, payload);
    const expectedCsum = calcChecksum(pkt);
    const expectedRespPackno = (sentPackno + 1) >>> 0;

    const waitPromise = this._waitForResponse(expectedCsum, expectedRespPackno, timeoutMs);
    await this.transport.write(pkt);
    const resp = await waitPromise;

    this.packno = (sentPackno + 2) >>> 0;
    return resp;
  }

  /**
   * Connect to ISP bootloader and query FW version, Device ID, and Config0/1.
   * @param {Record<string, { name: string, ramKB: number, flashKB: number }>} [chipDb]
   */
  async connect(chipDb = {}) {
    await this.transport.open();
    this.packno = 1;

    // 1. Sync packet number
    this.log('ISP 부트로더 동기화 중 (CMD_SYNC_PACKNO)...');
    const syncPayload = new Uint8Array(4);
    new DataView(syncPayload.buffer).setUint32(0, this.packno, true);
    await this.sendCommand(ISP_CMD.SYNC_PACKNO, syncPayload, 2000);

    // 2. Get ISP FW version
    const fwResp = await this.sendCommand(ISP_CMD.GET_FWVER, null, 2000);
    const fwVerByte = fwResp[8];
    const fwVersion = `V${(fwVerByte >> 4) & 0xf}.${fwVerByte & 0xf}`;

    // 3. Get Device ID
    const idResp = await this.sendCommand(ISP_CMD.GET_DEVICEID, null, 2000);
    const deviceId = new DataView(idResp.buffer, idResp.byteOffset).getUint32(8, true);
    const deviceIdHex = `0x${deviceId.toString(16).padStart(8, '0')}`;

    // 4. Read CONFIG0 / CONFIG1
    const cfgResp = await this.sendCommand(ISP_CMD.READ_CONFIG, null, 2000);
    const cfgView = new DataView(cfgResp.buffer, cfgResp.byteOffset);
    const config0 = cfgView.getUint32(8, true);
    const config1 = cfgView.getUint32(12, true);

    const chip = chipDb[deviceIdHex.toLowerCase()] || null;
    this.deviceInfo = {
      fwVersion,
      fwVerByte,
      deviceId,
      deviceIdHex,
      config0,
      config1,
      chipLocked: (config0 & 0x02) === 0,
      dataFlashEnabled: (config0 & 0x01) === 0,
      dataFlashBase: config1,
      chip,
    };

    this.log(
      `연결 완료: ${chip ? chip.name : 'Unknown MCU'} (ID: ${deviceIdHex}, ISP ${fwVersion}, ` +
        `CFG0=0x${config0.toString(16).padStart(8, '0')}, CFG1=0x${config1.toString(16).padStart(8, '0')})`
    );
    return this.deviceInfo;
  }

  /**
   * Flash a binary buffer to APROM or DataFlash.
   * @param {{ cmd: number, startAddress: number, data: Uint8Array, onProgress?: (pct: number, sent: number, total: number) => void }} opts
   */
  async flashMemory({ cmd, startAddress, data, onProgress = () => {} }) {
    // Re-sync packet number before starting a write sequence (matches UpdateV1.1.exe)
    const syncPayload = new Uint8Array(4);
    new DataView(syncPayload.buffer).setUint32(0, this.packno, true);
    await this.sendCommand(ISP_CMD.SYNC_PACKNO, syncPayload, 2000);

    const { packets } = buildFlashPackets(cmd, startAddress, data, this.packno);
    const total = packets.length;

    for (let i = 0; i < total; i++) {
      const pkt = packets[i];
      const view = new DataView(pkt.buffer, pkt.byteOffset);
      const sentPackno = view.getUint32(4, true);
      const expectedCsum = calcChecksum(pkt);
      const expectedRespPackno = (sentPackno + 1) >>> 0;

      // First packet triggers flash page erase in LDROM, so allow longer timeout (10s)
      const timeoutMs = i === 0 ? 10000 : 3000;
      const waitPromise = this._waitForResponse(expectedCsum, expectedRespPackno, timeoutMs);
      await this.transport.write(pkt);
      try {
        await waitPromise;
      } catch (err) {
        throw new Error(`플래싱 오류 (패킷 ${i + 1}/${total}): ${err.message}`);
      }
      this.packno = (sentPackno + 2) >>> 0;

      const pct = Math.min(100, Math.round(((i + 1) / total) * 100));
      onProgress(pct, i + 1, total);
    }
  }

  /**
   * Flash APROM firmware.
   * @param {Uint8Array} firmwareBytes
   * @param {number} [startAddress]
   * @param {(pct: number, sent: number, total: number) => void} [onProgress]
   */
  async updateAprom(firmwareBytes, startAddress = 0x00000000, onProgress = () => {}) {
    this.log(`APROM 쓰기 시작: 주소 0x${startAddress.toString(16).padStart(8, '0')}, 크기 ${firmwareBytes.length}B`);
    await this.flashMemory({
      cmd: ISP_CMD.UPDATE_APROM,
      startAddress,
      data: firmwareBytes,
      onProgress,
    });
    this.log('APROM 쓰기 완료!');
  }

  /**
   * Flash DataFlash region.
   * @param {Uint8Array} dataBytes
   * @param {number} startAddress
   * @param {(pct: number, sent: number, total: number) => void} [onProgress]
   */
  async updateDataFlash(dataBytes, startAddress, onProgress = () => {}) {
    this.log(`DataFlash 쓰기 시작: 주소 0x${startAddress.toString(16).padStart(8, '0')}, 크기 ${dataBytes.length}B`);
    await this.flashMemory({
      cmd: ISP_CMD.UPDATE_DATAFLASH,
      startAddress,
      data: dataBytes,
      onProgress,
    });
    this.log('DataFlash 쓰기 완료!');
  }

  /**
   * Reboot MCU from LDROM back into APROM (normal operating mode).
   */
  async runAprom() {
    this.log('APROM 재부팅 명령 전송 (CMD_RUN_APROM)...');
    const pkt = buildPacket(ISP_CMD.RUN_APROM, this.packno);
    await this.transport.write(pkt);
    this.packno = (this.packno + 2) >>> 0;
  }

  async disconnect() {
    await this.transport.close();
    this.deviceInfo = null;
  }
}
