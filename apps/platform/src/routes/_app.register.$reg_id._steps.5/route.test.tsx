import { createRoutesStub } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { resp } from "@/helpers/https";

// the page's own server modules: the stub supplies its loader and action
vi.mock("./submit-action", () => ({ submit_action: vi.fn() }));
vi.mock("#/pages/registration/data/step-loader", () => ({
  step_loader: () => () => null,
}));

import Page from "./route";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const CLAIMED =
  "This Stripe account is now connected elsewhere on Better Giving. Connect a different account or add a bank account, then submit again.";
const W9_REASON =
  "Grants can count as taxable income. The W-9 gives us the name and tax number to report them to the IRS.";
const FSA_REASON =
  "This makes Better Giving your sponsor. We receive tax-deductible donations for your work and pay them to you as grants.";
const FSA = "Fiscal sponsorship agreement";
const EMAIL_ONE = "We'll email you when it's ready to sign.";
const EMAIL_EACH = "We'll email you when each is ready to sign.";

type Row = Record<string, unknown>;

const stub = (action: () => unknown, reg: Row = {}) =>
  createRoutesStub([
    {
      // nested as in the app: a `../` link resolves against this route
      path: "/register/:reg_id",
      children: [
        {
          path: "5",
          Component: Page as any,
          loader: () => ({ id: RID, status: "01", o_type: "501c3", ...reg }),
          action,
          ErrorBoundary: () => <p>error boundary</p>,
        },
      ],
    },
  ]);

const render_page = async (reg: Row, action: () => unknown = vi.fn()) => {
  const Stub = stub(action, reg);
  const screen = await render(<Stub initialEntries={[`/register/${RID}/5`]} />);
  await expect.element(screen.getByRole("heading", { level: 2 })).toBeVisible();
  return screen;
};
type Screen = Awaited<ReturnType<typeof render_page>>;

const headline = (screen: Screen) =>
  screen.getByRole("heading", { level: 2 }).element().textContent;

/** titles of the groups marked as the one moving now */
const current = (screen: Screen) =>
  Array.from(
    screen.container.querySelectorAll('[aria-current="step"] h3'),
    (h) => h.textContent
  );

const groups = (screen: Screen) =>
  Array.from(screen.container.querySelectorAll("h3"), (h) => h.textContent);

/** the list item an applicant reads under `name`; a document's reason can say
 * the name again, after it */
const item = (screen: Screen, name: string) =>
  page.elementLocator(
    screen.getByText(name, { exact: true }).first().element().closest("li")!
  );

/** what an item says, line by line */
const lines = (screen: Screen, name: string) =>
  (item(screen, name).element() as HTMLElement).innerText
    .split("\n")
    .filter(Boolean);

const ticks = (screen: Screen, name: "Done" | "Signed") =>
  screen.getByRole("img", { name, exact: true }).elements().length;

const sign_links = (screen: Screen) =>
  screen
    .getByRole("link", { name: /^Sign your/ })
    .elements()
    .map((e) => e.textContent);

const AT = "2026-12-24T10:00:00.000Z";
const project = { status: "02", o_type: "us-model-c" };
const w9_sent = { w9_sent_at: AT };
const w9_signed = { ...w9_sent, o_w9_doc_eid: "w9" };
const fsa_sent = { fsa_released_at: AT };
const fsa_signed = { ...fsa_sent, o_fsa_signed_doc_url: "https://s/signed" };

describe("step 5 in each state", () => {
  test.each<[string, Row, string, string]>([
    ["a draft", { status: "01" }, "Ready to submit", "Application"],
    ["no status", { status: null }, "Ready to submit", "Application"],
    [
      "rejected",
      { status: "04", o_type: "us-model-c" },
      "Your application was rejected",
      "Application",
    ],
    [
      "in review with nothing sent",
      project,
      "Your application is in review",
      "Documents to sign",
    ],
    [
      "both sent",
      { ...project, ...w9_sent, ...fsa_sent },
      "Your documents are ready to sign",
      "Documents to sign",
    ],
    [
      "W-9 sent",
      { ...project, ...w9_sent },
      "Your W-9 is ready to sign",
      "Documents to sign",
    ],
    [
      "W-9 signed, agreement not sent",
      { ...project, ...w9_signed },
      "Your application is in review",
      "Documents to sign",
    ],
    [
      "W-9 signed, agreement sent",
      { ...project, ...w9_signed, ...fsa_sent },
      "Your fiscal sponsorship agreement is ready to sign",
      "Documents to sign",
    ],
    [
      "everything signed",
      { ...project, ...w9_signed, ...fsa_signed },
      "Your application is in final review",
      "Approval",
    ],
    [
      "a 501(c)(3) in review",
      { status: "02", o_type: "501c3" },
      "Your application is in review",
      "Approval",
    ],
  ])("%s", async (_, reg, title, moving) => {
    const screen = await render_page(reg);

    expect(headline(screen)).toBe(title);
    expect(current(screen)).toEqual([moving]);
  });
});

describe("step 5 documents", () => {
  test("nothing sent: both listed with their reasons and one shared note", async () => {
    const screen = await render_page(project);

    for (const [name, reason] of [
      ["W-9", W9_REASON],
      [FSA, FSA_REASON],
    ]) {
      expect(lines(screen, name)).toEqual([name, reason]);
      await expect
        .element(item(screen, name).getByRole("img", { name: "Not done yet" }))
        .toBeVisible();
    }
    await expect.element(screen.getByText(EMAIL_EACH)).toBeVisible();
    expect(screen.getByText(EMAIL_ONE).query()).toBeNull();
    expect(sign_links(screen)).toEqual([]);
  });

  test("both sent: only the W-9 can be signed", async () => {
    const screen = await render_page({ ...project, ...w9_sent, ...fsa_sent });

    expect(sign_links(screen)).toEqual(["Sign your W-9"]);
    await expect
      .element(item(screen, "W-9").getByRole("link"))
      .toHaveAttribute("href", `/register/${RID}/sign`);
    expect(lines(screen, "W-9")).toEqual(["W-9", W9_REASON, "Sign your W-9"]);
    expect(lines(screen, FSA)).toEqual([
      FSA,
      FSA_REASON,
      "Sign your W-9 first.",
    ]);
    expect(screen.getByText(/We'll email/).query()).toBeNull();
  });

  test("one sent, the other not: the note is under the one still to come", async () => {
    const w9_open = await render_page({ ...project, ...w9_sent });
    expect(sign_links(w9_open)).toEqual(["Sign your W-9"]);
    expect(lines(w9_open, FSA)).toEqual([FSA, FSA_REASON, EMAIL_ONE]);
    await cleanup();

    const fsa_open = await render_page({ ...project, ...fsa_sent });
    expect(sign_links(fsa_open)).toEqual(["Sign your agreement"]);
    expect(lines(fsa_open, "W-9")).toEqual(["W-9", W9_REASON, EMAIL_ONE]);
  });

  test("a signed document is ticked and drops its reason; the other keeps its own", async () => {
    const waiting = await render_page({ ...project, ...w9_signed });
    await expect
      .element(item(waiting, "W-9").getByRole("img", { name: "Signed" }))
      .toBeVisible();
    expect(lines(waiting, "W-9")).toEqual(["W-9"]);
    expect(lines(waiting, FSA)).toEqual([FSA, FSA_REASON, EMAIL_ONE]);
    expect(sign_links(waiting)).toEqual([]);
    await cleanup();

    const open = await render_page({ ...project, ...w9_signed, ...fsa_sent });
    expect(sign_links(open)).toEqual(["Sign your agreement"]);
    expect(open.getByText(/We'll email/).query()).toBeNull();
  });

  test("everything signed: two ticks, no button, and the decision is by email", async () => {
    const screen = await render_page({
      ...project,
      ...w9_signed,
      ...fsa_signed,
    });

    expect(ticks(screen, "Signed")).toBe(2);
    expect(sign_links(screen)).toEqual([]);
    expect(lines(screen, "Decision by Better Giving")).toEqual([
      "Decision by Better Giving",
      "We'll email it to you.",
    ]);
  });

  test.each(["01", "04"])(
    "a %s application lists what it will sign, unticked, with no note",
    async (status) => {
      const screen = await render_page({ status, o_type: "us-model-c" });

      expect(lines(screen, "W-9")).toEqual(["W-9", W9_REASON]);
      expect(lines(screen, FSA)).toEqual([FSA, FSA_REASON]);
      expect(ticks(screen, "Signed")).toBe(0);
      expect(screen.getByText(/We'll email/).query()).toBeNull();
      expect(sign_links(screen)).toEqual([]);
    }
  );

  test("an international applicant signs the agreement only", async () => {
    const screen = await render_page({ status: "02", o_type: "other" });

    expect(lines(screen, FSA)).toEqual([FSA, FSA_REASON, EMAIL_ONE]);
    expect(screen.getByText("W-9", { exact: true }).query()).toBeNull();
  });

  test("a 501(c)(3) has nothing to sign", async () => {
    const screen = await render_page({ status: "02", o_type: "501c3" });

    expect(groups(screen)).toEqual(["Application", "Approval"]);
  });
});

describe("step 5 application parts", () => {
  test.each([
    ["us-npo-no-irs-letter", "Documents", "details"],
    ["us-model-c", "Project", "details"],
    ["other", "Documents", "3"],
  ])("%s lists %s and changes it on its own page", async (o_type, part, to) => {
    const screen = await render_page({ o_type });

    for (const [name, step] of [
      ["Contact Details", "1"],
      ["Organization", "2"],
      [part, to],
      ["Banking", "4"],
    ]) {
      await expect
        .element(screen.getByRole("link", { name: `Change ${name}` }))
        .toHaveAttribute("href", `/register/${RID}/${step}`);
    }
  });

  test("a 501(c)(3) has no documents or project part", async () => {
    const screen = await render_page({ o_type: "501c3" });

    expect(ticks(screen, "Done")).toBe(3);
    expect(screen.getByText("Documents", { exact: true }).query()).toBeNull();
    expect(screen.getByText("Project", { exact: true }).query()).toBeNull();
  });

  test("set to manual wire: banking is ticked with nothing to change, and Back skips it", async () => {
    const screen = await render_page({ payout_method: "manual_wire" });

    expect(ticks(screen, "Done")).toBe(3);
    expect(
      screen.getByRole("link", { name: "Change Banking" }).query()
    ).toBeNull();
    await expect
      .element(screen.getByRole("link", { name: "Back" }))
      .toHaveAttribute("href", `/register/${RID}/2`);
  });

  test("in review every part is ticked and none can be changed", async () => {
    const screen = await render_page(project);

    expect(ticks(screen, "Done")).toBe(4);
    expect(screen.getByRole("link", { name: /^Change/ }).query()).toBeNull();
    expect(screen.getByRole("button").query()).toBeNull();
  });
});

describe("step 5 submit", () => {
  const submit = (screen: Screen) =>
    screen.getByRole("button", { name: "Submit application" });

  test("a refusal says why by the button, and the next press clears it", async () => {
    let release = () => {};
    const action = vi
      .fn()
      .mockImplementationOnce(() => resp.fail(409, CLAIMED))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ first: false });
          })
      );
    const screen = await render_page({}, action);

    await submit(screen).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent(CLAIMED);
    expect(headline(screen)).toBe("Your application wasn't submitted");
    expect(
      screen.getByRole("alert").element().closest("[aria-current]")
    ).not.toBeNull();
    await expect.element(submit(screen)).toHaveAccessibleDescription(CLAIMED);
    await expect
      .element(
        item(screen, "Banking").getByRole("img", { name: "Done", exact: true })
      )
      .toBeVisible();
    expect(screen.getByText("error boundary").query()).toBeNull();

    await submit(screen).click();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    expect(headline(screen)).toBe("Ready to submit");
    // until the answer is in, Back and Change do nothing
    await expect
      .element(screen.getByRole("button"))
      .toHaveAttribute("aria-busy", "true");
    for (const name of ["Back", "Change Banking"]) {
      const link = screen.getByRole("link", { name });
      await expect.element(link).toHaveAttribute("aria-disabled", "true");
      (link.element() as HTMLElement).click();
    }
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    release();
    await expect.element(submit(screen)).toBeVisible();
  });

  test("a rejected application is resubmitted, and a refusal keeps its headline", async () => {
    const screen = await render_page({ status: "04" }, () =>
      resp.fail(409, CLAIMED)
    );
    expect(screen.getByRole("link", { name: "Back" }).query()).toBeNull();

    await screen.getByRole("button", { name: "Resubmit" }).click();

    await expect.element(screen.getByRole("alert")).toHaveTextContent(CLAIMED);
    expect(headline(screen)).toBe("Your application was rejected");
  });
});

describe("step 5 rejection reason", () => {
  const reason =
    "The bank statement is over a year old.\nPlease add a new one.";
  const EMAILED = "The email we sent you says why.";

  test.each([
    ["04", "Why we rejected it"],
    ["01", "Why we rejected your application last time"],
  ])("status %s shows staff's words, line by line", async (status, label) => {
    const screen = await render_page({
      status,
      status_rejected_reason: `${reason}\n`,
    });

    await expect
      .element(screen.getByText(label, { exact: true }))
      .toBeVisible();
    const text = screen.getByText(/The bank statement/).element();
    expect((text as HTMLElement).innerText).toBe(reason);
    expect(screen.getByText(EMAILED).query()).toBeNull();
  });

  test("with none stored, a rejection points to the email and a draft says nothing", async () => {
    const rejected = await render_page({
      status: "04",
      status_rejected_reason: " ",
    });
    await expect.element(rejected.getByText(EMAILED)).toBeVisible();
    await cleanup();

    const draft = await render_page({ status: "01" });
    expect(draft.getByText(EMAILED).query()).toBeNull();
    expect(draft.getByText(/^Why we rejected/).query()).toBeNull();
  });

  test("an application in review never shows one", async () => {
    const screen = await render_page({
      ...project,
      status_rejected_reason: reason,
    });

    expect(screen.getByText(/^Why we rejected/).query()).toBeNull();
    expect(screen.getByText(/The bank statement/).query()).toBeNull();
  });
});

describe("step 5 profile address", () => {
  test("shows none while the application has no slug", async () => {
    const screen = await render_page({});

    expect(screen.getByText(/\/org\//).query()).toBeNull();
  });

  test("an unbroken 30-character slug stays inside the card on a 320 screen", async () => {
    const Stub = stub(vi.fn(), { o_slug: "harborlightcommunityfoodbankoh" });
    // the card's content width: 20px gutters, 1px edges and an 8px inset
    const screen = await render(
      <div style={{ width: 320 - 2 * (20 + 1 + 8) }}>
        <Stub initialEntries={[`/register/${RID}/5`]} />
      </div>
    );
    const address = screen.getByText(/better\.giving\/org\//);
    await expect.element(address).toBeVisible();
    await document.fonts.ready;

    const text = document.createRange();
    text.selectNodeContents(address.element());
    const right = Math.max(
      ...Array.from(text.getClientRects(), (r) => r.right)
    );
    const card = screen.container.firstElementChild!;
    expect(right).toBeLessThanOrEqual(card.getBoundingClientRect().right);
  });
});
