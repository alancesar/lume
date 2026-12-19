# Agent Harness Registry & Maintenance

Por que cada guardrail existe e como evitar apodrecimento do harness quando os modelos mudam.

## Guardrail Registry

| Guardrail | Layer | Where | Failure class prevented |
|---|---|---|---|
| `permissions.deny` | Harness (Wall) | `.claude/settings.json` | Ler/alterar `.env`, `data/`, chave mestra; `rm -rf`; force push |
| `permissions.ask` | Harness / Graph (No-undo gate) | `.claude/settings.json` | Dependências sem aprovação (`pyproject.toml`, `package.json`, lockfiles), `git reset --hard` |
| `reviewer` (`model: inherit`, sem `Edit`/`Write`) | Graph (L2 Judge) | `.agents/agents/reviewer.md` (symlink em `.claude/agents/`) | Autoavaliação cega em diffs de Cleanup-undo, testes enfraquecidos |
| `docs/decisions.md` + `PROGRESS.md` local | Harness (Memory) | `docs/decisions.md`, `.gitignore` | Reabrir decisões aceitas, perder becos sem saída |
| Undo-Price Gates | Graph | `AGENTS.md` | Mesmo gate para typo e para armazenamento de segredos |

## Pendente (depende da stack, Etapa 2.1)

- `make check`: `ruff`, `mypy`/`pyright`, `pytest` (backend); `tsc`, lint, `vitest` (frontend).
- `import-linter`: rotas só dependem da interface `Driver`, nunca de `TinyTuyaDriver`. Mostrar o vermelho antes de dar como pronto.
- CI no GitHub Actions rodando `make check`.

## Filing Lessons in the Right Layer

- Não conseguiu ver ou rodar algo → corrija o **harness** (ferramenta, mapa de docs, wall, `PROGRESS.md`).
- Disse "pronto" sem prova ou repetiu o mesmo erro → corrija o **loop** (teste falhando primeiro, `make check`, linter de fronteira).
- Autoavaliou mudança de alto impacto → corrija o **graph** (reviewer, undo-price gate).

## Decay Check (em upgrades de modelo)

1. Para cada regra/subagente acima, pergunte qual falha motivou e se ainda é necessária.
2. Desative as dúvidas numa branch de teste e rode tarefas representativas.
3. Igual ou melhor sem a regra: apague. Pior: mantenha e atualize a justificativa. Mantenha permanentes os checks determinísticos baratos (`deny`, linters de fronteira, tipos).
