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

# Issue search addresses the current project, not an analysis. Read only if the
# project still points to this run before and after the query.
[[ "$failed" == *"new_violations:"* ]] || exit 0
project_key=$(jq -er '.task.componentKey | strings' <<<"$task" 2>/dev/null) \
  || unavailable "the scan did not return a project key for issue lookup."
[[ "$project_key" =~ ^[A-Za-z0-9_.:-]{1,200}$ ]] \
  || unavailable "the project key was not safe to use for issue lookup."

latest_analysis() {
  local response latest
  # The scanner credential may have access to CE task state but not analysis history.
  if response=$(api "ce/component?component=$project_key") &&
    latest=$(jq -er '.current | select(.status == "SUCCESS") | .analysisId | strings' <<<"$response" 2>/dev/null); then
    printf '%s\n' "$latest"
    return
  fi
  response=$(api "project_analyses/search?project=$project_key&ps=1") || return 1
  jq -er '.analyses[0].key | strings' <<<"$response" 2>/dev/null
}

before=$(latest_analysis) || before=''
if [[ -n "$before" && "$before" != "$analysis_id" ]]; then
  unavailable "the project already has a newer scan; not attributing its issues to this one."
fi
issues=$(api "issues/search?components=$project_key&inNewCodePeriod=true&resolved=false&ps=100") \
  || unavailable "the scanner credential could not list new-code issues."
after=$(latest_analysis) || after=''
if [[ -n "$after" && "$after" != "$analysis_id" ]]; then
  unavailable "the project changed while looking up issues."
fi
if [[ "$before" != "$analysis_id" || "$after" != "$analysis_id" ]]; then
  printf '%s\n' 'Issue locations are from the project, not independently verified against this analysis.'
fi
locations=$(jq -er '
  [.issues[] |
    (.component // "" | sub("^[^:]+:"; "")) as $file |
    (.rule // "") as $rule |
    select($file | test("\\Asrc/[A-Za-z0-9_./-]+\\z")) |
    select($rule | test("\\A[A-Za-z0-9_.:-]+\\z")) |
    "\($file):\(.line // 0 | if type == "number" then . else 0 end) \($rule)"
  ] | unique | if length > 0 then join("\n") else empty end
' <<<"$issues" 2>/dev/null) || unavailable "the issue lookup returned no printable locations."
printf 'New Sonar issue locations (path:line rule):\n%s\n' "$locations"
