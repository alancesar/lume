# PRD 02: Grupos de lâmpadas

Status: decisões de produto aceitas pelo dono em 2026-12-26 (seção 10); backend e frontend implementados, falta o smoke test com lâmpadas reais

Complementa o [PRD 01](01-smarthouse-lan-lamp-control.md). O que não é citado aqui continua como está lá.

## 1. Objetivo
Controlar de uma vez as lâmpadas que funcionam como uma só luz (os três spots do teto, o par de abajures), sem ajustar uma por uma. Hoje existem só dois níveis de controle: a lâmpada, com todos os ajustes, e o cômodo, que só liga e desliga.

O grupo é um nível intermediário: **cômodo → grupos → lâmpadas**. Ele é declarado no YAML, aparece como um cartão na Home e aceita liga/desliga, brilho, temperatura e cor.

**Pronto quando:** o dono declara um grupo no YAML, o cartão aparece na Home e um único gesto muda todas as lâmpadas online do grupo.

## 2. Referência de design
Paper, arquivo "Smarthouse". As telas oficiais estão nas páginas Mobile e Desktop:

- **"Home / Grupos / …"**: a nova Home, com a lista do grupo aberta, a falha parcial e o carregamento.
- **"Luz / …"**: o sheet, em branco e em cor.
- **"Grupos / Estados e toasts / …"** (só em Mobile): os estados do cartão e os avisos de falha.

Os componentes (`GroupCard`, `LightSheet`, `LightButton`, `GroupLampItem` e `MixedHint`) estão na página Componentes, na seção "Grupos de lâmpadas".

O design escolhido é o **cartão enxuto**: só o brilho fica no cartão, e temperatura e cor ficam no sheet "Luz". Ele era a opção E dos protótipos. Os protótipos de grupos foram apagados da página "Experimentos" depois do design oficial.

## 3. Decisões técnicas
Registradas em [`docs/decisions.md`](../decisions.md), do ADR-13 ao ADR-16.

| Tema | Decisão | Motivo |
|---|---|---|
| Declaração | Grupos no YAML, dentro do cômodo, citando lâmpadas por `id` | Mantém o YAML como fonte única (ADR-06). A lista `lamps` do cômodo não muda, então quem já a lê (comandos, SSE, validação) continua funcionando. |
| Comando | Endpoint próprio, `POST /groups/{id}/command` | O slider envia durante o arraste: uma requisição por ajuste, e não uma por lâmpada. O resultado parcial vem numa resposta só. |
| Estado do grupo | Calculado no front a partir das lâmpadas | O cômodo já funciona assim. Não cria estado novo no backend nem evento novo no SSE. |
| Execução | Cada lâmpada passa pelo `CommandService` atual, em paralelo | Reaproveita o lock por lâmpada, o timeout com retry e os valores guardados com a lâmpada apagada. |

## 4. Schema do YAML
```yaml
rooms:
  - id: sala
    name: Sala
    lamps:
      - id: teto-1
        name: Luminária do teto
        device: bf3a1c9e2d7b4f60a1xyz
      - id: teto-2
        name: Spot da estante
        device: bf3a1c9e2d7b4f60a2xyz
      - id: corredor
        name: Luz do corredor
        device: bf3a1c9e2d7b4f60a3xyz
    groups:               # opcional
      - id: teto          # slug, único entre todos os grupos
        name: Teto
        lamps: [teto-1, teto-2]
```

**Regras de consistência** (erros com linha e coluna, como os atuais)
1. `groups` é opcional. Um YAML sem grupos continua válido, sem migração.
2. O `id` do grupo é único entre todos os grupos da casa. Pode repetir o `id` de um cômodo ou de uma lâmpada, como já acontece entre esses dois.
3. Um grupo tem pelo menos uma lâmpada. Lista vazia é erro.
4. Toda lâmpada citada precisa existir na lista `lamps` do mesmo cômodo.
5. Uma lâmpada fica em no máximo um grupo e aparece uma única vez nele.
6. **Ordem na UI:** primeiro os grupos, na ordem de `groups`; depois as lâmpadas sem grupo, na ordem de `lamps`. Dentro do grupo, vale a ordem da lista dele.

O YAML não valida se as lâmpadas do grupo têm as mesmas capacidades: elas só são conhecidas depois que a lâmpada responde. A seção 6 diz o que acontece quando diferem.

O YAML inicial do onboarding continua sem grupos. Voltar a uma versão anterior do app exige remover `groups` do arquivo, porque ela rejeita campos desconhecidos.

## 5. Contrato da API (`/api`)

### `GET /state`
Cada cômodo ganha `groups`, sempre presente (`[]` quando não há). `lamps` continua com todas as lâmpadas do cômodo, com ou sem grupo.
```json
{
  "id": "sala", "name": "Sala", "icon": "sofa",
  "lamps": ["... como hoje ..."],
  "groups": [{ "id": "teto", "name": "Teto", "lamps": ["teto-1", "teto-2"] }]
}
```
O cômodo devolvido por `POST /rooms/{id}/command` segue o mesmo formato.

Cada lâmpada ganha `last_color` (`{h, s}` ou `null`), a última cor usada (seção 6). O campo aparece onde quer que a API devolva uma lâmpada, inclusive no `lamp.updated`.

### `POST /groups/{id}/command`
O corpo e a validação são os de `POST /lamps/{id}/command`: `{power?, brightness?, color_temp?, color?}`, com os mesmos degraus e as regras do ADR-09.

- O comando vai para todas as lâmpadas que o estado em cache marca como online. As offline não recebem nada.
- Brilho, temperatura e cor não acendem lâmpadas: as apagadas só guardam o valor (PRD 01, seção 6).
- `power: true` acende todas as online, e `power: false` ou `brightness: 0` apaga todas. Quem decide entre ligar e desligar é o cliente, como no cômodo.
- A falha de uma lâmpada não interrompe as outras.

Resposta 200, quando ao menos uma lâmpada aceitou o comando:
```json
{
  "group": { "id": "teto", "name": "Teto", "lamps": ["teto-1", "teto-2"] },
  "lamps": ["... lâmpadas do grupo após o comando, no formato do GET /state ..."],
  "skipped_offline": ["teto-2"],
  "failed": []
}
```

| Status | Quando |
|---|---|
| 404 | Sem arquivo de configuração (`config not found`) ou grupo inexistente (`group not found`) |
| 409 | Nenhuma lâmpada online, sem nada enviado (`group has no online lamps`), ou todas as tentadas ficaram offline (`group offline`) |
| 422 | Corpo inválido, configuração salva inválida, ou `color` quando alguma lâmpada online do grupo não tem cor (`path: ["color"]`), ou `color_temp` quando alguma é só de brilho (`path: ["color_temp"]`); nos dois casos, sem nada enviado. Sempre no formato `ConfigReport` (ADR-11) |
| 502 | Nenhuma lâmpada aceitou e ao menos uma falhou por outro motivo (`group command failed`) |
| 503 | Estado indisponível |

### `GET /events`
Sem eventos novos. Cada lâmpada alterada gera o seu `lamp.updated`, e mudar os grupos no YAML gera `config.reloaded`, que já faz o front buscar o estado de novo.

### MQTT
Os grupos ficam fora dos tópicos MQTT por enquanto.

## 6. Comportamento do grupo
"Acesa" quer dizer online e ligada. As lâmpadas offline ficam fora de todos os cálculos.

| Item | Regra |
|---|---|
| Botão | Aceso se alguma lâmpada estiver acesa. Tocar apaga todas; se nenhuma estiver acesa, acende todas as online. |
| Brilho | O maior degrau entre as acesas. |
| Temperatura | O maior degrau entre as acesas em modo branco, de Quente (0) para Fria (100). |
| Modo e cor | Os da primeira lâmpada acesa, na ordem do grupo. |
| Nenhuma acesa | As mesmas regras, aplicadas às online apagadas, com os controles esmaecidos. |
| Valores diferentes | Mostra um ícone de exclamação junto do valor, sem texto fixo; um tooltip explica a diferença (seção 7). Mover o controle iguala todas as online. |
| Todas offline | Botão desabilitado e controles sem resposta ao toque. |

O brilho em modos misturados, o estado com nenhuma acesa e o desempate de modo não vieram dos protótipos; foram definidos neste PRD.

**Capacidades.** O grupo mostra só os controles que todas as suas lâmpadas online suportam. Se uma delas não tem cor, o grupo não oferece cor.

- **Cor:** usa o `supports_color`.
- **Temperatura:** usa o `supports_color_temp` ([#89](https://github.com/alancesar/smarthouse/issues/89)). Sem cor nem temperatura, o cartão é o "Só brilho", sem sheet. `color_temp` segue a regra de 422 da cor, com uma exceção: uma lâmpada com cor e sem temperatura o aceita, para voltar ao branco.

**Última cor.** Tocar em "Cor" deve voltar à última cor usada. Hoje isso não acontece: ao passar para branco, o backend descarta a cor (`color: null`), e a tela da lâmpada usa uma cor padrão. Decisão (ADR-16): o backend guarda a última cor em memória e a expõe num campo novo, `last_color`, sem mudar o sentido de `color`. O valor se perde quando o backend reinicia, como os outros valores guardados.

## 7. Interface
A Home é a visão mais simplificada possível. Ajustes finos ficam para as páginas futuras de cada entidade (cômodo, grupo e lâmpada), fora deste PRD.

**Cartão do grupo**
- Cabeçalho com nome, resumo da luz ("Acolhedora ›"), botão redondo com o tom atual e botão de ligar. Tocar no nome, no resumo ou no botão redondo abre o sheet; o botão de ligar só liga e desliga.
- Slider de brilho com os cinco degraus e nomes do PRD 01.
- Rodapé com a contagem ("3 lâmpadas · 2 acesas · 1 offline"). A linha inteira abre a lista de lâmpadas, que sempre começa fechada e é só informativa: tocar numa lâmpada não faz nada por enquanto.
- Um grupo só com brilho não tem sheet nem botão redondo.

**Lâmpada sem grupo.** Vira um cartão com os mesmos controles, sem a lista, e usa o endpoint de lâmpada. Com isso, a tela atual da lâmpada deixa de ter entrada pela Home.

**Sheet "Luz · nome do grupo"**
- O subtítulo diz o alcance: "Vale para as 2 online · 1 offline".
- "Branco" mostra brilho e temperatura; "Cor" mostra brilho e a roda de cores. Grupos sem cor não têm essa escolha.
- Abrir não muda nada nas lâmpadas. Tocar em "Cor" aplica a última cor, e em "Branco", a última temperatura.
- Fecha arrastando para baixo, tocando fora ou no X. Também precisa fechar com Esc e devolver o foco ao cartão.

**Aviso de valores diferentes.** Um ícone de exclamação; tocar nele, passar o mouse ou focá-lo pelo teclado abre o tooltip ("As lâmpadas têm cores diferentes. Escolher uma cor iguala todas.").
- No sheet, aparece no brilho, na temperatura e na cor.
- No cartão, aparece só no brilho: tocar no resumo da luz já abre o sheet.

**Cômodo na Home.** Não tem botão de ligar/desligar. O `POST /rooms/{id}/command` continua existindo e serve aos futuros widgets.

**Envio e erros.** Segue o que a tela da lâmpada já faz: atualização otimista, espera de 250 ms após o último ajuste, liga/desliga imediato e no máximo um comando em andamento por grupo.
- Falha total: desfaz o ajuste e mostra um toast com "Tentar de novo".
- Falha parcial: mantém as que mudaram e avisa quais não responderam.

## 8. Testes
- **Backend** (`FakeDriver`, teste falhando primeiro): regras do YAML com linha e coluna; YAML sem `groups`; `groups` no estado; comando com lâmpadas acesas, apagadas e offline; falha parcial e total; cor com uma lâmpada sem suporte, verificando que nada foi enviado; `last_color` ao ir para branco e voltar.
- **Frontend** (Vitest): cálculo do estado do grupo, incluindo valores e modos diferentes; atualização otimista e desfazer; abrir o sheet não envia comando; ordem dos cartões; uso por teclado.
- O modo `--fake` ganha um grupo de exemplo, em `config.fake.yaml`, usado quando não há `config.yaml`. O arquivo é separado porque o modo real usa a mesma pasta de dados e tomaria as lâmpadas falsas pelas do dono.
- Smoke test manual com lâmpadas reais, feito pelo dono: arrastar o brilho de um grupo e observar o atraso entre as lâmpadas.

## 9. Escopo
**Entra:** grupos no YAML, `groups` no estado, comando de grupo, `last_color`, cartão, sheet "Luz" e a nova Home, em mobile e desktop, nos temas escuro e claro.

**Fora por enquanto:**
- criar ou editar grupos por formulário (a edição é no editor de YAML);
- grupos com lâmpadas de cômodos diferentes, grupos dentro de grupos e uma lâmpada em vários grupos;
- páginas de cômodo, grupo e lâmpada. Até a da lâmpada existir, a UI não ajusta sozinha uma lâmpada que está num grupo;
- ligar ou desligar um cômodo inteiro pela Home;
- grupos no MQTT e nos widgets;
- cenas e automações.

## 10. Decisões do dono
Aceitas em 2026-12-26.

| # | Tema | Decisão |
|---|---|---|
| 1 | Cartão | O enxuto (E), não o atual (A). |
| 2 | Ajustar uma lâmpada do grupo | Fica para a página da lâmpada: no futuro, tocar nela na lista leva até lá. Não faz parte deste PRD. |
| 3 | Botão do cômodo | Sai da Home, que deve ser a visão mais simplificada possível. O controle do cômodo fica para a página dele. |
| 4 | Lâmpadas do grupo no YAML | Citadas por `id`. |
| 5 | Valores diferentes (2026-12-27) | Ícone de exclamação com tooltip, no lugar do texto fixo. |

## 11. Ordem de trabalho
1. **Aprovação deste PRD** (feita, PR #101) e registro das decisões de arquitetura em `docs/decisions.md` (ADR-13 a ADR-16).
2. **Design no Paper:** telas oficiais do cartão, do sheet e da Home, em mobile e desktop, com tema claro e falha parcial. Desenhadas em 2026-12-26 e aprovadas pelo dono em 2026-12-27.
3. **Backend:** schema e regras do YAML; `groups` no estado; comando de grupo; `last_color` (feito).
4. **Frontend:** cálculo do estado do grupo; cartão e nova Home; sheet "Luz" (feito). O sheet é próprio, sem dependência nova: o `<dialog>` nativo aberto como modal deixa inerte tudo fora dele, inclusive o "Tentar de novo" dos avisos de falha.
5. **Smoke test** com lâmpadas reais.

O YAML, a API e a UI são mudanças da faixa "Cleanup undo" do AGENTS.md: cada uma passa por `make check` e pelo `@reviewer`.
