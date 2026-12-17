import { afterEach, describe, expect, it, vi } from "vitest";
import { OPTIONAL_KEYS, SERVER_KEYS } from "@/env";
import { ALCHEMY_CHAINS } from "./alchemy-webhook/types";

const load = async (o: Record<string, string>) => {
  for (const [k, v] of Object.entries(o)) vi.stubEnv(k, v);
  vi.resetModules();
  return import("./env");
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("env: nowpayments host", () => {
  it("sandbox is read off the api host, not the stage", async () => {
    const prod = await load({
      STAGE: "production",
      NOWPAYMENTS_API_URL: "https://api.nowpayments.io",
    });
    expect(prod.nowpayments.is_sandbox).toBe(false);

    const staging = await load({
      STAGE: "staging",
      NOWPAYMENTS_API_URL: "https://api-sandbox.nowpayments.io/v1",
    });
    expect(staging.nowpayments.is_sandbox).toBe(true);
  });

  it("production on the sandbox host refuses to boot", async () => {
    await expect(
      load({
        STAGE: "production",
        NOWPAYMENTS_API_URL: "https://api-sandbox.nowpayments.io",
      })
    ).rejects.toThrow(/sandbox/);
  });

  it("a missing BASE_URL refuses to boot", async () => {
    await expect(load({ BASE_URL: "" })).rejects.toThrow(/BASE_URL/);
  });
});

describe("env: BASE_URL", () => {
  it.each([
    ["https://better.giving/", "https://better.giving"],
    ["https://better.giving//", "https://better.giving"],
    ["https://better.giving", "https://better.giving"],
  ])("%s reads as %s", async (raw, expected) => {
    const env = await load({ BASE_URL: raw });
    expect(env.base_url).toBe(expected);
  });
});

describe("env: SITE_DOMAIN", () => {
  it("absent SITE_DOMAIN refuses to boot", async () => {
    vi.stubEnv("SITE_DOMAIN", undefined);
    vi.resetModules();
    await expect(import("./env")).rejects.toThrow(/SITE_DOMAIN is not set/);
  });

  it.each(["", "   "])("missing or blank (%j) refuses to boot", async (raw) => {
    await expect(load({ SITE_DOMAIN: raw })).rejects.toThrow(
      /SITE_DOMAIN is not set/
    );
  });

  it.each([
    "https://better-giving.dev",
    "http://better-giving.dev",
    "better-giving.dev/",
    "better-giving.dev/path",
    ".better-giving.dev",
    "better-giving.dev.",
    "better-giving.dev:443",
    "127.0.0.1",
    "localhost",
    "a..b",
  ])("%j refuses to boot: must be a bare domain", async (raw) => {
    await expect(load({ SITE_DOMAIN: raw })).rejects.toThrow(
      /SITE_DOMAIN must be a bare domain/
    );
  });

  it.each([
    ["better.giving", "better.giving"],
    ["better-giving.dev", "better-giving.dev"],
    ["  BETTER-GIVING.DEV ", "better-giving.dev"],
  ])("%j reads as %s", async (raw, expected) => {
    const env = await load({ SITE_DOMAIN: raw });
    expect(env.site_domain).toBe(expected);
  });
});

describe("env: alchemy signing keys", () => {
  it.each(Object.entries(ALCHEMY_CHAINS))(
    "%s reads its key from the env var its chain names",
    async (chain_id, { signing_key_env }) => {
      const env = await load({ [signing_key_env]: `key-of-${chain_id}` });
      expect(env.alchemy_signing_key).toEqual(
        expect.objectContaining({ [chain_id]: `key-of-${chain_id}` })
      );
    }
  );

  it("every chain's key is a declared, optional server key", () => {
    const names = Object.values(ALCHEMY_CHAINS).map((c) => c.signing_key_env);
    expect(OPTIONAL_KEYS).toEqual(expect.arrayContaining(names));
    expect(SERVER_KEYS).toEqual(expect.arrayContaining(names));
  });
});

describe("env: owed deductions", () => {
  it("are on only for the value on", async () => {
    expect((await load({ OWED_DEDUCTIONS: "on" })).owed_deductions).toBe(true);
  });

  // an optional key's usual test is truthiness, which would read these as on
  it.each(["", "off", "false", "0", "ON", "true"])(
    "%j leaves them off",
    async (value) => {
      const env = await load({ OWED_DEDUCTIONS: value });
      expect(env.owed_deductions).toBe(false);
    }
  );
});

describe("env: stripe connect routing", () => {
  it("is on only for the value on", async () => {
    const env = await load({ STRIPE_CONNECT_ROUTING: "on" });
    expect(env.stripe.connect_routing).toBe(true);
  });

  it.each(["", "off", "false", "0", "ON", "true", "on "])(
    "%j leaves it off",
    async (value) => {
      const env = await load({ STRIPE_CONNECT_ROUTING: value });
      expect(env.stripe.connect_routing).toBe(false);
    }
  );

  it("is off when absent", async () => {
    vi.stubEnv("STRIPE_CONNECT_ROUTING", undefined);
    vi.resetModules();
    const env = await import("./env");
    expect(env.stripe.connect_routing).toBe(false);
  });
});

describe("env: HOSTING_URL", () => {
  it.each(["hosting.better.giving", "http://hosting.better.giving", "ftp://h"])(
    "%j refuses to boot: the bearer token rides only on https",
    async (url) => {
      await expect(load({ HOSTING_URL: url })).rejects.toThrow(/HOSTING_URL/);
    }
  );

  it("an https url is read trimmed", async () => {
    const env = await load({ HOSTING_URL: " https://hosting.better.giving " });
    expect(env.hosting.url).toBe("https://hosting.better.giving");
  });

  it("the url and the token are both read", async () => {
    const env = await load({
      HOSTING_URL: "https://hosting.better.giving",
      HOSTING_TOKEN: "tok",
    });
    expect(env.hosting).toEqual({
      url: "https://hosting.better.giving",
      token: "tok",
    });
  });

  it("blank leaves hosting off", async () => {
    const env = await load({ HOSTING_URL: " " });
    expect(env.hosting.url).toBeUndefined();
  });
});

describe("env: AI_GATEWAY_ID", () => {
  it("reads the gateway id trimmed", async () => {
    const env = await load({ AI_GATEWAY_ID: "  bg-platform-staging  " });
    expect(env.ai_gateway.id).toBe("bg-platform-staging");
  });

  it.each(["", "   "])("blank (%j) reads as undefined", async (raw) => {
    const env = await load({ AI_GATEWAY_ID: raw });
    expect(env.ai_gateway.id).toBeUndefined();
  });
});

describe("env: Turnstile", () => {
  it("reads trimmed site_key and secret_key", async () => {
    const env = await load({
      TURNSTILE_SITE_KEY: " 0xSITE ",
      TURNSTILE_SECRET_KEY: " 0xSECRET ",
    });
    expect(env.turnstile).toEqual({
      site_key: "0xSITE",
      secret_key: "0xSECRET",
    });
  });

  it("refuses to boot when TURNSTILE_SITE_KEY is missing", async () => {
    await expect(load({ TURNSTILE_SITE_KEY: "" })).rejects.toThrow(
      /TURNSTILE_SITE_KEY/
    );
  });

  it("leaves secret_key undefined when blank so unrelated routes still boot", async () => {
    const env = await load({ TURNSTILE_SECRET_KEY: "   " });
    expect(env.turnstile.secret_key).toBeUndefined();
  });

  it("refuses Cloudflare dummy test keys in production", async () => {
    await expect(
      load({
        STAGE: "production",
        NOWPAYMENTS_API_URL: "https://api.nowpayments.io",
        TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
        TURNSTILE_SECRET_KEY: "real-secret",
      })
    ).rejects.toThrow(/test keys/i);

    await expect(
      load({
        STAGE: "production",
        NOWPAYMENTS_API_URL: "https://api.nowpayments.io",
        TURNSTILE_SITE_KEY: "0x4AAAAAAGmL8kyiJ5jSFbFz",
        TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      })
    ).rejects.toThrow(/test keys/i);
  });
});
