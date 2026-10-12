import { buildSeedState, SEAT_LAYOUT } from "./data.js";
import {
  DAYS, PERIODS, slotLabel, slotDate, weekLabel, won, sortedWeeks, weekSummary,
  mergeVisionResult, mergeSeatVision, extractJson, blankWeek, mondayOf, findExemption, studentsOnFloor, placeLabel, addDays,
} from "./logic.js";
import { runAgent, textOf } from "./agent.js";

const CHAT_KEY = "gosiban-agent-chat-v2";

// ---------- 서버와 주고받기 ----------
// 학생 정보는 서버 데이터베이스에만 저장하고, 로그인한 사람만 받아볼 수 있어요.
let me = null;      // 로그인한 사람
let state = null;   // 출결·벌금 데이터
let rev = 0;        // 서버 데이터 버전 (동시에 고칠 때 덮어쓰기 방지)
let saveTimer = null;
let pendingNotes = [];
let dirty = false;
let saving = Promise.resolve();

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Requested-With": "gosiban" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && path !== "/api/auth") { showLogin("로그인 시간이 끝났어요. 다시 로그인해 주세요."); throw new Error("로그인이 필요해요."); }
  if (!res.ok) { const e = new Error(data.error || `요청 실패 (${res.status})`); e.status = res.status; e.data = data; throw e; }
  return data;
}

// 고칠 때마다 바로 서버에 저장해요 (0.4초 모아서 한 번에)
function save(note) {
  if (!state) return;
  if (note) pendingNotes.push(note);
  dirty = true;
  updateCounts();
  setSaveState("저장 중");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 400);
}
function flushSave() {
  clearTimeout(saveTimer);
  if (!dirty) return saving;
  dirty = false;
  const notes = pendingNotes.splice(0);
  const snapshot = state;
  saving = saving.then(async () => {
    try {
      const r = await api("/api/state", { method: "PUT", body: { state: snapshot, rev, note: notes.join(" / ") } });
      rev = r.rev;
      if (!dirty) setSaveState("저장됨");
    } catch (e) {
      if (e.status === 409 && e.data?.state) {
        state = e.data.state; rev = e.data.rev;
        toast(e.message); render();
        setSaveState("저장됨");
      } else if (state) {
        setSaveState("저장 실패");
        toast(`저장하지 못했어요: ${e.message}`);
      }
    }
  });
  return saving;
}
function setSaveState(t) {
  const el = $("#save-state");
  if (el) { el.textContent = t; el.dataset.state = t; }
}
window.addEventListener("beforeunload", (e) => {
  if (dirty) { flushSave(); e.preventDefault(); e.returnValue = ""; }
});

// ---------- 공통 ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const studentOf = (sid) => state.students.find((s) => s.id === sid);
const displayName = (s) => {
  if (!s) return "(학생 미지정)";
  const dup = state.students.filter((x) => x.name === s.name).length > 1;
  return dup ? `${s.name}(${s.exam})` : s.name;
};

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2600);
}

async function callGemini(body) {
  const res = await fetch("/api/gemini", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Requested-With": "gosiban" },
    body: JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    if (res.status === 404) throw new Error("서버 함수(/api/gemini)를 찾지 못했어요. Vercel에 배포한 주소에서 열어 주세요.");
    if (res.status === 401) { showLogin("로그인 시간이 끝났어요. 다시 로그인해 주세요."); throw new Error("로그인이 필요해요."); }
    throw new Error(data.error || `요청 실패 (${res.status})`);
  }
  return data;
}

function updateCounts() {
  const n = state.drafts.filter((d) => d.status === "승인 대기").length + state.reviews.filter((r) => r.status === "확인 필요").length;
  $("#count-approval").textContent = n ? String(n) : "";
}

function fillWeekSelect() {
  const sel = $("#week-select");
  sel.innerHTML = sortedWeeks(state).map((w) => `<option value="${w}">${weekLabel(w)}${state.weeks[w].cleaning ? " (청소)" : ""}</option>`).join("");
  sel.value = state.settings.currentWeek;
}
$("#week-select").addEventListener("change", (e) => {
  if (!state) return;
  state.settings.currentWeek = e.target.value;
  save();
  render();
});

// ---------- 화면 전환 ----------
const VIEWS = { dashboard: "출결 현황", seats: "당일 좌석 출결", scan: "출결표 사진 읽기", agent: "Agent에게 시키기", approval: "승인 대기", settings: "설정과 명단" };
function currentView() {
  const v = location.hash.replace("#", "");
  return VIEWS[v] ? v : "dashboard";
}
window.addEventListener("hashchange", () => { if (state && me) render(); });

function render() {
  const v = currentView();
  document.querySelectorAll("#nav a").forEach((a) => {
    a.classList.toggle("active", a.dataset.view === v);
    if (a.dataset.view === v) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  document.title = `${VIEWS[v]} | 고시반 출결 Agent`;
  fillWeekSelect();
  updateCounts();
  ({ dashboard: renderDashboard, seats: renderSeats, scan: renderScan, agent: renderAgent, approval: renderApproval, settings: renderSettings })[v]();
}

// ---------- 대시보드 ----------
let dashFloor = 0; // 0 = 전체

function renderDashboard() {
  const wk = state.settings.currentWeek;
  const sum = weekSummary(state, wk);
  const pending = state.drafts.filter((d) => d.status === "승인 대기").length;
  const reviews = state.reviews.filter((r) => r.status === "확인 필요").length;
  const days = DAYS.map((d, i) => `<th colspan="3" class="mx-day">${esc(slotDate(wk, i * 3))}</th>`).join("");
  const periods = DAYS.map(() => PERIODS.map((p) => `<th class="mx-p" title="${p}">${p[0]}</th>`).join("")).join("");

  const cell = (s, slot) => {
    const w = state.weeks[wk];
    const mark = slot === "clean" ? w.clean[s.id] : w.att[s.id][slot];
    const where = slot === "clean" ? "청소" : `${slotDate(wk, slot)} ${slotLabel(slot).split(" ")[1]}`;
    if (mark === "-") return `<td class="mx-c"><span class="mk mk-none" title="청소 없는 주">/</span></td>`;
    if (mark === "?") return `<td class="mx-c"><span class="mk mk-q" title="${where}: 판독 불가, 확인 필요">?</span></td>`;
    if (mark === "X") {
      const e = findExemption(state, s.id, wk, slot);
      return e
        ? `<td class="mx-c"><span class="mk mk-ex" title="${where}: ${esc(e.type)} 면제 (${esc(e.reason)})">면</span></td>`
        : `<td class="mx-c"><span class="mk mk-x" title="${where}: 무단 결석">결</span></td>`;
    }
    return `<td class="mx-c"><span class="mk mk-o" title="${where}: 출석"></span></td>`;
  };

  const rows = sum.rows.filter((r) => !dashFloor || r.student.floor === dashFloor).map((r) => {
    const s = r.student;
    const warn = r.total > 0 && r.total >= state.settings.warnMin;
    const unknown = r.unknown.length + (r.cleaningUnknown ? 1 : 0);
    const state_ = warn ? `<span class="tag tag-red">경고 대상</span>` : r.total > 0 ? `<span class="tag tag-blue">벌금 있음</span>` : "";
    return `<tr class="${warn ? "is-warn" : ""}">
      <th class="mx-name" scope="row"><b>${esc(s.name)}</b><span>${esc(s.exam)}, ${placeLabel(s)}</span></th>
      ${Array.from({ length: 15 }, (_, i) => cell(s, i)).join("")}
      ${cell(s, "clean")}
      <td class="mx-num">${r.total ? won(r.total) : "-"}</td>
      <td class="mx-num mx-cum">${won(r.cumulative)}</td>
      <td class="mx-state">${state_}${unknown ? ` <span class="tag tag-yellow">확인 ${unknown}</span>` : ""}</td>
    </tr>`;
  }).join("");

  const headline = sum.targets.length
    ? `경고 메일을 보낼 학생이 ${sum.targets.length}명 있어요`
    : "이번 주는 경고 메일을 보낼 학생이 없어요";

  $("#view").innerHTML = `
    <section class="hero">
      <p class="hero-week">${weekLabel(wk)}${sum.cleaning ? ", 청소 있는 주" : ""}</p>
      <h1>${headline}</h1>
      <dl class="facts">
        <div><dt>이번 주 벌금</dt><dd>${won(sum.totalFine)}</dd></div>
        <div><dt>면제 처리</dt><dd>${sum.exemptedCount}건</dd></div>
        <div><dt>사람 확인</dt><dd>${sum.unknownCount + reviews}건</dd></div>
        <div><dt>승인 대기 메일</dt><dd>${pending}건</dd></div>
      </dl>
      <div class="hero-actions">
        <button class="btn btn-primary" id="run-settle">이번 주 정산 실행</button>
        ${pending ? `<a class="btn btn-line" href="#approval">승인 대기 메일 보기</a>` : ""}
      </div>
    </section>

    <section class="sheet">
      <div class="sheet-head">
        <div class="sheet-title">
          <h2>주간 출결표</h2>
          <div class="seg" role="group" aria-label="층 선택">
            ${[[0, "전체 " + state.students.length + "명"], [3, "3층"], [4, "4층"]].map(([f, t]) => `<button class="${dashFloor === f ? "on" : ""}" data-floor="${f}" aria-pressed="${dashFloor === f}">${t}</button>`).join("")}
          </div>
        </div>
        <ul class="legend">
          <li><span class="mk mk-o"></span>출석</li>
          <li><span class="mk mk-x">결</span>무단 결석</li>
          <li><span class="mk mk-ex">면</span>면제</li>
          <li><span class="mk mk-q">?</span>확인 필요</li>
        </ul>
      </div>
      <div class="mx-wrap"><table class="mx">
        <thead>
          <tr><th class="mx-name" rowspan="2">학생</th>${days}<th rowspan="2" class="mx-day">청소</th><th rowspan="2" class="mx-num">이번 주</th><th rowspan="2" class="mx-num">누적</th><th rowspan="2"></th></tr>
          <tr>${periods}</tr>
        </thead>
        <tbody>${rows}</tbody>
      </table></div>
      <p class="sheet-note">벌금은 규칙대로 코드가 계산해요. 칸에 마우스를 올리면 날짜와 사유가 보여요.</p>
    </section>`;
  document.querySelectorAll("[data-floor]").forEach((b) => b.addEventListener("click", () => { dashFloor = Number(b.dataset.floor); renderDashboard(); }));
  $("#run-settle").addEventListener("click", () => {
    pendingCommand = `${weekLabel(wk)} 정산해줘. 경고 대상에게 메일 초안을 만들고, 확인할 게 있으면 알려줘.`;
    location.hash = "#agent";
  });
}

// ---------- 좌석 배치도 공통 ----------
const MARK_CYCLE = { O: "X", X: "?", "?": "O" };
const MARK_TEXT = { O: "출석", X: "결석", E: "면제", "?": "확인 필요", "-": "청소 없음" };

function todayIso() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function defaultDate() {
  // 오늘이 평일이면 오늘, 주말이면 그 주 금요일
  const t = todayIso();
  const mon = mondayOf(t);
  const dow = Math.round((Date.parse(t) - Date.parse(mon)) / 864e5);
  return addDays(mon, Math.min(dow, 4));
}
function dayIndex(date) {
  return Math.round((Date.parse(date) - Date.parse(mondayOf(date))) / 864e5);
}

// 그 학생의 그날 아침·점심·저녁(+청소) 표시값. 면제된 결석은 E
function dayMarks(w, week, day, s) {
  const marks = [0, 1, 2].map((p) => {
    const slot = day * 3 + p;
    const m = w.att[s.id][slot];
    return m === "X" && findExemption(state, s.id, week, slot) ? "E" : m;
  });
  if (w.cleaning) {
    const c = w.clean[s.id];
    marks.push(c === "X" && findExemption(state, s.id, week, "clean") ? "E" : c);
  }
  return marks;
}

// opts: { period(0~3), pipButtons(bool) }
function roomHtml(roster, w, week, day, opts = {}) {
  const labels = ["아침", "점심", "저녁", "청소"];
  const pip = (s, m, p) => {
    const cls = { O: "mk-o", X: "mk-x", E: "mk-ex", "?": "mk-q", "-": "mk-none" }[m] || "mk-o";
    const txt = { X: "결", E: "면", "?": "?", "-": "/" }[m] || "";
    const inner = `<span class="mk ${cls}">${txt}</span><small>${labels[p][0]}</small>`;
    return opts.pipButtons
      ? `<button class="pip pip-btn" data-sid="${s.id}" data-p="${p}" aria-label="${s.seat}번 ${esc(s.name)} ${labels[p]} ${MARK_TEXT[m]}. 누르면 바뀌어요">${inner}</button>`
      : `<span class="pip ${p === opts.period ? "now" : ""}">${inner}</span>`;
  };
  const seats = roster.map((s) => {
    const [c, r] = SEAT_LAYOUT[s.seat] || [1, 1];
    const all = dayMarks(w, week, day, s);
    const shown = opts.period === 3 ? [3] : [0, 1, 2]; // 청소를 고르면 청소 칸만
    const marks = all;
    const day3 = all.slice(0, 3);
    const focus = opts.period != null ? all[opts.period] : day3.includes("X") ? "X" : day3.includes("?") ? "?" : "O";
    const tag = opts.pipButtons ? "div" : "button";
    const aria = opts.pipButtons ? "" : `aria-label="${s.seat}번 ${esc(s.name)}, ${labels[opts.period]} ${MARK_TEXT[focus]}. 누르면 바뀌어요"`;
    return `<${tag} class="seat st-${focus === "?" ? "Q" : focus}" style="grid-column:${c};grid-row:${r}" data-sid="${s.id}" ${aria}>
      <span class="seat-top"><span class="seat-no">${s.seat}</span><span class="seat-name">${esc(s.name)}</span></span>
      <span class="seat-exam">${esc(s.exam)}</span>
      <span class="pips">${shown.map((p) => pip(s, marks[p], p)).join("")}</span>
    </${tag}>`;
  }).join("");
  return `<div class="room-wrap"><div class="room">${seats}<div class="aisle" style="grid-column:1 / -1;grid-row:2">통로</div><div class="door">출입문</div></div></div>`;
}

const legendHtml = `<ul class="legend">
  <li><span class="mk mk-o"></span>출석</li><li><span class="mk mk-x">결</span>무단 결석</li>
  <li><span class="mk mk-ex">면</span>면제</li><li><span class="mk mk-q">?</span>확인 필요</li></ul>`;

// ---------- 당일 좌석 출결 ----------
let seatView = null; // { date, floor, period }

function renderSeats() {
  if (!seatView) seatView = { date: defaultDate(), floor: 3, period: 0 };
  const { date, floor } = seatView;
  const week = mondayOf(date);
  const day = dayIndex(date);
  const w = state.weeks[week];
  if (seatView.period === 3 && !w?.cleaning) seatView.period = 0;
  const period = seatView.period;
  const weekend = day > 4;
  const roster = studentsOnFloor(state, floor);
  const periodNames = [...PERIODS, ...(w?.cleaning ? ["청소"] : [])];

  let body = "";
  if (weekend) {
    body = `<div class="empty">주말은 출결 체크가 없어요. 월~금 날짜를 골라 주세요.</div>`;
  } else if (!w) {
    body = `<div class="empty">${weekLabel(week)} 출결 기록이 아직 없어요.<br/>종이 출결표 사진을 읽거나, 빈 출결표를 만들어 화면에서 바로 체크하세요.<br/><br/>
      <div class="btn-row" style="justify-content:center"><a class="btn btn-primary" href="#scan">출결표 사진 읽기</a><button class="btn" id="seat-create">빈 출결표 만들기</button></div></div>`;
  } else {
    const counts = { O: 0, X: 0, E: 0, "?": 0, "-": 0 };
    roster.forEach((s) => counts[dayMarks(w, week, day, s)[period]]++);
    body = `
      <div class="seat-sum">
        <span><b>${counts.O + counts.E}</b>명 ${period === 3 ? "참여" : "출석"}${counts.E ? ` (면제 ${counts.E})` : ""}</span>
        <span class="sum-x"><b>${counts.X}</b>명 무단 ${period === 3 ? "불참" : "결석"}</span>
        ${counts["?"] ? `<span class="sum-q"><b>${counts["?"]}</b>명 확인 필요</span>` : ""}
      </div>
      ${roomHtml(roster, w, week, day, { period })}
      <p class="sheet-note">좌석을 누르면 ${periodNames[period]} 기록이 출석 → 결석 → 확인 필요 순서로 바뀌고 바로 저장돼요. 벌금도 바로 다시 계산돼요.</p>`;
  }

  $("#view").innerHTML = `
    <h1 class="page-title">당일 좌석 출결</h1>
    <p class="lead">종이 출결표와 같은 좌석 배치도로 그날 출결을 보고, 좌석을 눌러 바로 고칠 수 있어요.</p>
    <div class="seat-bar">
      <label class="field">날짜<input type="date" id="seat-date" value="${date}" /></label>
      <div class="field">층<div class="seg" role="group" aria-label="층 선택">${[3, 4].map((f) => `<button class="${floor === f ? "on" : ""}" data-sfloor="${f}" aria-pressed="${floor === f}">${f}층</button>`).join("")}</div></div>
      <div class="field">체크할 시간대<div class="seg" role="group" aria-label="시간대 선택">${periodNames.map((p, i) => `<button class="${period === i ? "on" : ""}" data-period="${i}" aria-pressed="${period === i}">${p}</button>`).join("")}</div></div>
    </div>
    <section class="sheet">
      <div class="sheet-head"><h2>${floor}층, ${weekend ? date : slotDate(week, day * 3)} ${periodNames[period]}</h2>${legendHtml}</div>
      ${body}
    </section>`;

  $("#seat-date").addEventListener("change", (e) => { if (e.target.value) { seatView.date = e.target.value; renderSeats(); } });
  document.querySelectorAll("[data-sfloor]").forEach((b) => b.addEventListener("click", () => { seatView.floor = Number(b.dataset.sfloor); renderSeats(); }));
  document.querySelectorAll("[data-period]").forEach((b) => b.addEventListener("click", () => { seatView.period = Number(b.dataset.period); renderSeats(); }));
  $("#seat-create")?.addEventListener("click", () => {
    const prev = sortedWeeks(state).filter((x) => x < week).at(-1);
    state.weeks[week] = blankWeek(state, week, prev ? !state.weeks[prev].cleaning : false);
    save(`${weekLabel(week)} 빈 출결표 생성`); renderSeats(); toast(`${weekLabel(week)} 빈 출결표를 만들었어요.`);
  });
  document.querySelectorAll("button.seat").forEach((b) => b.addEventListener("click", () => {
    const sid = b.dataset.sid;
    if (period === 3) state.weeks[week].clean[sid] = MARK_CYCLE[state.weeks[week].clean[sid]] || "O";
    else { const arr = state.weeks[week].att[sid]; arr[day * 3 + period] = MARK_CYCLE[arr[day * 3 + period]] || "O"; }
    const st_ = studentOf(sid);
    save(`좌석 출결 수정: ${st_?.name}(${st_?.floor}층 ${st_?.seat}번) ${slotDate(week, day * 3)} ${periodNames[period]}`); renderSeats();
    document.querySelector(`.seat[data-sid="${sid}"]`)?.focus();
  }));
}

// ---------- 출결표 사진 읽기 ----------
// 종이 출결표 = 하루, 한 층, 좌석 배치도 모양. 좌석마다 아침·점심·저녁 체크 칸
let scan = null; // { date, floor, cleaning, image, draft, week, issues, notes, busy, error, readFloors }

function newScan() {
  scan = { date: defaultDate(), floor: 3, cleaning: false, image: null, draft: null, week: null, issues: [], notes: "", busy: false, error: "", readKeys: [] };
}

function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("사진을 읽지 못했어요"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("이미지 파일이 아니에요"));
      img.onload = () => {
        const max = 2000;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function visionPrompt(date, floor) {
  const week = mondayOf(date);
  const roster = studentsOnFloor(state, floor).map((s) => `${s.seat}|${s.name}`).join("\n");
  return `이 사진은 고시반 ${floor}층의 하루치(${slotDate(week, dayIndex(date) * 3)}) 종이 출결표다. JSON만 출력해라. 설명 문장은 쓰지 마라.

[출결표 모양]
- 교실 좌석 배치도 모양이다. 좌석 칸마다 좌석 번호와 이름이 있고, 그 아래에 아침·점심·저녁 체크 칸이 3개 있다.
- 출석은 O 또는 체크 표시(✓), 결석은 X 또는 빗금으로 손으로 표시되어 있다.

[${floor}층 좌석 명단: 좌석번호|이름]
${roster}

[출력 형식]
{"seats":[{"seat":1,"name":"이름","marks":["O","X","?"]}],"notes":"읽기 어려웠던 부분"}

[규칙]
- marks는 [아침, 점심, 저녁] 순서이고 값은 "O", "X", "?" 중 하나만 쓴다.
- 칸이 비었거나, 흐리거나, 출석인지 결석인지 확실하지 않으면 반드시 "?"로 쓴다. 절대 추측하지 마라.
- 좌석 위치가 아니라 좌석 칸에 적힌 번호와 이름을 기준으로 맞춘다.
- 사진에 보이는 좌석만 seats에 넣는다.`;
}

function scanBase() {
  const week = mondayOf(scan.date);
  if (scan.draft && scan.week === week) return scan.draft;
  return state.weeks[week] || null;
}

async function readPhoto() {
  scan.busy = true; scan.error = ""; renderScan();
  try {
    const [meta, data] = scan.image.split(",");
    const mime = meta.match(/data:(.*?);/)?.[1] || "image/jpeg";
    const res = await callGemini({
      input: [{ type: "user_input", content: [
        { type: "text", text: visionPrompt(scan.date, scan.floor) },
        { type: "image", mime_type: mime, data },
      ] }],
    });
    const parsed = extractJson(textOf(res));
    const merged = mergeSeatVision(state, scan.date, scan.floor, parsed, scanBase(), scan.cleaning);
    scan.draft = merged.week;
    scan.week = merged.weekStart;
    scan.issues = merged.issues;
    scan.notes = parsed.notes || "";
    const key = `${scan.date} ${scan.floor}층`;
    if (!scan.readKeys.includes(key)) scan.readKeys.push(key);
  } catch (e) {
    scan.error = e.message;
  }
  scan.busy = false;
  if (currentView() === "scan") renderScan();
}

function renderScan() {
  if (!scan) newScan();
  const week = mondayOf(scan.date);
  const day = dayIndex(scan.date);
  const weekend = day > 4;
  const exists = Boolean(state.weeks[week]);
  const d = scan.draft && scan.week === week ? scan.draft : null;
  const roster = studentsOnFloor(state, scan.floor);
  const qCount = d ? roster.reduce((n, s) => n + [0, 1, 2].filter((p) => d.att[s.id][day * 3 + p] === "?").length, 0) : 0;

  $("#view").innerHTML = `
    <h1 class="page-title">출결표 사진 읽기</h1>
    <p class="lead">좌석 배치도 모양 종이 출결표를 찍어 올리면 AI가 좌석마다 아침·점심·저녁 체크를 읽어요. 원본과 비교해 틀린 칸만 눌러 고친 뒤 확정하세요.</p>
    <div class="notice">무료 Gemini는 보낸 내용이 학습에 쓰일 수 있어요. 시연에는 <b>가짜 이름으로 만든 출결표</b>만 사용하세요. <a href="form.html" target="_blank">시험용 출결표 인쇄하기</a></div>
    <div class="panel">
      <div class="form-row">
        <label class="field">출결표 날짜<input type="date" id="scan-date" value="${scan.date}" /></label>
        <div class="field">층<div class="seg" role="group" aria-label="층 선택">${[3, 4].map((f) => `<button class="${scan.floor === f ? "on" : ""}" data-scfloor="${f}" aria-pressed="${scan.floor === f}">${f}층</button>`).join("")}</div></div>
        ${exists || d ? "" : `<label class="field">이번 주 청소 있음?<select id="scan-clean"><option value="1" ${scan.cleaning ? "selected" : ""}>예</option><option value="0" ${scan.cleaning ? "" : "selected"}>아니요</option></select></label>`}
        <label class="field">출결표 사진<input type="file" id="scan-file" accept="image/*" /></label>
        <button class="btn btn-primary" id="scan-run" ${scan.image && !scan.busy && !weekend ? "" : "disabled"}>${scan.busy ? `<span class="spinner"></span>읽는 중` : "AI로 읽기"}</button>
      </div>
      ${weekend ? `<div class="notice">주말은 출결 체크가 없어요. 월~금 날짜를 골라 주세요.</div>` : ""}
      ${scan.error ? `<div class="notice">${esc(scan.error)}</div>` : ""}
      ${scan.issues.length || scan.notes ? `<div class="notice"><b>자동 검사에서 찾은 문제, 원본과 꼭 비교하세요</b><ul>${scan.issues.map((t) => `<li>${esc(t)}</li>`).join("")}${scan.notes ? `<li>AI 메모: ${esc(scan.notes)}</li>` : ""}</ul></div>` : ""}
      ${scan.readKeys.length ? `<p class="small">아직 저장 안 한 읽기 결과: ${scan.readKeys.map(esc).join(", ")}. 같은 주라면 여러 장을 읽은 뒤 한 번에 확정할 수 있어요.</p>` : ""}
    </div>
    <div class="panel"><h3>원본 사진</h3><div class="photo-box">${scan.image ? `<img src="${scan.image}" alt="출결표 사진" />` : `<span class="small">아직 사진이 없어요</span>`}</div></div>
    <section class="sheet">
      <div class="sheet-head"><h2>${scan.floor}층, ${weekend ? scan.date : slotDate(week, day * 3)} 읽은 결과</h2>${d ? `<span class="tag ${qCount ? "tag-yellow" : "tag-blue"}">확인 필요 칸 ${qCount}개</span>` : ""}</div>
      ${d ? `${roomHtml(roster, d, week, day, { pipButtons: true })}
        <p class="sheet-note">아·점·저 칸을 누르면 출석 → 결석 → 확인 필요 순서로 바뀌어요. 확인 필요로 남은 칸은 벌금에서 빠지고 따로 표시돼요.</p>
        <div class="btn-row" style="margin-top:16px"><button class="btn btn-dark" id="scan-save">확정하고 저장</button>${exists ? `<span class="small">${weekLabel(week)} 기존 기록에 이 결과를 덮어써요</span>` : ""}</div>`
      : `<div class="empty">사진을 올리고 'AI로 읽기'를 누르면 좌석 배치도로 결과가 나와요.</div>`}
    </section>`;

  $("#scan-date").addEventListener("change", (e) => {
    if (!e.target.value) return;
    const prevWeek = mondayOf(scan.date);
    scan.date = e.target.value;
    if (mondayOf(scan.date) !== prevWeek && scan.draft) { scan.draft = null; scan.week = null; scan.readKeys = []; }
    scan.image = null; scan.issues = []; scan.notes = ""; scan.error = "";
    renderScan();
  });
  document.querySelectorAll("[data-scfloor]").forEach((b) => b.addEventListener("click", () => {
    scan.floor = Number(b.dataset.scfloor);
    scan.image = null; scan.issues = []; scan.notes = ""; scan.error = "";
    renderScan();
  }));
  $("#scan-clean")?.addEventListener("change", (e) => { scan.cleaning = e.target.value === "1"; });
  $("#scan-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { scan.image = await resizeImage(f); scan.error = ""; } catch (err) { scan.error = err.message; }
    renderScan();
  });
  $("#scan-run").addEventListener("click", readPhoto);
  document.querySelectorAll(".pip-btn").forEach((b) => b.addEventListener("click", () => {
    const { sid, p } = b.dataset;
    if (Number(p) === 3) d.clean[sid] = MARK_CYCLE[d.clean[sid]] || "O";
    else { const i = day * 3 + Number(p); d.att[sid][i] = MARK_CYCLE[d.att[sid][i]] || "O"; }
    renderScan();
    document.querySelector(`.pip-btn[data-sid="${sid}"][data-p="${p}"]`)?.focus();
  }));
  $("#scan-save")?.addEventListener("click", () => {
    state.weeks[week] = d;
    state.settings.currentWeek = week;
    save(`출결표 사진 확정: ${scan.readKeys.join(", ") || weekLabel(week)}`);
    toast(`${scan.readKeys.join(", ") || weekLabel(week)} 출결을 저장했어요. 벌금이 바로 계산됐어요.`);
    seatView = { date: scan.date, floor: scan.floor, period: 0 };
    scan = null;
    location.hash = "#seats";
  });
}

// ---------- Agent ----------
// Agent 대화도 이 브라우저에 저장해서 새로고침해도 남아요
function loadChat() {
  try {
    const c = JSON.parse(sessionStorage.getItem(`${CHAT_KEY}:${me?.id}`) || "null");
    if (c && Array.isArray(c.messages)) return { messages: c.messages, history: c.history || [], busy: false };
  } catch {}
  return { messages: [], history: [], busy: false };
}
function saveChat() {
  try { sessionStorage.setItem(`${CHAT_KEY}:${me?.id}`, JSON.stringify({ messages: chat.messages, history: chat.history })); } catch {}
}
function resetChat() { chat = { messages: [], history: [], busy: false }; saveChat(); }
let chat = { messages: [], history: [], busy: false };
let pendingCommand = "";

const EXAMPLES = [
  "이번 주 정산해줘",
  "박지호 9월 22일 화요일 아침 공결증 냈어. 반영해줘",
  "김민준 이번 주 출결 보여줘",
  "김지우 화요일 아침은 출석이었대. 고쳐줘",
  "이서연 9월 14일 월요일 저녁 공결증 왔어",
  "윤하린 이번 주 목요일 점심 결석은 사전고지 했었대",
];

const TOOL_NAMES = {
  find_student: "학생 찾기", get_week_summary: "주간 정산 조회", get_attendance: "출결 조회",
  apply_exemption: "면제 처리", set_attendance: "출결 수정", create_mail_draft: "메일 초안 작성", flag_for_review: "확인 필요 등록",
};

function renderChatLog() {
  const box = $("#chat");
  if (!box) return;
  box.innerHTML = chat.messages.length ? chat.messages.map((m) => {
    if (m.role === "user") return `<div class="bubble user">${esc(m.text)}</div>`;
    if (m.role === "ai") return `<div class="bubble ai">${esc(m.text)}</div>`;
    if (m.role === "error") return `<div class="step err">${esc(m.text)}</div>`;
    return `<details class="step"><summary>도구 사용: <b>${esc(TOOL_NAMES[m.name] || m.name)}</b> ${m.result?.error ? "· 오류" : ""}</summary><pre>입력 ${esc(JSON.stringify(m.args, null, 1))}\n결과 ${esc(JSON.stringify(m.result, null, 1))}</pre></details>`;
  }).join("") + (chat.busy ? `<div class="step"><span class="spinner"></span>Agent가 일하는 중…</div>` : "")
    : `<div class="empty">무엇을 처리할지 말로 시켜 보세요. Agent가 필요한 도구를 스스로 골라 써요.</div>`;
  box.scrollTop = box.scrollHeight;
}

async function sendToAgent(text) {
  if (!text.trim() || chat.busy) return;
  chat.messages.push({ role: "user", text });
  saveChat();
  chat.busy = true;
  renderAgent();
  try {
    const out = await runAgent({
      state, userText: text, history: chat.history, callModel: callGemini,
      onEvent: (e) => {
        if (e.type === "call") chat.lastArgs = e.args;
        if (e.type === "result") {
          chat.messages.push({ role: "tool", name: e.name, args: chat.lastArgs, result: e.result });
          const changes = { apply_exemption: "면제 처리", set_attendance: "출결 수정", create_mail_draft: "메일 초안 작성", flag_for_review: "확인 필요 등록" };
          const ok = changes[e.name] && !e.result?.error && e.result?.applied !== false && e.result?.created !== false;
          if (ok) save(`Agent ${changes[e.name]}: ${e.result.student || e.result.to || e.result.where || ""}`);
          saveChat(); renderChatLog();
        }
      },
    });
    chat.history = out.history;
    chat.messages.push({ role: "ai", text: out.text });
  } catch (e) {
    chat.messages.push({ role: "error", text: e.message });
  }
  chat.busy = false;
  save();
  saveChat();
  if (currentView() === "agent") renderAgent();
}

function renderAgent() {
  const pending = state.drafts.filter((d) => d.status === "승인 대기").length;
  $("#view").innerHTML = `
    <h1 class="page-title">Agent에게 시키기</h1>
    <p class="lead">자연어로 지시하면 Agent가 학생 찾기, 출결 조회, 면제 처리, 메일 초안 작성 같은 도구를 스스로 골라 실행해요.</p>
    <div class="panel">
      <div class="examples">${EXAMPLES.map((t) => `<button class="chip" data-ex="${esc(t)}">${esc(t)}</button>`).join("")}</div>
      <div class="chat" id="chat"></div>
      <div class="chat-input">
        <textarea id="chat-text" placeholder="예: 이서연 9월 14일 월요일 저녁 공결증 왔어"></textarea>
        <div class="btn-row" style="flex-direction:column">
          <button class="btn btn-primary" id="chat-send" ${chat.busy ? "disabled" : ""}>보내기</button>
          <button class="btn" id="chat-reset" ${chat.busy ? "disabled" : ""}>새 대화</button>
        </div>
      </div>
      ${pending ? `<p class="small" style="margin-top:12px">승인 대기 메일 ${pending}건이 있어요. <a href="#approval">승인하러 가기</a></p>` : ""}
    </div>`;
  renderChatLog();
  const ta = $("#chat-text");
  const send = () => { const t = ta.value; ta.value = ""; sendToAgent(t); };
  $("#chat-send").addEventListener("click", send);
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  $("#chat-reset").addEventListener("click", () => { resetChat(); renderAgent(); });
  document.querySelectorAll("[data-ex]").forEach((b) => b.addEventListener("click", () => { ta.value = b.dataset.ex; ta.focus(); }));
  if (pendingCommand) { const c = pendingCommand; pendingCommand = ""; sendToAgent(c); }
}

// ---------- 승인 대기 ----------
function renderApproval() {
  const drafts = state.drafts.filter((d) => d.status === "승인 대기");
  const done = state.drafts.filter((d) => d.status !== "승인 대기").slice().reverse();
  const reviews = state.reviews.filter((r) => r.status === "확인 필요");

  const draftHtml = drafts.length ? drafts.map((d) => {
    const s = studentOf(d.sid);
    const ok = d.amountCheck === "일치";
    return `<div class="draft" data-id="${d.id}">
      <div class="draft-head">
        <div class="draft-meta">
          <b>${esc(displayName(s))}</b>
          <span class="small">${esc(s?.email || "이메일 없음")}</span>
          <span class="badge ${d.kind === "정정" ? "b-info" : "b-warn"}">${d.kind}</span>
          <span class="badge b-muted">${weekLabel(d.week)}</span>
        </div>
        <div class="draft-meta">
          <span class="small">이번 주 ${won(d.weekFine)}, 누적 ${won(d.cumulative)}</span>
          <span class="badge ${ok ? "b-ok" : "b-check"}">금액 ${esc(d.amountCheck)}</span>
        </div>
      </div>
      <input type="text" class="d-subject" value="${esc(d.subject)}" />
      <textarea class="d-body">${esc(d.body)}</textarea>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn btn-primary" data-act="approve">승인</button>
        <button class="btn" data-act="mail">메일 앱으로 열기</button>
        <button class="btn" data-act="copy">본문 복사</button>
        <button class="btn btn-danger" data-act="reject">반려</button>
      </div>
    </div>`;
  }).join("") : `<div class="empty">승인 대기 중인 메일이 없어요. 대시보드에서 '이번 주 정산 실행'을 눌러 보세요.</div>`;

  $("#view").innerHTML = `
    <h1 class="page-title">승인 대기</h1>
    <p class="lead">Agent가 만든 메일 초안이에요. 이메일 주소는 명단에서 코드가 붙였고, 본문의 금액은 코드 계산과 자동으로 대조했어요. 자동 발송은 하지 않아요.</p>
    ${reviews.length ? `<div class="panel"><h3>사람 확인 필요 (${reviews.length})</h3>
      <div class="table-wrap"><table><tbody>${reviews.map((r) => `<tr><td style="width:160px">${esc(r.sid ? displayName(studentOf(r.sid)) : "-")}</td><td>${esc(r.note)}</td><td style="width:90px"><button class="btn" data-review="${r.id}">해결</button></td></tr>`).join("")}</tbody></table></div></div>` : ""}
    <div class="panel"><h3>메일 초안 (${drafts.length})</h3>${draftHtml}</div>
    ${done.length ? `<div class="panel"><details><summary><b>처리 완료 ${done.length}건</b></summary>
      <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>학생</th><th>종류</th><th>주</th><th>제목</th><th>상태</th></tr></thead><tbody>
      ${done.map((d) => `<tr><td>${esc(displayName(studentOf(d.sid)))}</td><td>${d.kind}</td><td>${weekLabel(d.week)}</td><td>${esc(d.subject)}</td><td><span class="badge ${d.status === "승인됨" ? "b-ok" : "b-muted"}">${d.status}</span></td></tr>`).join("")}
      </tbody></table></div></details></div>` : ""}`;

  document.querySelectorAll(".draft").forEach((el) => {
    const d = state.drafts.find((x) => x.id === el.dataset.id);
    const sync = () => { d.subject = $(".d-subject", el).value; d.body = $(".d-body", el).value; save(); };
    $(".d-subject", el).addEventListener("change", sync);
    $(".d-body", el).addEventListener("change", sync);
    el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
      sync();
      const s = studentOf(d.sid);
      if (b.dataset.act === "approve") { d.status = "승인됨"; d.decidedAt = new Date().toISOString(); d.decidedBy = me.id; save(`메일 승인: ${s?.name} (${d.kind})`); toast(`${s?.name} 메일을 승인했어요.`); renderApproval(); }
      if (b.dataset.act === "reject") { d.status = "반려"; d.decidedAt = new Date().toISOString(); d.decidedBy = me.id; save(`메일 반려: ${s?.name} (${d.kind})`); renderApproval(); }
      if (b.dataset.act === "copy") {
        try { await navigator.clipboard.writeText(`${d.subject}\n\n${d.body}`); toast("복사했어요."); } catch { toast("복사하지 못했어요. 직접 선택해서 복사해 주세요."); }
      }
      if (b.dataset.act === "mail") {
        location.href = `mailto:${encodeURIComponent(s?.email || "")}?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`;
      }
    }));
  });
  document.querySelectorAll("[data-review]").forEach((b) => b.addEventListener("click", () => {
    const r = state.reviews.find((x) => x.id === b.dataset.review);
    r.status = "해결"; save(`확인 필요 해결: ${r.note.slice(0, 40)}`); renderApproval();
  }));
}

// ---------- 설정 ----------
function fmtTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderSettings() {
  const st = state.settings;
  const admin = me.role === "admin";
  $("#view").innerHTML = `
    <h1 class="page-title">설정과 명단</h1>
    <p class="lead">데이터는 서버에 저장되고, 로그인한 사람만 볼 수 있어요.${admin ? " 관리자는 계정을 만들고 접속 기록을 볼 수 있어요." : ""}</p>
    <div class="panel">
      <h3>벌금 규칙</h3>
      <div class="form-row">
        <label class="field">무단 결석 1회<input type="number" id="s-abs" value="${st.finePerAbsence}" step="500" min="0" ${admin ? "" : "disabled"} /></label>
        <label class="field">청소 무단 불참 1회<input type="number" id="s-clean" value="${st.finePerCleaning}" step="500" min="0" ${admin ? "" : "disabled"} /></label>
        <label class="field">경고 메일 기준 (주 벌금 이상)<input type="number" id="s-warn" value="${st.warnMin}" step="500" min="0" ${admin ? "" : "disabled"} /></label>
        ${admin ? `<button class="btn btn-primary" id="s-save">규칙 저장</button>` : `<span class="small">규칙은 관리자만 바꿀 수 있어요.</span>`}
      </div>
    </div>
    <div class="panel">
      <h3>내 계정</h3>
      <p class="small">${esc(me.name)} (${esc(me.id)}), ${esc(me.roleName)}</p>
      <form class="form-row" id="pw-form">
        <label class="field">현재 비밀번호<input type="password" id="pw-cur" autocomplete="current-password" required /></label>
        <label class="field">새 비밀번호 (영문과 숫자, 8자 이상)<input type="password" id="pw-new" autocomplete="new-password" required /></label>
        <button class="btn" type="submit">비밀번호 바꾸기</button>
      </form>
    </div>
    ${admin ? `
    <div class="panel" id="users-panel">
      <h3>계정 관리</h3>
      <div class="table-wrap"><table><thead><tr><th>이름</th><th>아이디</th><th>권한</th><th>마지막 로그인</th><th></th></tr></thead><tbody id="user-rows"><tr><td colspan="5" class="small">불러오는 중</td></tr></tbody></table></div>
      <form class="form-row" id="add-user" style="margin-top:16px">
        <label class="field">이름<input type="text" id="u-name" required maxlength="20" /></label>
        <label class="field">아이디<input type="text" id="u-id" required pattern="[A-Za-z0-9_.\\-]{3,20}" /></label>
        <label class="field">처음 비밀번호<input type="password" id="u-pw" required autocomplete="new-password" /></label>
        <label class="field">권한<select id="u-role"><option value="staff">근로생</option><option value="admin">관리자</option></select></label>
        <button class="btn btn-primary" type="submit">계정 만들기</button>
      </form>
      <p class="small">새 계정은 처음 로그인할 때 비밀번호를 바꿔야 해요.</p>
    </div>
    <div class="panel">
      <div class="panel-head"><h3>접속 기록</h3><button class="btn" id="audit-reload">새로고침</button></div>
      <div class="table-wrap" style="max-height:360px;overflow-y:auto"><table><thead><tr><th>시각</th><th>사람</th><th>한 일</th><th>내용</th></tr></thead><tbody id="audit-rows"><tr><td colspan="4" class="small">불러오는 중</td></tr></tbody></table></div>
    </div>` : ""}
    <div class="panel">
      <div class="panel-head"><h3>학생 명단, 가짜 데이터 ${state.students.length}명</h3>
        <div class="btn-row"><button class="btn" id="s-export">데이터 내보내기(JSON)</button>${admin ? `<button class="btn btn-danger" id="s-reset">시연 데이터로 초기화</button>` : ""}</div></div>
      <div class="table-wrap"><table><thead><tr><th>자리</th><th>이름</th><th>학번</th><th>시험</th><th>이메일</th></tr></thead>
      <tbody>${state.students.map((s) => `<tr><td>${placeLabel(s)}</td><td>${esc(s.name)}</td><td>${esc(s.studentNo)}</td><td>${esc(s.exam)}</td><td>${esc(s.email)}</td></tr>`).join("")}</tbody></table></div>
    </div>`;

  $("#s-save")?.addEventListener("click", () => {
    st.finePerAbsence = Number($("#s-abs").value) || 0;
    st.finePerCleaning = Number($("#s-clean").value) || 0;
    st.warnMin = Number($("#s-warn").value) || 0;
    save(`벌금 규칙 변경: 결석 ${won(st.finePerAbsence)}, 청소 ${won(st.finePerCleaning)}, 경고 기준 ${won(st.warnMin)}`);
    toast("규칙을 저장했어요. 벌금이 다시 계산됐어요.");
  });
  $("#pw-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/auth", { method: "POST", body: { action: "change-password", current: $("#pw-cur").value, next: $("#pw-new").value } });
      $("#pw-cur").value = ""; $("#pw-new").value = "";
      toast("비밀번호를 바꿨어요. 다른 기기의 로그인은 끊겼어요.");
    } catch (err) { toast(err.message); }
  });
  $("#s-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "gosiban-data.json";
    a.click();
  });
  $("#s-reset")?.addEventListener("click", () => {
    if (!confirm("모든 출결·메일 기록을 지우고 시연용 데이터로 되돌릴까요? 계정과 접속 기록은 그대로예요.")) return;
    state = buildSeedState(); resetChat(); scan = null;
    save("시연 데이터로 초기화"); render(); toast("시연 데이터로 초기화했어요.");
  });

  if (!admin) return;
  const drawUsers = (users) => {
    $("#user-rows").innerHTML = users.map((u) => `<tr>
      <td>${esc(u.name)}</td><td>${esc(u.id)}</td><td>${esc(u.roleName)}</td><td>${fmtTime(u.lastLoginAt)}</td>
      <td style="text-align:right;white-space:nowrap">${u.id === me.id ? `<span class="small">나</span>` : `<button class="btn" data-reset="${esc(u.id)}">비밀번호 초기화</button> <button class="btn btn-danger" data-remove="${esc(u.id)}">삭제</button>`}</td>
    </tr>`).join("");
    document.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`${b.dataset.remove} 계정을 삭제할까요? 바로 로그아웃돼요.`)) return;
      try { drawUsers((await api("/api/users", { method: "POST", body: { action: "remove", id: b.dataset.remove } })).users); toast("계정을 삭제했어요."); } catch (e) { toast(e.message); }
    }));
    document.querySelectorAll("[data-reset]").forEach((b) => b.addEventListener("click", async () => {
      const pw = prompt(`${b.dataset.reset} 계정의 새 임시 비밀번호 (영문과 숫자, 8자 이상)`);
      if (!pw) return;
      try { await api("/api/users", { method: "POST", body: { action: "reset-password", id: b.dataset.reset, password: pw } }); toast("임시 비밀번호로 바꿨어요. 다음 로그인 때 바꾸게 돼요."); } catch (e) { toast(e.message); }
    }));
  };
  const loadAudit = async () => {
    try {
      const { entries } = await api("/api/audit");
      $("#audit-rows").innerHTML = entries.length
        ? entries.map((e) => `<tr><td style="white-space:nowrap">${fmtTime(e.at)}</td><td style="white-space:nowrap">${esc(e.name === "-" ? e.user : `${e.name}(${e.user})`)}</td><td style="white-space:nowrap">${e.action.includes("실패") ? `<span class="tag tag-red">${esc(e.action)}</span>` : esc(e.action)}</td><td>${esc(e.detail)}</td></tr>`).join("")
        : `<tr><td colspan="4" class="small">기록이 없어요.</td></tr>`;
    } catch (e) { $("#audit-rows").innerHTML = `<tr><td colspan="4">${esc(e.message)}</td></tr>`; }
  };
  api("/api/users").then((r) => drawUsers(r.users)).catch((e) => toast(e.message));
  loadAudit();
  $("#audit-reload").addEventListener("click", loadAudit);
  $("#add-user").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/users", { method: "POST", body: { action: "add", name: $("#u-name").value, id: $("#u-id").value, password: $("#u-pw").value, role: $("#u-role").value } });
      drawUsers(r.users); e.target.reset(); toast("계정을 만들었어요."); loadAudit();
    } catch (err) { toast(err.message); }
  });
}

// ---------- 로그인 ----------
function lockedShell(on) {
  document.body.classList.toggle("locked", on);
}

function showLogin(message = "") {
  me = null; state = null; chat = { messages: [], history: [], busy: false };
  lockedShell(true);
  $("#view").innerHTML = `
    <section class="login">
      <h1 class="page-title">고시반 출결 Agent</h1>
      <p class="lead">학생 개인정보를 다루는 시스템이라, 등록된 근로생과 관리자만 들어올 수 있어요.</p>
      <form id="login-form" class="login-form">
        <label class="field">아이디<input type="text" id="l-id" autocomplete="username" required autofocus /></label>
        <label class="field">비밀번호<input type="password" id="l-pw" autocomplete="current-password" required /></label>
        <p class="login-msg" id="l-msg" role="alert">${esc(message)}</p>
        <button class="btn btn-primary" type="submit" id="l-btn">로그인</button>
      </form>
      <p class="small">계정이 없으면 관리자에게 만들어 달라고 요청하세요. 비밀번호를 5번 틀리면 10분 동안 잠겨요.</p>
    </section>`;
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#l-btn").disabled = true;
    try {
      const r = await api("/api/auth", { method: "POST", body: { action: "login", id: $("#l-id").value, password: $("#l-pw").value } });
      await afterLogin(r.user);
    } catch (err) {
      $("#l-msg").textContent = err.message;
      $("#l-btn").disabled = false;
      $("#l-pw").value = ""; $("#l-pw").focus();
    }
  });
}

function showForcedPasswordChange() {
  lockedShell(true);
  $("#view").innerHTML = `
    <section class="login">
      <h1 class="page-title">비밀번호를 바꿔 주세요</h1>
      <p class="lead">처음 로그인했거나 관리자가 비밀번호를 초기화했어요. 나만 아는 비밀번호로 바꾸면 시작할 수 있어요.</p>
      <form id="force-form" class="login-form">
        <label class="field">현재(임시) 비밀번호<input type="password" id="f-cur" autocomplete="current-password" required autofocus /></label>
        <label class="field">새 비밀번호 (영문과 숫자, 8자 이상)<input type="password" id="f-new" autocomplete="new-password" required /></label>
        <label class="field">새 비밀번호 확인<input type="password" id="f-new2" autocomplete="new-password" required /></label>
        <p class="login-msg" id="f-msg" role="alert"></p>
        <button class="btn btn-primary" type="submit">바꾸고 시작하기</button>
      </form>
    </section>`;
  $("#force-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if ($("#f-new").value !== $("#f-new2").value) { $("#f-msg").textContent = "새 비밀번호 두 칸이 서로 달라요."; return; }
    try {
      await api("/api/auth", { method: "POST", body: { action: "change-password", current: $("#f-cur").value, next: $("#f-new").value } });
      me.mustChange = false;
      await afterLogin(me);
    } catch (err) { $("#f-msg").textContent = err.message; }
  });
}

async function afterLogin(user) {
  me = user;
  if (me.mustChange) return showForcedPasswordChange();
  const saved = await api("/api/state");
  rev = saved.rev || 0;
  state = saved.state;
  if (!state) { // 처음 쓰는 경우 시연 데이터로 시작
    state = buildSeedState();
    await (save("시연 데이터로 시작"), flushSave());
  }
  chat = loadChat();
  $("#who").innerHTML = `<span><b>${esc(me.name)}</b> ${esc(me.roleName)}</span><span class="save-state" id="save-state">저장됨</span><button class="btn-link" id="logout">로그아웃</button>`;
  $("#logout").addEventListener("click", async () => {
    await saving;
    try { await api("/api/auth", { method: "POST", body: { action: "logout" } }); } catch {}
    try { sessionStorage.removeItem(`${CHAT_KEY}:${me?.id}`); } catch {}
    showLogin("로그아웃했어요.");
  });
  lockedShell(false);
  render();
}

async function boot() {
  try {
    const r = await api("/api/auth");
    await afterLogin(r.user);
  } catch (e) {
    showLogin(e.status === 401 || e.message === "로그인이 필요해요." ? "" : e.message);
  }
}

boot();

