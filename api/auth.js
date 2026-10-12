// 로그인, 로그아웃, 내 정보, 내 비밀번호 바꾸기
import {
  handle, readBody, requireSameSite, HttpError, ensureAdmin, getUsers, saveUsers, currentUser, requireUser,
  verifyPassword, hashPassword, checkPasswordRule, setSessionCookie, clearSessionCookie,
  checkLock, recordFail, clearFails, audit, publicUser,
} from "./_lib.js";

export default handle(async (req, res) => {
  if (req.method === "GET") {
    await ensureAdmin();
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: "로그인이 필요해요." });
    return res.status(200).json({ user: { ...publicUser(u), mustChange: Boolean(u.mustChange) } });
  }
  if (req.method !== "POST") throw new HttpError(405, "지원하지 않는 요청이에요.");
  requireSameSite(req);
  const body = readBody(req);

  if (body.action === "login") {
    const id = String(body.id || "").trim();
    if (!id || !body.password) throw new HttpError(400, "아이디와 비밀번호를 입력해 주세요.");
    await checkLock(id);
    const users = await ensureAdmin();
    const u = users[id];
    if (!u || !verifyPassword(body.password, u.password)) {
      const left = await recordFail(id);
      await audit({ id, name: "-" }, "로그인 실패");
      throw new HttpError(401, left > 0 ? `아이디나 비밀번호가 맞지 않아요. ${left}번 더 틀리면 잠시 잠겨요.` : "아이디나 비밀번호가 맞지 않아요. 잠시 뒤 다시 시도해 주세요.");
    }
    await clearFails(id);
    u.lastLoginAt = new Date().toISOString();
    await saveUsers(users);
    setSessionCookie(req, res, u);
    await audit(u, "로그인");
    return res.status(200).json({ user: { ...publicUser(u), mustChange: Boolean(u.mustChange) } });
  }

  if (body.action === "logout") {
    const u = await currentUser(req);
    clearSessionCookie(req, res);
    if (u) await audit(u, "로그아웃");
    return res.status(200).json({ ok: true });
  }

  if (body.action === "change-password") {
    const me = await requireUser(req);
    if (!verifyPassword(body.current, me.password)) throw new HttpError(400, "현재 비밀번호가 맞지 않아요.");
    checkPasswordRule(body.next);
    const users = await getUsers();
    const u = users[me.id];
    u.password = hashPassword(body.next);
    u.sessionVersion = (u.sessionVersion || 0) + 1; // 다른 기기에 로그인된 세션은 끊어요
    delete u.mustChange;
    await saveUsers(users);
    setSessionCookie(req, res, u);
    await audit(u, "비밀번호 변경");
    return res.status(200).json({ ok: true });
  }

  throw new HttpError(400, "알 수 없는 요청이에요.");
});
