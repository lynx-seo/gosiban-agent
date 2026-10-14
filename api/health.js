// 사이트 상태 확인용: 지금 어떤 AI를 쓰도록 설정됐는지만 알려줘요. 키 값 같은 비밀 정보는 절대 보여주지 않아요.
import { handle } from "./_lib.js";

export default handle(async (req, res) => {
  const claude = Boolean(process.env.ANTHROPIC_API_KEY) && process.env.AI_PROVIDER !== "gemini";
  const ai = claude ? "claude" : process.env.GEMINI_API_KEY ? "gemini" : "none";
  const model = claude ? process.env.CLAUDE_MODEL || "claude-sonnet-5-5" : ai === "gemini" ? process.env.GEMINI_MODEL || "gemini-3.8-flash" : null;
  res.status(200).json({ ok: true, ai, model });
});
