// 관리자 로그인, 로그아웃, 로그인 상태 확인
import {
  handle, readBody, requireSameSite, HttpError, checkCredentials, sessionUser,
  setSessionCookie, clearSessionCookie, checkLock, recordFail, clearFails,
} from "./_lib.js";

export default handle(async (req, res) => {
  if (req.method === "GET") {
    const id = sessionUser(req);
    if (!id) return res.status(401).json({ error: "로그인이 필요해요." });
    return res.status(200).json({ user: { name: id } });
  }
  if (req.method !== "POST") throw new HttpError(405, "지원하지 않는 요청이에요.");
  requireSameSite(req);
  const body = readBody(req);

  if (body.action === "login") {
    checkLock(req);
    if (!body.id || !body.password) throw new HttpError(400, "아이디와 비밀번호를 입력해 주세요.");
    const id = checkCredentials(String(body.id).trim(), String(body.password));
    if (!id) {
      const left = recordFail(req);
      throw new HttpError(401, left > 0 ? `아이디나 비밀번호가 맞지 않아요. ${left}번 더 틀리면 잠시 잠겨요.` : "아이디나 비밀번호가 맞지 않아요. 10분 뒤 다시 시도해 주세요.");
    }
    clearFails(req);
    setSessionCookie(req, res, id);
    return res.status(200).json({ user: { name: id } });
  }

  if (body.action === "logout") {
    clearSessionCookie(req, res);
    return res.status(200).json({ ok: true });
  }

  throw new HttpError(400, "알 수 없는 요청이에요.");
});
