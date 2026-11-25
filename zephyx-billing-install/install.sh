#!/usr/bin/env bash
set -eu
patchfile=$(cd "$(dirname "$0")" && pwd)/billing.patch
cd "${1:-$PWD}"
test -f artifacts/api-server/src/routes/index.ts
tmpgit=$(mktemp -d)
trap 'rm -rf "$tmpgit"' EXIT
git init --bare -q "$tmpgit"
apply() { git --git-dir="$tmpgit" --work-tree="$PWD" apply "$@"; }
if apply -R --check "$patchfile" 2>/dev/null; then echo 'Billing already installed.'; exit 0; fi
apply --check "$patchfile"
apply "$patchfile"
echo 'Billing code installed.'
