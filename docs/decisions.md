# Architectural Decisions Log

Registro das decisões aceitas. Leia antes de propor mudanças estruturais, novas dependências ou mudanças de armazenamento. Detalhes em `docs/prds/01-smarthouse-lan-lamp-control.md`.

| ID | Decision | Rationale |
|---|---|---|
| **ADR-01** | **Controle por LAN com `tinytuya` atrás da interface `Driver`** | O SDK oficial da Tuya é só nuvem. A interface permite `FakeDriver` em testes e no modo `--fake`. |
| **ADR-02** | **Backend único: FastAPI + `uv`, servindo API e SPA compilado** | Um processo só, sem Docker na v1 (`systemd` em Linux AMD64). |
| **ADR-03** | **Estado em cache no backend com push por SSE** | UI reativa sem polling às lâmpadas; comandos com timeout de 3 s e 1 retry. |
| **ADR-04** | **`local_key` em SQLite, criptografada com chave mestra local (permissão 600); credenciais da Tuya Cloud não persistidas** | Limita o dano de um vazamento do banco. `.env` guarda só configuração simples. |
| **ADR-05** | **Sem autenticação na v1** | Uso só na LAN por uma pessoa; OIDC (Pocket ID) fica para a v2. |
| **ADR-06** | **YAML como fonte da configuração de cômodos/lâmpadas, com escrita atômica e backup da última versão válida** | Edição simples pelo usuário sem arriscar config corrompida. |
| **ADR-07** | **Canonical `.agents/` com symlinks em `.claude/`** | Uma única fonte da verdade para skills e subagentes. |
| **ADR-08** | **Ícones da Lucide (`lucide-react` no front), sem SVG desenhado à mão** | É a biblioteca padrão do shadcn. O design no Paper usa os mesmos desenhos, e o campo `icon` do YAML (ex.: `sofa`) aceita os nomes dela. Adicionar a dependência ainda exige aprovação explícita na Etapa 3. |
| **ADR-09** | **Regras extras de `LampCommand` além do PRD §6 (aceita pelo dono):** rejeitar `color` junto com `color_temp`, comando vazio, `power=true` com `brightness=0` e `bool` em campos numéricos. `InvalidCommandError` (um `ValueError`, não um `DriverError`) é lançado na construção e a API deve mapeá-lo para 422 | Uma única fonte da validação de degraus; evita estados ambíguos. Accepted by the owner (PR #7). |
| **ADR-10** | **Regra de dispositivo duplicado mais estrita que o PRD §4 regra 4:** o mesmo `device` aparecendo mais de uma vez em qualquer lugar do YAML (inclusive duas vezes no mesmo cômodo) é erro de validação, não só em dois cômodos. Dispositivos conhecidos ausentes do YAML não são erro: voltam como "não atribuídos" | Uma lâmpada física só pode ser uma entrada; duas entradas disputariam estado e comandos. Aceita pelo dono (Accepted by the owner, confirmed after PR #14); issue #10. |
| **ADR-11** | **Formato único de 422: `ConfigReport` em todas as rotas `/api`** (erros de corpo/parâmetros do FastAPI e `InvalidCommandError` incluídos, com `path` do campo e `line`/`column` nulos). Rotas fora de `/api` mantêm o padrão do FastAPI | Um só formato de erro para o front tratar. Accepted by the owner (PR #28). |
| **ADR-12** | **Remover uma lâmpada é uma exclusão lógica:** `deleted_at` na tabela `devices` (schema versão 2), com a linha e a `local_key` cifrada mantidas. Cadastrar ou importar o mesmo id reativa a lâmpada com os dados e a chave novos | Uma remoção por engano pode ser desfeita. O custo: remover não apaga o segredo do banco, e uma reimportação da Tuya Cloud traz de volta uma lâmpada removida que ainda esteja na conta. Aceita pelo dono (Accepted by the owner); issue #58. |
