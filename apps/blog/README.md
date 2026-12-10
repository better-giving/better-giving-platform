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
- Deploy: `pnpm --filter blog exec cf deploy` (needs `cf auth login` or `CLOUDFLARE_API_TOKEN`)
- Env vars: none (projectId/dataset are hardcoded, see above)

After first deploy, add the Worker URL as a CORS origin in [Sanity manage](https://www.sanity.io/manage/project/5820hdyj/api) so the studio can reach the Content Lake.
