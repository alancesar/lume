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
Estado em 2026-12-19: Etapa 1 (design) aprovada. Etapas 2.1 (fundação) e 2.2 (configuração YAML) concluídas e mergeadas; o repositório privado `alancesar/smarthouse` existe e os milestones 1 e 2 estão fechados. O próximo passo é a Etapa 2.3 (estado e controle), que ainda não tem milestone nem issues no GitHub.

**Estado do backend (o que já existe em `backend/src/smarthouse/`)**
- `drivers/`: protocolo `Driver` assíncrono, modelos normalizados (`LampCommand`, `LampState`, degraus de brilho e de temperatura) e `FakeDriver` (estado em memória, `fail_next`, `device_ids()`). Regras extras de comando no ADR-09.
- `config/`: schema Pydantic, validação de consistência com linha e coluna (ADR-10: o mesmo `device` não pode aparecer mais de uma vez), `ConfigStore` (escrita atômica, backup `config.yaml.bak`, lock em processo) e `validate_config`, que nunca levanta por conteúdo.
- `api/config.py`: `GET`, `POST /validate` e `PUT /api/config`. Corpo limitado a 64 KiB em bytes; todo erro sob `/api/config*` usa o formato `{valid, issues, unassigned}`.
- `create_app(driver, config_store, known_devices)` e `python -m smarthouse --fake` (lâmpadas de demonstração, uma offline). `make check` (ruff, mypy strict, pytest) é o comando de verificação.

**Para a Etapa 2.3**
- Os dispositivos conhecidos entram por um provedor (`known_devices`), não pelo `Driver`; os ids reais virão do SQLite na 2.4.
- O `ConfigStore` assume um processo só: um worker do uvicorn e uma instância por app.
- `GET /api/config` responde 404 quando o arquivo não existe; o YAML inicial só nasce no onboarding (2.4).
- `GET /api/events` (SSE) emite `lamp.updated`, `lamp.online` e, após um `PUT /api/config` válido, `config.reloaded`. Sem replay: o cliente rebusca `GET /api/state` ao (re)conectar.
- Os agentes `reviewer` e `designer` ficam em `.agents/agents/`; o `designer` é o gate de design da Etapa 3 (arquivo do Paper: "Smarthouse").

**Design (Paper, arquivo "Smarthouse")**
- Páginas: Mobile (telas 390x844), Desktop (1440x900), Componentes (biblioteca), Widgets (iOS/macOS, futuro) e Experimentos (shaders nos sliders, só exploração; ver abaixo).
- Tema escuro "mineral", fontes Inter e JetBrains Mono. Ícones: Lucide, ver ADR-08 em `docs/decisions.md`. A UI inteira é em pt-BR.
- Componentes principais: PowerButton, BrightnessSlider, TemperatureSlider, ModeToggle, LampRow, RoomSection, Button, TextField, ChoiceCard e os três RoomWidget.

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
- Não desenhados: toast de falha com rollback, estados de carregamento do controle e a tela "apagada" no desktop.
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
- [ ] Estado em cache e modelo normalizado (brilho em degraus de 0 (apagada), 1, 25, 50, 75 e 100, temperatura em degraus de 0, 25, 50, 75 e 100, cor em HSV)
- [ ] `GET /state`
- [ ] `POST /lamps/{id}/command` e `POST /rooms/{id}/command` (semântica do botão de cômodo)
- [x] `GET /events` (SSE: `lamp.updated`, `lamp.online`, `config.reloaded`)
- [ ] Resiliência: timeout de 3 s com 1 retry, reconexão com backoff de 1 s a 30 s

### 2.4 Driver real e onboarding
- [ ] `TinyTuyaDriver`: descoberta por broadcast (re-descoberta a cada 60 s), conexão e conversão para a escala Tuya (v1 e v2)
- [ ] SQLite com `local_key` criptografada e chave mestra local (permissão 600)
- [ ] Importação via Tuya Cloud (credenciais não persistidas) e cadastro manual
- [ ] `GET /onboarding/status`, `POST /onboarding/import` e `POST /devices`
- [ ] Geração do YAML inicial (cômodo "Casa" com todas as lâmpadas importadas)

### 2.5 MQTT opcional
- [ ] Publicação de `smarthouse/<lamp_id>/state` (retain) e escuta de `.../set`
- [ ] `smarthouse/status` com Last Will, prefixo configurável
- [ ] `docs/mqtt.md` com `docker-compose` e `mosquitto.conf`

## Etapa 3: Frontend
React, Vite e shadcn, fiel ao design aprovado, consumindo a API do backend em `--fake`. Testes com Vitest.

- [ ] Projeto base, tema escuro e claro, cliente da API e SSE
- [ ] Home com cômodos e lâmpadas
- [ ] Controle da lâmpada com debounce, atualização otimista e rollback com toast
- [ ] Editor de YAML com validação, sync e painel de lâmpadas não atribuídas
- [ ] Estados de offline, erro e carregamento
- [ ] Onboarding
- [ ] Build servido pelo FastAPI

## Etapa 4: Integração e entrega da v1
- [ ] Smoke test manual com lâmpadas reais (liga/desliga, brilho, temperatura, cor, offline, reconexão)
- [ ] Unit do `systemd` e instruções de instalação
- [ ] README do projeto

## Fora da v1
- **v2:** autenticação OIDC com o Pocket ID
- **Fase 2:** Docker
- **Futuro:** widgets de iOS e macOS para ligar e apagar um cômodo com um toque (pequeno, médio e tela de bloqueio). Exige um app nativo em Swift (WidgetKit e App Intents, iOS 17 e macOS 14 ou mais novos) e acesso do app à API na rede local. O backend já cobre isso com `POST /rooms/{id}/command`. Design de referência na página "Widgets" do Paper.
- **Depois:** outros dispositivos (tomadas, sensores), cenas, automações, agendamento, múltiplos usuários, Home Assistant Discovery e i18n
