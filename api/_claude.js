// Claude(Anthropic) 연결용 변환기.
// 화면 코드는 Gemini 형식(steps, function_call 등)으로 주고받기 때문에,
// 서버에서 Claude Messages API 형식으로 바꿔 보내고, 답을 다시 Gemini 형식으로 바꿔 돌려줘요.
// 이 파일은 이름이 _로 시작해서 Vercel이 주소로 공개하지 않아요.

export const CLAUDE_ENDPOINT = "https://api.anthropic.com/v1/messages";

// Claude의 도구 호출 id는 영문·숫자·_·-만 돼요
const safeId = (id, i) => String(id || `call_${i}`).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60) || `call_${i}`;

export function toClaudeRequest(payload, model, maxTokens = 8192) {
  const messages = [];
  const push = (role, block) => {
    const last = messages.at(-1);
    if (last && last.role === role) last.content.push(block);
    else messages.push({ role, content: [block] });
  };
  (payload.input || []).forEach((item, i) => {
    if (!item || item.type === "thought") return; // Gemini 전용 생각 기록은 버려요
    if (item.type === "user_input") {
      for (const c of item.content || []) {
        if (c.type === "text" && c.text) push("user", { type: "text", text: c.text });
        if (c.type === "image" && c.data) push("user", { type: "image", source: { type: "base64", media_type: c.mime_type || "image/jpeg", data: c.data } });
      }
    } else if (item.type === "model_output") {
      const text = (item.content || []).map((c) => c?.text || "").join("\n").trim();
      if (text) push("assistant", { type: "text", text });
    } else if (item.type === "function_call") {
      push("assistant", { type: "tool_use", id: safeId(item.id, i), name: item.name, input: item.arguments || {} });
    } else if (item.type === "function_result") {
      const text = (item.result || []).map((c) => c?.text || "").join("\n") || "{}";
      push("user", { type: "tool_result", tool_use_id: safeId(item.call_id, i), content: text });
    }
  });
  // 결과가 짝이 안 맞는 도구 호출(중간에 끊긴 대화)은 빼요
  const resultIds = new Set(messages.flatMap((m) => m.content.filter((b) => b.type === "tool_result").map((b) => b.tool_use_id)));
  const useIds = new Set(messages.flatMap((m) => m.content.filter((b) => b.type === "tool_use").map((b) => b.id)));
  const cleaned = messages
    .map((m) => ({ ...m, content: m.content.filter((b) => (b.type === "tool_use" ? resultIds.has(b.id) || m === messages.at(-1) : b.type === "tool_result" ? useIds.has(b.tool_use_id) : true)) }))
    .filter((m) => m.content.length);
  // 같은 역할이 이어지면 합쳐요
  const merged = [];
  for (const m of cleaned) {
    if (merged.at(-1)?.role === m.role) merged.at(-1).content.push(...m.content);
    else merged.push(m);
  }
  const body = { model, max_tokens: maxTokens, messages: merged };
  if (Array.isArray(payload.tools) && payload.tools.length) {
    body.tools = payload.tools.map((t) => ({ name: t.name, description: t.description || "", input_schema: t.parameters || { type: "object", properties: {} } }));
  }
  return body;
}

export function fromClaudeResponse(data) {
  const steps = [];
  for (const b of data?.content || []) {
    if (b.type === "text" && b.text) steps.push({ type: "model_output", content: [{ type: "text", text: b.text }] });
    if (b.type === "tool_use") steps.push({ type: "function_call", id: b.id, name: b.name, arguments: b.input || {} });
  }
  return { steps, stop_reason: data?.stop_reason, provider: "claude" };
}
