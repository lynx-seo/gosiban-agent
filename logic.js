// 벌금 계산과 데이터 처리 규칙. LLM이 아니라 코드가 계산합니다.
// 브라우저와 테스트(node)에서 함께 쓰는 순수 함수 모음입니다.

export const DAYS = ["월", "화", "수", "목", "금"];
export const PERIODS = ["아침", "점심", "저녁"];

export const slotIndex = (day, period) => day * 3 + period;
export const slotLabel = (slot) =>
  slot === "clean" ? "청소" : `${DAYS[Math.floor(slot / 3)]} ${PERIODS[slot % 3]}`;

export function parseDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function isoDate(date) {
  return date.toISOString().slice(0, 10);
}
export function addDays(iso, n) {
  const d = parseDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDate(d);
}
export function mondayOf(iso) {
  const d = parseDate(iso);
  const dow = (d.getUTCDay() + 6) % 7; // 월=0
  d.setUTCDate(d.getUTCDate() - dow);
  return isoDate(d);
}
export function slotDate(week, slot) {
  if (slot === "clean") return null;
  const iso = addDays(week, Math.floor(slot / 3));
  const d = parseDate(iso);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${DAYS[Math.floor(slot / 3)]})`;
}
// "N월 M주차": 그 주의 목요일이 속한 달 기준 (8/31~9/4 → 9월 1주차, 9/28~10/2 → 10월 1주차)
export function weekOfMonth(week) {
  const thu = parseDate(addDays(week, 3));
  return { month: thu.getUTCMonth() + 1, nth: Math.ceil(thu.getUTCDate() / 7) };
}
export function weekRange(week) {
  const s = parseDate(week);
  const e = parseDate(addDays(week, 4));
  return `${s.getUTCMonth() + 1}/${s.getUTCDate()}~${e.getUTCMonth() + 1}/${e.getUTCDate()}`;
}
export function weekLabel(week) {
  const { month, nth } = weekOfMonth(week);
  return `${month}월 ${nth}주차 (${weekRange(week)})`;
}
// '2026-09-28 주차' 같은 날짜 원본 형식을 사람이 읽기 좋은 형식으로 바꿔요 (예전에 만든 메일 초안 정리용)
export function humanizeDates(text, week) {
  const WD = ["일", "월", "화", "수", "목", "금", "토"];
  const short = (y, m, d) => {
    const dt = new Date(Date.UTC(+y, +m - 1, +d));
    return `${+m}/${+d}(${WD[dt.getUTCDay()]})`;
  };
  return String(text || "")
    .replace(/(\d{4})-(\d{1,2})-(\d{1,2})\s*(주차|주)/g, (_, y, m, d) => {
      const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      return weekLabel(mondayOf(iso));
    })
    .replace(/(\d{4})-(\d{1,2})-(\d{1,2})/g, (_, y, m, d) => short(y, m, d));
}
// ---------- 메일 머리말·맺음말 (코드가 고정으로 붙여요) ----------
export const MAIL_DEFAULTS = {
  mailGreeting: "안녕하세요, 미래인재센터 행정실입니다.",
  mailClosing: "공결 사유가 있으신 경우 증빙서류를 익일 오후 6시 이전까지 메일로 제출해 주시기 바랍니다. 문의 사항이 있으시면 편하게 연락 바랍니다. 감사합니다.",
  mailClosingFix: "문의 사항이 있으시면 편하게 연락 바랍니다. 감사합니다.",
};

// AI가 쓴 본문에서 인사말·맺음말을 떼고, 설정에 저장된 머리말·맺음말로 감싸요
export function wrapMailBody(settings, kind, body) {
  const st = { ...MAIL_DEFAULTS, ...(settings || {}) };
  const lines = String(body || "").replace(/\r/g, "").split("\n");
  const isHead = (l) => /^\s*(안녕하세요|고시반 출결 담당|미래인재센터|행정실)/.test(l) || l.trim() === st.mailGreeting.trim();
  const isTail = (l) => /감사합니다|연락 바랍니다|연락 주시기|문의 ?사항/.test(l) || (/증빙|공결/.test(l) && /제출해|제출 바랍니다|제출하여|제출 부탁/.test(l));
  while (lines.length && (!lines[0].trim() || isHead(lines[0]))) lines.shift();
  while (lines.length && (!lines.at(-1).trim() || isTail(lines.at(-1)))) lines.pop();
  const middle = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const closing = kind === "정정" ? st.mailClosingFix : st.mailClosing;
  return [st.mailGreeting, middle, closing].filter((t) => String(t || "").trim()).join("\n\n");
}

export const won = (n) => `${Number(n || 0).toLocaleString("ko-KR")}원`;

export function sortedWeeks(state) {
  return Object.keys(state.weeks).sort();
}

export function findExemption(state, sid, week, slot) {
  return state.exemptions.find(
    (e) => e.sid === sid && e.week === week && String(e.slot) === String(slot)
  );
}

// 한 주의 학생 1명 벌금 계산
export function studentWeek(state, sid, week) {
  const w = state.weeks[week];
  const { finePerAbsence, finePerCleaning } = state.settings;
  const r = {
    sid, week, absences: [], exempted: [], unknown: [],
    cleaningMiss: false, cleaningExempt: false, cleaningUnknown: false,
    absenceFine: 0, cleaningFine: 0, total: 0,
  };
  if (!w || !w.att[sid]) return r;
  w.att[sid].forEach((mark, slot) => {
    if (mark === "X") {
      if (findExemption(state, sid, week, slot)) r.exempted.push(slot);
      else r.absences.push(slot);
    } else if (mark === "?") r.unknown.push(slot);
  });
  if (w.cleaning) {
    const c = w.clean[sid];
    if (c === "X") {
      if (findExemption(state, sid, week, "clean")) r.cleaningExempt = true;
      else r.cleaningMiss = true;
    } else if (c === "?") r.cleaningUnknown = true;
  }
  r.absenceFine = r.absences.length * finePerAbsence;
  r.cleaningFine = r.cleaningMiss ? finePerCleaning : 0;
  r.total = r.absenceFine + r.cleaningFine;
  return r;
}

export function cumulativeTotal(state, sid, uptoWeek) {
  return sortedWeeks(state)
    .filter((wk) => !uptoWeek || wk <= uptoWeek)
    .reduce((sum, wk) => sum + studentWeek(state, sid, wk).total, 0);
}

export function weekSummary(state, week) {
  const rows = state.students.map((s) => {
    const r = studentWeek(state, s.id, week);
    return { ...r, student: s, cumulative: cumulativeTotal(state, s.id, week) };
  });
  const warnMin = state.settings.warnMin;
  return {
    week,
    exists: Boolean(state.weeks[week]),
    cleaning: Boolean(state.weeks[week]?.cleaning),
    rows,
    totalFine: rows.reduce((a, r) => a + r.total, 0),
    targets: rows.filter((r) => r.total >= warnMin && r.total > 0),
    exemptedCount: rows.reduce((a, r) => a + r.exempted.length + (r.cleaningExempt ? 1 : 0), 0),
    unknownCount: rows.reduce((a, r) => a + r.unknown.length + (r.cleaningUnknown ? 1 : 0), 0),
  };
}

// 이름 대조: 이름으로 찾고, 동명이인이면 시험 유형/학번/층으로 구분, 그래도 모호하면 확인 필요
// 신원 구분: 1차 이름 → 2차 시험 유형 → 3차 학번(또는 층). 그래도 안 되면 확인 필요
// hint에는 시험 유형, 학번, 층을 띄어쓰기로 여러 개 넣을 수 있어요 (예: "7급 공무원 F367104")
export function matchStudent(state, name, hint = "") {
  const clean = (t) => String(t || "").replace(/\s/g, "");
  let cands = state.students.filter((s) => clean(s.name) === clean(name));
  const steps = [`1차 이름 '${clean(name)}': ${cands.length}명`];
  if (cands.length === 0) return { status: "none", candidates: [], steps };
  if (cands.length === 1) return { status: "ok", student: cands[0], candidates: cands, steps };
  const tokens = String(hint || "").split(/[\s,/()]+/).filter(Boolean);
  const byExam = (t) => (s) => clean(s.exam).includes(t) || (t.length > 2 && t.includes(clean(s.exam)));
  const byNo = (t) => (s) => s.studentNo === t.toUpperCase();
  const byFloor = (t) => (s) => t === `${s.floor}층` || t === String(s.floor) + "F";
  const narrow = (label, test) => {
    for (const t of tokens) {
      const next = cands.filter(test(t));
      if (next.length && next.length < cands.length) {
        cands = next;
        steps.push(`${label} '${t}': ${cands.length}명`);
      }
      if (cands.length === 1) return true;
    }
    return false;
  };
  if (narrow("2차 시험 유형", byExam) || narrow("3차 학번", byNo) || narrow("3차 층", byFloor))
    return { status: "ok", student: cands[0], candidates: cands, steps };
  return { status: "ambiguous", candidates: cands, steps };
}

export function weekHasApprovedMail(state, sid, week) {
  return state.drafts.some((d) => d.sid === sid && d.week === week && d.status === "승인됨");
}

// 출결이나 면제가 바뀐 뒤, 그 학생의 '승인 대기' 경고 메일과 '확인 필요' 항목을 맞춰요.
// - 더 이상 경고 대상이 아니면 대기 중인 경고 메일을 지워요.
// - 아직 대상이지만 금액이 바뀌었으면 '다시 작성 필요'로 표시해요(승인 못 하게).
// - 판독 불가 칸이 다 풀렸으면 그 학생의 판독 관련 '확인 필요'를 해결 처리해요.
// remove=false(좌석 화면에서 손으로 고칠 때)면 지우지 않고 '다시 작성 필요'로만 표시해요.
const CELL_NOTE = /판독|확인 불가|알아볼|흐리|흐려|흐릿|애매|빈칸|물음표|\?|원본|읽기 어려|읽을 수 없|못 읽/;

export function syncStudent(state, sid, { remove = true } = {}) {
  const out = { removed: [], stale: [], resolved: 0 };
  const warnMin = state.settings.warnMin;
  state.drafts = state.drafts.filter((d) => {
    if (d.sid !== sid || d.kind !== "경고" || d.status !== "승인 대기") return true;
    const total = studentWeek(state, sid, d.week).total;
    const notTarget = total <= 0 || total < warnMin;
    if (notTarget && remove) { out.removed.push(d.week); return false; }
    const cum = cumulativeTotal(state, sid, d.week);
    d.stale = notTarget || total !== d.weekFine || cum !== d.cumulative;
    if (d.stale) out.stale.push(d.week);
    return true;
  });
  const stillUnknown = sortedWeeks(state).some((wk) => {
    const r = studentWeek(state, sid, wk);
    return r.unknown.length > 0 || r.cleaningUnknown;
  });
  if (!stillUnknown) {
    for (const r of state.reviews) {
      if (r.sid !== sid || r.status !== "확인 필요") continue;
      // 출결표 칸 때문에 올라온 건만 해결 (예전 기록은 문구로 판단)
      const aboutCells = r.about ? r.about === "출결표 칸" : CELL_NOTE.test(r.note || "");
      if (aboutCells) { r.status = "해결"; r.resolvedAt = new Date().toISOString(); out.resolved++; }
    }
  }
  return out;
}

// 메일 본문에 코드가 계산한 금액이 정확히 들어 있는지 검사 (LLM 실수 방지)
export function checkDraftAmounts(body, amounts) {
  const text = String(body || "").replace(/\s/g, "");
  const missing = amounts.filter((n) => {
    const a = Number(n).toLocaleString("ko-KR") + "원";
    const b = String(n) + "원";
    return !(text.includes(a) || text.includes(b));
  });
  return { ok: missing.length === 0, missing };
}

export function newId(prefix) {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function blankWeek(state, week, cleaning) {
  const att = {};
  const clean = {};
  for (const s of state.students) {
    att[s.id] = Array(15).fill("O");
    clean[s.id] = cleaning ? "O" : "-";
  }
  return { start: week, cleaning, att, clean };
}

export const studentsOnFloor = (state, floor) =>
  floor ? state.students.filter((s) => s.floor === Number(floor)) : state.students;

export const placeLabel = (s) => (s.floor ? `${s.floor}층 ${s.seat}번` : "");

// 사진 인식 결과(JSON)를 명단과 대조해 출결 데이터로 바꿉니다.
// 출결표는 층별로 한 장씩이라, 해당 층 학생 줄만 바꾸고 다른 층 기록은 그대로 둡니다.
export function mergeVisionResult(state, week, cleaning, result, floor, base) {
  const draft = base ? JSON.parse(JSON.stringify(base)) : blankWeek(state, week, cleaning);
  draft.cleaning = cleaning;
  for (const s of state.students) {
    if (!draft.att[s.id]) draft.att[s.id] = Array(15).fill("O");
    if (!cleaning) draft.clean[s.id] = "-";
    else if (!draft.clean[s.id] || draft.clean[s.id] === "-") draft.clean[s.id] = "O";
  }
  const roster = studentsOnFloor(state, floor);
  const issues = [];
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  const seen = new Set();
  const norm = (m) => {
    const t = String(m ?? "").trim().toUpperCase();
    if (["O", "○", "V", "✓", "출"].includes(t)) return "O";
    if (["X", "×", "결"].includes(t)) return "X";
    return "?";
  };
  const clean = (t) => String(t ?? "").replace(/\s/g, "");
  for (const row of rows) {
    let st = roster.find((s) => s.no === Number(row.no));
    if (!st || (row.name && st.name !== clean(row.name))) {
      const cands = roster.filter((s) => s.name === clean(row.name));
      if (cands.length === 1) st = cands[0];
      else {
        issues.push(`'${row.name ?? "?"}' 줄을 명단과 맞추지 못했어요 (${cands.length ? "동명이인" : "이 층 명단에 없음"})`);
        continue;
      }
    }
    if (seen.has(st.id)) {
      issues.push(`${st.name}(${st.no}번) 줄이 두 번 읽혔어요`);
      continue;
    }
    seen.add(st.id);
    const marks = Array.isArray(row.marks) ? row.marks : [];
    if (marks.length !== 15) issues.push(`${st.name}: 출결 칸이 ${marks.length}개로 읽혔어요 (15개여야 함)`);
    draft.att[st.id] = Array.from({ length: 15 }, (_, i) => (i < marks.length ? norm(marks[i]) : "?"));
    if (cleaning) draft.clean[st.id] = row.clean == null ? "?" : norm(row.clean);
  }
  for (const s of roster) {
    if (!seen.has(s.id)) {
      issues.push(`${s.name}(${s.no}번) 줄을 사진에서 찾지 못했어요`);
      draft.att[s.id] = Array(15).fill("?");
      if (cleaning) draft.clean[s.id] = "?";
    }
  }
  if (rows.length !== roster.length)
    issues.unshift(`${floor ? `${floor}층 ` : ""}명단은 ${roster.length}명인데 사진에서 ${rows.length}줄을 읽었어요`);
  return { week: draft, issues };
}

// 좌석 배치도 모양 종이 출결표(하루, 한 층) 사진 인식 결과를 그 날짜 칸에 넣습니다.
// result = { seats: [{ seat: 1, name: "이름", marks: ["O","X","?"] }], notes }
export function mergeSeatVision(state, date, floor, result, base, cleaning = false) {
  const week = mondayOf(date);
  const day = Math.round((parseDate(date) - parseDate(week)) / 864e5);
  if (day < 0 || day > 4) throw new Error("월~금 날짜만 읽을 수 있어요.");
  const draft = base ? JSON.parse(JSON.stringify(base)) : blankWeek(state, week, cleaning);
  for (const s of state.students) {
    if (!draft.att[s.id]) draft.att[s.id] = Array(15).fill("O");
    if (draft.clean[s.id] == null) draft.clean[s.id] = draft.cleaning ? "O" : "-";
  }
  const roster = studentsOnFloor(state, floor);
  const issues = [];
  const entries = Array.isArray(result?.seats) ? result.seats : [];
  const seen = new Set();
  const norm = (m) => {
    const t = String(m ?? "").trim().toUpperCase();
    if (["O", "○", "V", "✓", "✔", "출"].includes(t)) return "O";
    if (["X", "×", "✗", "결", "/"].includes(t)) return "X";
    return "?";
  };
  const clean = (t) => String(t ?? "").replace(/\s/g, "");
  for (const e of entries) {
    let st = roster.find((s) => s.seat === Number(e.seat));
    if (e.name && (!st || st.name !== clean(e.name))) {
      const byName = roster.filter((s) => s.name === clean(e.name));
      if (byName.length === 1) {
        if (st) issues.push(`${e.seat}번 좌석 이름이 '${e.name}'로 읽혔어요. 명단상 ${byName[0].seat}번 자리라 그 자리로 넣었어요`);
        st = byName[0];
      } else if (!st) {
        issues.push(`'${e.name ?? "?"}'(${e.seat ?? "?"}번)을 ${floor}층 명단과 맞추지 못했어요`);
        continue;
      } else {
        issues.push(`${st.seat}번 좌석 이름이 '${e.name}'로 읽혔어요 (명단: ${st.name}). 자리 번호 기준으로 넣었어요`);
      }
    }
    if (!st) { issues.push(`좌석 번호 '${e.seat}'를 찾지 못했어요`); continue; }
    if (seen.has(st.id)) { issues.push(`${st.seat}번 ${st.name} 좌석이 두 번 읽혔어요`); continue; }
    seen.add(st.id);
    const marks = Array.isArray(e.marks) ? e.marks : [];
    if (marks.length !== 3) issues.push(`${st.seat}번 ${st.name}: 체크 칸이 ${marks.length}개로 읽혔어요 (3개여야 함)`);
    for (let p = 0; p < 3; p++) draft.att[st.id][day * 3 + p] = p < marks.length ? norm(marks[p]) : "?";
  }
  for (const s of roster) {
    if (!seen.has(s.id)) {
      issues.push(`${s.seat}번 ${s.name} 좌석을 사진에서 찾지 못했어요`);
      for (let p = 0; p < 3; p++) draft.att[s.id][day * 3 + p] = "?";
    }
  }
  if (entries.length !== roster.length)
    issues.unshift(`${floor}층은 ${roster.length}석인데 사진에서 ${entries.length}석을 읽었어요`);
  return { week: draft, weekStart: week, day, issues };
}

// LLM 답변에서 JSON만 뽑아냅니다.
export function extractJson(text) {
  const t = String(text || "").replace(/```(?:json)?/gi, "").trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("JSON을 찾지 못했어요");
  return JSON.parse(t.slice(start, end + 1));
}
