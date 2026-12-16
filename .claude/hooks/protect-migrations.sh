#!/usr/bin/env bash
# Blocks edits to migration files that are already committed (migrations are immutable).
set -euo pipefail
file="$(jq -r '.tool_input.file_path // empty')"
[ -z "$file" ] && exit 0
case "$file" in
  */apps/api/src/migrations/*)
    cd "$CLAUDE_PROJECT_DIR"
    rel="${file#"$CLAUDE_PROJECT_DIR"/}"
    if git cat-file -e "HEAD:$rel" 2>/dev/null; then
      echo "Blocked: $rel is a committed migration and is immutable. Create a new migration instead." >&2
      exit 2
    fi ;;
esac
exit 0
