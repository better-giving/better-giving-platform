import { afterEach, expect, test, vi } from "vitest";

// each config imports its worker's entry for its build; the entries' own graphs
// are not what is under test
vi.mock("../../../workers/app.ts", () => ({ default: {} }));
vi.mock("../../../../partner-api/workers/app.ts", () => ({ default: {} }));

interface IWorker {
  compatibilityDate?: string;
  compatibilityFlags?: string[];
  limits?: unknown;
  observability?: unknown;
  env: Record<
    string,
    { type: string; name?: string; id?: string; value?: unknown }
  >;
}

// CLOUDFLARE_ENV picks the stage when a config is evaluated
const load = async (stage: string) => {
  vi.stubEnv("CLOUDFLARE_ENV", stage);
  vi.stubEnv("CF_PREVIEW", "");
  vi.stubEnv("WORKERS_CI_COMMIT_SHA", "1fd4c756123456789012345678901234");
  vi.resetModules();
  const platform =
    (await import("../../../cloudflare.config.ts")) as unknown as {
      default: (ctx: { isPreview: boolean }) => { worker: IWorker };
    };
  const partner =
    (await import("../../../../partner-api/cloudflare.config.ts")) as unknown as {
      default: { worker: IWorker };
    };
  return {
    platform: platform.default({ isPreview: false }).worker,
    partner: partner.default.worker,
  };
};
const of_type = (w: IWorker, type: string) =>
  Object.fromEntries(Object.entries(w.env).filter(([, b]) => b.type === type));

afterEach(() => vi.unstubAllEnvs());

// the two workers read and write the same rows, files and queue
test.each(["", "test", "production"])(
  'the partner api runs on the platform\'s settings, database, storage and queue on stage "%s"',
  async (stage) => {
    const { platform, partner } = await load(stage);
    for (const type of ["text", "r2", "hyperdrive", "worker"]) {
      expect(of_type(partner, type), type).toEqual(of_type(platform, type));
    }
    expect(of_type(partner, "queue")).toEqual({ QUEUE: platform.env.QUEUE });
    for (const key of [
      "compatibilityDate",
      "compatibilityFlags",
      "limits",
      "observability",
    ] as const) {
      expect(partner[key], key).toEqual(platform[key]);
    }
  }
);
