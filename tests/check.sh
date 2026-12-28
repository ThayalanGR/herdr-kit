#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
for f in install.command bin/{awake,claude-usage,lid-awake,herdr-tab-title.sh}; do sh -n "$f"; done
for f in bin/hc-{visible,sweep} package.sh .github/scripts/release.sh tests/{smoke,upgrade,relight}-macos.sh; do bash -n "$f"; done
for f in mods/*/*.js; do node --input-type=module --check < "$f"; done
node --check site/app.js
python3 -m unittest discover -s tests
python3 -m unittest discover -s bridge/tests
if git grep -IlE '(/Users/[^/]+/|danger-full-access|@gmail\.com)' -- bin bridge templates skills mods; then
  echo "Remove machine-specific settings before packaging." >&2
  exit 1
fi
if git grep -IlE -- '--dangerously-(skip-permissions|bypass-approvals-and-sandbox)' bin bridge skills mods ':(exclude)bin/hc-sibling'; then
  echo "Keep permission flags in worker templates and the interactive sibling launcher." >&2
  exit 1
fi
