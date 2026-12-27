import assert from "node:assert/strict";
import test from "node:test";
import { verifyPocketBaseTimezoneHealth } from "./verify-pocketbase-timezone-health.mjs";

const base = {
  baseUrl: "https://pocketbase.example.test",
  attempts: 2,
  pause: async () => {},
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("deployment verifies named timezone readiness and retries during restart", async () => {
  let calls = 0;
  await verifyPocketBaseTimezoneHealth({
    ...base,
    clientId: "test-id",
    clientSecret: "test-secret",
    fetchImpl: async (url, options) => {
      assert.equal(url.href, base.baseUrl + "/api/paideuo/health/timezones");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers["CF-Access-Client-Id"], "test-id");
      assert.equal(options.headers["CF-Access-Client-Secret"], "test-secret");
      return ++calls === 1 ? json({}, 502) : json({ timezoneReady: true });
    },
  });
  assert.equal(calls, 2);
});

test("failed runtime conversion produces actionable release failure", async () => {
  await assert.rejects(
    verifyPocketBaseTimezoneHealth({
      ...base,
      fetchImpl: async () => json({ timezoneReady: false }, 503),
    }),
    /Install or mount full IANA timezone data/,
  );
});

test("generic health success, absent route and access pages do not pass readiness", async () => {
  for (const response of [
    () => json({ code: 200 }),
    () => json({ timezoneReady: true }, 404),
    () => new Response("<html>Login</html>"),
  ]) {
    await assert.rejects(
      verifyPocketBaseTimezoneHealth({ ...base, fetchImpl: async () => response() }),
      /did not confirm readiness/,
    );
  }
});

test("incomplete Access credentials and transport errors fail without exposing secrets", async () => {
  await assert.rejects(
    verifyPocketBaseTimezoneHealth({ ...base, clientSecret: "secret" }),
    /Set both CF_ACCESS_CLIENT_ID/,
  );
  await assert.rejects(
    verifyPocketBaseTimezoneHealth({
      ...base,
      fetchImpl: async () => {
        throw new Error("private secret");
      },
    }),
    /endpoint is unreachable/,
  );
});
