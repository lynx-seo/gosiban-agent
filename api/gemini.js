// Gemini를 대신 불러주는 서버 함수. 관리자로 로그인해야 쓸 수 있고, API 키는 브라우저에 절대 보내지 않아요.
import { handle, readBody, requireSameSite, requireAdmin, HttpError } from "./_lib.js";

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const MAX_BODY = 4 * 1024 * 1024;          // Vercel 요청 한도(4.5MB)보다 조금 작게
const RETRY_STATUS = new Set([429, 500, 503]); // 잠깐 붐빌 때 나는 오류
const RETRY_WAITS = [1500, 4000];          // 두 번까지 다시 시도 (1.5초, 4초 뒤)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 붐비거나 사용량 한도에 잠깐 걸리면 자동으로 다시 시도해요
export async function callWithRetry(doFetch, waits = RETRY_WAITS) {
  for (let attempt = 0; ; attempt++) {
    const r = await doFetch();
    if (r.ok || !RETRY_STATUS.has(r.status) || attempt >= waits.length) return r;
    const after = Number(r.headers?.get?.("retry-after"));
    await sleep(after > 0 && after <= 10 ? after * 1000 : waits[attempt]);
  }
}

export default handle(async (req, res) => {
  if (req.method !== "POST") throw new HttpError(405, "POST만 지원해요.");
  requireSameSite(req);
  requireAdmin(req);

  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new HttpError(500, "GEMINI_API_KEY 환경 변수가 없어요. Vercel 설정에서 추가해 주세요.");

  const body = readBody(req);
  if (!Array.isArray(body.input) || body.input.length === 0) throw new HttpError(400, "input이 비어 있어요.");

  const payload = { model: process.env.GEMINI_MODEL || "gemini-3.8-flash", store: false, input: body.input };
  if (Array.isArray(body.tools) && body.tools.length) payload.tools = body.tools;
  if (body.generation_config) payload.generation_config = body.generation_config;
  const json = JSON.stringify(payload);
  if (json.length > MAX_BODY) throw new HttpError(413, "보내는 내용이 너무 커요. 사진을 더 작게 찍거나 '새 대화'로 대화를 비우고 다시 해 주세요.");

  let r;
  try {
    r = await callWithRetry(() => fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: json,
      signal: AbortSignal.timeout(55000),
    }));
  } catch (e) {
    const timeout = e.name === "TimeoutError" || e.name === "AbortError";
    throw new HttpError(timeout ? 504 : 502, timeout ? "Gemini 응답이 너무 늦어요. 잠시 뒤 다시 해 주세요." : `Gemini에 연결하지 못했어요: ${e.message}`);
  }
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 500) }; }
  if (!r.ok) {
    const msg = data?.error?.message || data?.error || `Gemini 오류 (${r.status})`;
    const hint = r.status === 429 ? " 무료 사용량 한도에 걸렸어요. 1분쯤 뒤에 다시 해 보세요." : r.status === 503 ? " Gemini가 붐벼요. 잠시 뒤 다시 해 보세요." : "";
    throw new HttpError(r.status, `${msg}${hint}`);
  }
  res.status(200).json(data);
});
