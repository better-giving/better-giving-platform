// stands in for `node:async_hooks` in the browser test project. route modules
// load there with their loaders (server imports and all), and
// `.server/pg/db-pool.ts` builds an AsyncLocalStorage at import.
// nothing in a browser ever opens a scope, so no store is ever set.
export class AsyncLocalStorage<T> {
  getStore(): T | undefined {
    return undefined;
  }
  run<R>(_store: T, fn: () => R): R {
    return fn();
  }
}
