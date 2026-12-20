# Paideuo Documentation

Paideuo helps athletes and coaches plan training, record workouts and recovery, and review progress. Use the web planner to build programs and schedule sessions; use the Android companion to follow and log those sessions at the gym.

## Guides

- [Overview](reference.md) — the main web workspaces, logging, nutrition and integrations.
- [Programs](program-reference.md) — build and schedule multiweek training.
- [Workouts](workout-reference.md) — prescribe, log, edit and review workouts.
- [Android app](android-app.md) — install the APK, record sets, check in, configure reminders and import heart rate.

For the Android development environment and build verification, see the [Android developer README](https://github.com/julianstephens/paideuo/blob/main/apps/android/README.md).

## Program Model V2

- [Domain and temporal contract](program-model-v2.md) and [design decisions](program-model-v2-decisions.md).
- [Production deployment and forward schema upgrades](production-deployment.md) — reviewed schema baseline and release verification.
- [Production cutover](pmv2-production-cutover.md) — the supported stopped-copy conversion, cleanup, smoke test and rollback.
- [Runtime smoke test](pmv2-runtime-smoke.md) — separate disposable V2-only workout testing.
- [V2 interchange](v2-interchange.md) — authoring exchange formats.

Superseded staged rehearsal instructions are retained in Git history. Do not use old rehearsal counts or hashes to activate a new copy.
