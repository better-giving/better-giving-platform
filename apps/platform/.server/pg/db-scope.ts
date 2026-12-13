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
 *
 * `standalone` is for a script run by node (a job, a backfill) that never
 * opens a scope: outside one, `db` is a single db it opens on first read and
 * keeps, until its pool ends (`release`, called by the opener when it does) and
 * the next read opens a fresh one. leave it out on workerd, where a db outside
 * a request must throw.
 */
export function create_db_scope<D extends object>(
  open: () => IOpened<D> | Promise<IOpened<D>>,
  standalone?: (release: () => void) => IOpened<D>
) {
  const als = new AsyncLocalStorage<D>();
  let shared: IOpened<D> | undefined;

  const db = new Proxy({} as D, {
    get(_, key) {
      let scoped = als.getStore();
      if (!scoped && standalone) {
        if (!shared) {
          // an end called twice on a pool already replaced must not forget
          // the pool that replaced it
          const opened: IOpened<D> = standalone(() => {
            if (shared === opened) shared = undefined;
          });
          shared = opened;
        }
        scoped = shared.db;
      }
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
    // a scope may open its db asynchronously (a driver loaded on demand)
    const opened = await open();
    let result: T;
    try {
      result = await als.run(opened.db, fn);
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
