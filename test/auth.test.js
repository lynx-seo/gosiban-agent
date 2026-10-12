import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, makeSessionToken, readSessionToken, checkPasswordRule } from "../api/_lib.js";

test("비밀번호는 원문이 아니라 해시로 저장하고, 맞는 비밀번호만 통과", () => {
  const h = hashPassword("Gosiban2026");
  assert.ok(!h.includes("Gosiban2026"));
  assert.equal(verifyPassword("Gosiban2026", h), true);
  assert.equal(verifyPassword("gosiban2026", h), false);
  assert.notEqual(hashPassword("Gosiban2026"), h); // 같은 비밀번호도 매번 다른 해시
});

test("로그인 쿠키: 위조·만료 거절", () => {
  const now = Date.now();
  const t = makeSessionToken({ id: "admin", sessionVersion: 2 }, now);
  assert.deepEqual(readSessionToken(t, now).u, "admin");
  const [payload, sig] = t.split(".");
  const fake = Buffer.from(JSON.stringify({ u: "boss", v: 2, exp: now + 1e9 })).toString("base64url");
  assert.equal(readSessionToken(`${fake}.${sig}`, now), null);
  assert.equal(readSessionToken(t, now + 9 * 3600e3), null); // 8시간 뒤 만료
});

test("약한 비밀번호 거절", () => {
  assert.throws(() => checkPasswordRule("abc123"));
  assert.throws(() => checkPasswordRule("abcdefghij"));
  assert.doesNotThrow(() => checkPasswordRule("Gosiban2026"));
});
