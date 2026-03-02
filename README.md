# slack-code ⚡

Slack에서 Claude와 대화하며 코딩하는 봇. Claude Code의 슬랙 버전.

## 기능

- 💬 슬랙 DM으로 Claude와 대화
- 🔧 파일 읽기/쓰기, 셸 명령 실행 (Tool Use)
- 🧵 스레드 = 세션 (대화 컨텍스트 유지)
- 📂 `/cd`, `/cwd`, `/clear` 명령 지원
- 🔒 허용된 사용자만 접근 가능

## 설정

### 1. Slack App 생성

1. https://api.slack.com/apps 에서 새 앱 생성
2. **Socket Mode** 활성화 → App-Level Token 생성 (`connections:write` scope)
3. **OAuth & Permissions** 에서 Bot Token Scopes 추가:
   - `chat:write`
   - `im:history`
   - `im:read`
   - `im:write`
   - `app_mentions:read`
   - `reactions:write`
   - `reactions:read`
4. **Event Subscriptions** 활성화 → Subscribe to bot events:
   - `message.im`
   - `app_mention`
5. 앱 설치 → Bot Token 복사

### 2. 환경변수

```bash
cp .env.example .env
# .env 파일 편집하여 토큰 입력
```

### 3. 실행

```bash
npm install
npm run build
npm start

# 또는 개발 모드
npm run dev
```

## 사용법

슬랙에서 봇에게 DM을 보내면 됨.

```
이 프로젝트의 구조를 알려줘
```

```
/cd ~/my-project
package.json 읽어줘
```

```
테스트 코드 작성해줘
```

### 명령어

| 명령어 | 설명 |
|--------|------|
| `/cd <path>` | 작업 디렉토리 변경 |
| `/cwd` | 현재 작업 디렉토리 확인 |
| `/clear` | 세션 초기화 |

## 보안

- `ALLOWED_USERS`로 접근 가능한 사용자 제한
- 위험한 셸 명령 (`rm -rf /`, `shutdown` 등) 자동 차단
- Socket Mode 사용 → 외부 서버 노출 없음
