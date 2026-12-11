import { describe, expect, test } from "vitest";
import { BLOB_STORE_HOST } from "#/constants/urls";
import { own_image } from "./campaign-writes";

const R2 = "https://uploads.example.org";

describe("own_image", () => {
  test("restores a saved r2 upload when UPLOADS_PUBLIC_URL is set", () => {
    expect(own_image(`${R2}/u/hero-Ab1.png`, R2)).toBe(true);
    expect(own_image(`${R2}/u/hero-Ab1.png`, `${R2}/`)).toBe(true);
  });

  test("still accepts the vercel blob store's uploads", () => {
    expect(own_image(`https://${BLOB_STORE_HOST}/u/hero-Ab1.png`, R2)).toBe(
      true
    );
    expect(
      own_image(`https://${BLOB_STORE_HOST}/u/hero-Ab1.png`, undefined)
    ).toBe(true);
  });

  test("rejects an unrelated host", () => {
    expect(own_image("https://evil.example.com/u/hero-Ab1.png", R2)).toBe(
      false
    );
  });

  test.each([
    undefined,
    "",
    "http://uploads.example.org",
    "https://uploads.example.org/some/path",
    "https://uploads.example.org/?q=1",
    "https://user@uploads.example.org",
    "not a url",
  ])("ignores an unusable UPLOADS_PUBLIC_URL (%s)", (base) => {
    expect(own_image(`${R2}/u/hero-Ab1.png`, base)).toBe(false);
  });

  test("keeps the https, photo-name and folder checks on an r2 link", () => {
    expect(own_image("http://uploads.example.org/u/hero-Ab1.png", R2)).toBe(
      false
    );
    expect(own_image(`${R2}/u/statement-Q1.pdf`, R2)).toBe(false);
    expect(own_image(`${R2}/u/nested/a.png`, R2)).toBe(false);
    expect(own_image(`${R2}/assets/app.png`, R2)).toBe(false);
  });
});
