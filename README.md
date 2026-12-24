# Climbing Training Planner

A calendar-first climbing training planner with an authenticated Programs workspace. See [plan.md](plan.md) for the product specification.

Icon created by Ludovic Riffault from the Noun Project

## Prerequisites

- Node.js 24 and pnpm 11.25.0
- [PocketBase](https://pocketbase.io/docs/) 0.40.1 on your PATH. Check with `pocketbase --version`.

## Run locally

Install dependencies with `pnpm install --frozen-lockfile`. From the repository root, run these commands in two terminals:

```sh
pnpm run dev:backend
```

```sh
pnpm run dev
```

After signing in, Calendar reports whether PocketBase is reachable through the Vite proxy. If the connection fails, check that PocketBase is listening on `127.0.0.1:8090`, then select **Retry connection**.

PocketBase defaults to `backend/pb_data`. If `services/backend/pb_data/data.db` exists, the launcher uses that data directory. It loads the root `.env` when present and runs the hooks in `services/backend/pb_hooks`. PocketBase normally applies the repo migrations on startup. If a restored database already has `paideuo_users` but lacks the repo's collection-prefix migration entry, the launcher uses the restored schema and skips the repo migrations. Leave the `snapshot_migrations` path under the data directory empty.

Open the [PocketBase dashboard](http://127.0.0.1:8090/_/) and follow the superuser setup instructions printed by PocketBase on first launch. In the dashboard, create a record with an email and password in the `paideuo_users` collection. Open [http://localhost:5173](http://localhost:5173) and sign in with that account.

For auth implementation and troubleshooting conventions, see
[Paideuo documentation](docs/index.md).

For athlete-facing instructions, see the [Android app guide](docs/android-app.md). For developer setup and smoke tests, see [Paideuo for Android](apps/android/README.md).

See [Paideuo HTTP contracts](packages/contracts/README.md) for API coverage, validation and client model generation.

## Deploy the frontend with Docker

```sh
docker build -t paideuo .
docker run --rm -p 8080:80 -e POCKETBASE_URL=https://pocketbase.example.com paideuo
```

Open `http://localhost:8080`. Set `POCKETBASE_URL` to the origin of your
existing PocketBase instance, with no trailing slash. Use a hostname and port
reachable from inside the frontend container. Nginx serves the frontend and
forwards `/api/` requests to that instance.

The Docker image deploys the frontend and Nginx. For releases that change
PocketBase hooks, also update the active hooks directory on the PocketBase host
and restart PocketBase before rolling out the frontend. Apply migration
[`1760000031_linked_session_templates.js`](services/backend/pb_migrations/1760000031_linked_session_templates.js)
before deploying the linked-template hooks. Instances managed through the
collections export can import the updated schema with deletion of missing
collections and fields disabled.

### Recover a failed PocketBase release deployment

The release workflow merges the Paideuo schema before copying hooks and restarting
PocketBase. The Coolify rollout waits for the PocketBase job. A failed schema login
leaves the deployed hooks at the previous version.

For a `403` from `_superusers/auth-with-password`, check the matching request in
PocketBase **Logs**. If PocketBase records a superuser IP allowlist denial, compare
the recorded client IP with the allowed addresses. Run the deploy job from a
trusted runner with an approved, stable egress IP. Set the `PB_DEPLOY_RUNNER`
Actions variable to that runner's Linux label. Set `PB_SCHEMA_URL` if that runner
should use a different HTTPS origin for the same PocketBase instance. If PocketBase
has no matching request, look for the block in the reverse proxy or Cloudflare
security events. The sync step reports the Cloudflare Ray ID when available.

For a deployment endpoint protected by Cloudflare Access, create a service token
and add a **Service Auth** policy that includes that token on the Access
application. Store the token's Client ID and Client Secret in the repository's
GitHub Actions secrets `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`.
Set `PB_SCHEMA_URL` to the Access-protected HTTPS origin if it differs from the
default. Use a deployment-only hostname if the existing hostname also serves
public app traffic. Configure the Access application to cover each schema sync request.

- `POST /api/collections/_superusers/auth-with-password`
- `GET /api/collections`
- `PUT /api/collections/import`

The workflow sends both Access headers on each request and uses the PocketBase
superuser credentials to authenticate to PocketBase. If a browser challenge
persists, use its Ray ID to check the Cloudflare security rule separately from the
Access policy. [Cloudflare service token setup](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)

After restoring access, run **Build and Release** from the ref containing the
desired schema and hooks with **Deploy PocketBase hooks even if no backend changes
are detected** enabled. This forces the scoped schema merge, hook upload, restart,
and verification even if the previous tag already contained the changes.

### Aerobic measurement schema

For deployments outside the release workflow, apply the database schema before
copying hooks and restarting PocketBase. For an existing installation managed through
the collections export, import the current
[collection schema](services/backend/paideuo-collections.json) with deletion of missing
collections and fields disabled. For a migration-managed instance, apply the
pending migrations, including
[1760000022_aerobic_component_tracking.js](services/backend/pb_migrations/1760000022_aerobic_component_tracking.js)
and
[1760000047_aerobic_measurements.js](services/backend/pb_migrations/1760000047_aerobic_measurements.js).

Verify that `paideuo_training_components` has the `classification` text field and
the `sampling_protocol` JSON field, and that `paideuo_session_completions` has
the `aerobic_measurements` JSON field. Then save a protocol on a programmed
workout and confirm it appears in the returned prescription, a fresh
`get_program_workout` read, and the Calendar change preview for a scheduled
workout.

### Standalone performance measurements

Apply [1760000049_performance_measurements.js](services/backend/pb_migrations/1760000049_performance_measurements.js)
before installing the measurement hooks. The migration creates the catalog and attempt
collections and seeds the 20 mm two-hand Max Hang protocol.

Until Plan supports authoring, backend admins can add records to
`paideuo_measurement_definitions`. Give each protocol a stable `protocol_key` and
positive integer `version`, and supply a `protocol` object with a title, setup
label/value pairs, and an ordered list of fields. The
[measurement contract](packages/contracts/schemas/performance-measurements.mjs)
describes the supported field types. Publish changes as a higher version of the
same key. Previous attempts retain their version, and the catalog returns the
latest version of each key.

### Timezone data for PocketBase

If scheduling reports **Choose a valid IANA timezone.** for a name such as
`America/New_York`, check that `/usr/share/zoneinfo/America/New_York` exists
inside the PocketBase container. The scheduling hook uses PocketBase's timezone
lookup, so the timezone database must be available to the backend process.

If the database is missing, add `tzdata` to the PocketBase image build. For
an Alpine-based image, use `RUN apk add --no-cache tzdata`. For a Debian-based
image, use `RUN apt-get update && apt-get install -y --no-install-recommends tzdata`.
Rebuild and redeploy the PocketBase container, then retry the schedule preview.

## Add Paideuo to an existing PocketBase instance

For a first install of Paideuo, open **Settings → Import collections** in
PocketBase, choose **Load from JSON file**, and select
[paideuo-collections.json](services/backend/paideuo-collections.json). Click **Review**,
keep deletion of missing collections and fields disabled, then confirm the import.
Copy the entire contents of [services/backend/pb_hooks](services/backend/pb_hooks) into your
instance's active hooks directory and restart PocketBase. Create app accounts
in `paideuo_users` from the admin dashboard.

If you import the JSON, skip the initial migrations below. The JSON already
contains the final collection schema.

If an earlier collections export left out `paideuo_import_operations`, re-import
the current JSON with deletion of missing collections and fields disabled.
MCP program writes use this collection to store import receipts.

### Install using migrations

Back up the instance and stop its service before applying the migrations. On
the PocketBase host, merge the contents of [services/backend/pb_migrations](services/backend/pb_migrations)
and [services/backend/pb_hooks](services/backend/pb_hooks) into the instance's active migrations
and hooks directories. Keep existing files and include the hook helper modules
alongside the `.pb.js` files. If any filenames overlap, check them before copying.

On a first import, the initial migration creates collections with names such
as `programs` and `blocks` before the next migration renames them to
`paideuo_*`. Check the collection names and index names in the
[initial migration](services/backend/pb_migrations/1760000000_program_management.js)
for conflicts with existing schema before proceeding.

Run the migration as the PocketBase service user, using the same binary, data
directory, and configuration as the service. Substitute your instance's paths.

```sh
pocketbase migrate up \
  --dir=/path/to/pb_data \
  --migrationsDir=/path/to/pb_migrations \
  --hooksDir=/path/to/pb_hooks
```

Restart PocketBase to load the hooks. In the admin dashboard, verify that
`paideuo_users` exists and create a record there for each app user who needs
access.

## Configure Google Health

Enable the Google Health API in Google Cloud and create a Web application OAuth
client. Register the exact public Paideuo URL ending in `/settings` as an
authorized redirect URI, for example `https://app.example.com/settings`.
Configure the consent screen for these restricted scopes.

- `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
- `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
- `https://www.googleapis.com/auth/googlehealth.sleep.readonly` for optional sleep sync
- `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.writeonly` for optional weight export

Follow
[Google's setup and verification requirements](https://developers.google.com/health/setup)
for your audience.

Set these variables in the **PocketBase process environment** and restart PocketBase.

| Variable                               | Value                                                                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `PAIDEUO_GOOGLE_HEALTH_ORIGIN`         | Public Paideuo origin, such as `https://app.example.com`, without a trailing slash. Use HTTPS outside localhost development. |
| `PAIDEUO_GOOGLE_HEALTH_CLIENT_ID`      | Google Web application OAuth client ID                                                                                       |
| `PAIDEUO_GOOGLE_HEALTH_CLIENT_SECRET`  | Google Web application OAuth client secret                                                                                   |
| `PAIDEUO_GOOGLE_HEALTH_ENCRYPTION_KEY` | Persistent 32-character secret generated with `openssl rand -base64 24`                                                      |

Keep the encryption key in your server's secret store and back it up separately
from the PocketBase database. Users need an active profile in the Google Health
app before they can connect in **Settings → Google Health**.

After applying the Google Health recovery migration or importing the updated
collections export, enable the desired categories under **Settings → Google
Health → Recovery and weight**. Set the sync timezone for date-only check-ins
and for readings that lack an offset. Enabled import categories refresh the most
recent seven local days hourly. **Sync now** also accepts a date range of up to
56 days.

Validate each category with the linked account before relying on automatic sync.
Check a sleep session that crosses midnight, a daily resting heart rate reading,
and an external weigh-in. For export, save a test weight after opting in, confirm
it appears once in Google Health, then edit and clear it from the check-in.
Enable `PAIDEUO_GOOGLE_HEALTH_HRV_VALIDATED=true` in the PocketBase environment
after confirming that the linked Fitbit returns daily average HRV in milliseconds.
Use synthetic values in fixtures and logs.

When enabled, weight import offers the latest Google Health weigh-in on the
selected check-in date. Saving a suggested weight keeps its source. Weight
export sends new or edited manual values after opt-in. A request with an
uncertain outcome is checked against Paideuo's own Google Health records before
another write. If confirmation is unavailable, **Sync now** can check for the
record again.

## OpenAI macro estimates

Apply migration
[`1760000035_openai_settings.js`](services/backend/pb_migrations/1760000035_openai_settings.js)
or import the updated collections export. Set `PAIDEUO_OPENAI_ENCRYPTION_KEY`
in the PocketBase process environment and restart PocketBase. Generate a
persistent 32-character secret with `openssl rand -base64 24` and back it up
separately from the database. For local development, ensure your terminal loads
the variable before running `pnpm run dev:backend`.

Each user can save their own API key and model in **Settings → OpenAI**.
Prediction requests use that key and send the food title, category, serving
description, serving size, serving unit, and any food description to OpenAI.

## Seed a test program

With PocketBase running, run:

```sh
pnpm run seed:program
```

Sign in with an existing Paideuo account when prompted. The terminal hides the
password as you type. For unattended runs, set `TEST_EMAIL` and `TEST_PASSWORD`
in your shell or the root `.env` file. If PocketBase rejects those credentials
in an interactive terminal, the script asks you to sign in again.

Use a dedicated test account: these are synthetic training records, not a recommended
training or nutrition plan. The script publishes and activates two native V2 climbing
programs via structural draft save, preview, commit, and publication confirmation.
Each spans 56 days and two phases; the current program has 6-, 7-, and 9-day
microcycles, while the previous foundation cycle has weekly microcycles. Four
program-level tracks have explicit phase bindings, protected rest days with a
recovery protocol, AM/PM placements, optional mobility, and immutable reusable
session prescriptions. A separate unpublished sandbox lets you exercise structural
editing without replacing the active plan. The earlier published program is marked
Completed after its workout evidence and reviews are seeded. Set
`SEED_LEAVE_HISTORY_ACTIVE=1` on a fresh test account to exercise the completion
confirmation manually. Rerunning the seeder does not reopen a completed program.

The seed also creates training goals, season benchmark entries, progression rules,
and period reviews with goal assessments. A future optional session adjustment is
proposed when its preview is allowed; it is never applied automatically.
The earlier and in-progress programs include sample workout results with varied
durations, effort ratings, component timing, logged strength sets, and unlogged
sessions. Daily check-ins cover the earlier cycle and recent days, with varied
sleep, soreness, readiness, nutrition, and occasional gaps. Both programs get
sample base macro plans. Effective macro targets and overrides currently require
a legacy schedule.
Sample breakfasts and dinners cover the entire earlier cycle. They also cover
the active cycle from its start through the current week, with at least two weeks
of plans inside the schedule. Historical meals vary planned and eaten portions
across days, with some days below plan, near plan, or above plan. Eaten logs
also include a dinner substitution. The current day includes a breakfast log, and future dates have plans only.
Reruns preserve existing macro plans. Meal and log IDs stay stable on reruns so
the script preserves edits and avoids duplicate entries.

The active schedule defaults to two Mondays before the current week in the local
timezone. Set `SEED_START_DATE` to a Monday in `YYYY-MM-DD` format or
`SEED_TIMEZONE` to an IANA timezone to override the defaults for a new
schedule. Reruns reuse existing V2 anchors and publications, exact original
library versions, and existing review records. They fill in missing synthetic
history without replacing logged results or check-ins. Previously published
fixtures from the old seeder remain intact; use a fresh test account to see
the new authoring graph. The script prints program routes for all three
fixtures and calendar routes for both published cycles.

The default PocketBase URL is `http://127.0.0.1:8090`. Set `POCKETBASE_URL` to
use another instance.

## Seed a test food bank

With PocketBase running, run the Food Bank seeder. It uses the same sign-in
prompts and environment variables as the program seeder.

```sh
pnpm run seed:food-bank
```

Open **Plan → Nutrition** to see sample dishes, ingredients, and drinks with
per-serving macro estimates and two recipe attachments. New samples use matching
categories from your settings and stay uncategorized when a match is unavailable.
Reruns preserve edits and archives and avoid duplicate records.

## Verify

```sh
pnpm run lint
pnpm run fmt:check
pnpm run typecheck
pnpm run build
```

Apply formatting with `pnpm run fmt`.
