# Agent Harness Registry & Maintenance

Por que cada guardrail existe e como evitar apodrecimento do harness quando os modelos mudam.

## Guardrail Registry

| Guardrail | Layer | Where | Failure class prevented |
|---|---|---|---|
| `permissions.deny` | Harness (Wall) | `.claude/settings.json` | Ler/alterar `**/.env*`, `**/data/**` (incl. `backend/data/`), `**/*.key`, `**/*.pem`; `rm -rf`; force push; descarte de trabalho (`git reset --hard`, `clean`, `checkout --`, `restore`, `stash drop/clear`, `branch -D`); `gh pr merge`/release; editar arquivos que definem "pass" (`.claude/**`, `.agents/hooks/**`, `.github/**`, `scripts/check.sh`, `Makefile`, `REVIEW.md`) |
| `permissions.ask` | Harness / Graph (No-undo gate) | `.claude/settings.json` | Alterar manifestos de dependência (`pyproject.toml`, `uv.lock`, `package.json`, `package-lock.json`), instalar pacotes (`uv add`, `npm install`) ou abrir o SQLite direto (`sqlite3`) sem aprovação explícita |
| `docs/decisions.md` + `PROGRESS.md` + Bear | Harness (Memory) | `docs/decisions.md`, `.gitignore` | Reabrir decisões aceitas, perder becos sem saída entre sessões |
| `scripts/check.sh` + `make check` | Loop (Unified sensor) | `scripts/check.sh`, `Makefile` | "Deve passar" sem prova; divergência entre verificação local, Stop hook e CI |
| `ruff` `TID251` (fronteira `tinytuya`) | Loop (Boundary check) | `backend/pyproject.toml` | Rotas/estado/config/testes importarem `tinytuya`, `TinyTuyaDriver` ou `TinyTuyaCloudClient` fora dos adaptadores e de `__main__.py` (ADR-01, ADR-04) |
| `on-stop.sh` (`Stop` hook) | Loop (Stop gate) | `.agents/hooks/on-stop.sh` (symlink em `.claude/hooks/`) | Sessão remota/autônoma encerrar com `scripts/check.sh` falhando (`exit 2` com limite de 3 tentativas) |
| `reviewer` (`model: inherit`, sem `Edit`/`Write`) + `REVIEW.md` | Graph (L2 Judge) | `.agents/agents/reviewer.md`, `REVIEW.md` | Autoavaliação cega em diffs de Cleanup-undo, vazamento de segredos, testes enfraquecidos |
| `designer` (`model: inherit`, sem edição de código) | Graph (Design gate) | `.agents/agents/designer.md` | Deriva visual entre o Paper e `frontend/src/` ou estilos fora dos tokens |
| CI (`check.yml`) + `CODEOWNERS` | Graph (PR gate) | `.github/workflows/check.yml`, `.github/CODEOWNERS` | Merge com checks quebrados ou sem revisão do dono em harness, manifestos e caminhos No-undo (`devices/`, `onboarding/`, `tinytuya_driver.py`, `tuya_logging.py`) |
| Undo-Price Gates | Graph | `AGENTS.md` | Mesmo gate para typo e para armazenamento de segredos ou schema do SQLite |

## Filing Lessons in the Right Layer

- Não conseguiu ver ou rodar algo → corrija o **harness** (ferramenta, mapa de docs, wall, `PROGRESS.md`).
- Disse "pronto" sem prova ou repetiu o mesmo erro → corrija o **loop** (teste falhando primeiro, `scripts/check.sh`, linter de fronteira, `on-stop.sh`).
- Autoavaliou mudança de alto impacto → corrija o **graph** (`reviewer`, `REVIEW.md`, undo-price gate, CI/CODEOWNERS).

## Decay Check (em upgrades de modelo)

1. Para cada regra/subagente acima, pergunte qual falha motivou e se ainda é necessária.
2. Desative as dúvidas numa branch de teste e rode tarefas representativas.
3. Igual ou melhor sem a regra: apague. Pior: mantenha e atualize a justificativa. Mantenha permanentes os checks determinísticos baratos (`deny`, `scripts/check.sh`, `TID251`, tipos, CI).
