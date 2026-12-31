<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/icon-rounded.png">
    <img src="docs/brand/icon-light-rounded.png" alt="" width="128" height="128">
  </picture>
</p>

<h1 align="center">Lume</h1>

<p align="center">
  <b>Suas lâmpadas Tuya, sem sair de casa.</b><br>
  Acenda, ajuste o brilho e mude a cor pela rede local, em uma página no celular ou no computador.<br>
  A nuvem da Tuya só entra na hora de importar as lâmpadas.
</p>

<p align="center">
  <a href="https://github.com/alancesar/lume/actions/workflows/check.yml"><img alt="Verificação" src="https://github.com/alancesar/lume/actions/workflows/check.yml/badge.svg?branch=main"></a>
  <img alt="Python 3.12 ou mais recente" src="https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-003B57?logo=sqlite&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black">
  <img alt="Tailwind CSS 4" src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white">
  <a href="LICENSE"><img alt="Licença MIT" src="https://img.shields.io/badge/licen%C3%A7a-MIT-E3A857"></a>
</p>

<p align="center">
  <a href="#telas">Telas</a> ·
  <a href="#o-que-ele-faz">O que ele faz</a> ·
  <a href="#começar">Começar</a> ·
  <a href="#seus-dados">Seus dados</a> ·
  <a href="#por-dentro">Por dentro</a> ·
  <a href="#desenvolvimento">Desenvolvimento</a>
</p>

> O Lume é um projeto independente, sem vínculo com a Tuya.

> [!WARNING]
> O Lume não tem login: quem alcança a porta controla as lâmpadas. Use só na rede local e não exponha a porta à internet.

## Telas

![Casa: os cômodos com um cartão por lâmpada ou grupo, cada um com brilho, cor e botão de ligar](docs/screens/casa.png)

| Cor | Configuração |
|---|---|
| ![Painel de luz de uma lâmpada, com brilho e roda de cores](docs/screens/cor.png) | ![Editor de YAML com a linha do erro marcada e a lista de lâmpadas não atribuídas](docs/screens/configuracao.png) |
| **Primeiro uso** | **No celular** |
| ![Boas-vindas: importar da Tuya Cloud ou cadastrar manualmente](docs/screens/primeiro-uso.png) | ![Três telas no celular: a casa com um grupo aberto, a temperatura do branco e a cor](docs/screens/celular.png) |

<sub>Os cômodos e as lâmpadas das imagens são inventados.</sub>

## O que ele faz

- **Fala direto com as lâmpadas**, pela rede local, com [`tinytuya`](https://github.com/jasonacox/tinytuya).
- **Só tem o essencial**: ligar, brilho em degraus com nome, temperatura do branco e cor, conforme o que cada lâmpada suporta.
- **Junta lâmpadas em grupos**, para controlar como uma só luz.
- **Mostra o estado ao vivo**: mudou em um aparelho, aparece nos outros. Lâmpada offline é avisada e volta sozinha.
- **Guarda os cômodos em um arquivo YAML**, que você edita na própria página, com os erros marcados na linha.
- **Protege as chaves**: a `local_key` de cada lâmpada fica cifrada no banco.

## Começar

### Requisitos

- Git e make
- [uv](https://docs.astral.sh/uv/) (ele baixa o Python, se faltar)
- [Node.js](https://nodejs.org/) 24.15 ou mais recente
- Lâmpadas Tuya na mesma rede, só para o uso real

A verificação automática roda no Ubuntu, e o desenvolvimento é feito no macOS. O Windows não foi testado.

### Instalar

```sh
git clone https://github.com/alancesar/lume.git
cd lume
(cd frontend && npm ci)
```

### Experimentar sem lâmpadas

```sh
make start ARGS=--fake
```

Abra <http://127.0.0.1:8000>. As lâmpadas são de demonstração, e nada é enviado às lâmpadas reais. Os cômodos ficam em `config.fake.yaml`; se já existir um `config.yaml`, ele é usado no lugar, com as suas lâmpadas offline.

### Usar com as suas lâmpadas

```sh
make start
```

O comando compila a página e inicia o app. Se a página não mudou, `make run` só inicia. Ctrl+C encerra.

Abra <http://127.0.0.1:8000>. Na primeira vez, há dois caminhos:

- **Importar da Tuya Cloud:** pede o Access ID, o Access Secret e a região de um projeto na [Tuya IoT Platform](https://iot.tuya.com). Se a lista vier vazia, confira a região: contas brasileiras costumam ficar em `us`.
- **Cadastrar manualmente:** para quem já tem o ID e a `local_key` de cada lâmpada.

Uma lâmpada nova começa offline e aparece depois da varredura da rede. O endereço fica salvo para as próximas vezes.

Para trazer lâmpadas novas, ou uma chave que mudou, use **Importar da Tuya Cloud** na Configuração. As novas entram em "Não atribuídas", e o seu arquivo de cômodos não é alterado.

Para deixar rodando em um servidor Linux com `systemd`, siga [docs/install.md](docs/install.md).

### Cômodos e grupos

Ficam em `config.yaml`, editável na Configuração:

```yaml
rooms:
  - id: sala
    name: Sala
    icon: sofa
    lamps:
      - id: teto-1
        name: Plafon da janela
        device: ID_DA_LAMPADA_1
      - id: teto-2
        name: Plafon da porta
        device: ID_DA_LAMPADA_2
    groups:
      - id: teto
        name: Teto
        lamps: [teto-1, teto-2]
```

O formato completo dos grupos está no [PRD 02](docs/prds/02-lamp-groups.md#4-schema-do-yaml).

### Configuração

Variáveis de ambiente, ou um `.env` em `backend/`:

| Variável | Padrão | Para quê |
|---|---|---|
| `LUME_HOST` | `0.0.0.0` | Endereço do servidor; `127.0.0.1` aceita só este computador |
| `LUME_PORT` | `8000` | Porta |
| `LUME_DATA_DIR` | `backend/data` do repositório | Banco, chave mestra e cômodos; um caminho relativo parte de `backend/` |
| `LUME_FRONTEND_DIST` | `frontend/dist` do repositório | Página compilada, servida em `/` |
| `LUME_LOG_LEVEL` | `info` | Nível de log (`debug`, `info`, `warning`, `error`) |

## Seus dados

Tudo fica em `backend/data`, que o Git ignora. O app mostra a pasta em uso ao iniciar.

| Arquivo | O que tem |
|---|---|
| `lume.db` | As lâmpadas, com a `local_key` cifrada |
| `master.key` | A chave que decifra o banco |
| `config.yaml` | Os cômodos e os grupos |

As credenciais da Tuya Cloud só são salvas, cifradas, se você marcar "Lembrar credenciais". Nesse caso, quem copiar a pasta inteira também terá acesso ao seu projeto na Tuya.

Remover uma lâmpada não apaga a `local_key` dela: a linha fica no banco, cifrada, para a lâmpada poder voltar.

> [!CAUTION]
> `git clean -fdx` e apagar a pasta do projeto apagam os seus dados. Nunca publique o `lume.db` nem a `master.key`.

### Backup

Encerre o app e copie **a pasta inteira**, guardando a cópia como uma senha:

```sh
cp -R backend/data ~/lume-backup-$(date +%F-%H%M)
```

Sem a `master.key`, as `local_key` não têm como ser recuperadas. Nesse caso, encerre o app, apague o `lume.db`, inicie de novo e importe pela Tuya Cloud.

## Por dentro

```mermaid
flowchart LR
    CLOUD["Tuya Cloud<br>só na importação"] -. "IDs e chaves" .-> API
    subgraph LAN["Sua rede local"]
        WEB["Página<br>React"] <-->|"HTTP e eventos ao vivo"| API["API<br>FastAPI"]
        API <--> DB[("SQLite<br>chaves cifradas")]
        API <--> YAML["config.yaml<br>cômodos e grupos"]
        API <-->|tinytuya| LAMPS["Lâmpadas"]
    end
```

Um processo só serve a página (`/`) e a API (`/api`). A documentação interativa da API fica em `/docs`.

| Caminho | O que tem |
|---|---|
| [`backend/`](backend) | API, controle das lâmpadas, estado, importação e banco |
| [`frontend/`](frontend) | Página: React, Vite, Tailwind CSS e shadcn/ui |
| [`deploy/`](deploy) | Serviço do `systemd` |
| [`docs/`](docs) | Instalação, decisões, especificações, ícones e telas |

## Desenvolvimento

```sh
make check   # lint, tipos, testes e build do backend e do frontend
make fmt     # formata os dois
```

Os testes usam lâmpadas falsas. Depois de mudar o `package-lock.json`, rode `npm ci` em `frontend/`. Para a página com recarga automática, veja [frontend/README.md](frontend/README.md).

| Documento | Conteúdo |
|---|---|
| [ROADMAP.md](ROADMAP.md) | Etapas e progresso |
| [docs/prds/](docs/prds) | Especificações: escopo, API e formato do YAML |
| [docs/decisions.md](docs/decisions.md) | Decisões de arquitetura e seus motivos |
| [AGENTS.md](AGENTS.md) | Regras de trabalho para agentes de IA |

## Licença

[MIT](LICENSE): você pode usar, modificar e distribuir, mantendo o aviso de autoria.
