import { test } from "node:test";
import assert from "node:assert/strict";
import { adminAccounts, checkCredentials, makeSessionToken, readSessionToken } from "../api/_lib.js";

test("관리자 아이디·비밀번호가 모두 맞아야 통과, 맞으면 그 아이디를 돌려줌", () => {
  // 내 컴퓨터 시험용 기본값: admin / admin1234, admin2 / admin1234
  assert.equal(checkCredentials("admin", "admin1234"), "admin");
  assert.equal(checkCredentials("admin2", "admin1234"), "admin2");
  assert.equal(checkCredentials("admin", "admin12345"), null);
  assert.equal(checkCredentials("boss", "admin1234"), null);
});

test("ADMIN_ACCOUNTS로 여러 관리자 등록", () => {
  const list = adminAccounts({ ADMIN_ACCOUNTS: "matthew:pw:1, kim:abcd ,bad", ADMIN_ID: "old", ADMIN_PASSWORD: "x" });
  assert.deepEqual(list.map((a) => [a.id, a.password]), [["matthew", "pw:1"], ["kim", "abcd"], ["old", "x"], ["demo", "demo1234"]]);
});

test("로그인 쿠키: 계정별 발급, 위조·만료 거절", () => {
  const now = Date.now();
  assert.equal(readSessionToken(makeSessionToken("admin2", now), now).u, "admin2");
  const t = makeSessionToken("admin", now);
  assert.equal(readSessionToken(t, now).u, "admin");
  const [, sig] = t.split(".");
  const fake = Buffer.from(JSON.stringify({ u: "admin2", p: "x", exp: now + 1e9 })).toString("base64url");
  assert.equal(readSessionToken(`${fake}.${sig}`, now), null);
  assert.equal(readSessionToken(t, now + 9 * 3600e3), null); // 8시간 뒤 만료
});

test("체험 계정은 DEMO_ACCOUNT=off 로 끌 수 있음", () => {
  const ids = adminAccounts({ ADMIN_ACCOUNTS: "matthew:pw", DEMO_ACCOUNT: "off" }).map((a) => a.id);
  assert.deepEqual(ids, ["matthew"]);
});
