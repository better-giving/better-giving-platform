import { clear_toasts, Toaster } from "@better-giving/ui";
import { createRoutesStub, redirect, ScrollRestoration } from "react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import type { ISupporterNpo } from "$/pg/queries/supporter-campaign";

vi.mock("#/routes/dashboard.funds_.$id_.edit/api", () => ({
  loader: vi.fn(),
  action: vi.fn(),
}));

import EditPage from "#/routes/dashboard.funds_.$id_.edit/route";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import { keep_form } from "./form";
import type { IPageInput, TIntent } from "./schema";

const BANK: ISupporterNpo = {
  id: 1,
  name: "Riverside Community Food Bank",
  slug: null,
  logo: null,
  city: "Salem",
  state: "OR",
  open: true,
};
const EDIT = "/dashboard/funds/abc/edit";

const STORY = JSON.stringify([
  {
    _type: "block",
    _key: "b",
    style: "normal",
    markDefs: [],
    children: [{ _type: "span", _key: "s", text: "Warm meals.", marks: [] }],
  },
]);
const STORED = {
  name: "Winter meals",
  slug: "winter-meals",
  story: STORY,
  story_text: "",
  videos: [],
  banner: null,
  target_number: null,
  target_smart: true as const,
  ends_at: null,
  increments: [],
};

interface IPosted {
  intent: TIntent;
  page: IPageInput;
}

const server = {
  stored: {} as { live?: boolean; page?: object },
  answer: vi.fn<(posted: IPosted) => unknown>(),
};

let loads = 0;

beforeEach(() => {
  clear_toasts();
  loads = 0;
  server.stored = {};
  server.answer.mockReset().mockReturnValue({ errors: {} });
});

afterEach(async () => {
  await cleanup();
  clear_toasts();
});

const send = async ({ request }: { request: Request }) => {
  const posted = await request.json();
  return keep_form(async () => server.answer(posted));
};

const open = () => {
  const Stub = createRoutesStub([
    {
      path: "/dashboard/funds/:id/edit",
      Component: (props: any) => (
        <>
          <EditPage {...props} />
          <ScrollRestoration />
        </>
      ),
      HydrateFallback: () => null,
      loader: () => {
        loads++;
        return {
          id: "abc",
          page: { ...STORED, ...server.stored.page },
          live: !!server.stored.live,
          npo: BANK,
          origin: "https://better.giving",
        };
      },
      action: send as any,
    },
  ]);
  return render(
    <Toaster>
      <Stub initialEntries={[EDIT]} />
    </Toaster>
  );
};

const button = (name: string) => page.getByRole("button", { name });
const field = (name: string | RegExp) => page.getByRole("textbox", { name });
const link = (name: string) => page.getByRole("link", { name });

describe("editing a draft campaign", () => {
  it("fills the link from the name until the link is edited", async () => {
    server.stored.page = { name: "", slug: "" };
    await open();
    const slug = field(/campaign link/i);
    await field("Name").fill("Winter meals");
    await expect.element(slug).toHaveValue("winter-meals");

    await slug.fill("meals");
    await field("Name").fill("Summer meals");
    await expect.element(slug).toHaveValue("meals");
  });

  it("holds an incomplete send, focuses the first error, and clears edited errors", async () => {
    server.stored.page = { name: "", slug: "", story: "" };
    await open();
    await button("Send for approval").click();

    const name = field("Name");
    await expect
      .element(name)
      .toHaveAccessibleDescription("Enter a name for your campaign.");
    await expect.element(name).toHaveFocus();
    expect(server.answer).not.toHaveBeenCalled();

    await name.fill("Winter meals");
    await expect
      .element(page.getByText("Enter a name for your campaign."))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Enter a campaign link."))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Write your story.")).toBeVisible();
  });

  it("Enter in a field saves without sending", async () => {
    await open();
    await field("Name").fill("Autumn meals");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    expect(server.answer.mock.calls[0]?.[0]).toMatchObject({
      intent: "save",
      page: { name: "Autumn meals" },
    });
  });

  it("drops empty suggested amounts when saving a draft", async () => {
    await open();
    await button("Add suggested amount").click();
    await button("Add suggested amount").click();
    await field(/^Suggested amount 2/).fill("20");
    await button("Save").click();

    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    expect(server.answer.mock.calls[0]?.[0].page.increments).toEqual([
      { value: "20", label: "" },
    ]);
  });

  it("keeps typed values and shows an error toast when a request fails", async () => {
    server.answer.mockImplementation(() => {
      throw new TypeError("Failed to fetch");
    });
    await open();
    await field("Name").fill("Autumn meals");
    await button("Save").click();

    await expect.element(page.getByText(GENERIC_ERROR_MESSAGE)).toBeVisible();
    await expect.element(field("Name")).toHaveValue("Autumn meals");
    await expect
      .element(button("Save"))
      .not.toHaveAttribute("aria-disabled", "true");
  });

  it("focuses Story on a server story refusal", async () => {
    await open();
    server.answer.mockReturnValue({
      errors: { story: "Remove the shop link." },
    });
    await button("Send for approval").click();
    const story = field("Story");
    await expect
      .element(story)
      .toHaveAccessibleDescription(/Remove the shop link\./);
    await expect.element(story).toHaveFocus();
  });

  it("shows closed and rate-limit notices and clears limit on next submit", async () => {
    server.answer.mockReturnValue({ errors: {}, closed: true });
    await open();
    await button("Send for approval").click();
    await expect
      .element(
        page.getByText(`${BANK.name} no longer takes new supporter campaigns.`)
      )
      .toBeVisible();

    server.answer.mockReturnValue({ errors: {}, limited: true });
    await button("Send for approval").click();
    const limit = page.getByText(
      "You can send 10 requests a day. Try again tomorrow."
    );
    await expect.element(limit).toBeVisible();
    await expect
      .poll(() => document.activeElement?.textContent)
      .toBe("You can send 10 requests a day. Try again tomorrow.");

    server.answer.mockReturnValue({ errors: {} });
    await button("Save").click();
    await expect.element(limit).not.toBeInTheDocument();
  });

  it("preserves scroll position after saving a draft", async () => {
    server.answer.mockImplementation(() => {
      throw redirect(EDIT);
    });
    await open();
    await field("Name").fill("Autumn meals");
    const save = button("Save");
    save.element().scrollIntoView();
    const at = window.scrollY;
    expect(at).toBeGreaterThan(0);
    server.stored.page = { name: "Autumn meals", slug: "read-again" };
    (save.element() as HTMLElement).click();
    await expect.poll(() => loads).toBeGreaterThan(1);
    await expect.element(save).not.toHaveAttribute("aria-disabled", "true");
    expect(window.scrollY).toBe(at);
  });

  it("guards unsaved changes on beforeunload and in-app navigation", async () => {
    const asks = () => {
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    };
    const loaded: string[] = [];
    const stop = (e: any) => {
      loaded.push(new URL(e.destination.url).pathname);
      e.preventDefault();
    };
    const { navigation } = window as any;
    navigation.addEventListener("navigate", stop);
    onTestFinished(() => navigation.removeEventListener("navigate", stop));

    await open();
    expect(asks()).toBe(false);
    await field("Name").fill("Autumn meals");
    await expect.poll(asks).toBe(true);

    await link("My campaigns").click();
    await expect.poll(() => loaded).toEqual(["/dashboard/funds"]);
    await expect.element(field("Name")).toHaveValue("Autumn meals");
  });

  it("holds Save while a photo is uploading, then saves its url", async () => {
    const PHOTO = "https://uploads.example/van-0123456789abcdef.png";
    let arrive!: (res: Response) => void;
    const upload = new Promise<Response>((resolve) => {
      arrive = resolve;
    });
    const sent = vi.spyOn(window, "fetch").mockReturnValue(upload);
    onTestFinished(() => sent.mockRestore());

    await open();
    const input = await vi.waitFor(() => {
      const el = document.querySelector("input[type='file']");
      if (!el) throw new Error("no photo field");
      return el;
    });
    await userEvent.upload(
      input,
      new File([new Uint8Array(3)], "van.png", { type: "image/png" })
    );
    await expect.element(button("Cancel")).toBeVisible();
    await expect.element(button("Save")).toHaveAttribute("aria-disabled");
    (button("Save").element() as HTMLElement).click();
    expect(server.answer).not.toHaveBeenCalled();

    arrive(Response.json({ url: PHOTO }));
    await expect.element(button("Replace Photo")).toBeVisible();
    await button("Save").click();
    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    expect(server.answer.mock.calls[0]?.[0]).toMatchObject({
      intent: "save",
      page: { banner: PHOTO },
    });
  });

  it("keeps focus on the invalid form field when a photo was refused", async () => {
    await open();
    await expect.element(field("Name")).toBeVisible();
    await page.getByText("Set my own goal", { exact: true }).click();
    const input = await vi.waitFor(() => {
      const el = document.querySelector("input[type='file']");
      if (!el) throw new Error("no photo field");
      return el;
    });
    await userEvent.upload(
      input,
      new File([new Uint8Array(5e6)], "van.png", { type: "image/png" })
    );
    await expect
      .element(page.getByText("van.png is 5 MB, over the 4 MB limit."))
      .toBeVisible();

    await button("Send for approval").click();
    await expect.element(page.getByLabelText("Amount to raise")).toHaveFocus();
    expect(server.answer).not.toHaveBeenCalled();
  });
});

describe("editing a live campaign", () => {
  it("locks the link, hides Save, and enables submit only while edited", async () => {
    server.stored = { live: true };
    await open();
    const submit = button("Send changes for approval");
    await expect.element(submit).toBeDisabled();
    await expect.element(field(/campaign link/i)).toBeDisabled();
    await expect.element(button("Save")).not.toBeInTheDocument();

    await field("Name").fill("Winter meals 2");
    await expect.element(submit).toBeEnabled();
    await field("Name").fill("Winter meals");
    await expect.element(submit).toBeDisabled();

    await field("Name").fill("Winter meals 2");
    await submit.click();
    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    expect(server.answer.mock.calls[0]?.[0]).toMatchObject({
      intent: "send",
      page: { name: "Winter meals 2" },
    });
  });
});
