import { createRoutesStub, data, Outlet, redirect } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { reset_viewport } from "#/__tests__/fixtures/viewport";
import { resp } from "@/helpers/https";

// the page's own server modules: the stub supplies its loader and action
vi.mock("#/pages/registration/data/step-loader", () => ({
  step_loader: () => () => null,
}));
vi.mock("#/pages/registration/update-action", () => ({
  update_action: () => vi.fn(),
}));

import Page from "./route";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const SLUG_30 = "harbor-light-food-bank-of-ohio";

/** step 2 answered, slug aside */
const REG = {
  id: RID,
  r_id: "jane@test.com",
  status: "01",
  o_type: "501c3",
  o_ein: "123456789",
  r_first_name: "Jane",
  r_last_name: "Doe",
  o_name: "Harbor Light Food Bank",
  r_org_role: "ceo",
  rm: "search-engines",
  o_website: "https://harborlight.org",
  o_hq_country: "United States",
  o_designation: "Charity",
  o_active_in_countries: [],
};

const render_step = async (
  action: (args: { request: Request }) => unknown,
  reg: Record<string, unknown> = {}
) => {
  const Stub = createRoutesStub([
    {
      id: "routes/_app.register.$reg_id",
      path: "/register/:reg_id",
      Component: Outlet,
      children: [
        {
          path: "2",
          Component: Page as any,
          loader: () => ({ ...REG, ...reg }),
          action,
        },
        { path: "3", Component: () => <p>step three</p> },
      ],
    },
  ]);
  const screen = await render(<Stub initialEntries={[`/register/${RID}/2`]} />);
  const slug = screen.getByLabelText("Organization slug");
  await expect.element(slug).toBeVisible();
  return { screen, slug };
};

const continue_ = (screen: Awaited<ReturnType<typeof render_step>>["screen"]) =>
  screen.getByRole("button", { name: "Continue", exact: true }).click();

afterEach(async () => {
  await cleanup();
  await reset_viewport();
});

describe("step 2 countries field", () => {
  test("selects countries via the labelled combobox and sends them on Continue", async () => {
    let body: unknown;
    const action = vi.fn(async ({ request }: { request: Request }) => {
      body = await request.json();
      return null;
    });
    const { screen } = await render_step(action);

    const countries = screen.getByRole("combobox", {
      name: "Select the countries your organization is active in",
    });
    await countries.fill("Kenya");
    await screen.getByRole("option", { name: "Kenya", exact: true }).click();
    await continue_(screen);

    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(body).toMatchObject({
      update_type: "org",
      o_active_in_countries: ["Kenya"],
    });
  });
});

describe("step 2 organization slug", () => {
  test("an optional field after countries, previewing the page's address as it's typed", async () => {
    const { screen, slug } = await render_step(vi.fn());

    await expect
      .element(slug)
      .toHaveAttribute("placeholder", "harbor-light-food-bank");
    await expect.element(slug).toHaveValue("");
    await expect.element(slug).not.toHaveAttribute("aria-required");
    // no asterisk and no "(optional)": the label's flag is unset
    await expect
      .element(screen.getByText("Organization slug", { exact: true }))
      .not.toHaveAttribute("data-required");
    expect(screen.getByText("Your org slug will be part").query()).toBeNull();

    await slug.fill(" harbor-light ");

    await expect
      .element(
        screen.getByText(
          "Your org slug will be part of your campaign URLs, like"
        )
      )
      .toMatchTextContent(
        /^Your org slug will be part of your campaign URLs, like https?:\/\/\S+\/org\/harbor-light\/your-campaign$/
      );
  });

  test("says the slug can't change after approval, and describes the input with it", async () => {
    const { screen, slug } = await render_step(vi.fn());

    const note = screen.getByText(
      "You can't change your org slug after your application is approved."
    );
    await expect.element(note).toBeVisible();
    const id = note.element().id;
    expect(id).not.toBe("");
    expect(slug.element().getAttribute("aria-describedby")).toContain(id);
    // the note comes under the field, after its link line once one shows
    await slug.fill("harbor-light");
    const line = screen
      .getByText("Your org slug will be part of your campaign URLs, like")
      .element();
    expect(
      line.compareDocumentPosition(note.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(slug.element().getAttribute("aria-describedby")).toContain(id);
  });

  test("continues with an empty slug, sending none", async () => {
    const action = vi.fn(async ({ request }: { request: Request }) => {
      expect(await request.json()).not.toHaveProperty("o_slug");
      return redirect(`/register/${RID}/3`);
    });
    const { screen } = await render_step(action, { o_website: undefined });

    await screen
      .getByLabelText("Website of your organization")
      .fill("harborlight.org");
    await continue_(screen);

    await expect.element(screen.getByText("step three")).toBeVisible();
    expect(action).toHaveBeenCalledOnce();
  });

  test("sends a typed slug trimmed", async () => {
    let body: unknown;
    const action = vi.fn(async ({ request }: { request: Request }) => {
      body = await request.json();
      return null;
    });
    const { screen, slug } = await render_step(action);

    await slug.fill("  harbor-light ");
    await continue_(screen);

    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(body).toMatchObject({ update_type: "org", o_slug: "harbor-light" });
  });

  test("a stored slug is pre-filled, and clearing it sends an empty one", async () => {
    let body: unknown;
    const action = vi.fn(async ({ request }: { request: Request }) => {
      body = await request.json();
      return null;
    });
    const { screen, slug } = await render_step(action, { o_slug: "harbor" });

    await expect.element(slug).toHaveValue("harbor");
    await slug.clear();
    await continue_(screen);

    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(body).toMatchObject({ update_type: "org", o_slug: "" });
  });

  test("editing another field leaves a stored slug unsent", async () => {
    let body: unknown;
    const action = vi.fn(async ({ request }: { request: Request }) => {
      body = await request.json();
      return null;
    });
    const { screen, slug } = await render_step(action, { o_slug: "harbor" });

    await screen
      .getByLabelText("Website of your organization")
      .fill("newsite.org");
    await continue_(screen);

    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(body).toMatchObject({ update_type: "org" });
    expect(body).toHaveProperty("o_website");
    expect(body).not.toHaveProperty("o_slug");
    await expect.element(slug).toHaveValue("harbor");
  });

  test("accepts a 30-character slug", async () => {
    let body: unknown;
    const action = vi.fn(async ({ request }: { request: Request }) => {
      body = await request.json();
      return null;
    });
    const { screen, slug } = await render_step(action);

    await slug.fill(SLUG_30);
    await continue_(screen);

    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(body).toMatchObject({ o_slug: SLUG_30 });
    await expect.element(slug).toHaveAttribute("aria-invalid", "false");
  });

  test.each([
    [SLUG_30.concat("x"), "Use 30 characters or fewer"],
    ["1234", "Don't use only numbers"],
    ["harbor light", "Use only English letters (a-z), numbers, and - . _ ~"],
    ["harbor..light", "Don't use two dots in a row"],
    [".harbor", "Don't start or end with a dot"],
    ["admin", "Pick a different slug: admin is reserved"],
  ])("refuses %s on Continue, saying why", async (value, message) => {
    const action = vi.fn();
    const { screen, slug } = await render_step(action);

    await slug.fill(value);
    await continue_(screen);

    await expect
      .element(screen.getByText(message, { exact: true }))
      .toBeVisible();
    await expect.element(slug).toHaveAttribute("aria-invalid", "true");
    await expect.element(slug).toHaveFocus();
    expect(action).not.toHaveBeenCalled();
  });

  test("a taken slug shows in the field, focused, and clears as it's retyped", async () => {
    const action = vi.fn(() =>
      data(
        { field_errors: { o_slug: 'Slug "harbor-light" is already taken' } },
        { status: 400 }
      )
    );
    const { screen, slug } = await render_step(action);

    await slug.fill("harbor-light");
    await continue_(screen);

    await expect
      .element(screen.getByText('Slug "harbor-light" is already taken'))
      .toBeVisible();
    await expect.element(slug).toHaveFocus();
    await expect.element(slug).toHaveAttribute("aria-invalid", "true");

    await userEvent.type(slug, "-ohio");

    await expect
      .element(screen.getByText("is already taken"))
      .not.toBeInTheDocument();
  });

  test("a 30-character slug's address wraps inside the field's width at 375", async () => {
    await page.viewport(375, 896);
    const { screen, slug } = await render_step(vi.fn());

    await slug.fill(SLUG_30);

    const sub = screen.getByText(
      "Your org slug will be part of your campaign URLs, like"
    );
    await expect.element(sub).toMatchTextContent(SLUG_30);
    // the preview's parent is the field's own box (label, input, error, preview)
    const field = sub.element().parentElement as HTMLElement;
    expect(field.scrollWidth).toBeLessThanOrEqual(field.clientWidth);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
  });
});

describe("step 2 website validation and server refusals", () => {
  test("refuses a spaced website before submitting, then saves once fixed", async () => {
    let body: unknown;
    const action = vi.fn(async ({ request }: { request: Request }) => {
      body = await request.json();
      return redirect(`/register/${RID}/3`);
    });
    const { screen } = await render_step(action, { o_website: undefined });
    const website = screen.getByLabelText("Website of your organization");

    await website.fill("Kebenei Foundation Official");
    await continue_(screen);

    await expect
      .element(
        screen.getByText("enter a web address without spaces", { exact: true })
      )
      .toBeVisible();
    await expect.element(website).toHaveAttribute("aria-invalid", "true");
    await expect.element(website).toHaveFocus();
    expect(action).not.toHaveBeenCalled();

    await website.fill("kebeneifoundation.org");
    await continue_(screen);

    await expect.element(screen.getByText("step three")).toBeVisible();
    expect(action).toHaveBeenCalledOnce();
    expect(body).toEqual({
      update_type: "org",
      o_website: "https://kebeneifoundation.org",
    });
  });

  test.each(["", "   "])(
    "requires a website when %j is submitted",
    async (value) => {
      const action = vi.fn();
      const { screen } = await render_step(action, { o_website: undefined });
      const website = screen.getByLabelText("Website of your organization");

      if (value) await website.fill(value);
      await continue_(screen);

      await expect
        .element(screen.getByText("required", { exact: true }))
        .toBeVisible();
      await expect.element(website).toHaveAttribute("aria-invalid", "true");
      await expect.element(website).toHaveFocus();
      expect(action).not.toHaveBeenCalled();
    }
  );

  test.each(["N/A", "http://kebenei.org", "kebenei%20foundation.org"])(
    "refuses invalid website %s on the client",
    async (value) => {
      const action = vi.fn();
      const { screen } = await render_step(action, { o_website: undefined });
      const website = screen.getByLabelText("Website of your organization");

      await website.fill(value);
      await continue_(screen);

      await expect
        .element(screen.getByText("invalid url", { exact: true }))
        .toBeVisible();
      await expect.element(website).toHaveAttribute("aria-invalid", "true");
      await expect.element(website).toHaveFocus();
      expect(action).not.toHaveBeenCalled();
    }
  );

  test("focuses repeated identical server refusals, clears the notice on client error, then advances on retry", async () => {
    const bodies: unknown[] = [];
    const action = vi
      .fn(async ({ request }: { request: Request }) => {
        bodies.push(await request.json());
        return redirect(`/register/${RID}/3`);
      })
      .mockImplementationOnce(async ({ request }: { request: Request }) => {
        bodies.push(await request.json());
        return resp.fail(400, "invalid url");
      })
      .mockImplementationOnce(async ({ request }: { request: Request }) => {
        bodies.push(await request.json());
        return resp.fail(400, "invalid url");
      });
    const { screen } = await render_step(action, { o_website: undefined });
    const website = screen.getByLabelText("Website of your organization");

    await website.fill("kebeneifoundation.org");
    await continue_(screen);

    const notice = screen.getByRole("alert");
    await expect.element(notice).toBeVisible();
    await expect.element(notice).toHaveTextContent("invalid url");
    await expect.element(notice).toHaveFocus();

    // second identical refusal still moves focus back from Continue to the alert
    await continue_(screen);
    await expect.element(notice).toHaveFocus();

    // a subsequent client validation error clears the stale server notice
    await website.fill("Kebenei Foundation");
    await continue_(screen);
    await expect.element(notice).not.toBeInTheDocument();
    await expect.element(website).toHaveFocus();

    await website.fill("kebeneifoundation.org");
    await continue_(screen);

    await expect.element(screen.getByText("step three")).toBeVisible();
    expect(action).toHaveBeenCalledTimes(3);
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toEqual({
      update_type: "org",
      o_website: "https://kebeneifoundation.org",
    });
  });
});
