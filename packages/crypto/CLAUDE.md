# @better-giving/crypto

Internal package (`private`), a **built** crypto token + chain data library. Zero runtime deps. Ships a small typed surface — the supported-token list, a code→token map, chain metadata, and the `is_custom` predicate — consumed by platform's crypto donation flow via `workspace:*`. Built with **`vp pack`** (tsdown).

## Public API (platform relies on these exact names)

`tokens_list`, `is_custom`, `tokens_map`, `chains`, and types `IToken`, `ITokensMap`, `IChainsMap`, `IRawToken`, `IChainInfo`, `IRawTokensRes`, `TEnsure`. Re-exported from `src/index.ts`.

## Layout

- **`src/`** — hand-written source: `index.ts` (barrel), `types.ts`, `chains.ts`, `tokens/{list.ts,map.ts}`. These import the committed JSON under `src/generated/`.
- **`src/generated/**`** — `chains.json`, `symbols.json`, `tokens/{hash,list,map}.json`. **Committed source, NOT a build artifact.** Produced occasionally by the `generate-tokens` maintenance script (below). Edit only by re-running that script; never add to the build task's `output`.
- **`src/scripts/`** — `generate-tokens.mts` + `{custom,env,helpers}.mts`. The offline maintenance path; NOT in the build, NOT runtime. `.mts` (not `.ts`) so `node` runs them as ESM without a package-type warning (package.json has no `"type"` — kept off so `vp pack` emits `.mjs`).
- **`dist/`** — `vp pack` output (`index.mjs` + `index.d.mts`). **Gitignored, build artifact.** `exports`/`types` point here.

## Build

`build` = `vp pack` (the `pack` block in `vite.config.ts`) → `dist/index.mjs` + `dist/index.d.mts`. Runs as `task:build` (`vp run -r task:build`, defined in `vite.config.ts`); its `output` caches `dist/**`. `task:build` depends on its dependencies' build — nothing upstream, but the member is built before platform (its consumer).

- **extends `tsconfig.base.json`** — the base is `noEmit`/`module:preserve` and `vp pack` owns emit, so the base policy fits as-is (crypto's tsconfig is type-check-only). Do NOT turn it into an emitting tsconfig.
- JSON imports use the standard `with { type: "json" }` attribute (both in `src/` and the `.mts` scripts); `vp pack` and `node` both handle it. `resolveJsonModule` is on (from base).
- `allowImportingTsExtensions` is on — the `.mts` scripts import siblings with explicit extensions (`./helpers.mts`) so `node`'s native TS resolution finds them.

## Conventions

- crypto's `src/` imports committed JSON (present pre-commit, so a type-check hook *could* work) but the built-member convention wins. After changing `src/`, run `pnpm --filter @better-giving/crypto build` to type-check.

## `generate-tokens` maintenance script

`pnpm --filter @better-giving/crypto generate-tokens` = `node --env-file=.env ./src/scripts/generate-tokens.mts`. Offline, occasional; runs on **Node 24 native TS** (no bun, no build step — Node strips types + runs the `.mts` directly). Reads `api_base_url` from `.env` (gitignored — not committed; `--env-file` requires it to exist). Fetches from the API and dedups within the run via an in-memory `keyv` (the only script devDep). No cross-run persistence by design — a fresh list each run is how new chains/symbols get detected. Regenerates `src/generated/**`, which you then commit.
