// AI Agent: Gemini에게 도구(함수)를 쥐여주고, 자연어 지시에 맞춰 스스로 골라 쓰게 합니다.
// 흐름: 지시 → Gemini가 도구 선택 → 이 코드가 도구 실행 → 결과를 다시 Gemini에게 → 반복 → 최종 답변
import {
  DAYS, PERIODS, slotIndex, slotLabel, slotDate, weekLabel, won,
  studentWeek, cumulativeTotal, weekSummary, matchStudent, findExemption,
  weekHasApprovedMail, checkDraftAmounts, newId, sortedWeeks, wrapMailBody, syncStudent,
} from "./logic.js";

// 경고 대상이 많으면 메일 초안만 수십 번 써야 해서 넉넉하게 둬요
const MAX_STEPS = 40;

const weekParam = {
  type: "string",
  description: "주의 시작 월요일 날짜 (YYYY-MM-DD). 비우면 현재 정산 주.",
};
const sidParam = { type: "string", description: "find_student로 얻은 학생 id (예: s03)" };

export const TOOL_DECLARATIONS = [
  {
    type: "function",
    name: "find_student",
    description:
      "학생을 찾는다. 1차 이름, 2차 시험 유형, 3차 학번 순서로 구분한다. hint에 사용자가 말한 시험 유형·학번·층을 띄어쓰기로 모두 넣는다. 결과가 ambiguous면 추측하지 말고, 사용자에게 아직 모르는 정보(시험 유형 → 학번 순)를 물어본다.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "학생 이름" },
        hint: { type: "string", description: "선택. 시험 유형, 학번, 층을 띄어쓰기로 여러 개 넣을 수 있음 (예: '7급 공무원 F367104', '변리사', '4층')" },
      },
      required: ["name"],
    },
  },
  {
    type: "function",
    name: "get_week_summary",
    description:
      "한 주의 전체 정산 요약. 학생별 이번 주 벌금, 누적 벌금, 무단 결석 칸, 면제된 칸, 판독 불가(?) 칸, 경고 대상 여부를 돌려준다. 금액은 코드가 계산한 정확한 값이다.",
    parameters: { type: "object", properties: { week: weekParam } },
  },
  {
    type: "function",
    name: "get_attendance",
    description: "학생 1명의 특정 주 출결 15칸, 청소 여부, 면제 기록, 이번 주/누적 벌금을 조회한다.",
    parameters: {
      type: "object",
      properties: { student_id: sidParam, week: weekParam },
      required: ["student_id"],
    },
  },
  {
    type: "function",
    name: "apply_exemption",
    description:
      "사전고지나 공결증이 확인된 칸을 면제 처리하고 벌금을 다시 계산한다. 이미 경고 메일이 승인된 주라면 결과에 needs_correction_mail=true가 나오므로 정정 메일 초안을 만든다.",
    parameters: {
      type: "object",
      properties: {
        student_id: sidParam,
        week: weekParam,
        day: { type: "string", enum: DAYS, description: "요일" },
        period: { type: "string", enum: [...PERIODS, "청소"], description: "출결 시간대 또는 청소" },
        type: { type: "string", enum: ["사전고지", "공결증"] },
        reason: { type: "string", description: "면제 사유 요약" },
      },
      required: ["student_id", "period", "type", "reason"],
    },
  },
  {
    type: "function",
    name: "set_attendance",
    description: "출결 기록을 바로잡는다 (예: 판독 불가 칸 확인, 잘못 체크된 칸 수정). 사람이 명시적으로 알려준 경우에만 쓴다.",
    parameters: {
      type: "object",
      properties: {
        student_id: sidParam,
        week: weekParam,
        day: { type: "string", enum: DAYS },
        period: { type: "string", enum: [...PERIODS, "청소"] },
        value: { type: "string", enum: ["O", "X"], description: "O=출석, X=결석" },
      },
      required: ["student_id", "day", "period", "value"],
    },
  },
  {
    type: "function",
    name: "create_mail_draft",
    description:
      "학생에게 보낼 메일 초안을 만든다. 발송은 하지 않고 승인 대기 목록에 올린다. 이메일 주소는 코드가 명단에서 자동으로 붙이므로 쓰지 않는다. 본문에는 get_week_summary나 get_attendance에서 받은 이번 주 벌금과 누적 벌금 금액을 '1,000원' 형식으로 반드시 그대로 적는다.",
    parameters: {
      type: "object",
      properties: {
        student_id: sidParam,
        week: weekParam,
        kind: { type: "string", enum: ["경고", "정정"], description: "경고=벌금 안내, 정정=면제 반영 후 정정 안내" },
        subject: { type: "string" },
        body: { type: "string", description: "인사말과 맺음말은 쓰지 말고 안내 내용만 쓴다(인사말·맺음말은 코드가 붙인다). 형식: 첫 줄 '{week_label} {이름} 님의 출결 정산 내역을 안내해 드립니다.', 빈 줄, '- 무단 결석 내역: 9/30(수) 저녁, ...'(청소 불참이 있으면 '- 청소 불참: 1회' 줄 추가), '- 이번 주 벌금: 1,000원', '- 누적 벌금: 1,000원'. 정정 메일은 무엇이 면제되어 금액이 어떻게 바뀌었는지 쓴다." },
      },
      required: ["student_id", "kind", "subject", "body"],
    },
  },
  {
    type: "function",
    name: "flag_for_review",
    description: "AI가 확실히 판단할 수 없는 일(동명이인, 판독 불가 칸, 애매한 사유 등)을 사람이 확인하도록 '확인 필요' 목록에 올린다.",
    parameters: {
      type: "object",
      properties: {
        student_id: { type: "string", description: "선택. 관련 학생 id" },
        note: { type: "string", description: "무엇을 확인해야 하는지" },
        about: { type: "string", enum: ["출결표 칸", "기타"], description: "출결표의 판독 불가·애매한 칸 때문이면 '출결표 칸', 동명이인·사유 확인 등 그 밖의 일이면 '기타'" },
      },
      required: ["note"],
    },
  },
];

export function systemPrompt(state) {
  const cur = state.settings.currentWeek;
  return [
    "너는 학교 고시반 출결·벌금 업무를 돕는 AI Agent다. 사용자는 출결 담당 근로생이다.",
    `학생은 ${state.students.length}명이고 3층과 4층에 나뉘어 앉는다. 학번은 D 또는 F로 시작하는 7자리다.`,
    `벌금 규칙: 하루 3회(아침/점심/저녁), 주 5일 출결. 무단 결석 1회 ${won(state.settings.finePerAbsence)}. 2주에 한 번 있는 청소에 무단 불참하면 1회 ${won(state.settings.finePerCleaning)}. 사전고지를 했거나 공결증을 제출하면 면제.`,
    "출결은 출석과 결석 두 가지뿐이다. 지각이라는 구분은 없고, 늦게 온 것도 결석이다. 사용자가 '늦게 왔다'고 하면 결석으로 다루고, 늦은 것만으로는 면제하지 않는다. 메일에도 '지각'이라는 말을 쓰지 않는다.",
    `경고 메일 대상: 이번 주 벌금이 ${won(state.settings.warnMin)} 이상인 학생.`,
    `현재 정산 주: ${cur} (${weekLabel(cur)}). 기록된 주: ${sortedWeeks(state).join(", ")}.`,
    "원칙:",
    "1. 금액은 절대 직접 계산하거나 지어내지 말고 도구 결과의 숫자만 쓴다.",
    "2. 학생은 항상 find_student로 먼저 찾는다. 동명이인이면 추측하지 말고 작업을 멈춘 뒤, 사용자에게 시험 유형을 묻고 그래도 겹치면 학번을 묻는다. 후보의 학번은 사용자에게 먼저 알려주지 않는다. 사용자가 답을 모르면 flag_for_review로 넘긴다.",
    "3. 메일 본문에는 인사말과 맺음말을 쓰지 않는다(코드가 붙인다). 메일은 초안까지만 만든다. 발송은 사람이 승인한다. 이메일 주소는 쓰지 않는다.",
    "4. '정산해줘' 요청이면: get_week_summary → 경고 대상마다 create_mail_draft(kind=경고) → 판독 불가 칸이 있으면 flag_for_review(about=출결표 칸) → 결과 보고.",
    "5. 공결증/사전고지 반영 요청이면: find_student → apply_exemption → needs_correction_mail이 true면 create_mail_draft(kind=정정). pending_mail_outdated가 있으면 그 주의 경고 메일을 create_mail_draft(kind=경고)로 새 금액에 맞게 다시 만든다. pending_mail_removed가 있으면 메일이 빠졌다고 보고한다. 출결 수정(set_attendance) 뒤에도 똑같이 한다.",
    "6. 주를 말할 때는 도구 결과의 week_label(예: '10월 1주차 (9/28~10/2)')을 그대로 쓴다. '2026-09-28 주차'처럼 날짜를 그대로 쓰지 않는다. 메일 제목 예: '[고시반] 10월 1주차 (9/28~10/2) 출결 벌금 안내'.",
    "7. 마지막 답변은 한국어로 짧게, 무엇을 했고 사람이 확인할 것이 무엇인지 정리한다.",
  ].join("\n");
}

// ---------- 도구 실행 ----------

function resolveWeek(state, week) {
  const wk = week || state.settings.currentWeek;
  if (!state.weeks[wk]) {
    const weeks = sortedWeeks(state);
    throw new Error(weeks.length ? `${weekLabel(wk)} 출결 기록이 없습니다. 기록된 주: ${weeks.map(weekLabel).join(", ")}` : "아직 출결 기록이 하나도 없습니다. 출결표 사진을 먼저 읽어 주세요. 대화창의 ＋ 버튼으로 사진을 올릴 수 있습니다.");
  }
  return wk;
}
function getStudent(state, sid) {
  const s = state.students.find((x) => x.id === sid);
  if (!s) throw new Error(`학생 id ${sid}를 찾을 수 없습니다. find_student를 먼저 쓰세요.`);
  return s;
}
function toSlot(day, period) {
  if (period === "청소") return "clean";
  const d = DAYS.indexOf(day);
  const p = PERIODS.indexOf(period);
  if (d < 0 || p < 0) throw new Error("요일(월~금)과 시간대(아침/점심/저녁/청소)를 확인하세요.");
  return slotIndex(d, p);
}
// 면제·출결 수정 뒤 승인 대기 메일과 확인 필요 항목 정리 결과를 Agent에게 알려줘요
function followUp(state, sid) {
  const r = syncStudent(state, sid);
  const out = {};
  if (r.removed.length) out.pending_mail_removed = `더 이상 경고 대상이 아니어서 승인 대기 중이던 경고 메일을 삭제함: ${r.removed.map(weekLabel).join(", ")}`;
  if (r.stale.length) out.pending_mail_outdated = `승인 대기 중인 경고 메일의 금액이 바뀜: ${r.stale.map(weekLabel).join(", ")}. create_mail_draft(kind=경고)로 새 금액의 초안을 다시 만들 것`;
  if (r.resolved) out.reviews_resolved = `판독 불가 칸이 모두 확인되어 '확인 필요' ${r.resolved}건을 해결 처리함`;
  return out;
}
function describe(state, sid, week) {
  const r = studentWeek(state, sid, week);
  const lab = (slot) => `${slotDate(week, slot)} ${slotLabel(slot).split(" ")[1]}`;
  return {
    week, week_label: weekLabel(week),
    absences: r.absences.map(lab),
    exempted: r.exempted.map(lab).concat(r.cleaningExempt ? ["청소"] : []),
    unreadable: r.unknown.map(lab).concat(r.cleaningUnknown ? ["청소"] : []),
    cleaning_week: Boolean(state.weeks[week].cleaning),
    cleaning_missed: r.cleaningMiss,
    week_fine: won(r.total),
    cumulative_fine: won(cumulativeTotal(state, sid, week)),
    is_warning_target: r.total > 0 && r.total >= state.settings.warnMin,
  };
}

export const TOOL_IMPL = {
  find_student(state, { name, hint }) {
    const m = matchStudent(state, name, hint);
    const brief = (s) => ({ id: s.id, name: s.name, exam: s.exam, student_no: s.studentNo, place: `${s.floor}층 ${s.seat}번` });
    if (m.status === "ok") return { status: "ok", student: brief(m.student), filtering: m.steps };
    if (m.status === "none") return { status: "none", message: `'${name}' 학생이 명단에 없습니다.`, filtering: m.steps };
    const sameExam = new Set(m.candidates.map((c) => c.exam)).size === 1;
    return {
      status: "ambiguous",
      filtering: m.steps,
      message: sameExam
        ? `동명이인 ${m.candidates.length}명이 시험 유형까지 같습니다. 사용자에게 학번을 물어보세요.`
        : `동명이인 ${m.candidates.length}명입니다. 사용자에게 어떤 시험을 준비하는 학생인지 먼저 물어보세요.`,
      candidates: m.candidates.map((c) => ({ name: c.name, exam: c.exam, place: `${c.floor}층 ${c.seat}번` })),
    };
  },

  get_week_summary(state, { week }) {
    const wk = resolveWeek(state, week);
    const sum = weekSummary(state, wk);
    return {
      week: wk, week_label: weekLabel(wk), cleaning_week: sum.cleaning,
      total_fine: won(sum.totalFine),
      warning_targets: sum.targets.map((r) => r.student.id),
      students: sum.rows
        .filter((r) => r.total > 0 || r.unknown.length || r.cleaningUnknown || r.exempted.length || r.cleaningExempt)
        .map((r) => ({ id: r.student.id, name: r.student.name, exam: r.student.exam, place: `${r.student.floor}층 ${r.student.seat}번`, ...describe(state, r.student.id, wk) })),
      note: "목록에 없는 학생은 이번 주 결석·벌금이 없습니다.",
    };
  },

  get_attendance(state, { student_id, week }) {
    const s = getStudent(state, student_id);
    const wk = resolveWeek(state, week);
    const marks = state.weeks[wk].att[s.id];
    const grid = {};
    DAYS.forEach((d, di) => {
      grid[`${slotDate(wk, di * 3)}`] = PERIODS.map((p, pi) => `${p}:${marks[slotIndex(di, pi)]}`).join(" ");
    });
    return {
      student: { id: s.id, name: s.name, exam: s.exam }, attendance: grid,
      cleaning: state.weeks[wk].clean[s.id],
      exemptions: state.exemptions.filter((e) => e.sid === s.id && e.week === wk)
        .map((e) => ({ slot: slotLabel(e.slot), type: e.type, reason: e.reason })),
      ...describe(state, s.id, wk),
      legend: "O=출석, X=결석, ?=판독 불가, -=청소 없는 주",
    };
  },

  apply_exemption(state, { student_id, week, day, period, type, reason }) {
    const s = getStudent(state, student_id);
    const wk = resolveWeek(state, week);
    if (period !== "청소" && !day) throw new Error("요일을 알려주세요.");
    const slot = toSlot(day, period);
    const w = state.weeks[wk];
    const mark = slot === "clean" ? w.clean[s.id] : w.att[s.id][slot];
    const where = slot === "clean" ? "청소" : `${slotDate(wk, slot)} ${period}`;
    if (mark !== "X") {
      return { applied: false, message: `${s.name}의 ${where}은(는) 결석 기록이 아닙니다(기록: ${mark}). 면제할 벌금이 없습니다.` };
    }
    if (findExemption(state, s.id, wk, slot)) {
      return { applied: false, message: `${where}은(는) 이미 면제 처리되어 있습니다.` };
    }
    const before = studentWeek(state, s.id, wk).total;
    state.exemptions.push({ id: newId("e"), sid: s.id, week: wk, slot, type, reason, createdAt: new Date().toISOString() });
    const after = studentWeek(state, s.id, wk).total;
    const corr = weekHasApprovedMail(state, s.id, wk);
    return {
      applied: true, student: s.name, where, type,
      week_fine_before: won(before), week_fine_after: won(after),
      cumulative_fine_after: won(cumulativeTotal(state, s.id, wk)),
      needs_correction_mail: corr,
      message: corr ? "이 주의 경고 메일이 이미 승인되었습니다. 정정 메일 초안이 필요합니다." : "면제 반영 완료.",
      ...followUp(state, s.id),
    };
  },

  set_attendance(state, { student_id, week, day, period, value }) {
    const s = getStudent(state, student_id);
    const wk = resolveWeek(state, week);
    const slot = toSlot(day, period);
    const w = state.weeks[wk];
    if (slot === "clean" && !w.cleaning) throw new Error("이 주는 청소가 없는 주입니다.");
    const before = slot === "clean" ? w.clean[s.id] : w.att[s.id][slot];
    if (slot === "clean") w.clean[s.id] = value;
    else w.att[s.id][slot] = value;
    return { updated: true, student: s.name, where: slot === "clean" ? "청소" : `${slotDate(wk, slot)} ${period}`, before, after: value, ...describe(state, s.id, wk), ...followUp(state, s.id) };
  },

  create_mail_draft(state, { student_id, week, kind, subject, body }) {
    const s = getStudent(state, student_id);
    const wk = resolveWeek(state, week);
    // 날짜를 '2026-09-28'처럼 그대로 쓰면 초안을 받지 않고 다시 쓰게 해요
    if (/\d{4}-\d{1,2}-\d{1,2}/.test(`${subject} ${body}`)) {
      return {
        created: false,
        error: `제목이나 본문에 '2026-09-28' 같은 날짜 형식이 있습니다. 주는 '${weekLabel(wk)}'처럼, 날짜는 '9/30(수)'처럼 바꿔서 다시 create_mail_draft를 호출하세요.`,
      };
    }
    const r = studentWeek(state, s.id, wk);
    const cum = cumulativeTotal(state, s.id, wk);
    const check = kind === "경고" ? checkDraftAmounts(body, [r.total, cum]) : checkDraftAmounts(body, [r.total]);
    // 같은 학생·주·종류의 대기 초안이 있으면 새 초안으로 교체
    state.drafts = state.drafts.filter((d) => !(d.sid === s.id && d.week === wk && d.kind === kind && d.status === "승인 대기"));
    const draft = {
      id: newId("d"), sid: s.id, week: wk, kind, status: "승인 대기",
      subject, body: wrapMailBody(state.settings, kind, body), weekFine: r.total, cumulative: cum,
      amountCheck: check.ok ? "일치" : `금액 확인 필요 (${check.missing.map(won).join(", ")} 누락)`,
      createdAt: new Date().toISOString(),
    };
    state.drafts.push(draft);
    return { created: true, draft_id: draft.id, to: `${s.name} <${s.email}>`, amount_check: draft.amountCheck };
  },

  flag_for_review(state, { student_id, note, about }) {
    // 출결표 칸 때문에 올린 건이면, 사람이 그 칸을 다 고쳤을 때 자동으로 해결 처리돼요
    const sid = student_id || null;
    const hasUnknown = sid && sortedWeeks(state).some((wk) => { const r = studentWeek(state, sid, wk); return r.unknown.length > 0 || r.cleaningUnknown; });
    const kind = about === "출결표 칸" || about === "기타" ? about : hasUnknown ? "출결표 칸" : "기타";
    const item = { id: newId("r"), sid, note, about: kind, status: "확인 필요", createdAt: new Date().toISOString() };
    state.reviews.push(item);
    return { flagged: true, id: item.id };
  },
};

export function executeTool(state, name, args) {
  const fn = TOOL_IMPL[name];
  if (!fn) return { error: `알 수 없는 도구: ${name}` };
  try {
    return fn(state, args || {});
  } catch (e) {
    return { error: e.message };
  }
}

// ---------- Gemini 응답 해석 ----------

export function textOf(response) {
  if (typeof response?.output_text === "string" && response.output_text) return response.output_text;
  const parts = [];
  for (const step of response?.steps || []) {
    if (step.type === "thought" || step.type === "function_call" || step.type === "user_input") continue;
    const content = Array.isArray(step.content) ? step.content : [];
    for (const c of content) if (c && typeof c.text === "string") parts.push(c.text);
  }
  return parts.join("\n").trim();
}

export function functionCallsOf(response) {
  return (response?.steps || []).filter((s) => s.type === "function_call");
}

// callModel(body) → Gemini 응답 JSON. state는 도구가 직접 수정합니다.
// onEvent({type: "call"|"result"|"final"|"error", ...})로 화면에 진행 상황을 알립니다.
export async function runAgent({ state, userText, history = [], callModel, onEvent = () => {} }) {
  const input = [...history];
  const first = input.length === 0;
  input.push({
    type: "user_input",
    content: [{ type: "text", text: first ? `${systemPrompt(state)}\n\n[사용자 지시]\n${userText}` : userText }],
  });

  for (let i = 0; i < MAX_STEPS; i++) {
    const response = await callModel({ input, tools: TOOL_DECLARATIONS });
    const steps = Array.isArray(response?.steps) ? response.steps : [];
    input.push(...steps.filter((s) => s.type !== "user_input"));
    const calls = functionCallsOf(response);
    if (calls.length === 0) {
      const text = textOf(response) || "(응답이 비어 있어요)";
      onEvent({ type: "final", text });
      return { text, history: input };
    }
    for (const call of calls) {
      const args = call.arguments || {};
      onEvent({ type: "call", name: call.name, args });
      const result = executeTool(state, call.name, args);
      onEvent({ type: "result", name: call.name, result });
      input.push({
        type: "function_result",
        name: call.name,
        call_id: call.id,
        result: [{ type: "text", text: JSON.stringify(result) }],
      });
    }
  }
  const text = "도구 사용 단계가 너무 많아 멈췄어요. 지시를 조금 더 구체적으로 해 주세요.";
  onEvent({ type: "error", text });
  return { text, history: input };
}
