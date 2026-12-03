#!/usr/bin/env bash
# Report only the failed conditions for this scan, never the server's latest scan.
set -u

report_file=.scannerwork/report-task.txt
host=${SONAR_HOST_URL:-}
token=${SONAR_TOKEN:-}
identifier='^[A-Za-z0-9_-]{1,128}$'

unavailable() {
  printf '%s\n' "Sonar gate details unavailable: $1"
  exit 0
}

[[ -r "$report_file" ]] || unavailable "the scanner did not write analysis metadata."
[[ "$host" == https://* && -n "$token" ]] || unavailable "HTTPS or scanner authentication is unavailable."

api() {
  # Use the configured origin only. Do not follow redirects or print response bodies on failure.
  curl --silent --fail --proto '=https' --connect-timeout 5 --max-time 15 \
    --header "Authorization: Bearer $token" --url "${host%/}/api/$1"
}

task_id=$(sed -n 's/^ceTaskId=//p' "$report_file")
[[ "$task_id" =~ $identifier ]] || unavailable "the scan task ID is missing or invalid."

task=$(api "ce/task?id=$task_id") || unavailable "the scan task could not be read."
analysis_id=$(jq -er '.task | select(.status == "SUCCESS") | .analysisId | strings' <<<"$task" 2>/dev/null) \
  || unavailable "the scan did not produce a completed analysis."
[[ "$analysis_id" =~ $identifier ]] || unavailable "the analysis ID is missing or invalid."

gate=$(api "qualitygates/project_status?analysisId=$analysis_id") \
  || unavailable "the exact analysis quality gate could not be read."
failed=$(jq -er '
  .projectStatus | select(.status == "ERROR") | [.conditions[] |
    select(.status == "ERROR") |
    select(.metricKey | type == "string" and test("\\A[A-Za-z0-9_.-]+\\z")) |
    [.metricKey, (.actualValue // "-"), (.comparator // "-"), (.errorThreshold // "-")] |
    map(tostring | if test("\\A[A-Za-z0-9_.+%-]+\\z") then . else "-" end) |
    "\(.[0]): actual \(.[1]); fails if \(.[2]) \(.[3])"
  ] | if length > 0 then join("\n") else empty end
' <<<"$gate" 2>/dev/null) || unavailable "no failed conditions were reported for this analysis."

printf 'Failed Sonar quality gate conditions:\n%s\n' "$failed"
