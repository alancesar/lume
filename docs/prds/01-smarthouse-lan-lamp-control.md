# PRD 01: Smarthouse, controle de lâmpadas Tuya via LAN

Status: design aprovado (nenhum código escrito ainda)

## 1. Objetivo
Controlar lâmpadas Tuya pela rede local (LAN) com uma UI simples, só com botões, inspirada no Home Assistant. A configuração é um YAML com cômodos e lâmpadas.

## 2. Decisões de arquitetura

| Tema | Decisão |
|---|---|
| Controle | LAN com `tinytuya` (o SDK oficial da Tuya é só para a nuvem). Interface `Driver`, com `TinyTuyaDriver` e `FakeDriver`. |
| Descoberta | Broadcast UDP por `device_id`, re-descoberta a cada 60 s. O IP é fallback opcional. |
| Backend | Python, FastAPI e `uv`, num único processo. Serve a API e o SPA compilado. |
| Frontend | React, Vite e shadcn, mobile-first, tema escuro por padrão (claro opcional), em pt-BR. |
| Execução v1 | Servidor Linux AMD64, `systemd`, sem Docker. |
| Repositório | Monorepo com `backend/` e `frontend/`. Código, API e YAML em inglês. |
| Tempo real | Estado em cache no backend, com push por SSE. Os sliders e a roda de cores têm debounce. |
| Segurança v1 | Sem autenticação, uso só por você na LAN. |

## 3. Onboarding e segredos
- O onboarding importa as lâmpadas pelas credenciais da Tuya Cloud (Access ID, Secret, região). Depois a operação é só em LAN. As credenciais da Cloud não são persistidas.
- O cadastro manual de lâmpadas é o fallback.
- O SQLite fica em `data/smarthouse.db`. A `local_key` é criptografada com uma chave mestra local (arquivo com permissão 600).
- O `.env` guarda só configurações simples (porta, caminho dos dados, MQTT).
- No fim do onboarding, o backend gera um YAML inicial com um cômodo "Casa" contendo todas as lâmpadas importadas.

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
- **Por lâmpada:** liga/desliga e brilho. Um toggle "Branco | Cor" alterna entre temperatura de branco (quente↔fria) e roda de cores HSV. Lâmpadas sem cor mostram só o modo branco.
- **Por cômodo:** o botão fica "ligado" se qualquer lâmpada online estiver ligada. Ao tocar, desliga todas se alguma estiver ligada, senão liga todas. Lâmpadas offline são ignoradas e sinalizadas ("1 offline"). Com todas offline, ou sem lâmpadas, o botão fica desabilitado.
- **Resiliência:** comandos têm timeout de 3 s com 1 retry. A UI faz atualização otimista, com rollback e toast de erro. Conexões reconectam com backoff de 1 s a 30 s. Lâmpadas offline ficam desabilitadas e com indicação visual.

## 6. Contrato da API (`/api`)
- `GET /state` retorna cômodos, lâmpadas e estado.
- `GET /events` é um SSE com `lamp.updated`, `lamp.online` e `config.reloaded`.
- `POST /lamps/{id}/command` recebe `{power?, brightness?(0–100), color_temp?(0–100), color?{h:0–360, s:0–100}}`. O modo é deduzido dos campos enviados.
- `POST /rooms/{id}/command` recebe `{power}`.
- `GET /config`, `POST /config/validate` e `PUT /config` cuidam do YAML.
- `GET /onboarding/status`, `POST /onboarding/import` e `POST /devices` cuidam do onboarding e do cadastro manual.

Os valores são normalizados. A conversão para a escala Tuya (v1 de 10–1000, v2 e outras) fica só no `Driver`.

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
