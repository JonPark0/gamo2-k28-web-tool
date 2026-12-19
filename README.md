# Gamo2 K28 Web Tool (WebHID Firmware Updater & Configurator)

Gamo2 K28 컨트롤러용 **WebHID 기반 펌웨어 업데이터 및 ISP 설정 편집기**입니다. 별도의 설치 프로그램(`UpdateV1.1.exe`)이나 드라이버 없이 Chrome/Edge 브라우저에서 직접 동작합니다.

## 주요 기능

1. **웹 기반 펌웨어 업그레이드 (WebHID Nuvoton ISP)**
   - `UpdateV1.1.exe`에서 추출한 Nuvoton ISP HID 프로토콜(`VID 0x7545`, `PID 0x1020`, 64바이트 패킷 + 16비트 체크섬) 구현
   - `config.ini`에서 변환한 1,131개 Nuvoton MCU 칩 데이터베이스(`data/chips.json`) 내장
   - 플래싱 전 ARM Cortex-M 벡터 테이블(Initial SP / Reset Vector) 및 Flash 용량 자동 검증
   - 칩 락/벽돌 방지를 위해 `CONFIG0/1` 수정 명령(`CMD_UPDATE_CONFIG`) 차단

2. **웹 기반 커스텀 키 할당 및 모드 전환 (ISP Config Flash 쓰기 — 방안 A)**
   - `SS141_HOST_V40.bin` 역공학으로 확인한 내부 Flash 설정 페이지(`0x0001FE00 ~ 0x0001FFFF`, 512바이트) 인코더/디코더 구현
   - 24개 USB 모드(PS4/PC Gamepad, PC Keyboard, Xbox One, Nintendo Switch, PS3), LED 모드(`'1'~'7'`), 12개 키맵 프로필 × 26키 편집
   - 브라우저 로컬 저장(`localStorage`), JSON 프리셋 가져오기/내보내기, 512B `.bin` 내보내기 지원
   - 연결된 MCU의 `CONFIG0/1`을 읽어 `CMD_UPDATE_DATAFLASH (0xC3)` 또는 `CMD_UPDATE_APROM (0xA0)` 자동 선택

## 실행 방법

WebHID API는 `localhost` 또는 `HTTPS` 환경에서만 동작합니다.

```bash
python3 -m http.server 8080
```

이후 Chrome 또는 Edge에서 `http://localhost:8080` 으로 접속하세요.

## 테스트 실행

```bash
node --test tests/protocol.test.mjs
```
