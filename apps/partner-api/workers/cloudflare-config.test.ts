import { afterEach, describe, expect, test, vi } from "vitest";

// the config imports the worker entry for its build; the entry's own graph is
// not what is under test
vi.mock("./app.ts", () => ({ default: {} }));

interface IWorker {
  name: string;
  triggers?: { type?: string; pattern?: string; zone?: string }[];
  workersDev?: boolean;
  previewUrls?: boolean;
  env: Record<string, { type: string; value?: string }>;
}

// CLOUDFLARE_ENV picks the stage when the config is evaluated
const load = async (stage: string): Promise<IWorker> => {
  vi.stubEnv("CLOUDFLARE_ENV", stage);
  vi.stubEnv("WORKERS_CI_COMMIT_SHA", "1fd4c756123456789012345678901234");
  vi.resetModules();
  const mod = (await import("../cloudflare.config.ts")) as unknown as {
    default: { worker: IWorker };
  };
  return mod.default.worker;
};
const of_type = (w: IWorker, type: string) =>
  Object.fromEntries(Object.entries(w.env).filter(([, b]) => b.type === type));

const shell_env = process.env;
afterEach(() => {
  process.env = shell_env;
  vi.unstubAllEnvs();
});

const STAGES = [
  {
    stage: "",
    name: "bg-partner-api-staging",
    hosts: ["better-giving.dev", "www.better-giving.dev"],
    zone: "better-giving.dev",
  },
  {
    stage: "test",
    name: "bg-partner-api-test",
    hosts: ["test.better.giving"],
    zone: "better.giving",
  },
  {
    stage: "production",
    name: "bg-partner-api",
    hosts: ["better.giving", "www.better.giving"],
    zone: "better.giving",
  },
];

describe.each(STAGES)("the $name worker", ({ stage, name, hosts, zone }) => {
  test("answers its own site's partner paths and has no other address or work", async () => {
    const w = await load(stage);
    expect(w.name).toBe(name);
    expect(w.triggers).toEqual(
      hosts.map((host) =>
        expect.objectContaining({ pattern: `${host}/api/partner/v1/*`, zone })
      )
    );
    expect(w.workersDev).toBe(false);
    expect(w.previewUrls).toBe(false);
  });

  // literals, not the config's own list: a name dropped from it must fail here.
  // a worker missing one fails at the first request that reads it
  test("holds the secrets its code reads and no others", async () => {
    const secrets = Object.keys(of_type(await load(stage), "secret")).sort();
    expect(secrets).toEqual(
      [
        "APP_API_ENCRYPTION_KEY",
        "CHARIOT_API_KEY",
        "COINGECKO_API_KEY",
        "NOWPAYMENTS_API_KEY",
        "PAYPAL_CLIENT_SECRET",
        "STRIPE_SECRET_KEY",
        "WISE_API_TOKEN",
        ...(stage === "production" ? ["SLACK_BOT_TOKEN"] : []),
      ].sort()
    );
  });

  // the test env holds the platform's required keys, so a module that stops the
  // worker for want of one the config doesn't declare still loads in other tests
  test("starts with only what the config declares", async () => {
    const { env } = await load(stage);
    vi.resetModules();
    process.env = Object.fromEntries(
      Object.entries(env)
        .filter(([, b]) => b.type === "text" || b.type === "secret")
        .map(([key, b]) => [key, b.value ?? "a-secret"])
    ) as typeof process.env;
    const { partner_api } = await import("../src/app");
    expect(partner_api.routes.length).toBeGreaterThan(0);
  });
});
