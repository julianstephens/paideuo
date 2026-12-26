import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import test from "node:test";
import format from "../pb_hooks/library-image-format.cjs";

const root = resolve(import.meta.dirname, "../../..");
const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/library-image-fixtures.json", import.meta.url)),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const envNames = ["BUCKET", "REGION", "ENDPOINT", "ACCESS_KEY", "SECRET_KEY"].map(
  (n) => "PAIDEUO_MEDIA_S3_" + n,
);
const withMediaFixture = async (storageConfig, run) => {
  const dir = mkdtempSync(join(tmpdir(), "paideuo-media-integration-"));
  const hooks = join(dir, "hooks");
  cpSync(join(root, "services/backend/pb_hooks"), hooks, { recursive: true });
  // This file exists only in the isolated test runtime. Never register maintenance
  // or raw object inspection endpoints in production.
  writeFileSync(
    join(hooks, "media-test.pb.js"),
    `
routerAdd("POST", "/api/test/media-cleanup", (e) => {
  require(__hooks + "/library-images.cjs").cleanup(e.app, undefined, Date.now() + 72 * 3600000);
  return e.json(200, {ok:true});
}, $apis.requireAuth("_superusers"));
routerAdd("GET", "/api/test/media-objects", (e) => {
  const fs = $filesystem.s3($os.getenv("PAIDEUO_MEDIA_S3_BUCKET"), $os.getenv("PAIDEUO_MEDIA_S3_REGION"),
    $os.getenv("PAIDEUO_MEDIA_S3_ENDPOINT"), $os.getenv("PAIDEUO_MEDIA_S3_ACCESS_KEY"), $os.getenv("PAIDEUO_MEDIA_S3_SECRET_KEY"), true);
  try { return e.json(200, {count: fs.list("library-images/v1/").length}); } finally { fs.close(); }
}, $apis.requireAuth("_superusers"));
`,
  );
  const data = join(dir, "data");
  const password = "Library-media-test-password-2027!";
  const adminEmail = "admin@example.test";
  let server,
    serverOutput = "",
    base;
  const stop = async () => {
    if (server && server.exitCode === null) {
      const stopped = once(server, "exit");
      server.kill();
      await stopped;
    }
    server = undefined;
  };
  const start = async (storageEnabled) => {
    const port = await new Promise((ok, fail) => {
      const sock = createServer();
      sock.once("error", fail);
      sock.listen(0, "127.0.0.1", () => {
        const port = sock.address().port;
        sock.close(() => ok(port));
      });
    });
    base = "http://127.0.0.1:" + port;
    const env = { ...process.env, ...storageConfig };
    if (!storageEnabled) for (const name of envNames) delete env[name];
    server = spawn(
      "pocketbase",
      [
        "serve",
        "--http=127.0.0.1:" + port,
        "--dir=" + data,
        "--migrationsDir=" + join(root, "services/backend/pb_migrations"),
        "--hooksDir=" + hooks,
      ],
      { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    for (const stream of [server.stdout, server.stderr])
      stream.on("data", (chunk) => {
        // Used only in ephemeral CI; never print environment credentials or upload bytes.
        serverOutput = (serverOutput + chunk).slice(-15000);
      });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (server.exitCode !== null) break;
      try {
        if ((await fetch(base + "/api/health")).ok) return;
      } catch {}
      await sleep(150);
    }
    throw Error("PocketBase did not start: " + serverOutput);
  };
  const request = async (method, path, token, body, mime) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: token } : {}),
        ...(body === undefined ? {} : { "Content-Type": mime || "application/json" }),
      },
      ...(body === undefined ? {} : { body: mime ? body : JSON.stringify(body) }),
    });
    return response;
  };
  const json = async (method, path, token, body, status = 200, mime) => {
    const response = await request(method, path, token, body, mime);
    const data = await response.json();
    assert.equal(response.status, status, method + " " + path + " " + JSON.stringify(data));
    return data;
  };
  const auth = async (collection, email) =>
    (
      await json("POST", "/api/collections/" + collection + "/auth-with-password", null, {
        identity: email,
        password,
      })
    ).token;
  const rpcResult = async (token, name, args) => {
    const body = await json("POST", "/api/paideuo/v1/mcp", token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.ok(body.result, JSON.stringify(body));
    return body.result;
  };
  const rpc = async (token, name, args) => {
    const result = await rpcResult(token, name, args);
    assert.equal(result.isError, false, JSON.stringify(result));
    return result.structuredContent;
  };
  try {
    const admin = spawnSync(
      "pocketbase",
      ["superuser", "create", adminEmail, password, "--dir", data],
      { cwd: root, encoding: "utf8", timeout: 30000 },
    );
    assert.equal(admin.status, 0, admin.stderr || admin.stdout);
    await start(true);
    const adminToken = await auth("_superusers", adminEmail);
    const users = [];
    for (const email of ["athlete@example.test", "other@example.test"]) {
      const user = await json("POST", "/api/collections/paideuo_users/records", adminToken, {
        email,
        password,
        passwordConfirm: password,
      });
      users.push({ id: user.id, token: await auth("paideuo_users", email) });
    }
    const [owner, other] = users;
    const exercise = await json(
      "POST",
      "/api/paideuo/exercises",
      owner.token,
      { name: "Media example", isLoaded: false },
      201,
    );
    const id = exercise.id,
      path = "/api/paideuo/library-images/exercise/" + id;
    const empty = await json("GET", path, owner.token);
    assert.equal(empty.image, null);
    await json("GET", path, other.token, undefined, 404);
    const unauthed = await request("GET", path);
    assert.equal(unauthed.status, 401);
    const target = { itemKind: "exercise", itemId: id };
    await run({
      start,
      stop,
      request,
      json,
      rpc,
      rpcResult,
      adminToken,
      owner,
      other,
      id,
      path,
      target,
    });
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
};
test(
  "real PocketBase + private Garage library images, MCP parity, revisions, cleanup and unavailable storage",
  { timeout: 180000 },
  async () => {
    assert.ok(
      envNames.every((n) => process.env[n]),
      "Configure a disposable Garage instance for this integration test.",
    );
    await withMediaFixture(
      {},
      async ({
        start,
        stop,
        request,
        json,
        rpc,
        rpcResult,
        adminToken,
        owner,
        other,
        id,
        path,
        target,
      }) => {
        let revision = "none",
          previous;
        for (const [name, base64] of Object.entries(fixtures)) {
          const input = Buffer.from(base64, "base64");
          const meta = await json(
            "PUT",
            path + "?expectedRevision=" + revision,
            owner.token,
            input,
            200,
            "application/octet-stream",
          );
          assert.notEqual(meta.image.revision, revision);
          previous = revision;
          revision = meta.image.revision;
          for (const [variant, details] of Object.entries({
            thumbnail: meta.image.thumbnail,
            display: meta.image.display,
          })) {
            const response = await request("GET", details.url, owner.token);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get("cache-control"), "private, no-store");
            assert.equal(response.headers.get("x-content-type-options"), "nosniff");
            const bytes = Buffer.from(await response.arrayBuffer());
            const info = format.inspect(bytes, format.MAX_OUTPUT);
            assert.equal(info.contentType, details.contentType);
            assert.equal(info.width, details.width);
            assert.equal(info.height, details.height);
            assert.equal(bytes.length, details.byteSize);
            if (variant === "thumbnail") assert.deepEqual([info.width, info.height], [128, 128]);
            else assert.ok(info.width <= 1024 && info.height <= 1024);
            assert.equal((await request("GET", details.url, other.token)).status, 404);
          }
          if (previous !== "none")
            assert.equal(
              (await request("GET", path + "/" + previous + "/thumbnail", owner.token)).status,
              404,
            );
          assert.equal(
            (await rpc(owner.token, "get_library_image", target)).image.revision,
            revision,
            name,
          );
        }
        const list = await rpc(owner.token, "list_library_images", {});
        assert.equal(list.items.length, 1);
        const invalid = Buffer.from(fixtures.png, "base64");
        invalid[0] = 0;
        await json(
          "PUT",
          path + "?expectedRevision=" + revision,
          owner.token,
          invalid,
          400,
          "image/png",
        );
        await json(
          "PUT",
          path + "?expectedRevision=none",
          owner.token,
          Buffer.from(fixtures.png, "base64"),
          409,
          "image/png",
        );
        const replacement = await rpc(owner.token, "set_library_image", {
          ...target,
          expectedRevision: revision,
          imageBase64: fixtures.png,
        });
        assert.notEqual(replacement.image.revision, revision);
        revision = replacement.image.revision;
        await json("DELETE", path + "?expectedRevision=none", owner.token, undefined, 409);
        assert.equal((await json("GET", "/api/test/media-objects", adminToken)).count, 8);
        const unsigned = await fetch(
          process.env.PAIDEUO_MEDIA_S3_ENDPOINT +
            "/" +
            process.env.PAIDEUO_MEDIA_S3_BUCKET +
            "/library-images/v1/" +
            owner.id +
            "/" +
            revision +
            "/thumbnail",
        );
        assert.equal(unsigned.ok, false);
        await json("POST", "/api/test/media-cleanup", adminToken, {});
        assert.equal((await json("GET", "/api/test/media-objects", adminToken)).count, 2);
        assert.equal((await json("GET", path, owner.token)).image.revision, revision);
        // Missing storage must not affect normal library CRUD or metadata/removal.
        await stop();
        await start(false);
        assert.equal((await json("GET", path, owner.token)).image.revision, revision);
        assert.equal(
          (await request("GET", path + "/" + revision + "/thumbnail", owner.token)).status,
          503,
        );
        await json(
          "PUT",
          path + "?expectedRevision=" + revision,
          owner.token,
          Buffer.from(fixtures.png, "base64"),
          503,
          "image/png",
        );
        const unavailable = await rpcResult(owner.token, "set_library_image", {
          ...target,
          expectedRevision: revision,
          imageBase64: fixtures.webp,
        });
        assert.equal(unavailable.isError, true);
        assert.equal(unavailable.structuredContent.status, 503);
        assert.match(unavailable.structuredContent.message, /not configured/);
        assert.equal((await json("GET", path, owner.token)).image.revision, revision);
        assert.equal((await json("GET", "/api/paideuo/exercises/" + id, owner.token)).id, id);
        assert.equal(
          (
            await rpc(owner.token, "remove_library_image", {
              ...target,
              expectedRevision: revision,
            })
          ).image,
          null,
        );
        await stop();
        await start(true);
        await json("POST", "/api/test/media-cleanup", adminToken, {});
        assert.equal((await json("GET", "/api/test/media-objects", adminToken)).count, 0);
        assert.equal((await json("GET", path, owner.token)).image, null);
      },
    );
  },
);

test(
  "PocketBase reports safe MCP and REST diagnostics for a rejecting S3 provider",
  { timeout: 60000 },
  async () => {
    // Exercise the real native PocketBase S3 client and error conversion without
    // requiring Garage for the negative case. These are controlled fake credentials.
    const sentinel = "private-provider-details-should-not-leak";
    let code = "SignatureDoesNotMatch";
    let attempts = 0;
    const provider = createHttpServer((req, res) => {
      attempts++;
      req.resume();
      res.writeHead(403, { "Content-Type": "application/xml" });
      res.end("<Error><Code>" + code + "</Code><Message>" + sentinel + "</Message></Error>");
    });
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    try {
      await withMediaFixture(
        {
          PAIDEUO_MEDIA_S3_BUCKET: "test-private-bucket",
          PAIDEUO_MEDIA_S3_REGION: "garage",
          PAIDEUO_MEDIA_S3_ENDPOINT: "http://127.0.0.1:" + provider.address().port,
          PAIDEUO_MEDIA_S3_ACCESS_KEY: "test-access-key",
          PAIDEUO_MEDIA_S3_SECRET_KEY: "test-secret-key",
        },
        async ({ json, rpc, rpcResult, owner, path, target, id }) => {
          const denied = await rpcResult(owner.token, "set_library_image", {
            ...target,
            expectedRevision: "none",
            imageBase64: fixtures.webp,
          });
          assert.equal(denied.isError, true);
          assert.equal(denied.structuredContent.status, 503);
          assert.match(denied.structuredContent.message, /rejected S3 authentication/);
          assert.doesNotMatch(
            JSON.stringify(denied),
            new RegExp(sentinel + "|test-(access|secret)-key"),
          );

          code = "AccessDenied";
          const rest = await json(
            "PUT",
            path + "?expectedRevision=none",
            owner.token,
            Buffer.from(fixtures.jpeg, "base64"),
            503,
            "image/jpeg",
          );
          assert.match(rest.message, /denied access/);
          assert.doesNotMatch(
            JSON.stringify(rest),
            new RegExp(sentinel + "|test-(access|secret)-key"),
          );
          assert.ok(attempts >= 2);
          assert.equal((await json("GET", path, owner.token)).image, null);
          assert.deepEqual(await rpc(owner.token, "list_library_images", {}), { items: [] });
          assert.equal((await json("GET", "/api/paideuo/exercises/" + id, owner.token)).id, id);
        },
      );
    } finally {
      provider.close();
      await once(provider, "close");
    }
  },
);
