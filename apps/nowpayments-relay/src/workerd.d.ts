// the part of workerd's `cloudflare:workers` this app uses, declared by hand
// as packages/core/.server/cloudflare-workers.d.ts does: the generated runtime
// types are not loaded in this repo. under vitest the module is
// packages/core/.server/__tests__/mocks/cloudflare-workers.ts
declare module "cloudflare:workers" {
  interface IContainer {
    readonly running: boolean;
    start(options: {
      image: string;
      instance: string;
      enableInternet: boolean;
      env: Record<string, string>;
      entrypoint: string[];
      labels: Record<string, string>;
    }): void;
    /** null when none is running; `image` is empty while one is starting */
    inspect(): Promise<{
      image: string;
      labels: Record<string, string>;
    } | null>;
    setInactivityTimeout(ms: number): Promise<void>;
    destroy(): Promise<void>;
    monitor(): Promise<void>;
    getTcpPort(port: number): {
      fetch(url: string, init?: RequestInit): Promise<Response>;
    };
  }

  export class DurableObject<TEnv = unknown> {
    ctx: {
      container?: IContainer;
      waitUntil(promise: Promise<unknown>): void;
    };
    env: TEnv;
    constructor(ctx: DurableObject["ctx"], env: TEnv);
  }
}
