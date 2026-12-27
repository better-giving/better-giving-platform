import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { uploadFile } from "../upload-file";

const sent = vi.fn<typeof fetch>();

beforeEach(() => {
  // the helper reaches for `window`, which a node run doesn't have
  vi.stubGlobal("window", globalThis);
  sent
    .mockReset()
    .mockImplementation(async () =>
      Response.json({ url: "https://store.example/stored.pdf" })
    );
  vi.stubGlobal("fetch", sent);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const request = () => {
  const [input, init] = sent.mock.calls[0]!;
  return { url: new URL(String(input), "https://bg.test"), init };
};

describe("uploadFile", () => {
  test.each(["document", "image"] as const)(
    "posts the file to the %s upload, named by its filename",
    async (kind) => {
      const file = new File(["bytes"], "bank & statement #1.pdf");
      const url = await uploadFile(file, kind);

      const { url: target, init } = request();
      expect(target.pathname).toBe("/api/file-upload");
      expect(target.searchParams.get("kind")).toBe(kind);
      expect(target.searchParams.get("filename")).toBe(
        "bank & statement #1.pdf"
      );
      expect(init?.method).toBe("POST");
      expect(init?.body).toBe(file);
      expect(url).toBe("https://store.example/stored.pdf");
    }
  );

  test("aborting ends the request", async () => {
    sent.mockImplementation(
      (_, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          );
        })
    );
    const abort = new AbortController();
    const upload = uploadFile(new File(["x"], "a.png"), "image", abort.signal);
    abort.abort("cancelled");
    await expect(upload).rejects.toBe("cancelled");
  });

  test("throws the response when the server refuses the file", async () => {
    const refusal = new Response("nope", { status: 415 });
    sent.mockResolvedValue(refusal);
    await expect(uploadFile(new File(["x"], "a.svg"), "document")).rejects.toBe(
      refusal
    );
  });
});
