import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import PocketBase, { ClientResponseError } from "pocketbase";

const rejectedCredentials = (error) =>
  error instanceof ClientResponseError && [400, 401].includes(error.status);

const promptCredentials = async (email, url) => {
  const { stdin, stderr } = process;
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (hidden) done();
      else stderr.write(chunk, encoding, done);
    },
  });
  const prompt = createInterface({ input: stdin, output, terminal: true, historySize: 0 });
  const cancelled = new AbortController();
  prompt.once("close", () => cancelled.abort());
  prompt.on("SIGINT", () => prompt.close());
  const options = { signal: cancelled.signal };

  try {
    stderr.write(`Sign in to ${url.origin} with your Paideuo account.\n`);
    email ??= (await prompt.question("Email: ", options)).trim();
    stderr.write(`Password for ${email}: `);
    hidden = true;
    const password = await prompt.question("", options);
    if (!email || !password) throw new Error("Enter both your Paideuo email and password.");
    return { email, password };
  } catch (error) {
    if (cancelled.signal.aborted) throw new Error("Sign-in cancelled.");
    throw error;
  } finally {
    prompt.close();
    if (hidden) stderr.write("\n");
  }
};

export const authenticateSeed = async () => {
  const { TEST_EMAIL, TEST_PASSWORD, POCKETBASE_URL = "http://127.0.0.1:8090" } = process.env;
  const url = new URL(POCKETBASE_URL);
  const pb = new PocketBase(url.href);
  const users = pb.collection("paideuo_users");
  const interactive = process.stdin.isTTY && process.stderr.isTTY;
  const email = TEST_EMAIL?.trim() || undefined;
  let suggestedEmail = email;

  if (email && TEST_PASSWORD) {
    try {
      await users.authWithPassword(email, TEST_PASSWORD);
      return pb;
    } catch (error) {
      if (!rejectedCredentials(error)) throw error;
      if (!interactive) {
        throw new Error(`Sign-in to ${url.origin} failed. Check TEST_EMAIL and TEST_PASSWORD.`);
      }
      process.stderr.write("Sign-in with TEST_EMAIL and TEST_PASSWORD failed.\n");
      suggestedEmail = undefined;
    }
  } else if (!interactive) {
    throw new Error(
      "Set TEST_EMAIL and TEST_PASSWORD for an existing Paideuo account or run in a terminal.",
    );
  }

  const credentials = await promptCredentials(suggestedEmail, url);
  try {
    await users.authWithPassword(credentials.email, credentials.password);
  } catch (error) {
    if (!rejectedCredentials(error)) throw error;
    throw new Error(`Sign-in to ${url.origin} failed. Check your Paideuo email and password.`);
  }
  return pb;
};
