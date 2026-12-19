/**
 * Gamo2 K28 Persistent Flash Config Encoder / Decoder
 *
 * Reverse-engineered from SS141_HOST_V40.bin (0x56d0..0x61a4, 0x62a8..0x73a8):
 * - Flash page address: 0x0001FE00 .. 0x0001FFFF (512 bytes, last page of 128KB Flash)
 * - Header starts at offset 0x80 (0x0001FE80):
 *   - 0x0001FE80 (LE32): Magic #1 = 0x12345678
 *   - 0x0001FE84 (LE32): Packed settings word:
 *       - bits [ 7: 0]: usbMode     (0..23)      -> RAM 0x200011a8
 *       - bits [15: 8]: ledMode     (0x31..0x37) -> RAM 0x200011e7 (ASCII '1'..'7')
 *       - bits [23:16]: ledParam    (0..99)      -> RAM 0x200011a3
 *       - bits [31:24]: profileFlag (0..2)       -> RAM 0x20001070
 *   - 0x0001FE88 (LE32): Magic #2 = 0x12345678
 *   - 0x0001FE8C .. 0x0001FFDB (336 bytes):
 *       12 custom keymap profiles × 28 bytes (7 LE32 words) each:
 *       - bytes [0..25] (26B): remapped logical key index (0 = unmapped, 1..26 = key #1..#26)
 *       - bytes [26..27] (2B): 0x00, 0x00 padding
 */

import { ISP_CMD } from './isp-protocol.js';

export const CONFIG_PAGE_ADDR = 0x0001fe00;
export const CONFIG_PAGE_SIZE = 512;
export const CONFIG_HEADER_OFFSET = 0x80; // 0x0001FE80
export const CONFIG_MAGIC = 0x12345678;

export const PROFILE_COUNT = 12;
export const KEYS_PER_PROFILE = 26;
export const PROFILE_FLASH_STRIDE = 28; // 7 x 32-bit words
export const KEYMAPS_OFFSET = CONFIG_HEADER_OFFSET + 12; // 0x8C -> 0x0001FE8C

/**
 * USB Modes (0..23) verified from SS141_HOST_V40.bin mode dispatch (0x0f98, 0xc63c).
 */
export const USB_MODES = Object.freeze([
  // 0..11: PS4 / PC Gamepad (12 presets)
  ...Array.from({ length: 12 }, (_, i) => ({
    id: i,
    group: 'PS4 / PC Gamepad',
    label: `PS4 / PC 게임패드 프리셋 #${i + 1}`,
    vidPid: '054C:05C5 / 0E8F:0208',
  })),
  // 12..13: PC Keyboard (2 presets)
  { id: 12, group: 'PC Keyboard', label: 'PC 키보드 모드 A (25KRO)', vidPid: '11C0:5500' },
  { id: 13, group: 'PC Keyboard', label: 'PC 키보드 모드 B (25KRO)', vidPid: '11C0:5500' },
  // 14..15: Xbox One (2 presets)
  { id: 14, group: 'Xbox One', label: 'Xbox One 모드 A', vidPid: '24C6:543A' },
  { id: 15, group: 'Xbox One', label: 'Xbox One 모드 B', vidPid: '24C6:543A' },
  // 16..21: Nintendo Switch (6 presets)
  ...Array.from({ length: 6 }, (_, i) => ({
    id: 16 + i,
    group: 'Nintendo Switch',
    label: `Nintendo Switch 프리셋 #${i + 1}`,
    vidPid: '057E:2009',
  })),
  // 22..23: PS3 (2 presets)
  { id: 22, group: 'PS3', label: 'PS3 모드 A (DualShock 3)', vidPid: '054C:0268' },
  { id: 23, group: 'PS3', label: 'PS3 모드 B (DualShock 3)', vidPid: '054C:0268' },
]);

export const LED_MODES = Object.freeze([
  { code: 0x31, label: '모드 1 (0x31)' },
  { code: 0x32, label: '모드 2 (0x32)' },
  { code: 0x33, label: '모드 3 (0x33)' },
  { code: 0x34, label: '모드 4 (0x34)' },
  { code: 0x35, label: '모드 5 (0x35)' },
  { code: 0x36, label: '모드 6 (0x36)' },
  { code: 0x37, label: '모드 7 (0x37)' },
]);

/**
 * Logical key/button actions (0..26) matching Gamo2 K28 official ps4_key_sort.png & SS141_HOST_V40.bin.
 */
export const LOGICAL_KEYS = Object.freeze([
  { id: 0, short: 'OFF', name: '비활성 (Null)', category: 'none' },
  // D-Pad (1..4)
  { id: 1, short: '↑', name: 'D-Pad Up (↑)', category: 'dpad' },
  { id: 2, short: '↓', name: 'D-Pad Down (↓)', category: 'dpad' },
  { id: 3, short: '←', name: 'D-Pad Left (←)', category: 'dpad' },
  { id: 4, short: '→', name: 'D-Pad Right (→)', category: 'dpad' },
  // Face buttons (5..8)
  { id: 5, short: '×', name: 'Cross / B (×)', category: 'face' },
  { id: 6, short: '○', name: 'Circle / A (○)', category: 'face' },
  { id: 7, short: '△', name: 'Triangle / X (△)', category: 'face' },
  { id: 8, short: '□', name: 'Square / Y (□)', category: 'face' },
  // Shoulders & Triggers (9..14)
  { id: 9, short: 'L1', name: 'L1 / LB', category: 'shoulder' },
  { id: 10, short: 'R1', name: 'R1 / RB', category: 'shoulder' },
  { id: 11, short: 'L2', name: 'L2 / LT', category: 'shoulder' },
  { id: 12, short: 'R2', name: 'R2 / RT', category: 'shoulder' },
  { id: 13, short: 'L3', name: 'L3 (LS Click)', category: 'shoulder' },
  { id: 14, short: 'R3', name: 'R3 (RS Click)', category: 'shoulder' },
  // System buttons (15..18)
  { id: 15, short: 'SH', name: 'Share / Select (−)', category: 'system' },
  { id: 16, short: 'PD', name: 'Touchpad / Capture', category: 'system' },
  { id: 17, short: 'OP', name: 'Options / Start (+)', category: 'system' },
  { id: 18, short: 'PS', name: 'PS / Home / Guide', category: 'system' },
  // Analog Sticks (19..26)
  { id: 19, short: 'LS↑', name: 'L-Stick Up', category: 'stick' },
  { id: 20, short: 'LS↓', name: 'L-Stick Down', category: 'stick' },
  { id: 21, short: 'LS←', name: 'L-Stick Left', category: 'stick' },
  { id: 22, short: 'LS→', name: 'L-Stick Right', category: 'stick' },
  { id: 23, short: 'RS↑', name: 'R-Stick Up', category: 'stick' },
  { id: 24, short: 'RS↓', name: 'R-Stick Down', category: 'stick' },
  { id: 25, short: 'RS←', name: 'R-Stick Left', category: 'stick' },
  { id: 26, short: 'RS→', name: 'R-Stick Right', category: 'stick' },
]);

/**
 * Exact physical 28-key Gamo2 K28 layout (12-column × 4-row grid) matching gamo2.com/en/product/k28/ layout.png:
 * - Row 1 (top):    B41(1u) + B42(3u) + [LED Screen cols 5..8, rows 1..3] + B43(3u) + B44(1u, FN)
 * - Row 2:          B31..B34(4×1u)    + [LED Screen]                      + B35..B38(4×1u)
 * - Row 3:          B21..B24(4×1u)    + [LED Screen]                      + B25..B28(4×1u)
 * - Row 4 (bottom): B11..B13(3×1u)    + B14(3u) + B15(3u)                 + B16..B18(3×1u)
 *
 * B41 and B44 are fixed hardware FN/system keys (index: null); the remaining 26 keys map to profile indices 0..25.
 */
export const K28_PHYSICAL_LAYOUT = Object.freeze([
  // Top row (gridRow 1): 1u + 3u + [4u LED] + 3u + 1u = 12u
  { code: 'B41', col: 1, row: 1, span: 1, index: null, fixedLabel: 'FN' },
  { code: 'B42', col: 2, row: 1, span: 3, index: 0 },
  { code: 'B43', col: 9, row: 1, span: 3, index: 1 },
  { code: 'B44', col: 12, row: 1, span: 1, index: null, fixedLabel: 'FN' },
  // Second row (gridRow 2): 4×1u + [4u LED] + 4×1u = 12u
  { code: 'B31', col: 1, row: 2, span: 1, index: 2 },
  { code: 'B32', col: 2, row: 2, span: 1, index: 3 },
  { code: 'B33', col: 3, row: 2, span: 1, index: 4 },
  { code: 'B34', col: 4, row: 2, span: 1, index: 5 },
  { code: 'B35', col: 9, row: 2, span: 1, index: 6 },
  { code: 'B36', col: 10, row: 2, span: 1, index: 7 },
  { code: 'B37', col: 11, row: 2, span: 1, index: 8 },
  { code: 'B38', col: 12, row: 2, span: 1, index: 9 },
  // Third row (gridRow 3): 4×1u + [4u LED] + 4×1u = 12u
  { code: 'B21', col: 1, row: 3, span: 1, index: 10 },
  { code: 'B22', col: 2, row: 3, span: 1, index: 11 },
  { code: 'B23', col: 3, row: 3, span: 1, index: 12 },
  { code: 'B24', col: 4, row: 3, span: 1, index: 13 },
  { code: 'B25', col: 9, row: 3, span: 1, index: 14 },
  { code: 'B26', col: 10, row: 3, span: 1, index: 15 },
  { code: 'B27', col: 11, row: 3, span: 1, index: 16 },
  { code: 'B28', col: 12, row: 3, span: 1, index: 17 },
  // Bottom row (gridRow 4): 3×1u + 3u + 3u + 3×1u = 12u
  { code: 'B11', col: 1, row: 4, span: 1, index: 18 },
  { code: 'B12', col: 2, row: 4, span: 1, index: 19 },
  { code: 'B13', col: 3, row: 4, span: 1, index: 20 },
  { code: 'B14', col: 4, row: 4, span: 3, index: 21 },
  { code: 'B15', col: 7, row: 4, span: 3, index: 22 },
  { code: 'B16', col: 10, row: 4, span: 1, index: 23 },
  { code: 'B17', col: 11, row: 4, span: 1, index: 24 },
  { code: 'B18', col: 12, row: 4, span: 1, index: 25 },
]);

/**
 * Create a default K28 configuration (1:1 identity keymap across all 12 profiles).
 */
export function createDefaultConfig() {
  const identity = Array.from({ length: KEYS_PER_PROFILE }, (_, i) => i + 1);
  return {
    usbMode: 12, // PC Keyboard Mode A
    ledMode: 0x31, // '1'
    ledParam: 1, // 0..99
    profileFlag: 0, // 0..2
    profiles: Array.from({ length: PROFILE_COUNT }, () => [...identity]),
  };
}

/**
 * Validate a K28 configuration object.
 * @param {ReturnType<typeof createDefaultConfig>} cfg
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateConfig(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== 'object') {
    return { valid: false, errors: ['설정 객체가 비어 있습니다.'] };
  }
  if (!Number.isInteger(cfg.usbMode) || cfg.usbMode < 0 || cfg.usbMode > 23) {
    errors.push(`usbMode는 0~23 사이여야 합니다 (현재: ${cfg.usbMode}).`);
  }
  if (!Number.isInteger(cfg.ledMode) || cfg.ledMode < 0x31 || cfg.ledMode > 0x37) {
    errors.push(`ledMode는 0x31('1')~0x37('7') 사이여야 합니다 (현재: ${cfg.ledMode}).`);
  }
  if (!Number.isInteger(cfg.ledParam) || cfg.ledParam < 0 || cfg.ledParam > 99) {
    errors.push(`ledParam은 0~99 사이여야 합니다 (현재: ${cfg.ledParam}).`);
  }
  if (!Number.isInteger(cfg.profileFlag) || cfg.profileFlag < 0 || cfg.profileFlag > 2) {
    errors.push(`profileFlag는 0~2 사이여야 합니다 (현재: ${cfg.profileFlag}).`);
  }
  if (!Array.isArray(cfg.profiles) || cfg.profiles.length !== PROFILE_COUNT) {
    errors.push(`profiles는 정확히 ${PROFILE_COUNT}개 배열이어야 합니다.`);
  } else {
    cfg.profiles.forEach((prof, pIdx) => {
      if (!Array.isArray(prof) || prof.length !== KEYS_PER_PROFILE) {
        errors.push(`Profile #${pIdx + 1}은 ${KEYS_PER_PROFILE}개 키를 가져야 합니다.`);
      } else {
        prof.forEach((k, kIdx) => {
          if (!Number.isInteger(k) || k < 0 || k > KEYS_PER_PROFILE) {
            errors.push(`Profile #${pIdx + 1} Key #${kIdx + 1} 값(${k})이 0~${KEYS_PER_PROFILE} 범위를 벗어났습니다.`);
          }
        });
      }
    });
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Encode K28 config into the 512-byte Flash page (0x0001FE00..0x0001FFFF).
 * @param {ReturnType<typeof createDefaultConfig>} cfg
 * @returns {Uint8Array}
 */
export function encodeConfigPage(cfg) {
  const check = validateConfig(cfg);
  if (!check.valid) {
    throw new Error(`유효하지 않은 K28 설정: ${check.errors.join('; ')}`);
  }

  const page = new Uint8Array(CONFIG_PAGE_SIZE);
  page.fill(0xff); // Erased Flash default
  const view = new DataView(page.buffer);

  // 0x0001FE80: Magic #1
  view.setUint32(CONFIG_HEADER_OFFSET, CONFIG_MAGIC, true);

  // 0x0001FE84: Packed global settings
  const packed =
    ((cfg.profileFlag & 0xff) << 24) |
    ((cfg.ledParam & 0xff) << 16) |
    ((cfg.ledMode & 0xff) << 8) |
    (cfg.usbMode & 0xff);
  view.setUint32(CONFIG_HEADER_OFFSET + 4, packed >>> 0, true);

  // 0x0001FE88: Magic #2
  view.setUint32(CONFIG_HEADER_OFFSET + 8, CONFIG_MAGIC, true);

  // 0x0001FE8C..0x0001FFDB: 12 profiles × 28 bytes (26 key bytes + 2 zero bytes)
  for (let p = 0; p < PROFILE_COUNT; p++) {
    const base = KEYMAPS_OFFSET + p * PROFILE_FLASH_STRIDE;
    const prof = cfg.profiles[p];
    for (let k = 0; k < KEYS_PER_PROFILE; k++) {
      page[base + k] = prof[k] & 0xff;
    }
    page[base + 26] = 0x00;
    page[base + 27] = 0x00;
  }

  return page;
}

/**
 * Decode a 512-byte Flash page (0x0001FE00..0x0001FFFF) back into a K28 config object.
 * @param {Uint8Array} page
 */
export function decodeConfigPage(page) {
  if (!(page instanceof Uint8Array) || page.length !== CONFIG_PAGE_SIZE) {
    throw new Error(`설정 페이지는 정확히 ${CONFIG_PAGE_SIZE}바이트여야 합니다.`);
  }
  const view = new DataView(page.buffer, page.byteOffset, page.byteLength);
  const magic1 = view.getUint32(CONFIG_HEADER_OFFSET, true);
  const magic2 = view.getUint32(CONFIG_HEADER_OFFSET + 8, true);

  if (magic1 !== CONFIG_MAGIC || magic2 !== CONFIG_MAGIC) {
    throw new Error(
      `매직넘버 불일치: 0x${magic1.toString(16)} / 0x${magic2.toString(16)} (기대값 0x12345678)`
    );
  }

  const packed = view.getUint32(CONFIG_HEADER_OFFSET + 4, true);
  const usbMode = packed & 0xff;
  const ledMode = (packed >>> 8) & 0xff;
  const ledParam = (packed >>> 16) & 0xff;
  const profileFlag = (packed >>> 24) & 0xff;

  const profiles = [];
  for (let p = 0; p < PROFILE_COUNT; p++) {
    const base = KEYMAPS_OFFSET + p * PROFILE_FLASH_STRIDE;
    const prof = [];
    for (let k = 0; k < KEYS_PER_PROFILE; k++) {
      const val = page[base + k];
      prof.push(val > KEYS_PER_PROFILE ? 0 : val);
    }
    profiles.push(prof);
  }

  return { usbMode, ledMode, ledParam, profileFlag, profiles };
}

/**
 * Determine whether 0x0001FE00 should be flashed via CMD_UPDATE_DATAFLASH or CMD_UPDATE_APROM
 * based on the connected MCU's CONFIG0 / CONFIG1 registers and chip Flash size.
 *
 * Note: NUC123SD4AN (ID 0x00012315, 68KB APROM) has a FIXED 4KB DataFlash at
 * 0x0001F000..0x0001FFFF even when CFG0 bit0=1 and CFG1=0xFFFFFFFF.
 *
 * @param {number} config0
 * @param {number} config1
 * @param {{ name?: string, flashKB?: number } | null} [chip]
 * @returns {{ cmd: number, cmdName: string, startAddress: number }}
 */
export function determineConfigFlashTarget(config0, config1, chip = null) {
  const dataFlashEnabled = (config0 & 0x01) === 0;
  const apromBytes = chip && chip.flashKB ? Math.floor(chip.flashKB * 1024) : 0;
  const isFixedDataFlashMcu =
    (chip && typeof chip.name === 'string' && chip.name.toUpperCase().startsWith('NUC123')) ||
    (apromBytes > 0 && CONFIG_PAGE_ADDR >= apromBytes);

  if (
    isFixedDataFlashMcu ||
    (dataFlashEnabled && config1 <= CONFIG_PAGE_ADDR && config1 !== 0xffffffff)
  ) {
    return {
      cmd: ISP_CMD.UPDATE_DATAFLASH,
      cmdName: 'CMD_UPDATE_DATAFLASH (0xC3)',
      startAddress: CONFIG_PAGE_ADDR,
    };
  }
  return {
    cmd: ISP_CMD.UPDATE_APROM,
    cmdName: 'CMD_UPDATE_APROM (0xA0)',
    startAddress: CONFIG_PAGE_ADDR,
  };
}
