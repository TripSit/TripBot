#!/usr/bin/env bash
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/report-sonar-gate.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
mkdir bin .scannerwork
printf '%s\n' 'ceTaskId=test-task-42' 'serverUrl=https://untrusted.invalid' > .scannerwork/report-task.txt
cat > bin/curl <<'MOCK'
#!/usr/bin/env bash
case "${!#}" in
  https://sonar.example.invalid/api/ce/task\?id=test-task-42)
    printf '%s\n' '{"task":{"status":"SUCCESS","analysisId":"test-analysis-42"}}' ;;
  https://sonar.example.invalid/api/qualitygates/project_status\?analysisId=test-analysis-42)
    if [[ "${SCENARIO:-}" == unreachable ]]; then exit 22; fi
    printf '%s\n' '{"projectStatus":{"status":"ERROR","conditions":[{"metricKey":"new_coverage","status":"ERROR","actualValue":"71.2","comparator":"LT","errorThreshold":"80"},{"metricKey":"new_bugs","status":"OK","actualValue":"0"},{"metricKey":"invalid key","status":"ERROR"}]}}' ;;
  *) exit 23 ;;
esac
MOCK
chmod +x bin/curl
export PATH="$tmp/bin:$PATH"
export SONAR_HOST_URL=https://sonar.example.invalid SONAR_TOKEN=not-a-real-key
output=$(bash "$script")
[[ "$output" == $'Failed Sonar quality gate conditions:\nnew_coverage: actual 71.2; fails if LT 80' ]]
output=$(SCENARIO=unreachable bash "$script")
[[ "$output" == 'Sonar gate details unavailable: the exact analysis quality gate could not be read.' ]]
printf '%s\n' 'ceTaskId=invalid/target' > .scannerwork/report-task.txt
output=$(bash "$script")
[[ "$output" == 'Sonar gate details unavailable: the scan task ID is missing or invalid.' ]]
rm .scannerwork/report-task.txt
output=$(bash "$script")
[[ "$output" == 'Sonar gate details unavailable: the scanner did not write analysis metadata.' ]]
printf '%s\n' '4 Sonar diagnostics cases passed'
