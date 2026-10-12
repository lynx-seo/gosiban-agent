// 서버 공통 기능: 저장소, 비밀번호, 로그인 세션, 접속 기록
// 이 파일은 이름이 _로 시작해서 Vercel이 주소로 공개하지 않아요.
import crypto from "node:crypto";

const SESSION_HOURS = 8;
const MAX_FAILS = 5;
const LOCK_MINUTES = 10;
export const ROLES = { admin: "관리자", staff: "근로생" };

// ---------- 저장소 (Upstash Redis, Vercel Marketplace) ----------
const KV_URL = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const mem = globalThis.__gosibanMem || (globalThis.__gosibanMem = new Map()); // 내 컴퓨터에서 시험할 때만 사용

export function storeReady() {
  return Boolean(KV_URL() && KV_TOKEN()) || !process.env.VERCEL;
}

async function kv(command) {
  if (!KV_URL() || !KV_TOKEN()) {
    if (process.env.VERCEL) throw new HttpError(500, "데이터베이스가 연결되지 않았어요. Vercel에서 Upstash Redis를 연결해 주세요.");
    return memCommand(command);
  }
  const r = await fetch(KV_URL(), {
    method: "POST",
    headers: { Authorization: `Bearer ${KV_TOKEN()}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new HttpError(502, `데이터베이스 오류: ${data.error || r.status}`);
  return data.result;
}

function memCommand([cmd, key, ...args]) {
  const c = cmd.toUpperCase();
  if (c === "GET") return mem.has(key) ? mem.get(key) : null;
  if (c === "SET") { mem.set(key, args[0]); return "OK"; }
  if (c === "DEL") { mem.delete(key); return 1; }
  if (c === "INCR") { const v = Number(mem.get(key) || 0) + 1; mem.set(key, String(v)); return v; }
  if (c === "EXPIRE") return 1;
  if (c === "LPUSH") { const l = mem.get(key) || []; l.unshift(...args.reverse()); mem.set(key, l); return l.length; }
  if (c === "LTRIM") { const l = mem.get(key) || []; mem.set(key, l.slice(Number(args[0]), Number(args[1]) + 1)); return "OK"; }
  if (c === "LRANGE") { const l = mem.get(key) || []; return l.slice(Number(args[0]), Number(args[1]) + 1); }
  throw new Error(`지원하지 않는 명령: ${c}`);
}

export const db = {
  async getJson(key) { const v = await kv(["GET", key]); return v == null ? null : JSON.parse(v); },
  async setJson(key, value) { return kv(["SET", key, JSON.stringify(value)]); },
  del(key) { return kv(["DEL", key]); },
  incr(key) { return kv(["INCR", key]); },
  expire(key, sec) { return kv(["EXPIRE", key, String(sec)]); },
  lpush(key, value) { return kv(["LPUSH", key, value]); },
  ltrim(key, a, b) { return kv(["LTRIM", key, String(a), String(b)]); },
  lrange(key, a, b) { return kv(["LRANGE", key, String(a), String(b)]); },
};

// ---------- 오류와 응답 ----------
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

// ---------- 비밀번호 ----------
export function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, hash] = stored.split(":");
  const test = crypto.scryptSync(String(password), salt, 64);
  const real = Buffer.from(hash, "hex");
  return real.length === test.length && crypto.timingSafeEqual(real, test);
}

export function checkPasswordRule(password) {
  const p = String(password || "");
  if (p.length < 8) throw new HttpError(400, "비밀번호는 8자 이상이어야 해요.");
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) throw new HttpError(400, "비밀번호에 영문과 숫자를 모두 넣어 주세요.");
}

// ---------- 세션 쿠키 ----------
function secret() {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= 16) return s;
  if (process.env.VERCEL) throw new HttpError(500, "AUTH_SECRET 환경 변수(16자 이상)를 Vercel에 넣어 주세요.");
  return "local-dev-only-secret-change-me";
}
const b64 = (buf) => Buffer.from(buf).toString("base64url");
const sign = (data) => b64(crypto.createHmac("sha256", secret()).update(data).digest());

export function makeSessionToken(user, now = Date.now()) {
  const payload = b64(JSON.stringify({ u: user.id, v: user.sessionVersion || 0, exp: now + SESSION_HOURS * 3600e3 }));
  return `${payload}.${sign(payload)}`;
}

export function readSessionToken(token, now = Date.now()) {
  if (!token || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!data.exp || data.exp < now) return null;
    return data;
  } catch {
    return null;
  }
}

function cookieAttrs(req) {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "");
  return `Path=/; HttpOnly; SameSite=Strict${local ? "" : "; Secure"}`;
}
export function setSessionCookie(req, res, user) {
  res.setHeader("Set-Cookie", `gosiban_session=${makeSessionToken(user)}; Max-Age=${SESSION_HOURS * 3600}; ${cookieAttrs(req)}`);
}
export function clearSessionCookie(req, res) {
  res.setHeader("Set-Cookie", `gosiban_session=; Max-Age=0; ${cookieAttrs(req)}`);
}
function cookieValue(req, name) {
  const m = String(req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

// ---------- 계정 ----------
export async function getUsers() {
  return (await db.getJson("users")) || {};
}
export async function saveUsers(users) {
  await db.setJson("users", users);
}
export const publicUser = (u) => ({ id: u.id, name: u.name, role: u.role, roleName: ROLES[u.role], createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null });

// 처음 접속할 때 관리자 계정이 하나도 없으면 환경 변수의 관리자 계정을 만들어요
export async function ensureAdmin() {
  const users = await getUsers();
  if (Object.keys(users).length) return users;
  const id = process.env.ADMIN_ID;
  const pw = process.env.ADMIN_PASSWORD;
  if (!id || !pw) {
    if (process.env.VERCEL) throw new HttpError(500, "ADMIN_ID와 ADMIN_PASSWORD 환경 변수를 Vercel에 넣어 주세요.");
    users.admin = { id: "admin", name: "관리자", role: "admin", password: hashPassword("admin1234"), createdAt: new Date().toISOString(), mustChange: true };
  } else {
    users[id] = { id, name: "관리자", role: "admin", password: hashPassword(pw), createdAt: new Date().toISOString() };
  }
  await saveUsers(users);
  return users;
}

export async function currentUser(req) {
  const data = readSessionToken(cookieValue(req, "gosiban_session"));
  if (!data) return null;
  const users = await getUsers();
  const u = users[data.u];
  if (!u || (u.sessionVersion || 0) !== data.v) return null; // 삭제되었거나 비밀번호가 바뀐 계정은 바로 로그아웃
  return u;
}

export async function requireUser(req, role) {
  const u = await currentUser(req);
  if (!u) throw new HttpError(401, "로그인이 필요해요.");
  if (role === "admin" && u.role !== "admin") throw new HttpError(403, "관리자만 할 수 있어요.");
  return u;
}

// ---------- 로그인 시도 제한 ----------
export async function checkLock(id) {
  const fails = Number((await db.getJson(`fail:${id}`)) || 0);
  if (fails >= MAX_FAILS) throw new HttpError(429, `비밀번호를 ${MAX_FAILS}번 틀려서 ${LOCK_MINUTES}분 동안 잠겼어요.`);
}
export async function recordFail(id) {
  const n = await db.incr(`fail:${id}`);
  await db.expire(`fail:${id}`, LOCK_MINUTES * 60);
  return MAX_FAILS - n;
}
export async function clearFails(id) {
  await db.del(`fail:${id}`);
}

// ---------- 접속 기록 ----------
export async function audit(user, action, detail = "") {
  const entry = JSON.stringify({ at: new Date().toISOString(), user: user?.id || "-", name: user?.name || "-", action, detail: String(detail).slice(0, 200) });
  await db.lpush("audit", entry);
  await db.ltrim("audit", 0, 499); // 최근 500건만 보관
}
