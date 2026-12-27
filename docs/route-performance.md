# Route performance baseline

This follows schedule performance PRs A–C. The target is bounded **first useful display**, not eliminating verification or moving execution authority into a client cache.

## Production JavaScript budget

The previous production entry shipped approximately **656.6 kB gzip** of JavaScript to every route. Vite now loads only the shared entry, the destination route, and its static dependencies. Program creation/detail, workout editing, heart-rate charts, schedule revision review and saved reviews are loaded on demand. The build runs `apps/web/scripts/verify-route-bundles.mjs` against the real manifest, counts each dependency once and rejects unexpected growth or eager route imports.

Local production build (decimal kB gzip, cold route, excluding CSS, fonts and subsequently selected workflows):

| Route               | Before | After | Reduction | Budget |
| ------------------- | -----: | ----: | --------: | -----: |
| Overview            |  656.6 | 253.7 |       61% |    330 |
| Schedule            |  656.6 | 333.4 |       49% |    425 |
| Programs list       |  656.6 | 241.0 |       63% |    320 |
| Program detail      |  656.6 | 414.0 |       37% |    500 |
| Annual Plan         |  656.6 | 277.3 |       58% |    355 |
| Analysis            |  656.6 | 420.6 |       36% |    500 |
| Library             |  656.6 | 292.6 |       55% |    375 |
| Nutrition dashboard |  656.6 | 362.6 |       45% |    450 |
| Nutrition planner   |  656.6 | 264.3 |       60% |    340 |
| Food bank           |  656.6 | 243.8 |       63% |    320 |
| Measurements        |  656.6 | 241.5 |       63% |    320 |
| Settings            |  656.6 | 256.4 |       61% |    335 |
| Imports             |  656.6 | 249.3 |       62% |    325 |

The budget also covers block editor, weekly reviews, recipe editor, and MCP consent. Initial common entry static graph is 231.3 kB gzip. These are build sizes, not timing measurements. Compression/browser cache and actual network conditions affect user-visible latency.

## Read budgets and integrity

- **Overview/Schedule:** use the same typed compact calendar cache. Current native microcycle totals reuse overlap with the initial two-week report; only uncovered civil dates require additional bounded reads (maximum 42 dates per request). Explicit rest dates are preserved. Attention candidates remain a separate evidence-bearing read rather than guessing missing measurements from compact cards. Native programs without a legacy schedule do not fetch legacy revision details.
- **Annual Plan:** read one verified native selection per program/transaction, not the calendar plus two repeat verifications; clip sessions to the selected year and retain workload sessions only when hours are enabled. Programs list uses the same verified directory without retaining/sorting all calendar sessions.
- **Programs / Annual Plan / Analysis / Nutrition:** reuse owner-keyed program summaries for 30 seconds. Annual geometry is fetched once per owner/year; focused program detail does not fetch annual context for the hidden browser. Analysis waits for default program scope before its first report, so a provisional weekly all-program report is not fetched and discarded. Explicit unscoped date reports can load independently.
- **Library / Measurements / Settings:** cache bounded lists for 30 seconds; existing mutation invalidation and separate editor/authority read paths are retained. Library thumbnail visibility and immutable image revision keys remain unchanged. Food search remains paginated and aborts superseded requests.
- **Nutrition:** reuse exact weekly plans or summary ranges for 30 seconds; mutation invalidation and explicit detail reads remain unchanged. On Android a fresh meals day is reused (three requests on cold day, zero on immediate revisit); same-date in-flight work is coalesced, writes invalidate affected dates and retry bypasses the cache.
- **Android Check-in and Measure:** preferences and published measurement definitions have bounded session-scoped memory caches; concurrent reads coalesce. Check-in entries, Google Health, previous results, history and writes still use their live paths. Explicit retries bypass the catalog caches, and sign-out clears them.
- **Auth/authority:** account changes remove owner data from query cache. No cached display data grants an execution, publication, revision or mutation; verified publication and offline execution constraints remain unchanged. No public REST/MCP payload or schema change.

## Remaining profiling boundaries

A cold program detail still verifies publication and structural state, and previously visited editors remain mounted to preserve unsaved local work. Annual Plan still reads the structural workspace of each unpublished draft for its geometry. Metrics and attention queries intentionally validate historical evidence; library lists still retrieve complete library definitions (cover assets are lazy). These are candidates for separate compact read models only after measuring real query count, result size, and latency with production-shaped data. Optimizing these further must preserve owner isolation, fail-closed evidence verification, history and MCP parity. No live production latency benchmark was performed.

## Regression coverage

- Production build budget on all listed routes and no eager imports of secondary editor/chart components.
- Browser regression: cold Overview makes one compact range read for an in-range microcycle, no full calendar or legacy program detail; program catalog and annual geometry reuse across route navigation; first Analysis report has the actual active scope. Existing schedule workflow/request-count tests remain intact.
- Pure web tests: overlap/clipping, compact-vs-detailed adherence and rest parity, query remount deduplication, owner isolation and mutation invalidation.
- Native integration fixture: one fence and one completion evidence query for Annual Plan geometry and program directory selection; no workload sessions retained in geometry-only reads.
- Android: fresh day/forced retry request budgets, catalog request reuse, TTL expiry, invalidation and owner isolation.
