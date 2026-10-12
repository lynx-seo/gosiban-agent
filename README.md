# 고시반 출결·벌금 안내 AI Agent

종이 출결표 사진을 AI가 읽고, 자연어 지시를 받은 Agent가 면제 처리·벌금 재계산·메일 초안 작성을 스스로 수행하는 웹앱입니다. 사람은 확인과 승인만 합니다.

- AI: Google Gemini API (무료 등급)
- 배포: Vercel (화면 + 서버 함수 1개)
- 데이터: 브라우저(localStorage)에 저장, 시연용 가짜 학생 40명(3층 20명, 4층 20명) 포함, 학번은 D 또는 F + 숫자 6자리

## 폴더 구성

| 파일 | 하는 일 |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | 화면 (출결 현황, 당일 좌석 출결, 사진 읽기, Agent 창, 승인 대기, 설정) |
| `logic.js` | 벌금 계산 규칙. LLM이 아니라 코드가 계산 |
| `agent.js` | Agent 도구 7개와 반복 실행 루프 |
| `data.js` | 시연용 가짜 학생·출결 데이터 (학번은 고정된 씨앗값으로 무작위 생성) |
| `api/gemini.js` | Vercel 서버 함수. API 키를 숨긴 채 Gemini를 대신 호출 |
| `form.html` | 인쇄용 시험 출결표. 좌석 배치도 모양, 하루에 층별 한 장 (가짜 이름) |
| `test/core.test.js` | 계산·Agent 흐름 자동 테스트 (`npm test`) |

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

## 배포 방법 (터미널 없이)

1. **Gemini API 키 받기**: https://aistudio.google.com/apikey 에서 구글 계정으로 키를 만든다.
2. **GitHub에 올리기**: GitHub에서 새 저장소(Private 추천)를 만들고, "uploading an existing file"을 눌러 이 폴더 안의 파일과 `api`, `test` 폴더를 통째로 끌어다 놓고 Commit.
3. **Vercel에서 가져오기**: https://vercel.com/new 에서 GitHub로 로그인 → 방금 만든 저장소 Import.
4. **환경 변수 넣기**: Import 화면의 Environment Variables에
   - `GEMINI_API_KEY` = 1번에서 받은 키 (필수)
   - `APP_PASSCODE` = 아무 암호 (선택, 넣으면 암호 아는 사람만 AI 사용 가능)
   - `GEMINI_MODEL` = 모델 이름 (선택, 기본값 `gemini-3.8-flash`)
5. **Deploy** 클릭. 끝나면 나오는 주소로 접속.
6. `APP_PASSCODE`를 넣었다면 사이트의 '설정 · 명단'에서 같은 암호를 저장.

API 키는 절대 코드 파일에 쓰지 말고 4번 환경 변수에만 넣으세요.

## 처음 확인할 것

- Agent 창에서 "이번 주 정산해줘"를 보내 본다. 오류가 나면 화면에 나온 메시지를 확인한다.
- 모델 이름 오류가 나면 AI Studio에서 무료로 쓸 수 있는 Flash 모델 이름을 확인해 `GEMINI_MODEL`에 넣고 다시 배포(Redeploy)한다.
- 429 오류는 무료 사용량 한도라서 1분 정도 기다리면 된다.

## 주의

- 무료 Gemini는 보낸 내용이 Google 모델 개선에 쓰일 수 있다. 실제 학생 정보는 넣지 않는다.
- 데이터는 접속한 브라우저에만 저장된다. 다른 컴퓨터에서는 처음 데이터로 보인다.
