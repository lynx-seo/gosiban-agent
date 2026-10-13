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
