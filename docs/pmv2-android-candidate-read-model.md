# PMV2 Android candidate read-model parity

This is a local, opt-in JVM test of the production Android JSON decoder, published-plan reader and displayed activity/title/recovery classification. It does not contact PocketBase, touch Room, enroll a device, or submit a workout. It does not certify a physical Android device or the offline queue.

With the already reviewed stopped source and history-integrated candidate, create a private directory outside repository storage, and export the sealed envelope. The exporter reruns the reviewed semantic, runtime and JSON/cue audits and binds the fixture to the actual backend envelope and web projection hashes.

```sh
private_dir=$(mktemp -d)
node scripts/pmv2-candidate-android-fixture.mjs \
  --snapshot data/data.db \
  --candidate data/gpp-v2-rehearsal-history/data.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/gpp-v2-rehearsal-history/storage \
  --history-hash REVIEWED_HISTORY_HASH \
  --retention-hash REVIEWED_RETENTION_HASH \
  --semantic-hash REVIEWED_SEMANTIC_HASH \
  --runtime-hash REVIEWED_RUNTIME_HASH \
  --json-cue-hash REVIEWED_JSON_CUE_HASH \
  --output "$private_dir/android-fixture.json"
```

Adjust the paths. The file contains private dated prescription content: do not commit, upload, share, or place it in either input storage tree. The exporter refuses existing output files and requests owner-only permissions. On systems that do not enforce Unix modes, use a private directory with equivalent access restrictions.

Copy the aggregate export's `fixtureHash` into the following command. Run from the repository root using the configured Android SDK and JDK:

```sh
export PAIDEUO_PMV2_ANDROID_FIXTURE="$private_dir/android-fixture.json"
export PAIDEUO_PMV2_ANDROID_FIXTURE_HASH=REVIEWED_FIXTURE_HASH
export PAIDEUO_PMV2_ANDROID_REPORT="$private_dir/android-report.json"
(cd apps/android && ./gradlew --no-daemon :app:testDebugUnitTest \
  --tests '*V2CandidateReadModelParityTest.reviewedPrivateCandidate' --rerun-tasks)
cat "$PAIDEUO_PMV2_ANDROID_REPORT"
```

The actual private fixture test is skipped in standard CI; its synthetic counterpart always runs. Partial environment configuration fails. Force execution rather than accepting Gradle's cached test result, and require a fresh aggregate report (the test refuses to overwrite one). The report checks the exact fixture SHA-256, complete decoded/re-encoded envelope equality, publication identity order, projected component inventory, actual member display classification, and agreement with the reviewed web projection. The known source partition exclusion count is carried from the reviewed runtime audit, not recomputed by Android.

For the GPP candidate expect 154 published workouts, 791 prescription components, 68 excluded legacy identities and `androidReadModelVerified: true`. All execution/completion/import/production flags remain false and offline authority remains unverified. A passing report is scoped to the Android JVM read model; on-device API/UI behavior and offline evidence remain pending. Delete the private fixture when done and retain/share only the aggregate report.

## Opaque payload compatibility boundary

Until an explicit cutover policy and its corresponding tests are approved, keep opaque vendor/import/operation JSON in the original legacy collections and preserve the existing supported reader paths. The fixture intentionally includes only the sealed planned prescription envelope, not entire historical/vendor payloads. It must not be treated as a replacement for those collections or as permission to delete or retire any original reader.
