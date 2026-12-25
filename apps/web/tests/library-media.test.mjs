import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const now = Date.parse("2026-12-14T12:00:00Z");
const auth = {
  token:
    "fixture." +
    Buffer.from(JSON.stringify({ exp: now / 1000 + 3600 })).toString("base64url") +
    ".fixture",
  record: { id: "media-owner", collectionName: "paideuo_users" },
};
const root = "/api/paideuo/library-images";
const fixtures = JSON.parse(
  readFileSync(
    new URL(
      "../../../services/backend/tests/fixtures/library-image-fixtures.json",
      import.meta.url,
    ),
  ),
);
const png = Buffer.from(fixtures.png, "base64");
const thumbnailPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAABMElEQVR4nO3RMQ0AIADAMMAHFhGBcmT0YFWwZHPfM+IsHfC7BmANwBqANQBrANYArAFYA7AGYA3AGoA1AGsA1gCsAVgDsAZgDcAagDUAawDWAKwBWAOwBmANwBqANQBrANYArAFYA7AGYA3AGoA1AGsA1gCsAVgDsAZgDcAagDUAawDWAKwBWAOwBmANwBqANQBrANYArAFYA7AGYA3AGoA1AGsA1gCsAVgDsAZgDcAagDUAawDWAKwBWAOwBmANwBqANQBrANYArAFYA7AGYA3AGoA1AGsA1gCsAVgDsAZgDcAagDUAawDWAKwBWAOwBmANwBqANQBrANYArAFYA7AGYA3AGoA1AGsA1gCsAVgDsAZgDcAagDUAawDWAKwBWAOwBmANwBqANQBrANYA7AFWGgINyDSHjgAAAABJRU5ErkJggg==",
  "base64",
);
const jpeg = Buffer.from(fixtures.jpeg, "base64");
const webp = Buffer.from(fixtures.webp, "base64");
const items = {
  exercise: {
    id: "111111111111111",
    name: "Dumbbell row",
    isLoaded: false,
    equipment: "dumbbell",
    instructions: "Keep the torso stable.",
  },
  routine: { id: "222222222222222", name: "Shoulder routine", components: [] },
  template: {
    id: "333333333333333",
    name: "Strength template",
    sessionType: "strength",
    plannedDurationMin: 45,
    plannedIntensity: null,
    description: "",
    components: [],
  },
  session: { id: "session:stable-key", name: "Project practice" },
};
const version = (number) => {
  const title = number === 1 ? "Old project practice" : items.session.name;
  return {
    key: items.session.id,
    version: number,
    contentHash: String(number).repeat(64),
    kind: "sessionPrescription",
    payload: {
      title,
      status: "active",
      prescription: { title, sessionType: "climbing", plannedDurationMin: 60, components: [] },
    },
  };
};
const versions = [version(1), version(2)];
const idForRevision = (n) => String(n).padStart(15, "0");
let browser, server, origin;
before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  origin = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {},
  );
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const open = async (t, width = 1440) => {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    timezoneId: "UTC",
    colorScheme: "dark",
  });
  const pageErrors = [],
    requests = [],
    external = [];
  const covers = new Map();
  let sequence = 100,
    listUnavailable = false,
    writingUnavailable = false,
    contentUnavailable = false;
  const cover = (kind, id) => {
    const revision = idForRevision(sequence++);
    // An untrusted metadata URL must never be followed by the browser. Only
    // locally constructed, same-origin authenticated content requests are used.
    const variant = {
      byteSize: png.length,
      width: 320,
      height: 160,
      contentType: "image/png",
      url: "https://untrusted.invalid/cover",
    };
    const entry = {
      itemKind: kind,
      itemId: id,
      image: {
        revision,
        thumbnail: { ...variant, byteSize: thumbnailPng.length, width: 128, height: 128 },
        display: variant,
      },
    };
    covers.set(kind + "/" + id, entry);
    return entry;
  };
  const setFailure = (which, value) => {
    if (which === "list") listUnavailable = value;
    if (which === "write") writingUnavailable = value;
    if (which === "content") contentUnavailable = value;
  };
  page.on("pageerror", (error) => pageErrors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(external, []);
  });
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript((auth) => {
    localStorage.setItem("pocketbase_auth", JSON.stringify(auth));
    const revoke = URL.revokeObjectURL.bind(URL);
    window.revokedCoverUrls = [];
    URL.revokeObjectURL = (url) => {
      window.revokedCoverUrls.push(url);
      revoke(url);
    };
  }, auth);
  await page.route(
    (url) => url.origin !== origin && url.protocol.startsWith("http"),
    (route) => {
      external.push(route.request().url());
      return route.abort();
    },
  );
  await page.route(
    (url) => url.origin === origin && url.pathname.startsWith("/api/"),
    async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      const { pathname } = url;
      if (pathname.endsWith("/auth-refresh")) return route.fulfill({ json: auth });
      if (pathname === "/api/paideuo/exercises")
        return route.fulfill({
          json: [items.exercise, { ...items.exercise, id: "444444444444444", name: "Pull-up" }],
        });
      if (pathname === "/api/paideuo/routines") return route.fulfill({ json: [items.routine] });
      if (pathname === "/api/paideuo/templates") return route.fulfill({ json: [items.template] });
      if (pathname === "/api/paideuo/v2/planning-workspace")
        return route.fulfill({
          json: { sessionPrescription: [{ key: items.session.id, versions, latest: versions[1] }] },
        });
      if (!pathname.startsWith(root)) {
        if (req.method() !== "GET") requests.push({ method: req.method(), path: pathname });
        return route.fulfill({ json: [] });
      }
      const method = req.method(),
        expectedRevision = url.searchParams.get("expectedRevision");
      requests.push({
        method,
        path: pathname,
        expectedRevision,
        auth: req.headers().authorization,
        body: method === "PUT" ? req.postDataBuffer() : undefined,
      });
      if (req.headers().authorization !== auth.token)
        return route.fulfill({ status: 401, json: { message: "Unauthorized" } });
      if (pathname === root) {
        if (listUnavailable)
          return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        return route.fulfill({ json: { items: [...covers.values()] } });
      }
      const [kind, id, revision, variant] = pathname
        .slice(root.length + 1)
        .split("/")
        .map(decodeURIComponent);
      const entry = covers.get(kind + "/" + id);
      if (method === "GET" && variant) {
        if (contentUnavailable)
          return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        if (entry?.image.revision !== revision)
          return route.fulfill({ status: 404, json: { message: "Not found" } });
        return route.fulfill({
          contentType: "image/png",
          body: variant === "thumbnail" ? thumbnailPng : png,
        });
      }
      if (method === "GET")
        return route.fulfill({ json: entry ?? { itemKind: kind, itemId: id, image: null } });
      if (expectedRevision !== (entry?.image.revision ?? "none"))
        return route.fulfill({ status: 409, json: { message: "Changed" } });
      if (writingUnavailable)
        return route.fulfill({ status: 503, json: { message: "Unavailable" } });
      if (method === "PUT") return route.fulfill({ json: cover(kind, id) });
      if (method === "DELETE") {
        covers.delete(kind + "/" + id);
        return route.fulfill({ json: { itemKind: kind, itemId: id, image: null } });
      }
      return route.fulfill({ status: 400, json: { message: "Unexpected request" } });
    },
  );
  return { page, cover, covers, requests, setFailure, go: () => page.goto(origin + "/library") };
};
const detail = (page, resource) => page.getByRole("region", { name: resource + " detail" });
const list = (page, resource) => page.getByRole("region", { name: resource + " list" });
const choose = (dialog, name, mimeType, buffer) =>
  dialog.getByLabel("Choose image").setInputFiles({ name, mimeType, buffer });
const upload = async (page, resource, bytes, mime, filename) => {
  await detail(page, resource)
    .getByRole("button", { name: /Add image/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add cover image" });
  await choose(dialog, filename, mime, bytes);
  await dialog.getByAltText("Selected image preview").waitFor();
  await dialog.getByRole("button", { name: "Save image" }).click();
  await dialog.waitFor({ state: "hidden" });
};
const writes = (requests) => requests.filter((req) => req.method !== "GET");
const assertCompact = async (page) => {
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    "No horizontal overflow",
  );
};

test("desktop add, authenticated thumbnail and preview, replace conflict, outage and remove", async (t) => {
  const { page, cover, requests, setFailure, go } = await open(t);
  await go();
  const selected = detail(page, "exercises"),
    rows = list(page, "exercises");
  await selected.getByRole("heading", { name: items.exercise.name }).waitFor();
  assert.equal(await rows.getByTestId("library-cover-thumbnail").count(), 0);
  await selected.getByRole("button", { name: /Add image/ }).click();
  let dialog = page.getByRole("dialog", { name: "Add cover image" });
  await choose(dialog, "script.svg", "image/svg+xml", Buffer.from("<svg />"));
  await dialog.getByRole("alert").filter({ hasText: "Choose a JPEG" }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Save image" }).isEnabled(), false);
  await choose(dialog, "large.png", "image/png", Buffer.alloc(5 * 1024 * 1024 + 1));
  await dialog.getByRole("alert").filter({ hasText: "5 MiB" }).waitFor();
  await choose(dialog, "broken.png", "image/png", Buffer.from("broken"));
  await dialog.getByRole("alert").filter({ hasText: "could not be previewed" }).waitFor();
  assert.equal(writes(requests).length, 0);
  await choose(dialog, "row.png", "image/png", png);
  await dialog.getByAltText("Selected image preview").waitFor();
  const localUrl = await dialog.getByAltText("Selected image preview").getAttribute("src");
  await dialog.getByRole("button", { name: "Save image" }).click();
  await dialog.waitFor({ state: "hidden" });
  const first = writes(requests).at(-1);
  assert.equal(first.expectedRevision, "none");
  assert.deepEqual(first.body, png);
  assert.equal(first.auth, auth.token);
  await rows.getByTestId("library-cover-thumbnail").waitFor();
  await selected.getByAltText(items.exercise.name + " cover image").waitFor();
  const currentUrl = await selected
    .getByAltText(items.exercise.name + " cover image")
    .getAttribute("src");
  assert.ok(currentUrl.startsWith("blob:"));
  assert.ok(await page.evaluate((url) => window.revokedCoverUrls.includes(url), localUrl));
  await selected.getByRole("button", { name: "View image" }).click();
  const viewing = page.getByRole("dialog", { name: "Cover image" });
  await viewing.getByAltText(items.exercise.name + " cover image").waitFor();
  await viewing.getByRole("button", { name: "Close" }).click();
  await viewing.waitFor({ state: "hidden" });

  await selected.getByRole("button", { name: "Replace image" }).click();
  dialog = page.getByRole("dialog", { name: "Replace cover image" });
  await choose(dialog, "replacement.jpg", "image/jpeg", jpeg);
  const externallyChanged = cover("exercise", items.exercise.id).image.revision;
  await dialog.getByRole("button", { name: "Replace image" }).click();
  await dialog.getByRole("alert").filter({ hasText: "changed elsewhere" }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Replace image" }).isEnabled(), false);
  assert.equal(writes(requests).at(-1).expectedRevision, idForRevision(100));
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction((url) => window.revokedCoverUrls.includes(url), currentUrl);
  await selected.getByRole("button", { name: "Replace image" }).click();
  dialog = page.getByRole("dialog", { name: "Replace cover image" });
  await choose(dialog, "replacement.webp", "image/webp", webp);
  setFailure("write", true);
  await dialog.getByRole("button", { name: "Replace image" }).click();
  await dialog.getByRole("alert").filter({ hasText: "storage is unavailable" }).waitFor();
  assert.equal(writes(requests).at(-1).expectedRevision, externallyChanged);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await selected.getByAltText(items.exercise.name + " cover image").waitFor();
  setFailure("write", false);
  await selected.getByRole("button", { name: "Replace image" }).click();
  dialog = page.getByRole("dialog", { name: "Replace cover image" });
  await choose(dialog, "replacement.webp", "image/webp", webp);
  await dialog.getByRole("button", { name: "Replace image" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(writes(requests).at(-1).body, webp);
  assert.equal(writes(requests).at(-1).expectedRevision, externallyChanged);

  await selected.getByRole("button", { name: "Remove image" }).click();
  dialog = page.getByRole("dialog", { name: "Remove cover image?" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(writes(requests).filter((req) => req.method === "DELETE").length, 0);
  await selected.getByRole("button", { name: "Remove image" }).click();
  await dialog.getByRole("button", { name: "Remove image" }).click();
  await dialog.waitFor({ state: "hidden" });
  await selected.getByRole("button", { name: /Add image/ }).waitFor();
  assert.equal(await rows.getByTestId("library-cover-thumbnail").count(), 0);
  assert.equal(writes(requests).at(-1).method, "DELETE");
  assert.ok(
    writes(requests).every((req) => req.path.startsWith(root)),
    "Media never modifies library content",
  );
  assert.ok(
    requests.filter((req) => req.path.startsWith(root)).every((req) => req.auth === auth.token),
  );
  await assertCompact(page);
});

test("mobile: all four resource kinds share media controls, stable session versions and nonblocking failure", async (t) => {
  const { page, requests, setFailure, go, cover } = await open(t, 390);
  setFailure("list", true);
  await go();
  const exercise = detail(page, "exercises");
  await exercise.getByText("Cover images unavailable").waitFor();
  await exercise.getByText("Keep the torso stable.").waitFor();
  assert.equal(await exercise.getByRole("button", { name: /Add image/ }).count(), 0);
  setFailure("list", false);
  await exercise.getByRole("button", { name: "Retry covers" }).click();
  await upload(page, "exercises", png, "image/png", "exercise.png");
  await assertCompact(page);
  for (const [resource, label, kind] of [
    ["routines", "Routines", "routine"],
    ["templates", "Workout templates", "template"],
    ["sessions", "Sessions", "session"],
  ]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await detail(page, resource).getByRole("heading", { name: items[kind].name }).waitFor();
    await upload(page, resource, png, "image/png", kind + ".png");
    assert.equal(
      decodeURIComponent(writes(requests).at(-1).path),
      root + "/" + kind + "/" + items[kind].id,
    );
    await list(page, resource).getByTestId("library-cover-thumbnail").waitFor();
    await assertCompact(page);
  }
  const session = detail(page, "sessions");
  const beforeVersionChange = writes(requests).length;
  await session.getByLabel("Definition version").selectOption("1");
  await session.getByRole("heading", { name: "Old project practice" }).waitFor();
  await session.getByRole("button", { name: "Replace image" }).waitFor();
  assert.equal(writes(requests).length, beforeVersionChange);
  await page.getByRole("button", { name: "Exercises", exact: true }).click();
  await exercise.getByRole("button", { name: "Replace image" }).waitFor();
  // A separately updated cover fails to load during an object-storage outage.
  // The Library remains usable, and retry recovers the display.
  cover("exercise", items.exercise.id);
  setFailure("content", true);
  await page.reload();
  await exercise.getByText("Preview unavailable", { exact: true }).waitFor();
  await exercise.getByText("Keep the torso stable.").waitFor();
  setFailure("content", false);
  await exercise.getByRole("button", { name: "Retry preview" }).click();
  await exercise.getByAltText(items.exercise.name + " cover image").waitFor();
  await assertCompact(page);
});
