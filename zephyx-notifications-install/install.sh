#!/usr/bin/env bash
set -eu
files=$(cd "$(dirname "$0")" && pwd)
project=$(cd "${1:-$PWD}" && pwd)
cd "$project"
test -f artifacts/novamail-web/src/pages/inbox.tsx || { echo "Run from the Zephyx project folder."; exit 1; }
scratch_git=$(mktemp -d)
trap 'rm -rf "$scratch_git"' EXIT
git init -q --bare "$scratch_git"
apply() { git --git-dir="$scratch_git" --work-tree="$project" apply "$@"; }
if apply --reverse --check "$files/features.patch" 2>/dev/null; then
  echo "Notification features already installed."; exit 0
fi
if apply --check "$files/features.patch" 2>/dev/null; then
  apply "$files/features.patch"
else
  apply --check "$files/combined.patch"
  apply "$files/combined.patch"
fi
echo "Notification update applied."
