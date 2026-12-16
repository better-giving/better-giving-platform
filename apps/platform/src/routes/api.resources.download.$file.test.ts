import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resource_file,
  resource_for_file,
  resources,
} from "./_app.resources/data";
import { resource_download } from "./api.resources.download.$file";

const fetch_mock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetch_mock.mockReset();
  vi.stubGlobal("fetch", fetch_mock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resource catalogue", () => {
  it("resolves each download by its exact file name", () => {
    expect(resources).toHaveLength(10);
    for (const resource of resources) {
      const file = resource_file(resource);
      expect(file).toMatch(/^[a-z0-9-]+\.pdf$/);
      expect(resource_for_file(file)).toBe(resource);
    }
    expect(
      resource_for_file("giving-tuesday-donor-email-template.pdf")?.name
    ).toBe("Giving Tuesday Donor Email Template");
    expect(resource_for_file("missing.pdf")).toBeUndefined();
  });
});

describe("resource_download", () => {
  it("streams a catalogue PDF as an attachment", async () => {
    const pdf = "%PDF-1.7\nbody\n";
    const upstream = new Response(pdf, {
      headers: { "content-type": "application/pdf; charset=binary" },
    });
    fetch_mock.mockResolvedValue(upstream);

    const file = "power-of-better-giving-trustees.pdf";
    const res = await resource_download(file);

    expect(fetch_mock).toHaveBeenCalledWith(resource_for_file(file)?.url, {
      redirect: "manual",
      credentials: "omit",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename="${file}"`
    );
    // the upstream stream is passed through, not read into a buffer
    expect(res.body).toBe(upstream.body);
    expect(await res.text()).toBe(pdf);
  });

  it("refuses a name that is not in the catalogue", async () => {
    expect((await resource_download("../../secrets.pdf")).status).toBe(404);
    expect((await resource_download(undefined)).status).toBe(404);
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  it("refuses an upstream response that is not a PDF", async () => {
    fetch_mock.mockResolvedValue(
      new Response("<html></html>", {
        headers: { "content-type": "text/html" },
      })
    );

    const res = await resource_download("power-of-better-giving-trustees.pdf");

    expect(res.status).toBe(502);
    expect(await res.text()).toBe("resource unavailable");
  });

  it("answers an upstream error with a failure status", async () => {
    fetch_mock.mockResolvedValue(new Response("nope", { status: 500 }));
    expect(
      (await resource_download("power-of-better-giving-trustees.pdf")).status
    ).toBe(502);
  });

  it("answers a network failure with a failure status", async () => {
    fetch_mock.mockRejectedValue(new Error("offline"));
    expect(
      (await resource_download("power-of-better-giving-trustees.pdf")).status
    ).toBe(502);
  });
});
