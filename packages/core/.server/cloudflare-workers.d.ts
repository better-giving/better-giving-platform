// the bindings `import { env } from "cloudflare:workers"` carries, declared by
// hand for the same reason `cloudflare.ts` hand-declares its context: the
// generated runtime types are not loaded in this project. the entries are
// what apps/platform's cloudflare.config.ts binds; apps/partner-api's binds
// neither AI nor EMAIL.
declare module "cloudflare:workers" {
  export const env: {
    AI: import("./cloudflare-ai").IAiBinding;
    UPLOADS_BUCKET: import("./r2-store").IR2Bucket;
    DOCS_BUCKET: import("./r2-store").IR2Bucket;
    EMAIL: import("./email-binding").IEmailBinding;
    HYPERDRIVE: import("./cloudflare").IWorkerEnv["HYPERDRIVE"];
    HOSTING_CONTROL?: import("./cloudflare").IFetcherBinding;
    TENANT_INGRESS?: import("./cloudflare").IFetcherBinding;
    NOWPAYMENTS_RELAY?: import("./cloudflare").IFetcherBinding;
  };

  // the part of the Durable Object base class this project's objects use
  export class DurableObject<TEnv = unknown> {
    ctx: {
      storage: {
        get<T>(key: string): Promise<T | undefined>;
        put<T>(key: string, value: T): Promise<void>;
      };
    };
    env: TEnv;
    constructor(ctx: DurableObject["ctx"], env: TEnv);
  }

  // the part of the WorkerEntrypoint base class this project's entrypoints use
  export class WorkerEntrypoint<TEnv = unknown, TProps = unknown> {
    ctx: import("./cloudflare").IWorkerCtx & { props?: TProps };
    env: TEnv;
    constructor(
      ctx: import("./cloudflare").IWorkerCtx & { props?: TProps },
      env: TEnv
    );
  }
}
