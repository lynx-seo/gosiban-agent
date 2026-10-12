// 계정 관리 (관리자만)
import {
  handle, readBody, requireSameSite, requireUser, HttpError, getUsers, saveUsers,
  hashPassword, checkPasswordRule, audit, publicUser, ROLES,
} from "./_lib.js";

export default handle(async (req, res) => {
  const me = await requireUser(req, "admin");
  const users = await getUsers();
  if (req.method === "GET") {
    return res.status(200).json({ users: Object.values(users).map(publicUser) });
  }
  if (req.method !== "POST") throw new HttpError(405, "지원하지 않는 요청이에요.");
  requireSameSite(req);
  const body = readBody(req);

  if (body.action === "add") {
    const id = String(body.id || "").trim();
    if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(id)) throw new HttpError(400, "아이디는 영문, 숫자, _ . - 로 3~20자예요.");
    if (users[id]) throw new HttpError(409, "이미 있는 아이디예요.");
    if (!ROLES[body.role]) throw new HttpError(400, "권한을 골라 주세요.");
    const name = String(body.name || "").trim().slice(0, 20);
    if (!name) throw new HttpError(400, "이름을 입력해 주세요.");
    checkPasswordRule(body.password);
    users[id] = { id, name, role: body.role, password: hashPassword(body.password), createdAt: new Date().toISOString(), mustChange: true };
    await saveUsers(users);
    await audit(me, "계정 추가", `${name}(${id}), ${ROLES[body.role]}`);
    return res.status(200).json({ users: Object.values(users).map(publicUser) });
  }

  if (body.action === "remove") {
    const u = users[body.id];
    if (!u) throw new HttpError(404, "없는 계정이에요.");
    if (u.id === me.id) throw new HttpError(400, "내 계정은 지울 수 없어요.");
    delete users[u.id];
    await saveUsers(users);
    await audit(me, "계정 삭제", `${u.name}(${u.id})`);
    return res.status(200).json({ users: Object.values(users).map(publicUser) });
  }

  if (body.action === "reset-password") {
    const u = users[body.id];
    if (!u) throw new HttpError(404, "없는 계정이에요.");
    checkPasswordRule(body.password);
    u.password = hashPassword(body.password);
    u.sessionVersion = (u.sessionVersion || 0) + 1;
    u.mustChange = true;
    await saveUsers(users);
    await audit(me, "비밀번호 초기화", `${u.name}(${u.id})`);
    return res.status(200).json({ ok: true });
  }

  throw new HttpError(400, "알 수 없는 요청이에요.");
});
