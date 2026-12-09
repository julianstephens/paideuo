import { chromium } from "playwright";
import readline from "readline";

const LOGIN_URL = "https://paideuo.cyborgdev.cloud";
const AUTH_FILE = "auth.json";

async function saveAuthState() {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto(LOGIN_URL);

  console.log("Please log in manually in the opened browser window.");
  console.log("Press ENTER in this terminal once you are logged in...");

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  await new Promise((resolve) =>
    rl.question("", () => {
      rl.close();
      resolve();
    }),
  );

  // Saves cookies, localStorage, and sessionStorage
  await context.storageState({ path: AUTH_FILE });
  console.log(`Saved session state to ${AUTH_FILE}`);

  await browser.close();
}

saveAuthState();
