# Roadmap

Referência de design: [docs/prds/01-smarthouse-lan-lamp-control.md](docs/prds/01-smarthouse-lan-lamp-control.md)

Legenda: `[ ]` pendente · `[x]` concluído

## Etapa 1: Design no Paper
Mobile-first, tema escuro por padrão e claro opcional, pt-BR. Validação sua no Paper antes de qualquer código de front.

- [x] Home: lista de cômodos com botão de cômodo e lâmpadas
- [x] Controle da lâmpada: toggle Branco | Cor, brilho e temperatura em 5 degraus cada e roda de cores HSV
- [x] Editor de YAML: texto cru, "Validar e sincronizar", erros com linha e coluna, painel de lâmpadas não atribuídas
- [x] Estados: lâmpada offline, YAML inválido, carregando
- [x] Onboarding: importação via Tuya Cloud e cadastro manual
- [x] Versão desktop derivada do mobile
- [x] Aprovação final do design

## Contexto para a próxima sessão
Estado em 2026-12-23: Etapa 1 (design) aprovada. As etapas 2.1 a 2.4 (backend) e a Etapa 3 (frontend, milestones 5 e 6) estão concluídas e mergeadas; os milestones 1 a 6 estão fechados. O FastAPI serve o build do front (`make build-frontend`). A Etapa 2.5 (MQTT, opcional) ainda não tem milestone. O onboarding no front (milestone 6, #44) tem boas-vindas, importação pela Tuya Cloud com tela de resultado e cadastro manual; o gate de `GET /api/onboarding/status` leva à Home ao terminar. A importação já foi testada com lâmpadas reais (12 importadas). Na Etapa 4, o smoke test com lâmpadas reais, a unit do `systemd`, o guia de instalação e o README estão feitos: a v1 está completa. A seguir, a Etapa 2.5 (MQTT, opcional) ou os acompanhamentos abaixo, na ordem que o dono preferir. Atenção: `local_key`, SQLite e comandos a lâmpadas reais seguem na faixa "sem desfazer" do AGENTS.md.

**Estado do backend (o que já existe em `backend/src/smarthouse/`)**
- `drivers/`: protocolo `Driver` assíncrono, modelos normalizados (`LampCommand`, `LampState`, degraus de brilho e de temperatura), `FakeDriver` (estado em memória, `fail_next`, `hang_next`, `device_ids()`) e `ResilientDriver` (decorador: timeout de 3 s e 1 retry só para timeout; o segundo timeout vira `DeviceOfflineError`). Regras extras de comando no ADR-09.
- `drivers/tinytuya_driver.py` e `drivers/tuya_dps.py`: `TinyTuyaDriver` sobre `tinytuya`, com dois pontos de troca (`ClientFactory`, `Scanner`) para os testes.
  - Escalas: lâmpadas tipo A/C usam brilho 25–255; tipo B usa 10–1000. O que a lâmpada reporta vai para o degrau mais próximo. Comando com `color_temp` põe a lâmpada em branco. Kelvin por degrau: 2700/3000/4000/5000/6500. `LampState.supports_color` vem do perfil (A/B sim, C não); a lâmpada nunca lida desde o boot reporta `false` (#62).
  - Chamadas bloqueantes: no máximo uma chamada por lâmpada, e um comando que estourou o timeout nunca é enviado atrasado. O socket tem timeout de 0,4 s por leitura, com pior caso de 2,5 s.
  - Descoberta: varredura a cada 60 s, limitada a 8 s, com `start()`/`aclose()`; `request_scan()` adianta a próxima quando uma lâmpada é cadastrada ou importada. O IP e a versão encontrados são salvos no banco e servem de fallback após um reinício.
- `devices/`: `DeviceRepository` em `data/smarthouse.db` (modo 600, `user_version=3`; um banco das versões 1 e 2 migra sozinho). Remover é uma exclusão lógica (`deleted_at`, ADR-12). A `local_key` é cifrada com Fernet e uma chave mestra em `data/master.key` (600, criada no primeiro dispositivo ou ao lembrar as credenciais). `verify()` confere a chave mestra, e a chave em texto puro só sai por `local_key_for_driver()`.
- `onboarding/`: interface `CloudClient` com o adaptador `TinyTuyaCloudClient`. Só importa lâmpadas; cada descartado vem com o motivo. Chamada à nuvem numa thread própria, com timeout de 20 s e uma por vez; a que nunca volta perde a vaga depois de 60 s (no máximo 3 abandonadas). `tuya_logging.py` silencia o log do `tinytuya`, que em DEBUG vaza segredos.
- `config/`: schema Pydantic, validação de consistência com linha e coluna (ADR-10), `ConfigStore` (escrita atômica, backup `config.yaml.bak`, lock em processo, `create` sem sobrescrever) e `validate_config`. `config/initial.py` gera o YAML inicial (cômodo "Casa", ids em slug).
- `state/`: `StateStore` (cache em memória, valores desejados mantidos com a lâmpada apagada, listeners), `CommandService` (lock por dispositivo, tarefa protegida contra cancelamento, releitura depois de falha genérica, sondagem de lâmpada offline) e `Reconnector` (tarefa do lifespan; backoff de 1 s a 30 s por lâmpada offline).
- `events.py` e `api/events.py`: `EventBus` com fila limitada por cliente (cliente lento recebe `resync` e é desconectado) e ponte store → SSE.
- API sob `/api`:
  - Config e controle: `GET/POST validate/PUT /config`, `GET /state`, `POST /lamps/{id}/command`, `POST /rooms/{id}/command`, `POST /groups/{id}/command`, `GET /events`.
  - Onboarding: `GET /onboarding/status`, `POST /onboarding/import` (resposta com `imported`, `updated`, `skipped` e `initial_config`; reimportar troca a chave que mudou na nuvem), `POST /onboarding/import/saved`, `GET` e `DELETE /onboarding/credentials` (credenciais lembradas, ADR-17), `POST /onboarding/config` (tenta de novo só o YAML inicial), `POST /devices` (201) e `DELETE /devices/{id}` (204).
  - Códigos: todo 422 usa o formato `ConfigReport` (ADR-11). 404 sem config, 409 offline ou id duplicado, 502 falha do driver ou da nuvem, 503 sem store, repositório ou cliente da nuvem, ou com a chave mestra do disco inutilizável (conferida antes de cadastrar ou importar).
- `create_app(driver, config_store, known_devices)`, com opções só por palavra-chave: SSE, timeout, reconexão, `device_repository`, `cloud_client`, `lifecycle` e `request_scan`.
- CLI:
  - `python -m smarthouse` monta o repositório, o `TinyTuyaDriver` e o cliente da nuvem. Chama `verify()` antes do uvicorn; erro de chave mestra sai com código 1 e uma linha no stderr.
  - `--fake` sobe as lâmpadas de demonstração, sem repositório.
  - Ctrl+C encerra em até 3 s.
- `make check` (ruff, mypy strict, pytest; 644 testes) é o comando de verificação.

**Pendências do backend**
- O `ConfigStore` e o `StateStore` assumem um processo só: um worker do uvicorn e uma instância por app.
- Sem replay no SSE: o cliente rebusca `GET /api/state` ao (re)conectar.
- Custos conhecidos:
  - A ponte SSE lê e interpreta a config a cada mudança de estado enquanto há cliente conectado; dá para cachear até `config.reloaded`.
  - O lock por dispositivo pode ficar preso até 6 s (12 s com a releitura) depois de uma falha.
  - A pasta de dados é `backend/data`, de onde quer que o app rode, e aparece no terminal ao iniciar; a unit do `systemd` usa um caminho absoluto.
- Os agentes `reviewer` e `designer` ficam em `.agents/agents/`; o `designer` é o gate de design da Etapa 3 (arquivo do Paper: "Smarthouse").

**Design (Paper, arquivo "Smarthouse")**
- Páginas: Mobile (telas 390x844), Desktop (1440x900), Componentes (biblioteca), Widgets (iOS/macOS, futuro) e Experimentos (shaders nos sliders, só exploração; ver abaixo).
- Tema escuro "mineral", fontes Inter e JetBrains Mono. Ícones: Lucide, ver ADR-08 em `docs/decisions.md`. A UI inteira é em pt-BR.
- Componentes principais: PowerButton, BrightnessSlider, TemperatureSlider, ModeToggle, RoomSection, GroupCard, LightButton, LightSheet, MixedHint, Button, TextField, ChoiceCard e os três RoomWidget.

**Decisões de produto já tomadas (fonte: PRD, seções 5 e 6)**
- Brilho em 5 degraus (1 Noturna, 25 Repouso, 50 Ambiente, 75 Leitura, 100 Atividade); 0 é lâmpada apagada (`power:false`, mantém o último degrau).
- Temperatura em 5 degraus (0 Quente, 25 Acolhedora, 50 Neutra, 75 Fresca, 100 Fria). Os nomes existem só no front; a API troca números e responde 422 para os outros. O Kelvin de cada degrau fica a cargo do Driver.
- No modo cor, o slider de brilho usa o matiz e a saturação escolhidos, mas com luminosidade (HSL) limitada a 60%–75%, para continuar legível sobre o fundo escuro com qualquer cor. A roda e a bolinha de preview mostram a cor real. O front real precisa da mesma conversão.
- Com a lâmpada apagada, os sliders continuam editáveis (esmaecidos). O backend guarda os valores desejados e envia energia, brilho e temperatura juntos ao acender.

**Experimento de shaders (página Experimentos, decisão adiada)**
- Testamos MeshGradient, Warp e GrainGradient como preenchimento animado do slider. MeshGradient foi o favorito, Warp o segundo, e GrainGradient ficou ruim. Para a temperatura, o degradê linear simples funcionou melhor.
- O design aprovado não usa shader. Retomar quando o front evoluir. No front real o efeito exigiria WebGL ou CSS animado (uma dependência ou custo extra a aprovar).

**Pendências em aberto**
- O PRD (seção 9) ainda não cita os widgets.
- Tokens `--color-brightness-*` do Paper estão sem uso e não há ferramenta para apagá-los.
- `lucide-react` e qualquer outra dependência exigem aprovação explícita (AGENTS.md).

## Etapa 2: Backend
Python, FastAPI e `uv`, com pytest.

### 2.1 Fundação
- [x] Monorepo (`backend/`, `frontend/`) e projeto `uv`
- [x] Configuração via `.env`
- [x] Interface `Driver` e `FakeDriver` (estado em memória e falhas simuladas)
- [x] Modo `--fake`

### 2.2 Configuração YAML
- [x] Schema Pydantic (`rooms`, `lamps`, `id` em slug, `device`)
- [x] Regras de consistência (device desconhecido, lâmpada duplicada, ids únicos)
- [x] Leitura, escrita atômica e backup da última versão válida
- [x] `GET /config`, `POST /config/validate` (com linha e coluna) e `PUT /config`

### 2.3 Estado e controle
- [x] Estado em cache e modelo normalizado (brilho em degraus de 0 (apagada), 1, 25, 50, 75 e 100, temperatura em degraus de 0, 25, 50, 75 e 100, cor em HSV)
- [x] `GET /state`
- [x] `POST /lamps/{id}/command` e `POST /rooms/{id}/command` (semântica do botão de cômodo)
- [x] `GET /events` (SSE: `lamp.updated`, `lamp.online`, `config.reloaded`)
- [x] Resiliência: timeout de 3 s com 1 retry, reconexão com backoff de 1 s a 30 s

### 2.4 Driver real e onboarding
- [x] `TinyTuyaDriver`: descoberta por broadcast (re-descoberta a cada 60 s), conexão e conversão para a escala Tuya (v1 e v2)
- [x] SQLite com `local_key` criptografada e chave mestra local (permissão 600)
- [x] Importação via Tuya Cloud (credenciais não persistidas por padrão; "Lembrar credenciais" é opcional, ADR-17) e cadastro manual
- [x] `GET /onboarding/status`, `POST /onboarding/import` e `POST /devices`
- [x] Geração do YAML inicial (cômodo "Casa" com todas as lâmpadas importadas)

### 2.5 MQTT opcional
- [ ] Publicação de `smarthouse/<lamp_id>/state` (retain) e escuta de `.../set`
- [ ] `smarthouse/status` com Last Will, prefixo configurável
- [ ] `docs/mqtt.md` com `docker-compose` e `mosquitto.conf`

## Etapa 3: Frontend
React, Vite e shadcn, fiel ao design aprovado, consumindo a API do backend em `--fake`. Testes com Vitest.

- [x] Projeto base, tema escuro e claro, cliente da API e SSE
- [x] Home com cômodos e lâmpadas
- [x] Controle da lâmpada com debounce, atualização otimista e rollback com toast
- [x] Editor de YAML com validação, sync e painel de lâmpadas não atribuídas
- [x] Estados de offline, erro e carregamento
- [x] Onboarding
- [x] Build servido pelo FastAPI

O milestone 5 foi fechado em 2026-12-20. O onboarding veio no milestone 6 (#44), fechado em 2026-12-21. Acompanhamentos: #65 (nomes das lâmpadas não atribuídas), #69 (teste instável) e #72 (scroll da Home).
Acompanhamentos do onboarding: #83 (foco no primeiro campo inválido), #84 (botões lado a lado no desktop do resultado) e #85 (dois textos raros do resultado). O #86 (tailwind-merge com os tamanhos do tema) está resolvido. O #82 (navegador oferece salvar a local key e o Secret) foi aceito como está: o contorno do PR #110 não funcionou no Safari e foi desfeito.

## Etapa 4: Integração e entrega da v1
- [x] Smoke test manual com lâmpadas reais (liga/desliga, brilho, temperatura, cor, offline, reconexão)
  - Feito pelo dono com lâmpadas reais; todos os testes passaram (informado em 2026-12-23).
- [x] Unit do `systemd` ([deploy/smarthouse.service](deploy/smarthouse.service)) e instruções de instalação ([docs/install.md](docs/install.md))
  - Os dados ficam em `/var/lib/smarthouse` (`SMARTHOUSE_DATA_DIR` absoluto na unit).
  - Conferir na primeira instalação: o serviço num `systemd` real e a descoberta das lâmpadas com as restrições da unit.
  - Banco corrompido ou `data/` sem permissão saem com código 1 e uma linha no stderr, como o erro de chave mestra.
- [x] README do projeto
  - Backup de `data/master.key` junto com `data/smarthouse.db`: sem a chave, as `local_key` ficam irrecuperáveis. Recuperação: apagar o banco e reimportar pela Tuya Cloud.

## Grupos de lâmpadas
Referência: [docs/prds/02-lamp-groups.md](docs/prds/02-lamp-groups.md) (ADR-13 a ADR-16).

- [x] PRD e decisões de arquitetura
- [x] Design no Paper
- [x] Backend: `groups` no YAML e no `GET /state`, `POST /groups/{id}/command`, `last_color` e grupo de exemplo no `--fake`
- [x] Frontend: estado do grupo, cartão, nova Home e sheet "Luz"
- [ ] Smoke test manual com lâmpadas reais

## Lâmpadas só com brilho (#89)
Lâmpada de filamento "vintage" (categoria Tuya `dsd`): só liga/desliga e brilho.

- [x] Importação, `supports_color_temp` na API e cartão "Só brilho"
- [x] Importar de novo pela tela de configuração, para trazer a lâmpada a uma casa já configurada
- [ ] Conferir na lâmpada real, pelo dono: DPs (provavelmente 20, 21 e 22, tipo B) e escala do brilho (provavelmente 10–1000). Na LAN ela usa o protocolo 3.3.

## Login, Docker e app para Mac
Referência: [docs/prds/03-auth-and-mac-app.md](docs/prds/03-auth-and-mac-app.md).

- [ ] Aprovação do PRD e registro das decisões
- [ ] Login com Pocket ID no backend e no site
- [ ] Imagem Docker e exemplo com Traefik
- [ ] App para Mac em `.dmg`

## Fora da v1
- **Futuro:** widgets de iOS e macOS para ligar e apagar um cômodo com um toque (pequeno, médio e tela de bloqueio). Exige um app nativo em Swift (WidgetKit e App Intents, iOS 17 e macOS 14 ou mais novos) e acesso do app à API na rede local. O backend já cobre isso com `POST /rooms/{id}/command`. Design de referência na página "Widgets" do Paper.
- **Depois:** outros dispositivos (tomadas, sensores), cenas, automações, agendamento, múltiplos usuários, Home Assistant Discovery e i18n
