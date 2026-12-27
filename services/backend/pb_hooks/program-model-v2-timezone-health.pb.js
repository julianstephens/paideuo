// Public readiness check; it reads no account/program data and reports only
// whether the running PocketBase process can perform named-zone conversion.
routerAdd("GET", "/api/paideuo/health/timezones", (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const ready = require(__hooks + "/program-model-v2-schedule-clock.cjs").timezoneHealth();
  return event.json(ready ? 200 : 503, { timezoneReady: ready });
});
