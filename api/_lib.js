// 서버 공통 기능: 관리자 로그인 확인
// 이 파일은 이름이 _로 시작해서 Vercel이 주소로 공개하지 않아요.
import crypto from "node:crypto";

const SESSION_HOURS = 8;
const MAX_FAILS = 5;
const LOCK_MINUTES = 10;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function handle(fn) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await fn(req, res);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(e);
      res.status(status).json({ error: e.message || "서버 오류" });
    }
  };
}

export function readBody(req) {
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  return req.body || {};
}

// 다른 사이트가 몰래 요청을 보내지 못하게, 이 사이트 화면에서 보낸 요청만 받아요
export function requireSameSite(req) {
  if (req.method === "GET") return;
  if (req.headers["x-requested-with"] !== "gosiban") throw new HttpError(403, "허용되지 않은 요청이에요.");
}

// ---------- 관리자 계정 (Vercel 환경 변수) ----------
// ADMIN_ACCOUNTS = "아이디:비밀번호,아이디2:비밀번호2" 처럼 여러 명을 넣을 수 있어요.
// 예전처럼 ADMIN_ID와 ADMIN_PASSWORD 한 쌍만 넣어도 돼요.
export const DEMO = { id: "demo", password: "demo1234" };

export function adminAccounts(env = process.env) {
  const list = [];
  for (const pair of String(env.ADMIN_ACCOUNTS || "").split(",")) {
    const i = pair.indexOf(":");
    if (i > 0) list.push({ id: pair.slice(0, i).trim(), password: pair.slice(i + 1).trim() });
  }
  if (env.ADMIN_ID && env.ADMIN_PASSWORD) list.push({ id: env.ADMIN_ID.trim(), password: env.ADMIN_PASSWORD });
  const valid = list.filter((a) => a.id && a.password);
  // 포트폴리오용 체험 계정: 로그인 화면에 공개해 둔 계정이에요. DEMO_ACCOUNT=off 로 끌 수 있어요.
  if (valid.length) return env.DEMO_ACCOUNT === "off" || valid.some((a) => a.id === DEMO.id) ? valid : [...valid, DEMO];
  if (env.VERCEL) throw new HttpError(500, "ADMIN_ACCOUNTS(또는 ADMIN_ID와 ADMIN_PASSWORD) 환경 변수를 Vercel에 넣어 주세요.");
  return [{ id: "admin", password: "admin1234" }, { id: "admin2", password: "admin1234" }, DEMO]; // 내 컴퓨터에서 시험할 때만
}

function secret() {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= 16) return s;
  if (process.env.VERCEL) throw new HttpError(500, "AUTH_SECRET 환경 변수(16자 이상)를 Vercel에 넣어 주세요.");
  return "local-dev-only-secret-change-me";
}

const digest = (text) => crypto.createHash("sha256").update(String(text)).digest();
function same(a, b) {
  return crypto.timingSafeEqual(digest(a), digest(b)); // 길이와 상관없이 같은 시간에 비교
}

// 맞는 계정이 있으면 그 아이디를, 없으면 null을 돌려줘요
export function checkCredentials(id, password) {
  let found = null;
  for (const admin of adminAccounts()) {
    const okId = same(id, admin.id);
    const okPw = same(password, admin.password);
    if (okId && okPw) found = admin.id;
  }
  return found;
}

// ---------- 로그인 쿠키 (서명해서 위조를 막아요) ----------
const b64 = (buf) => Buffer.from(buf).toString("base64url");
const sign = (data) => b64(crypto.createHmac("sha256", secret()).update(data).digest());
// 관리자 비밀번호를 바꾸면 기존 로그인은 모두 끊기도록 비밀번호 지문을 넣어요
const pwPrint = (a) => b64(digest(`${a.id}:${a.password}`)).slice(0, 12);
const accountOf = (id) => adminAccounts().find((a) => a.id === id);

export function makeSessionToken(id, now = Date.now()) {
  const a = accountOf(id);
  if (!a) throw new HttpError(401, "없는 관리자 계정이에요.");
  const payload = b64(JSON.stringify({ u: a.id, p: pwPrint(a), exp: now + SESSION_HOURS * 3600e3 }));
  return `${payload}.${sign(payload)}`;
}

export function readSessionToken(token, now = Date.now()) {
  if (!token || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    const a = accountOf(data.u);
    if (!a || !data.exp || data.exp < now || data.p !== pwPrint(a)) return null;
    return data;
  } catch {
    return null;
  }
}

function cookieAttrs(req) {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "");
  return `Path=/; HttpOnly; SameSite=Strict${local ? "" : "; Secure"}`;
}
export function setSessionCookie(req, res, id) {
  res.setHeader("Set-Cookie", `gosiban_session=${makeSessionToken(id)}; Max-Age=${SESSION_HOURS * 3600}; ${cookieAttrs(req)}`);
}
export function clearSessionCookie(req, res) {
  res.setHeader("Set-Cookie", `gosiban_session=; Max-Age=0; ${cookieAttrs(req)}`);
}

// 로그인한 관리자 아이디 (로그인 안 했으면 null)
export function sessionUser(req) {
  const m = String(req.headers.cookie || "").match(/(?:^|;\s*)gosiban_session=([^;]+)/);
  return (m && readSessionToken(m[1])?.u) || null;
}
export function isLoggedIn(req) {
  return Boolean(sessionUser(req));
}

export function requireAdmin(req) {
  if (!isLoggedIn(req)) throw new HttpError(401, "로그인이 필요해요.");
}

// ---------- 로그인 시도 제한 ----------
// 데이터베이스 없이 서버 메모리에 기록해요. 서버가 다시 시작되면 초기화돼요.
const fails = globalThis.__gosibanFails || (globalThis.__gosibanFails = new Map());
const ipOf = (req) => String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "-").split(",")[0].trim();

export function checkLock(req) {
  const f = fails.get(ipOf(req));
  if (f && f.count >= MAX_FAILS && Date.now() < f.until) {
    const min = Math.ceil((f.until - Date.now()) / 60000);
    throw new HttpError(429, `비밀번호를 ${MAX_FAILS}번 틀려서 잠겼어요. ${min}분 뒤 다시 시도해 주세요.`);
  }
}
export function recordFail(req) {
  const key = ipOf(req);
  const f = fails.get(key);
  const next = f && Date.now() < f.until ? f.count + 1 : 1;
  fails.set(key, { count: next, until: Date.now() + LOCK_MINUTES * 60000 });
  return MAX_FAILS - next;
}
export function clearFails(req) {
  fails.delete(ipOf(req));
}
