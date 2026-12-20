# Frontend

SPA da Etapa 3: React, Vite, TypeScript, Tailwind v4 e shadcn (ícones da Lucide, ADR-08).

## Uso

```sh
npm ci                      # uma vez, e depois de mudar o package-lock.json
npm run dev                 # Vite com proxy de /api para http://127.0.0.1:8000
```

Suba o backend em outro terminal com `cd backend && uv run python -m smarthouse --fake`.
Para outro endereço, use `SMARTHOUSE_API=http://host:porta npm run dev`.

`make check` (na raiz) roda lint, tipos, testes e build daqui, mas não roda `npm ci`.

## Build servido pelo backend

Um processo só serve a API e o SPA (PRD 01, seção 2):

```sh
make build-frontend                          # na raiz: npm run build, gera frontend/dist
cd backend && uv run python -m smarthouse --fake   # abre http://127.0.0.1:8000
```

- O backend procura o build em `frontend/dist` do repositório (achado a partir do código, não do diretório atual). Para outro lugar, use `SMARTHOUSE_FRONTEND_DIST=/caminho/do/dist`.
- Sem build, o backend sobe igual e serve só a API; as outras rotas respondem 404. Um build feito com o servidor no ar já vale, sem reiniciar.
- Arquivos do build são servidos como estão; rotas do app sem ponto (`/config`, `/rooms/sala`) recebem o `index.html`. Arquivo ausente em `/assets/` ou com ponto no nome dá 404, para um deploy quebrado falhar logo.
- `/api`, `/docs` e `/openapi.json` não mudam. `index.html` vai com `Cache-Control: no-cache` e `/assets/*` (nomes com hash) com `immutable`.

## Estrutura

- `src/api/`: cliente tipado da API (`client.ts`, erros em `errors.ts`) e hook de SSE (`useEventStream.ts`).
- `src/index.css`: tokens do Paper como variáveis `--color-*`; tema escuro por padrão, claro com a classe `light` no `<html>` (`src/lib/theme.ts`).
