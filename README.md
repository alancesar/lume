# Lume

Controle de lâmpadas Tuya pela rede local, sem nuvem no dia a dia. A interface só tem botões: cômodos, lâmpadas, brilho em degraus com nome, e temperatura e cor nas lâmpadas que suportam. A UI é em pt-BR.

Um processo só serve a API (`/api`) e a interface (`/`). As lâmpadas são comandadas pela LAN com [`tinytuya`](https://github.com/jasonacox/tinytuya). A nuvem da Tuya só aparece uma vez, no onboarding, para buscar as `local_key`.

> A v1 está completa e testada com lâmpadas reais. O que vem depois está no [ROADMAP](ROADMAP.md).

**Limites da v1**

- Não tem login: quem alcança a porta controla as lâmpadas. Use só na rede local e não exponha a porta à internet.

## Requisitos

- Python 3.12+ com [`uv`](https://docs.astral.sh/uv/)
- Node.js com `npm`
- Lâmpadas Tuya na mesma rede (para o modo real)

## Começando

Sem lâmpadas, com lâmpadas de demonstração:

```sh
cd frontend && npm ci && cd ..
make start ARGS=--fake
```

Sem um `data/config.yaml`, o modo `--fake` usa cômodos de demonstração, com um grupo de lâmpadas, guardados em `data/config.fake.yaml`.

Abra http://127.0.0.1:8000. A documentação interativa da API fica em http://127.0.0.1:8000/docs.

Para desenvolver o frontend com recarga automática, veja [`frontend/README.md`](frontend/README.md).

## Modo real

```sh
cd frontend && npm ci && cd ..
make start
```

`make start` gera o build do frontend e inicia o app. Se o frontend não mudou, `make run` só inicia, com o último build.

Abra http://127.0.0.1:8000. Na primeira vez, a tela de boas-vindas oferece dois caminhos:

- **Importar da Tuya Cloud:** pede o Access ID, o Access Secret e a região de um projeto na [Tuya IoT Platform](https://iot.tuya.com). As credenciais só ficam salvas se você marcar "Lembrar credenciais"; aí o Access ID e o Secret são criptografados com a `master.key`, e dá para importar de novo sem digitar. Nesse caso, quem copiar a pasta `data/` inteira também terá acesso ao seu projeto na Tuya.
- **Cadastrar manualmente:** para quem já tem o ID e a `local_key` de cada lâmpada.

Ao iniciar, o terminal mostra a pasta de dados em uso (`lume: data folder: ...`). O padrão é `backend/data`, de onde quer que o comando rode; é a ela que `data/` se refere neste README.

Depois disso:

- Uma lâmpada nova começa offline e aparece depois da varredura da rede que o cadastro dispara. O endereço fica salvo para as próximas vezes.
- Para trazer lâmpadas novas, ou uma chave que mudou, use **Importar da Tuya Cloud** na tela de configuração. As lâmpadas novas entram em "Não atribuídas" e o `config.yaml` não é alterado.
- Os cômodos e as lâmpadas de cada um ficam em `data/config.yaml`, editável na tela de configuração. Lâmpadas que funcionam como uma só luz podem formar um grupo ([formato](docs/prds/02-lamp-groups.md#4-schema-do-yaml)); por enquanto só a API usa os grupos.

Para deixar rodando num servidor Linux com `systemd`, veja [`docs/install.md`](docs/install.md).

### Configuração

Variáveis de ambiente, ou um `.env` em `backend/`:

| Variável | Padrão | Para quê |
|---|---|---|
| `LUME_HOST` | `0.0.0.0` | Endereço do servidor |
| `LUME_PORT` | `8000` | Porta |
| `LUME_DATA_DIR` | `backend/data` do repositório | Banco, chave mestra e config; um caminho relativo parte de `backend/`, não do diretório atual |
| `LUME_FRONTEND_DIST` | `frontend/dist` do repositório | Build servido em `/` |
| `LUME_LOG_LEVEL` | `info` | Nível de log (`debug`, `info`, `warning`, `error`) |

### Backup

`data/` guarda `lume.db`, com as `local_key` cifradas (e as credenciais da Tuya Cloud, se você marcou "Lembrar credenciais"), e `master.key`, a chave que decifra tudo. **Faça backup dos dois juntos.** Sem a `master.key` as `local_key` não têm como ser recuperadas. Nesse caso, pare o app, apague o banco, inicie de novo e reimporte pela Tuya Cloud. Nunca publique nenhum dos dois.

Remover uma lâmpada não apaga a `local_key` dela: a linha fica no banco, cifrada, para a lâmpada poder voltar.

## Desenvolvimento

```sh
make start   # build do frontend e inicia o app
make run     # só inicia o app, com o último build
make check   # lint, tipos, testes e build do backend e do frontend
make fmt     # formata os dois
```

`make check` não roda `npm ci`; rode-o em `frontend/` depois de mudar o `package-lock.json`.

| Caminho | Conteúdo |
|---|---|
| `backend/` | FastAPI, drivers (`FakeDriver`, `TinyTuyaDriver`), config YAML, estado e SSE, onboarding |
| `frontend/` | React, Vite, TypeScript, Tailwind e shadcn; testes com Vitest |
| `docs/prds/` | PRD 01: escopo, API e formato do YAML; PRD 02: grupos de lâmpadas |
| `docs/decisions.md` | Decisões de arquitetura |
| `docs/install.md`, `deploy/` | Instalação em servidor e unit do `systemd` |
| `ROADMAP.md` | Etapas e progresso |

Regras de trabalho para agentes de IA ficam em [`AGENTS.md`](AGENTS.md).
