#!/usr/bin/env bash
# Formats the edited file with the project's Prettier. Never fails the edit.
file="$(jq -r '.tool_input.file_path // empty')"
case "$file" in
  *.ts|*.tsx|*.js|*.mjs|*.json|*.md|*.css|*.html|*.yml|*.yaml)
    cd "$CLAUDE_PROJECT_DIR" && pnpm exec prettier --write --log-level=silent "$file" >/dev/null 2>&1 ;;
esac
exit 0
