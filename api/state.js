// 출결·벌금·메일 초안 데이터. 로그인한 사람만 읽고 쓸 수 있어요.
import { handle, readBody, requireSameSite, requireUser, HttpError, db, audit } from "./_lib.js";

const MAX_BYTES = 3_000_000;

export default handle(async (req, res) => {
  const user = await requireUser(req);
  if (req.method === "GET") {
    const saved = await db.getJson("state");
    return res.status(200).json(saved || { rev: 0, state: null });
  }
  if (req.method !== "PUT") throw new HttpError(405, "지원하지 않는 요청이에요.");
  requireSameSite(req);
  const body = readBody(req);
  if (!body.state || typeof body.state !== "object") throw new HttpError(400, "저장할 데이터가 없어요.");
  if (JSON.stringify(body.state).length > MAX_BYTES) throw new HttpError(413, "데이터가 너무 커요.");
  const saved = (await db.getJson("state")) || { rev: 0 };
  // 다른 사람이 먼저 저장했으면 덮어쓰지 않고 알려줘요
  if (Number(body.rev) !== Number(saved.rev)) {
    return res.status(409).json({ error: "다른 곳에서 먼저 저장한 내용이 있어요. 최신 데이터를 불러왔어요.", rev: saved.rev, state: saved.state });
  }
  const next = { rev: saved.rev + 1, state: body.state, savedAt: new Date().toISOString(), savedBy: user.id };
  await db.setJson("state", next);
  if (body.note) await audit(user, "데이터 변경", body.note);
  return res.status(200).json({ rev: next.rev, savedAt: next.savedAt });
});
