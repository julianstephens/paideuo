# PMV2 JSON and historical cue parity

Use the same stopped source and history-integrated candidate as the reviewed runtime read-model audit. Do not run PocketBase on those files or regenerate either artifact.

```sh
node scripts/pmv2-candidate-json-cue-parity.mjs \
  --snapshot data/data.db \
  --candidate data/gpp-v2-rehearsal-history/data.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/gpp-v2-rehearsal-history/storage \
  --history-hash REVIEWED_LEGACY_HISTORY_HASH \
  --retention-hash REVIEWED_RETENTION_REPORT_HASH \
  --semantic-hash REVIEWED_SEMANTIC_PARITY_HASH \
  --runtime-hash REVIEWED_RUNTIME_PARITY_HASH
```

Use the actual paths. Requires Node 24; no PocketBase server or new migration. The audit revalidates the runtime and semantic hashes. Every declared V1 JSON field across all legacy collections is inventoried, preserving the original SQLite storage type, raw value and exact row/field association by hash. It counts absent and JSON null separately, invalid JSON, duplicate object keys and unsafe numeric values. Opaque large numbers are retained exactly, not rounded into JavaScript measurements. Unsafe integer values in interpreted measurement/prescription fields block the audit. Arbitrary opaque JSON is not reinterpreted, translated, or discarded.

For the target program, read the original V1 completion/component-result presenters and compare their measurement completeness projections in both source and candidate, using the archived dated prescription on the candidate. The backend and web evaluators must agree on missing/unavailable/recorded distinctions, cue identity, indeterminate components and overall completeness. The saved aerobic log contract and stored unavailable references are checked; missing legitimate measurements are counted, not made into values or treated as a migration failure. Unsupported requirement names are counted without inventing semantics. Historical observation and recorded set evidence remains in V1 and participates in the source/candidate fingerprint. Standalone and unrelated sessions are not reattributed.

A passing result should report `declaredJsonPreservationVerified: true`, `knownCueParityVerified: true`, `candidateJsonCueParityVerified: true`, and zero blockers. For GPP the cue inventory includes 222 target sessions and the historical completions; counts derive from the database. Exit 0 is scoped parity; exit 2 means unresolved diagnostics; exit 1 means audit could not complete. Only aggregate counts, schema field names and hashes appear in output; never share raw training records.

A passing audit does not establish the meaning of every opaque import, vendor, or operation payload. `arbitraryJsonSemanticsVerified` intentionally remains false. Before cutover, the explicit compatibility policy must keep such payloads retained and routed through their original supported readers rather than imply conversion or invent new meanings. Android runtime/device/offline evidence, cutover/rollback and global authority remain separate gates.
