import type { ComponentType } from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import type { IOrgLayout } from "#/components/org-page/layouts/types";
import { retired_name, type TOrgLayout } from "@/org-shape";

vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: ComponentType) => Component,
  createClientLoaderCache: () => () => null,
}));

vi.mock("./api", () => ({
  loader: () => null,
  headers: () => ({}),
}));

/** the props the layout was last rendered with */
const rendered = vi.hoisted(() => ({
  props: null as IOrgLayout | null,
  stub: (name: string) => (props: IOrgLayout) => {
    rendered.props = props;
    return <p>{name} layout</p>;
  },
}));
vi.mock("#/components/org-page/layouts/intro", () => ({
  Intro: rendered.stub("intro"),
}));
vi.mock("#/components/org-page/layouts/cover", () => ({
  Cover: rendered.stub("cover"),
}));
vi.mock("#/components/org-page/layouts/article", () => ({
  Article: rendered.stub("article"),
}));
vi.mock("#/components/org-page/layouts/hub", () => ({
  Hub: rendered.stub("hub"),
}));

import Page from "./route";

afterEach(async () => {
  await cleanup();
  rendered.props = null;
});

const NOW = Date.parse("2026-10-23T09:00:00Z");

const give: IOrgLayout["give"][number] = {
  kind: "campaign",
  id: "c1",
  title: "Winter coats",
  to: "/org/acme/winter",
  image: null,
  raised: 50,
  goal: 100,
  ends_at: null,
  byline: null,
  excerpt: "",
};

const loader_data = (layout: string) => ({
  npo: {
    id: 7,
    slug: "acme",
    name: "Acme Relief",
    registration_number: "12-3456789",
    hq_country: "United States",
    street_address: "1 Main St",
    active_in_countries: ["Kenya", "Uganda"],
  },
  url: "https://x/org/acme",
  donors: 3,
  messages: [{ id: "d1", name: "Ana", message: "Keep going" }],
  messages_next: null,
  campaigns: [],
  layout,
  layout_by: "threshold",
  // a short story and one campaign: the size rules give cover
  shape: {
    story_chars: 40,
    tagline_chars: 0,
    name_chars: 11,
    has_banner: false,
    has_logo: false,
    campaigns: 1,
    supporters: 0,
    programs: 0,
    videos: 0,
  },
  lists: {
    give: [give],
    programs: [],
    videos: [],
    failed: { give: false, programs: true, videos: false },
  },
  now: NOW,
  funds: Promise.resolve([]),
  media: Promise.resolve([]),
  programs: Promise.resolve([]),
});

const mount_with = (over: Record<string, unknown>) => {
  const Stub = createRoutesStub([
    {
      path: "/org/:org",
      Component: Page,
      loader: () => ({ ...loader_data("cover"), ...over }),
    },
  ]);
  return render(<Stub initialEntries={["/org/acme"]} />);
};

/** a payload cached before `page_layout` existed: `layout` alone */
const mount = (layout: string) => mount_with({ layout });

describe("public org page", () => {
  // sizes whose rule picks a different layout than the one the loader names,
  // so only reading the loader's pair can pass
  const shape_for_other = (layout: TOrgLayout) => {
    const base = loader_data("x").shape;
    return layout === "hub"
      ? { ...base, story_chars: 0, campaigns: 0 }
      : { ...base, campaigns: 5 };
  };

  test.each(["intro", "cover", "article", "hub"] as const)(
    "renders the %s layout from the loader's page_layout and old-name layout pair",
    async (layout) => {
      const screen = await mount_with({
        layout: retired_name(layout),
        page_layout: layout,
        shape: shape_for_other(layout),
      });
      await expect
        .element(screen.getByText(`${layout} layout`))
        .toBeInTheDocument();
    }
  );

  test.each([
    ["card", "intro"],
    ["poster", "cover"],
    ["letter", "article"],
    ["feature", "hub"],
  ])(
    "a cached payload naming the retired %s layout renders its successor, %s",
    async (retired, successor) => {
      const screen = await mount_with({
        layout: retired,
        shape: shape_for_other(successor as TOrgLayout),
      });
      await expect
        .element(screen.getByText(`${successor} layout`))
        .toBeInTheDocument();
    }
  );

  test("a payload with a page_layout reads it over the old-name layout", async () => {
    const screen = await mount_with({
      layout: "poster",
      page_layout: "article",
    });
    await expect
      .element(screen.getByText("article layout"))
      .toBeInTheDocument();
  });

  test("a layout name this build doesn't know falls back to the size rules", async () => {
    const screen = await mount("billboard");
    await expect.element(screen.getByText("cover layout")).toBeInTheDocument();
  });

  test("an unknown layout name with items past one row falls back to the hub", async () => {
    const shape = { ...loader_data("x").shape, campaigns: 5 };
    const screen = await mount_with({ layout: "billboard", shape });
    await expect.element(screen.getByText("hub layout")).toBeInTheDocument();
  });

  test("hands the layout the org's lists, links and details", async () => {
    const screen = await mount("hub");
    await expect.element(screen.getByText("hub layout")).toBeInTheDocument();

    expect(rendered.props).not.toHaveProperty("donors");
    expect(rendered.props).toMatchObject({
      now: NOW,
      give: [give],
      programs: [],
      videos: [],
      failed: { give: false, programs: true, videos: false },
      messages: [{ id: "d1", name: "Ana", message: "Keep going" }],
      donate_to: "/donate/7",
      share: { recipientName: "Acme Relief", url: "https://x/org/acme" },
      credential: { label: "EIN", value: "12-3456789" },
      footer: {
        registration_number: "12-3456789",
        address: "1 Main St",
        active_in: "Kenya, Uganda",
      },
    });
    // the first page was the last
    expect(rendered.props?.on_more_messages).toBeUndefined();
  });

  test("sends the donate button of a hosted nonprofit to its own site", async () => {
    const screen = await mount_with({
      donate_url: "https://acme.better.giving",
    });
    await expect.element(screen.getByText("cover layout")).toBeInTheDocument();

    expect(rendered.props?.donate_to).toBe("https://acme.better.giving");
  });
});
