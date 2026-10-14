# 고시반 출결·벌금 안내 AI Agent

종이 출결표 사진을 AI가 읽고, 자연어 지시를 받은 Agent가 면제 처리·벌금 재계산·메일 초안 작성을 스스로 수행하는 웹앱입니다. 사람은 확인과 승인만 합니다.

- AI: Google Gemini API (무료 등급)
- 배포: Vercel (화면 + 서버 함수 1개)
- 데이터: 브라우저(localStorage)에 저장. 시연용 가짜 학생 40명(3층 20명, 4층 20명), 학번은 D 또는 F + 숫자 6자리
- 보안: 관리자 로그인(서명된 쿠키, 8시간 유지), 5회 실패 시 10분 잠금, AI는 로그인해야 사용

## 폴더 구성

| 파일 | 하는 일 |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | 화면 (출결 현황, 좌석 출결, 출결표 판독, AI 에이전트, 발송 승인, 명단·설정, 작업 이력) |
| `logic.js` | 벌금 계산 규칙. LLM이 아니라 코드가 계산 |
| `agent.js` | Agent 도구 7개와 반복 실행 루프 |
| `data.js` | 시연용 가짜 학생·출결 데이터 (학번은 고정된 씨앗값으로 무작위 생성) |
| `api/gemini.js` | Gemini 대신 호출 (관리자 로그인 필요). API 키는 서버에만 |
| `api/auth.js` | 관리자 로그인, 로그아웃 |
| `api/_lib.js` | 로그인 확인, 서명된 로그인 쿠키, 로그인 시도 제한 |
| `form.html` | 인쇄용 시험 출결표. 좌석 배치도 모양, 하루에 층별 한 장 (가짜 이름) |
| `test/` | 계산·Agent 흐름·로그인 자동 테스트 (`npm test`) |

## Agent 도구

| 도구 | 설명 |
| --- | --- |
| find_student | 이름으로 학생 찾기, 동명이인은 시험 유형·학번으로 구분 |
| get_week_summary | 주간 정산 요약 (코드가 계산한 금액) |
| get_attendance | 학생 1명의 출결 15칸 조회 |
| apply_exemption | 사전고지·공결증 면제 처리 후 재계산 |
| set_attendance | 출결 기록 수정 |
| create_mail_draft | 메일 초안 작성 (발송 X, 이메일은 코드가 명단에서 붙임, 금액 자동 대조) |
| flag_for_review | 애매한 건을 '사람 확인 필요'로 등록 |

## 배포 방법

1. GitHub 저장소를 Vercel에서 Import 한다.
2. **Settings → Environment Variables**에 넣는다.
   - `ANTHROPIC_API_KEY`: 선택, Claude Console에서 받은 키. 넣으면 Gemini 대신 Claude를 씀 (`CLAUDE_MODEL`로 모델 변경, 기본값 `claude-sonnet-5-5`)
   - `GEMINI_API_KEY`: Google AI Studio에서 받은 키 (Claude 키가 없을 때 사용)
   - `ADMIN_ID`: 관리자 아이디 (예: `admin`)
   - `ADMIN_PASSWORD`: 관리자 비밀번호
   - `ADMIN_ACCOUNTS`: 선택, 관리자를 여러 명 둘 때 `아이디:비밀번호,아이디2:비밀번호2` (쉼표로 구분, 비밀번호에 쉼표 금지)
   - `AUTH_SECRET`: 로그인 쿠키 서명용 아무 긴 글자 (32자 이상 추천)
   - `GEMINI_MODEL`: 선택, 기본값 `gemini-3.8-flash`
3. **Deployments**에서 Redeploy 한다.

API 키, 비밀번호, AUTH_SECRET은 코드에 쓰지 말고 환경 변수에만 넣는다. 관리자 비밀번호를 바꾸면 그 관리자의 기존 로그인은 끊긴다.

**작업 이력** 메뉴에서 어떤 관리자가 언제 무엇을 바꾸고 지웠는지 볼 수 있다. 기록은 데이터와 같이 브라우저에 저장되며, 데이터 관리의 삭제 버튼으로는 지워지지 않는다.

## 처음 확인할 것

- Agent 창에서 "이번 주 정산해줘"를 보내 본다. 오류가 나면 화면에 나온 메시지를 확인한다.
- 모델 이름 오류가 나면 AI Studio에서 무료로 쓸 수 있는 Flash 모델 이름을 확인해 `GEMINI_MODEL`에 넣고 다시 배포(Redeploy)한다.
- 429 오류는 무료 사용량 한도라서 1분 정도 기다리면 된다.

## 주의

- 무료 Gemini는 보낸 내용이 Google 모델 개선에 쓰일 수 있다. 실제 학생 정보는 넣지 않는다.
- 데이터는 접속한 브라우저에만 저장된다. 다른 컴퓨터에서는 처음 데이터로 보인다. 실제 운영 때는 서버 데이터베이스로 옮기는 것이 다음 단계다.
