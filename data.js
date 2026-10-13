import { MAIL_DEFAULTS, mondayOf } from "./logic.js";

// 시연용 가짜 데이터입니다. 실제 학생 정보는 절대 넣지 마세요.
// 이메일은 테스트 전용 도메인(example.com)을 사용합니다.

// 학번은 'D 또는 F' + 숫자 6자리. 알파벳과 숫자 모두 무작위지만, 숫자 6자리는 서로 겹치지 않아요.
// 매번 같은 시연 데이터가 나오도록 고정된 씨앗값(seed)으로 무작위 값을 만듭니다.
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// [이름, 시험 유형]. 실제처럼 흔한 이름을 쓰고, 동명이인을 일부러 여러 쌍 넣었어요.
// - 이름은 같고 시험이 다름 (2차 구분): 김민준, 김지우, 이도현
// - 이름도 시험도 같음 (3차 학번 구분): 이서연, 최수아, 박서준
const ROSTER = [
  // 3층 20명
  ["김민준", "5급 공채"], ["김민준", "변리사"], ["이서연", "7급 공무원"], ["박지호", "공인노무사"],
  ["김지우", "LEET"], ["정도윤", "CPA"], ["이지민", "5급 공채"], ["최현우", "7급 공무원"],
  ["윤하린", "변리사"], ["장민서", "공인노무사"], ["이준서", "CPA"], ["김서윤", "LEET"],
  ["이도현", "5급 공채"], ["박서준", "세무사"], ["최수아", "7급 공무원"], ["정하은", "CPA"],
  ["강민재", "감정평가사"], ["조유진", "5급 공채"], ["윤서진", "변리사"], ["임지원", "공인노무사"],
  // 4층 20명
  ["김도윤", "CPA"], ["이하준", "감정평가사"], ["박지민", "세무사"], ["김지우", "CPA"],
  ["최예린", "5급 공채"], ["정우진", "세무사"], ["이서연", "7급 공무원"], ["강서현", "5급 공채"],
  ["최수아", "7급 공무원"], ["이도현", "변리사"], ["박서준", "세무사"], ["김하윤", "감정평가사"],
  ["이준혁", "공인노무사"], ["정지안", "변리사"], ["한서영", "5급 공채"], ["김민서", "CPA"],
  ["오지훈", "7급 공무원"], ["이수빈", "LEET"], ["장예준", "5급 공채"], ["서지호", "7급 공무원"],
];
export const PER_FLOOR = 20;

// 층마다 같은 좌석 배치 (종이 출결표와 화면이 같은 모양). [열, 행], 9열 × 6행, 2행은 통로
export const SEAT_LAYOUT = {
  1: [1, 1], 2: [2, 1], 3: [3, 1], 4: [4, 1],
  5: [6, 1], 6: [7, 1], 7: [8, 1], 8: [9, 1],
  9: [1, 3], 10: [1, 4], 11: [1, 5], 12: [1, 6],
  13: [4, 3], 14: [5, 3], 15: [4, 4], 16: [5, 4],
  17: [7, 3], 18: [8, 3], 19: [7, 4], 20: [8, 4],
};
function buildStudents() {
  const rand = seededRandom(20261001);
  const used = new Set();
  return ROSTER.map(([name, exam], i) => {
    let digits;
    do {
      digits = String(Math.floor(rand() * 1000000)).padStart(6, "0");
    } while (used.has(digits));
    used.add(digits);
    const studentNo = (rand() < 0.5 ? "D" : "F") + digits;
    if (i >= 12) rand(); // 예전 학번이 그대로 유지되도록 순서 맞춤
    const floor = i < PER_FLOOR ? 3 : 4;
    const seat = (i % PER_FLOOR) + 1;
    return {
      id: `s${String(i + 1).padStart(2, "0")}`,
      no: seat,
      floor,
      seat,
      name,
      studentNo,
      exam,
      email: `${studentNo.toLowerCase()}@example.com`,
    };
  });
}

export const SEED_STUDENTS = buildStudents();

// 칸 번호: (요일 0~4: 월~금) * 3 + (0 아침, 1 점심, 2 저녁)
function buildWeek(start, cleaning, absences, cleaningMiss = [], unknown = {}) {
  const att = {};
  const clean = {};
  for (const s of SEED_STUDENTS) {
    const marks = Array(15).fill("O");
    for (const slot of absences[s.id] || []) marks[slot] = "X";
    for (const slot of unknown[s.id] || []) marks[slot] = "?";
    att[s.id] = marks;
    clean[s.id] = cleaning ? (cleaningMiss.includes(s.id) ? "X" : "O") : "-";
  }
  return { start, cleaning, att, clean };
}

export function buildSeedState() {
  const weeks = {
    "2026-09-14": buildWeek(
      "2026-09-14",
      true,
      { s03: [2], s06: [7, 8], s10: [0], s23: [0, 1], s31: [14], s37: [5] },
      ["s06", "s11", "s32"]
    ),
    "2026-09-21": buildWeek(
      "2026-09-21",
      false,
      { s01: [9], s04: [3], s06: [12, 13, 14], s08: [5], s28: [6], s32: [0, 3] }
    ),
    "2026-09-28": buildWeek(
      "2026-09-28",
      true,
      { s02: [8], s06: [1, 4], s09: [10, 11], s12: [6], s25: [2], s34: [9, 10, 11], s38: [13] },
      ["s06", "s09", "s34"],
      { s05: [3], s39: [7] }
    ),
  };

  const exemptions = [
    { id: "e1", sid: "s11", week: "2026-09-14", slot: "clean", type: "사전고지", reason: "가족 행사로 청소 불참 사전고지", createdAt: "2026-09-16T09:00:00+09:00" },
    { id: "e2", sid: "s08", week: "2026-09-21", slot: 5, type: "사전고지", reason: "병원 진료 사전고지", createdAt: "2026-09-22T08:30:00+09:00" },
  ];

  // 지난주 경고 메일은 이미 승인(발송 완료)된 상태로 가정합니다.
  const drafts = [
    {
      id: "d1", sid: "s04", week: "2026-09-21", kind: "경고", status: "승인됨",
      subject: "[고시반] 9월 4주차 (9/21~9/25) 출결 벌금 안내",
      body: "박지호 님, 9월 22일(화) 아침 출석이 무단 결석으로 확인되어 벌금 1,000원이 부과되었습니다. 이번 주 벌금 1,000원, 누적 벌금 1,000원입니다. 공결 사유가 있으면 공결증을 제출해 주세요.",
      createdAt: "2026-09-27T10:00:00+09:00",
    },
    {
      id: "d2", sid: "s06", week: "2026-09-21", kind: "경고", status: "승인됨",
      subject: "[고시반] 9월 4주차 (9/21~9/25) 출결 벌금 안내",
      body: "정도윤 님, 9월 25일(금) 하루 전체 출석이 무단 결석으로 확인되어 벌금 3,000원이 부과되었습니다. 누적 벌금은 10,000원입니다.",
      createdAt: "2026-09-27T10:00:00+09:00",
    },
    {
      id: "d3", sid: "s01", week: "2026-09-21", kind: "경고", status: "승인됨",
      subject: "[고시반] 9월 4주차 (9/21~9/25) 출결 벌금 안내",
      body: "김민준(5급 공채) 님, 9월 24일(목) 아침 출석이 무단 결석으로 확인되어 벌금 1,000원이 부과되었습니다.",
      createdAt: "2026-09-27T10:00:00+09:00",
    },
  ];

  return {
    version: 1,
    students: SEED_STUDENTS.map((s) => ({ ...s })),
    weeks,
    exemptions,
    drafts,
    reviews: [],
    settings: {
      finePerAbsence: 1000,
      finePerCleaning: 5000,
      warnMin: 1000,
      currentWeek: "2026-09-28",
      ...MAIL_DEFAULTS,
    },
  };
}

// 명단과 설정만 남기고 출결·메일 기록이 하나도 없는 상태
export function buildEmptyState(today = new Date()) {
  const s = buildSeedState();
  const local = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  s.weeks = {};
  s.exemptions = [];
  s.drafts = [];
  s.reviews = [];
  s.settings.currentWeek = mondayOf(local);
  return s;
}
