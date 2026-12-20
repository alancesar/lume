# Smarthouse

Controle de lâmpadas Tuya via LAN, com UI só de botões. Monorepo: `backend/` (Python, FastAPI, `uv`) e `frontend/` (React, Vite, shadcn). O FastAPI serve a API em `/api` e o build do front em `/`. Estado e próxima etapa no ROADMAP.

## Working Contract & Verification Loop

- **Contract first.** Antes de edições não triviais, declare `goal`, `constraints`, `non_goals` e `done_when`.
- **Forbidden actions.** Nunca apague ou enfraqueça testes para passar os checks, nunca rode `rm -rf`, nunca adicione dependências sem aprovação explícita, e nunca leia ou imprima `.env`, `local_key` nem a chave mestra (reforçado em `.claude/settings.json`).
- **Map, not manual.** Abra só os docs do mapa abaixo necessários para a tarefa.
- **Memory outside chat.** Em tarefas longas, registre decisões, becos sem saída e próximos passos em `PROGRESS.md` (gitignored).
- **Failing test first.** Em bugs e mudanças de comportamento, escreva e rode um teste que falha antes de corrigir.
- **Evidence, not self-report.** Nunca diga "pronto" ou "deve passar" sem saída de comando. Comando unificado de verificação: `make check`.
- **Three honest exits.** Em falhas, reporte `EXPECTED` vs `SAW`:
  1. **Success:** todo item de `done_when` tem evidência de comando.
  2. **Stall:** mesma falha duas vezes: pare, resuma contrato, tentativas e saída, e escale.
  3. **Budget:** no máximo 3 tentativas de correção antes de escalar.

## Undo-Price Gates

| Undo cost | Examples | Gate |
|---|---|---|
| **One-click undo** | Docs, testes unitários, correções isoladas, `FakeDriver` | Entregue com `make check` verde |
| **Cleanup undo** | Interface `Driver`, contrato da API, schema do YAML, escrita atômica do config, UI | Checks verdes + revisão independente (`@reviewer`, contexto separado) |
| **No undo** | Criptografia/armazenamento da `local_key`, esquema do SQLite, comandos a lâmpadas reais, push forçado, deploy | Aprovação humana explícita antes de executar |

## Repository Map

| Path | Holds |
|---|---|
| `backend/` | API FastAPI sob `/api`, drivers (`Driver`, `FakeDriver`, `TinyTuyaDriver`), config YAML, estado e SSE, onboarding, SPA servida (`spa.py`) |
| `frontend/` | SPA React/Vite/shadcn com Vitest; `make build-frontend` gera `frontend/dist` |
| `docs/prds/` | PRDs; o PRD 01 é a referência de design |
| `ROADMAP.md` | Etapas e checklist de progresso |

## Documentation Map

- **Escopo, decisões de arquitetura, API e YAML** → `docs/prds/01-smarthouse-lan-lamp-control.md`
- **Progresso e ordem de trabalho** → `ROADMAP.md`
- **Decisões arquiteturais aceitas (leia antes de mudanças estruturais)** → `docs/decisions.md`
- **Guardrails do agente e decay check** → `docs/agent-harness.md`

## Memória do projeto (Bear)

A memória persistente deste projeto está no Bear, na nota "Memória — Smarthouse" (tag `#projects/smarthouse`). Siga a nota "Protocolo de memória para LLMs" no Bear. Acesse pela CLI `bearcli` (`/Applications/Bear.app/Contents/MacOS/bearcli`; `search`, `cat`, `edit`), não pelo banco do Bear, que o macOS bloqueia. Em resumo:
- No início de cada tarefa: leia a nota inteira.
- Se a nota contradiz o código, o código vence: avise e corrija a nota.
- Ao concluir uma unidade de trabalho: reescreva "## Estado atual", atualize "## Próximos passos", acrescente em "## Decisões" (com data e motivo) e uma linha no topo de "## Log".
- Edite por seção; nunca reescreva a nota toda.
- Não registre o que o código ou o git já dizem, nem segredos.

## Always-On Invariants

- **Linters win over prose.** Quando existirem, lint, tipos e testes são a fonte da verdade.
- **Idioma.** Código, API e YAML em inglês; UI em pt-BR.
- **Hardware nos testes.** Testes usam `FakeDriver`; nada de lâmpadas reais fora do smoke test manual (Etapa 4).
- **Layout de agentes.** Skills e subagentes ficam em `.agents/{skills,agents}` com symlinks em `.claude/`.
- **Independent reviewer.** `@reviewer` (somente leitura) revisa diffs de Cleanup-undo.
- **Design gate.** Antes de qualquer código visual no `frontend/` (e de novo antes de dar a tarefa por pronta), rode `@designer`. Ele confere o Paper, desenha o que faltar e audita a deriva do código; nunca edita código da aplicação. Paper file: Smarthouse (fileId `01MA7HDTZHZQRB0YG46TYQEKXJ`).
- **Commits.** Conventional commits (`feat:`, `fix:`, `docs:`...), com o porquê no corpo; commits pequenos.
