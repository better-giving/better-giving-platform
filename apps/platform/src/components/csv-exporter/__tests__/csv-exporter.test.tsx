import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { type_digits } from "#/__tests__/fixtures/date-segments";
import { catch_downloads } from "#/__tests__/fixtures/download";
import { settle_frames } from "#/__tests__/fixtures/layer-ready";
import { mswWorker } from "#/setup-tests-browser";

const report_mock = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error: report_mock }));

import { CsvExporter } from "../csv-exporter";

const headers = [
  { key: "key1", label: "Key1" },
  { key: "key2", label: "Key2" },
];
const ITEMS = [
  { key1: "value11", key2: "value12" },
  { key1: "value21", key2: "value22" },
];

/** answers every export with `answer`; returns the search of each request */
function serve(answer: () => Response | Promise<Response>): string[] {
  const asked: string[] = [];
  mswWorker.use(
    http.get("*/rows", ({ request }) => {
      asked.push(new URL(request.url).search);
      return answer();
    })
  );
  return asked;
}

const rows = (items: object[]) => () => HttpResponse.json({ items });

function gated(items: object[]) {
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const answer = async () => {
    await gate;
    return HttpResponse.json({ items });
  };
  return { answer, release: () => release() };
}

/** the exporter, with its dialog open */
async function open_export(statuses?: string[]) {
  const screen = await render(
    <CsvExporter
      href={statuses ? "/rows?status=settled" : "/rows"}
      headers={headers}
      filename="testfile.csv"
      statuses={statuses}
    />
  );
  const opener = screen.getByRole("button", { name: "Export CSV" });
  await opener.click();
  const dialog = screen.getByRole("dialog", { name: "Export CSV" });
  const months = dialog.getByRole("spinbutton", { name: /month/i });
  await expect.element(months.first()).toHaveFocus();
  return {
    opener,
    dialog,
    start_month: months.first(),
    end_month: months.last(),
    submit: dialog.getByRole("button", { name: /^Export/ }),
    cancel: dialog.getByRole("button", { name: "Cancel" }),
  };
}

type TDialog = Awaited<ReturnType<typeof open_export>>["dialog"];
/** an error on the dates: under the field, and in what is read out */
const shows_error = async (dialog: TDialog, error: string) => {
  await expect.element(dialog.getByText(error).first()).toBeVisible();
  await expect
    .element(dialog.getByRole("status").filter({ hasText: error }))
    .toBeInTheDocument();
};
/** the user is done with the date and takes a while to reach Export */
const pause = () => new Promise((r) => setTimeout(r, 400));

const RANGE_ERROR = "The end date must be on or after the start date.";
const FAILED = "We couldn't export the CSV.";

describe("Export CSV", () => {
  test("opens a dialog, and with no dates saves every row its href answers", async () => {
    const asked = serve(rows(ITEMS));
    const files = catch_downloads();
    const { dialog, submit, opener } = await open_export();
    expect(asked).toEqual([]);

    await submit.click();

    await vi.waitFor(() =>
      expect(files).toEqual([
        {
          name: "testfile.csv",
          // the byte order mark is what has excel read accented names right
          text: "\uFEFFKey1,Key2\nvalue11,value12\nvalue21,value22",
        },
      ])
    );
    expect(asked).toEqual([""]);
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(opener).toHaveFocus();
  });

  test("sends the dates it has, and Enter in a date exports", async () => {
    const asked = serve(rows(ITEMS));
    const files = catch_downloads();
    const { opener, start_month, end_month, submit } = await open_export();
    await type_digits("0101202612312999");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(files).toHaveLength(1));
    expect(asked.pop()).toBe("?date_start=2026-01-01&date_end=2999-12-31");

    await opener.click();
    // the dialog opens afresh: the request below carries no start date
    await expect.element(start_month).toHaveFocus();
    await end_month.click();
    await type_digits("12312026");
    await submit.click();
    await vi.waitFor(() => expect(files).toHaveLength(2));
    expect(asked.pop()).toBe("?date_end=2026-12-31");
  });

  test("Enter right after a one-digit day exports the date as it is then shown", async () => {
    const asked = serve(rows(ITEMS));
    const { start_month } = await open_export();
    await type_digits("01152026");
    await start_month.click();
    await userEvent.keyboard("{ArrowRight}");
    await type_digits("2");

    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => expect(asked).toEqual(["?date_start=2026-01-02"]));
  });

  test("day 31 in a month of 30 exports the last day, as shown", async () => {
    const asked = serve(rows(ITEMS));
    const { dialog, end_month, submit } = await open_export();
    await end_month.click();
    // a whole date first: a 31 typed over it stays held under the 30 shown
    await type_digits("04302026");
    const day = dialog.getByRole("spinbutton", { name: /day/i }).last();
    await day.click();
    await type_digits("3");
    await expect.element(day).not.toHaveTextContent("30");
    await type_digits("1");
    await expect.element(day).toHaveTextContent("30");

    await submit.click();

    await vi.waitFor(() => expect(asked).toEqual(["?date_end=2026-04-30"]));
  });

  test("Enter on the calendar's button opens the calendar and exports nothing", async () => {
    const asked = serve(rows(ITEMS));
    const { dialog } = await open_export();
    const calendar = dialog.getByRole("button", { name: "Choose dates" });
    // the field focuses its first date again a frame after focus lands in it
    await settle_frames();
    (calendar.element() as HTMLElement).focus();
    await expect.element(calendar).toHaveFocus();

    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByRole("grid").first()).toBeVisible();
    expect(asked).toEqual([]);
  });

  test("shows the statuses its href narrows the file to", async () => {
    const asked = serve(rows(ITEMS));
    const files = catch_downloads();
    const { dialog, submit } = await open_export(["Settled", "Refunded"]);
    await expect.element(dialog.getByText("Settled")).toBeVisible();
    await expect.element(dialog.getByText("Refunded")).toBeVisible();

    await type_digits("01012026");
    await submit.click();

    await vi.waitFor(() => expect(files).toHaveLength(1));
    expect(asked).toEqual(["?status=settled&date_start=2026-01-01"]);
  });
});

describe("dates an export is refused for", () => {
  test.each([
    ["a start with no year", "0101", "Finish the start date, or clear it."],
    ["a year short", "0101202", "Finish the start date, or clear it."],
    [
      "an end with no year",
      "010120261231",
      "Finish the end date, or clear it.",
    ],
  ])("%s", async (_, keys, error) => {
    const asked = serve(rows(ITEMS));
    const files = catch_downloads();
    const { dialog, submit } = await open_export();
    await type_digits(keys);
    await pause();

    await submit.click();

    await shows_error(dialog, error);
    // focus is on what is left to type
    expect(document.activeElement?.getAttribute("role")).toBe("spinbutton");
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/year/i);
    expect(asked).toEqual([]);
    expect(files).toEqual([]);
  });

  test("both dates part-typed, and each one's error goes as it is cleared or finished", async () => {
    const asked = serve(rows(ITEMS));
    const { dialog, start_month, end_month, submit } = await open_export();
    await type_digits("01");
    await end_month.click();
    await type_digits("12");
    await submit.click();
    await shows_error(dialog, "Finish both dates, or clear them.");

    await end_month.click();
    await userEvent.keyboard("{Backspace}{Backspace}");
    await shows_error(dialog, "Finish the start date, or clear it.");
    await start_month.click();
    await type_digits("01012026");
    await expect.element(dialog.getByText(/^Finish/)).not.toBeInTheDocument();

    await submit.click();
    await vi.waitFor(() => expect(asked).toEqual(["?date_start=2026-01-01"]));
  });

  test("an end before its start, until a change puts it right", async () => {
    const asked = serve(rows(ITEMS));
    const { dialog, end_month, submit } = await open_export();
    await type_digits("1231202601012026");
    // not judged before Export
    expect(dialog.getByText(RANGE_ERROR).query()).toBeNull();
    await pause();
    await submit.click();
    await shows_error(dialog, RANGE_ERROR);
    await expect.element(end_month).toHaveFocus();
    expect(asked).toEqual([]);

    await type_digits("12312026");
    await expect.element(dialog.getByText(RANGE_ERROR)).not.toBeInTheDocument();
    await submit.click();
    await vi.waitFor(() =>
      expect(asked).toEqual(["?date_start=2026-12-31&date_end=2026-12-31"])
    );
  });
});

describe("on a touch screen", () => {
  beforeEach(() => {
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      query === "(pointer: fine)"
        ? ({ matches: false } as MediaQueryList)
        : real(query)
    );
    return () => vi.restoreAllMocks();
  });

  async function open_on_touch() {
    const screen = await render(
      <CsvExporter href="/rows" headers={headers} filename="testfile.csv" />
    );
    await screen.getByRole("button", { name: "Export CSV" }).click();
    const dialog = screen.getByRole("dialog", { name: "Export CSV" });
    await expect.element(dialog.getByRole("heading")).toHaveFocus();
    const months = dialog.getByRole("spinbutton", { name: /month/i });
    return { dialog, start_month: months.first(), end_month: months.last() };
  }

  test("Next goes on through the dates and exports from the last segment", async () => {
    const asked = serve(rows(ITEMS));
    const { start_month, end_month } = await open_on_touch();
    await start_month.click();
    await type_digits("1");
    await userEvent.keyboard("{Enter}");
    await expect.element(start_month).toHaveTextContent("01");
    await type_digits("1");
    await userEvent.keyboard("{Enter}");
    await type_digits("2026");
    await expect.element(end_month).toHaveFocus();
    await type_digits("1231202");
    expect(asked).toEqual([]);
    await type_digits("6");

    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() =>
      expect(asked).toEqual(["?date_start=2026-01-01&date_end=2026-12-31"])
    );
  });

  test("no date is focused, on opening or for its error: that brings the keyboard up", async () => {
    serve(rows(ITEMS));
    const { dialog, start_month } = await open_on_touch();
    await start_month.click();
    await type_digits("01");
    const submit = dialog.getByRole("button", { name: "Export" });
    await submit.click();

    await shows_error(dialog, "Finish the start date, or clear it.");
    await expect.element(submit).toHaveFocus();
  });
});

describe("an export with no rows", () => {
  test("saves no file and says so until a date changes", async () => {
    serve(rows([]));
    const files = catch_downloads();
    const { dialog, end_month, submit } = await open_export();
    await type_digits("0301202603312026");
    await submit.click();

    const none = dialog.getByText("No donations in these dates");
    await expect.element(none).toBeVisible();
    await expect.element(submit).toHaveFocus();
    await expect
      .element(submit)
      .toHaveAccessibleDescription("No donations in these dates");
    expect(files).toEqual([]);

    await end_month.click();
    await type_digits("04");
    await expect.element(none).not.toBeInTheDocument();
  });

  test.each([
    ["no dates", undefined, ""],
    ["a filter", ["Settled"], "01012026"],
  ])("with %s blames no dates", async (_, statuses, keys) => {
    serve(rows([]));
    const { dialog, submit } = await open_export(statuses);
    if (keys) await type_digits(keys);
    await submit.click();

    await expect
      .element(dialog.getByText("No donations to export"))
      .toBeVisible();
  });
});

describe("a failed export", () => {
  test.each([
    ["a server error", () => new HttpResponse("oops", { status: 500 })],
    ["a dropped connection", () => HttpResponse.error()],
    [
      "an answer cut off partway",
      () =>
        new HttpResponse('{"items":[{"key1":"value11","key2":"value12"},{"ke', {
          headers: { "content-type": "application/json" },
        }),
    ],
  ])("%s saves no file and says so", async (_, answer) => {
    serve(answer);
    const files = catch_downloads();
    const { dialog, submit } = await open_export();
    await submit.click();

    await expect.element(dialog.getByText(FAILED)).toBeVisible();
    await expect
      .element(dialog.getByText("Please try again later."))
      .toBeVisible();
    expect(files).toEqual([]);
    expect(report_mock).toHaveBeenCalledOnce();
    // the message asks for another try, so the button takes one
    await expect.element(submit).not.toHaveAttribute("aria-busy");
    await expect.element(submit).toHaveFocus();
  });

  test("the same failure twice is said twice", async () => {
    serve(() => new HttpResponse("oops", { status: 500 }));
    const { dialog, submit } = await open_export();
    await submit.click();
    await expect.element(dialog.getByText(FAILED)).toBeVisible();
    const region = dialog.getByText(FAILED).element().closest("[role=status]")!;
    const said: string[] = [];
    const watch = new MutationObserver(() => said.push(region.textContent!));
    watch.observe(region, { childList: true, subtree: true });

    await submit.click();

    await vi.waitFor(() =>
      expect(said).toEqual(["", `${FAILED}Please try again later.`])
    );
    watch.disconnect();
  });
});

describe("while an export runs", () => {
  test("a second press starts no second one, and Escape leaves it be", async () => {
    const { answer, release } = gated(ITEMS);
    const asked = serve(answer);
    const files = catch_downloads();
    const { dialog, start_month, submit } = await open_export();
    await submit.click();
    await expect.element(submit).toHaveAttribute("aria-busy", "true");
    await expect.element(submit).toHaveTextContent("Exporting…");
    await expect.element(start_month).toHaveAttribute("aria-disabled", "true");

    await userEvent.keyboard("{Enter}{Escape}");
    // a closing dialog is still visible while it leaves
    await settle_frames();
    expect(dialog.element().getAttribute("data-state")).toBe("open");

    release();
    await vi.waitFor(() => expect(files).toHaveLength(1));
    expect(asked).toHaveLength(1);
  });

  test("Cancel stops it: no file, no error", async () => {
    const { answer, release } = gated(ITEMS);
    const asked = serve(answer);
    const files = catch_downloads();
    const { dialog, cancel, submit, opener } = await open_export();
    await submit.click();
    await vi.waitFor(() => expect(asked).toHaveLength(1));

    await cancel.click();
    release();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(opener).toHaveFocus();
    expect(files).toEqual([]);
    expect(report_mock).not.toHaveBeenCalled();
  });
});
