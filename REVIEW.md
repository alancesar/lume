# Review guide

## What failure means here

- Leaking a `local_key`, `master.key`, `.env`, or Tuya Cloud Access ID/Secret into API responses, logs, exception text, `repr()`, or git (ADR-04, ADR-17).
- Sending commands to real lamps during automated tests, or coupling API/state/config code to `tinytuya` instead of the `Driver` protocol (ADR-01).
- Corrupting the YAML config or SQLite database (non-atomic writes, missing valid backup, unapproved schema changes — ADR-06, ADR-12, ADR-17).
- Weakening, skipping, or deleting existing tests or checks to make a run pass.

Any change that can cause one of these is always **blocking**.

## Evidence

Every claim about behavior cites `file:line` and a reachable path. Drop any finding that does not hold on re-reading the code. If a bug is an instance of a pattern, list the other instances so they are fixed together.

## Check these when they change

- **`backend/src/smarthouse/devices/`, `onboarding/`, `drivers/tinytuya_driver.py`, `tuya_logging.py`:** `tinytuya` logging stays at `WARNING`; no secret enters logs, `repr`, or HTTP errors; SQLite schema changes match an approved ADR.
- **`backend/src/smarthouse/config/`, `api/`:** atomic YAML writes preserve the last valid backup (ADR-06); `/api` 422 errors return `ConfigReport` (ADR-11); `LampCommand` and group command invariants hold (ADR-09, ADR-14).
- **`frontend/src/`:** visual changes went through `@designer`; colors use design tokens (except HSV wheel hues and pointer white border); UI copy is pt-BR with step names rather than raw brightness/color-temp numbers; Tailwind class merging (`cn`) does not drop font-size utilities.
- **Harness files (`.claude/`, `.agents/`, `.github/`, `scripts/check.sh`, `Makefile`, `AGENTS.md`, `REVIEW.md`):** always report what changed about checks, permissions, or agent rules.

## Skip

Lockfiles (`backend/uv.lock`, `frontend/package-lock.json`), build output (`frontend/dist/`), and formatting, lint, or type issues already enforced by `./scripts/check.sh`.

## Severity

- **blocking:** can cause any failure above, breaks an API/caller contract, loses user data, or weakens a test/check.
- **important:** a real defect on a reachable path, an unproven `done_when` item, or an oversized/mixed commit without `Size-exception:`.
- **suggestion:** clarity or maintainability improvement. Report **five at most**.

## Do not

- Suggest speculative hardening for unreachable code paths.
- Re-review unchanged code on a follow-up round; check only what changed since the last round.
