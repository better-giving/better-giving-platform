import { AskHost } from "@better-giving/ui";
import { eq } from "drizzle-orm";
import { HttpResponse, http } from "msw";
import { createRoutesStub, Link, Outlet, useFetcher } from "react-router";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { mswWorker } from "#/setup-tests-browser";
import { admin_ctx } from "$/auth/test-utils";
import { npo_get, project_registration_number } from "$/pg/queries/npo";
import { npos } from "$/pg/schema/npo";
import { create_test_db, type TestDb } from "$/pg/test-utils/pglite";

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

vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock({
    session: { user: undefined },
  })
);

vi.mock("#/.server/toast", () => ({
  dataWithSuccess: vi.fn((d: unknown) => d),
  dataWithError: vi.fn((d: unknown) => d),
}));

vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));

vi.mock("#/.server/funds", () => ({
  get_funds_npo_memberof: vi.fn(async () => []),
}));

import MarketplacePage, {
  loader as marketplace_loader,
} from "#/routes/_app.marketplace/route";
import ProfilePage, {
  loader as profile_loader,
} from "#/routes/org.$org._index/route";
import type { INpoUpdate } from "@/npo";
import { action, loader } from "../api";
import OrganizationPage from "../route";

const NPO_SEED: Omit<typeof npos.$inferInsert, "id"> = {
  registration_number: "EIN123456",
  name: "Test Charity",
  endow_designation: "Charity",
  hq_country: "United States",
  tagline: "Helping the world",
  image: "https://example.com/banner.jpg",
  logo: "https://example.com/logo.jpg",
  card_img: "https://example.com/card.jpg",
  overview_pt: "Test charity overview text.",
  overview_v2: "Test charity overview text.",
  active_in_countries: [],
  published: true,
  active: true,
  street_address: "123 Main St",
  url: "https://example.org",
};

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  await test_db.current!.db.delete(npos);
  vi.restoreAllMocks();
  // msw handlers for profile page SWR calls
  mswWorker.use(
    http.get("/api/me", () => HttpResponse.json(null, { status: 401 })),
    http.get("/api/npo/:id/donors", () =>
      HttpResponse.json({ items: [], next: null })
    )
  );
});

async function seed_npo(
  overrides: Partial<Omit<typeof npos.$inferInsert, "id">> = {}
) {
  const [row] = await test_db
    .current!.db.insert(npos)
    .values({ ...NPO_SEED, ...overrides })
    .returning();
  return row!;
}

function stub(npo_id: number, route_action: unknown = action) {
  return createRoutesStub([
    {
      path: "/admin/:id/organization",
      Component: OrganizationPage,
      HydrateFallback: () => null,
      loader: loader as any,
      action: route_action as any,
      middleware: [
        async ({ context }, next) => {
          context.set(admin_ctx, npo_id);
          return next();
        },
      ],
    },
  ]);
}

async function render_org(npo_id: number, route_action: unknown = action) {
  const Stub = stub(npo_id, route_action);
  return render(<Stub initialEntries={[`/admin/${npo_id}/organization`]} />);
}

async function render_profile(npo_id: number) {
  const npo = await npo_get(npo_id);
  const Stub = createRoutesStub([
    {
      path: "/org/:org",
      Component: ProfilePage as any,
      HydrateFallback: () => null,
      loader: profile_loader as any,
    },
  ]);

  return await render(
    <Stub initialEntries={[`/org/${npo?.slug || npo_id}`]} />
  );
}

async function render_marketplace() {
  const Stub = createRoutesStub([
    {
      path: "/marketplace",
      Component: MarketplacePage,
      HydrateFallback: () => null,
      loader: marketplace_loader,
    },
  ]);

  return await render(<Stub initialEntries={["/marketplace"]} />);
}

type Screen = Awaited<ReturnType<typeof render_org>>;

/** a set link stays in its field, disabled, and reads as a link with a copy button */
async function expect_locked(screen: Screen, slug: string) {
  await expect
    .element(
      screen.getByRole("link", { name: new RegExp(`/org/${slug}$`) }).first()
    )
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Copy page link" }))
    .toBeVisible();
  const field = screen.getByLabelText("Organization slug");
  await expect.element(field).toBeDisabled();
  await expect.element(field).toHaveValue(slug);
  expect(screen.getByText(/Can't change once set/).query()).toBeNull();
  await expect
    .element(screen.getByRole("link", { name: new RegExp(`/donate/${slug}$`) }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Copy donate link" }))
    .toBeVisible();
}

function free_slug() {
  const og = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/npos/")) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return og(input, init as RequestInit);
  });
}

async function post(npo_id: number, body: { slug: string; tagline?: string }) {
  await cleanup();
  const Stub = createRoutesStub([
    {
      path: "/admin/:id/organization",
      Component: function Poster() {
        const f = useFetcher<{ ok: boolean; error?: string }>();
        return (
          <>
            <button
              type="button"
              onClick={() =>
                f.submit(body, { method: "post", encType: "application/json" })
              }
            >
              save
            </button>
            <p>{f.data?.error}</p>
          </>
        );
      },
      action: action as any,
      middleware: [
        async ({ context }, next) => {
          context.set(admin_ctx, npo_id);
          return next();
        },
      ],
    },
  ]);
  const screen = await render(
    <Stub initialEntries={[`/admin/${npo_id}/organization`]} />
  );
  await screen.getByRole("button", { name: "save" }).click();
  return screen;
}

describe("organization — slug unset", () => {
  it("can be set, then shows locked", async () => {
    free_slug();
    const npo = await seed_npo();
    const screen = await render_org(npo.id);
    const slug = screen.getByLabelText("Organization slug");
    await expect.element(slug).toBeEnabled();
    await expect.element(slug).toHaveAttribute("placeholder", "test-charity");

    await slug.fill("acme-org");
    expect(
      screen
        .getByText("Logo of your organization")
        .element()
        .getAttribute("data-required")
    ).toBe("true");
    await screen.getByRole("button", { name: "Save organization" }).click();
    const cancel = screen.getByRole("button", { name: "Cancel", exact: true });
    await expect
      .element(
        screen.getByRole("heading", {
          name: "Lock your Better Giving page link?",
        })
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText("Your Better Giving page link can't be changed later.")
      )
      .toBeVisible();
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(cancel.element());
    });
    (
      screen
        .getByRole("button", { name: "Save", exact: true })
        .element() as HTMLElement
    ).click();

    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.slug).toBe("acme-org")
    );
    await expect_locked(screen, "acme-org");
  });

  it("previews the Better Giving page link as the slug is typed", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);
    const slug = screen.getByLabelText("Organization slug");
    await expect
      .element(
        screen.getByText(
          new RegExp(
            `^Your campaign URLs use https?://[^/]+/org/${npo.id}/your-campaign until you set an org slug$`
          )
        )
      )
      .toBeVisible();

    await slug.fill("acme-org");
    await expect
      .element(
        screen.getByText(
          /^Your org slug will be part of your campaign URLs, like https?:\/\/[^/]+\/org\/acme-org\/your-campaign$/
        )
      )
      .toBeVisible();
    // no tooltip, no prefix inside the input, no hidden description
    expect(screen.getByRole("button", { name: /slug/i }).query()).toBeNull();
    expect(screen.getByText("better.giving/org/").query()).toBeNull();
    await expect.element(slug).not.toHaveAccessibleDescription(/short name/);
  });

  it("focuses the logo before a later invalid field", async () => {
    const npo = await seed_npo({ logo: "" });
    const screen = await render_org(npo.id);
    const reg = screen.getByLabelText(/ein.*registration/i);
    await expect.element(reg).toBeVisible();
    await reg.fill("NEW999");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByLabelText("Logo of your organization").element()
      );
    });
    expect((await npo_get(npo.id))?.registration_number).toBe("EIN123456");
  });

  it("a first slug beside an invalid website focuses the website and asks nothing", async () => {
    free_slug();
    const npo = await seed_npo();
    const screen = await render_org(npo.id);
    await screen.getByLabelText("Organization slug").fill("acme-org");
    const website = screen.getByLabelText("Website of your organization");
    // a port that is not a number: chromium's parser escapes a space in a
    // host, so a spaced name would pass
    await website.fill("acme.example:web");
    await screen.getByRole("button", { name: "Save organization" }).click();

    await expect.element(website).toHaveFocus();
    await expect.element(screen.getByText("invalid url")).toBeVisible();
    expect(
      screen
        .getByRole("heading", { name: "Lock your Better Giving page link?" })
        .query()
    ).toBeNull();

    // fixed, the same press asks to lock
    await website.fill("acme.example");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await expect
      .element(
        screen.getByRole("heading", {
          name: "Lock your Better Giving page link?",
        })
      )
      .toBeVisible();
  });

  it("asks before the first slug and cancel leaves it unset", async () => {
    free_slug();
    const npo = await seed_npo();
    const screen = await render_org(npo.id);
    await screen.getByLabelText("Organization slug").fill("acme-org");
    await screen.getByRole("button", { name: "Save organization" }).click();
    const cancel = screen.getByRole("button", { name: "Cancel", exact: true });
    await expect.element(cancel).toBeVisible();
    (cancel.element() as HTMLElement).click();
    await expect
      .element(
        screen.getByRole("heading", {
          name: "Lock your Better Giving page link?",
        })
      )
      .not.toBeInTheDocument();
    expect((await npo_get(npo.id))?.slug).toBeFalsy();
    await expect
      .element(screen.getByLabelText("Organization slug"))
      .toBeEnabled();
  });
});

describe("organization — slug set", () => {
  it("shows the profile and donate links as text with copy buttons, no field", async () => {
    const npo = await seed_npo({ slug: "already-set" });
    const screen = await render_org(npo.id);
    await expect_locked(screen, "already-set");

    await screen.getByLabelText(/ein.*registration/i).fill("NEW999");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.registration_number).toBe("NEW999")
    );
    expect((await npo_get(npo.id))?.slug).toBe("already-set");
  });
});

describe("organization — stored route slug", () => {
  it("saves other fields and leaves the slug", async () => {
    const npo = await seed_npo({ slug: "donate" });
    const screen = await render_org(npo.id);
    await expect_locked(screen, "donate");

    await screen.getByLabelText(/ein.*registration/i).fill("NEW999");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.registration_number).toBe("NEW999")
    );
    expect((await npo_get(npo.id))?.slug).toBe("donate");
  });

  it("accepts a direct post that repeats the stored slug", async () => {
    const npo = await seed_npo({ slug: "donate" });
    await post(npo.id, { slug: "donate", tagline: "after" });
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.tagline).toBe("after")
    );
    expect((await npo_get(npo.id))?.slug).toBe("donate");
  });
});

describe("organization — server refusal", () => {
  it("refuses a direct post that changes a set slug", async () => {
    const npo = await seed_npo({ slug: "already-set" });
    const screen = await post(npo.id, { slug: "changed", tagline: "nope" });
    await expect
      .element(
        screen.getByText(
          "Your Better Giving page link is already set and can't be changed"
        )
      )
      .toBeVisible();
    const saved = await npo_get(npo.id);
    expect(saved?.slug).toBe("already-set");
    expect(saved?.tagline).toBe("Helping the world");
  });

  it("accepts a direct post that sets a slug for the first time", async () => {
    const npo = await seed_npo();
    await post(npo.id, { slug: "from-post" });
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.slug).toBe("from-post")
    );
  });

  it("refuses a reserved slug", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);
    const slug = screen.getByLabelText("Organization slug");
    await slug.fill("donate");
    await screen.getByRole("button", { name: "Save organization" }).click();
    // refused before the lock prompt, which a slug that can't save never opens
    await expect
      .element(
        screen.getByText(
          "Pick a different slug: donate is already used by Better Giving"
        )
      )
      .toBeVisible();
    await expect.element(slug).toHaveFocus();
    expect(
      screen
        .getByRole("heading", { name: "Lock your Better Giving page link?" })
        .query()
    ).toBeNull();
    expect((await npo_get(npo.id))?.slug).toBeFalsy();

    await cleanup();
    const posted = await post(npo.id, { slug: "org" });
    await expect
      .element(posted.getByText("Pick a different slug: org is reserved"))
      .toBeVisible();
    expect((await npo_get(npo.id))?.slug).toBeFalsy();
  });

  it("refuses a slug another nonprofit already has", async () => {
    const npo = await seed_npo();
    const other = await seed_npo({
      registration_number: "OTHER789",
      slug: "taken-slug",
    });
    const og = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/npos/")) {
        return Promise.resolve(
          new Response(JSON.stringify({ id: other.id }), { status: 200 })
        );
      }
      return og(input, init as RequestInit);
    });

    const screen = await render_org(npo.id);
    await screen.getByLabelText("Organization slug").fill("taken-slug");
    await screen.getByRole("button", { name: "Save organization" }).click();
    (
      screen
        .getByRole("button", { name: "Save", exact: true })
        .element() as HTMLElement
    ).click();
    await expect
      .element(screen.getByText(/taken-slug.*already taken/i))
      .toBeVisible();
    expect((await npo_get(npo.id))?.slug).toBeFalsy();

    vi.restoreAllMocks();
    await cleanup();
    const posted = await post(npo.id, { slug: "taken-slug" });
    await expect
      .element(posted.getByText("Slug taken-slug is already taken"))
      .toBeVisible();
    expect((await npo_get(npo.id))?.slug).toBeFalsy();
  });

  it("refuses an EIN another nonprofit already holds and keeps the form entries", async () => {
    await seed_npo({ registration_number: "987654321", name: "Other Charity" });
    const npo = await seed_npo({ registration_number: "123456789" });

    const screen = await render_org(npo.id);
    const ein_input = screen.getByLabelText("EIN", { exact: true });
    const addr_input = screen.getByLabelText(/address/i);

    await ein_input.fill("98-7654321");
    await addr_input.fill("789 Kept Ave");
    await screen.getByRole("button", { name: "Save organization" }).click();

    await expect
      .element(
        screen.getByText(
          "Another organization already uses this number. If it's yours, email hi@better.giving."
        )
      )
      .toBeVisible();
    expect(screen.getByText("Other Charity").query()).toBeNull();
    await expect.element(ein_input).toHaveValue("98-7654321");
    await expect.element(addr_input).toHaveValue("789 Kept Ave");

    const saved = await npo_get(npo.id);
    expect(saved?.registration_number).toBe("123456789");
    expect(saved?.street_address).toBe("123 Main St");
  });
});

describe("organization — headquarters", () => {
  it("clear blocks submit; refill persists", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);
    const country_input = screen.getByPlaceholder("Select a country");
    await expect.element(country_input).toHaveDisplayValue("United States");

    const combo_row = (country_input.element() as HTMLInputElement)
      .parentElement!;
    const buttons = page.elementLocator(combo_row).getByRole("button");
    await buttons.nth(1).click();

    (
      screen
        .getByRole("button", { name: "Save organization" })
        .element() as HTMLElement
    ).click();
    await expect.element(screen.getByText(/required/i).first()).toBeVisible();
    expect((await npo_get(npo.id))?.hq_country).toBe("United States");

    await country_input.fill("Fran");
    await expect
      .element(screen.getByRole("option", { name: /France/i }))
      .toBeVisible();
    await screen.getByRole("option", { name: /France/i }).click();
    await screen.getByRole("button", { name: "Save organization" }).click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.hq_country).toBe("France")
    );
  });

  it("clear button refocuses the input and reopens the dropdown", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);
    const country_input = screen.getByPlaceholder("Select a country");
    await expect.element(country_input).toHaveDisplayValue("United States");
    expect(screen.getByRole("option").query()).toBeNull();

    const combo_row = (country_input.element() as HTMLInputElement)
      .parentElement!;
    await page.elementLocator(combo_row).getByRole("button").nth(1).click();

    await expect.element(country_input).toHaveDisplayValue("");
    expect(document.activeElement).toBe(country_input.element());
    await expect
      .element(screen.getByRole("option", { name: /Afghanistan/i }))
      .toBeVisible();
  });
});

describe("organization — renders pre-filled", () => {
  it("shows seeded NPO data in form fields", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    // wait for form to render
    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();
    await expect
      .element(screen.getByLabelText(/tagline/i))
      .toHaveDisplayValue("Helping the world");
    // visually hidden, but the page's one h1
    await expect
      .element(
        screen.getByRole("heading", {
          level: 1,
          name: "Organization",
          exact: true,
        })
      )
      .toBeInTheDocument();

    const page_link = screen.getByRole("link", {
      name: "Your Better Giving Page",
    });
    await expect.element(page_link).toHaveAttribute("href", `/org/${npo.id}`);
    await expect.element(page_link).toHaveAttribute("target", "_blank");
    await expect
      .element(screen.getByLabelText(/address/i))
      .toHaveDisplayValue("123 Main St");
    // url: sans_https strips prefix
    await expect
      .element(screen.getByLabelText(/website/i))
      .toHaveDisplayValue("example.org");

    // submit disabled when not dirty
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeDisabled();
  });

  it("puts the org facts above the Better Giving Page section, in outline order", async () => {
    const npo = await seed_npo({ slug: "kept-slug" });
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();
    const page_section = screen
      .getByRole("region", { name: "Your Better Giving Page" })
      .element();
    expect(page_section.id).toBe("page");
    await expect
      .element(screen.getByRole("link", { name: "Your Better Giving Page" }))
      .toHaveAttribute("href", "/org/kept-slug");

    const pos = (el: Element) =>
      [...document.querySelectorAll("*")].indexOf(el as HTMLElement);
    const org_facts = [
      screen.getByLabelText("Logo of your organization", { exact: true }),
      screen.getByLabelText(/ein.*registration/i),
      screen.getByPlaceholder("Select a country"),
      screen.getByLabelText(/website/i),
      screen.getByLabelText(/address/i),
      screen.getByRole("combobox", { name: "Active countries" }),
      screen.getByLabelText(/facebook/i),
    ].map((l) => pos(l.element()));
    const outline = [
      screen.getByLabelText(/tagline/i),
      screen.getByLabelText("Banner", { exact: true }),
      screen.getByText("Content", { exact: true }),
    ].map((l) => pos(l.element()));

    expect(org_facts).toEqual([...org_facts].sort((a, b) => a - b));
    expect(outline).toEqual([...outline].sort((a, b) => a - b));
    expect(Math.max(...org_facts)).toBeLessThan(pos(page_section));
    for (const el of outline) expect(el).toBeGreaterThan(pos(page_section));
    // the switch sits on the profile link's row, at the top of the section
    const published = pos(
      screen.getByRole("switch", { name: "Published" }).element()
    );
    expect(published).toBeGreaterThan(pos(page_section));
    expect(published).toBeLessThan(Math.min(...outline));

    // a card under the page's h1 is one level below it
    for (const name of [
      "Organization",
      "Social Media",
      "Your Better Giving Page",
      "Donate link",
    ]) {
      await expect
        .element(screen.getByRole("heading", { name, exact: true, level: 2 }))
        .toBeInTheDocument();
    }
  });

  it("a first slug's save keeps an unsaved page edit", async () => {
    free_slug();
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    const tagline = screen.getByLabelText(/tagline/i);
    await tagline.fill("Unsaved tagline");
    await screen.getByLabelText("Organization slug").fill("acme-org");
    await screen.getByRole("button", { name: "Save organization" }).click();
    (
      screen
        .getByRole("button", { name: "Save", exact: true })
        .element() as HTMLElement
    ).click();

    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.slug).toBe("acme-org")
    );
    await expect_locked(screen, "acme-org");
    await expect.element(tagline).toHaveDisplayValue("Unsaved tagline");
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeEnabled();
    expect((await npo_get(npo.id))?.tagline).toBe("Helping the world");
  });
});

describe("organization — text fields", () => {
  it("edits tagline, address → DB + profile", async () => {
    const npo = await seed_npo({ slug: "kept-slug" });
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    const tagline = screen.getByLabelText(/tagline/i);
    await tagline.clear();
    await tagline.fill("New tagline");

    const address = screen.getByLabelText(/address/i);
    await address.clear();
    await address.fill("456 New Ave");

    const general = screen.getByRole("button", {
      name: "Save Better Giving Page",
    });
    await general.click();
    const organization = screen.getByRole("button", {
      name: "Save organization",
    });
    await vi.waitFor(() => {
      expect(general.element()).toBeDisabled();
      expect(tagline.element()).toBeEnabled();
    });
    await organization.click();
    await expect.element(tagline).toBeEnabled();
    await expect.element(organization).toBeDisabled();
    await expect.element(tagline).toHaveDisplayValue("New tagline");

    const saved = await npo_get(npo.id);
    expect(saved?.registration_number).toBe("EIN123456");
    expect(saved?.name).toBe("Test Charity");
    expect(saved?.logo).toBe("https://example.com/logo.jpg");
    expect(saved?.endow_designation).toBe("Charity");
    expect(saved?.hq_country).toBe("United States");
    expect(saved?.slug).toBe("kept-slug");

    await screen.unmount();
    const profile = await render_profile(npo.id);

    await expect.element(profile.getByText("New tagline")).toBeInTheDocument();
    const details = profile.getByLabelText("Organization details");
    await expect.element(details.getByText("EIN123456")).toBeInTheDocument();
    await expect.element(details.getByText("456 New Ave")).toBeInTheDocument();
  });
});

describe("organization — organization fields", () => {
  it("designation and website changed here persist, the website under its https prefix", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    const website = screen.getByLabelText(/website/i);
    await expect.element(website).toHaveDisplayValue("example.org");
    await website.clear();
    await website.fill("newsite.org");
    await screen.getByRole("combobox", { name: /designation/i }).click();
    await screen.getByRole("option", { name: "University" }).click();
    await screen.getByRole("button", { name: "Save organization" }).click();

    await vi.waitFor(async () => {
      const saved = await npo_get(npo.id);
      expect(saved?.url).toBe("https://newsite.org");
      expect(saved?.endow_designation).toBe("University");
    });
    // the form reads back the stored value without the prefix, and is clean
    await expect.element(website).toHaveDisplayValue("newsite.org");
    await expect
      .element(screen.getByRole("button", { name: "Save organization" }))
      .toBeDisabled();

    await screen.unmount();
    const profile = await render_profile(npo.id);
    await expect
      .element(profile.getByRole("link", { name: "newsite.org" }))
      .toHaveAttribute("href", "https://newsite.org");
    await expect.element(profile.getByText("University")).toBeVisible();
  });

  it("saves a project address without exposing or replacing its private key", async () => {
    const key = project_registration_number();
    const npo = await seed_npo({ registration_number: key });
    const screen = await render_org(npo.id);
    const number = screen.getByLabelText("EIN", { exact: true });
    await expect.element(number).toHaveValue("");

    await screen.getByLabelText(/address/i).fill("456 New Ave");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await vi.waitFor(async () => {
      const [saved] = await test_db
        .current!.db.select()
        .from(npos)
        .where(eq(npos.id, npo.id));
      expect(saved).toMatchObject({
        street_address: "456 New Ave",
        registration_number: key,
      });
    });
  });

  it("validates the first project number and requires it after save", async () => {
    const npo = await seed_npo({
      registration_number: project_registration_number(),
    });
    const screen = await render_org(npo.id);
    const number = screen.getByLabelText("EIN", { exact: true });
    const save = screen.getByRole("button", { name: "Save organization" });
    await expect.element(number).toHaveValue("");
    await number.fill("12-345");
    await save.click();
    await expect.element(number).toHaveFocus();
    await expect
      .element(screen.getByText("9 digits, like 12-3456789"))
      .toBeVisible();

    await number.fill("12-3456789");
    await save.click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.registration_number).toBe("123456789")
    );
    await expect.element(save).toBeDisabled();

    await number.fill("");
    await save.click();
    await expect.element(screen.getByText(/required/i).first()).toBeVisible();
    await expect.element(number).toHaveFocus();
    expect((await npo_get(npo.id))?.registration_number).toBe("123456789");
  });

  it("an address save leaves designation + hq_country → DB + profile", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    await screen.getByLabelText(/address/i).fill("456 New Ave");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.street_address).toBe("456 New Ave")
    );

    const saved = await npo_get(npo.id);
    expect(saved?.endow_designation).toBe("Charity");
    expect(saved?.hq_country).toBe("United States");

    await screen.unmount();
    const profile = await render_profile(npo.id);
    await expect
      .element(profile.getByText("Test Charity").first())
      .toBeVisible();
    await expect
      .element(profile.getByText(/united states/i).first())
      .toBeVisible();
  });
});

describe("organization — registration number", () => {
  /** the page's action, with the body of every save it was sent */
  function recorded() {
    const sent: INpoUpdate[] = [];
    const route_action: typeof action = async (args) => {
      sent.push(await args.request.clone().json());
      return action(args);
    };
    return { sent, route_action };
  }

  async function pick_country(screen: Screen, name: string) {
    await screen.getByPlaceholder("Select a country").fill(name);
    await screen.getByRole("option", { name, exact: true }).click();
  }

  it("shows a U.S. EIN with its hyphen, and saves one typed that way as nine digits", async () => {
    const npo = await seed_npo({ registration_number: "123456789" });
    const { sent, route_action } = recorded();
    const screen = await render_org(npo.id, route_action);
    const number = screen.getByLabelText("EIN", { exact: true });
    const save = screen.getByRole("button", { name: "Save organization" });
    await expect.element(number).toHaveValue("12-3456789");
    await number.fill("");
    await number.fill("12-3456789");
    await expect.element(save).toBeDisabled();

    await number.fill("00-7654321");
    await save.click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.registration_number).toBe("007654321")
    );
    expect(sent).toEqual([{ registration_number: "007654321" }]);
  });

  it("treats the saved EIN typed with a hyphen as no change", async () => {
    const npo = await seed_npo({
      hq_country: "Kenya",
      registration_number: "123456789",
    });
    const { sent, route_action } = recorded();
    const screen = await render_org(npo.id, route_action);
    const number = screen.getByLabelText("EIN / Registration#");
    const save = screen.getByRole("button", { name: "Save organization" });
    await number.fill("12-3456789");
    await save.click();
    await expect.element(number).toHaveValue("123456789");
    await expect.element(save).toBeDisabled();

    await screen.getByLabelText(/address/i).fill("456 New Ave");
    await save.click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.street_address).toBe("456 New Ave")
    );
    expect(sent).toEqual([{ street_address: "456 New Ave" }]);
  });

  it("takes punctuated numbers in a non-U.S. project's first number, and refuses invalid symbols", async () => {
    const npo = await seed_npo({
      hq_country: "Kenya",
      registration_number: project_registration_number(),
    });
    const screen = await render_org(npo.id);
    const number = screen.getByLabelText("EIN / Registration#");
    const save = screen.getByRole("button", { name: "Save organization" });
    await expect.element(number).toHaveValue("");

    await number.fill("NGO@98765");
    await save.click();
    await expect
      .element(
        screen.getByText("Use only letters, numbers, spaces, and - / . ( ) _")
      )
      .toBeVisible();
    await expect.element(number).toHaveFocus();

    await number.fill("NGO-98765");
    await save.click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.registration_number).toBe("NGO-98765")
    );
  });

  it.each(["ngo-98765", "ngo@98765"])(
    "keeps an untouched saved registration number (%s) when saving only the address",
    async (saved_reg) => {
      const npo = await seed_npo({
        hq_country: "Kenya",
        registration_number: saved_reg,
      });
      const { sent, route_action } = recorded();
      const screen = await render_org(npo.id, route_action);
      const number = screen.getByLabelText("EIN / Registration#");
      await expect.element(number).toHaveValue(saved_reg);

      await screen.getByLabelText(/address/i).fill("456 New Ave");
      await screen.getByRole("button", { name: "Save organization" }).click();

      await vi.waitFor(async () =>
        expect((await npo_get(npo.id))?.street_address).toBe("456 New Ave")
      );
      expect(sent).toEqual([{ street_address: "456 New Ave" }]);
      expect((await npo_get(npo.id))?.registration_number).toBe(saved_reg);

      if (saved_reg === "ngo@98765") {
        await number.fill("ngo#98765");
        await screen.getByRole("button", { name: "Save organization" }).click();
        await expect
          .element(
            screen.getByText(
              "Use only letters, numbers, spaces, and - / . ( ) _"
            )
          )
          .toBeVisible();

        await number.fill("");
        await screen.getByRole("button", { name: "Save organization" }).click();
        await expect
          .element(screen.getByText(/required/i).first())
          .toBeVisible();
        expect((await npo_get(npo.id))?.registration_number).toBe(saved_reg);
      }
    }
  );

  it("leaves a U.S. number that is no EIN whole, and takes a hyphenated EIN in its place", async () => {
    const npo = await seed_npo({ registration_number: "12345" });
    const screen = await render_org(npo.id);
    const number = screen.getByLabelText("EIN / Registration#");
    await expect.element(number).toHaveValue("12345");

    await number.fill("12-3456789");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.registration_number).toBe("123456789")
    );
    await expect
      .element(screen.getByLabelText("EIN", { exact: true }))
      .toHaveValue("12-3456789");
  });

  it("a change of headquarters leaves the number in the field as it is", async () => {
    const npo = await seed_npo({
      hq_country: "Kenya",
      registration_number: "123456789",
    });
    const { sent, route_action } = recorded();
    const screen = await render_org(npo.id, route_action);
    const plain = screen.getByLabelText("EIN / Registration#");
    await expect.element(plain).toHaveValue("123456789");

    await pick_country(screen, "United States");
    await expect
      .element(screen.getByLabelText("EIN", { exact: true }))
      .toHaveValue("12-3456789");

    await pick_country(screen, "Kenya");
    await plain.fill("1234567890");
    await pick_country(screen, "United States");
    await expect.element(plain).toHaveValue("1234567890");

    const save = screen.getByRole("button", { name: "Save organization" });
    await save.click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.registration_number).toBe("1234567890")
    );
    expect(sent).toEqual([
      { registration_number: "1234567890", hq_country: "United States" },
    ]);

    // an EIN saved in its place brings the mask
    await plain.fill("12-3456789");
    await save.click();
    await expect
      .element(screen.getByLabelText("EIN", { exact: true }))
      .toHaveValue("12-3456789");
  });

  it("holds an unfinished number to nine digits only while headquarters is in the U.S.", async () => {
    const npo = await seed_npo({ registration_number: "123456789" });
    const screen = await render_org(npo.id);
    const ein = screen.getByLabelText("EIN", { exact: true });
    const refusal = screen.getByText("9 digits, like 12-3456789");
    await ein.fill("12-345");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await expect.element(refusal).toBeVisible();
    await ein.fill("12-3456");
    await expect.element(refusal).toBeVisible();

    await pick_country(screen, "Kenya");
    await expect
      .element(screen.getByLabelText("EIN / Registration#"))
      .toHaveValue("123456");
    await expect.element(refusal).not.toBeInTheDocument();

    await pick_country(screen, "United States");
    await expect.element(ein).toHaveValue("12-3456");
    await screen.getByRole("button", { name: "Save organization" }).click();
    await expect.element(refusal).toBeVisible();
    expect((await npo_get(npo.id))?.registration_number).toBe("123456789");
  });
});

describe("organization — active countries (multi-combo)", () => {
  it("filter → select multiple, deselect all, refill → DB persists array", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    // anchor on the "Active countries" Label and scope into its sibling section
    const label_el = screen
      .getByText("Active countries", { exact: true })
      .element() as HTMLElement;
    const multi_section = label_el.nextElementSibling as HTMLElement;
    const scoped = page.elementLocator(multi_section);
    const multi_input = scoped.getByRole("combobox");

    // open + filter via typing
    await multi_input.click();
    await multi_input.fill("Cana");
    await expect
      .element(screen.getByRole("option", { name: /^Canada$/i }))
      .toBeVisible();
    // filter narrows — Brazil is filtered out
    expect(
      screen.getByRole("option", { name: /^Brazil$/i }).query()
    ).toBeNull();
    await screen.getByRole("option", { name: /^Canada$/i }).click();

    // chip rendered in the multi-combo section (scoped — popup options share the text)
    await expect
      .element(scoped.getByText("Canada", { exact: true }))
      .toBeVisible();

    // filter + select second value
    await multi_input.fill("Fran");
    await screen.getByRole("option", { name: /^France$/i }).click();
    await expect
      .element(scoped.getByText("France", { exact: true }))
      .toBeVisible();

    // Reset clears all chips. Portaled popup may render offscreen — native click bypasses viewport check
    await multi_input.click();
    await multi_input.fill("");
    (
      screen.getByRole("button", { name: /^reset$/i }).element() as HTMLElement
    ).click();
    // chips live in multi_section; options are portaled out — scope assertions to the section
    await expect
      .element(scoped.getByText("Canada", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(scoped.getByText("France", { exact: true }))
      .not.toBeInTheDocument();

    // refill single + submit → DB persists array
    await multi_input.fill("Cana");
    await screen.getByRole("option", { name: /^Canada$/i }).click();
    // popup stays open after multi-select; dismiss before clicking submit
    (multi_input.element() as HTMLInputElement).focus();
    (multi_input.element() as HTMLInputElement).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await screen.getByRole("button", { name: "Save organization" }).click();

    await vi.waitFor(async () => {
      const reloaded = await npo_get(npo.id);
      expect(reloaded?.active_in_countries).toEqual(["Canada"]);
    });
  });
});

describe("organization — social media", () => {
  it("adds social URLs → DB + profile", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/facebook/i)).toBeVisible();

    await screen.getByLabelText(/facebook/i).fill("facebook.com/testorg");
    await screen.getByLabelText(/linkedin/i).fill("linkedin.com/in/testorg");

    // submit
    await screen.getByRole("button", { name: "Save social media" }).click();

    // revalidation completes → form resets dirty
    await expect
      .element(screen.getByLabelText(/facebook/i))
      .toHaveDisplayValue("facebook.com/testorg");
    // isDirty resets async — one render after values sync
    await expect
      .element(screen.getByRole("button", { name: "Save social media" }))
      .toBeDisabled();

    // verify on profile page — socials renders ExtLinks
    await screen.unmount();
    const profile = await render_profile(npo.id);

    await expect
      .element(profile.getByText("Test Charity").first())
      .toBeVisible();
    // social icons render as links
    const links = profile.getByRole("link");
    // use vi.waitFor for non-element assertion on locator results
    await vi.waitFor(async () => {
      const els = links.elements();
      const hrefs = els.map((l) => l.getAttribute("href"));
      expect(hrefs).toContain("https://facebook.com/testorg");
      expect(hrefs).toContain("https://linkedin.com/in/testorg");
    });
  });
});

describe("organization — published toggle", () => {
  it("flipping publish saves it on the spot, leaving other edits unsent", async () => {
    const npo = await seed_npo({ published: false });
    const screen = await render_org(npo.id);

    // initially unpublished
    await expect
      .element(screen.getByText("Hidden from the marketplace"))
      .toBeVisible();

    const tagline = screen.getByLabelText(/tagline/i);
    await tagline.fill("Unsaved tagline");

    // click toggle — dispatch via JS (element below fold, not visible to Playwright)
    (
      screen.getByRole("switch", { name: "Published" }).element() as HTMLElement
    ).click();

    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.published).toBe(true)
    );
    expect((await npo_get(npo.id))?.tagline).toBe("Helping the world");

    await expect.element(tagline).toBeEnabled();
    await expect.element(tagline).toHaveDisplayValue("Unsaved tagline");
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeEnabled();
    await expect
      .element(screen.getByText("Visible in the marketplace"))
      .toBeInTheDocument();

    // verify NPO appears on marketplace (filters by published)
    await screen.unmount();
    const marketplace = await render_marketplace();

    await expect
      .element(marketplace.getByText("Test Charity"))
      .toBeInTheDocument();
  });

  it("a refused publish reverts to the stored value, through a later save's revalidation", async () => {
    const npo = await seed_npo({ published: false });
    let calls = 0;
    const refuse_first: typeof action = async (args) =>
      calls++ === 0 ? { ok: false } : action(args);
    const screen = await render_org(npo.id, refuse_first);

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();

    const toggle = screen.getByRole("switch", { name: "Published" });
    (toggle.element() as HTMLElement).click();
    await vi.waitFor(() => expect(calls).toBe(1));
    await expect.element(toggle).toBeEnabled();
    await expect.element(toggle).not.toBeChecked();
    await expect
      .element(screen.getByText("Hidden from the marketplace"))
      .toBeVisible();

    await tagline.fill("New tagline");
    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.tagline).toBe("New tagline")
    );
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeDisabled();
    await expect.element(tagline).toBeEnabled();

    expect((await npo_get(npo.id))?.published).toBe(false);
    await expect.element(toggle).not.toBeChecked();
    await expect
      .element(screen.getByText("Hidden from the marketplace"))
      .toBeVisible();
  });
});

describe("organization — a page save leaves the slug", () => {
  it("an unset slug stays unset", async () => {
    const npo = await seed_npo();
    await seed_npo({
      registration_number: "OTHER789",
      slug: "taken-slug",
    });

    const screen = await render_org(npo.id);
    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    const tagline = screen.getByLabelText(/tagline/i);
    await tagline.fill("New tagline");
    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.tagline).toBe("New tagline")
    );
    expect((await npo_get(npo.id))?.slug).toBeFalsy();
  });

  it("a set slug is kept; the save disarms", async () => {
    const npo = await seed_npo({ slug: "kept-slug" });
    await seed_npo({ registration_number: "OTHER789", slug: "server-taken" });

    const screen = await render_org(npo.id);
    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();

    await tagline.fill("New tagline");
    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.tagline).toBe("New tagline")
    );
    await expect.element(tagline).toBeEnabled();
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeDisabled();
    expect((await npo_get(npo.id))?.slug).toBe("kept-slug");
  });
});

describe("organization — switching profiles", () => {
  it("navigating to another profile shows that profile's values", async () => {
    const first = await seed_npo();
    const second = await seed_npo({
      registration_number: "SECOND456",
      tagline: "Second tagline",
    });
    const Stub = createRoutesStub([
      {
        Component: () => (
          <>
            <Link to={`/admin/${second.id}/organization`}>Second profile</Link>
            <Outlet />
          </>
        ),
        children: [
          {
            path: "/admin/:id/organization",
            Component: OrganizationPage,
            HydrateFallback: () => null,
            loader: loader as any,
            action: action as any,
            middleware: [
              async ({ context, params }, next) => {
                context.set(admin_ctx, Number(params.id));
                return next();
              },
            ],
          },
        ],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={[`/admin/${first.id}/organization`]} />
    );

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toHaveDisplayValue("Helping the world");
    await screen.getByRole("link", { name: "Second profile" }).click();
    await expect.element(tagline).toHaveDisplayValue("Second tagline");
  });
});

describe("organization — per-group save", () => {
  it("each group's save stays disabled until that group is dirty", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    const general = screen.getByRole("button", {
      name: "Save Better Giving Page",
    });
    const organization = screen.getByRole("button", {
      name: "Save organization",
    });
    const social = screen.getByRole("button", { name: "Save social media" });
    await expect.element(general).toBeDisabled();
    await expect.element(organization).toBeDisabled();
    await expect.element(social).toBeDisabled();

    await screen.getByLabelText(/tagline/i).fill("New tagline");
    await expect.element(general).toBeEnabled();
    await expect.element(organization).toBeDisabled();
    await expect.element(social).toBeDisabled();

    await screen.getByLabelText(/facebook/i).fill("facebook.com/testorg");
    await expect.element(social).toBeEnabled();
    await expect.element(organization).toBeDisabled();
  });

  it("saving organization sends only its fields; a dirty general edit survives unsent", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    await screen.getByLabelText(/tagline/i).fill("Unsaved tagline");
    await screen.getByLabelText(/address/i).fill("456 New Ave");

    const organization = screen.getByRole("button", {
      name: "Save organization",
    });
    await organization.click();

    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.street_address).toBe("456 New Ave")
    );
    expect((await npo_get(npo.id))?.tagline).toBe("Helping the world");

    // organization's save disarms only once its write is confirmed, after the
    // loader has revalidated — the page group is read past that point
    await expect.element(organization).toBeDisabled();
    await expect
      .element(screen.getByLabelText(/address/i))
      .toHaveDisplayValue("456 New Ave");
    await expect
      .element(screen.getByLabelText(/tagline/i))
      .toHaveDisplayValue("Unsaved tagline");
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeEnabled();

    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.tagline).toBe("Unsaved tagline")
    );
    await expect.element(screen.getByLabelText(/tagline/i)).toBeEnabled();
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeDisabled();
  });

  it("an invalid general field does not block saving organization", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    await screen.getByLabelText(/tagline/i).clear();
    await screen.getByLabelText(/address/i).fill("456 New Ave");

    await screen.getByRole("button", { name: "Save organization" }).click();

    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.street_address).toBe("456 New Ave")
    );
    expect((await npo_get(npo.id))?.tagline).toBe("Helping the world");
    // the page group validates only on its own save
    expect(screen.getByText(/required/i).query()).toBeNull();
  });

  it("an edit made while a save is in flight survives it, unsaved", async () => {
    const npo = await seed_npo();
    let open_gate = () => {};
    const gate = new Promise<void>((r) => {
      open_gate = r;
    });
    const gated: typeof action = async (args) => {
      await gate;
      return action(args);
    };
    const screen = await render_org(npo.id, gated);

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();
    await tagline.fill("New tagline");
    const general = screen.getByRole("button", {
      name: "Save Better Giving Page",
    });
    await general.click();
    await expect.element(tagline).toBeDisabled();

    // the fieldset holds native inputs only; the rich text stays editable
    const editor = () =>
      screen.container.querySelector<HTMLElement>('[contenteditable="true"]');
    await vi.waitFor(() => expect(editor()).not.toBeNull());
    const counted = screen.getByText(/chars :/).element().textContent!;
    const before = Number(counted.match(/\d+/));
    await userEvent.click(editor()!);
    await userEvent.keyboard(" More");
    // the counter reads the form's value, not the editor's DOM
    const counter = screen.getByText(`chars : ${before + 5} `);
    await expect.element(counter).toBeInTheDocument();

    open_gate();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.tagline).toBe("New tagline")
    );
    await expect.element(tagline).toBeEnabled();
    await expect.element(counter).toBeInTheDocument();
    await expect.element(general).toBeEnabled();

    await general.click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.overview_v2).toMatch(/More/)
    );
    await expect.element(general).toBeDisabled();
  });

  it("a field's error clears as it is fixed after a failed save", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();
    await tagline.clear();

    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();
    await expect.element(screen.getByText(/required/i).first()).toBeVisible();

    await tagline.fill("Fixed tagline");
    await expect.element(screen.getByText(/required/i)).not.toBeInTheDocument();
    expect((await npo_get(npo.id))?.tagline).toBe("Helping the world");
  });
});

/** native clicks, dispatched in one tick, so the saves are in flight together
 * rather than one after another's actionability wait */
const press = (...locators: { element: () => Element }[]) => {
  for (const l of locators) (l.element() as HTMLElement).click();
};

describe("organization — back-to-back saves", () => {
  it("a general save and a publish fired together both write and settle", async () => {
    const npo = await seed_npo({ published: false });
    const screen = await render_org(npo.id);

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();
    await tagline.fill("New tagline");

    const general = screen.getByRole("button", {
      name: "Save Better Giving Page",
    });
    press(general, screen.getByRole("switch", { name: "Published" }));

    await vi.waitFor(async () => {
      const row = await npo_get(npo.id);
      expect(row?.tagline).toBe("New tagline");
      expect(row?.published).toBe(true);
    });
    await expect.element(tagline).toBeEnabled();
    await expect.element(general).toBeDisabled();
    await expect
      .element(screen.getByText("Visible in the marketplace"))
      .toBeInTheDocument();
  });

  it("two group saves fired together both write and settle", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();
    await tagline.fill("New tagline");
    await screen.getByLabelText(/address/i).fill("456 New Ave");

    const general = screen.getByRole("button", {
      name: "Save Better Giving Page",
    });
    const organization = screen.getByRole("button", {
      name: "Save organization",
    });
    press(general, organization);

    await vi.waitFor(async () => {
      const row = await npo_get(npo.id);
      expect(row?.tagline).toBe("New tagline");
      expect(row?.street_address).toBe("456 New Ave");
    });
    await expect.element(tagline).toBeEnabled();
    await expect.element(general).toBeDisabled();
    await expect.element(organization).toBeDisabled();
  });

  it("a refused save fired just before a confirmed one stays unsaved", async () => {
    const npo = await seed_npo();
    let calls = 0;
    const refuse_first: typeof action = async (args) =>
      calls++ === 0 ? { ok: false } : action(args);
    const screen = await render_org(npo.id, refuse_first);

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();
    await tagline.fill("Refused tagline");
    await screen.getByLabelText(/address/i).fill("456 New Ave");

    const general = screen.getByRole("button", {
      name: "Save Better Giving Page",
    });
    const organization = screen.getByRole("button", {
      name: "Save organization",
    });
    press(general, organization);

    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.street_address).toBe("456 New Ave")
    );
    await expect.element(tagline).toBeEnabled();
    await expect.element(organization).toBeDisabled();
    await expect.element(general).toBeEnabled();
    await expect.element(tagline).toHaveDisplayValue("Refused tagline");
    expect(calls).toBe(2);
    expect((await npo_get(npo.id))?.tagline).toBe("Helping the world");
  });

  it("the action's schema refusal prompts its message, on the retry too", async () => {
    const npo = await seed_npo();
    // the client schema never lets this body out, so the action gets it forged
    const malformed: typeof action = (args) =>
      action({
        ...args,
        request: new Request(args.request.url, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tagline: "x".repeat(141) }),
        }),
      });
    const screen = await render_org(npo.id, malformed);

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();
    await tagline.fill("New tagline");

    const general = screen.getByRole("button", {
      name: "Save Better Giving Page",
    });
    const message = screen.getByText(/invalid length/i);
    const close = screen.getByRole("button", { name: "Close" });
    for (const _ of [1, 2]) {
      await general.click();
      await expect.element(message).toBeVisible();
      press(close);
      await expect.element(message).not.toBeInTheDocument();
      await expect.element(general).toBeEnabled();
    }
  });
});

describe("organization — validation", () => {
  it("rejects empty required fields", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    const tagline = screen.getByLabelText(/tagline/i);
    await tagline.clear();

    // submit — client-side validation blocks the action
    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();

    // form stays on page, submit still enabled (dirty + invalid)
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeEnabled();
  });
});

describe("organization — focus after a keyboard save", () => {
  // a saved group's button disarms (nothing dirty), so the focus its
  // fieldset ejected lands on the form, not <body>
  it.each([
    { group: "Better Giving Page", field: /tagline/i, value: "New tagline" },
    { group: "organization", field: /address/i, value: "456 New Ave" },
    {
      group: "social media",
      field: /facebook/i,
      value: "facebook.com/testorg",
    },
  ])(
    "saving $group returns focus to the form",
    async ({ group, field, value }) => {
      const npo = await seed_npo();
      const screen = await render_org(npo.id);

      const input = screen.getByLabelText(field);
      await expect.element(input).toBeVisible();
      await input.fill(value);

      const save = screen.getByRole("button", { name: `Save ${group}` });
      await expect.element(save).toBeEnabled();
      (save.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");

      await vi.waitFor(() => {
        expect(save.element()).toBeDisabled();
        expect(input.element()).toBeEnabled();
      });
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(
          (save.element() as HTMLElement).closest("form")
        )
      );
    }
  );
});

describe("organization — focus on error", () => {
  it("missing banner image takes focus on submit", async () => {
    // without the scroll the banner goes to its error state off-screen, so the
    // submit reads as doing nothing
    const npo = await seed_npo({ image: "" });
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    // submit is disabled until dirty, so touch a field the schema accepts
    const tagline = screen.getByLabelText(/tagline/i);
    await tagline.clear();
    await tagline.fill("Still helping the world");

    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();

    await vi.waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByLabelText("Banner").element()
      );
    });
  });
});

describe("organization — card image", () => {
  it("has no control, and a page save neither sends nor clears it", async () => {
    const npo = await seed_npo();
    const sent: Record<string, unknown>[] = [];
    const spy: typeof action = async (args) => {
      sent.push(await args.request.clone().json());
      return action(args);
    };
    const screen = await render_org(npo.id, spy);

    const tagline = screen.getByLabelText(/tagline/i);
    await expect.element(tagline).toBeVisible();
    expect(screen.getByLabelText("Card image").query()).toBeNull();

    await tagline.fill("New tagline");
    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();
    await vi.waitFor(async () =>
      expect((await npo_get(npo.id))?.tagline).toBe("New tagline")
    );
    expect(sent).toEqual([{ tagline: "New tagline" }]);
    expect((await npo_get(npo.id))?.card_img).toBe(
      "https://example.com/card.jpg"
    );
  });
});

/** a picture the cropper can draw */
async function photo(name: string) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  canvas.getContext("2d")!.fillRect(0, 0, 32, 32);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done));
  return new File([blob!], name, { type: "image/png" });
}

describe("organization — image fields", () => {
  it("a new logo is cropped, uploaded, and can be given up for the saved one", async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mswWorker.use(
      http.post("/api/file-upload", async () => {
        await held;
        return HttpResponse.json({ url: "https://uploads.test/u/new.png" });
      })
    );
    const npo = await seed_npo();
    const Stub = stub(npo.id);
    const screen = await render(
      <>
        <Stub initialEntries={[`/admin/${npo.id}/organization`]} />
        <AskHost />
      </>
    );
    const button = (name: string) =>
      screen.getByRole("button", { name, exact: true });
    const replace = button("Replace Logo of your organization");
    const remove = button("Remove Logo of your organization");
    const save = button("Save organization");
    await expect.element(replace).toBeVisible();
    // the saved logo is required: it can be replaced, never removed
    expect(remove.query()).toBeNull();

    const picker = replace
      .element()
      .closest("[data-scope='file-upload']")!
      .parentElement!.querySelector("input[type='file']")!;
    (replace.element() as HTMLElement).focus();
    await userEvent.upload(picker, await photo("logo.png"));
    await button("Save cropped image").click();

    await expect.element(button("Cancel")).toHaveFocus();
    await expect.element(save).toBeDisabled();
    finish();
    await expect.element(remove).toBeVisible();
    await expect.element(save).toBeEnabled();
    // the keyboard is still in the field once the cropper has closed
    await expect.element(replace).toHaveFocus();

    await remove.click();
    await expect.element(replace).toBeVisible();
    await expect.element(save).toBeDisabled();
  });

  it("a missing banner is invalid and described by its error once Save is pressed", async () => {
    const npo = await seed_npo({ image: "", logo: "", card_img: "" });
    const screen = await render_org(npo.id);

    const banner = screen.getByRole("button", { name: /^Banner/ });
    await expect.element(banner).toBeVisible();
    await expect.element(banner).not.toHaveAttribute("aria-invalid", "true");

    const tagline = screen.getByLabelText(/tagline/i);
    await tagline.clear();
    await tagline.fill("Still helping the world");
    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();

    await expect.element(banner).toHaveAttribute("aria-invalid", "true");
    await expect.element(banner).toHaveAccessibleDescription(/required/);
  });
});

/** target lives in the npos row as an XOR pair, not as the domain's single
 * `target` field — read the columns directly so a wipe can't hide behind
 * `to_target`'s undefined */
async function target_cols(npo_id: number) {
  const [row] = await test_db
    .current!.db.select({
      target_number: npos.target_number,
      target_smart: npos.target_smart,
    })
    .from(npos)
    .where(eq(npos.id, npo_id));
  return row;
}

describe("organization — fundraising goal", () => {
  it("a save that sends no target leaves the existing goal alone", async () => {
    const npo = await seed_npo({ target_number: 25_000 });
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    const tagline = screen.getByLabelText(/tagline/i);
    await tagline.clear();
    await tagline.fill("New tagline");

    await screen
      .getByRole("button", { name: "Save Better Giving Page" })
      .click();

    await expect
      .element(screen.getByLabelText(/tagline/i))
      .toHaveDisplayValue("New tagline");
    // isDirty resets async — one render after values sync
    await expect
      .element(screen.getByRole("button", { name: "Save Better Giving Page" }))
      .toBeDisabled();

    expect(await target_cols(npo.id)).toEqual({
      target_number: 25_000,
      target_smart: null,
    });
  });
});

/** this page itself never sends `target` — only the settings donation form
 * does. this drives the same action over the same json transport so the
 * sent-target half of the contract is covered here too. */
async function submit_json(npo_id: number, body: INpoUpdate) {
  const Stub = createRoutesStub([
    {
      path: "/admin/:id/organization",
      Component: function JsonSubmitter() {
        const f = useFetcher();
        return (
          <button
            type="button"
            onClick={() =>
              f.submit(body, { method: "post", encType: "application/json" })
            }
          >
            save
          </button>
        );
      },
      action: action as any,
      middleware: [
        async ({ context }, next) => {
          context.set(admin_ctx, npo_id);
          return next();
        },
      ],
    },
  ]);

  const screen = await render(
    <Stub initialEntries={[`/admin/${npo_id}/organization`]} />
  );
  await screen.getByRole("button", { name: "save" }).click();
}

describe("organization — fundraising goal, sent", () => {
  it("a sent target still writes: smart, then a fixed number", async () => {
    const npo = await seed_npo({ target_number: 25_000 });

    await submit_json(npo.id, { target: "smart" });
    await vi.waitFor(async () =>
      expect(await target_cols(npo.id)).toEqual({
        target_number: null,
        target_smart: true,
      })
    );

    await cleanup();
    await submit_json(npo.id, { target: "9000" });
    await vi.waitFor(async () =>
      expect(await target_cols(npo.id)).toEqual({
        target_number: 9000,
        target_smart: null,
      })
    );
  });

  it('target "0" — the deliberate "no goal" clear — still writes', async () => {
    const npo = await seed_npo({ target_smart: true });

    await submit_json(npo.id, { tagline: "New tagline", target: "0" });

    await vi.waitFor(async () =>
      // "0" is the domain's "no goal": target_number 0, not the null pair
      expect(await target_cols(npo.id)).toEqual({
        target_number: 0,
        target_smart: null,
      })
    );
    expect((await npo_get(npo.id))?.target).toBe("0");
  });
});

describe("organization — every caption names something", () => {
  it("names the active-countries and designation controls", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    // by role, not by label: the combobox's popup borrows the same label id
    // through `aria-labelledby`, so a label query resolves to two elements
    await expect
      .element(screen.getByRole("combobox", { name: "Active countries" }))
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("combobox", { name: "Organization Designation" })
      )
      .toBeVisible();
  });

  it("has no <label> pointing at a control that does not exist", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();

    // `.control` resolves both spellings — htmlFor and nesting — so a null is
    // a caption wearing a <label> element and naming nothing
    const orphaned = [
      ...document.querySelectorAll<HTMLLabelElement>("form label"),
    ]
      .filter((l) => l.control == null)
      .map((l) => l.textContent?.trim());

    expect(orphaned).toEqual([]);
  });

  it("shows the legal name as text, with the address that changes it", async () => {
    const npo = await seed_npo();
    const screen = await render_org(npo.id);

    await expect.element(screen.getByLabelText(/tagline/i)).toBeVisible();
    expect(
      screen
        .getByRole("textbox", { name: /name of your organization/i })
        .query()
    ).toBeNull();
    await expect
      .element(screen.getByText("Test Charity", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/your legal name from your application/i))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "hi@better.giving" }))
      .toHaveAttribute("href", "mailto:hi@better.giving");
  });
});
