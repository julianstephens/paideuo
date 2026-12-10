# Measurements: deployment and route verification

Issue: [#81](https://github.com/julianstephens/paideuo/issues/81)

## Symptom

Both the web and Android **Measure / Measurements** screens request:

`GET /api/paideuo/v1/performance-measurements/definitions`

If PocketBase answers with its default `404 The requested resource wasn't found`,
the server has not registered the route. The clients use the same endpoint, so
changing the clients cannot repair a missing backend route.

The route is declared in `services/backend/pb_hooks/performance-measurements-v1.pb.js`
and implemented in `performance-measurements-v1.js`. It depends on collections
created by `services/backend/pb_migrations/1760000051_performance_measurements_v1.js`.

## Deploy

1. Review the live PocketBase database's migration history, especially when the
   database was restored from a snapshot. Back up the live database before introducing
   previously unapplied migrations. The deployment workflow assumes the server uses
   `/app/pb_migrations` and applies JS migrations at startup; confirm its PocketBase
   working directory and command-line flags.
2. Merge the workflow fix and deploy a release tag that includes it. Alternatively,
   run **Build and Release** with `force_deploy_hooks=true` on the merged branch.
3. The deploy-hooks job copies migration files and hook files into the running
   container, restarts PocketBase, checks their SHA-256 digests against the release,
   and probes the production Measurements definitions route.
4. A request **without** authentication should return HTTP **401 or 403** if the
   endpoint is registered and protected. A **404** means routing is still missing;
   a **200** would mean authentication is not being enforced. The release workflow
   fails on both.
5. **With** a valid Paideuo account session, verify the definitions endpoint returns
   the expected JSON response (including the published Max Hang definition if seeded)
   and that both web and Android Measure screens load successfully.

The anonymous probe proves route registration, not that the migration succeeded or
that authenticated definition queries work. A 500 on an authenticated request suggests
a handler/schema failure; inspect PocketBase startup and hook logs for details.

## Regression prevention

The release workflow now uses the `changed-files.any_changed` flag, covering **new**
`.pb.js` hook files as well as modified ones. It watches both `pb_hooks/**` and
`pb_migrations/**`. A migration-only release also restarts PocketBase rather than
leaving its schema out of date.

`services/backend/pb_hooks/performance-measurements-route.test.cjs` checks that
the route is defined behind account authentication and that the release workflow
keeps these deployment safeguards. Production delivery and authenticated usage
still require deployment verification.
