#!/usr/bin/env sh
# Unified repository check. Used by developers, agents, the Stop hook, and CI.
# Usage: scripts/check.sh [--fast]
set -u
cd "$(dirname "$0")/.." || exit 1

FAST=0
if [ "${1:-}" = "--fast" ]; then
  FAST=1
elif [ -n "${1:-}" ]; then
  printf 'ERROR: unknown argument: %s (usage: scripts/check.sh [--fast])\n' "$1" >&2
  exit 1
fi

LOG_DIR="${TMPDIR:-/tmp}/smarthouse-check-logs"
mkdir -p "$LOG_DIR"
failed=""

in_dir() {
  dir=$1
  shift
  (cd "$dir" && "$@")
}

run() {
  name=$1
  shift
  if "$@" >"$LOG_DIR/$name.log" 2>&1; then
    printf 'OK: %s\n' "$name"
  else
    printf 'ERROR: %s failed (log: %s)\n' "$name" "$LOG_DIR/$name.log"
    tail -n 20 "$LOG_DIR/$name.log" | sed 's/^/  /'
    failed="$failed $name"
  fi
}

need() {
  if command -v "$1" >/dev/null 2>&1; then
    return 0
  fi
  printf 'ERROR: %s not installed\n' "$1"
  failed="$failed missing:$1"
  return 1
}

if need uv; then
  run backend-lint      in_dir backend uv run ruff check .
  run backend-format    in_dir backend uv run ruff format --check .
  run backend-typecheck in_dir backend uv run mypy
  run backend-test      in_dir backend uv run pytest
fi

if need npm; then
  if [ ! -d frontend/node_modules ]; then
    run frontend-install in_dir frontend npm ci
  fi
  run frontend-lint      in_dir frontend npm run lint
  run frontend-typecheck in_dir frontend npm run typecheck
  run frontend-test      in_dir frontend npm test -- --run
  if [ "$FAST" -eq 0 ]; then
    run frontend-build   in_dir frontend npm run build
  fi
fi

if [ -n "$failed" ]; then
  printf 'FAIL:%s\n' "$failed"
  exit 1
fi

if [ "$FAST" -eq 1 ]; then
  printf 'NOTE: --fast skipped frontend-build\n'
fi
printf 'PASS\n'
