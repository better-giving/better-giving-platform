import { clear_toasts, Toaster } from "@better-giving/ui";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { catch_downloads } from "#/__tests__/fixtures/download";
import { mswWorker } from "#/setup-tests-browser";

const report_mock = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error: report_mock }));

import { CsvExporter } from "../csv-exporter";

const ROWS = "*/rows";
const headers = [
  { key: "key1", label: "Key1" },
  { key: "key2", label: "Key2" },
];

const render_exporter = () =>
  render(
    <Toaster>
      <CsvExporter
        href="/rows"
        headers={headers}
        filename="testfile.csv"
        label="Export donations as CSV"
      >
        <svg aria-hidden="true" />
      </CsvExporter>
    </Toaster>
  );

afterEach(() => {
  clear_toasts();
});

describe("CsvExporter", () => {
  test("icon-only button is named by its label and saves the rows its href answers", async () => {
    mswWorker.use(
      http.get(ROWS, () =>
        HttpResponse.json({
          items: [
            { key1: "value11", key2: "value12" },
            { key1: "value21", key2: "value22" },
          ],
        })
      )
    );
    const files = catch_downloads();

    const screen = await render_exporter();
    await screen
      .getByRole("button", { name: "Export donations as CSV", exact: true })
      .click();

    await vi.waitFor(() =>
      expect(files).toEqual([
        {
          name: "testfile.csv",
          // the byte order mark is what has excel read accented names right
          text: "\uFEFFKey1,Key2\nvalue11,value12\nvalue21,value22",
        },
      ])
    );
  });

  test("a second press while the rows load starts no second export", async () => {
    let calls = 0;
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    mswWorker.use(
      http.get(ROWS, async () => {
        calls++;
        await gate;
        return HttpResponse.json({ items: [] });
      })
    );
    const files = catch_downloads();

    const screen = await render_exporter();
    const button = screen.getByRole("button");
    await button.click();
    await expect.element(button).toHaveAttribute("aria-busy", "true");
    (button.element() as HTMLElement).click();
    release();

    await expect.element(button).not.toHaveAttribute("aria-busy");
    await button.click();
    await vi.waitFor(() => expect(files).toHaveLength(2));
    // the button frees up last, so a request that slipped by is counted
    await expect.element(button).not.toHaveAttribute("aria-busy");
    expect(calls).toBe(2);
  });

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
    mswWorker.use(http.get(ROWS, answer));
    const files = catch_downloads();

    const screen = await render_exporter();
    const button = screen.getByRole("button", { name: "Export donations" });
    await button.click();

    await expect
      .element(
        screen.getByText("We couldn't export the CSV. Please try again later.")
      )
      .toBeVisible();
    expect(files).toEqual([]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(report_mock).toHaveBeenCalledOnce();
    // the message asks for another try, so the button takes one
    await expect.element(button).not.toHaveAttribute("aria-busy");
  });
});
