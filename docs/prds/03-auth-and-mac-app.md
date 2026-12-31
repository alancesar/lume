# PRD 03: Login com Pocket ID e app para Mac

Status: proposta, aguardando aprovação do dono (seção 10)

Complementa o [PRD 01](01-smarthouse-lan-lamp-control.md) e o [PRD 02](02-lamp-groups.md). O que não é citado aqui continua como está lá.

## 1. Objetivo
Controlar as lâmpadas por um app nativo no Mac, com o servidor num homelab e acesso só para quem entra pelo Pocket ID. O site atual passa a exigir o mesmo login.

São três entregas, nesta ordem, cada uma útil sozinha:

1. **Login** no servidor e no site.
2. **Docker**, para rodar no homelab atrás do Traefik com HTTPS.
3. **App para Mac**, em SwiftUI, distribuído em `.dmg`.

**Pronto quando:** o dono abre o app no Mac, em casa ou pela VPN, entra com a passkey e muda uma lâmpada; e nem o app, nem o site, nem uma chamada direta à API controlam nada sem login.

## 2. O que já foi decidido
Pelo dono, em 2026-12-28:

- Login com Pocket ID, via OIDC, também no site.
- Servidor num homelab acessível por VPN, em Docker, numa rede do Traefik com HTTPS.
- O app só controla lâmpadas, com o mínimo de configuração. Editor de YAML, importação da Tuya e onboarding ficam só no site.
- Começar pelo macOS, num `.dmg`. iPhone e iPad vêm depois.
- Componentes da Apple, com Liquid Glass, mantendo o nosso design system.

## 3. Login

### Como funciona

| Cliente | Como entra | O que envia à API |
|---|---|---|
| Site | O backend conduz o login com o Pocket ID e abre uma sessão | Cookie `HttpOnly`, `Secure`, `SameSite=Lax` |
| App | Abre a página do Pocket ID numa janela de login do sistema, com PKCE | `Authorization: Bearer` com o access token do Pocket ID |

**Por que o site usa cookie, e não tokens no navegador.** O `EventSource`, que recebe as mudanças em tempo real, não permite enviar o cabeçalho `Authorization`. Com o cookie ele continua funcionando, e nenhum token fica ao alcance do JavaScript. É também o que o PRD 01 (seção 9) previa.

**Sessão do site.** Fica na memória do backend e dura 7 dias. Reiniciar o servidor encerra as sessões, e o site pede o login de novo. Em troca, não há mudança no SQLite nem segredo novo no disco.

**Token do app.** O backend confere a assinatura pelas chaves públicas do Pocket ID, o emissor, a validade, o tipo (`at+jwt`) e se o token foi emitido para o app (`aud`). Os algoritmos aceitos são uma lista fixa, só de assinatura assimétrica. O app pede `offline_access` e renova o token sozinho. Pelos [padrões do Pocket ID](https://github.com/pocket-id/website/blob/main/src/content/docs/docs/guides/scopes-and-claims.md), o access token dura 60 minutos, e o login só expira depois de 30 dias sem uso.

### Quem pode o quê
- Quem entra é decidido no Pocket ID, restringindo os dois clientes a um grupo. O backend não guarda usuários.
- **O site** acessa a API inteira.
- **O app** acessa só `GET /state`, `GET /events` e os comandos de lâmpada, grupo e cômodo. O resto responde 403. Um token vazado do app não lê nem altera a configuração.
- Tirar alguém do grupo não derruba na hora quem já entrou: o app perde o acesso em até 60 minutos, e o site, em até 7 dias ou ao reiniciar o servidor.

### API

| Rota | Pública | Função |
|---|---|---|
| `GET /api/health` | Sim | Como hoje |
| `GET /api/auth/config` | Sim | Modo de login, emissor e id do cliente do app. É o que permite ao app pedir só o endereço do servidor |
| `GET /api/auth/login` | Sim | Leva ao Pocket ID |
| `GET /api/auth/callback` | Sim | Volta do Pocket ID, valida e cria a sessão |
| `GET /api/auth/session` | Não | Quem está logado |
| `POST /api/auth/logout` | Não | Encerra a sessão deste app, não a do Pocket ID |

- Toda outra rota sob `/api` exige login e responde **401** sem ele. A regra vale para o prefixo inteiro, com a lista de exceções acima: uma rota nova já nasce protegida.
- Os arquivos do site continuam públicos, porque a tela de login faz parte deles. `/docs`, `/redoc` e `/openapi.json` são desligados quando o login está ligado.
- Com cookie, toda chamada que altera algo confere também o cabeçalho `Origin`. Isso fecha o risco registrado no ADR-17, de outra página aberta no navegador disparar uma reimportação.
- O `GET /events` é encerrado quando a sessão ou o token que o abriu expira, ou no logout. O cliente reconecta com a credencial nova.

### Configuração

| Variável | Exemplo |
|---|---|
| `SMARTHOUSE_AUTH` | `off` ou `oidc` |
| `SMARTHOUSE_PUBLIC_URL` | `https://smarthouse.example.com` |
| `SMARTHOUSE_OIDC_ISSUER` | `https://id.example.com` |
| `SMARTHOUSE_OIDC_CLIENT_ID` | cliente do site |
| `SMARTHOUSE_OIDC_CLIENT_SECRET_FILE` | caminho de um arquivo com o segredo do cliente do site |
| `SMARTHOUSE_OIDC_APP_CLIENT_ID` | cliente do app |

- O padrão é `off`, para não quebrar a instalação atual nem o `--fake`, e o terminal avisa que a API está aberta. **Na imagem Docker o padrão é `oidc`.**
- Com `oidc`, faltar uma variável impede o servidor de iniciar, com uma linha de erro. Ele nunca abre sem login por engano.
- O segredo fica num arquivo, fora do `.env`, que guarda só configuração simples (ADR-04).

### No site
- Tela de login com um botão, "Entrar com Pocket ID", antes de qualquer outra tela.
- Sessão expirada durante o uso: volta à tela de login. No editor de YAML com mudanças não salvas, o rascunho fica na tela e um aviso oferece entrar de novo em outra aba.
- "Sair" na tela de Configuração.

### Dependência nova
[`PyJWT`](https://github.com/jpadilla/pyjwt), para validar os tokens. Usa a `cryptography`, que o projeto já tem. Para falar com o Pocket ID, o `requests`, que já vem instalado com o `tinytuya`, passa a ser declarado diretamente. **Aprovar este PRD aprova as duas.**

## 4. Docker e Traefik

- Uma imagem só, com o build do site e o backend, rodando sem root. Os dados (`smarthouse.db`, `master.key` e `config.yaml`) ficam num volume.
- Entrega: `Dockerfile`, `compose.yaml` de exemplo com os labels do Traefik e um `docs/docker.md` com instalação, backup e a migração dos dados atuais.

**O contêiner usa a rede do host, não a rede do Traefik.** O Smarthouse acha as lâmpadas escutando mensagens de broadcast na rede local, e elas [podem não chegar a um contêiner em rede bridge](https://forums.docker.com/t/docker-28-x-not-forwarding-broadcast-udp-to-containers/148707). O Traefik [atende contêineres na rede do host](https://doc.traefik.io/traefik/v3.4/providers/docker/) pelos mesmos labels, com a porta informada em `loadbalancer.server.port`; o contêiner dele precisa resolver `host.docker.internal`.

Consequências:
- O homelab precisa ser Linux e estar na mesma rede das lâmpadas. Com as lâmpadas em outra VLAN, a descoberta não funciona sem um repasse de broadcast.
- A porta 8000 fica aberta no host. Ela deve escutar só no endereço que o Traefik usa, para ninguém pular o HTTPS. O login vale de qualquer forma.
- A instalação antiga com `systemd` precisa parar antes: só uma instância pode rodar.

A conferir no homelab: descoberta das lâmpadas, atualização em tempo real pelo Traefik sem atraso e acesso do contêiner ao endereço do Pocket ID.

## 5. App para Mac

### Funções
- **Primeira abertura:** um campo, o endereço do servidor. Depois, a janela de login do Pocket ID. Nada mais a configurar.
- **Home:** cômodos, grupos e lâmpadas, com ligar, brilho e o resumo da luz.
- **Painel "Luz":** branco e temperatura, ou cor.
- **Tempo real**, "Reconectando…", offline e falhas com "Tentar de novo", com as regras dos PRDs 01 e 02.
- **Menu do app:** trocar de servidor e sair.
- **Servidor sem configuração:** o app avisa e aponta para o site.

O app só aceita `https://`. Exceção: `http://localhost`, para desenvolvimento com o `--fake`.

### Técnica
- SwiftUI, macOS 26 ou mais novo, que é o [mínimo do Liquid Glass](https://developer.apple.com/documentation/swiftui/view/glasseffect(_:in:)). Sem bibliotecas de terceiros.
- Fica em `apple/`, neste repositório. A lógica (API, tempo real, estado do grupo, envio com desfazer) vai num pacote separado das telas, para servir depois ao iPhone e ao iPad.
- O estado do grupo é calculado de novo em Swift, custo já aceito no ADR-15. Os casos dos testes do site são repetidos lá.
- O login usa a [janela de autenticação do sistema](https://developer.apple.com/documentation/swiftui/environmentvalues/webauthenticationsession), com retorno por um endereço próprio do app (`smarthouse://`). Os tokens ficam nas Chaves do macOS.
- Em casa, o macOS pede [permissão de rede local](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy.md) na primeira conexão. O app explica o motivo e, se a permissão for negada, diz onde liberá-la.

### Design
- **Do sistema, com Liquid Glass:** barra da janela, painel "Luz", botões e menus.
- **Nosso:** cartões, slider de cinco degraus, roda de cores, paleta clara e escura, Inter e ícones da Lucide.

A Apple [recomenda usar o vidro com moderação](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass.md) em controles próprios, por isso ele não entra nos cartões. As telas são desenhadas no Paper e aprovadas antes do código.

## 6. O `.dmg` e a conta da Apple
Dá para começar sem pagar. A conta paga só muda como o app abre em **outros** Macs.

| | Sem conta paga | Com conta paga (US$ 99 por ano) |
|---|---|---|
| No Mac que gerou o app | Abre normalmente: um app compilado ali [não passa pela verificação de download](https://eclecticlight.co/2024/10/01/living-without-notarization/) | Abre normalmente |
| Em outro Mac, baixado ou por AirDrop | O macOS bloqueia. É preciso liberar uma vez em Ajustes do Sistema → Privacidade e Segurança → ["Abrir Mesmo Assim"](https://support.apple.com/en-us/102445) | Abre normalmente, com assinatura Developer ID e notarização |
| iPhone e iPad, no futuro | O app [expira a cada 7 dias](https://expo.dev/blog/apple-developer-program-explained-free-vs-paid) | Até um ano, ou TestFlight |

- O limite de 7 dias vem do perfil de provisionamento. No Mac ele só é exigido por [permissões restritas](https://developer.apple.com/forums/thread/685723), e o app não usará nenhuma. Por isso os tokens ficam nas Chaves de login comuns, sem grupo de acesso compartilhado. Será confirmado no primeiro build.
- **O que o dono precisa fazer:** instalar o Xcode, entrar nele com o Apple ID gratuito e rodar `make dmg`. A assinatura gratuita dá ao app uma identidade estável, para o macOS não esquecer a permissão de rede local a cada versão.
- **Recomendação:** começar sem pagar e reavaliar quando o app for para outro Mac ou para o iPhone.

## 7. Testes
- **Backend** (teste falhando primeiro), com um emissor OIDC falso, sem rede: cada rota de `/api` sem login responde 401, percorrendo a lista de rotas do app para pegar as futuras; token vencido, de outro emissor, de outro cliente, com assinatura ou algoritmo errado; `state` e `nonce` trocados no retorno; `Origin` estranho; app em rota de configuração (403); stream encerrado quando a credencial expira; variável faltando impede o início.
- **Segredos:** nenhum token, cookie ou segredo aparece em log ou resposta de erro.
- **Site** (Vitest): tela de login, sessão expirada e rascunho do editor preservado.
- **App** (Swift Testing): estado do grupo, envio com desfazer, leitura do stream e renovação do token. Rodam no Mac, em `make check-apple`, separado do `make check`.
- **Manual, pelo dono:** login real com passkey, descoberta no homelab, uso pela VPN e lâmpadas reais.

## 8. Escopo
**Fora por enquanto:** iPhone e iPad, widgets, ícone na barra de menus, atualização automática do app, Mac App Store, vários níveis de permissão, uso sem conexão e qualquer configuração pelo app.

## 9. Riscos
| Risco | O que fazer |
|---|---|
| Pocket ID fora do ar | Quem já entrou continua: o site até a sessão acabar, o app até o token vencer. Ninguém novo entra. Para emergência, `SMARTHOUSE_AUTH=off` no servidor. |
| Certificado HTTPS de uma autoridade própria | O Mac e o contêiner precisam confiar nela. Com um certificado público, como o do Let's Encrypt, não há nada a fazer. |
| Versão antiga do Pocket ID | O formato do token acima é o da versão 3. Conferir a versão instalada antes da entrega 1. |

## 10. Decisões para o dono
Aprovar o PRD aceita as recomendações abaixo. Elas viram ADRs em `docs/decisions.md`, substituindo o ADR-05 e o trecho "sem Docker" do ADR-02.

| # | Tema | Recomendação |
|---|---|---|
| 1 | Login do site | Pelo backend, com cookie, em vez de tokens no navegador |
| 2 | Sessões | Em memória, por 7 dias: reiniciar o servidor pede login de novo |
| 3 | Alcance do app | Só estado e comandos |
| 4 | Dependências | `PyJWT` nova e `requests` declarada |
| 5 | Rede do contêiner | A do host, por causa da descoberta das lâmpadas |
| 6 | Versão mínima | macOS 26 |
| 7 | Conta da Apple | Começar sem a paga |

## 11. Ordem de trabalho
1. **Aprovação deste PRD** e registro dos ADRs.
2. **No Pocket ID, pelo dono:** um grupo e dois clientes restritos a ele. O do site é confidencial, com retorno em `https://<endereço>/api/auth/callback`. O do app é público, com retorno em `smarthouse://auth/callback`.
3. **Login:** design da tela no Paper, backend e site.
4. **Docker:** imagem, exemplo com Traefik, guia e teste no homelab.
5. **App:** design no Paper, pacote de lógica, telas e `.dmg`.

O login é a faixa "Cleanup undo" do AGENTS.md: `make check` e `@reviewer` em cada PR. A migração dos dados para o homelab envolve a chave mestra e só é feita com backup e aprovação do dono.
