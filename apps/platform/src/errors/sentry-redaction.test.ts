import { afterEach, describe, expect, test, vi } from "vitest";
import {
  FILTERED_HEADERS,
  SECRETS,
  vercel_event,
} from "#/__tests__/fixtures/sentry-request";

// both entries' `Sentry.init`, captured instead of run
const init = vi.hoisted(() => vi.fn());
// stands in for the integration so the test can read the options it was built with
const requestDataIntegration = vi.hoisted(() =>
  vi.fn((options: unknown) => ({ name: "RequestData", options }))
);
vi.mock("@sentry/react-router", () => ({ init, requestDataIntegration }));
vi.mock("#/errors/sentry.server", () => ({ init, requestDataIntegration }));
const server_env = vi.hoisted(() => ({
  sentry: {
    dsn: "https://key@o0.ingest.sentry.io/0" as string | undefined,
  },
  stage: "production",
}));
vi.mock("$/env", () => server_env);
// what `handleError` hands on, captured instead of sent
const report_error = vi.hoisted(() => vi.fn());
vi.mock("#/errors/report", () => ({ report_error, report_unhandled: vi.fn() }));
// the client entry hydrates `document` at import; nothing here to hydrate
vi.mock("react-dom/client", () => ({ hydrateRoot: vi.fn() }));

const TOKEN = "Ab1_Cd2-Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2Yz3ab";
const PATH = `/photo-upload?token=${TOKEN}`;

/** an event carrying the token everywhere a page's url lands */
const event = () => ({
  message: `failed on ${PATH}`,
  request: { url: `https://bg.test${PATH}&x=1` },
  exception: { values: [{ value: `POST ${PATH} 500` }] },
  breadcrumbs: [{ category: "navigation", data: { to: PATH } }],
});

type Options = Record<string, unknown>;

async function options_of(entry: () => Promise<unknown>): Promise<Options> {
  init.mockClear();
  vi.resetModules();
  await entry();
  expect(init).toHaveBeenCalledOnce();
  return init.mock.calls[0]![0] as Options;
}

/** every hook the init sets on outgoing data must strip the token;
 * `beforeSend` is the one an error report always passes through */
function expect_redacting(options: Options) {
  expect(options.beforeSend).toBeTypeOf("function");
  const hooks = [
    "beforeSend",
    "beforeSendTransaction",
    "beforeBreadcrumb",
    "beforeSendLog",
  ] as const;
  for (const hook of hooks) {
    const fn = options[hook] as
      | ((x: unknown, hint?: unknown) => unknown)
      | undefined;
    if (!fn) continue;
    const input =
      hook === "beforeBreadcrumb" ? event().breadcrumbs[0] : event();
    const out = JSON.stringify(fn(input, {}));
    expect(out, hook).not.toContain(TOKEN);
    expect(out, hook).toContain("/photo-upload?token=[redacted]");
  }
  const reset_event = {
    message: `failed on /login/reset?type=set-password&email=a%40b.co&token=${TOKEN}`,
    request: {
      url: `https://bg.test/login/reset?type=set-password&email=a%40b.co&token=${TOKEN}`,
    },
  };
  const reset_out = JSON.stringify(
    (options.beforeSend as (x: unknown, hint?: unknown) => unknown)(
      reset_event,
      {}
    )
  );
  expect(reset_out).not.toContain(TOKEN);
  expect(reset_out).toContain("token=[redacted]");
}

/** both hooks a server event leaves through must filter the request's
 * secrets; a hook missing from the init fails here */
function expect_scrubbing_request(options: Options) {
  for (const hook of ["beforeSend", "beforeSendTransaction"] as const) {
    const fn = options[hook] as
      | ((x: unknown, hint?: unknown) => unknown)
      | undefined;
    expect(fn, hook).toBeTypeOf("function");
    const out = fn!({ ...event(), ...vercel_event() }, {}) as {
      request: { headers: unknown; cookies: unknown };
    };
    const json = JSON.stringify(out);
    for (const secret of SECRETS) {
      expect(json, `${hook}: ${secret}`).not.toContain(secret);
    }
    expect(out.request.headers, hook).toEqual(FILTERED_HEADERS);
    expect(out.request.cookies, hook).toEqual({
      "__Secure-better-auth.session_token": "[Filtered]",
      theme: "[Filtered]",
    });
  }
}

describe("every Sentry setup strips photo upload tokens before sending", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("the server's, which also filters request headers, cookies and credential query params", async () => {
    server_env.sentry.dsn = "https://key@o0.ingest.sentry.io/0";
    const options = await options_of(() => import("../entry.server"));
    expect(options.dsn).toBe("https://key@o0.ingest.sentry.io/0");
    expect(options.environment).toBe("production");
    expect_redacting(options);
    expect(options.sendDefaultPii).toBe(false);
    expect_scrubbing_request(options);
    // the SDK must not collect cookies or the body at all; for those the hooks are the second line
    expect(options.integrations).toContainEqual({
      name: "RequestData",
      options: {
        include: expect.objectContaining({ cookies: false, data: false }),
      },
    });
  });

  test("the server skips Sentry.init when SENTRY_DSN is absent", async () => {
    server_env.sentry.dsn = undefined;
    try {
      init.mockClear();
      vi.resetModules();
      await import("../entry.server");
      expect(init).not.toHaveBeenCalled();
    } finally {
      server_env.sentry.dsn = "https://key@o0.ingest.sentry.io/0";
    }
  });

  test("the server's handleError reports the url with credential params filtered", async () => {
    const { handleError } = await import("../entry.server");
    report_error.mockClear();
    handleError(new Error("boom"), {
      request: new Request("https://bg.test/api/x?page=2&token=zz-tok-zz"),
    });
    expect(report_error).toHaveBeenCalledWith(expect.any(Error), {
      method: "GET",
      url: "https://bg.test/api/x?page=2&token=[Filtered]",
    });
  });

  test("the browser's", async () => {
    vi.stubGlobal("window", { addEventListener: vi.fn() });
    vi.stubGlobal("document", {
      querySelector: (selector: string) =>
        selector === 'meta[name="sentry-dsn"]'
          ? { getAttribute: () => "https://key@o0.ingest.sentry.io/0" }
          : selector === 'meta[name="sentry-environment"]'
            ? { getAttribute: () => "production" }
            : null,
    });
    const options = await options_of(() => import("../entry.client"));
    expect(options.sendDefaultPii).toBe(false);
    expect_redacting(options);
  });
});
