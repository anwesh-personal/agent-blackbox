#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEST_ROOT="${1:-$HOME/.agents/skills}"
SKILL_DEST="$DEST_ROOT/agent-blackbox"

mkdir -p "$SKILL_DEST/scripts"
cp "$REPO_ROOT/skills/agent-blackbox/SKILL.md" "$SKILL_DEST/SKILL.md"
cp "$REPO_ROOT/scripts/blackbox.mjs" "$SKILL_DEST/scripts/blackbox.mjs"
cp "$REPO_ROOT/scripts/render.mjs" "$SKILL_DEST/scripts/render.mjs"
cp "$REPO_ROOT/scripts/client-ui.js" "$SKILL_DEST/scripts/client-ui.js"
cp "$REPO_ROOT/scripts/serve.mjs" "$SKILL_DEST/scripts/serve.mjs"
chmod +x "$SKILL_DEST/scripts/blackbox.mjs" "$SKILL_DEST/scripts/serve.mjs"

echo "Installed agent-blackbox skill to: $SKILL_DEST"
