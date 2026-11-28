import { buildSeedState, buildEmptyState, SEAT_LAYOUT } from "./data.js";
import {
  DAYS, PERIODS, slotLabel, slotDate, weekLabel, won, sortedWeeks, weekSummary,
  mergeVisionResult, mergeSeatVision, extractJson, syncStudent, studentWeek, newId, humanizeDates, wrapMailBody, MAIL_DEFAULTS, blankWeek, mondayOf, findExemption, studentsOnFloor, placeLabel, addDays,
} from "./logic.js";
import { runAgent, textOf } from "./agent.js";

const STORE_KEY = "gosiban-agent-state-v4";
const CHAT_KEY = "gosiban-agent-chat-v1";
const LOG_KEY = "gosiban-agent-log-v1"; // 작업 이력 (데이터 삭제 버튼으로 지워지지 않아요)
const LOG_MAX = 5000;

// ---------- 저장 (이 브라우저에 저장됩니다) ----------
let me = null;      // 로그인 상태
let state = null;   // 출결·벌금 데이터

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && s.version === 1) {
        // 날짜 형식을 고치기 전에 만들어진 대기 중 메일 초안도 새 형식으로 정리
        s.settings = { ...MAIL_DEFAULTS, ...s.settings };
        for (const d of s.drafts || []) {
          if (d.status !== "승인 대기") continue;
          d.subject = humanizeDates(d.subject, d.week);
          d.body = wrapMailBody(s.settings, d.kind, humanizeDates(d.body, d.week));
        }
        return s;
      }
    }
  } catch {}
  return buildSeedState();
}
// ---------- 작업 이력 ----------
function loadLog() {
  try { const l = JSON.parse(localStorage.getItem(LOG_KEY) || "[]"); return Array.isArray(l) ? l : []; } catch { return []; }
}
function logAction(action) {
  const log = loadLog();
  log.push({ at: new Date().toISOString(), who: me?.name || "-", action });
  try { localStorage.setItem(LOG_KEY, JSON.stringify(log.slice(-LOG_MAX))); } catch {}
}

function save(action) {
  if (!state) return;
  if (action) logAction(action);
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch {}
  updateCounts();
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Requested-With": "gosiban" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) { const e = new Error(data.error || `요청 실패 (${res.status})`); e.status = res.status; throw e; }
  return data;
}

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

// Gemini 무료 사용량 한도(분당 요청 수 등)에 걸리면 알려준 시간만큼 기다렸다가 다시 시도해요.
let geminiWait = null; // 기다리는 중이면 { until } (대화창에 남은 시간 표시)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function callGemini(body) {
  const WAITS = [20, 40, 60]; // 초
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("/api/gemini", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Requested-With": "gosiban" },
      body: JSON.stringify(body),
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.ok) return data;
    if (res.status === 404) throw new Error("서버 함수(/api/gemini)를 찾지 못했어요. Vercel에 배포한 주소에서 열어 주세요.");
    if (res.status === 401) { showLogin("로그인 시간이 끝났어요. 다시 로그인해 주세요."); throw new Error("로그인이 필요해요."); }
    const msg = String(data.error || `요청 실패 (${res.status})`);
    const busy = res.status === 429 || res.status === 503 || res.status === 504 || res.status === 500;
    const daily = /per\s*day|PerDay|daily/i.test(msg);
    if (!busy || daily || attempt >= WAITS.length) {
      if (res.status === 429) throw new Error(daily
        ? "오늘 쓸 수 있는 AI 사용량을 다 썼어요. 내일 다시 하거나 관리자에게 알려 주세요."
        : "AI 사용량 한도에 잠깐 걸렸어요. 1~2분 뒤 다시 해 주세요.");
      throw new Error(msg);
    }
    const hinted = Number(msg.match(/retry in\s*([\d.]+)\s*s/i)?.[1]);
    const sec = Math.min(65, Math.max(5, Math.ceil(hinted > 0 ? hinted + 1 : WAITS[attempt])));
    geminiWait = { until: Date.now() + sec * 1000 };
    const tick = setInterval(() => { renderChatLog(); }, 1000);
    renderChatLog();
    await sleep(sec * 1000);
    clearInterval(tick);
    geminiWait = null;
  }
}
const waitNote = () => geminiWait ? ` · AI가 붐벼서 ${Math.max(0, Math.ceil((geminiWait.until - Date.now()) / 1000))}초 기다렸다가 다시 할게요` : "";

function updateCounts() {
  const n = state.drafts.filter((d) => d.status === "승인 대기").length + state.reviews.filter((r) => r.status === "확인 필요").length;
  $("#count-approval").textContent = n ? String(n) : "";
}

function fillWeekSelect() {
  const sel = $("#week-select");
  const weeks = sortedWeeks(state);
  sel.innerHTML = weeks.length
    ? weeks.map((w) => `<option value="${w}">${weekLabel(w)}${state.weeks[w].cleaning ? " (청소)" : ""}</option>`).join("")
    : `<option value="">기록 없음</option>`;
  sel.disabled = !weeks.length;
  sel.value = state.settings.currentWeek;
}
$("#week-select").addEventListener("change", (e) => {
  if (!state) return;
  state.settings.currentWeek = e.target.value;
  save();
  render();
});

// ---------- 화면 전환 ----------
const VIEWS = { dashboard: "출결 현황", seats: "좌석 출결", scan: "출결표 판독", approval: "발송 승인", settings: "명단·설정", logs: "작업 이력" };
function currentView() {
  const v = location.hash.replace("#", "");
  return VIEWS[v] ? v : "dashboard";
}
window.addEventListener("hashchange", () => {
  if (location.hash === "#agent") { history.replaceState(null, "", "#dashboard"); if (state && me) { render(); openAgent(); } return; }
  if (state && me) render();
});

function render() {
  const v = currentView();
  document.querySelectorAll("#nav a").forEach((a) => {
    a.classList.toggle("active", a.dataset.view === v);
    if (a.dataset.view === v) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  document.title = `${VIEWS[v]} | 미래인재센터 출결관리`;
  // 휴대폰에서 가로 메뉴가 현재 화면 탭을 보여주도록
  const nav = $("#nav"), on = $("#nav a.active");
  if (on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - nav.clientWidth / 2 + on.offsetWidth / 2;
  fillWeekSelect();
  updateCounts();
  ({ dashboard: renderDashboard, seats: renderSeats, scan: renderScan, approval: renderApproval, settings: renderSettings, logs: renderLogs })[v]();
}

// ---------- 대시보드 ----------
let dashFloor = 0; // 0 = 전체
let dashIssuesOnly = true; // 벌금·확인 필요가 있는 학생만

function renderDashboard() {
  if (!state.weeks[state.settings.currentWeek]) {
    const latest = sortedWeeks(state).at(-1);
    if (latest) state.settings.currentWeek = latest;
  }
  const wk = state.settings.currentWeek;
  if (!state.weeks[wk]) {
    $("#view").innerHTML = `
      <section class="hero">
        <h1 class="page-title">출결 현황</h1>
        <div class="empty">출결 기록 없음<br/><br/>
          <div class="btn-row" style="justify-content:center"><a class="btn btn-primary" href="#scan">출결표 판독하기</a><a class="btn" href="#seats">좌석 출결 입력</a></div>
        </div>
      </section>`;
    return;
  }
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

  const hasIssue = (r) => r.total > 0 || r.exempted.length > 0 || r.cleaningExempt || r.unknown.length > 0 || r.cleaningUnknown;
  const onFloor = sum.rows.filter((r) => !dashFloor || r.student.floor === dashFloor);
  const issueCount = onFloor.filter(hasIssue).length;
  const shown = dashIssuesOnly ? onFloor.filter(hasIssue) : onFloor;
  const rows = shown.map((r) => {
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

  $("#view").innerHTML = `
    <section class="hero">
      <h1 class="page-title">출결 현황</h1>
      <p class="hero-week">${weekLabel(wk)}${sum.cleaning ? ", 청소 있는 주" : ""}</p>
      <dl class="facts">
        <div><dt>경고 대상</dt><dd>${sum.targets.length}명</dd></div>
        <div><dt>이번 주 벌금</dt><dd>${won(sum.totalFine)}</dd></div>
        <div><dt>면제 처리</dt><dd>${sum.exemptedCount}건</dd></div>
        <div><dt>확인 필요</dt><dd>${Math.max(sum.unknownCount, reviews)}건</dd></div>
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
          <label class="check"><input type="checkbox" id="issues-only" ${dashIssuesOnly ? "checked" : ""} />결석·확인 필요 학생만 (${issueCount}명)</label>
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
        <tbody>${rows || `<tr><td colspan="20" class="mx-empty">결석이나 확인 필요한 학생 없음</td></tr>`}</tbody>
      </table></div>
    </section>`;
  document.querySelectorAll("[data-floor]").forEach((b) => b.addEventListener("click", () => { dashFloor = Number(b.dataset.floor); renderDashboard(); }));
  $("#issues-only").addEventListener("change", (e) => { dashIssuesOnly = e.target.checked; renderDashboard(); });
  $("#run-settle").addEventListener("click", () => {
    openAgent();
    sendToAgent(`${weekLabel(wk)} 정산해줘. 경고 대상에게 메일 초안을 만들고, 확인할 게 있으면 알려줘.`);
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

// ---------- 좌석 출결 ----------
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
    body = `<div class="empty">주말은 출결 없음</div>`;
  } else if (!w) {
    body = `<div class="empty">${weekLabel(week)} 출결 기록 없음<br/><br/>
      <div class="btn-row" style="justify-content:center"><a class="btn btn-primary" href="#scan">출결표 판독하기</a><button class="btn" id="seat-create">빈 출결표 만들기</button></div></div>`;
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
      <p class="sheet-note">좌석 클릭: 출석, 결석, 확인 필요 순으로 변경</p>`;
  }

  $("#view").innerHTML = `
    <h1 class="page-title">좌석 출결</h1>
    <div class="seat-bar">
      <label class="field">날짜<input type="date" id="seat-date" value="${date}" /></label>
      <div class="field">층<div class="seg" role="group" aria-label="층 선택">${[3, 4].map((f) => `<button class="${floor === f ? "on" : ""}" data-sfloor="${f}" aria-pressed="${floor === f}">${f}층</button>`).join("")}</div></div>
      <div class="field">체크할 시간대<div class="seg" role="group" aria-label="시간대 선택">${periodNames.map((p, i) => `<button class="${period === i ? "on" : ""}" data-period="${i}" aria-pressed="${period === i}">${p}</button>`).join("")}</div></div>
    </div>
    <section class="sheet">
      <div class="sheet-head"><h2>${floor}층, ${weekend ? date : slotDate(week, day * 3)} ${periodNames[period]}</h2>${legendHtml}</div>
      ${body}
    </section>
    ${weekend ? "" : `<section class="sheet seat-photo">
      <div class="sheet-head"><h2>원본 출결표 사진</h2><span class="small">${floor}층, ${slotDate(week, day * 3)}</span></div>
      <div class="photo-box" id="seat-photo"><span class="small">불러오는 중</span></div>
    </section>`}`;

  if (!weekend) photoGet(date, floor).then((p) => {
    const box = $("#seat-photo");
    if (!box || seatView.date !== date || seatView.floor !== floor) return;
    box.innerHTML = p?.url
      ? `<img src="${p.url}" alt="${floor}층 ${esc(slotDate(week, day * 3))} 원본 출결표" title="눌러서 크게 보기" />`
      : `<span class="small">이 날짜·층 사진 없음. 황소 대화창이나 출결표 판독에서 저장하면 여기에 붙어요</span>`;
    box.querySelector("img")?.addEventListener("click", (e) => e.currentTarget.parentElement.classList.toggle("zoom"));
  });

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
    const sync = syncStudent(state, sid, { remove: false });
    const nowFine = studentWeek(state, sid, week).total;
    const isTarget = nowFine > 0 && nowFine >= state.settings.warnMin;
    const hasPending = state.drafts.some((d) => d.sid === sid && d.week === week && d.kind === "경고" && d.status === "승인 대기");
    const hasSent = state.drafts.some((d) => d.sid === sid && d.week === week && d.kind === "경고" && d.status === "승인됨");
    const josa = (w, a, b) => { const c = (w || "").charCodeAt((w || "").length - 1) - 0xac00; return w + (c >= 0 && c <= 11171 && c % 28 ? a : b); };
    const notes = [];
    if (sync.resolved) notes.push(`${st_?.name} '확인 필요' ${sync.resolved}건을 해결 처리했어요.`);
    if (sync.stale.length) notes.push(isTarget ? `${st_?.name} 승인 대기 메일 금액이 바뀌었어요. 다시 작성이 필요해요.` : `${josa(st_?.name, "은", "는")} 이제 경고 대상이 아니에요. 승인 대기 메일을 반려해 주세요.`);
    else if (isTarget && !hasPending && !hasSent) notes.push(`${josa(st_?.name, "이", "가")} 경고 대상이 됐어요. 황소한테 "정산해줘"라고 하면 메일 초안이 만들어져요.`);
    if (notes.length) toast(notes.join(" "));
    save(`좌석 출결 수정: ${st_?.name}(${st_?.floor}층 ${st_?.seat}번) ${slotDate(week, day * 3)} ${periodNames[period]}`); renderSeats();
    document.querySelector(`.seat[data-sid="${sid}"]`)?.focus();
  }));
}

// ---------- 원본 출결표 사진 보관 ----------
// 사진은 커서 localStorage 대신 브라우저의 IndexedDB에 날짜·층별로 보관해요.
const PHOTO_DB = "gosiban-photos";
function photoDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(PHOTO_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("photos");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function photoTx(mode, fn) {
  const db = await photoDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("photos", mode);
    const req = fn(tx.objectStore("photos"));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const photoKey = (date, floor) => `${date}|${floor}`;
const photoPut = (date, floor, url) => photoTx("readwrite", (st) => st.put({ url, savedAt: new Date().toISOString() }, photoKey(date, floor))).catch(() => {});
const photoGet = (date, floor) => photoTx("readonly", (st) => st.get(photoKey(date, floor))).catch(() => null);
const photoClear = () => photoTx("readwrite", (st) => st.clear()).catch(() => {});

// 어떤 날짜·층 출결표를 이미 저장했는지 기록 (예전에 저장한 건 보관된 사진이 있으면 저장한 걸로 봐요)
function markSheetSaved(date, floor) {
  state.savedSheets = state.savedSheets || {};
  state.savedSheets[photoKey(date, floor)] = new Date().toISOString();
}
async function sheetSavedInfo(date, floor) {
  const at = state.savedSheets?.[photoKey(date, floor)];
  const photo = await photoGet(date, floor);
  return at || photo ? { at: at || photo?.savedAt || null, url: photo?.url || null } : null;
}

// 보관용으로 조금 더 작게 (글자는 읽히는 정도)
function shrinkDataUrl(url, max = 1800, q = 0.78) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL("image/jpeg", q));
    };
    img.onerror = () => resolve(url);
    img.src = url;
  });
}

// ---------- 출결표 판독 ----------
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
- 지각이라는 구분은 없다. 칸에 '지', '늦', 시각 같은 지각 표시가 있으면 결석으로 보고 "X"로 쓴다.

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

  // 이미 저장한 날짜·층이면 잠가서 실수로 덮어쓰지 않게
  const key = photoKey(scan.date, scan.floor);
  if (scan.checkedKey !== key) {
    scan.checkedKey = key; scan.saved = undefined; scan.override = false;
    if (!weekend) sheetSavedInfo(scan.date, scan.floor).then((info) => {
      if (scan && scan.checkedKey === key) { scan.saved = info; if (currentView() === "scan") renderScan(); }
    });
  }
  const locked = Boolean(scan.saved) && !scan.override && !scan.image && !d;
  if (locked) {
    const w = state.weeks[week];
    const when = scan.saved.at ? new Date(scan.saved.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    $("#view").innerHTML = `
    <h1 class="page-title">출결표 판독</h1>
    <div class="panel">
      <div class="form-row">
        <label class="field">출결표 날짜<input type="date" id="scan-date" value="${scan.date}" /></label>
        <div class="field">층<div class="seg" role="group" aria-label="층 선택">${[3, 4].map((f) => `<button class="${scan.floor === f ? "on" : ""}" data-scfloor="${f}" aria-pressed="${scan.floor === f}">${f}층</button>`).join("")}</div></div>
      </div>
      <div class="saved-lock">
        <b>${scan.floor}층 ${esc(slotDate(week, day * 3))} 출결표는 이미 저장돼 있어요${when ? ` (${esc(when)})` : ""}</b>
        <span>칸을 고치려면 좌석 출결에서 눌러 고쳐 주세요. 새 사진으로 다시 판독하면 지금 기록을 덮어써요.</span>
        <div class="btn-row"><a class="btn btn-primary" href="#seats" id="scan-to-seats">좌석 출결에서 보기</a><button class="btn" id="scan-override">새 사진으로 다시 판독</button></div>
      </div>
    </div>
    <div class="panel"><h3>저장된 원본 사진</h3><div class="photo-box">${scan.saved.url ? `<img src="${scan.saved.url}" alt="저장된 출결표 사진" />` : `<span class="small">저장된 사진 없음</span>`}</div></div>
    ${w ? `<section class="sheet"><div class="sheet-head"><h2>${scan.floor}층, ${slotDate(week, day * 3)} 저장된 기록</h2></div>${roomHtml(roster, w, week, day, {})}</section>` : ""}`;
    $("#scan-date").addEventListener("change", (e) => { if (!e.target.value) return; scan.date = e.target.value; scan.image = null; scan.issues = []; scan.notes = ""; scan.error = ""; renderScan(); });
    document.querySelectorAll("[data-scfloor]").forEach((b) => b.addEventListener("click", () => { scan.floor = Number(b.dataset.scfloor); scan.image = null; renderScan(); }));
    $("#scan-to-seats").addEventListener("click", () => { seatView = { date: scan.date, floor: scan.floor, period: 0 }; });
    $("#scan-override").addEventListener("click", () => {
      if (!confirm(`${scan.floor}층 ${slotDate(week, day * 3)} 출결표를 새 사진으로 다시 판독할까요? 저장하면 지금 기록을 덮어써요.`)) return;
      scan.override = true; renderScan();
    });
    return;
  }

  $("#view").innerHTML = `
    <h1 class="page-title">출결표 판독</h1>
    <div class="panel">
      <div class="form-row">
        <label class="field">출결표 날짜<input type="date" id="scan-date" value="${scan.date}" /></label>
        <div class="field">층<div class="seg" role="group" aria-label="층 선택">${[3, 4].map((f) => `<button class="${scan.floor === f ? "on" : ""}" data-scfloor="${f}" aria-pressed="${scan.floor === f}">${f}층</button>`).join("")}</div></div>
        ${exists || d ? "" : `<label class="field">이번 주 청소 있음?<select id="scan-clean"><option value="1" ${scan.cleaning ? "selected" : ""}>예</option><option value="0" ${scan.cleaning ? "" : "selected"}>아니요</option></select></label>`}
        <div class="field">출결표 사진<label class="file-btn"><input type="file" id="scan-file" accept="image/*" /><span>${scan.image ? "다른 사진 선택" : "사진 선택"}</span></label></div>
        <a class="btn-text" href="form.html" target="_blank">출결표 양식 인쇄</a>
        <button class="btn btn-primary" id="scan-run" ${scan.image && !scan.busy && !weekend ? "" : "disabled"}>${scan.busy ? `<span class="spinner"></span>읽는 중` : "AI로 읽기"}</button>
      </div>
      ${weekend ? `<div class="notice">주말은 출결 없음</div>` : ""}
      ${scan.error ? `<div class="notice">${esc(scan.error)}</div>` : ""}
      ${scan.issues.length || scan.notes ? `<div class="notice"><b>원본과 비교 필요</b><ul>${scan.issues.map((t) => `<li>${esc(t)}</li>`).join("")}${scan.notes ? `<li>AI 메모: ${esc(scan.notes)}</li>` : ""}</ul></div>` : ""}
      ${scan.readKeys.length ? `<p class="small">저장 전: ${scan.readKeys.map(esc).join(", ")}</p>` : ""}
    </div>
    <div class="panel"><h3>원본 사진</h3><div class="photo-box" id="photo-drop">${scan.image ? `<img src="${scan.image}" alt="출결표 사진" />` : `<span class="small">사진을 여기에 끌어다 놓거나 '사진 선택'을 눌러 주세요</span>`}</div></div>
    <section class="sheet">
      <div class="sheet-head"><h2>${scan.floor}층, ${weekend ? scan.date : slotDate(week, day * 3)} 읽은 결과</h2>${d ? `<span class="tag ${qCount ? "tag-yellow" : "tag-blue"}">확인 필요 칸 ${qCount}개</span>` : ""}</div>
      ${d ? `${roomHtml(roster, d, week, day, { pipButtons: true })}
        <p class="sheet-note">칸 클릭: 출석, 결석, 확인 필요 순으로 변경</p>
        <div class="btn-row" style="margin-top:16px"><button class="btn btn-dark" id="scan-save">확정하고 저장</button>${exists ? `<span class="small">기존 기록에 덮어씀</span>` : ""}</div>`
      : `<div class="empty">읽은 결과 없음</div>`}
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
  const takeFile = async (f) => {
    if (!f) return;
    try { scan.image = await resizeImage(f); scan.error = ""; } catch (err) { scan.error = err.message; }
    renderScan();
  };
  $("#scan-file").addEventListener("change", (e) => takeFile(e.target.files[0]));
  const drop = $("#photo-drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); takeFile(e.dataTransfer.files[0]); });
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
    markSheetSaved(scan.date, scan.floor);
    if (scan.image) { const { date: pd, floor: pf, image: pi } = scan; shrinkDataUrl(pi).then((u) => photoPut(pd, pf, u)); }
    for (const st of state.students) syncStudent(state, st.id, { remove: false });
    save(`출결표 사진 확정: ${scan.readKeys.join(", ") || weekLabel(week)}`);
    toast(`${scan.readKeys.join(", ") || weekLabel(week)} 출결 저장`);
    seatView = { date: scan.date, floor: scan.floor, period: 0 };
    scan = null;
    location.hash = "#seats";
  });
}

// ---------- Agent ----------
// Agent 대화도 이 브라우저에 저장해서 새로고침해도 남아요
function loadChat() {
  try {
    const c = JSON.parse(localStorage.getItem(CHAT_KEY) || "null");
    if (c && Array.isArray(c.messages)) return { messages: c.messages, history: c.history || [], busy: false };
  } catch {}
  return { messages: [], history: [], busy: false };
}
function saveChat() {
  try { localStorage.setItem(CHAT_KEY, JSON.stringify({ messages: chat.messages, history: chat.history })); } catch {}
}
function resetChat() { chat = { messages: [], history: [], busy: false }; saveChat(); }
let chat = { messages: [], history: [], busy: false };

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
  // 같은 도구를 연달아 쓴 건 한 줄로 묶어서 보여줘요
  const groups = [];
  for (const m of chat.messages) {
    const last = groups.at(-1);
    if (m.role === "tool" && last?.role === "tool" && last.name === m.name) last.items.push(m);
    else groups.push(m.role === "tool" ? { role: "tool", name: m.name, items: [m] } : m);
  }
  box.innerHTML = groups.length ? groups.map((m) => {
    if (m.role === "user") return `<div class="bubble user">${m.images ? `<span class="att-tag">출결표 사진 ${m.images}장</span>` : ""}${esc(m.text)}</div>`;
    if (m.role === "ai") return `<div class="bubble ai">${esc(m.text)}</div>`;
    if (m.role === "progress") return `<div class="step">${m.done ? "" : `<span class="spinner"></span>`}${esc(m.text)}${m.done ? "" : esc(waitNote())}</div>`;
    if (m.role === "sheets") return sheetsCardHtml(m);
    if (m.role === "error") return `<div class="step err">${esc(m.text)}</div>`;
    const errs = m.items.filter((t) => t.result?.error).length;
    return `<details class="step"><summary>도구 사용: <b>${esc(TOOL_NAMES[m.name] || m.name)}</b>${m.items.length > 1 ? ` <span class="step-n">${m.items.length}번</span>` : ""}${errs ? ` <span class="step-err">오류 ${errs}</span>` : ""}</summary>${m.items.map((t) => `<pre>입력 ${esc(JSON.stringify(t.args, null, 1))}\n결과 ${esc(JSON.stringify(t.result, null, 1))}</pre>`).join("")}</details>`;
  }).join("") + (chat.busy && chat.messages.at(-1)?.role !== "progress" ? `<div class="step"><span class="spinner"></span>황소가 일하는 중…${esc(waitNote())}</div>` : "")
    : "";
  box.scrollTop = box.scrollHeight;
  box.querySelectorAll("[data-sheets-save]").forEach((b) => b.addEventListener("click", () => saveSheets(b.dataset.sheetsSave)));
  box.querySelectorAll("[data-sheets-retry]").forEach((b) => b.addEventListener("click", () => {
    const files = sheetFailed.get(b.dataset.sheetsRetry) || [];
    sheetFailed.delete(b.dataset.sheetsRetry);
    readSheetsInChat(files, "");
  }));
  box.querySelectorAll("[data-sheets-clean]").forEach((c) => c.addEventListener("change", () => {
    const m = chat.messages.find((x) => x.id === c.dataset.sheetsClean);
    if (m) { m.cleaning[c.dataset.week] = c.checked; saveChat(); }
  }));
}

async function sendToAgent(text) {
  if (!text.trim() || chat.busy) return;
  chat.messages.push({ role: "user", text });
  saveChat();
  chat.busy = true;
  renderAgent();
  updateFab();
  try {
    const out = await runAgent({
      state, userText: text, history: chat.history, callModel: callGemini,
      onEvent: (e) => {
        if (e.type === "call") chat.lastArgs = e.args;
        if (e.type === "result") {
          chat.messages.push({ role: "tool", name: e.name, args: chat.lastArgs, result: e.result });
          const changes = { apply_exemption: "면제 처리", set_attendance: "출결 수정", create_mail_draft: "메일 초안 작성", flag_for_review: "확인 필요 등록" };
          const ok = changes[e.name] && !e.result?.error && e.result?.applied !== false && e.result?.created !== false;
          if (ok) { save(`Agent ${changes[e.name]}: ${agentLogDetail(e.name, chat.lastArgs || {}, e.result)}`); render(); }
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
  renderAgent();
  updateFab();
  render(); // 뒤에 있는 화면도 바뀐 내용으로
}

// ---------- AI 에이전트 창 (오른쪽에서 열리는 대화창) ----------
const agentPanel = $("#agent-panel");
const agentFab = $("#agent-fab");
function agentOpen() { return !agentPanel.hidden; }
function openAgent() {
  if (!me) return;
  agentPanel.hidden = false;
  document.body.classList.add("agent-open");
  agentFab.setAttribute("aria-expanded", "true");
  renderAgent();
  $("#chat-text")?.focus();
}
function closeAgent() {
  agentPanel.hidden = true;
  document.body.classList.remove("agent-open");
  agentFab.setAttribute("aria-expanded", "false");
  agentFab.focus();
}
function updateFab() { agentFab.classList.toggle("busy", chat.busy); }
agentFab.addEventListener("click", () => (agentOpen() ? closeAgent() : openAgent()));
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && agentOpen()) closeAgent(); });

function renderAgent() {
  if (!agentOpen() || !state) return;
  const pending = state.drafts.filter((d) => d.status === "승인 대기").length;
  const draft = $("#chat-text")?.value || "";
  agentPanel.innerHTML = `
    <div class="ap-head">
      <div class="ap-title"><span class="ap-face"><img src="assets/bull-face.png" alt="" width="48" height="48" /></span><h2>황소</h2></div>
      <div class="ap-tools">
        <button class="ap-btn" id="chat-reset" ${chat.busy ? "disabled" : ""}>새 대화</button>
        <button class="ap-btn ap-close" id="agent-close" aria-label="닫기">닫기</button>
      </div>
    </div>
    <div class="chat ${chat.messages.length ? "" : "is-empty"}" id="chat"></div>
    ${chat.messages.length ? "" : `<div class="examples"><div class="bubble ai ap-hello">안녕하세요, 황소예요.<br>출결 정산, 공결 반영, 메일 초안까지 말로 편하게 맡겨 주세요.<br>출결표 사진은 아래 ＋ 버튼으로 여러 장 한 번에 올리면 날짜랑 층까지 제가 읽어요.</div><p>예를 들면</p>${EXAMPLES.map((t) => `<button class="chip" data-ex="${esc(t)}">${esc(t)}</button>`).join("")}</div>`}
    ${pending ? `<a class="ap-pending" href="#approval">승인 대기 메일 ${pending}건 확인하기</a>` : ""}
    ${attached.length ? `<div class="att-strip">${attached.map((a, i) => `<span class="att-thumb"><img src="${a.url}" alt="${esc(a.name)}" /><button type="button" data-att-del="${i}" aria-label="${esc(a.name)} 빼기">×</button></span>`).join("")}<span class="small">${attached.length}장 첨부됨</span></div>` : ""}
    <div class="chat-input">
      <label class="att-btn" title="출결표 사진 첨부"><input type="file" id="chat-file" accept="image/*" multiple ${chat.busy ? "disabled" : ""} /><span aria-hidden="true">＋</span><span class="sr">출결표 사진 첨부</span></label>
      <textarea id="chat-text" rows="2" placeholder="${attached.length ? "예: 읽고 정산까지 해줘" : "예: 이서연 9/14 저녁 공결증 왔어"}">${esc(draft)}</textarea>
      <button class="btn btn-primary" id="chat-send" ${chat.busy ? "disabled" : ""}>보내기</button>
    </div>
    <p class="ap-credit">캐릭터 출처: 홍익대학교 홈페이지 (홍익대학교 캐릭터 황소)</p>`;
  renderChatLog();
  const ta = $("#chat-text");
  const send = () => {
    const t = ta.value; ta.value = "";
    if (attached.length) { const files = attached; attached = []; readSheetsInChat(files, t); }
    else sendToAgent(t);
  };
  $("#chat-file").addEventListener("change", async (e) => {
    const files = [...e.target.files].slice(0, 20 - attached.length);
    for (const f of files) {
      try { attached.push({ name: f.name, url: await resizeImage(f) }); } catch (err) { toast(`${f.name}: ${err.message}`); }
    }
    renderAgent(); $("#chat-text")?.focus();
  });
  document.querySelectorAll("[data-att-del]").forEach((b) => b.addEventListener("click", () => { attached.splice(Number(b.dataset.attDel), 1); renderAgent(); }));
  $("#chat-send").addEventListener("click", send);
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  $("#chat-reset").addEventListener("click", () => { resetChat(); attached = []; renderAgent(); });
  $("#agent-close").addEventListener("click", closeAgent);
  document.querySelectorAll("[data-ex]").forEach((b) => b.addEventListener("click", () => { ta.value = b.dataset.ex; ta.focus(); }));
}

// ---------- 황소 대화창에서 출결표 사진 읽기 ----------
// 사진만 올리면 AI(Gemini)가 종이에 손으로 쓴 날짜·요일·층과 좌석별 출결을 읽어요.
// 저장은 사람이 결과를 보고 '저장' 버튼을 눌러야 돼요.
let attached = []; // 보내기 전 첨부한 사진 [{name, url}]
const sheetPhotos = new Map(); // 판독 결과 id → [{date, floor, url}] (저장 누를 때 보관소로)
const sheetFailed = new Map(); // 판독 결과 id → 못 읽은 사진들 (다시 읽기용)

function autoVisionPrompt() {
  const list = (f) => studentsOnFloor(state, f).map((s) => `${s.seat}|${s.name}`).join("\n");
  return `이 사진은 고시반 하루치 종이 출결표다. JSON만 출력해라. 설명 문장은 쓰지 마라.

[먼저 읽을 것: 종이 맨 위]
- 제목의 층("3층" 또는 "4층"), 손으로 쓴 날짜(예: 10/5), 요일(월~금)을 읽는다.

[출결표 모양]
- 교실 좌석 배치도 모양이다. 좌석 칸마다 좌석 번호와 이름이 있고, 그 아래에 아침·점심·저녁 체크 칸이 3개 있다.
- 출석은 O 또는 체크(✓), 결석은 X 또는 빗금이다. 지각 구분은 없고 지각 표시는 결석("X")으로 본다.

[3층 좌석 명단: 좌석번호|이름]
${list(3)}

[4층 좌석 명단: 좌석번호|이름]
${list(4)}

[출력 형식]
{"floor":3,"date":"10/5","weekday":"월","seats":[{"seat":1,"name":"이름","marks":["O","X","?"]}],"notes":"읽기 어려웠던 부분"}

[규칙]
- floor는 숫자 3 또는 4. date는 "월/일". 읽을 수 없으면 null.
- marks는 [아침, 점심, 저녁] 순서이고 값은 "O", "X", "?" 중 하나만 쓴다.
- 칸이 비었거나, 흐리거나, 지운 듯하거나, 확실하지 않으면 반드시 "?"로 쓴다. 절대 추측하지 마라.
- 좌석 위치가 아니라 좌석 칸에 적힌 번호와 이름을 기준으로 맞춘다.`;
}

// "10/5" → 올해 날짜. 오늘보다 한참 뒤면 작년으로 봐요.
function resolveSheetDate(md) {
  const m = String(md ?? "").match(/(\d{1,2})\s*[\/.월-]\s*(\d{1,2})/);
  if (!m) return null;
  const today = todayIso();
  let y = Number(today.slice(0, 4));
  const iso = (yy) => `${yy}-${String(m[1]).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`;
  if (Date.parse(iso(y)) - Date.parse(today) > 30 * 864e5) y -= 1;
  return Number.isNaN(Date.parse(iso(y))) ? null : iso(y);
}

function guessFloor(parsed) {
  const f = Number(parsed?.floor);
  if (f === 3 || f === 4) return f;
  const names = (parsed?.seats || []).map((e) => String(e.name ?? "").replace(/\s/g, ""));
  const hit = (fl) => studentsOnFloor(state, fl).filter((s) => names.includes(s.name)).length;
  const a = hit(3), b = hit(4);
  return a === b ? null : a > b ? 3 : 4;
}

async function readSheetsInChat(files, text) {
  if (chat.busy || !files.length) return;
  chat.messages.push({ role: "user", text: text.trim() || "출결표 읽어줘", images: files.length });
  const prog = { role: "progress", text: `출결표 ${files.length}장 읽는 중 (0/${files.length})` };
  chat.messages.push(prog);
  chat.busy = true; updateFab(); saveChat(); renderAgent();

  const weeks = {}; const sheets = []; const cleaning = {};
  for (let i = 0; i < files.length; i++) {
    prog.text = `출결표 ${files.length}장 읽는 중 (${i + 1}/${files.length}) ${files[i].name}`;
    renderChatLog();
    const row = { file: files[i].name };
    try {
      const [meta, data] = files[i].url.split(",");
      const mime = meta.match(/data:(.*?);/)?.[1] || "image/jpeg";
      const res = await callGemini({ input: [{ type: "user_input", content: [
        { type: "text", text: autoVisionPrompt() }, { type: "image", mime_type: mime, data },
      ] }] });
      const parsed = extractJson(textOf(res));
      const date = resolveSheetDate(parsed.date);
      const floor = guessFloor(parsed);
      if (!date) throw new Error("종이에 적힌 날짜를 읽지 못했어요");
      if (!floor) throw new Error("몇 층 출결표인지 알아보지 못했어요");
      const wk = mondayOf(date);
      const di = dayIndex(date);
      if (di > 4) throw new Error(`${date}은 주말이에요`);
      const issues = [];
      if (parsed.weekday && DAYS[di] !== String(parsed.weekday).trim().slice(0, 1)) issues.push(`종이에는 '${parsed.weekday}요일'이라고 적혀 있지만 ${slotDate(wk, di * 3)}이에요. 날짜를 확인해 주세요`);
      if (!(wk in cleaning)) {
        const prev = sortedWeeks(state).filter((x) => x < wk).at(-1);
        cleaning[wk] = state.weeks[wk] ? state.weeks[wk].cleaning : prev ? !state.weeks[prev].cleaning : false;
      }
      const merged = mergeSeatVision(state, date, floor, parsed, weeks[wk] || state.weeks[wk] || null, cleaning[wk]);
      weeks[wk] = merged.week;
      const roster = studentsOnFloor(state, floor);
      let x = 0, q = 0;
      for (const st of roster) for (let p = 0; p < 3; p++) { const v = merged.week.att[st.id][di * 3 + p]; if (v === "X") x++; if (v === "?") q++; }
      row.photo = files[i].url;
      if (await sheetSavedInfo(date, floor)) { row.already = true; issues.unshift("이미 저장된 날짜·층이에요. 저장하면 지금 기록을 덮어써요"); }
      Object.assign(row, { date, floor, week: wk, label: `${slotDate(wk, di * 3)} ${floor}층`, x, q,
        issues: [...issues, ...merged.issues, ...(parsed.notes ? [`AI 메모: ${parsed.notes}`] : [])] });
    } catch (e) {
      row.error = e.message;
      row.retry = files[i];
    }
    sheets.push(row);
  }
  // 같은 날짜·층이 두 번 들어오면 알려줘요
  const seenKey = {};
  for (const r of sheets) if (r.label) { if (seenKey[r.label]) r.issues.push("같은 날짜·층 사진이 또 있어요. 나중 사진으로 덮어썼어요"); seenKey[r.label] = true; }
  sheets.sort((a, b) => (a.date || "z").localeCompare(b.date || "z") || (a.floor || 0) - (b.floor || 0));

  prog.done = true;
  prog.text = `출결표 ${files.length}장 읽기 완료`;
  const id = newId("sh");
  sheetPhotos.set(id, sheets.filter((r) => r.photo).map((r) => ({ date: r.date, floor: r.floor, url: r.photo })));
  const failed = sheets.filter((r) => r.retry).map((r) => r.retry);
  if (failed.length) sheetFailed.set(id, failed);
  for (const r of sheets) { delete r.photo; delete r.retry; } // 대화 기록(localStorage)에는 사진을 넣지 않아요
  chat.messages.push({ role: "sheets", id, sheets, weeks, cleaning, followUp: text.trim(), saved: false });
  chat.busy = false; updateFab(); saveChat(); renderAgent();
}

function sheetsCardHtml(m) {
  const ok = m.sheets.filter((r) => !r.error);
  const totalX = ok.reduce((n, r) => n + r.x, 0), totalQ = ok.reduce((n, r) => n + r.q, 0);
  const newWeeks = Object.keys(m.cleaning || {});
  return `<div class="sheets-card">
    <div class="sc-head"><b>출결표 ${m.sheets.length}장 판독 결과</b><span class="small">결석 ${totalX}칸 · 확인 필요 ${totalQ}칸</span></div>
    <table class="sc-table"><tbody>${m.sheets.map((r) => r.error
      ? `<tr class="sc-err"><td colspan="3">${esc(r.file)}: ${esc(r.error)}</td></tr>`
      : `<tr><td>${esc(r.label)}${r.already ? ` <span class="tag tag-red">저장됨</span>` : ""}</td><td>결석 <b>${r.x}</b></td><td>${r.q ? `<span class="tag tag-yellow">확인 ${r.q}</span>` : "확인 0"}</td></tr>${r.issues.length ? `<tr class="sc-note"><td colspan="3">${r.issues.map(esc).join("<br>")}</td></tr>` : ""}`).join("")}
    </tbody></table>
    ${m.saved ? `<p class="sc-done">저장했어요. 좌석 출결 화면 아래에 원본 사진을 붙였으니, 노란 칸을 사진과 비교해서 눌러 고쳐 주세요.</p>` : ok.length ? `
      ${newWeeks.map((wk) => `<label class="check"><input type="checkbox" data-sheets-clean="${m.id}" data-week="${wk}" ${m.cleaning[wk] ? "checked" : ""} />${esc(weekLabel(wk))} 청소 있었음</label>`).join("")}
      <p class="small">확인 필요 칸은 저장 후 좌석 출결 화면에서 원본과 비교해 고쳐 주세요.</p>
      <div class="btn-row"><button class="btn btn-primary" data-sheets-save="${m.id}">확인했어요, 저장</button></div>
      ${m.followUp ? `<p class="small">저장하면 "${esc(m.followUp)}"도 이어서 할게요.</p>` : ""}` : ""}
    ${sheetFailed.has(m.id) ? `<div class="btn-row"><button class="btn" data-sheets-retry="${m.id}">못 읽은 ${sheetFailed.get(m.id).length}장 다시 읽기</button></div>` : ""}
  </div>`;
}

function saveSheets(id) {
  const m = chat.messages.find((x) => x.id === id);
  if (!m || m.saved) return;
  const ok = m.sheets.filter((r) => !r.error);
  const dup = ok.filter((r) => r.already);
  if (dup.length && !confirm(`${dup.map((r) => r.label).join(", ")}은(는) 이미 저장된 출결표예요. 덮어쓸까요?`)) return;
  for (const r of ok) markSheetSaved(r.date, r.floor);
  for (const [wk, w] of Object.entries(m.weeks)) {
    if (m.cleaning && wk in m.cleaning && !state.weeks[wk]) {
      w.cleaning = Boolean(m.cleaning[wk]);
      for (const s of state.students) w.clean[s.id] = w.cleaning ? (w.clean[s.id] === "-" ? "O" : w.clean[s.id]) : "-";
    }
    state.weeks[wk] = w;
  }
  const weeks = Object.keys(m.weeks).sort();
  if (weeks.length) state.settings.currentWeek = weeks.at(-1);
  for (const st of state.students) syncStudent(state, st.id, { remove: false });
  save(`황소 출결표 판독 저장: ${ok.map((r) => r.label).join(", ")}`);
  m.saved = true; delete m.weeks;
  const photos = sheetPhotos.get(id) || [];
  sheetPhotos.delete(id);
  Promise.all(photos.map(async (ph) => photoPut(ph.date, ph.floor, await shrinkDataUrl(ph.url)))).then(() => {
    // 저장한 첫 장의 좌석 출결 화면을 열어서 바로 사진과 비교할 수 있게
    const first = ok.find((r) => r.q > 0) || ok[0];
    if (first) { seatView = { date: first.date, floor: first.floor, period: 0 }; if (location.hash !== "#seats") location.hash = "#seats"; else render(); }
  });
  saveChat(); render(); renderAgent();
  toast(`출결표 ${ok.length}장 저장${photos.length ? ", 원본 사진도 좌석 출결에 붙였어요" : ""}`);
  if (m.followUp && !/^(출결표\s*)?(읽어|판독)/.test(m.followUp)) sendToAgent(m.followUp);
}

// ---------- 승인 대기 ----------
let approvalDoneOpen = false;
function renderApproval() {
  const drafts = state.drafts.filter((d) => d.status === "승인 대기");
  const done = state.drafts.filter((d) => d.status !== "승인 대기").slice().reverse();
  const reviews = state.reviews.filter((r) => r.status === "확인 필요");

  const draftHtml = drafts.length ? drafts.map((d) => {
    const s = studentOf(d.sid);
    const ok = d.amountCheck === "일치";
    const now = studentWeek(state, d.sid, d.week).total;
    return `<div class="draft ${d.stale ? "is-stale" : ""}" data-id="${d.id}">
      ${d.stale ? (now <= 0 || now < state.settings.warnMin
        ? `<div class="stale-note"><b>출결이 바뀌어 더 이상 경고 대상이 아님</b> 지금 이번 주 벌금은 ${won(now)}이에요. 반려해 주세요.</div>`
        : `<div class="stale-note"><b>출결이 바뀌어 다시 작성이 필요한 메일</b> 지금 이번 주 벌금은 ${won(now)}이에요. 황소한테 "${esc(s?.name || "")} 경고 메일 다시 써줘"라고 해 주세요.</div>`) : ""}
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
        <button class="btn btn-primary" data-act="approve" ${d.stale ? "disabled title=\"다시 작성 후 승인할 수 있어요\"" : ""}>승인</button>
        <button class="btn" data-act="mail">메일 앱으로 열기</button>
        <button class="btn" data-act="copy">본문 복사</button>
        <button class="btn btn-danger" data-act="reject">반려</button>
      </div>
    </div>`;
  }).join("") : `<div class="empty">승인 대기 메일 없음</div>`;

  $("#view").innerHTML = `
    <h1 class="page-title">발송 승인</h1>
    ${reviews.length ? `<div class="panel"><h3>사람 확인 필요 (${reviews.length})</h3>
      <div class="table-wrap"><table><tbody>${reviews.map((r) => `<tr><td style="width:160px">${esc(r.sid ? displayName(studentOf(r.sid)) : "-")}</td><td>${esc(r.note)}</td><td style="width:90px"><button class="btn" data-review="${r.id}">해결</button></td></tr>`).join("")}</tbody></table></div></div>` : ""}
    <div class="panel"><div class="panel-head"><h3>메일 초안 (${drafts.length})</h3>${drafts.length ? `<button class="btn btn-danger" id="del-pending">대기 메일 모두 삭제</button>` : ""}</div>${draftHtml}</div>
    ${done.length ? `<div class="panel"><div class="panel-head"><details style="flex:1" ${approvalDoneOpen ? "open" : ""} id="done-box"><summary><b>처리 완료 ${done.length}건</b> <span class="small">(승인 ${done.filter((d) => d.status === "승인됨").length} · 반려 ${done.filter((d) => d.status === "반려").length})</span></summary>
      <p class="small" style="margin:8px 0 0">승인은 발송한 메일, 반려는 보내지 않기로 한 메일이에요. 반려를 잘못 눌렀으면 '다시 대기로'를 누르면 돼요.</p>
      <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>학생</th><th style="white-space:nowrap">종류</th><th>주</th><th>제목</th><th>상태</th><th></th></tr></thead><tbody>
      ${done.map((d) => `<tr><td>${esc(displayName(studentOf(d.sid)))}</td><td style="white-space:nowrap">${d.kind}</td><td>${weekLabel(d.week)}</td><td>${esc(d.subject)}</td><td style="white-space:nowrap"><span class="badge ${d.status === "승인됨" ? "b-ok" : "b-muted"}">${d.status === "승인됨" ? "승인(발송)" : "반려(안 보냄)"}</span></td><td style="width:120px">${d.status === "반려" ? `<button class="btn" data-undo="${d.id}">다시 대기로</button>` : ""}</td></tr>`).join("")}
      </tbody></table></div></details><button class="btn btn-danger" id="del-done" style="align-self:flex-start">처리 완료 기록 삭제</button></div></div>` : ""}`;

  $("#del-pending")?.addEventListener("click", () => {
    if (!confirm(`승인 대기 메일 ${drafts.length}건을 모두 삭제할까요?`)) return;
    state.drafts = state.drafts.filter((d) => d.status !== "승인 대기");
    save(`승인 대기 메일 ${drafts.length}건 삭제`); renderApproval(); toast("대기 메일 삭제");
  });
  $("#done-box")?.addEventListener("toggle", (e) => { approvalDoneOpen = e.currentTarget.open; });
  document.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", () => {
    const d = state.drafts.find((x) => x.id === b.dataset.undo);
    if (!d) return;
    const s = studentOf(d.sid);
    if (state.drafts.some((x) => x !== d && x.sid === d.sid && x.week === d.week && x.kind === d.kind && x.status === "승인 대기")) {
      toast(`${s?.name || ""} 같은 주 ${d.kind} 메일이 이미 승인 대기에 있어요.`); return;
    }
    d.status = "승인 대기"; delete d.decidedAt;
    const r = syncStudent(state, d.sid, { remove: false });
    save(`반려 취소: ${s?.name || "-"} (${d.kind}) 승인 대기로 되돌림`); renderApproval();
    toast(r.stale.length ? "승인 대기로 되돌렸어요. 그사이 금액이 바뀌어서 다시 작성이 필요해요." : "승인 대기로 되돌렸어요.");
  }));
  $("#del-done")?.addEventListener("click", () => {
    if (!confirm(`처리 완료 기록 ${done.length}건을 삭제할까요?`)) return;
    state.drafts = state.drafts.filter((d) => d.status === "승인 대기");
    save(`처리 완료 기록 ${done.length}건 삭제`); renderApproval(); toast("처리 완료 기록 삭제");
  });

  document.querySelectorAll(".draft").forEach((el) => {
    const d = state.drafts.find((x) => x.id === el.dataset.id);
    const sync = () => {
      const subject = $(".d-subject", el).value, body = $(".d-body", el).value;
      if (subject === d.subject && body === d.body) return;
      d.subject = subject; d.body = body;
      save(`메일 초안 수정: ${studentOf(d.sid)?.name || "-"} (${d.kind})`);
    };
    $(".d-subject", el).addEventListener("change", sync);
    $(".d-body", el).addEventListener("change", sync);
    const grow = (t) => { t.style.height = "auto"; t.style.height = t.scrollHeight + 4 + "px"; };
    grow($(".d-body", el));
    $(".d-body", el).addEventListener("input", (e) => grow(e.target));
    el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
      sync();
      const s = studentOf(d.sid);
      if (b.dataset.act === "approve") { d.status = "승인됨"; d.decidedAt = new Date().toISOString(); save(`메일 승인: ${s?.name} (${d.kind})`); toast(`${s?.name} 메일을 승인했어요.`); renderApproval(); }
      if (b.dataset.act === "reject") { d.status = "반려"; d.decidedAt = new Date().toISOString(); save(`메일 반려: ${s?.name} (${d.kind})`); renderApproval(); }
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
function renderSettings() {
  const st = state.settings;
  $("#view").innerHTML = `
    <h1 class="page-title">명단·설정</h1>
    <div class="panel">
      <h3>벌금 규칙</h3>
      <div class="form-row">
        <label class="field">무단 결석 1회<input type="number" id="s-abs" value="${st.finePerAbsence}" step="500" min="0" /></label>
        <label class="field">청소 무단 불참 1회<input type="number" id="s-clean" value="${st.finePerCleaning}" step="500" min="0" /></label>
        <label class="field">경고 메일 기준 (주 벌금 이상)<input type="number" id="s-warn" value="${st.warnMin}" step="500" min="0" /></label>
        <button class="btn btn-primary" id="s-save">규칙 저장</button>
      </div>
    </div>
    <div class="panel">
      <h3>메일 머리말과 맺음말</h3>
      
      <div class="mail-tpl">
        <label class="field">머리말<input type="text" id="m-greet" value="${esc(st.mailGreeting)}" /></label>
        <label class="field">맺음말 (경고 메일)<textarea id="m-close" rows="3">${esc(st.mailClosing)}</textarea></label>
        <label class="field">맺음말 (정정 메일)<textarea id="m-close-fix" rows="2">${esc(st.mailClosingFix)}</textarea></label>
        <div><button class="btn btn-primary" id="m-save">머리말·맺음말 저장</button></div>
      </div>
    </div>
    <div class="panel">
      <h3>데이터 관리</h3>
      <div class="data-ops">
        <div><b>출결 기록</b><span class="small">원본 사진 포함, ${Object.keys(state.weeks).length}주, 면제 ${state.exemptions.length}건, 확인 필요 ${state.reviews.length}건</span><button class="btn btn-danger" data-wipe="att">삭제</button></div>
        <div><b>메일 초안·승인 기록</b><span class="small">${state.drafts.length}건</span><button class="btn btn-danger" data-wipe="mail">삭제</button></div>
        <div><b>Agent 대화</b><span class="small">${chat.messages.length}개</span><button class="btn btn-danger" data-wipe="chat">삭제</button></div>
        <div><b>전체 비우기</b><span class="small">명단과 설정만 남김</span><button class="btn btn-danger" data-wipe="all">전체 삭제</button></div>
        <div><b>예시 데이터 불러오기</b><span class="small">3주치 예시 출결</span><button class="btn" data-wipe="seed">불러오기</button></div>
      </div>
      <p class="small" style="margin-top:10px">작업 이력은 삭제되지 않음</p>
    </div>
    <div class="panel">
      <div class="panel-head"><h3>학생 명단 (${state.students.length}명)</h3>
        <div class="btn-row"><button class="btn" id="s-export">데이터 내보내기(JSON)</button></div></div>
      <div class="table-wrap"><table><thead><tr><th>자리</th><th>이름</th><th>학번</th><th>시험</th><th>이메일</th></tr></thead>
      <tbody>${state.students.map((s) => `<tr><td>${placeLabel(s)}</td><td>${esc(s.name)}</td><td>${esc(s.studentNo)}</td><td>${esc(s.exam)}</td><td>${esc(s.email)}</td></tr>`).join("")}</tbody></table></div>
    </div>`;
  $("#s-save").addEventListener("click", () => {
    st.finePerAbsence = Number($("#s-abs").value) || 0;
    st.finePerCleaning = Number($("#s-clean").value) || 0;
    st.warnMin = Number($("#s-warn").value) || 0;
    save(`벌금 규칙 변경: 결석 ${won(st.finePerAbsence)}, 청소 ${won(st.finePerCleaning)}, 경고 기준 ${won(st.warnMin)}`); toast("규칙 저장");
  });
  $("#m-save").addEventListener("click", () => {
    st.mailGreeting = $("#m-greet").value.trim();
    st.mailClosing = $("#m-close").value.trim();
    st.mailClosingFix = $("#m-close-fix").value.trim();
    for (const d of state.drafts) if (d.status === "승인 대기") d.body = wrapMailBody(st, d.kind, d.body);
    save("메일 머리말·맺음말 변경"); toast("머리말·맺음말 저장");
  });
  $("#s-export").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "gosiban-data.json";
    a.click();
  });
  const WIPE = {
    att: ["출결 기록(면제·확인 필요 포함)을 모두 삭제할까요?", () => { state.weeks = {}; state.exemptions = []; state.reviews = []; state.savedSheets = {}; scan = null; photoClear(); }, "출결 기록 삭제"],
    mail: ["메일 초안과 승인 기록을 모두 삭제할까요?", () => { state.drafts = []; }, "메일 기록 삭제"],
    chat: ["Agent 대화를 모두 삭제할까요?", () => resetChat(), "대화 삭제"],
    all: ["명단과 설정만 남기고 출결·메일·대화 기록을 모두 삭제할까요?", () => {
      const keep = { students: state.students, settings: state.settings };
      state = buildEmptyState(); state.students = keep.students;
      state.settings = { ...keep.settings, currentWeek: state.settings.currentWeek };
      resetChat(); scan = null; seatView = null; photoClear();
    }, "전체 삭제"],
    seed: ["지금 기록을 지우고 3주치 예시 데이터를 불러올까요?", () => { state = buildSeedState(); resetChat(); scan = null; seatView = null; photoClear(); }, "예시 데이터 불러옴"],
  };
  document.querySelectorAll("[data-wipe]").forEach((b) => b.addEventListener("click", () => {
    const [q, run, done] = WIPE[b.dataset.wipe];
    if (!confirm(q)) return;
    run(); save(`데이터 관리: ${done}`); render(); renderAgent(); toast(done);
  }));
}

// ---------- 작업 이력 ----------
function agentLogDetail(name, args, result) {
  const who = displayName(studentOf(args.student_id));
  const wk = args.week && state.weeks[args.week] ? ` ${weekLabel(args.week)}` : "";
  if (name === "apply_exemption") return `${who} ${result.where || ""} (${result.type || args.type || ""})`;
  if (name === "set_attendance") return `${who} ${result.where || ""} ${result.before ?? ""}→${result.after ?? ""}`;
  if (name === "create_mail_draft") return `${who} ${args.kind || ""} 메일${wk}`;
  if (name === "flag_for_review") return String(args.note || "").slice(0, 60);
  return "";
}
let logWho = "";
function renderLogs() {
  const all = loadLog().reverse();
  const admins = [...new Set(all.map((l) => l.who))];
  if (logWho && !admins.includes(logWho)) logWho = "";
  const rows = logWho ? all.filter((l) => l.who === logWho) : all;
  const fmt = (iso) => new Date(iso).toLocaleString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  $("#view").innerHTML = `
    <h1 class="page-title">작업 이력</h1>
    <div class="panel">
      <div class="panel-head">
        <label class="field">관리자<select id="log-who"><option value="">전체 (${all.length})</option>${admins.map((a) => `<option value="${esc(a)}" ${a === logWho ? "selected" : ""}>${esc(a)} (${all.filter((l) => l.who === a).length})</option>`).join("")}</select></label>
        <button class="btn" id="log-export" ${rows.length ? "" : "disabled"}>엑셀용 내보내기(CSV)</button>
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="log-table"><thead><tr><th>시간</th><th>관리자</th><th>한 일</th></tr></thead><tbody>
        ${rows.map((l) => `<tr><td>${fmt(l.at)}</td><td><b>${esc(l.who)}</b></td><td>${esc(l.action)}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">기록 없음</div>`}
      <p class="small" style="margin-top:12px">이 브라우저에서 한 일만 기록됨</p>
    </div>`;
  $("#log-who").addEventListener("change", (e) => { logWho = e.target.value; renderLogs(); });
  $("#log-export").addEventListener("click", () => {
    const cell = (t) => `"${String(t).replace(/"/g, '""')}"`;
    const csv = "\ufeff" + [["시간", "관리자", "한 일"], ...rows.map((l) => [fmt(l.at), l.who, l.action])].map((r) => r.map(cell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `관리자기록-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  });
}

// ---------- 관리자 로그인 ----------
function lockedShell(on) {
  document.body.classList.toggle("locked", on);
  if (on) document.title = "로그인 | 미래인재센터 출결관리";
}

function showLogin(message = "") {
  if (agentOpen()) closeAgent();
  me = null; state = null;
  lockedShell(true);
  $("#view").innerHTML = `
    <section class="login">
      <h1 class="page-title">관리자 로그인</h1>
      <form id="login-form" class="login-form">
        <label class="field">관리자 아이디<input type="text" id="l-id" autocomplete="username" required autofocus /></label>
        <label class="field">비밀번호<input type="password" id="l-pw" autocomplete="current-password" required /></label>
        <p class="login-msg" id="l-msg" role="alert">${esc(message)}</p>
        <button class="btn btn-primary" type="submit" id="l-btn">로그인</button>
      </form>
      <div class="demo-box">
        <p class="demo-title">처음 오셨나요? 체험 계정으로 둘러보세요</p>
        <p class="demo-cred">아이디 <b>demo</b> · 비밀번호 <b>demo1234</b></p>
        <button class="btn" type="button" id="demo-btn">체험 계정으로 로그인</button>
        <p class="small">학생과 출결 데이터는 모두 가상입니다. 바꾼 내용은 지금 쓰는 브라우저에만 저장돼요.</p>
      </div>
      <p class="small">5회 실패 시 10분 잠금</p>
    </section>`;
  $("#demo-btn").addEventListener("click", () => {
    $("#l-id").value = "demo"; $("#l-pw").value = "demo1234";
    $("#login-form").requestSubmit();
  });
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#l-btn").disabled = true;
    try {
      const r = await api("/api/auth", { method: "POST", body: { action: "login", id: $("#l-id").value, password: $("#l-pw").value } });
      afterLogin(r.user, true);
    } catch (err) {
      $("#l-msg").textContent = err.message;
      $("#l-btn").disabled = false;
      $("#l-pw").value = ""; $("#l-pw").focus();
    }
  });
}

function afterLogin(user, fresh = false) {
  me = user;
  if (fresh) logAction("로그인");
  state = loadState();
  save(); // 처음 데이터와 정리한 초안을 바로 저장
  chat = loadChat();
  $("#who").innerHTML = `<span><b>${esc(me.name)}</b> 로그인 중</span><button class="btn-link" id="logout">로그아웃</button>`;
  $("#logout").addEventListener("click", async () => {
    logAction("로그아웃");
    try { await api("/api/auth", { method: "POST", body: { action: "logout" } }); } catch {}
    showLogin("로그아웃했어요.");
  });
  lockedShell(false);
  if (location.hash === "#agent") history.replaceState(null, "", "#dashboard");
  render();
}

async function boot() {
  try {
    const r = await api("/api/auth");
    afterLogin(r.user);
  } catch (e) {
    showLogin(e.status === 401 ? "" : e.message);
  }
}

boot();

