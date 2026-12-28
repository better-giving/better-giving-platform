import { clear_toasts, Toaster } from "@better-giving/ui";
import {
  createRoutesStub,
  redirect,
  ScrollRestoration,
  useNavigate,
} from "react-router";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import type { ISupporterNpo } from "$/pg/queries/supporter-campaign";

// covers what the page does with each answer; which answer the server gives is
// covered by the routes' own tests
vi.mock("./api", () => ({ loader: vi.fn(), action: vi.fn() }));
vi.mock("#/routes/dashboard.funds_.$id_.edit/api", () => ({
  loader: vi.fn(),
  action: vi.fn(),
}));

import EditPage from "#/routes/dashboard.funds_.$id_.edit/route";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import { keep_form } from "./form";
import NewPage from "./route";
import type { IPageInput, TIntent } from "./schema";

const npo = (id: number, name: string): ISupporterNpo => ({
  id,
  name,
  slug: null,
  logo: null,
  city: "Salem",
  state: "OR",
  open: true,
});
const BANK = npo(1, "Riverside Community Food Bank");
const MUSEUM = npo(2, "River Museum");
const SHELTER = npo(3, "Shelter Friends");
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
/** the server's side of each request */
const server = {
  own: [] as ISupporterNpo[],
  others: [] as ISupporterNpo[],
  stored: {} as { live?: boolean; page?: object },
  answer: vi.fn<(posted: IPosted) => unknown>(),
};

/** how many times the edit page was read */
let loads = 0;

beforeEach(() => {
  clear_toasts();
  loads = 0;
  server.own = [];
  server.others = [BANK, MUSEUM, SHELTER];
  server.stored = {};
  server.answer.mockReset().mockReturnValue({ errors: {} });
});

const send = async ({ request }: { request: Request }) => {
  const posted = await request.json();
  return keep_form(async () => server.answer(posted));
};

function choices(url: URL) {
  const query = url.searchParams.get("query")?.toLowerCase() ?? "";
  const named = (all: ISupporterNpo[]) =>
    all.filter((x) => x.name.toLowerCase().includes(query));
  const others = named(server.others);
  return {
    view: "choose",
    own: named(server.own),
    items: others,
    page: 1,
    pages: 1,
    total: others.length,
    draft: url.searchParams.get("draft"),
  };
}

function Back() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Go back
    </button>
  );
}

const open = (at: string) => {
  const Stub = createRoutesStub([
    {
      path: "/campaigns/new",
      Component: (props: any) => (
        <>
          <NewPage {...props} />
          <Back />
        </>
      ),
      HydrateFallback: () => null,
      loader: ({ request }) => {
        const url = new URL(request.url);
        const id = Number(url.searchParams.get("npo"));
        const picked = server.others.find((x) => x.id === id);
        return picked
          ? { view: "form", npo: picked, origin: "https://better.giving" }
          : choices(url);
      },
      action: send as any,
    },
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
          moved: false,
          origin: "https://better.giving",
        };
      },
      action: send as any,
    },
  ]);
  return render(
    <Toaster>
      <Stub initialEntries={[at]} />
    </Toaster>
  );
};

const button = (name: string) => page.getByRole("button", { name });
const field = (name: string | RegExp) => page.getByRole("textbox", { name });
const row = (name: string) => page.getByRole("link", { name });

describe("choosing a nonprofit", () => {
  const search = () => page.getByRole("searchbox");

  it("moves between the search and the rows with the arrow keys", async () => {
    server.own = [npo(9, "River Trust")];
    await open("/campaigns/new");
    await expect.element(search()).toHaveFocus();

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(row("River Trust")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(row(BANK.name)).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    await expect.element(search()).toHaveFocus();
  });

  it("announces how many match, and Escape clears the search", async () => {
    await open("/campaigns/new");
    const count = page.getByRole("status").filter({ hasText: "nonprofit" });
    await expect.element(count).toHaveTextContent("3 nonprofits");

    await search().fill("museum");
    await expect.element(count).toHaveTextContent("1 nonprofit");
    await expect.element(row(BANK.name)).not.toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await expect.element(row(BANK.name)).toBeVisible();
    await expect.element(search()).toHaveValue("");
    await expect.element(search()).toHaveFocus();

    // from a row as well as from the field
    await search().fill("museum");
    await expect.element(count).toHaveTextContent("1 nonprofit");
    await userEvent.keyboard("{ArrowDown}{Escape}");
    await expect.element(row(BANK.name)).toBeVisible();
    await expect.element(search()).toHaveFocus();
  });

  it("Clear search brings the list back and returns to the field", async () => {
    await open("/campaigns/new?query=riverton");
    await expect
      .element(
        page.getByRole("heading", {
          name: "No nonprofit matches “riverton”",
        })
      )
      .toBeVisible();

    await button("Clear search").click();
    await expect.element(row(BANK.name)).toBeVisible();
    await expect.element(search()).toHaveValue("");
    await expect.element(search()).toHaveFocus();
  });

  it("opens the form with focus on its heading", async () => {
    await open("/campaigns/new");
    await row(BANK.name).click();
    await expect
      .element(page.getByRole("heading", { name: "Start a campaign" }))
      .toHaveFocus();
  });

  it("changing the nonprofit keeps what was typed", async () => {
    await open("/campaigns/new?npo=1");
    await field(/campaign link/i).fill("harvest-day");
    await button("Change nonprofit").click();
    // no name to keep a draft under, so nothing was sent
    expect(server.answer).not.toHaveBeenCalled();

    await search().fill("museum");
    await expect.element(row(BANK.name)).not.toBeInTheDocument();
    await row(MUSEUM.name).click();
    await expect
      .element(page.getByText(MUSEUM.name, { exact: true }))
      .toBeVisible();
    await expect.element(field(/campaign link/i)).toHaveValue("harvest-day");
  });

  it("Back from the chooser still has what was typed", async () => {
    await open("/campaigns/new?npo=1");
    await field(/campaign link/i).fill("harvest-day");
    await button("Change nonprofit").click();
    await expect.element(search()).toBeVisible();
    await button("Go back").click();
    await expect.element(field(/campaign link/i)).toHaveValue("harvest-day");
  });

  it("changing a saved draft's nonprofit keeps the draft", async () => {
    await open(EDIT);
    await button("Change nonprofit").click();
    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    expect(server.answer.mock.calls[0]?.[0]).toMatchObject({
      intent: "move",
      page: { name: "Winter meals" },
    });
  });

  it("a row picked for a draft leads back to that draft", async () => {
    await open("/campaigns/new?draft=abc");
    await expect
      .element(row(MUSEUM.name))
      .toHaveAttribute("href", `${EDIT}?npo=${MUSEUM.id}`);
  });
});

describe("writing the page", () => {
  it("fills the link from the name until the link is edited", async () => {
    await open("/campaigns/new?npo=1");
    const link = field(/campaign link/i);
    await field("Name").fill("Winter meals");
    await expect.element(link).toHaveValue("winter-meals");

    await link.fill("meals");
    await field("Name").fill("Summer meals");
    await expect.element(link).toHaveValue("meals");
  });

  it("holds an empty page, and an edit clears only its own message", async () => {
    await open("/campaigns/new?npo=1");
    await button("Send for approval").click();

    const name = field("Name");
    await expect
      .element(name)
      .toHaveAccessibleDescription("Enter a name for your campaign.");
    await expect.element(name).toHaveFocus();
    expect(server.answer).not.toHaveBeenCalled();

    // the link follows the name, which answers its message too
    await name.fill("Winter meals");
    await expect
      .element(page.getByText("Enter a name for your campaign."))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Enter a campaign link."))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Write your story.")).toBeVisible();
  });

  it("Enter in a field saves, and does not send", async () => {
    await open("/campaigns/new?npo=1");
    await field("Name").fill("Winter meals");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    expect(server.answer.mock.calls[0]?.[0]).toMatchObject({
      intent: "save",
      page: { name: "Winter meals", slug: "winter-meals", target_smart: true },
    });
  });

  it("saves a draft without the amounts left empty", async () => {
    await open("/campaigns/new?npo=1");
    await field("Name").fill("Winter meals");
    await button("Add suggested amount").click();
    await button("Add suggested amount").click();
    await field(/^Suggested amount 2/).fill("20");
    // each amount sits on its own description's row
    const top = (name: string | RegExp) =>
      field(name).element().getBoundingClientRect().top;
    const amount = top(/^Suggested amount 2/);
    const description = top("Description of suggested amount 2");
    expect(Math.abs(amount - description)).toBeLessThan(1);
    await button("Save").click();

    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    expect(server.answer.mock.calls[0]?.[0].page.increments).toEqual([
      { value: "20", label: "" },
    ]);
  });

  it("a request that fails keeps the form as it was typed", async () => {
    server.answer.mockImplementation(() => {
      throw new TypeError("Failed to fetch");
    });
    await open("/campaigns/new?npo=1");
    await field("Name").fill("Winter meals");
    await button("Save").click();

    await expect.element(page.getByText(GENERIC_ERROR_MESSAGE)).toBeVisible();
    await expect.element(field("Name")).toHaveValue("Winter meals");
    await expect
      .element(button("Save"))
      .not.toHaveAttribute("aria-disabled", "true");
  });

  it("a refused story puts the person in its text", async () => {
    await open(EDIT);
    server.answer.mockReturnValue({
      errors: { story: "Remove the shop link." },
    });
    await button("Send for approval").click();
    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    expect(server.answer.mock.calls[0]?.[0]).toMatchObject({
      intent: "send",
      page: { name: "Winter meals", slug: "winter-meals" },
    });
    const story = field("Story");
    await expect
      .element(story)
      .toHaveAccessibleDescription(/Remove the shop link\./);
    await expect.element(story).toHaveFocus();
  });

  it("goes to the draft's own address once a first send made one", async () => {
    server.answer.mockReturnValue({
      errors: { slug: "That link is already used by another campaign." },
      draft_id: "abc",
    });
    await open("/campaigns/new?npo=1");
    await field("Name").fill("Autumn meals");
    await field("Story").fill("Warm meals.");
    await button("Send for approval").click();

    await expect
      .element(page.getByRole("heading", { name: "Edit campaign" }))
      .toBeInTheDocument();
    await expect.element(field("Name")).toHaveValue("Autumn meals");
    const link = field(/campaign link/i);
    await expect
      .element(link)
      .toHaveAccessibleDescription(/already used by another campaign/);
    await expect.element(link).toHaveFocus();
  });

  it("says when the nonprofit stopped taking campaigns", async () => {
    server.answer.mockReturnValue({ errors: {}, closed: true });
    await open(EDIT);
    await button("Send for approval").click();
    await expect
      .element(
        page.getByText(`${BANK.name} no longer takes new supporter campaigns.`)
      )
      .toBeVisible();
  });

  it("says when the day's requests are used up, until the next press", async () => {
    server.answer.mockReturnValue({ errors: {}, limited: true });
    await open(EDIT);
    await field("Name").fill("Autumn meals");
    await button("Send for approval").click();
    const limit = page.getByText(
      "You can send 10 requests a day. Try again tomorrow."
    );
    await expect.element(limit).toBeVisible();
    await expect
      .poll(() => document.activeElement?.textContent)
      .toBe("You can send 10 requests a day. Try again tomorrow.");
    await expect.element(field("Name")).toHaveValue("Autumn meals");

    server.answer.mockReturnValue({ errors: {} });
    await button("Save").click();
    await expect.element(limit).not.toBeInTheDocument();
  });

  it("a save leaves the person where they were in the page", async () => {
    server.answer.mockImplementation(() => {
      throw redirect(EDIT);
    });
    await open(EDIT);
    await field("Name").fill("Autumn meals");
    const save = button("Save");
    save.element().scrollIntoView();
    const at = window.scrollY;
    expect(at).toBeGreaterThan(0);
    // read again once the redirect has loaded the page
    server.stored.page = { name: "Autumn meals", slug: "read-again" };
    (save.element() as HTMLElement).click();
    await expect.poll(() => loads).toBeGreaterThan(1);
    await expect.element(save).not.toHaveAttribute("aria-disabled", "true");
    expect(window.scrollY).toBe(at);
  });

  it("asks before a page load drops unsaved text, and only then", async () => {
    const asks = () => {
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    };
    await open(EDIT);
    await expect.element(field("Name")).toHaveValue("Winter meals");
    expect(asks()).toBe(false);
    await field("Name").fill("Autumn meals");
    await expect.poll(asks).toBe(true);
  });

  it("follows a link away from unsaved text as a page load, which asks", async () => {
    // the load itself would take this test's page away
    const loaded: string[] = [];
    const stop = (e: any) => {
      loaded.push(new URL(e.destination.url).pathname);
      e.preventDefault();
    };
    const { navigation } = window as any;
    navigation.addEventListener("navigate", stop);
    onTestFinished(() => navigation.removeEventListener("navigate", stop));

    await open(EDIT);
    await field("Name").fill("Autumn meals");
    await row("My campaigns").click();

    await expect.poll(() => loaded).toEqual(["/dashboard/funds"]);
    await expect.element(field("Name")).toHaveValue("Autumn meals");
  });

  it("sends a story with a list and a bold link in it", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("https://npo.test/");
    await open(EDIT);
    await field("Story").click();
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    await button("Insert link").click();
    await button("Bold").click();
    await button("Bulleted list").click();
    await button("Send for approval").click();

    await expect.poll(() => server.answer.mock.calls).toHaveLength(1);
    const sent = JSON.parse(server.answer.mock.calls[0]![0].page.story);
    const [link] = sent[0].markDefs;
    expect(link.href).toBe("https://npo.test/");
    expect(sent[0].listItem).toBe("bullet");
    expect(sent[0].children.at(-1).marks).toEqual([link._key, "strong"]);
  });

  it("names each video's buttons", async () => {
    server.stored.page = { videos: ["https://youtu.be/dQw4w9WgXcQ"] };
    await open(EDIT);
    await expect.element(button("Edit video 1")).toBeVisible();
    await expect.element(button("Remove video 1")).toBeVisible();
  });
});

describe("the photo", () => {
  const PHOTO = "https://uploads.example/van-0123456789abcdef.png";
  const pick = async (bytes = 3) =>
    userEvent.upload(
      await vi.waitFor(() => {
        const input = document.querySelector("input[type='file']");
        if (!input) throw new Error("no photo field");
        return input;
      }),
      new File([new Uint8Array(bytes)], "van.png", { type: "image/png" })
    );

  it("Save and Change nonprofit wait for a photo that is uploading, and Save then stores it", async () => {
    let arrive!: (res: Response) => void;
    const upload = new Promise<Response>((resolve) => {
      arrive = resolve;
    });
    const sent = vi.spyOn(window, "fetch").mockReturnValue(upload);
    onTestFinished(() => sent.mockRestore());
    await open(EDIT);
    await pick();
    await expect.element(button("Cancel")).toBeVisible();

    // a held press: playwright's own click waits out aria-disabled
    for (const name of ["Save", "Change nonprofit"]) {
      await expect.element(button(name)).toHaveAttribute("aria-disabled");
      (button(name).element() as HTMLElement).click();
    }
    await expect.element(button("Cancel")).toBeVisible();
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

  it("a refused photo doesn't take the focus from the field that stops the send", async () => {
    await open(EDIT);
    await expect.element(field("Name")).toBeVisible();
    await page.getByText("Set my own goal", { exact: true }).click();
    await pick(5e6);
    await expect
      .element(page.getByText("van.png is 5 MB, over the 4 MB limit."))
      .toBeVisible();

    await button("Send for approval").click();

    await expect.element(page.getByLabelText("Amount to raise")).toHaveFocus();
    expect(server.answer).not.toHaveBeenCalled();
  });
});

describe("a live campaign", () => {
  it("can be sent only while something differs", async () => {
    server.stored = { live: true };
    await open(EDIT);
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
