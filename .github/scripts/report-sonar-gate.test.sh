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
    printf '%s\n' '{"task":{"status":"SUCCESS","analysisId":"test-analysis-42","componentKey":"TEST_project"}}' ;;
  https://sonar.example.invalid/api/qualitygates/project_status\?analysisId=test-analysis-42)
    if [[ "${SCENARIO:-}" == unreachable ]]; then exit 22; fi
    if [[ "${SCENARIO:-}" == issues || "${SCENARIO:-}" == stale || "${SCENARIO:-}" == unverified ]]; then
      printf '%s\n' '{"projectStatus":{"status":"ERROR","conditions":[{"metricKey":"new_violations","status":"ERROR","actualValue":"2","comparator":"GT","errorThreshold":"0"}]}}'
      exit 0
    fi
    printf '%s\n' '{"projectStatus":{"status":"ERROR","conditions":[{"metricKey":"new_coverage","status":"ERROR","actualValue":"71.2","comparator":"LT","errorThreshold":"80"},{"metricKey":"new_bugs","status":"OK","actualValue":"0"},{"metricKey":"invalid key","status":"ERROR"}]}}' ;;
  https://sonar.example.invalid/api/project_analyses/search\?project=TEST_project\&ps=1)
    if [[ "${SCENARIO:-}" == unverified ]]; then exit 22; fi
    if [[ "${SCENARIO:-}" == stale ]]; then
      printf '%s\n' '{"analyses":[{"key":"another-analysis"}]}'
    else
      printf '%s\n' '{"analyses":[{"key":"test-analysis-42"}]}'
    fi ;;
  https://sonar.example.invalid/api/issues/search\?components=TEST_project\&inNewCodePeriod=true\&resolved=false\&ps=100)
    printf '%s\n' '{"issues":[{"component":"TEST_project:src/example.ts","line":42,"rule":"typescript:S1234","message":"exclude me"},{"component":"TEST_project:src/invalid\npath.ts","line":2,"rule":"typescript:S1234"}]}' ;;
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
output=$(SCENARIO=issues bash "$script")
[[ "$output" == *$'New Sonar issue locations (path:line rule):\nsrc/example.ts:42 typescript:S1234' ]]
output=$(SCENARIO=stale bash "$script")
[[ "$output" == *"the project already has a newer scan"* ]]
output=$(SCENARIO=unverified bash "$script")
[[ "$output" == *"not independently verified against this analysis."* ]]
[[ "$output" == *"src/example.ts:42 typescript:S1234" ]]
printf '%s\n' 'ceTaskId=invalid/target' > .scannerwork/report-task.txt
output=$(bash "$script")
[[ "$output" == 'Sonar gate details unavailable: the scan task ID is missing or invalid.' ]]
rm .scannerwork/report-task.txt
output=$(bash "$script")
[[ "$output" == 'Sonar gate details unavailable: the scanner did not write analysis metadata.' ]]
printf '%s\n' '7 Sonar diagnostics cases passed'
