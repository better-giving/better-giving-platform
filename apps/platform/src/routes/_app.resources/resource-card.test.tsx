import { http } from "msw";
import { expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { mswWorker } from "#/setup-tests-browser";
import { resource_for_file } from "./data";
import { ResourceCard } from "./resource-card";

test("View opens the CDN PDF and Download saves only a successful Platform response", async () => {
  const file = "fundraiser-info-templates.pdf";
  const resource = resource_for_file(file)!;
  const requests: string[] = [];
  const endpoint = `/api/resources/download/${file}`;
  let fail!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => {
    fail = resolve;
  });
  mswWorker.use(
    http.get(endpoint, ({ request }) => {
      requests.push(request.url);
      if (requests.length === 1) return first;
      return new Response("%PDF-1.7\nbody\n", {
        headers: { "content-type": "application/pdf" },
      });
    })
  );

  const saves: string[][] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    saves.push([this.download, this.href]);
  });

  const screen = await render(<ResourceCard resource={resource} />);
  const view = screen.getByRole("link", { name: "View", exact: true });
  await expect
    .element(view)
    .toHaveAttribute("href", `https://cdn.better.giving/resources/${file}`);
  await expect.element(view).toHaveAttribute("target", "_blank");

  const download = screen.getByRole("button", {
    name: "Download",
    exact: true,
  });
  const url = new URL(endpoint, location.origin).href;
  await download.click();
  await expect.element(screen.getByRole("button")).toBeDisabled();
  fail(new Response("resource unavailable", { status: 502 }));
  await expect.element(download).toBeEnabled();
  expect(requests).toEqual([url]);
  expect(saves).toEqual([]);

  await download.click();
  await vi.waitFor(() =>
    expect(saves).toEqual([[file, expect.stringMatching(/^blob:/)]])
  );
  expect(requests).toEqual([url, url]);
});
