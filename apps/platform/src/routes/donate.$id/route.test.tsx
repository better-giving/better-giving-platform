import { createRoutesStub, Outlet, useLocation } from "react-router";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { seed_contribution } from "#/__tests__/fixtures/contributions";
import { seed_npo } from "#/__tests__/fixtures/funds";
import { npo, org_figures } from "#/__tests__/fixtures/org-layout";
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));

const cached_loader = vi.hoisted(() => vi.fn());
vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => cached_loader,
}));

vi.mock("#/.server/auth", () => ({
  get_session: vi.fn(async () => ({ user: undefined })),
}));

// the payment steps are not under test
vi.mock("#/components/donation", () => ({
  Steps: () => <div data-testid="steps" />,
}));

import { create_test_db } from "$/pg/test-utils/pglite";
import Page, { clientLoader, loader } from "./route";

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await cleanup();
});

afterEach(async () => {
  await cleanup();
});

describe("donate page", () => {
  test("shows the org's identity and none of its stored goal or raised total", async () => {
    const db = test_db.current!.db;
    const org = await seed_npo(db, {
      registration_number: "EIN-DONATE",
      name: "Riverside Literacy",
      tagline: "Every adult a reader.",
      published: true,
      target_number: 8000,
    });
    await seed_contribution(db, org.id, 3000);
    await seed_contribution(db, org.id, 322);

    const Stub = createRoutesStub([
      {
        path: "/donate/:id",
        Component: Page,
        HydrateFallback: () => null,
        loader,
      },
    ]);
    const screen = await render(
      <Stub initialEntries={[`/donate/${org.id}`]} />
    );

    const name = screen.getByRole("link", { name: "Riverside Literacy" });
    await expect.element(name).toBeVisible();
    await expect
      .element(screen.getByText("Every adult a reader.", { exact: true }))
      .toBeVisible();

    expect(
      org_figures(
        screen.container,
        npo({ contributions_total: 3322, contributions_count: 2 })
      )
    ).toEqual([]);
    expect(screen.container).not.toMatchTextContent(/8,000|3,322/);
  });
});

describe("donate page help line", () => {
  test("FAQs jumps within the page, keeping the program and the loaded data", async () => {
    const org = await seed_npo(test_db.current!.db, {
      registration_number: "EIN-DONATE-FAQ",
      name: "Harbor Arts",
      published: true,
    });
    const search = "?programId=6f1c2b0e-3b0a-4a39-9d36-1d7a3d4b8e11";
    const counted_loader = vi.fn(loader);

    const Stub = createRoutesStub([
      {
        Component: () => (
          <>
            <Outlet />
            <CurrentLocation />
          </>
        ),
        children: [
          {
            path: "/donate/:id",
            Component: Page,
            HydrateFallback: () => null,
            loader: counted_loader,
          },
        ],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={[`/donate/${org.id}${search}`]} />
    );

    await screen.getByRole("link", { name: "FAQs", exact: true }).click();

    await expect
      .element(screen.getByTestId("location"))
      .toHaveTextContent(`/donate/${org.id}${search}#faqs`);
    expect(counted_loader).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.id).toBe("faqs");
  });

  // only Control: the browser's own default for Shift, Meta and Alt clicks (a window, a download) navigates the test frame
  test.each(["Control"] as const)(
    "a %s-click on FAQs leaves this tab's focus alone",
    async (key) => {
      const org = await seed_npo(test_db.current!.db, {
        registration_number: `EIN-DONATE-FAQ-${key}`,
        name: "Harbor Arts",
        published: true,
      });
      const Stub = createRoutesStub([
        {
          path: "/donate/:id",
          Component: Page,
          HydrateFallback: () => null,
          loader,
        },
      ]);
      const screen = await render(
        <Stub initialEntries={[`/donate/${org.id}`]} />
      );

      await screen
        .getByRole("link", { name: "FAQs", exact: true })
        .click({ modifiers: [key] });

      expect(document.activeElement?.id).not.toBe("faqs");
    }
  );
});

describe("donate page client loader", () => {
  const args = (search: string) =>
    ({
      request: new Request(`https://better.giving/donate/7${search}`),
      serverLoader: vi.fn(async () => ({ id: 7 })),
    }) as any;

  beforeEach(() => cached_loader.mockClear());

  test("a repeat visit without a program reaches the server each time", async () => {
    const first = args("");
    const second = args("");

    await clientLoader(first);
    const again = await clientLoader(second);

    expect(first.serverLoader).toHaveBeenCalledTimes(1);
    expect(second.serverLoader).toHaveBeenCalledTimes(1);
    expect(again).toMatchObject({ id: 7, serverData: { id: 7 } });
    expect(cached_loader).not.toHaveBeenCalled();
  });

  test("an unrelated query on a visit still reaches the server", async () => {
    const a = args("?utm_source=mail");

    await clientLoader(a);

    expect(a.serverLoader).toHaveBeenCalledTimes(1);
    expect(cached_loader).not.toHaveBeenCalled();
    expect(clientLoader.hydrate).toBe(true);
  });

  test("a program visit still uses the client cache", async () => {
    const a = args("?programId=6f1c2b0e-3b0a-4a39-9d36-1d7a3d4b8e11");

    await clientLoader(a);

    expect(cached_loader).toHaveBeenCalledWith(a);
    expect(a.serverLoader).not.toHaveBeenCalled();
  });
});

function CurrentLocation() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="location">{pathname + search + hash}</output>;
}
