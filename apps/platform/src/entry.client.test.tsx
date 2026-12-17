import { isValidElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { client_integrations } from "#/errors/integrations";
import { read_sentry_meta, SentryConfigContext } from "#/errors/sentry-config";

const init = vi.hoisted(() => vi.fn());
const hydrate_root = vi.hoisted(() => vi.fn());
vi.mock("@sentry/react-router", () => ({ init }));
// the entry hydrates `document` at import; the test page has nothing to hydrate
vi.mock("react-dom/client", () => ({ hydrateRoot: hydrate_root }));

import { hydrate_client } from "./entry.client";

function add_meta(name: string, content: string) {
  const el = document.createElement("meta");
  el.name = name;
  el.content = content;
  document.head.append(el);
}

beforeEach(() => {
  init.mockClear();
  hydrate_root.mockClear();
  vi.spyOn(window, "addEventListener").mockImplementation(() => {});
});

afterEach(() => {
  for (const el of document.head.querySelectorAll(
    'meta[name="sentry-dsn"], meta[name="sentry-environment"]'
  )) {
    el.remove();
  }
});

test("skips sentry init and hydrates with a null dsn when no sentry-dsn meta tag is rendered", async () => {
  hydrate_client();

  expect(init).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(hydrate_root).toHaveBeenCalledOnce());
  const strict_tree = hydrate_root.mock.calls[0]![1] as ReactElement<{
    children: ReactElement<{ value: unknown }>;
  }>;
  expect(isValidElement(strict_tree.props.children)).toBe(true);
  expect(strict_tree.props.children.type).toBe(SentryConfigContext);
  expect(strict_tree.props.children.props.value).toStrictEqual({
    dsn: null,
    environment: undefined,
  });
});

test("inits sentry with the filtered integrations and hydrates with the same context when the sentry-dsn meta tag is present", async () => {
  add_meta("sentry-dsn", "https://key@o0.ingest.sentry.io/0");
  add_meta("sentry-environment", "production");

  hydrate_client();

  expect(init).toHaveBeenCalledOnce();
  expect(init.mock.calls[0]![0]).toMatchObject({
    dsn: "https://key@o0.ingest.sentry.io/0",
    environment: "production",
    integrations: client_integrations,
  });
  await vi.waitFor(() => expect(hydrate_root).toHaveBeenCalledOnce());
  const strict_tree = hydrate_root.mock.calls[0]![1] as ReactElement<{
    children: ReactElement<{ value: unknown }>;
  }>;
  expect(isValidElement(strict_tree.props.children)).toBe(true);
  expect(strict_tree.props.children.type).toBe(SentryConfigContext);
  expect(strict_tree.props.children.props.value).toStrictEqual({
    dsn: "https://key@o0.ingest.sentry.io/0",
    environment: "production",
  });
});

describe("read_sentry_meta", () => {
  test("trims whitespace around meta tag values", () => {
    add_meta("sentry-dsn", "  https://key@o0.ingest.sentry.io/0  ");
    add_meta("sentry-environment", "  production  ");

    expect(read_sentry_meta()).toStrictEqual({
      dsn: "https://key@o0.ingest.sentry.io/0",
      environment: "production",
    });
  });

  test("collapses whitespace-only dsn and environment values to null and undefined", () => {
    add_meta("sentry-dsn", "   ");
    add_meta("sentry-environment", "   ");

    expect(read_sentry_meta()).toStrictEqual({
      dsn: null,
      environment: undefined,
    });
  });

  test("returns a valid dsn with undefined environment when sentry-environment is omitted", () => {
    add_meta("sentry-dsn", "https://key@o0.ingest.sentry.io/0");

    expect(read_sentry_meta()).toStrictEqual({
      dsn: "https://key@o0.ingest.sentry.io/0",
      environment: undefined,
    });
  });
});
