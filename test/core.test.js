import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSeedState } from "../data.js";
import {
  studentWeek, cumulativeTotal, weekSummary, matchStudent,
  mergeVisionResult, mergeSeatVision, extractJson, humanizeDates, wrapMailBody, MAIL_DEFAULTS, checkDraftAmounts, weekLabel, mondayOf,
} from "../logic.js";
import { runAgent, executeTool } from "../agent.js";

test("벌금 계산: 결석 1회 1,000원, 청소 5,000원, 면제 제외", () => {
  const s = buildSeedState();
  // s06: 9/14 주 결석 2회 + 청소 불참 = 7,000
  assert.equal(studentWeek(s, "s06", "2026-09-14").total, 7000);
  // s11: 청소 불참했지만 사전고지 → 0
  assert.equal(studentWeek(s, "s11", "2026-09-14").total, 0);
  // s08: 9/21 결석 1회 사전고지 → 0
  assert.equal(studentWeek(s, "s08", "2026-09-21").total, 0);
  // s06 누적: 7,000 + 3,000 + (2,000 + 5,000) = 17,000
  assert.equal(cumulativeTotal(s, "s06", "2026-09-28"), 17000);
  assert.equal(cumulativeTotal(s, "s06", "2026-09-21"), 10000);
});

test("판독 불가(?) 칸은 벌금에 넣지 않고 따로 셉니다", () => {
  const s = buildSeedState();
  const r = studentWeek(s, "s05", "2026-09-28");
  assert.equal(r.total, 0);
  assert.deepEqual(r.unknown, [3]);
  const sum = weekSummary(s, "2026-09-28");
  assert.equal(sum.unknownCount, 2);
  assert.deepEqual(sum.targets.map((t) => t.sid).sort(), ["s02", "s06", "s09", "s12", "s25", "s34", "s38"]);
  assert.equal(studentWeek(s, "s34", "2026-09-28").total, 8000);
});

test("동명이인 대조: 1차 이름 → 2차 시험 유형 → 3차 학번", () => {
  const s = buildSeedState();
  // 이름만으로는 구분 불가
  assert.equal(matchStudent(s, "김민준").status, "ambiguous");
  // 2차: 시험 유형이 다르면 시험으로 구분
  assert.equal(matchStudent(s, "김민준", "변리사").student.id, "s02");
  assert.equal(matchStudent(s, "김지우", "LEET").student.id, "s05");
  // 시험 유형까지 같으면 여전히 구분 불가
  const lee = matchStudent(s, "이서연", "7급 공무원");
  assert.equal(lee.status, "ambiguous");
  assert.equal(lee.candidates.length, 2);
  // 3차: 학번으로 구분 (소문자여도 됨)
  const no27 = s.students.find((x) => x.id === "s27").studentNo;
  const r = matchStudent(s, "이서연", `7급 공무원 ${no27.toLowerCase()}`);
  assert.equal(r.student.id, "s27");
  assert.equal(r.steps.length, 2); // 1차 이름 + 3차 학번 (시험은 걸러내지 못해 기록 안 됨)
  assert.equal(matchStudent(s, "박서준", "4층").student.id, "s31");
  assert.equal(matchStudent(s, "김 민준", s.students[0].studentNo).student.id, "s01");
  assert.equal(matchStudent(s, "홍길동").status, "none");
  // 명단의 동명이인 쌍 6개
  const count = {};
  s.students.forEach((x) => (count[x.name] = (count[x.name] || 0) + 1));
  assert.equal(Object.values(count).filter((n) => n > 1).length, 6);
});

test("학생 40명: 학번 형식, 숫자 중복 없음, 층별 20명", () => {
  const s = buildSeedState();
  assert.equal(s.students.length, 40);
  assert.ok(s.students.every((x) => /^[DF]\d{6}$/.test(x.studentNo)));
  assert.equal(new Set(s.students.map((x) => x.studentNo.slice(1))).size, 40);
  assert.equal(s.students.filter((x) => x.floor === 3).length, 20);
  assert.equal(s.students.filter((x) => x.floor === 4).length, 20);
  assert.equal(new Set(s.students.map((x) => x.email)).size, 40);
});

test("사진 인식 결과 병합: 층별로 줄 누락과 칸 수 오류를 잡고 다른 층은 그대로 둡니다", () => {
  const s = buildSeedState();
  const base = s.weeks["2026-09-28"];
  const floor4 = s.students.filter((x) => x.floor === 4);
  const rows = floor4.slice(0, 19).map((st) => ({ no: st.seat, name: st.name, marks: Array(15).fill("O"), clean: "O" }));
  rows[2].marks[4] = "X";
  rows[3].marks = Array(14).fill("O");
  const { week, issues } = mergeVisionResult(s, "2026-09-28", true, { rows }, 4, base);
  assert.equal(week.att[floor4[2].id][4], "X");
  assert.equal(week.att[floor4[3].id][14], "?");
  assert.equal(week.att[floor4[19].id][0], "?");
  assert.ok(issues.some((t) => t.includes("4층 명단은 20명인데 사진에서 19줄")));
  // 3층 학생(s06) 기록은 바뀌지 않음
  assert.deepEqual(week.att.s06, base.att.s06);
});

test("좌석 배치도 출결표 병합: 그날 그 층 칸만 바꾸고 문제를 알려줍니다", () => {
  const s = buildSeedState();
  const base = s.weeks["2026-09-28"];
  const floor3 = s.students.filter((x) => x.floor === 3);
  const seats = floor3.slice(0, 19).map((st) => ({ seat: st.seat, name: st.name, marks: ["O", "O", "O"] }));
  seats[2].marks = ["X", "?", "O"];
  seats[4].marks = ["O", "O"];
  seats[6].name = floor3[7].name; // 7번 칸 이름이 8번 학생 이름으로 읽힘
  const r = mergeSeatVision(s, "2026-09-30", 3, { seats }, base);
  assert.equal(r.weekStart, "2026-09-28");
  assert.equal(r.day, 2);
  const id3 = floor3[2].id;
  assert.deepEqual(r.week.att[id3].slice(6, 9), ["X", "?", "O"]);
  assert.equal(r.week.att[floor3[4].id][8], "?");
  assert.deepEqual(r.week.att[floor3[19].id].slice(6, 9), ["?", "?", "?"]);
  assert.ok(r.issues.some((t) => t.includes("3층은 20석인데 사진에서 19석")));
  assert.ok(r.issues.some((t) => t.includes("7번 좌석 이름이")));
  // 다른 요일(월요일)은 그대로
  assert.deepEqual(r.week.att.s06.slice(0, 3), base.att.s06.slice(0, 3));
  // 4층은 그대로
  assert.deepEqual(r.week.att.s34, base.att.s34);
  assert.throws(() => mergeSeatVision(s, "2026-10-03", 3, { seats }, base));
});

test("기타 도우미", () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.equal(checkDraftAmounts("이번 주 7,000원, 누적 17,000원", [7000, 17000]).ok, true);
  assert.equal(checkDraftAmounts("이번 주 7,000원", [7000, 17000]).ok, false);
  assert.equal(weekLabel("2026-09-28"), "10월 1주차 (9/28~10/2)");
  assert.equal(weekLabel("2026-08-31"), "9월 1주차 (8/31~9/4)");
  assert.equal(humanizeDates("[고시반] 2026-09-28 주차 출결 경고"), "[고시반] 10월 1주차 (9/28~10/2) 출결 경고");
  assert.equal(humanizeDates("2026-09-30 저녁 결석"), "9/30(수) 저녁 결석");
  assert.equal(weekLabel("2026-09-14"), "9월 3주차 (9/14~9/18)");
  assert.equal(weekLabel("2026-09-21"), "9월 4주차 (9/21~9/25)");
  assert.equal(mondayOf("2026-10-01"), "2026-09-28");
});

test("도구: 공결증 반영 → 이미 승인된 주면 정정 필요 표시", () => {
  const s = buildSeedState();
  const r = executeTool(s, "apply_exemption", {
    student_id: "s04", week: "2026-09-21", day: "화", period: "아침", type: "공결증", reason: "병원",
  });
  assert.equal(r.applied, true);
  assert.equal(r.week_fine_after, "0원");
  assert.equal(r.needs_correction_mail, true);
  const again = executeTool(s, "apply_exemption", {
    student_id: "s04", week: "2026-09-21", day: "화", period: "아침", type: "공결증", reason: "병원",
  });
  assert.equal(again.applied, false);
  const bad = executeTool(s, "get_attendance", { student_id: "s99" });
  assert.ok(bad.error);
});

test("메일 초안: '2026-09-28' 같은 날짜 형식은 거절하고 다시 쓰게 합니다", () => {
  const s = buildSeedState();
  const bad = executeTool(s, "create_mail_draft", { student_id: "s06", week: "2026-09-28", kind: "경고", subject: "안내", body: "2026-09-28 주차 벌금 7,000원, 누적 17,000원" });
  assert.equal(bad.created, false);
  assert.ok(bad.error.includes("10월 1주차 (9/28~10/2)"));
  const ok = executeTool(s, "create_mail_draft", { student_id: "s06", week: "2026-09-28", kind: "경고", subject: "[고시반] 10월 1주차 (9/28~10/2) 안내", body: "9/28(월) 점심 결석. 이번 주 7,000원, 누적 17,000원" });
  assert.equal(ok.created, true);
  assert.equal(ok.amount_check, "일치");
});

test("메일 머리말·맺음말은 코드가 고정으로 붙이고, AI가 쓴 인사말은 뗍니다", () => {
  const ai = "안녕하세요, 고시반 출결 담당입니다.\n\n10월 1주차 (9/28~10/2) 이수빈 님의 출결 정산 내역을 안내해 드립니다.\n\n- 무단 결석 내역: 10/2(금) 점심\n- 이번 주 벌금: 1,000원\n- 누적 벌금: 1,000원\n\n공결증이 있으면 제출해 주세요. 감사합니다.";
  const out = wrapMailBody({}, "경고", ai);
  assert.ok(out.startsWith("안녕하세요, 미래인재센터 행정실입니다.\n\n10월 1주차"));
  assert.ok(out.endsWith(MAIL_DEFAULTS.mailClosing));
  assert.ok(!out.includes("고시반 출결 담당"));
  assert.equal(wrapMailBody({}, "경고", out), out); // 여러 번 감싸도 그대로
  const fix = wrapMailBody({}, "정정", "공결증이 확인되어 이번 주 벌금이 0원으로 정정되었습니다.");
  assert.ok(fix.includes("공결증이 확인되어")); // 정정 내용은 지우지 않음
  assert.ok(fix.endsWith(MAIL_DEFAULTS.mailClosingFix));
});

// Gemini 대신 정해진 순서로 답하는 가짜 모델로 Agent 반복 흐름을 시험합니다.
test("Agent 반복: 학생 찾기 → 면제 → 정정 메일 초안 → 최종 답변", async () => {
  const s = buildSeedState();
  const script = [
    { steps: [{ type: "thought", signature: "abc" }, { type: "function_call", id: "c1", name: "find_student", arguments: { name: "박지호" } }] },
    { steps: [{ type: "function_call", id: "c2", name: "apply_exemption", arguments: { student_id: "s04", week: "2026-09-21", day: "화", period: "아침", type: "공결증", reason: "병원 진료" } }] },
    { steps: [{ type: "function_call", id: "c3", name: "create_mail_draft", arguments: { student_id: "s04", week: "2026-09-21", kind: "정정", subject: "정정 안내", body: "공결증이 확인되어 이번 주 벌금이 0원으로 정정되었습니다." } }] },
    { steps: [{ type: "model_output", content: [{ type: "text", text: "박지호 님 면제 반영하고 정정 메일 초안을 만들었어요." }] }] },
  ];
  const sent = [];
  const events = [];
  const out = await runAgent({
    state: s,
    userText: "박지호 9/22 화요일 아침 공결증 왔어",
    callModel: async (body) => { sent.push(JSON.parse(JSON.stringify(body))); return script[sent.length - 1]; },
    onEvent: (e) => events.push(e.type),
  });
  assert.equal(out.text, "박지호 님 면제 반영하고 정정 메일 초안을 만들었어요.");
  assert.equal(sent.length, 4);
  // 두 번째 요청에는 모델의 thought(서명)와 함수 결과가 그대로 들어가야 함
  const second = sent[1].input;
  assert.equal(second[1].type, "thought");
  assert.equal(second[3].type, "function_result");
  assert.equal(second[3].call_id, "c1");
  const draft = s.drafts.find((d) => d.kind === "정정");
  assert.equal(draft.status, "승인 대기");
  assert.equal(draft.amountCheck, "일치");
  assert.deepEqual(events.filter((e) => e === "call").length, 3);
});

test("공결 반영 후 승인 대기 경고 메일과 확인 필요가 같이 정리됨", async () => {
  const { DAYS, PERIODS } = await import("../logic.js");
  const s = buildSeedState();
  const wk = "2026-09-28";
  s.settings.currentWeek = wk;
  const targets = weekSummary(s, wk).targets;
  const one = targets.find((r) => r.absences.length === 1 && !r.cleaningMiss); // 결석 1번뿐인 학생
  const many = targets.find((r) => r.absences.length >= 2);                   // 결석 여러 번인 학생
  for (const r of [one, many]) {
    const out = executeTool(s, "create_mail_draft", { student_id: r.sid, week: wk, kind: "경고", subject: "[고시반] 안내", body: `이번 주 벌금 ${r.total}원` });
    assert.equal(out.created, true);
  }
  const ex = (r) => { const slot = r.absences[0]; return { student_id: r.sid, week: wk, day: DAYS[Math.floor(slot / 3)], period: PERIODS[slot % 3], type: "공결증", reason: "병원" }; };

  // 1) 결석 1번뿐인 학생: 면제하면 경고 대상이 아니므로 대기 메일이 사라짐
  const r1 = executeTool(s, "apply_exemption", ex(one));
  assert.equal(r1.applied, true);
  assert.match(r1.pending_mail_removed, /삭제/);
  assert.equal(s.drafts.some((d) => d.sid === one.sid && d.status === "승인 대기"), false);

  // 2) 결석 여러 번인 학생: 여전히 대상이라 메일은 남지만 '다시 작성 필요'로 표시
  const r2 = executeTool(s, "apply_exemption", ex(many));
  assert.match(r2.pending_mail_outdated, /create_mail_draft/);
  const stale = s.drafts.find((d) => d.sid === many.sid && d.status === "승인 대기");
  assert.equal(stale.stale, true);
  // 새로 쓰면 교체되고 표시가 풀림
  executeTool(s, "create_mail_draft", { student_id: many.sid, week: wk, kind: "경고", subject: "[고시반] 안내", body: "새 금액" });
  const fresh = s.drafts.filter((d) => d.sid === many.sid && d.status === "승인 대기");
  assert.equal(fresh.length, 1);
  assert.ok(!fresh[0].stale);

  // 3) 판독 불가 칸을 고치면 그 학생의 '확인 필요'가 해결됨
  const unk = weekSummary(s, wk).rows.find((r) => r.unknown.length === 1 && !r.cleaningUnknown);
  executeTool(s, "flag_for_review", { student_id: unk.sid, note: "9/29(화) 아침 칸 판독 불가" });
  const slot = unk.unknown[0];
  const r3 = executeTool(s, "set_attendance", { student_id: unk.sid, week: wk, day: DAYS[Math.floor(slot / 3)], period: PERIODS[slot % 3], value: "O" });
  assert.match(r3.reviews_resolved, /1건/);
  assert.equal(s.reviews.filter((r) => r.sid === unk.sid && r.status === "확인 필요").length, 0);
});
