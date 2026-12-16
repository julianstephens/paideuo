/* oxlint-disable import/no-commonjs */
const { pkceChallenge } = require("./oauth-pkce.js");
const recovery = require("./google-health-recovery-settings.js");

const collection = "paideuo_google_health_connections";
const scopes = [
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
];
const attemptLifetime = 10 * 60;
const now = () => Math.floor(Date.now() / 1000);

const configuration = () => {
  const origin = $os.getenv("PAIDEUO_GOOGLE_HEALTH_ORIGIN");
  const clientId = $os.getenv("PAIDEUO_GOOGLE_HEALTH_CLIENT_ID");
  const clientSecret = $os.getenv("PAIDEUO_GOOGLE_HEALTH_CLIENT_SECRET");
  const key = $os.getenv("PAIDEUO_GOOGLE_HEALTH_ENCRYPTION_KEY");
  if (
    !/^(?:https:\/\/[a-z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1))(?::\d+)?$/i.test(origin) ||
    !clientId ||
    !clientSecret ||
    !/^[\x21-\x7e]{32}$/.test(key)
  ) {
    return null;
  }
  return { clientId, clientSecret, key, redirectUri: origin + "/settings" };
};

const requireConfiguration = () => {
  const config = configuration();
  if (!config) throw new BadRequestError("Google Health is unavailable on this server.");
  return config;
};

const forOwner = (app, owner) =>
  app.findRecordsByFilter(collection, "owner = {:owner}", "", 1, 0, { owner })[0];

const form = (fields) =>
  Object.entries(fields)
    .map(([key, value]) => key + "=" + encodeURIComponent(value))
    .join("&");

const status = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const connection = forOwner(event.app, event.auth.id);
  return event.json(200, {
    available: Boolean(configuration()),
    connected: Boolean(connection?.getString("encrypted_refresh_token")),
    autoSync: require("./google-health-auto-sync.js").preferences(connection),
    recovery: recovery.describe(connection),
  });
};

const start = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const config = requireConfiguration();
  const state = $security.randomString(48);
  const verifier = $security.randomString(64);
  const { reconnect, category, timezone } = event.requestInfo().body;
  const requested = new Set(scopes);
  if (category !== undefined) {
    recovery.checkedCategory(category);
    recovery.checkedTimezone(timezone);
  }

  event.app.runInTransaction((tx) => {
    const connection =
      forOwner(tx, event.auth.id) || new Record(tx.findCollectionByNameOrId(collection));
    if (connection.getString("encrypted_refresh_token") && reconnect !== true) {
      throw new BadRequestError("Google Health is already connected.");
    }
    connection.set("owner", event.auth.id);
    connection.set("state_hash", $security.sha256(state));
    connection.set("state_expires_at", now() + attemptLifetime);
    connection.set("code_verifier", verifier);
    const settings = recovery.stored(connection);
    for (const key of Object.keys(recovery.scopes)) {
      if (recovery.isEnabled(settings, key) || key === category)
        requested.add(recovery.scopes[key]);
    }
    settings.authorization = category === undefined ? null : { category, timezone };
    recovery.save(tx, connection, settings);
  });

  const params = form({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: [...requested].join(" "),
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent select_account",
  });
  return event.json(200, {
    state,
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?" + params,
  });
};

const send = (request) => {
  try {
    return $http.send({ ...request, timeout: 10 });
  } catch {
    throw new BadRequestError("Unable to reach Google. Try connecting again.");
  }
};

const complete = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const config = requireConfiguration();
  const { state, code, denied } = event.requestInfo().body;
  if (
    typeof state !== "string" ||
    !/^[a-zA-Z0-9]{48}$/.test(state) ||
    (denied !== true && (typeof code !== "string" || !code || code.length > 4096))
  ) {
    throw new BadRequestError("Google Health returned an invalid authorization response.");
  }

  const stateHash = $security.sha256(state);
  let verifier;
  event.app.runInTransaction((tx) => {
    const connection = forOwner(tx, event.auth.id);
    if (
      !connection ||
      !$security.equal(connection.getString("state_hash"), stateHash) ||
      connection.getInt("state_expires_at") <= now() ||
      !connection.getString("code_verifier")
    ) {
      throw new BadRequestError("This Google Health connection attempt has expired. Try again.");
    }
    verifier = connection.getString("code_verifier");
    connection.set("code_verifier", "");
    tx.save(connection);
  });

  if (denied === true) {
    throw new BadRequestError("Google Health authorization was canceled or declined.");
  }

  const tokenResponse = send({
    url: "https://oauth2.googleapis.com/token",
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form({
      grant_type: "authorization_code",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      code,
      code_verifier: verifier,
    }),
  });
  const tokens = tokenResponse.json;
  if (
    tokenResponse.statusCode !== 200 ||
    typeof tokens?.access_token !== "string" ||
    !tokens.access_token ||
    typeof tokens.refresh_token !== "string" ||
    !tokens.refresh_token
  ) {
    throw new BadRequestError("Google did not grant offline access to Google Health.");
  }

  const grantedScopes = typeof tokens.scope === "string" ? tokens.scope.split(/\s+/) : [];
  if (!scopes.every((scope) => grantedScopes.includes(scope))) {
    throw new BadRequestError("Allow both requested Google Health permissions, then try again.");
  }

  const identity = send({
    url: "https://health.googleapis.com/v4/users/me/identity",
    headers: { Authorization: "Bearer " + tokens.access_token, Accept: "application/json" },
  });
  const healthUserId = identity.json?.healthUserId;
  if (
    identity.statusCode === 400 &&
    Array.isArray(identity.json?.error?.details) &&
    identity.json.error.details.some((detail) => detail?.reason === "ACCOUNT_NOT_LINKED")
  ) {
    return event.json(400, {
      status: 400,
      message:
        "The Google Account you selected needs an active Google Health profile. Set it up or move your Fitbit account in the Google Health app, then reconnect using that same Google Account.",
      data: { reason: "ACCOUNT_NOT_LINKED" },
    });
  }
  if (
    identity.statusCode !== 200 ||
    typeof healthUserId !== "string" ||
    !/^[A-Za-z0-9-]{1,63}$/.test(healthUserId)
  ) {
    throw new BadRequestError("Unable to verify your Google Health profile. Try connecting again.");
  }

  const encryptedToken = $security.encrypt(tokens.refresh_token, config.key);
  event.app.runInTransaction((tx) => {
    const connection = forOwner(tx, event.auth.id);
    if (
      !connection ||
      !$security.equal(connection.getString("state_hash"), stateHash) ||
      connection.getInt("state_expires_at") <= now()
    ) {
      throw new BadRequestError("This Google Health connection attempt has expired. Try again.");
    }
    const linkedUser = connection.getString("health_user_id");
    if (connection.getInt("check_lease_until") > Date.now()) {
      throw new ApiError(409, "A Google Health sync is running. Try again shortly.");
    }
    if (linkedUser && linkedUser !== healthUserId) {
      throw new BadRequestError(
        "Reconnect using the Google Health account already linked to Paideuo.",
      );
    }
    connection.set("health_user_id", healthUserId);
    connection.set("encrypted_refresh_token", encryptedToken);
    connection.set("state_hash", "");
    connection.set("state_expires_at", 0);
    const settings = recovery.stored(connection);
    settings.scopes = grantedScopes.filter(
      (scope) => scopes.includes(scope) || Object.values(recovery.scopes).includes(scope),
    );
    const requested = settings.authorization;
    delete settings.authorization;
    if (requested) {
      const { category, timezone } = requested;
      settings.timezone = timezone;
      settings.enabled = { ...settings.enabled, [category]: true };
    }
    settings.status = Object.fromEntries(
      Object.entries(settings.status ?? {}).map(([key, value]) => [
        key,
        ["permission_denied", "reconnect_required"].includes(value.state)
          ? { ...value, state: "pending" }
          : value,
      ]),
    );
    recovery.save(tx, connection, settings, recovery.scheduled(settings) ? Date.now() : 0);
    if (
      recovery.isEnabled(settings, "weightExport") &&
      recovery.hasScope(settings, "weightExport")
    ) {
      require("./google-health-weight-export.js").wake(tx, event.auth.id, healthUserId);
    }
  });
  return event.json(200, { connected: true });
};

const disconnect = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const { deleteImportedData } = event.requestInfo().body;
  if (typeof deleteImportedData !== "boolean") {
    throw new BadRequestError("Choose whether to keep or delete imported Google Health data.");
  }
  const owner = event.auth.id;
  let ciphertext;
  event.app.runInTransaction((tx) => {
    const connection = forOwner(tx, owner);
    if (!connection) return;
    if (connection.getInt("check_lease_until") > Date.now()) {
      throw new ApiError(409, "A Google Health sync is running. Try again shortly.");
    }
    ciphertext = connection.getString("encrypted_refresh_token");
    for (const key of ["encrypted_refresh_token", "code_verifier", "state_hash", "check_lease"]) {
      connection.set(key, "");
    }
    connection.set("state_expires_at", 0);
    connection.set("check_lease_until", 0);
    connection.set("auto_sync", { enabled: false, delayMinutes: 5 });
    const settings = recovery.stored(connection);
    recovery.save(tx, connection, deleteImportedData ? {} : { timezone: settings.timezone }, 0);

    for (const check of tx.findRecordsByFilter(
      "paideuo_google_health_workout_checks",
      "connection = {:connection}",
      "",
      0,
      0,
      { connection: connection.id },
    )) {
      if (deleteImportedData) tx.delete(check);
      else {
        check.set("auto_next_at", 0);
        check.set("auto_link_revision", "");
        check.set("auto_start_at", 0);
        tx.save(check);
      }
    }
    if (!deleteImportedData) return;
    for (const store of [
      "paideuo_google_health_recovery",
      "paideuo_google_health_recordings",
      "paideuo_google_health_exercises",
    ]) {
      for (const row of tx.findRecordsByFilter(store, "owner = {:owner}", "", 0, 0, { owner })) {
        tx.delete(row);
      }
    }
    for (const row of tx.findRecordsByFilter(
      "paideuo_daily_recovery",
      "owner = {:owner} && weight_source != null",
      "",
      0,
      0,
      { owner },
    )) {
      if (!recovery.read(row, "weight_source")) continue;
      const nutrition = recovery.read(row, "nutrition") ?? {};
      nutrition.morningWeightKg = null;
      const hasNutrition = Object.values(nutrition).some((value) => value !== null && value !== "");
      if (!hasNutrition && !recovery.read(row, "measurements")) tx.delete(row);
      else {
        row.set("nutrition", hasNutrition ? nutrition : null);
        row.set("weight_source", null);
        tx.save(row);
      }
    }
  });
  let revoked = !ciphertext;
  if (ciphertext) {
    try {
      const config = requireConfiguration();
      const response = send({
        url: "https://oauth2.googleapis.com/revoke",
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form({ token: toString($security.decrypt(ciphertext, config.key)) }),
      });
      revoked =
        response.statusCode === 200 ||
        (response.statusCode === 400 && response.json?.error === "invalid_token");
    } catch {
      // The local credential is already removed. The caller can revoke at Google if needed.
    }
  }
  return event.json(200, { connected: false, revoked });
};

module.exports = { status, start, complete, disconnect, configuration, forOwner, form };
