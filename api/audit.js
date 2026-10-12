// 접속 기록 보기 (관리자만)
import { handle, requireUser, HttpError, db } from "./_lib.js";

export default handle(async (req, res) => {
  await requireUser(req, "admin");
  if (req.method !== "GET") throw new HttpError(405, "지원하지 않는 요청이에요.");
  const rows = (await db.lrange("audit", 0, 199)) || [];
  return res.status(200).json({ entries: rows.map((r) => { try { return JSON.parse(r); } catch { return null; } }).filter(Boolean) });
});
