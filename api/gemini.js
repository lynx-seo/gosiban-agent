// Gemini를 대신 불러주는 서버 함수. 로그인한 사람만 쓸 수 있고, API 키는 브라우저에 절대 보내지 않아요.
import { handle, readBody, requireSameSite, requireUser, HttpError, db } from "./_lib.js";

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const DAILY_LIMIT = 300; // 하루 AI 호출 상한 (무료 사용량 보호)

export default handle(async (req, res) => {
  if (req.method !== "POST") throw new HttpError(405, "POST만 지원해요.");
  requireSameSite(req);
  await requireUser(req);

  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new HttpError(500, "GEMINI_API_KEY 환경 변수가 없어요. Vercel 설정에서 추가해 주세요.");

  const dayKey = `gemini:${new Date().toISOString().slice(0, 10)}`;
  const used = await db.incr(dayKey);
  if (used === 1) await db.expire(dayKey, 2 * 86400);
  if (used > DAILY_LIMIT) throw new HttpError(429, `오늘 AI 사용 한도(${DAILY_LIMIT}회)를 넘었어요. 내일 다시 써 주세요.`);

  const body = readBody(req);
  if (!Array.isArray(body.input) || body.input.length === 0) throw new HttpError(400, "input이 비어 있어요.");

  const payload = { model: process.env.GEMINI_MODEL || "gemini-3.8-flash", store: false, input: body.input };
  if (Array.isArray(body.tools) && body.tools.length) payload.tools = body.tools;
  if (body.generation_config) payload.generation_config = body.generation_config;

  let r;
  try {
    r = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    throw new HttpError(502, `Gemini에 연결하지 못했어요: ${e.message}`);
  }
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 500) }; }
  if (!r.ok) {
    const msg = data?.error?.message || data?.error || `Gemini 오류 (${r.status})`;
    const hint = r.status === 429 ? " 무료 사용량 한도에 걸렸어요. 1분쯤 뒤에 다시 해 보세요." : "";
    throw new HttpError(r.status, `${msg}${hint}`);
  }
  res.status(200).json(data);
});
