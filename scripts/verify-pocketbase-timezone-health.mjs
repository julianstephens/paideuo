import { pathToFileURL } from "node:url";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function verifyPocketBaseTimezoneHealth({
  baseUrl,
  clientId,
  clientSecret,
  fetchImpl = fetch,
  attempts = 6,
  pause = wait,
}) {
  if (Boolean(clientId) !== Boolean(clientSecret))
    throw new Error(
      "Set both CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET for Cloudflare Access.",
    );
  const endpoint = new URL("/api/paideuo/health/timezones", baseUrl);
  const headers = { Accept: "application/json", "Cache-Control": "no-cache" };
  if (clientId && clientSecret) {
    headers["CF-Access-Client-Id"] = clientId;
    headers["CF-Access-Client-Secret"] = clientSecret;
  }

  let failure = "PocketBase timezone readiness endpoint is unreachable.";
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetchImpl(endpoint, {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      const body = await response.json().catch(() => null);
      if (response.status === 200 && body?.timezoneReady === true) return;
      failure =
        response.status === 503 && body?.timezoneReady === false
          ? "PocketBase timezone readiness failed. Install or mount full IANA timezone data (tzdata) inside the serving container and recreate it."
          : "PocketBase timezone readiness endpoint did not confirm readiness (HTTP " +
            response.status +
            "). Check hook deployment, API URL and access policy.";
    } catch {
      failure =
        "PocketBase timezone readiness endpoint is unreachable. Check the API URL and access policy.";
    }
    if (attempt + 1 < attempts) await pause(3000);
  }
  throw new Error(failure);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyPocketBaseTimezoneHealth({
      baseUrl: process.env.PB_SCHEMA_URL,
      clientId: process.env.CF_ACCESS_CLIENT_ID,
      clientSecret: process.env.CF_ACCESS_CLIENT_SECRET,
    });
    console.log("PocketBase named timezone conversion verified.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
