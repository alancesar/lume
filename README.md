# Smarthouse

Controle de lâmpadas Tuya pela rede local, sem nuvem no dia a dia. A interface só tem botões: cômodos, lâmpadas, brilho e temperatura em degraus com nome, e cor nas lâmpadas que suportam. A UI é em pt-BR.

Um processo só serve a API (`/api`) e a interface (`/`). As lâmpadas são comandadas pela LAN com [`tinytuya`](https://github.com/jasonacox/tinytuya). A nuvem da Tuya só aparece uma vez, no onboarding, para buscar as `local_key`.

> Em desenvolvimento. Backend e frontend funcionam. O onboarding pela interface e o teste com lâmpadas reais ainda estão por vir; veja o [ROADMAP](ROADMAP.md).

## Requisitos

- Python 3.12+ com [`uv`](https://docs.astral.sh/uv/)
- Node.js com `npm`
- Lâmpadas Tuya na mesma rede (para o modo real)

## Começando

Sem lâmpadas, com lâmpadas de demonstração:

```sh
cd frontend && npm ci && cd ..
make build-frontend
cd backend && uv run python -m smarthouse --fake
```

Abra http://127.0.0.1:8000. A documentação interativa da API fica em http://127.0.0.1:8000/docs.

Para desenvolver o frontend com recarga automática, veja [`frontend/README.md`](frontend/README.md).

## Modo real

```sh
cd backend && uv run python -m smarthouse
```

- As lâmpadas começam offline e aparecem depois da primeira varredura da rede.
- Até o onboarding, a API responde 404 para o estado e o config. Por enquanto o onboarding é feito pela API: `POST /api/onboarding/import` com `access_id`, `secret` e `region` de um projeto na Tuya IoT Platform. A tela de onboarding vem no milestone 6.
- Os cômodos e as lâmpadas de cada um ficam em `data/config.yaml`, editável na tela de configuração.

Para deixar rodando num servidor Linux com `systemd`, veja [`docs/install.md`](docs/install.md).

### Configuração

Variáveis de ambiente, ou um `.env` em `backend/`:

| Variável | Padrão | Para quê |
|---|---|---|
| `SMARTHOUSE_HOST` | `0.0.0.0` | Endereço do servidor |
| `SMARTHOUSE_PORT` | `8000` | Porta |
| `SMARTHOUSE_DATA_DIR` | `data` | Banco, chave mestra e config; relativo ao diretório atual |
| `SMARTHOUSE_FRONTEND_DIST` | `frontend/dist` do repositório | Build servido em `/` |

### Backup

`data/` guarda `smarthouse.db`, com as `local_key` cifradas, e `master.key`, a chave que as decifra. **Faça backup dos dois juntos.** Sem a `master.key` as `local_key` não têm como ser recuperadas. Nesse caso, apague o banco e reimporte pela Tuya Cloud. Nunca publique nenhum dos dois.

## Desenvolvimento

```sh
make check   # lint, tipos, testes e build do backend e do frontend
make fmt     # formata os dois
```

`make check` não roda `npm ci`; rode-o em `frontend/` depois de mudar o `package-lock.json`.

| Caminho | Conteúdo |
|---|---|
| `backend/` | FastAPI, drivers (`FakeDriver`, `TinyTuyaDriver`), config YAML, estado e SSE, onboarding |
| `frontend/` | React, Vite, TypeScript, Tailwind e shadcn; testes com Vitest |
| `docs/prds/` | PRD 01: escopo, API e formato do YAML |
| `docs/decisions.md` | Decisões de arquitetura |
| `docs/install.md`, `deploy/` | Instalação em servidor e unit do `systemd` |
| `ROADMAP.md` | Etapas e progresso |

Regras de trabalho para agentes de IA ficam em [`AGENTS.md`](AGENTS.md).
