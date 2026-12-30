# Better Giving

Public monorepo (`better-giving/better-giving-platform`). Vite+ (Vite Task, `vp run`) + pnpm. The root is a thin task delegator with no app code. **Each member's own `CLAUDE.md` is the authority on that member — read it before working there.**

Read .agents/rules/kru.md for Kru seats, skills, MCPs, and verify gates.

## Design system

- Components and tokens come from the Better Giving design registry (better-giving/design-system, served at https://design.better.giving/registry) through the `bg-design` CLI. Once this app adopts it, `bg-design.json` at the repo root lists every copied item and its folder; those copied files are this repo's design system. Take values from them and never invent a token, color or variant.
- The doop canvas `_gTDOwL8my` (https://doop-justin.fly.dev/c/_gTDOwL8my) and its guidelines doc `better-giving-design-system` are a picture of the registry. When they disagree, the registry wins.
- A part the registry lacks is a registry gap for the design-system PM, not something to draw or build ad hoc.
- Here the manifest is `packages/ui/bg-design.json` (paths relative to `packages/ui/src`); registry items take precedence, and the rest of `@better-giving/ui` stays the design system to reuse.
- Contrast: the registry uses the official Radix 12-step scale and keeps each step's role (6–8 borders, with the focus ring on step 8 of Radix's focus-ring steps 7–8; 9–10 solid fills; 11–12 text), and judges contrast in APCA (Lc). Don't move a step, add a color or override a token to reach a WCAG contrast ratio, and decline review findings that ask for one. This covers text, non-text and focus indicators alike: never use or cite WCAG contrast ratios, including WCAG 1.4.3, 1.4.11 and 2.4.13. Report an APCA miss to this repo's PM, who files it as a registry gap for the design-system PM.

## Stack

Versions below are pinned in this repo. Do not bump them as part of unrelated work.

- **Node** `24.x` (`.nvmrc`, `engines.node` in root and member `package.json`, no patch pin). **pnpm** `12.31.0` (`packageManager` in root `package.json`).
- **Catalog (`pnpm-workspace.yaml`):** TypeScript `5.9.3`, `@types/node` `24.19.5`, `vite-plus` `1.12.0` (`vp run`, `vp check` = Oxlint `1.99.0` + Oxfmt `0.84.0`, `vp staged`, `vp test`, `vp pack`), `vite` (`@voidzero-dev/vite-plus-core` `8.4.5000`), and `vitest` `5.1.2`. `vite` and `vitest` carry `overrides` so every dependent resolves the same copy and move together with `vite-plus`. Members keep `vitest` as a devDependency because hundreds of tests import `"vitest"` directly rather than `"vite-plus/test"`.
- **`apps/platform`:** React Router `8.5.5`, React `19.3.1`, Tailwind `4.3.5`, drizzle-orm `0.45.4`, drizzle-kit `0.31.11`, `@neondatabase/serverless` `1.1.0`, `pg` `8.20.0` (Hyperdrive requests), `@electric-sql/pglite` `0.5.17` (tests run Postgres 18.7. Until Neon production runs Postgres 19, keep PGlite `< 0.6` and use SQL compatible with Postgres 18. PGlite 0.6 runs Postgres 19 and can accept SQL that production rejects. CI does not check that the versions match.), better-auth `1.6.22`, Playwright `1.63.0`, `cf` `1.4.0`.

## Layout

`apps/` = apps, `packages/` = internal libraries consumed via `workspace:*`. Members are declared in `pnpm-workspace.yaml`; a new one needs an entry there plus `package.json` and `tsconfig.json` extending `tsconfig.base.json` (built members add emit config). Six apps deploy (`platform`, `partner-api`, `nowpayments-relay`, `blog`, `docs`, `emails-preview`); `design-sync` is local-only.

**Members with a `CLAUDE.md`** — read their file before editing them:

- **`apps/platform/`** (`platform`) — main web app; `apps/platform/CLAUDE.md` covers local dev, test cost, design system, UI sweeps, gotchas, and skew protection.
- **`apps/blog/`** (`blog`) — Sanity Studio; read `apps/blog/CLAUDE.md` **before any `schemaTypes/` or `queries.ts` edit** — nothing guards drift, and the edit is half-done until typegen and regenerated `blog-types` artifacts are staged with it. Dev: `pnpm dev:blog` (port 3333).
- **`apps/emails-preview/`** (`emails-preview`) — react-email preview site (`vercel.json`); read `apps/emails-preview/CLAUDE.md` before adding a preview or bumping `react-email` (version floor and `npm_config_include=dev` are load-bearing). Dev: `pnpm dev:emails-preview` (port 3001).
- **`packages/emails/`** (`emails`) — source-only React Email templates transpiled by platform (`packages/emails/CLAUDE.md`).
- **`packages/paypal/`, `packages/chariot/`** — built server SDKs over `openapi-typescript` types, emitting via raw `tsc`.
- **`packages/crypto/`, `packages/stocks/`** — built zero-dep data libs emitting via `vp pack`.

Shared conventions for those four built packages (and any fifth): `src/generated/**` is **committed source** refreshed by a `generate` script — never a build task `output`, never deleted; none carries a pre-commit `type-check` hook because the package build in `vp run`/CI is the type gate.

**Members with no `CLAUDE.md`** — this is their only documentation:

- **`apps/partner-api/`** (`partner-api`) — the partner API's Worker (`cloudflare.config.ts`, `workers/app.ts`, `src/app.ts`). It takes `/api/partner/v1/*` on the site's hosts (`www.` too, where the stage has it) by Worker routes, and hosted sites call its `PartnerInternal` entrypoint over a binding. It reads `apps/platform`'s `.env*` files. Dev: `pnpm --filter partner-api dev` (port 4210), with the same `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` as `apps/platform/CLAUDE.md` → Local dev; the site's own dev server and preview uploads don't serve these paths.
- **`apps/nowpayments-relay/`** (`nowpayments-relay`) — the NOWPayments relay (`cloudflare.config.ts`; `src/relay.ts` for the Worker and its Durable Object, `src/container.cjs` for the server the container runs). See Deploy for the rest.
- **`packages/core/`** (`@better-giving/core`) — source-only code both Workers bundle through the `@/` and `$/` aliases (Architecture).
- **`apps/docs/`** — developer docs + donation-form embed showcase (private). React Router v8 SSR on a Cloudflare Worker (`better-giving-docs`: `cloudflare.config.ts`, `workers/app.ts`, `@cloudflare/vite-plugin`; `pnpm --filter docs build` is `cf build`, `pnpm --filter docs preview` serves locally), `appDirectory: "src"`, `#/` → `src/`, fs-routes, Tailwind v4, shiki; `/forms/$id` iframes platform's form. Uses `@better-giving/ui`'s stylesheet/tokens (raw Tailwind palette names do not compile) and shared `Copier`/`ExtLink`. **`routes/demo-nonprofit.tsx` is the deliberate exception** — it impersonates a fictional nonprofit, so its brand colors use `--color-demo-*` in `src/index.css` and never system tokens (plain greys stay semantic neutrals). Deploys as its own Worker, not Vercel; only env is optional `VITE_BG_FORM_ID`; no `test` task. Dev: `pnpm --filter docs dev` (no pinned port).
- **`packages/brand/`** — canonical Better Giving identity (`LEGAL_NAME`/`EIN`/`ADDRESS`), `socials`, and palette mirror. Source-only. Palette source is the registry's `packages/ui/src/styles/themes/default.css` and `packages/ui/src/styles/colors.css`; brand holds no CSS. The registry's `.dark` half is unused (no `.dark` class or `prefers-color-scheme`), so `colors.ts` mirrors light tokens only (read `design-system.md` before re-deriving). Ships twice: registry CSS (`oklch()`, `@import`ed by platform) and `colors.ts` (flat hex for email clients). **`colors.test.ts` fails on drift**, so any new literal `oklch()` token in `:root` must land in `colors.ts` in the same commit (`var()`/`color-mix()` tokens have no email twin). **`design-system.md`** is the token ledger (`apps/platform/CLAUDE.md`).
- **`packages/ui/`** — design system: shared React components, CSS style layer, and pure TS helpers. Source-only TS with exports `.` (components), `./helpers` (pure TS), `./styles.css` (source stylesheet `@import`ed by platform's Tailwind pass). Builds one gitignored CSS artifact (`pnpm --filter @better-giving/ui build` → `dist/styles.css`) for external tools like design-sync. Runs its own browser-mode vitest suite (`pnpm --filter @better-giving/ui test`, `packages/ui/vite.config.ts`): same one-chromium-per-file cost as platform without platform's setup/mocks, so `platform-tests` locator recipes carry over and mocking does not.
- **`packages/types/blog/`** (`blog-types`) — blog's generated types, copied GROQ queries, and hand-authored project coords. Blog produces, platform consumes; platform never imports `apps/blog`.
- **`apps/design-sync/`** — `/design-sync` config and previews to publish `packages/ui` to claude.ai/design (`.design-sync/` + deps). **Run every design-sync command from `apps/design-sync/`** — running from repo root reads no config and creates a duplicate claude.ai/design project (nothing guards this; see `.design-sync/NOTES.md`). Intentionally non-deploying (`pnpm --filter design-sync preview` serves locally) so it doesn't trigger extra builds on root commits.

## Commands

Run from the repo root (`.github/workflows/ci.yml` runs these):

| Step | Command | Where it runs |
| --- | --- | --- |
| Install | `pnpm install --frozen-lockfile` | `checks` and `test` (Node `.nvmrc`, pnpm `12.31.0`) |
| Lint + format | `pnpm check` (`vp check`; `pnpm lint` = `vp lint`, `pnpm format` = `vp fmt`) | `checks` |
| Typecheck | `pnpm typecheck` (`vp run -r task:typecheck`) | `checks` |
| Playwright | `pnpm --filter platform exec playwright install --with-deps chromium` | `test`, before suite |
| Test | `pnpm test` (`vp run -r task:test`) | `test` |
| Build | `pnpm build` (`vp run -r task:build`) | not in CI (apps ship via deploy paths) |
| Dev | `pnpm dev` | local; platform on port `4200` (`cf dev`, `strictPort: true`) |
| Migrate | `pnpm --filter platform migrate` | local dev DB; production is `deploy:prod` |

Cursor cloud agents install Node/pnpm via `.cursor/install.sh` (`.cursor/environment.json`), which omits Playwright; run the Playwright command above when needed.

- **`pnpm typecheck`** builds workspace dependencies first (`vite.tasks.ts` `dependsOn`: `paypal`, `chariot`, `crypto`, `stocks`, and `@better-giving/ui`'s CSS), never `platform`/`docs`/`emails-preview`'s own `build` (`.github/workflows/ci.yml` explains why).
- **`pnpm test`** runs `platform` (`vp test run --bail 1`), `@better-giving/core`, `partner-api`, `nowpayments-relay` and `@better-giving/ui` (same), `@better-giving/brand` (CSS/`colors.ts` lockstep), and `emails-preview` (`tsx --test`). Scope one member with `pnpm --filter <pkg> test`. No env setup is needed: `apps/platform/.env.test` holds committed filler and tests run against `@electric-sql/pglite`, not Neon. In CI, `platform` runs only the tests a change affects (`apps/platform/utils/test-selection.ts`); `main` runs every test.
- **Other dev entry points:** `pnpm dev:blog`, `pnpm dev:emails-preview`, `pnpm --filter docs dev`.
- **Migrations:** `pnpm --filter platform migrate` runs the migration guard (`packages/core/.server/pg/check-migrations.ts`) then Drizzle's migrator on `DATABASE_URL_UNPOOLED` under a Postgres advisory lock; bare runs load `.env` (dev DB). Generate committed artifacts with `pnpm --filter platform exec drizzle-kit generate` (writes `packages/core/.server/pg/migrations`); `drizzle-kit push` is for fast dev iteration only. Never run `drizzle-kit migrate` — it skips the guard and lock (see `.agents/skills/db-admin/SKILL.md`).

## Architecture

### `apps/platform`, `apps/partner-api` and `packages/core`

Two Workers share one layer of business and server code. The aliases are in each member's `tsconfig.json`, resolved by Vite `resolve.tsconfigPaths`; `@/` and `$/` mean the same folder in all three:

- **`apps/platform/src/`** — React Router routes, components, client code, and the server code only the site uses (`src/.server/`). Use `#/` for cross-folder imports inside `src/`; reserve relative paths for a route folder's own `./api` or `./schema`.
- **`apps/partner-api/src/`** — the partner API (`/api/partner/v1/*`), a Hono app and a Worker of its own. It must not load pages, components, react-router or anything from `apps/platform`.
- **`packages/core/lib/`** (`@/`) — shared isomorphic business logic, types, schemas.
- **`packages/core/.server/`** (`$/`) — shared server-only code: pg schema and migrations, queries, payments, payouts, queues. It never imports from an app.

Inside `packages/core/lib/` and `packages/core/.server/`, sibling imports are relative (`../foo`); use `@/` and `$/` only across layers. `packages/core/config/` holds what the members' own config files share: each deploy stage's settings (`stages.ts`), the env check and the node test setup. Also in `apps/platform/`: `jobs/`, `scripts/` (run with bun), `plugins/`, `utils/`, `public/`, `workers/`.

**One deploy ships both Workers, one after the other**, so for a moment (or longer, when the second deploy fails or one Worker is rolled back) one runs newer shared code than the other. Keep a change to a stored row, a queue payload or a provider metadata key readable by the previous release of both.

**Database:** Neon. Dev and staging share one branch; production is its own.

**Migrations are expand/contract** because migrations run while the previous release still serves traffic. Additive changes ship with their code. Destructive changes ship in a later release than the one that stopped reading the old shape (or started writing a new `NOT NULL` column), annotated with `-- contract: <sha> <what that release changed>` directly above the statement (comments only between; one marker per statement). `run_migrate` and `migration-guard.test.ts` fail on unmarked destructive statements after `0045` (`LAST_GRANDFATHERED` and `RULES` in `packages/core/.server/pg/migration-guard.ts`) or a `_journal.json` drizzle-kit would skip.

### Boundaries that cross members

- Platform imports `@better-giving/ui` only via package exports; app-specific UI stays in `apps/platform/src/components/`.
- Platform consumes `blog-types`, never `apps/blog`.
- `packages/emails` exports source transpiled by platform; `apps/emails-preview` owns the `next` preview toolchain.
- Tailwind v4 `@theme` resets default palette colors — use semantic tokens from `packages/brand` / `packages/ui`. Raw palette names (`gray-500`, `blue-600`) do not compile in platform or docs.

## Conventions

- **Browser Support:** Baseline Widely available
- **Root config:** root `vite.config.ts` (lint, format, staged hooks), `.vite-hooks/`, `vite.tasks.ts` (shared `vp run` tasks), and `tsconfig.base.json` govern all members. Each member keeps its own `vite.config.ts` (dev/build/test/pack/tasks) and extends `tsconfig.base.json` (there is no root `tsconfig.json`).
- **Lint and format (`vp check`):** root `vite.config.ts` governs every member in one root pass (member `lint`/`fmt` blocks are ignored; `vite.tasks.ts` intentionally omits lint/format tasks). `lint.options.typeCheck` stays `false` because Oxc doesn't resolve `paths` aliases (`pnpm typecheck` is the type gate). `**/*.svg` is excluded (a11y lives at JSX call sites). Other exclusions are commented in root `vite.config.ts`. Nothing replaces Biome's `noAssignInExpressions`, and nothing lints CSS.
- **Vite Task (`vite.tasks.ts`):** member tasks are named `task:<name>` (Vite Task rejects names colliding with `package.json` scripts); root scripts invoke `vp run -r task:<name>` directly to avoid nested graph races. Keep `build_output` covering every deploy artifact (missing one fails silently on cache hits), and put single-member build vars (like `WORKERS_CI_COMMIT_SHA`) in that member's `extra_env` rather than shared `build_env` so per-commit values don't bust every package's cache. Task commands don't run in a shell; globs/pipes require `sh -c '…'`.
- **Pre-commit:** `.vite-hooks/pre-commit` runs `vp staged` (`vp check --fix` plus per-member `tsc-files` anchored with `-p`; `pnpm install` wires `core.hooksPath` via `prepare`). Never bypass red hooks with `--no-verify`.
- **Package manager:** always `pnpm` (`pnpm <bin>` / `pnpm exec` / `pnpm dlx`), never npm, npx, or yarn. Pin new deps with `--save-exact` (no `^` / `~`).
- **Agent config:** skills live at `.agents/skills/<name>/SKILL.md` (directory + `SKILL.md`, never bare `<name>.md`, always at root even when member-scoped), with `.claude/skills` symlinked to `../.agents/skills`. Kru sheet lives in `.agents/rules/kru.md`; `.claude/CLAUDE.md` imports `AGENTS.md` and `.agents/rules/kru.md`; `.codex/config.toml` sets Codex doc cap and nested `CLAUDE.md` fallback. Member-scoped skills declare jurisdiction in their body, with repo-root-relative `globs:`.

## Deploy

- **platform** — Cloudflare Worker (`bg-platform-staging`, `bg-platform-test`, production `better-giving-platform`; `apps/platform/cloudflare.config.ts`). `pnpm --filter platform build` (`cf build`) never touches a database. Deploy with `pnpm --filter platform deploy:staging`, `deploy:test` or `deploy:prod`, never bare `cf deploy`: each builds this Worker and `partner-api`'s from one checkout and one set of `VITE_*` values, runs `migrate`, then ships `partner-api` and `platform` via `cf deploy --prebuilt`, stopping at the first failure. `deploy:prod` sets `CLOUDFLARE_ENV=production` and migrates whichever `DATABASE_URL_UNPOOLED` is in the shell (which overrides `.env`) — never run `deploy:staging` or `deploy:test` from a shell exporting production's URL. `deploy:test` ships a PR's branch to `test.better.giving` by hand to check it before it merges to `main`, and its `migrate` step uses the shell's `DATABASE_URL_UNPOOLED` (`.env`'s dev database when unset), so set that to the test database's URL first; staging is for the hosted-site project. `docs` and `blog` also build for Cloudflare Workers.
- **partner-api** — Cloudflare Worker (`bg-partner-api-staging`, `bg-partner-api-test`, production `bg-partner-api`; `apps/partner-api/cloudflare.config.ts`). It has no deploy of its own: the platform's deploy scripts ship it, so both Workers run the same commit and the same payment client keys (both compare `/readiness` with one stored revision, and two different builds would keep changing it). Its `deploy:prebuilt` clears the variables Workers Builds sets for the platform's Worker; without that `cf` would upload the partner API over the platform. Deploying it is what sends `/api/partner/v1/*` to it, because the config declares the routes. Dropping the Worker from the code leaves those routes live, so whoever undoes it must also delete them in Cloudflare. Its secrets are set on its own Worker, to the same values as the platform's; `cf` refuses to deploy it while one is missing. A stage's first deploy therefore brings them: `CLOUDFLARE_ENV=<stage> pnpm --filter partner-api build` with the `VITE_*` values of the platform's Workers Build, then `pnpm --filter partner-api deploy:prebuilt --secrets-file <file>` (a file outside the repo, deleted afterwards).
- **nowpayments-relay** — Cloudflare Worker + Container (`bg-nowpayments-relay-sandbox` for staging and test, production `bg-nowpayments-relay`; `apps/nowpayments-relay/cloudflare.config.ts`). NOWPayments refuses requests sent from a Worker, so the platform and partner API Workers send theirs through the `NOWPAYMENTS_RELAY` Service Binding to this one, whose container sends them on to the stage's NOWPayments host. It has no public address and holds no secret. Deploy it by hand with `pnpm --filter nowpayments-relay run deploy` (without `run`, pnpm runs its own `deploy` command instead of the script; `CLOUDFLARE_ENV=production` for the live one), never from the platform's deploy scripts, and before the first platform deploy that binds it: `cf` refuses to deploy a Worker whose Service Binding names a Worker that doesn't exist. `cf dev` runs no local relay, so crypto requests fail there.
- **Vercel projects** (`angelprotocol-web-app`, `emails`, `bg-docs`, `better-giving-blog`) were disconnected from Git on 2026-12-11 and do not build on push. If `emails-preview` is deployed manually, `apps/emails-preview/vercel.json` wins (`apps/emails-preview/CLAUDE.md`). `packages/emails` has no build or deploy.
- **CI gate** — `.github/workflows/ci.yml` runs `checks`, `test`, and `gate` (green only when both pass) on pushes to `main` and manual `workflow_dispatch`. A PR gets one run on its final head (`gh workflow run ci.yml --ref <branch>`), not one per push; merge only on green CI. Workers Builds does not wait for CI on `main`. Read the workflow's comments before editing (job names are ruleset check identifiers).
- **Production migration** — Cloudflare Workers Builds runs `deploy:prod` (`better-giving-platform`) on pushes to `main` and `deploy:staging` (`bg-platform-staging`) on pushes to `staging`, both only when the push touches `apps/platform/**`, `apps/partner-api/**`, `packages/**`, `pnpm-lock.yaml`, or `package.json`, migrating via secret `DATABASE_URL_UNPOOLED` before either Worker ships. Builds of other branches run `cf workers versions create --prebuilt` (upload only, never migrate). `.github/workflows/smoke.yml` runs after the Workers Builds of `main` (production) and `staging` (`GET /`, `/api/currencies`, `/form-embed.js` with `x-smoke-key` / `SMOKE_BYPASS_KEY`) and sets commit status `smoke (<stage>)` without migrating.

## Git

- **`main` requires pull requests** (GitHub ruleset: PR required, no delete/force-push; direct push fails with GH013). Greptile reviews only when invoked with `@greptileai`. Ask before adding status-check rules.
- Base PRs on the current working branch, not hardcoded `main`, when work already has a branch.

## Never

- **Never commit a secret.** The repo is public. Gitignored env files: `.env`, `.env.local`, `.env.staging`, `.env.production`, `.env.production.local`, `.env.test.local`, `apps/platform/.env.verify`. Committed env files (`apps/platform/.env.example`, `apps/platform/.env.test`, `apps/docs/.env.example`) hold throwaway placeholders only; keep credentials out of `.cursor/*`, Dockerfiles, and docs.
- **Never use production keys or the production database.** Never point `DATABASE_URL` or `DATABASE_URL_UNPOOLED` at production or run migrate, drizzle-kit, or jobs against it. Production DDL runs only via `deploy:prod` (Workers Build on `main` or maintainer by hand), never by an agent. `.env.production` deliberately omits `DATABASE_URL_UNPOOLED`.
- **Never edit a shipped migration.** SQL, `meta/_journal.json`, and snapshots under `packages/core/.server/pg/migrations/` already on `main` are applied history — add a new migration and never edit a journal `when` (drizzle-kit skips out-of-order timestamps).
- **Do not edit CI or deploy config unless asked** — `.github/workflows/`, `cloudflare.config.ts`, `vercel.json`, and `build_output`/`build_env` in `vite.tasks.ts`. Renaming `checks`, `test`, or `gate` breaks rulesets.
- **Do not run `sanity deploy`.** Blog is the Cloudflare Worker `better-giving-blog` (`apps/blog/CLAUDE.md`); `sanity deploy` creates a separate Sanity-hosted studio.
