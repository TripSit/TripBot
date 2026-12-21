#!/usr/bin/env bash
# Decide whether a failed Sonar scan only lost the analysis-date race (TripSit/TripBot#1638).
# Sonar rejects a report whose analysis date is older than one that another job already
# submitted for the project. A fresh scan then succeeds, so the workflow retries once.
# Writes retry=true or retry=false to $GITHUB_OUTPUT and always exits 0.
set -u

report_file=.scannerwork/report-task.txt
host=${SONAR_HOST_URL:-}
token=${SONAR_TOKEN:-}
output=${GITHUB_OUTPUT:-/dev/null}
identifier='^[A-Za-z0-9_-]{1,128}$'
race='Date of analysis cannot be older than the date of the last known analysis'

decide() {
  printf 'retry=%s\n' "$1" >>"$output"
  printf '%s\n' "$2"
  exit 0
}

[[ -r "$report_file" ]] || decide false 'Not retrying: the scanner did not write analysis metadata.'
[[ "$host" == https://* && -n "$token" ]] || decide false 'Not retrying: HTTPS or scanner authentication is unavailable.'

task_id=$(sed -n 's/^ceTaskId=//p' "$report_file")
[[ "$task_id" =~ $identifier ]] || decide false 'Not retrying: the scan task ID is missing or invalid.'

# Use the configured origin only. Do not follow redirects or print response bodies.
task=$(curl --silent --fail --proto '=https' --connect-timeout 5 --max-time 15 \
  --header "Authorization: Bearer $token" --url "${host%/}/api/ce/task?id=$task_id") \
  || decide false 'Not retrying: the scan task could not be read.'

jq -e --arg race "$race" '.task | .status == "FAILED" and ((.errorMessage // "") | contains($race))' \
  <<<"$task" >/dev/null 2>&1 \
  || decide false 'Not retrying: the scan did not fail because of a newer concurrent analysis.'

decide true '::warning title=Sonar analysis race::Another job submitted a newer analysis of this project first, so Sonar rejected this one. Retrying once with a fresh analysis date.'
