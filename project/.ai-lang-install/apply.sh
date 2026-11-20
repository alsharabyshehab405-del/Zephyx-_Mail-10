#!/usr/bin/env bash
set -euo pipefail
BASE="${HOME}/workspace"
PROJECT="${BASE}/project"
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PATCH="${HERE}/AI-PHISHING-LANGUAGE-ONLY.patch"
cd "$PROJECT"
test -f package.json || { echo "PROJECT NOT FOUND"; exit 1; }
command -v git >/dev/null || { echo "git command required"; exit 1; }
if ! git apply --check "$PATCH"; then
 echo "PATCH DID NOT MATCH: no changes applied. Do not overwrite existing code."; exit 1
fi
mkdir -p "$BASE/backups"
BACKUP="$BASE/backups/Zephyx-Before-Phishing-Locale-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -czf "$BACKUP" \
 artifacts/api-server/src/modules/security/ai-phishing.service.ts \
 artifacts/api-server/src/modules/security/threat-analysis-provider.ts \
 artifacts/novamail-web/src/components/email-detail.tsx \
 $(find artifacts/novamail-web/src/locales -name email.json -print)
echo "Backup: $BACKUP"
git apply "$PATCH"
node scripts/verify-ai-phishing-locale.mjs
echo "AI PHISHING LANGUAGE PATCH INSTALLED; now run Vitest and pnpm run build before publishing."
