import { test } from "node:test";
import assert from "node:assert/strict";
import { callWithRetry } from "../api/gemini.js";

const reply = (status) => ({ ok: status < 400, status, headers: { get: () => null } });

test("Gemini가 잠깐 붐비면(429/503) 다시 시도하고, 성공하면 그 응답을 씀", async () => {
  const seq = [429, 503, 200];
  let n = 0;
  const r = await callWithRetry(async () => reply(seq[n++]), [1, 1]);
  assert.equal(r.status, 200);
  assert.equal(n, 3);
});

test("두 번 다시 해도 안 되면 마지막 오류를 돌려줌, 400 같은 오류는 바로 돌려줌", async () => {
  let n = 0;
  assert.equal((await callWithRetry(async () => { n++; return reply(429); }, [1, 1])).status, 429);
  assert.equal(n, 3);
  n = 0;
  assert.equal((await callWithRetry(async () => { n++; return reply(400); }, [1, 1])).status, 400);
  assert.equal(n, 1);
});

test("Claude 변환: 사진·도구 호출·결과가 Messages 형식으로 바뀌고 답이 다시 돌아옴", async () => {
  const { toClaudeRequest, fromClaudeResponse } = await import("../api/_claude.js");
  const body = toClaudeRequest({
    input: [
      { type: "user_input", content: [{ type: "text", text: "정산해줘" }, { type: "image", mime_type: "image/png", data: "AAAA" }] },
      { type: "thought", signature: "x" },
      { type: "function_call", id: "fc:1", name: "get_week_summary", arguments: {} },
      { type: "function_call", id: "fc:2", name: "find_student", arguments: { name: "김민준" } },
      { type: "function_result", name: "get_week_summary", call_id: "fc:1", result: [{ type: "text", text: "{\"ok\":1}" }] },
      { type: "function_result", name: "find_student", call_id: "fc:2", result: [{ type: "text", text: "{}" }] },
    ],
    tools: [{ type: "function", name: "get_week_summary", description: "d", parameters: { type: "object", properties: {} } }],
  }, "claude-test");
  assert.deepEqual(body.messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(body.messages[0].content[1].source.media_type, "image/png");
  assert.equal(body.messages[1].content.length, 2);
  assert.equal(body.messages[1].content[0].id, "fc_1");
  assert.equal(body.messages[2].content[0].tool_use_id, "fc_1");
  assert.equal(body.tools[0].input_schema.type, "object");
  const back = fromClaudeResponse({ content: [{ type: "text", text: "끝" }, { type: "tool_use", id: "t1", name: "x", input: { a: 1 } }] });
  assert.equal(back.steps[0].type, "model_output");
  assert.deepEqual(back.steps[1], { type: "function_call", id: "t1", name: "x", arguments: { a: 1 } });
});
