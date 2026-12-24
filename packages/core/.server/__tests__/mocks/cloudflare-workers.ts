// stands in for workerd's `cloudflare:workers` under vitest
// (packages/core/config/node-tests.ts): no binding is bound, so a test that
// reaches one fails on the missing property instead of on resolving the module
export const env = {};

// the base class a Durable Object extends; a test builds the object with a
// `ctx` of its own
export class DurableObject {
  ctx: unknown;
  env: unknown;
  constructor(ctx: unknown, env: unknown) {
    this.ctx = ctx;
    this.env = env;
  }
}

// the base class a named WorkerEntrypoint extends; a test builds the object
// with a `ctx` and `env` of its own
export class WorkerEntrypoint {
  ctx: unknown;
  env: unknown;
  constructor(ctx: unknown, env: unknown) {
    this.ctx = ctx;
    this.env = env;
  }
}
