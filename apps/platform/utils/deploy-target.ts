// the one build-time switch between the two server targets, read by
// vite.config.ts and react-router.config.ts. unset builds for vercel (node);
// `DEPLOY_TARGET=cloudflare` builds a worker. runtime code never reads it: a
// module that differs per target is picked by the `workerd` resolve condition
// (package.json `imports`), which the cloudflare plugin sets.
//
// read from the shell at import, before check_env merges any `.env*` file, so
// a `.env` can't flip the target.
//
// any other value throws, so a typo can't fall through to a vercel build that
// then deploys as a worker.
export const is_cloudflare = ((v: string | undefined) => {
  if (!v?.trim()) return false;
  if (v === "cloudflare") return true;
  throw new Error(`DEPLOY_TARGET=${v} must be "cloudflare" or unset`);
})(process.env.DEPLOY_TARGET);
