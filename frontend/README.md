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

## Estrutura

- `src/api/`: cliente tipado da API (`client.ts`, erros em `errors.ts`) e hook de SSE (`useEventStream.ts`).
- `src/index.css`: tokens do Paper como variáveis `--color-*`; tema escuro por padrão, claro com a classe `light` no `<html>` (`src/lib/theme.ts`).
