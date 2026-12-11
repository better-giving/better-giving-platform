import { AsyncLocalStorage } from "node:async_hooks";

interface IOpened<D> {
  db: D;
  close(): Promise<void>;
}

export interface IWaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * a db that lives for one unit of work (a request, a cron run) instead of the
 * process. workerd refuses i/o on an object created during a different
 * request, so a module-level pool serves the first request and hangs the next.
 *
 * `db` is a stand-in that resolves, on every property read, to the db of the
 * scope the caller is running in, so modules keep importing one `db`.
 */
export function create_db_scope<D extends object>(open: () => IOpened<D>) {
  // built on first use, not at import: route modules also load in the browser
  // (their loaders ride along, and tests render them there), where
  // `node:async_hooks` is a stub that throws when read. nothing in a browser
  // ever opens a scope.
  let storage: AsyncLocalStorage<D> | undefined;
  const als = () => {
    storage ??= new AsyncLocalStorage<D>();
    return storage;
  };

  const db = new Proxy({} as D, {
    get(_, key) {
      const scoped = als().getStore();
      if (!scoped) {
        throw new Error(
          "db used outside a request: wrap the work in with_db_scope (.server/pg/db.ts)"
        );
      }
      const value = Reflect.get(scoped, key, scoped);
      return typeof value === "function" ? value.bind(scoped) : value;
    },
  });

  /**
   * runs `fn` with a db of its own and closes that db through `ctx.waitUntil`
   * once `fn` settles — or, when `fn` returns a Response with a body, once that
   * body is fully sent or cancelled, since deferred loader data keeps querying
   * while the document streams.
   */
  async function with_db_scope<T>(ctx: IWaitUntil, fn: () => Promise<T>) {
    const opened = open();
    let result: T;
    try {
      result = await als().run(opened.db, fn);
    } catch (error) {
      ctx.waitUntil(opened.close());
      throw error;
    }
    if (!(result instanceof Response) || !result.body) {
      ctx.waitUntil(opened.close());
      return result;
    }
    const { readable, writable } = new TransformStream();
    // pipeTo settles when the body ends, errors, or the client goes away
    const sent = result.body.pipeTo(writable).catch(() => {});
    ctx.waitUntil(sent.then(() => opened.close()));
    return new Response(readable, result) as T;
  }

  return { db, with_db_scope };
}
