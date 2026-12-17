import { afterEach, expect, test, vi } from "vitest";
import { client_integrations } from "#/errors/integrations";

const init = vi.hoisted(() => vi.fn());
vi.mock("@sentry/react-router", () => ({ init }));
// the entry hydrates `document` at import; the test page has nothing to hydrate
vi.mock("react-dom/client", () => ({ hydrateRoot: vi.fn() }));

afterEach(() => {
  init.mockClear();
  vi.resetModules();
  for (const el of document.head.querySelectorAll(
    'meta[name="sentry-dsn"], meta[name="sentry-environment"]'
  )) {
    el.remove();
  }
});

test("inits sentry with the filtered integrations when the sentry-dsn meta tag is present", async () => {
  const dsn = document.createElement("meta");
  dsn.name = "sentry-dsn";
  dsn.content = "https://key@o0.ingest.sentry.io/0";
  const env = document.createElement("meta");
  env.name = "sentry-environment";
  env.content = "production";
  document.head.append(dsn, env);

  await import("./entry.client");

  expect(init).toHaveBeenCalledOnce();
  expect(init.mock.calls[0]![0]).toMatchObject({
    dsn: "https://key@o0.ingest.sentry.io/0",
    environment: "production",
    integrations: client_integrations,
  });
});

test("skips sentry init when no sentry-dsn meta tag is rendered", async () => {
  await import("./entry.client");

  expect(init).not.toHaveBeenCalled();
});
