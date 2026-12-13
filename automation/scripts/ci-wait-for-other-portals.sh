#!/usr/bin/env bash
# Lockout jobs lock QA accounts on purpose (~15 min), so they must run only after EVERY portal worker has finished all its other jobs.
# The four portal workflows are separate runs of the same commit; this job (named "lockout / ...") waits until each OTHER portal run of
# this commit has either finished or reached its own lockout job. A lockout job only starts once the rest of its portal's jobs are
# done (needs-chain), so "its lockout job has started" means "that portal is finished with everything else". No deadlock: every
# waiting lockout counts as started. A portal that was not started for this commit (single manual group) is not waited for.
# Needs: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA. Gives up after MAX_WAIT_MIN (default 420) and then proceeds.
set -uo pipefail
max=$(( ${MAX_WAIT_MIN:-420} * 60 )); start=$(date +%s)
paths='^\.github/workflows/qa-(base-site|donor-portal|admin-portal|org-portal)\.yml'
while :; do
  pending=()
  runs=$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs?head_sha=${GITHUB_SHA}&per_page=50" \
    --jq ".workflow_runs[] | select(.id != ${GITHUB_RUN_ID}) | select(.path | test(\"${paths}\")) | select(.status != \"completed\") | .id" 2>/dev/null || true)
  for id in $runs; do
    started=$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${id}/jobs?per_page=100" \
      --jq '[.jobs[] | select(.name | startswith("lockout")) | select(.status == "in_progress" or .status == "completed")] | length' 2>/dev/null || echo 0)
    [ "${started:-0}" -ge 1 ] || pending+=("$id")
  done
  if [ ${#pending[@]} -eq 0 ]; then echo "All other portal workers are done with their non-lockout jobs: starting the lockout checks."; exit 0; fi
  if [ $(( $(date +%s) - start )) -ge "$max" ]; then echo "::warning::Gave up waiting for portal runs ${pending[*]} after ${MAX_WAIT_MIN:-420} min; starting the lockout checks anyway."; exit 0; fi
  echo "Waiting for portal runs still busy with other jobs: ${pending[*]} ($(( ($(date +%s) - start) / 60 )) min so far)"
  sleep 60
done
