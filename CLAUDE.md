# slack-code

Slack 인터페이스로 Claude Code 같은 코딩 어시스턴트를 제어하는 봇.

## 아키텍처

```
Slack 메시지 → Slack Bot (Socket Mode)
  → Anthropic Claude SDK (대화 + Tool Use)
  → Tools: bash, read_file, write_file, list_files
  → 결과를 슬랙 스레드에 반환
```

## 핵심 요구사항

1. **Slack Socket Mode** — 서버 노출 없이 회사 노트북에서 실행
2. **스레드 = 세션** — 같은 스레드 내 대화는 컨텍스트 유지
3. **Tool Use** — Claude가 다음 도구를 사용 가능:
   - `bash` — 셸 명령 실행 (타임아웃 30초 기본)
   - `read_file` — 파일 읽기
   - `write_file` — 파일 쓰기 (디렉토리 자동 생성)
   - `list_files` — 디렉토리 목록
4. **작업 디렉토리** — `/cd <path>` 명령으로 세션별 작업 디렉토리 변경
5. **긴 출력 처리** — 슬랙 메시지 제한(3000자) 초과 시 snippet 파일로 첨부
6. **에러 핸들링** — tool 실행 에러는 Claude에게 다시 전달하여 자체 해결 시도

## 스택

- TypeScript + Node.js
- `@slack/bolt` (Socket Mode)
- `@anthropic-ai/sdk`
- dotenv (.env 파일로 키 관리)

## 환경변수 (.env)

```
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...
ANTHROPIC_API_KEY=sk-ant-...
DEFAULT_WORK_DIR=~/dev
CLAUDE_MODEL=claude-sonnet-4-20250514
```

## 프로젝트 구조

```
slack-code/
├── src/
│   ├── index.ts          # 앱 진입점, Slack Bolt 설정
│   ├── claude.ts         # Anthropic SDK 래퍼, 대화 관리
│   ├── tools.ts          # Tool 정의 및 실행 (bash, file ops)
│   ├── slack.ts          # 슬랙 메시지 핸들러, 포맷팅
│   └── session.ts        # 스레드별 세션 관리 (대화 히스토리, cwd)
├── package.json
├── tsconfig.json
├── .env.example
├── .gitignore
└── README.md
```

## 슬랙 메시지 포맷

- Claude 텍스트 응답 → 슬랙 mrkdwn으로 변환
- 코드 블록은 ``` 유지
- tool 실행 중에는 ⏳ 리액션, 완료 시 ✅
- 에러 시 ❌ 리액션

## 보안

- DM 또는 지정된 채널에서만 동작
- 허용된 사용자 ID 목록 (ALLOWED_USERS)으로 접근 제한
- 위험 명령 (rm -rf /, shutdown 등) 기본 차단
