#!/usr/bin/env bash
# Report only allowlisted error labels, never SQL, record data or raw PB logs.
set -euo pipefail
log=${1:?migration log required}
line=$(grep -E '^[0-9/ :]+failed to apply migration [0-9]{10}_[a-zA-Z0-9_]+\.js:' "$log" | tail -n 1 || true)
if [[ "$line" =~ failed\ to\ apply\ migration\ ([0-9]{10}_[a-zA-Z0-9_]+\.js): ]]; then
  printf 'Failed migration: %s\n' "${BASH_REMATCH[1]}"
else
  echo "PocketBase command failed; no recognized migration error in the private log."
  exit 0
fi
# Static codes from the conversion and native authoring validation. Do not
# echo any unmatched message, even if it appears on an Error line.
for label in \
  "source timezone mismatch" "missing native authority" "verified cutover source" \
  "expected active program" "expected one schedule" "multiple cutover authorities" \
  "unresolved planned composition" "dated prescription parity" \
  "native publication preflight" "native activation preview" "native activation" \
  "native record count" "native review cycle unavailable" "protected rest verification" \
  "completed workout in requested rest week" "completed evidence within authorized rest interval" \
  "attached evidence without historical record" "unaccounted non-completed evidence" \
  "status/completion mismatch" "dual completion evidence" "program duplication relations" \
  "unexpected download_authority" "unexpected device_sync_reports" \
  "unexpected device_registry" "unexpected device_lifecycle" \
  "unexpected device_credentials" "unexpected device_roster_assertions" \
  "unexpected rehearsal_results" "unexpected health_connect_recordings" \
  "unexpected native_authority" "unexpected activation_receipts" "unexpected publication_selections"; do
  if [[ "$line" == *"Native conversion blocked: $label"* ]]; then
    printf 'Conversion validation: %s\n' "$label"
    exit 0
  fi
done
for label in \
  "Choose a valid named IANA timezone." "Enter a valid program name." \
  "Enter a valid training objective." "Enter a valid start date." \
  "A stable operation ID is required." "Invalid native program creation request." \
  "Invalid component prescription or target." \
  "Draft phase plan requires reconciliation or a fresh preview." \
  "Phase publication requires reconciliation or a new review." \
  "Native V2 authority requires reconciliation." \
  "Specify repeated work intervals or ordered work segments." \
  "Specify work duration for repeated intervals."; do
  if [[ "$line" == *"$label"* ]]; then
    printf 'Authoring validation: %s\n' "$label"
    exit 0
  fi
done
for symbol in BadRequestError ApiError NotFoundError Timezone Intl; do
  if [[ "$line" == *"ReferenceError: $symbol is not defined"* ]]; then
    printf 'Unavailable migration runtime binding: %s\n' "$symbol"
    exit 0
  fi
done
echo "Unclassified migration error; raw details retained privately on the deployment host."
