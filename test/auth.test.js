import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCredentials, makeSessionToken, readSessionToken } from "../api/_lib.js";

test("관리자 아이디·비밀번호가 모두 맞아야 통과", () => {
  // 내 컴퓨터 시험용 기본값: admin / admin1234
  assert.equal(checkCredentials("admin", "admin1234"), true);
  assert.equal(checkCredentials("admin", "admin12345"), false);
  assert.equal(checkCredentials("boss", "admin1234"), false);
});

test("로그인 쿠키: 위조·만료 거절", () => {
  const now = Date.now();
  const t = makeSessionToken(now);
  assert.equal(readSessionToken(t, now).u, "admin");
  const [, sig] = t.split(".");
  const fake = Buffer.from(JSON.stringify({ u: "admin", p: "x", exp: now + 1e9 })).toString("base64url");
  assert.equal(readSessionToken(`${fake}.${sig}`, now), null);
  assert.equal(readSessionToken(t, now + 9 * 3600e3), null); // 8시간 뒤 만료
});
