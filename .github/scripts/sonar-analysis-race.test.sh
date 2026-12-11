#!/usr/bin/env bash
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/sonar-analysis-race.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
mkdir bin .scannerwork
printf '%s\n' 'ceTaskId=test-task-42' 'serverUrl=https://untrusted.invalid' > .scannerwork/report-task.txt
cat > bin/curl <<'MOCK'
#!/usr/bin/env bash
[[ "${!#}" == 'https://sonar.example.invalid/api/ce/task?id=test-task-42' ]] || exit 23
case "${SCENARIO:-}" in
  race)
    printf '%s\n' '{"task":{"status":"FAILED","errorMessage":"Validation of project failed:\n  o Date of analysis cannot be older than the date of the last known analysis on this project. Value: \"2026-12-06T21:41:17-0600\"."}}' ;;
  other)
    printf '%s\n' '{"task":{"status":"FAILED","errorMessage":"Unrecoverable indexation failure"}}' ;;
  gate)
    printf '%s\n' '{"task":{"status":"SUCCESS","analysisId":"test-analysis-42"}}' ;;
  unreachable) exit 22 ;;
  *) exit 24 ;;
esac
MOCK
chmod +x bin/curl
export PATH="$tmp/bin:$PATH"
export SONAR_HOST_URL=https://sonar.example.invalid SONAR_TOKEN=not-a-real-key GITHUB_OUTPUT="$tmp/output"

# check <scenario> <expected retry value> <expected message fragment>
check() {
  : > "$GITHUB_OUTPUT"
  local message
  message=$(SCENARIO=$1 bash "$script")
  [[ "$(cat "$GITHUB_OUTPUT")" == "retry=$2" ]] || { printf 'FAIL %s: output %s\n' "$1" "$(cat "$GITHUB_OUTPUT")"; exit 1; }
  [[ "$message" == *"$3"* ]] || { printf 'FAIL %s: message %s\n' "$1" "$message"; exit 1; }
}

check race true 'Retrying once with a fresh analysis date.'
check other false 'did not fail because of a newer concurrent analysis.'
check gate false 'did not fail because of a newer concurrent analysis.'
check unreachable false 'the scan task could not be read.'
SONAR_TOKEN='' check race false 'HTTPS or scanner authentication is unavailable.'
SONAR_HOST_URL=http://sonar.example.invalid check race false 'HTTPS or scanner authentication is unavailable.'
printf '%s\n' 'ceTaskId=invalid/target' > .scannerwork/report-task.txt
check race false 'the scan task ID is missing or invalid.'
rm .scannerwork/report-task.txt
check race false 'the scanner did not write analysis metadata.'
printf '%s\n' '8 Sonar analysis-race cases passed'
