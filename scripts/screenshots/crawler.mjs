import fs from "fs";
import path from "path";
import { chromium } from "playwright";

const START_URL = "https://paideuo.cyborgdev.cloud";
const DOMAIN = new URL(START_URL).hostname;
const OUTPUT_DIR = path.join(process.cwd(), "screenshots");
const MAX_PAGES = 50;

// Collapse 15-char IDs into :id so we don't screenshot 30 identical recipe/block pages
function getRoutePattern(pathname) {
  return pathname.replace(/\/[a-z0-9]{15}(?=\/|$)/gi, "/:id");
}

async function crawlAndCapture() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    storageState: "auth.json",
    viewport: { width: 1280, height: 800 },
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  });

  const page = await context.newPage();

  const visited = new Set();
  const patternCounts = new Map();
  const queue = [START_URL];

  while (queue.length > 0 && visited.size < MAX_PAGES) {
    const currentUrl = queue.shift();
    if (visited.has(currentUrl)) continue;
    visited.add(currentUrl);

    console.log(`[${visited.size}/${MAX_PAGES}] Visiting: ${currentUrl}`);

    try {
      await page.goto(currentUrl, { waitUntil: "networkidle", timeout: 15000 });
      if (page.url().includes("/login") || page.url().includes("/signin")) {
        throw new Error("Session expired or login wall hit. Re-run save-auth.ts.");
      }

      // 1. Screenshot every unique route (max 2 samples per dynamic :id pattern)
      const pattern = getRoutePattern(new URL(currentUrl).pathname);
      const count = patternCounts.get(pattern) || 0;
      if (count < 2) {
        patternCounts.set(pattern, count + 1);
        await capturePage(page, currentUrl);
      }

      // 2. Extract all internal links to keep walking the site
      const links = await page.$$eval("a[href]", (anchors) =>
        anchors.map((a) => a.href),
      );

      for (const rawLink of links) {
        const cleanUrl = normalizeUrl(rawLink);
        if (cleanUrl && !visited.has(cleanUrl)) {
          queue.push(cleanUrl);
        }
      }

      await page.waitForTimeout(1000);
    } catch (err) {
      console.error(`Failed on ${currentUrl}:`, err);
    }
  }

  await browser.close();
  console.log(`Done. Screenshots saved to: ${OUTPUT_DIR}`);
}

async function capturePage(page, url) {
  await page.keyboard.press("Escape");

  const slug = new URL(url).pathname
    .replace(/[^a-z0-9]/gi, "_")
    .replace(/^_|_$/g, "");
  const filePath = path.join(OUTPUT_DIR, `${slug || "index"}.png`);

  // Screenshot the full page so scrollable dashboards and tables aren't cut off
  await page.screenshot({ path: filePath, fullPage: true });
  console.log(`  -> Saved screenshot: ${filePath}`);
}

function normalizeUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.hostname !== DOMAIN ||
      !["http:", "https:"].includes(parsed.protocol)
    ) {
      return null;
    }
    if (/logout|signout|log-out|sign-out/i.test(parsed.pathname)) {
      return null;
    }
    parsed.hash = "";
    parsed.search = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

crawlAndCapture();
