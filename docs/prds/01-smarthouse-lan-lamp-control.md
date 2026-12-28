# PRD 01: Smarthouse, controle de lâmpadas Tuya via LAN

Status: design aprovado (nenhum código escrito ainda)

## 1. Objetivo
Controlar lâmpadas Tuya pela rede local (LAN) com uma UI simples, só com botões, inspirada no Home Assistant. A configuração é um YAML com cômodos e lâmpadas.

## 2. Decisões de arquitetura

| Tema | Decisão |
|---|---|
| Controle | LAN com `tinytuya` (o SDK oficial da Tuya é só para a nuvem). Interface `Driver`, com `TinyTuyaDriver` e `FakeDriver`. |
| Descoberta | Broadcast UDP por `device_id`, re-descoberta a cada 60 s e logo após um cadastro ou importação. O IP e a versão encontrados ficam salvos no banco, por cima dos anteriores, e servem de fallback. |
| Backend | Python, FastAPI e `uv`, num único processo. Serve a API e o SPA compilado. |
| Frontend | React, Vite e shadcn, ícones da Lucide, mobile-first, tema escuro por padrão (claro opcional), em pt-BR. |
| Execução v1 | Servidor Linux AMD64, `systemd`, sem Docker. |
| Repositório | Monorepo com `backend/` e `frontend/`. Código, API e YAML em inglês. |
| Tempo real | Estado em cache no backend, com push por SSE. Os sliders e a roda de cores têm debounce. |
| Segurança v1 | Sem autenticação, uso só por você na LAN. |

## 3. Onboarding e segredos
- O onboarding importa as lâmpadas pelas credenciais da Tuya Cloud (Access ID, Secret, região). Depois a operação é só em LAN. As credenciais da Cloud não são persistidas, a menos que o dono marque "Lembrar credenciais" (ADR-17).
- O cadastro manual de lâmpadas é o fallback.
- O SQLite fica em `data/smarthouse.db`. A `local_key` é criptografada com uma chave mestra local (arquivo com permissão 600).
- O `.env` guarda só configurações simples (porta, caminho dos dados, MQTT).
- No fim do onboarding, o backend gera um YAML inicial com um cômodo "Casa" contendo todas as lâmpadas importadas.
- Depois do onboarding, a tela de configuração permite importar de novo. O YAML existente não é alterado: as lâmpadas novas aparecem em "Não atribuídas".

## 4. Schema do YAML
```yaml
rooms:
  - id: sala            # slug único
    name: Sala
    icon: sofa          # opcional, lucide
    lamps:
      - id: teto        # slug único global
        name: Luminária do teto
        device: bf3a1c9e2d7b4f60a1xyz   # device_id importado
```

**Regras de consistência**
1. `device` desconhecido é erro de validação, e o sync não é aplicado.
2. Dispositivo importado que não está no YAML é ignorado e aparece como "não atribuído" no painel do editor.
3. Lâmpada removida do YAML tem a conexão fechada.
4. A mesma lâmpada em dois cômodos é erro.
5. A ordem do arquivo é a ordem da UI.

O editor de YAML é texto cru, com "Validar e sincronizar". Erros aparecem com linha e coluna, e a escrita é atômica com backup da última versão válida. O painel lateral lista as lâmpadas não atribuídas, com "copiar trecho".

## 5. Controles e comportamento
- **Por lâmpada:** liga/desliga e brilho. O brilho tem 5 degraus fixos: 1, 25, 50, 75 e 100%. O 0% não é um degrau: significa lâmpada apagada e é o mesmo que desligar. A cor do controle esquenta conforme o degrau. No modo branco, a temperatura também tem 5 degraus (0, 25, 50, 75 e 100); o 0 é a luz mais quente, não "apagada". A UI mostra o nome do degrau, de brilho e de temperatura, e nunca a porcentagem nem o número: o valor grande da tela de controle e o valor de cada lâmpada na lista são o nome (por exemplo, "Leitura"). Os nomes dos degraus estão nas tabelas abaixo. A cor do slider de brilho vem da temperatura escolhida (ou da cor, no modo cor) e escurece nos degraus baixos. Com a lâmpada apagada, brilho e temperatura continuam editáveis, com as cores dos sliders apagadas; ao acender, as cores acendem e a lâmpada liga já com os valores escolhidos. Um toggle "Branco | Cor" alterna entre temperatura de branco (quente↔fria) e roda de cores HSV. Lâmpadas sem cor mostram só o modo branco.
- **Por cômodo:** o botão fica "ligado" se qualquer lâmpada online estiver ligada. Ao tocar, desliga todas se alguma estiver ligada, senão liga todas. Lâmpadas offline são ignoradas e sinalizadas ("1 offline"). Com todas offline, ou sem lâmpadas, o botão fica desabilitado.
- **Resiliência:** comandos têm timeout de 3 s com 1 retry. A UI faz atualização otimista, com rollback e toast de erro. Conexões reconectam com backoff de 1 s a 30 s. Lâmpadas offline ficam desabilitadas e com indicação visual.

### Degraus de brilho
| Degrau | Nome | Uso |
|---|---|---|
| 1 | Noturna | Luz mínima para se orientar de madrugada |
| 25 | Repouso | Fim de noite, relaxar, ver TV |
| 50 | Ambiente | Conversa, jantar, uso geral |
| 75 | Leitura | Foco confortável, ler, usar o celular |
| 100 | Atividade | Trabalho, limpeza, máximo de luz |

O 0 não é um degrau: é a lâmpada apagada (`power: false`).

### Degraus de temperatura
| Degrau | Nome |
|---|---|
| 0 | Quente |
| 25 | Acolhedora |
| 50 | Neutra |
| 75 | Fresca |
| 100 | Fria |

O 0 é a luz mais quente, não "apagada". Os nomes são só de apresentação (vale para o brilho também): ficam no front, em pt-BR, e a API troca apenas os números. O equivalente em Kelvin de cada degrau fica no `Driver` e é definido na Etapa 2, com a lâmpada real.

## 6. Contrato da API (`/api`)
- `GET /state` retorna cômodos, lâmpadas e estado. Cada lâmpada traz `supports_color` e `supports_color_temp` (`false` para lâmpadas sem o recurso e para as ainda não lidas desde o boot); o mesmo formato vale para a resposta dos comandos e para o `lamp.updated`. Cor para lâmpada sem cor responde 422, ligada ou apagada. `color_temp` para lâmpada só com brilho (sem temperatura nem cor) também; uma lâmpada com cor e sem temperatura o aceita, porque é assim que ela volta ao branco.
- `GET /events` é um SSE com `lamp.updated`, `lamp.online` e `config.reloaded`.
- `POST /lamps/{id}/command` recebe `{power?, brightness?(0, 1, 25, 50, 75 ou 100), color_temp?(0, 25, 50, 75 ou 100), color?{h:0–360, s:0–100}}`. O modo é deduzido dos campos enviados. `brightness: 0` equivale a `power: false` e mantém o último degrau para quando a lâmpada for religada. Outros valores são rejeitados com 422; `color_temp` segue a mesma regra de degraus, sem o caso especial do 0.
- **Ajuste com a lâmpada apagada:** como nem toda lâmpada Tuya aceita (ou aceita sem acender) brilho e temperatura desligada, o backend guarda os valores desejados no estado em cache e não envia nada à lâmpada enquanto `power` for falso. Ao ligar, ele manda `power`, brilho e temperatura juntos. O `GET /state` expõe esses valores também para lâmpadas apagadas, e o estado persiste só enquanto o backend roda.
- **Erros 422:** todo 422 sob `/api` usa o formato `ConfigReport` (`{valid: false, issues: [{path, message, line, column}], unassigned: []}`); em erros de corpo, `path` é o campo e `line`/`column` são nulos.
- `POST /rooms/{id}/command` recebe `{power}`.
- `GET /config`, `POST /config/validate` e `PUT /config` cuidam do YAML.
- `GET /onboarding/status`, `POST /onboarding/import` e `POST /devices` cuidam do onboarding e do cadastro manual. Com `remember: true` a importação salva as credenciais; `POST /onboarding/import/saved` importa com elas, `GET /onboarding/credentials` diz se existem e de qual região, e `DELETE /onboarding/credentials` as apaga (ADR-17). Se o YAML inicial não pôde ser escrito (`initial_config: "failed"`), `POST /onboarding/config` tenta só essa etapa de novo, sem recadastrar a lâmpada nem sobrescrever um arquivo. O front também a chama ao abrir quando há lâmpadas salvas e nenhum YAML: apagar o `config.yaml` faz o cômodo "Casa" ser recriado na próxima abertura do app.
- Reimportar pela nuvem troca a `local_key` guardada quando a da conta é outra (lâmpada pareada de novo) e lista essas lâmpadas em `updated`. O nome e o resto do cadastro não mudam.
- `DELETE /devices/{id}` remove uma lâmpada (exclusão lógica, ADR-12). Cadastrar ou importar o mesmo id a traz de volta. O YAML não é editado: enquanto ainda citar a lâmpada, ela aparece offline e a validação acusa o dispositivo desconhecido.

Os valores são normalizados (brilho nos degraus acima, temperatura nos degraus 0, 25, 50, 75 e 100). A conversão para a escala Tuya fica só no `Driver`: o brilho vai de 25 a 255 nas lâmpadas tipo A e C (DP v1) e de 10 a 1000 nas do tipo B (DP v2).

## 7. MQTT (opcional)
- Fica ligado por config no `.env`. Sem broker, o app funciona normalmente, e a UI usa SSE.
- Tópicos: `smarthouse/<lamp_id>/state` (retain), `smarthouse/<lamp_id>/set` e `smarthouse/status` (Last Will). O prefixo é configurável.
- O Mosquitto não está instalado no servidor, então a entrega inclui `docs/mqtt.md` com `docker-compose` e `mosquitto.conf` (usuário, senha e porta).
- Home Assistant Discovery fica fora da v1.

## 8. Testes
- Backend: pytest com `FakeDriver`, que simula estado e falhas.
- Frontend: Vitest.
- O backend tem um modo `--fake` para demonstração sem lâmpadas.
- Smoke test manual com hardware real.

## 9. Escopo
- **v1:** onboarding por importação, YAML com cômodos e lâmpadas, controles completos (liga/desliga, brilho, temperatura, cor), botão de cômodo, SSE, editor de YAML com validação e sync, MQTT opcional.
- **v2:** autenticação OIDC com o Pocket ID (o SPA guarda a sessão em cookie e o backend valida).
- **Fase 2:** Docker.
- **Fora por enquanto:** outros dispositivos (tomadas, sensores), cenas, automações, agendamento, múltiplos usuários, Home Assistant Discovery e i18n.

## 10. Ordem de trabalho
1. **Design no Paper**, mobile-first com tema escuro e claro. São 5 telas: Home, controle da lâmpada, editor de YAML, estados (offline, YAML inválido, carregando) e onboarding. Validação no Paper antes de qualquer código de front.
2. **Backend:** interface `Driver` e `FakeDriver`, schema do YAML, API e SSE, depois `TinyTuyaDriver` e onboarding. Em seguida MQTT e `docs/mqtt.md`.
3. **Frontend:** implementação fiel ao Paper, consumindo a API com `--fake`.
4. **Integração** com as lâmpadas reais, e o serviço `systemd`.
