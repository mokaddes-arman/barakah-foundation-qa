#!/usr/bin/env bash
# Fallback storage for CI reports when the Actions artifact quota is exhausted ("Failed to CreateArtifact: Artifact storage
# quota has been hit"). Git storage is not subject to that quota, so the reports go to the branch `qa-report-parts`.
#
#   ci-report-branch.sh push <srcDir> <name>   copy <srcDir> (no traces/zips/videos) to <branch>:run-$RUN/<name> and push
#   ci-report-branch.sh pull <name> <destDir>  copy <branch>:run-$RUN/<name> into <destDir>/<name>
#
# Needs: GITHUB_TOKEN (contents: write for push), GITHUB_REPOSITORY, RUN (the run number).
set -euo pipefail
BRANCH=qa-report-parts
mode=${1:?push|pull}
url="https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
tmp=$(mktemp -d)

clone() {
  if git ls-remote --exit-code --heads "$url" "$BRANCH" >/dev/null 2>&1; then
    git clone -q --depth 1 --branch "$BRANCH" "$url" "$tmp"
  else
    git init -q -b "$BRANCH" "$tmp"
    git -C "$tmp" remote add origin "$url"
  fi
}

case "$mode" in
  push)
    src=${2:?srcDir}; name=${3:?name}
    for attempt in 1 2 3; do
      rm -rf "$tmp" && tmp=$(mktemp -d) && clone
      dest="$tmp/run-${RUN}/${name}"
      rm -rf "$dest" && mkdir -p "$dest"
      (cd "$src" && tar -c --exclude=artifacts --exclude=playwright-html --exclude='*.zip' --exclude='*.webm' .) | tar -x -C "$dest"
      git -C "$tmp" add -A
      git -C "$tmp" -c user.name=qa-ci -c user.email=qa-ci@users.noreply.github.com commit -q -m "QA report part ${name} (run ${RUN})" || { echo "nothing to commit"; exit 0; }
      if git -C "$tmp" push -q origin "HEAD:${BRANCH}"; then echo "Saved ${name} to branch ${BRANCH} (run-${RUN})"; exit 0; fi
      echo "push attempt $attempt failed; retrying"; sleep $((attempt * 5))
    done
    exit 1
    ;;
  pull)
    name=${2:?name}; dest=${3:?destDir}
    clone
    if [ -d "$tmp/run-${RUN}/${name}" ]; then
      mkdir -p "$dest/$name" && cp -R "$tmp/run-${RUN}/${name}/." "$dest/$name/"
      echo "Restored ${name} from branch ${BRANCH}"
    else
      echo "No fallback copy of ${name} for run ${RUN}"
    fi
    ;;
esac
