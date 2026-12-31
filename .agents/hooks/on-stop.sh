#!/usr/bin/env sh
# Stop hook: block the agent from finishing while scripts/check.sh fails.
# exit 0 = may stop; exit 2 = blocked, stderr goes back to the agent.
set -u

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ] && [ -z "${CLAUDE_CODE_REMOTE_SESSION_ID:-}" ] && [ "${STOP_HOOK_LOCAL:-}" != "1" ]; then
  echo "on-stop: local session, skipped"
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-.}" || exit 2

MAX_TRIES=3
STATE_DIR="${TMPDIR:-/tmp}/claude-stop-hook"
mkdir -p "$STATE_DIR"
KEY=$(printf '%s' "$PWD" | cksum | cut -d' ' -f1)
COUNTER="$STATE_DIR/$KEY.tries"
LOG="$STATE_DIR/$KEY.log"

cat >/dev/null  # discard the hook's JSON input on stdin

if ./scripts/check.sh </dev/null >"$LOG" 2>&1; then
  rm -f "$COUNTER"
  echo "on-stop: checks passed"
  exit 0
fi

tries=$(( $(cat "$COUNTER" 2>/dev/null || echo 0) + 1 ))
if [ "$tries" -ge "$MAX_TRIES" ]; then
  rm -f "$COUNTER"
  printf '{"systemMessage":"scripts/check.sh still fails after %s attempts; stopping anyway. Re-run checks before merging."}\n' "$MAX_TRIES"
  exit 0
fi
echo "$tries" > "$COUNTER"

{
  printf 'scripts/check.sh failed (attempt %s of %s). Last lines:\n\n' "$tries" "$MAX_TRIES"
  tail -n 80 "$LOG" | cut -c1-300
  printf '\nFix the cause and run ./scripts/check.sh again. If you believe the check itself is wrong, do not change or work around it: say what is blocking and stop.\n'
} >&2
echo "on-stop: checks failed, sent back to the agent"
exit 2
