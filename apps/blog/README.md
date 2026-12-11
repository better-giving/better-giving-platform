# blog

Sanity Studio backing the `better-giving` web app's `/blog`.

- projectId + dataset: hardcoded in three places that change together: `sanity.config.ts`,
  `sanity.cli.ts`, and `packages/types/blog/project.ts` (the copy the web app reads)
- manage: https://www.sanity.io/manage/project/5820hdyj

## Local

From the repo root:

```sh
pnpm install
pnpm --filter blog dev   # http://localhost:3333
```

## Deploy

### Cloudflare Workers (studio host)

The studio is a static SPA served by Workers Static Assets as the Worker
`better-giving-blog` (`cloudflare.config.ts`, with the single-page-application
fallback so deep links load the studio).

- Build: `pnpm --filter blog build:cf` runs `sanity build` (into `dist`), then
  `cf build`, which repackages `dist` into `.cloudflare/output`
- Deploy: `pnpm --filter blog exec cf deploy ./dist` (needs `cf auth login` or
  `CLOUDFLARE_API_TOKEN`). It uploads the `dist` folder as an assets-only Worker with
  the settings from `cloudflare.config.ts`. `pnpm build` is what refreshes `dist`, so
  run it right before every deploy or an older studio ships.
- Env vars: none (projectId/dataset are hardcoded, see above)

After first deploy, add the Worker URL as a CORS origin in [Sanity manage](https://www.sanity.io/manage/project/5820hdyj/api) with **Allow credentials** enabled, so the studio can reach the Content Lake. Without credentials, sign-in fails with a CORS error.

### Vercel (retiring)

The Vercel project `better-giving-blog` stays linked until the Workers cutover and
still builds the studio from `main`, so both hosts are live until then. Its settings:

- Framework preset: **Other**
- Install: `pnpm install`
- Build: `pnpm build`
- Output dir: `dist`
- Env vars: none
