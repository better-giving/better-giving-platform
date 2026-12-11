// stands in for workerd's `cloudflare:workers` under vitest (vite.config.ts):
// no binding is bound, so a test that reaches one fails on the missing
// property instead of on resolving the module
export const env = {};
