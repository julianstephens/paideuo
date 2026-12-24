"""Read-only planning against the live PocketBase migration journal.

Run on the deployment host (inside a SQLite-capable helper container).
Only the post-cutover migration range is eligible for production upgrades.
"""
import argparse
from contextlib import closing
import json
import re
import sqlite3
import shutil
import tempfile
import sys
from pathlib import Path

BASELINE = 1760000074
MARKER = "paideuo_v2_cutover_authority"
KNOWN = {
    "1760000075_v2_native_authority.js": (
        "paideuo_v2_activation_receipts", "paideuo_v2_native_authority",
        "idx_v2_native_authority_program",
        "pmv2_initial_paideuo_v2_activation_receipts_update",
        "pmv2_initial_paideuo_v2_activation_receipts_delete",
        "pmv2_initial_paideuo_v2_native_authority_update",
        "pmv2_initial_paideuo_v2_native_authority_delete",
        "pmv2_native_fence_paideuo_programs_update",
    ),
    "1760000076_v2_publication_selection_ledger.js": (
        "paideuo_v2_publication_selections", "idx_v2_selection_version",
        "pmv2_selection_update", "pmv2_selection_delete",
    ),
    "1760000077_v2_download_authority.js": (
        "paideuo_v2_download_authority", "idx_v2_download_authority_operation",
        "pmv2_download_authority_update", "pmv2_download_authority_delete",
    ),
    "1760000078_v2_successor_publication_storage.js": (
        "idx_v2_published_reservation_revision", "idx_v2_published_logical_revision",
        "idx_v2_published_execution_revision",
    ),
    "1760000079_v2_revision_publication_kind.js": (),
    "1760000099_program_display_metadata.js": ("paideuo_program_display_metadata",),
    "1760000100_v2_health_connect_recordings.js": (
        "paideuo_v2_health_connect_recordings", "idx_v2_health_recording",
    ),
    "1760000101_v2_recorded_workouts.js": (
        "paideuo_v2_recorded_workouts", "idx_v2_recorded_program",
        "pmv2_recorded_update", "pmv2_recorded_delete",
    ),
}


def migration_files(directory):
    files = []
    for path in directory.glob("*.js"):
        match = re.fullmatch(r"(\d{10})_[a-zA-Z0-9_]+\.js", path.name)
        if not match:
            raise ValueError("Unexpected migration filename")
        if int(match[1]) > BASELINE:
            files.append(path.name)
    files.sort()
    if not set(KNOWN).issubset(files):
        raise ValueError("Release is missing a required V2 migration source")
    return files


def plan(db_path, directory, connection_options="mode=ro"):
    with closing(sqlite3.connect(db_path.resolve().as_uri() + "?" + connection_options,
                                 uri=True, timeout=20)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        collections = dict(db.execute("SELECT name, fields FROM _collections"))
        if MARKER not in collections:
            # Never import V1 into a partially upgraded V2 schema.
            if any(name in collections for name in ("paideuo_v2_native_authority", "paideuo_v2_publication_selections")):
                raise ValueError("V2 schema without cutover marker; refusing legacy import")
            return ["legacy"]
        files = migration_files(directory)
        journal = {row[0] for row in db.execute("SELECT file FROM _migrations")}
        objects = {row[0] for row in db.execute("SELECT name FROM sqlite_schema")}
        pending = [name for name in files if name not in journal]
        for name, effects in KNOWN.items():
            if effects:
                present = [effect in objects for effect in effects]
                # A collection needs both metadata and a physical table.
                present += [effect in collections for effect in effects
                            if effect.startswith("paideuo_")]
            else:
                fields = json.loads(collections["paideuo_v2_revisions"])
                kind = next(field for field in fields if field["name"] == "kind")
                present = ["publish_revision" in kind["values"]]
            if any(value != (name in journal) for value in present):
                raise ValueError("Migration journal/schema disagree: " + name)
        if "1760000078_v2_successor_publication_storage.js" in journal:
            if any("idx_v2_published_" + name in objects
                   for name in ("reservation", "logical", "execution")):
                raise ValueError("Obsolete publication indexes remain")
        activated = db.execute("SELECT 1 FROM paideuo_v2_cutover_authority LIMIT 1").fetchone()
        if activated and not any(name.startswith("pmv2_fence_") for name in objects):
            raise ValueError("Activated database is missing V1 write fences")
        return ["native", *pending]


def stopped_plan(db_path, directory):
    # A cleanly stopped WAL database has no WAL/SHM files. A normal read-only
    # SQLite connection still attempts to create them and fails on a read-only
    # Docker mount. Immutable mode is safe only after all writers have stopped
    # and there is no recovery journal.
    sidecars = [Path(str(db_path) + suffix) for suffix in ("-wal", "-journal")]
    sidecars = [path for path in sidecars if path.exists()]
    if not sidecars:
        return plan(db_path, directory, "mode=ro&immutable=1")

    # An interrupted stop or migration may leave committed WAL frames or a
    # rollback journal. Never use immutable mode to read possibly stale data.
    # Recover on a private, disposable copy inside the helper container only;
    # the production data volume remains read-only. Do not copy transient SHM.
    with tempfile.TemporaryDirectory(prefix="paideuo-stopped-inspection-") as temp:
        copy = Path(temp) / db_path.name
        shutil.copyfile(db_path, copy)
        for sidecar in sidecars:
            shutil.copyfile(sidecar, Path(temp) / sidecar.name)
        return plan(copy, directory, "mode=rw")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("db_path", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--stopped", action="store_true",
                        help="Use only when the database has no active writers")
    args = parser.parse_args()
    try:
        inspect = stopped_plan if args.stopped else plan
        print("\n".join(inspect(args.db_path, args.directory)))
    except sqlite3.Error as error:
        # SQLite's symbolic error code identifies locking/mount failures
        # without leaking database contents, paths, credentials or SQL.
        print("Could not inspect PocketBase migration state: " +
              getattr(error, "sqlite_errorname", "SQLITE_ERROR"), file=sys.stderr)
        sys.exit(1)
    except (ValueError, KeyError, StopIteration, OSError) as error:
        print(str(error) if isinstance(error, ValueError) else
              "Could not inspect PocketBase migration state", file=sys.stderr)
        sys.exit(1)
