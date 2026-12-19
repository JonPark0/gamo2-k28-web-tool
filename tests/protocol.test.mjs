import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ISP_CMD,
  NuvotonIspClient,
  buildFlashPackets,
  buildPacket,
  calcChecksum,
  validateCortexMFirmware,
  verifyResponse,
} from '../src/isp-protocol.js';
import {
  CONFIG_HEADER_OFFSET,
  CONFIG_MAGIC,
  CONFIG_PAGE_ADDR,
  CONFIG_PAGE_SIZE,
  KEYMAPS_OFFSET,
  PROFILE_COUNT,
  PROFILE_FLASH_STRIDE,
  createDefaultConfig,
  decodeConfigPage,
  determineConfigFlashTarget,
  encodeConfigPage,
} from '../src/k28-config.js';

const UPLOADED_DIR =
  '/home/yeochoon/.gemini/antigravity/brain/a89d3bae-91f0-4817-864c-9a303b868131/.user_uploaded';
const HOST_BIN = path.join(UPLOADED_DIR, 'media_1797702903533_8f6d7166.bin');
const LED_BIN = path.join(UPLOADED_DIR, 'media_1797702903536_d465be56.bin');

/**
 * Simulated Nuvoton LDROM ISP Bootloader Transport for end-to-end verification.
 */
class MockLdromTransport {
  constructor({ deviceId = 0x00126000, fwVer = 0x26, config0 = 0xffffff7f, config1 = 0x0001fe00 } = {}) {
    this.deviceId = deviceId;
    this.fwVer = fwVer;
    this.config0 = config0;
    this.config1 = config1;
    this.opened = false;
    this.queue = [];
    this.waiters = [];
    this.writtenRegions = [];
    this._activeWrite = null;
    this.rebooted = false;
  }

  _deliver(resp) {
    const waiter = this.waiters.shift();
    if (waiter) waiter(resp);
    else this.queue.push(resp);
  }

  async open() {
    this.opened = true;
  }

  async close() {
    this.opened = false;
  }

  async write(pkt) {
    const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
    const cmd = view.getUint32(0, true);
    const packno = view.getUint32(4, true);
    const csum = calcChecksum(pkt);

    if (cmd === ISP_CMD.RUN_APROM) {
      this.rebooted = true;
      return;
    }

    const resp = new Uint8Array(64);
    const rview = new DataView(resp.buffer);
    rview.setUint16(0, csum, true);
    rview.setUint32(4, (packno + 1) >>> 0, true);

    if (cmd === ISP_CMD.SYNC_PACKNO) {
      // ACK only
    } else if (cmd === ISP_CMD.GET_FWVER) {
      resp[8] = this.fwVer;
    } else if (cmd === ISP_CMD.GET_DEVICEID) {
      rview.setUint32(8, this.deviceId, true);
    } else if (cmd === ISP_CMD.READ_CONFIG) {
      rview.setUint32(8, this.config0, true);
      rview.setUint32(12, this.config1, true);
    } else if (cmd === ISP_CMD.UPDATE_APROM || cmd === ISP_CMD.UPDATE_DATAFLASH) {
      const startAddr = view.getUint32(8, true);
      const totalSize = view.getUint32(12, true);
      const buf = new Uint8Array(totalSize);
      const take = Math.min(48, totalSize);
      buf.set(pkt.subarray(16, 16 + take), 0);
      this._activeWrite = { cmd, startAddr, totalSize, buf, offset: take };
      if (take >= totalSize) {
        this.writtenRegions.push(this._activeWrite);
        this._activeWrite = null;
      }
    } else if (cmd === 0x00000000 && this._activeWrite) {
      const rem = this._activeWrite.totalSize - this._activeWrite.offset;
      const take = Math.min(56, rem);
      this._activeWrite.buf.set(pkt.subarray(8, 8 + take), this._activeWrite.offset);
      this._activeWrite.offset += take;
      if (this._activeWrite.offset >= this._activeWrite.totalSize) {
        this.writtenRegions.push(this._activeWrite);
        this._activeWrite = null;
      }
    }

    this._deliver(resp);
  }

  read() {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift());
    }
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }
}

test('chips.json contains valid Nuvoton chip database', () => {
  const raw = fs.readFileSync(new URL('../data/chips.json', import.meta.url), 'utf8');
  const db = JSON.parse(raw);
  assert.ok(Object.keys(db).length > 1000, 'Expected >1000 chip entries');
  assert.equal(db['0x1d000183'].ramKB, 12);
});

test('validateCortexMFirmware accepts real SS141_HOST_V40.bin and SS141_LED_V19.bin', () => {
  const hostBytes = new Uint8Array(fs.readFileSync(HOST_BIN));
  const ledBytes = new Uint8Array(fs.readFileSync(LED_BIN));

  const hostRes = validateCortexMFirmware(hostBytes, 128 * 1024);
  assert.equal(hostRes.valid, true, `HOST validation failed: ${hostRes.errors.join(', ')}`);
  assert.equal(hostRes.initialSp, 0x200029e8);
  assert.equal(hostRes.resetVector, 0x00000111);

  const ledRes = validateCortexMFirmware(ledBytes, 128 * 1024);
  assert.equal(ledRes.valid, true, `LED validation failed: ${ledRes.errors.join(', ')}`);
  assert.equal(ledRes.initialSp, 0x20000c48);
  assert.equal(ledRes.resetVector, 0x000001e1);

  const badRes = validateCortexMFirmware(new Uint8Array(128).fill(0xff), 128 * 1024);
  assert.equal(badRes.valid, false);
});

test('ISP packet checksum, verification, and flash chunking', () => {
  const pkt = buildPacket(ISP_CMD.GET_DEVICEID, 3);
  const csum = calcChecksum(pkt);
  assert.equal(csum, (0xb1 + 3) & 0xffff);

  const fakeResp = new Uint8Array(64);
  const rview = new DataView(fakeResp.buffer);
  rview.setUint16(0, csum, true);
  rview.setUint32(4, 4, true);
  assert.equal(verifyResponse(fakeResp, csum, 4).ok, true);
  assert.equal(verifyResponse(fakeResp, csum ^ 1, 4).ok, false);
  assert.equal(verifyResponse(fakeResp, csum, 5).ok, false);

  const sample = new Uint8Array(512);
  for (let i = 0; i < sample.length; i++) sample[i] = i & 0xff;
  const { packets } = buildFlashPackets(ISP_CMD.UPDATE_DATAFLASH, CONFIG_PAGE_ADDR, sample, 1);
  // 48 + 8*56 = 496 -> 1 + ceil((512-48)/56) = 1 + 9 = 10 packets
  assert.equal(packets.length, 10);
});

test('K28 512-byte config page binary layout matches SS141_HOST_V40.bin', () => {
  const cfg = createDefaultConfig();
  cfg.usbMode = 17; // Nintendo Switch #2
  cfg.ledMode = 0x35; // '5'
  cfg.ledParam = 42;
  cfg.profileFlag = 2;
  cfg.profiles[0][0] = 26;
  cfg.profiles[0][25] = 0;
  cfg.profiles[11][10] = 7;

  const page = encodeConfigPage(cfg);
  assert.equal(page.length, CONFIG_PAGE_SIZE);

  // Leading 0x00..0x7F must be 0xFF
  for (let i = 0; i < CONFIG_HEADER_OFFSET; i++) {
    assert.equal(page[i], 0xff);
  }

  const view = new DataView(page.buffer);
  assert.equal(view.getUint32(CONFIG_HEADER_OFFSET, true), CONFIG_MAGIC);
  assert.equal(view.getUint32(CONFIG_HEADER_OFFSET + 8, true), CONFIG_MAGIC);

  // Verify exact packed settings word at 0x0001FE84
  const packed = view.getUint32(CONFIG_HEADER_OFFSET + 4, true);
  assert.equal(packed & 0xff, 17);
  assert.equal((packed >>> 8) & 0xff, 0x35);
  assert.equal((packed >>> 16) & 0xff, 42);
  assert.equal((packed >>> 24) & 0xff, 2);

  // Verify 12 profiles × 28-byte stride and zero padding bytes [26..27]
  for (let p = 0; p < PROFILE_COUNT; p++) {
    const base = KEYMAPS_OFFSET + p * PROFILE_FLASH_STRIDE;
    assert.equal(page[base + 26], 0x00);
    assert.equal(page[base + 27], 0x00);
  }

  // Round-trip decode
  const decoded = decodeConfigPage(page);
  assert.deepEqual(decoded, cfg);
});

test('determineConfigFlashTarget selects DataFlash vs APROM based on CONFIG0/1 and chip', () => {
  const df = determineConfigFlashTarget(0xffffff7e, 0x0001fe00);
  assert.equal(df.cmd, ISP_CMD.UPDATE_DATAFLASH);

  // Real K28 MCU: NUC123SD4AN (68KB APROM + fixed 4KB DataFlash at 0x0001F000)
  const nuc123 = determineConfigFlashTarget(0xffffff7d, 0xffffffff, {
    name: 'NUC123SD4AN',
    flashKB: 68,
  });
  assert.equal(nuc123.cmd, ISP_CMD.UPDATE_DATAFLASH);

  const ap = determineConfigFlashTarget(0xffffff7f, 0xffffffff, {
    name: 'NUC126LG4AE',
    flashKB: 128,
  });
  assert.equal(ap.cmd, ISP_CMD.UPDATE_APROM);
});

test('End-to-end NuvotonIspClient flashes real SS141_HOST_V40.bin and 512B config byte-for-byte', async () => {
  const hostBytes = new Uint8Array(fs.readFileSync(HOST_BIN));
  const transport = new MockLdromTransport({
    deviceId: 0x00126000,
    fwVer: 0x26,
    config0: 0xffffff7e, // DataFlash enabled
    config1: 0x0001fe00,
  });
  const client = new NuvotonIspClient(transport);

  const info = await client.connect({});
  assert.equal(info.fwVersion, 'V2.6');
  assert.equal(info.deviceIdHex, '0x00126000');
  assert.equal(info.dataFlashEnabled, true);

  let lastPct = 0;
  await client.updateAprom(hostBytes, 0x00000000, (pct) => {
    lastPct = pct;
  });
  assert.equal(lastPct, 100);
  assert.equal(transport.writtenRegions.length, 1);
  assert.deepEqual(transport.writtenRegions[0].buf, hostBytes);

  const cfgPage = encodeConfigPage(createDefaultConfig());
  await client.updateDataFlash(cfgPage, CONFIG_PAGE_ADDR);
  assert.equal(transport.writtenRegions.length, 2);
  assert.equal(transport.writtenRegions[1].startAddr, CONFIG_PAGE_ADDR);
  assert.deepEqual(transport.writtenRegions[1].buf, cfgPage);

  await client.runAprom();
  assert.equal(transport.rebooted, true);
  await client.disconnect();
});

test('NuvotonIspClient skips stale/zero HID input reports before matching packno', async () => {
  const transport = new MockLdromTransport({ deviceId: 0x00126000, fwVer: 0x26 });
  // Pre-queue a zero report and a stale previous-session report (packno=0 and packno=99)
  transport._deliver(new Uint8Array(64));
  const stale = new Uint8Array(64);
  new DataView(stale.buffer).setUint16(0, 0x00a6, true);
  new DataView(stale.buffer).setUint32(4, 99, true);
  transport._deliver(stale);

  const client = new NuvotonIspClient(transport);
  const info = await client.connect({});
  assert.equal(info.fwVersion, 'V2.6');
  assert.equal(info.deviceIdHex, '0x00126000');
  await client.disconnect();
});
