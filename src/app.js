import {
  NuvotonIspClient,
  WebHidTransport,
  validateCortexMFirmware,
} from './isp-protocol.js';
import {
  CONFIG_PAGE_ADDR,
  K28_PHYSICAL_LAYOUT,
  KEYS_PER_PROFILE,
  LED_MODES,
  LOGICAL_KEYS,
  PROFILE_COUNT,
  USB_MODES,
  createDefaultConfig,
  determineConfigFlashTarget,
  encodeConfigPage,
  validateConfig,
} from './k28-config.js';

const STORAGE_KEY = 'gamo2_k28_web_config_v1';

const state = {
  chipDb: {},
  client: null,
  deviceInfo: null,
  firmwareBytes: null,
  firmwareName: '',
  firmwareValid: false,
  busy: false,
  config: createDefaultConfig(),
  activeProfile: 0,
  selectedKeyIndex: 0,
};

const $ = (id) => document.getElementById(id);

function appendLog(msg) {
  const el = $('log-output');
  const ts = new Date().toLocaleTimeString('ko-KR', { hour12: false });
  el.textContent += `[${ts}] ${msg}\n`;
  el.scrollTop = el.scrollHeight;
}

function updateConnectionUi() {
  const connected = Boolean(state.client && state.deviceInfo);
  const busy = state.busy;

  $('btn-connect').disabled = connected || busy || !navigator.hid;
  $('btn-reboot').disabled = !connected || busy;
  $('btn-disconnect').disabled = !connected || busy;
  $('btn-flash-fw').disabled = !connected || busy || !state.firmwareValid;
  $('btn-flash-config').disabled = !connected || busy;

  const pill = $('status-pill');
  pill.classList.toggle('connected', connected);
  pill.classList.toggle('disconnected', !connected);

  if (connected) {
    const info = state.deviceInfo;
    const chipName = info.chip ? info.chip.name : 'Unknown Nuvoton MCU';
    const target = determineConfigFlashTarget(info.config0, info.config1, info.chip);
    $('status-text').textContent = `ISP 연결됨 (${chipName})`;
    $('meta-mcu').textContent = chipName;
    $('meta-id').textContent = info.deviceIdHex;
    $('meta-fw').textContent = info.fwVersion;
    $('meta-mem').textContent = info.chip
      ? `${info.chip.flashKB}KB / ${info.chip.ramKB}KB`
      : '알 수 없음';
    $('meta-target').textContent = target.cmdName;
  } else {
    $('status-text').textContent = '연결 안 됨 — K28을 ISP(부트로더) 모드로 연결하세요';
    $('meta-mcu').textContent = '-';
    $('meta-id').textContent = '-';
    $('meta-fw').textContent = '-';
    $('meta-mem').textContent = '-';
    $('meta-target').textContent = '-';
  }
}

async function handleConnect() {
  try {
    state.busy = true;
    updateConnectionUi();

    const includeDefault = $('chk-default-vid').checked;
    const hidDevice = await NuvotonIspClient.requestDevice(includeDefault);
    const transport = new WebHidTransport(hidDevice);
    const client = new NuvotonIspClient(transport, appendLog);
    const info = await client.connect(state.chipDb);

    state.client = client;
    state.deviceInfo = info;

    if (info.chipLocked) {
      appendLog('⚠️ 주의: MCU 보안 락(Lock) 비트가 활성화되어 있습니다.');
    }
    if (state.firmwareBytes) {
      inspectFirmware(state.firmwareBytes, state.firmwareName);
    }
  } catch (err) {
    appendLog(`❌ 연결 실패: ${err.message}`);
    if (state.client) {
      await state.client.disconnect().catch(() => {});
      state.client = null;
      state.deviceInfo = null;
    }
  } finally {
    state.busy = false;
    updateConnectionUi();
  }
}

async function handleDisconnect() {
  if (!state.client) return;
  try {
    await state.client.disconnect();
    appendLog('장치 연결이 해제되었습니다.');
  } catch (err) {
    appendLog(`연결 해제 중 오류: ${err.message}`);
  } finally {
    state.client = null;
    state.deviceInfo = null;
    updateConnectionUi();
  }
}

async function handleReboot() {
  if (!state.client) return;
  try {
    state.busy = true;
    updateConnectionUi();
    await state.client.runAprom();
    appendLog('✅ APROM 재부팅 명령 전송 완료. 장치가 일반 모드로 재시작됩니다.');
    await state.client.disconnect();
    state.client = null;
    state.deviceInfo = null;
  } catch (err) {
    appendLog(`❌ 재부팅 오류: ${err.message}`);
  } finally {
    state.busy = false;
    updateConnectionUi();
  }
}

function inspectFirmware(bytes, fileName) {
  state.firmwareBytes = bytes;
  state.firmwareName = fileName;

  const maxFlashBytes =
    state.deviceInfo && state.deviceInfo.chip
      ? Math.floor(state.deviceInfo.chip.flashKB * 1024)
      : 128 * 1024;
  const res = validateCortexMFirmware(bytes, maxFlashBytes);
  state.firmwareValid = res.valid;

  $('fw-file-summary').textContent = `${fileName} (${bytes.length.toLocaleString()} bytes)`;
  const box = $('fw-validation');
  box.classList.remove('hidden', 'ok', 'err');

  if (res.valid) {
    box.classList.add('ok');
    box.innerHTML =
      `<strong>✅ 유효한 ARM Cortex-M 펌웨어</strong><br>` +
      `Initial SP: <code>0x${res.initialSp.toString(16).padStart(8, '0')}</code> · ` +
      `Reset Vector: <code>0x${res.resetVector.toString(16).padStart(8, '0')}</code> · ` +
      `크기: <code>${bytes.length.toLocaleString()}B / ${maxFlashBytes.toLocaleString()}B</code>` +
      (res.warnings.length ? `<br>⚠️ ${res.warnings.join(' ')}` : '');
  } else {
    box.classList.add('err');
    box.innerHTML = `<strong>❌ 펌웨어 검증 실패</strong><br>${res.errors.join('<br>')}`;
  }
  updateConnectionUi();
}

async function handleFlashFirmware() {
  if (!state.client || !state.firmwareBytes || !state.firmwareValid) return;
  try {
    state.busy = true;
    updateConnectionUi();
    setProgress('fw', 0, 'Flash 삭제 및 전송 준비 중...');

    await state.client.updateAprom(state.firmwareBytes, 0x00000000, (pct, sent, total) => {
      setProgress('fw', pct, `패킷 전송 중 (${sent}/${total})`);
    });

    setProgress('fw', 100, '펌웨어 플래싱 완료!');
    appendLog(`✅ ${state.firmwareName} 플래싱 성공!`);

    if ($('chk-auto-reboot').checked) {
      await state.client.runAprom();
      appendLog('🔄 APROM 자동 재부팅 완료.');
      await state.client.disconnect();
      state.client = null;
      state.deviceInfo = null;
    }
  } catch (err) {
    setProgress('fw', 0, `오류: ${err.message}`);
    appendLog(`❌ 펌웨어 플래싱 실패: ${err.message}`);
  } finally {
    state.busy = false;
    updateConnectionUi();
  }
}

async function handleFlashConfig() {
  if (!state.client || !state.deviceInfo) return;
  try {
    state.busy = true;
    updateConnectionUi();

    const page = encodeConfigPage(state.config);
    const target = determineConfigFlashTarget(
      state.deviceInfo.config0,
      state.deviceInfo.config1,
      state.deviceInfo.chip
    );

    setProgress('cfg', 0, `${target.cmdName} 전송 중...`);
    appendLog(
      `설정 페이지(512B) 쓰기 시작 -> 0x${target.startAddress.toString(16).padStart(8, '0')} (${target.cmdName})`
    );

    await state.client.flashMemory({
      cmd: target.cmd,
      startAddress: target.startAddress,
      data: page,
      onProgress: (pct, sent, total) => {
        setProgress('cfg', pct, `패킷 전송 중 (${sent}/${total})`);
      },
    });

    setProgress('cfg', 100, '설정 기록 완료!');
    appendLog('✅ K28 설정(모드/LED/12개 키맵) 플래싱 완료! APROM 재부팅 후 적용됩니다.');
  } catch (err) {
    setProgress('cfg', 0, `오류: ${err.message}`);
    appendLog(`❌ 설정 플래싱 실패: ${err.message}`);
  } finally {
    state.busy = false;
    updateConnectionUi();
  }
}

function setProgress(prefix, pct, text) {
  $(`${prefix}-progress-fill`).style.width = `${pct}%`;
  $(`${prefix}-progress-text`).textContent = text;
  $(`${prefix}-progress-pct`).textContent = `${pct}%`;
}

// --- Configurator UI ---

function populateSelectOptions() {
  // USB Modes grouped by platform
  const usbSel = $('sel-usb-mode');
  usbSel.innerHTML = '';
  const groups = new Map();
  for (const mode of USB_MODES) {
    if (!groups.has(mode.group)) groups.set(mode.group, []);
    groups.get(mode.group).push(mode);
  }
  for (const [groupName, modes] of groups.entries()) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = groupName;
    for (const m of modes) {
      const opt = document.createElement('option');
      opt.value = String(m.id);
      opt.textContent = `[${String(m.id).padStart(2, '0')}] ${m.label}`;
      optgroup.appendChild(opt);
    }
    usbSel.appendChild(optgroup);
  }

  // LED Modes
  const ledSel = $('sel-led-mode');
  ledSel.innerHTML = '';
  for (const lm of LED_MODES) {
    const opt = document.createElement('option');
    opt.value = String(lm.code);
    opt.textContent = lm.label;
    ledSel.appendChild(opt);
  }

  // 12 Profiles
  const profSel = $('sel-profile');
  profSel.innerHTML = '';
  for (let i = 0; i < PROFILE_COUNT; i++) {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = `프로필 #${i + 1}`;
    profSel.appendChild(opt);
  }

  // Categorized visual button palette
  renderKeyPalette();
}

const PALETTE_GROUPS = [
  { category: 'dpad', label: '방향키 (D-Pad)' },
  { category: 'face', label: '액션 버튼' },
  { category: 'shoulder', label: '숄더 / 트리거' },
  { category: 'system', label: '시스템 버튼' },
  { category: 'stick', label: '아날로그 스틱' },
  { category: 'none', label: '기타' },
];

function getLogicalKey(id) {
  return LOGICAL_KEYS[id] || LOGICAL_KEYS[0];
}

function renderKeyPalette() {
  const container = $('key-palette');
  container.innerHTML = '';
  const currentVal = state.config.profiles[state.activeProfile][state.selectedKeyIndex];

  for (const grp of PALETTE_GROUPS) {
    const row = document.createElement('div');
    row.className = 'palette-group';

    const title = document.createElement('span');
    title.className = 'palette-group-label';
    title.textContent = grp.label;
    row.appendChild(title);

    for (const item of LOGICAL_KEYS.filter((k) => k.category === grp.category)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `palette-btn cat-${item.category}`;
      if (item.id === currentVal) btn.classList.add('active');
      btn.title = `#${item.id} ${item.name}`;
      btn.textContent = item.id === 0 ? 'OFF (비활성)' : `${item.short}`;

      btn.addEventListener('click', () => {
        state.config.profiles[state.activeProfile][state.selectedKeyIndex] = item.id;
        if ($('chk-auto-next').checked) {
          state.selectedKeyIndex = (state.selectedKeyIndex + 1) % KEYS_PER_PROFILE;
        }
        renderKeyBoard();
      });
      row.appendChild(btn);
    }
    container.appendChild(row);
  }
}

function renderConfigUi() {
  const cfg = state.config;
  $('sel-usb-mode').value = String(cfg.usbMode);
  const modeInfo = USB_MODES.find((m) => m.id === cfg.usbMode);
  $('usb-mode-vidpid').textContent = modeInfo ? `USB VID:PID = ${modeInfo.vidPid}` : '';
  $('chassis-mode-badge').textContent = modeInfo ? modeInfo.group : `Mode ${cfg.usbMode}`;

  $('sel-led-mode').value = String(cfg.ledMode);
  $('inp-led-param').value = String(cfg.ledParam);
  $('sel-profile-flag').value = String(cfg.profileFlag);
  $('sel-profile').value = String(state.activeProfile);

  renderKeyBoard();
}

function renderKeyBoard() {
  const board = $('k28-board');
  board.innerHTML = '';
  const prof = state.config.profiles[state.activeProfile];

  const selectedDef = K28_PHYSICAL_LAYOUT.find((k) => k.index === state.selectedKeyIndex);
  const currentLogical = getLogicalKey(prof[state.selectedKeyIndex]);

  // Center 4u × 3-row LED Dot-Matrix Display (exact Gamo2 K28 layout)
  const ledScreen = document.createElement('div');
  ledScreen.className = 'k28-led-screen';
  ledScreen.innerHTML =
    `<div class="led-screen-top">PROFILE #${state.activeProfile + 1} · ${selectedDef ? selectedDef.code : ''}</div>` +
    `<div class="led-screen-main">${currentLogical.short}</div>` +
    `<div class="led-screen-sub">${currentLogical.name}</div>`;
  board.appendChild(ledScreen);

  for (const keyDef of K28_PHYSICAL_LAYOUT) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'keycap';
    btn.style.gridColumn = `${keyDef.col} / span ${keyDef.span}`;
    btn.style.gridRow = String(keyDef.row);

    if (keyDef.index === null) {
      btn.classList.add('fixed-fn');
      btn.disabled = true;
      btn.title = `${keyDef.code} (하드웨어 고정 FN 키 — 변경 불가)`;
      btn.innerHTML =
        `<span class="key-phys">${keyDef.code}</span>` +
        `<span class="key-val">${keyDef.fixedLabel}</span>`;
    } else {
      const val = prof[keyDef.index];
      const logical = getLogicalKey(val);
      btn.classList.add(`cat-${logical.category}`);
      if (keyDef.index === state.selectedKeyIndex) btn.classList.add('selected');
      if (val === 0) btn.classList.add('unmapped');
      btn.title = `${keyDef.code} (슬롯 #${keyDef.index + 1}) → ${logical.name}`;

      btn.innerHTML =
        `<span class="key-phys">${keyDef.code}</span>` +
        `<span class="key-val">${logical.short}</span>`;

      btn.addEventListener('click', () => {
        state.selectedKeyIndex = keyDef.index;
        renderKeyBoard();
      });
    }
    board.appendChild(btn);
  }

  $('selected-key-label').textContent = selectedDef
    ? `${selectedDef.code} (슬롯 #${state.selectedKeyIndex + 1})`
    : `P${state.selectedKeyIndex + 1}`;
  $('selected-key-current').textContent = `→ 현재: ${currentLogical.name} (#${currentLogical.id})`;

  renderKeyPalette();
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function bindEvents() {
  // Tabs
  document.querySelectorAll('.tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const target = tabBtn.dataset.tab;
      document.querySelectorAll('.tab').forEach((t) => {
        t.classList.toggle('active', t === tabBtn);
        t.setAttribute('aria-selected', String(t === tabBtn));
      });
      document.querySelectorAll('.panel').forEach((p) => {
        p.classList.toggle('active', p.id === `tab-${target}`);
      });
    });
  });

  // Connection
  $('btn-connect').addEventListener('click', handleConnect);
  $('btn-disconnect').addEventListener('click', handleDisconnect);
  $('btn-reboot').addEventListener('click', handleReboot);

  // Firmware file picker + drag & drop
  const dropzone = $('dropzone');
  const fileInput = $('fw-file-input');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file) {
      const buf = new Uint8Array(await file.arrayBuffer());
      inspectFirmware(buf, file.name);
    }
  });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (file) {
      const buf = new Uint8Array(await file.arrayBuffer());
      inspectFirmware(buf, file.name);
    }
  });
  $('btn-flash-fw').addEventListener('click', handleFlashFirmware);

  // Config controls
  $('sel-usb-mode').addEventListener('change', (e) => {
    state.config.usbMode = Number(e.target.value);
    renderConfigUi();
  });
  $('sel-led-mode').addEventListener('change', (e) => {
    state.config.ledMode = Number(e.target.value);
  });
  $('inp-led-param').addEventListener('change', (e) => {
    const v = Math.max(0, Math.min(99, Math.floor(Number(e.target.value) || 0)));
    state.config.ledParam = v;
    e.target.value = String(v);
  });
  $('sel-profile-flag').addEventListener('change', (e) => {
    state.config.profileFlag = Number(e.target.value);
  });
  $('sel-profile').addEventListener('change', (e) => {
    state.activeProfile = Number(e.target.value);
    state.selectedKeyIndex = 0;
    renderKeyBoard();
  });
  $('btn-reset-profile').addEventListener('click', () => {
    state.config.profiles[state.activeProfile] = Array.from(
      { length: KEYS_PER_PROFILE },
      (_, i) => i + 1
    );
    renderKeyBoard();
    appendLog(`프로필 #${state.activeProfile + 1}을 1:1 기본값으로 초기화했습니다.`);
  });

  // Preset Save/Load/Export/Import
  $('btn-save-local').addEventListener('click', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config));
    appendLog('현재 K28 설정을 브라우저 로컬 저장소에 저장했습니다.');
  });
  $('btn-load-local').addEventListener('click', () => {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      appendLog('저장된 로컬 프리셋이 없습니다.');
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      const check = validateConfig(parsed);
      if (!check.valid) throw new Error(check.errors.join(', '));
      state.config = parsed;
      renderConfigUi();
      appendLog('브라우저 로컬 저장소에서 프리셋을 불러왔습니다.');
    } catch (err) {
      appendLog(`❌ 로컬 프리셋 불러오기 실패: ${err.message}`);
    }
  });
  $('btn-export-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.config, null, 2)], { type: 'application/json' });
    downloadBlob(blob, 'gamo2_k28_config.json');
    appendLog('설정을 gamo2_k28_config.json 파일로 내보냈습니다.');
  });
  $('btn-import-json').addEventListener('click', () => $('json-file-input').click());
  $('json-file-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const check = validateConfig(parsed);
      if (!check.valid) throw new Error(check.errors.join(', '));
      state.config = parsed;
      renderConfigUi();
      appendLog(`✅ ${file.name}에서 설정을 불러왔습니다.`);
    } catch (err) {
      appendLog(`❌ JSON 불러오기 실패: ${err.message}`);
    } finally {
      e.target.value = '';
    }
  });
  $('btn-export-bin').addEventListener('click', () => {
    const page = encodeConfigPage(state.config);
    const blob = new Blob([page], { type: 'application/octet-stream' });
    downloadBlob(blob, `k28_config_0x${CONFIG_PAGE_ADDR.toString(16)}.bin`);
    appendLog(`512바이트 설정 바이너리(0x${CONFIG_PAGE_ADDR.toString(16)})를 내보냈습니다.`);
  });
  $('btn-reset-all').addEventListener('click', () => {
    state.config = createDefaultConfig();
    state.activeProfile = 0;
    state.selectedKeyIndex = 0;
    renderConfigUi();
    appendLog('모든 설정을 초기 기본값으로 되돌렸습니다.');
  });

  $('btn-flash-config').addEventListener('click', handleFlashConfig);
  $('btn-clear-log').addEventListener('click', () => {
    $('log-output').textContent = '';
  });
}

async function init() {
  if (!navigator.hid) {
    $('webhid-warning').classList.remove('hidden');
  }
  populateSelectOptions();
  bindEvents();
  renderConfigUi();
  updateConnectionUi();

  try {
    const res = await fetch('./data/chips.json');
    state.chipDb = await res.json();
    appendLog(`Nuvoton 칩 데이터베이스 로드 완료 (${Object.keys(state.chipDb).length}개 모델).`);
  } catch (err) {
    appendLog(`⚠️ 칩 데이터베이스 로드 실패: ${err.message}`);
  }
}

init();
