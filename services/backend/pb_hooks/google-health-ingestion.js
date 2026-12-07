/* oxlint-disable import/no-commonjs */
const { forOwner } = require("./google-health.js");

const claim = (db, owner) => {
  const connection = forOwner(db, owner);
  if (!connection?.getString("encrypted_refresh_token")) {
    throw new BadRequestError("Connect Google Health before syncing.");
  }
  if (connection.getInt("check_lease_until") > Date.now()) return null;
  const lease = $security.randomString(32);
  connection.set("check_lease", lease);
  connection.set("check_lease_until", Date.now() + 60000);
  db.save(connection);
  return {
    lease,
    connectionId: connection.id,
    healthAccount: connection.getString("health_user_id"),
    ciphertext: connection.getString("encrypted_refresh_token"),
  };
};

const release = (db, owner, claim) => {
  const connection = forOwner(db, owner);
  if (connection?.id !== claim.connectionId || connection.getString("check_lease") !== claim.lease)
    return false;
  const valid =
    connection.getInt("check_lease_until") > Date.now() &&
    connection.getString("health_user_id") === claim.healthAccount &&
    connection.getString("encrypted_refresh_token") === claim.ciphertext;
  connection.set("check_lease", "");
  connection.set("check_lease_until", 0);
  db.save(connection);
  return valid;
};

const commit = (db, owner, syncClaim, write) => {
  try {
    db.runInTransaction((tx) => {
      if (release(tx, owner, syncClaim)) write(tx);
    });
  } catch (error) {
    db.runInTransaction((tx) => release(tx, owner, syncClaim));
    throw error;
  }
};

const hash = (value) => $security.sha256(JSON.stringify(value));

const audit = (db, owner, syncClaim, stream, payloadHash, summary, automatic = false) => {
  const { saveOperation } = require("./imports.js");
  const operationId = "google-health:" + syncClaim.lease;
  saveOperation(
    db,
    owner,
    operationId,
    payloadHash,
    {
      sourceLabel: "google-health",
      actor: owner,
      credentialRef: automatic ? "server:google-health-auto-sync" : "user:" + owner,
      sourceCredentialRef: syncClaim.connectionId,
      importedAt: new Date().toISOString(),
    },
    { kind: stream, ...summary },
    summary,
  );
};

module.exports = { claim, commit, hash, audit };
