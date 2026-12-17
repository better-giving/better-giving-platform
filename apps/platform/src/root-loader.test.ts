import { describe, expect, it, vi } from "vitest";
import { doc_args } from "#/__tests__/fixtures/route-args";

vi.mock("#/.server/toast", () => ({ getToast: vi.fn() }));

import { reg_cookie } from "#/.server/cookie";
import { loader } from "#/root-loader";

// chromium forbids setting `cookie` on a real Request, so hand the loader the
// two members it reads
const req = (url: string, cookie?: string) =>
  ({
    url,
    headers: new Headers(cookie ? [["cookie", cookie]] : []),
  }) as unknown as Request;

/** set-cookie values a loader result carries */
const set_cookies = (res: any): string[] =>
  new Headers(res?.init?.headers ?? undefined).getSetCookie();

describe("referral attribution cookie", () => {
  it("stores ?referrer for a first-time visitor with no cookies", async () => {
    const res = await loader({
      ...doc_args(req("https://bg.test/register/welcome?referrer=ABC123")),
    } as any);

    const [set_cookie] = set_cookies(res);
    expect(set_cookie).toBeTruthy();
    const rc = await reg_cookie.parse(set_cookie!);
    expect(rc.referrer).toBe("ABC123");
  });

  it("keeps the first unexpired referrer when a second link is clicked", async () => {
    const held = await reg_cookie.serialize({
      referrer: "FIRST",
      referrer_expiry: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const res = await loader({
      ...doc_args(
        req("https://bg.test/register/welcome?referrer=SECOND", held)
      ),
    } as any);

    expect(set_cookies(res)).toHaveLength(0);
  });

  it("returns deployment runtime config without setting cookies", async () => {
    const res = (await loader({
      ...doc_args(req("https://bg.test/signup")),
    } as any)) as {
      data?: {
        turnstile_site_key?: string;
        paypal_env?: string;
        cookie_consent?: boolean;
        sentry_dsn?: string | null;
        sentry_environment?: string;
      };
    };

    expect(res.data?.turnstile_site_key).toBe("test-only-turnstile-site-key");
    expect(res.data?.paypal_env).toBe("sandbox");
    expect(res.data?.cookie_consent).toBe(false);
    expect(res.data?.sentry_dsn).toBeNull();
    expect(res.data?.sentry_environment).toBe("staging");
    expect(set_cookies(res)).toHaveLength(0);
  });

  it("reflects configured SENTRY_DSN, COOKIE_CONSENT, and PAYPAL_SDK_ENV", async () => {
    vi.stubEnv("ALLOW_TEST_KEYS", "");
    vi.stubEnv("AUTH_RATE_LIMIT", "");
    vi.stubEnv("ANVIL_TEST_MODE", "");
    vi.stubEnv("CHARIOT_API_URL", "https://api.givechariot.com");
    vi.stubEnv("NOWPAYMENTS_API_URL", "https://api.nowpayments.io/v1");
    vi.stubEnv("NOWPAYMENTS_SIMULATE", "");
    vi.stubEnv("PAYPAL_API_URL", "https://api-m.paypal.com");
    vi.stubEnv("PAYPAL_WEB_URL", "https://www.paypal.com");
    vi.stubEnv("PAYPAL_SDK_ENV", "production");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_test-only");
    vi.stubEnv("WISE_API_URL", "https://api.wise.com");
    vi.stubEnv("COOKIE_CONSENT", "on");
    vi.stubEnv("SENTRY_DSN", "https://key@bugsink.test/1");
    vi.stubEnv("STAGE", "production");
    try {
      vi.resetModules();
      const { loader: fresh_loader } = await import("#/root-loader");
      const res = (await fresh_loader({
        ...doc_args(req("https://bg.test/signup")),
      } as any)) as {
        data?: {
          paypal_env?: string;
          cookie_consent?: boolean;
          sentry_dsn?: string | null;
          sentry_environment?: string;
        };
      };

      expect(res.data?.paypal_env).toBe("production");
      expect(res.data?.cookie_consent).toBe(true);
      expect(res.data?.sentry_dsn).toBe("https://key@bugsink.test/1");
      expect(res.data?.sentry_environment).toBe("production");
      expect(set_cookies(res)).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
