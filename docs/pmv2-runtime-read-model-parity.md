# PMV2 stopped-copy runtime read-model parity

After the independent semantic audit succeeds, use the **same stopped source and history-integrated candidate**, not a running server or a device-observation copy.

Run on Node 24 with the same arguments as the semantic audit, plus its reviewed `semanticParityHash`:

```sh
node scripts/pmv2-candidate-runtime-parity.mjs \
  --snapshot data/data.db \
  --candidate data/gpp-v2-rehearsal-history/data.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/gpp-v2-rehearsal-history/storage \
  --history-hash REVIEWED_LEGACY_HISTORY_HASH \
  --retention-hash REVIEWED_RETENTION_REPORT_HASH \
  --semantic-hash REVIEWED_SEMANTIC_PARITY_HASH
```

Use your actual paths. No new candidate or PocketBase server is required. The tool reruns the semantic audit, then invokes the production backend inventory through a restricted, read-only SQLite record adapter and the production web projection. It compares the returned planned workouts, dated snapshots, member keys and seals to the original source partition. It checks the source and candidate fingerprints before and after. It prints aggregate counts and hashes, not private workout content.

For the reviewed GPP rehearsal expect 154 published executions, 68 excluded legacy identities, 791 projected prescription components, zero unknown activity classifications, and both read-model verification flags true. Standalone sessions are not part of the selected schedule. A legacy `sessionType` of climbing, strength, conditioning, mobility or other represents training; rest is explicit rest. Mobility is not inferred to be a recovery assignment. Native explicit V2 type takes precedence; unknown explicit type remains unclassified. The sealed snapshots and hashes remain unchanged.

Exit 0 means the scoped backend/web read-model parity audit passes; exit 2 means unresolved classification; exit 1 means the audit could not complete. A passing report is **not** HTTP/UI or Android runtime evidence. Android's corresponding classification is covered by its unit tests; actual Android read behavior, arbitrary JSON/cues, device offline evidence, cutover and rollback remain separate gates. No execution/completion authority, import or production cutover is enabled.

Record `runtimeParityHash` and the complete aggregate report for the next phase.
