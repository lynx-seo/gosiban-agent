// Vercel 서버 함수: 브라우저 대신 Gemini를 불러줍니다.
// API 키는 Vercel 환경 변수(GEMINI_API_KEY)에만 있고, 브라우저에는 절대 보내지 않습니다.

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "POST만 지원해요." });
    return;
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    res.status(500).json({ error: "GEMINI_API_KEY 환경 변수가 없어요. Vercel 설정에서 추가해 주세요." });
    return;
  }

  // 선택: APP_PASSCODE를 정해두면 암호를 아는 사람만 AI를 쓸 수 있어요 (무료 사용량 보호)
  const passcode = process.env.APP_PASSCODE;
  if (passcode && req.headers["x-app-passcode"] !== passcode) {
    res.status(401).json({ error: "접속 암호가 맞지 않아요.", needPasscode: true });
    return;
  }

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  if (!Array.isArray(body.input) || body.input.length === 0) {
    res.status(400).json({ error: "input이 비어 있어요." });
    return;
  }

  const payload = {
    model: process.env.GEMINI_MODEL || "gemini-3.8-flash",
    store: false,
    input: body.input,
  };
  if (Array.isArray(body.tools) && body.tools.length) payload.tools = body.tools;
  if (body.generation_config) payload.generation_config = body.generation_config;

  try {
    const r = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
    });
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text.slice(0, 500) };
    }
    if (!r.ok) {
      const msg = data?.error?.message || data?.error || `Gemini 오류 (${r.status})`;
      const hint = r.status === 429 ? " 무료 사용량 한도에 걸렸어요. 1분쯤 뒤에 다시 해 보세요." : "";
      res.status(r.status).json({ error: `${msg}${hint}`, status: r.status });
      return;
    }
    res.status(200).json(data);
  } catch (e) {
    res.status(502).json({ error: `Gemini에 연결하지 못했어요: ${e.message}` });
  }
}
