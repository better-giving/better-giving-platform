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

const live_providers = {
  ALLOW_TEST_KEYS: "",
  AUTH_RATE_LIMIT: "",
  ANVIL_TEST_MODE: "",
  CHARIOT_API_URL: "https://api.givechariot.com",
  NOWPAYMENTS_API_URL: "https://api.nowpayments.io",
  NOWPAYMENTS_SIMULATE: "",
  PAYPAL_API_URL: "https://api-m.paypal.com",
  PAYPAL_WEB_URL: "https://www.paypal.com",
  PAYPAL_SDK_ENV: "production",
  STRIPE_SECRET_KEY: "sk_live_test-only-not-a-real-key",
  WISE_API_URL: "https://api.wise.com",
};

describe("env: nowpayments and paypal configuration", () => {
  it("reads simulation and PayPal SDK/web settings from explicit env vars", async () => {
    const live = await load(live_providers);
    expect(live.nowpayments.simulate).toBe(false);
    expect(live.paypal.sdk_env).toBe("production");
    expect(live.paypal.web_url).toBe("https://www.paypal.com");

    const sandbox = await load({
      ALLOW_TEST_KEYS: "on",
      NOWPAYMENTS_API_URL: "https://api-sandbox.nowpayments.io/v1",
      NOWPAYMENTS_SIMULATE: "on",
      PAYPAL_API_URL: "https://api-m.sandbox.paypal.com",
      PAYPAL_WEB_URL: "https://www.sandbox.paypal.com/",
      PAYPAL_SDK_ENV: "sandbox",
    });
    expect(sandbox.nowpayments.simulate).toBe(true);
    expect(sandbox.paypal.sdk_env).toBe("sandbox");
    expect(sandbox.paypal.web_url).toBe("https://www.sandbox.paypal.com");
  });

  it("refuses invalid PAYPAL_SDK_ENV or non-https PAYPAL_WEB_URL", async () => {
    await expect(
      load({ ...live_providers, PAYPAL_SDK_ENV: "staging" })
    ).rejects.toThrow(/PAYPAL_SDK_ENV/);
    await expect(
      load({ ...live_providers, PAYPAL_WEB_URL: "http://www.paypal.com" })
    ).rejects.toThrow(/PAYPAL_WEB_URL/);
  });

  it("refuses sandbox settings, simulation, test keys, Anvil test mode, and disabled auth rate limiting when ALLOW_TEST_KEYS is off", async () => {
    await expect(
      load({
        ...live_providers,
        NOWPAYMENTS_API_URL: "https://api-sandbox.nowpayments.io",
      })
    ).rejects.toThrow(/NOWPAYMENTS_API_URL.*sandbox/);

    await expect(
      load({
        ...live_providers,
        NOWPAYMENTS_SIMULATE: "on",
      })
    ).rejects.toThrow(/NOWPAYMENTS_SIMULATE/);

    await expect(
      load({
        ...live_providers,
        PAYPAL_API_URL: "https://api-m.sandbox.paypal.com",
      })
    ).rejects.toThrow(/PAYPAL_API_URL.*sandbox/);

    await expect(
      load({
        ...live_providers,
        PAYPAL_WEB_URL: "https://www.sandbox.paypal.com",
      })
    ).rejects.toThrow(/PAYPAL_WEB_URL.*sandbox/);

    await expect(
      load({
        ...live_providers,
        PAYPAL_SDK_ENV: "sandbox",
      })
    ).rejects.toThrow(/PAYPAL_SDK_ENV.*sandbox/);

    await expect(
      load({
        ...live_providers,
        WISE_API_URL: "https://api.wise-sandbox.com",
      })
    ).rejects.toThrow(/WISE_API_URL.*sandbox/);

    await expect(
      load({
        ...live_providers,
        CHARIOT_API_URL: "https://sandboxapi.givechariot.com",
      })
    ).rejects.toThrow(/CHARIOT_API_URL.*sandbox/);

    await expect(
      load({
        ...live_providers,
        STRIPE_SECRET_KEY: "sk_test_123",
      })
    ).rejects.toThrow(/STRIPE_SECRET_KEY.*test key/);

    await expect(
      load({
        ...live_providers,
        ANVIL_TEST_MODE: "on",
      })
    ).rejects.toThrow(/ANVIL_TEST_MODE/);

    await expect(
      load({
        ...live_providers,
        AUTH_RATE_LIMIT: "off",
      })
    ).rejects.toThrow(/AUTH_RATE_LIMIT/);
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

  it("refuses Cloudflare dummy test keys when ALLOW_TEST_KEYS is off", async () => {
    await expect(
      load({
        ...live_providers,
        TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
        TURNSTILE_SECRET_KEY: "real-secret",
      })
    ).rejects.toThrow(/test keys/i);

    await expect(
      load({
        ...live_providers,
        TURNSTILE_SITE_KEY: "0x4AAAAAAGmL8kyiJ5jSFbFz",
        TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      })
    ).rejects.toThrow(/test keys/i);
  });
});

describe("env: stage-agnostic behavior flags", () => {
  it("reads EMAIL_SENDER_NAME and refuses blank", async () => {
    const env = await load({ EMAIL_SENDER_NAME: "  Better Giving 😇  " });
    expect(env.email.sender_name).toBe("Better Giving 😇");
    await expect(load({ EMAIL_SENDER_NAME: "   " })).rejects.toThrow(
      /EMAIL_SENDER_NAME/
    );
  });

  it("reads optional flags only for exact value on", async () => {
    const on = await load({
      EMAIL_OPTIONAL: "on",
      HUBSPOT_OPTIONAL: "on",
      SLACK_OPTIONAL: "on",
      ANVIL_TEST_MODE: "on",
      COOKIE_CONSENT: "on",
    });
    expect(on.email.optional).toBe(true);
    expect(on.hubspot.optional).toBe(true);
    expect(on.slack.optional).toBe(true);
    expect(on.anvil.test_mode).toBe(true);
    expect(on.app.cookie_consent).toBe(true);

    const off = await load({
      EMAIL_OPTIONAL: "",
      HUBSPOT_OPTIONAL: "true",
      SLACK_OPTIONAL: "ON",
      ANVIL_TEST_MODE: "1",
      COOKIE_CONSENT: "off",
    });
    expect(off.email.optional).toBe(false);
    expect(off.hubspot.optional).toBe(false);
    expect(off.slack.optional).toBe(false);
    expect(off.anvil.test_mode).toBe(false);
    expect(off.app.cookie_consent).toBe(false);
  });

  it("enables AUTH_RATE_LIMIT by default and disables only for off", async () => {
    expect((await load({ AUTH_RATE_LIMIT: "" })).app.auth_rate_limit).toBe(
      true
    );
    expect((await load({ AUTH_RATE_LIMIT: "on" })).app.auth_rate_limit).toBe(
      true
    );
    expect((await load({ AUTH_RATE_LIMIT: "off" })).app.auth_rate_limit).toBe(
      false
    );
  });

  it("reads SENTRY_DSN trimmed and treats blank as undefined", async () => {
    expect((await load({ SENTRY_DSN: " https://k@host/1 " })).sentry.dsn).toBe(
      "https://k@host/1"
    );
    expect((await load({ SENTRY_DSN: "   " })).sentry.dsn).toBeUndefined();
  });
});
