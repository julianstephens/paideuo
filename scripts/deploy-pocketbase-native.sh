#!/usr/bin/env bash
# Executed on the existing PocketBase Docker host, from a private release staging directory.
set -euo pipefail
container=${1:?PocketBase container required}
stage=$(cd "${2:?Release directory required}" && pwd)
[[ "$container" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]
data=/app/pb_data
# Public helper supplies SQLite without assuming Python/sqlite3 on the VPS or PB image.
helper=python:3.13-alpine
docker inspect --type container "$container" >/dev/null
migration_container="paideuo-native-migrate-$container"
if docker inspect --type container "$migration_container" >/dev/null 2>&1; then
  echo "A prior migration container still exists; inspect it before retrying" >&2
  exit 1
fi
# A read-only view of the same persistent data mount, never a CI-side database copy.
mount=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/pb_data"}}{{.RW}}{{end}}{{end}}' "$container")
[[ "$mount" == true ]] || { echo "PocketBase /app/pb_data must be a writable volume" >&2; exit 1; }
docker image inspect "$helper" >/dev/null 2>&1 || docker pull "$helper" >&2
helper=$(docker image inspect --format '{{.Id}}' "$helper")
docker_plan() {
  local running
  running=$(docker inspect --format '{{.State.Running}}' "$container") || return 1
  local options=()
  case "$running" in
    false) options=(--stopped) ;;
    true)
      if [[ "${1:-auto}" == stopped ]]; then
        echo "PocketBase is still running; cannot inspect a stopped database" >&2
        return 1
      fi ;;
    *) echo "Could not determine PocketBase container state" >&2; return 1 ;;
  esac
  if [[ "${2:-}" == verify ]]; then options+=(--verify); fi
  docker run --rm --network none --volumes-from "$container":ro \
    --mount "type=bind,src=$stage,dst=/release,readonly" \
    "$helper" python /release/pocketbase-deployment-plan.py "$data/data.db" /release/migrations "${options[@]}"
}
plan=$(docker_plan)
mode=${plan%%$'\n'*}
if [[ "$mode" == legacy ]]; then
  echo legacy
  exit 0
fi
[[ "$mode" == native ]]
if [[ "$plan" == native ]]; then
  if [[ $(docker inspect --format '{{.State.Running}}' "$container") != true ]]; then
    # A prior release may have stopped after successfully migrating.
    tar -cf - -C "$stage/hooks" . | docker cp - "$container":/app/pb_hooks >&2
    docker start "$container" >&2
    echo native_deployed
    exit 0
  fi
  echo native
  exit 0
fi

# Stage only journal-pending migrations. The original cutover and retired storage
# migrations must never be replayed. Stage library modules for data migrations,
# but never register live hooks, routes, cron jobs or integrations during migrate.
mkdir -p "$stage/pending" "$stage/migration-hooks"
chmod 755 "$stage" "$stage/pending" "$stage/migration-hooks"
for file in "$stage/hooks/"*.js "$stage/hooks/"*.cjs; do
  [[ -f "$file" ]] || continue
  case "$file" in *.pb.js|*.test.*) continue ;; esac
  cp "$file" "$stage/migration-hooks/"
  chmod 644 "$stage/migration-hooks/${file##*/}"
done
while IFS= read -r name; do
  [[ "$name" =~ ^[0-9]{10}_[a-zA-Z0-9_]+\.js$ ]]
  cp "$stage/migrations/$name" "$stage/pending/$name"
  chmod 644 "$stage/pending/$name"
done <<< "${plan#*$'\n'}"
image=$(docker inspect --format '{{.Image}}' "$container")
user=$(docker inspect --format '{{.Config.User}}' "$container")
binary=$(docker inspect --format '{{.Path}}' "$container")
if [[ "$binary" != /*/pocketbase ]]; then
  binary=$(docker run --rm --network none --entrypoint sh "$image" -c 'if [ -x /app/pocketbase ]; then echo /app/pocketbase; else command -v pocketbase; fi')
fi
[[ "$binary" =~ ^/[a-zA-Z0-9_./-]+$ ]]
user_args=()
[[ -z "$user" ]] || user_args=(--user "$user")
# Check CLI before stopping production.
docker run --rm --network none --entrypoint "$binary" "$image" --version >&2
backup=$(mktemp -d "${HOME}/paideuo-release-backup.XXXXXXXX")
chmod 700 "$backup"
was_running=$(docker inspect --format '{{.State.Running}}' "$container")
restart_original() {
  if [[ "$was_running" == true ]]; then docker start "$container" >&2; fi
}
docker stop "$container" >&2
if ! stopped_plan=$(docker_plan stopped); then
  restart_original
  echo "Stopped database inspection failed; no migrations applied" >&2
  exit 1
fi
if [[ "$stopped_plan" != "$plan" ]]; then
  restart_original
  echo "Schema changed before migrations; retry release" >&2
  exit 1
fi
# Restart the unchanged service when backup creation fails (no mutations yet).
if ! docker run --rm --network none --volumes-from "$container":ro "$helper" \
    tar -C "$data" -cpf - . > "$backup/data.tar" ||
    ! tar -tf "$backup/data.tar" > "$backup/files" ||
    ! grep -qx './data.db' "$backup/files" ||
    ! docker cp "$container":/app/pb_hooks/. - > "$backup/hooks.tar" ||
    ! (cd "$backup" && sha256sum data.tar > data.sha256); then
  restart_original
  echo "Backup failed; migrations not applied" >&2
  exit 1
fi
echo "Stopped backup retained on deployment host: $backup" >&2
# Only database files are touched by ordinary native schema/data migrations.
# Restore their stopped originals (including WAL/SHM if present) on migration failure.
restore_database() {
  [[ $(docker inspect --format '{{.State.Running}}' "$container") == false ]] || {
    echo "PocketBase resumed running; refusing to restore the stopped backup" >&2
    return 1
  }
  (cd "$backup" && sha256sum -c data.sha256) >&2
  docker run --rm -i --network none --volumes-from "$container" "$helper" python -c '
import pathlib, sys, tarfile, tempfile, os
root=pathlib.Path("/app/pb_data")
def database_file(name):
    return "/" not in name and name.endswith((".db", ".db-wal", ".db-shm", ".db-journal"))
# Fully stage the recovery files before removing or replacing any originals.
with tempfile.TemporaryDirectory(dir=root) as temporary:
    target=pathlib.Path(temporary)
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as archive:
        for entry in archive:
            name=entry.name.removeprefix("./")
            if database_file(name):
                if not entry.isfile():
                    raise ValueError("Unexpected non-file database backup entry")
                archive.extract(entry, target, filter="fully_trusted")
    if not (target/"data.db").is_file():
        raise ValueError("Missing data.db in backup")
    for path in root.iterdir():
        if path.is_file() and database_file(path.name) and not (target/path.name).exists():
            path.unlink()
    for path in target.iterdir():
        os.replace(path, root/path.name)
' < "$backup/data.tar"
}
# Use the existing volumes and the staged release; use the original
# PocketBase image and user, not a new PocketBase version or a candidate DB.
migration_failed=false
if ! docker run --rm --name "$migration_container" --network none --volumes-from "$container" "${user_args[@]}" \
    --mount "type=bind,src=$stage,dst=/release,readonly" \
    --entrypoint "$binary" "$image" migrate up \
    --dir="$data" --migrationsDir=/release/pending \
    --hooksDir=/release/migration-hooks --automigrate=false > "$backup/migrate.log" 2>&1; then
  bash "$stage/pocketbase-migration-diagnostic.sh" "$backup/migrate.log" >&2 || true
  migration_failed=true
elif ! after=$(docker_plan stopped verify) || [[ "$after" != native ]]; then
  echo "Post-migration stopped database verification failed" >&2
  migration_failed=true
fi
if [[ "$migration_failed" == true ]]; then
  echo "Native migration failed; restoring stopped database backup" >&2
  restore_database
  [[ $(docker_plan stopped) == "$plan" ]]
  restart_original
  exit 1
fi
# Copy while stopped, then start exactly once with matching hooks and schema.
# If copying fails, keep the service stopped: an incomplete hook tree is unsafe.
tar -cf - -C "$stage/hooks" . | docker cp - "$container":/app/pb_hooks >&2
docker start "$container" >&2
sleep 2
[[ $(docker inspect --format '{{.State.Running}}' "$container") == true ]]
echo native_deployed

