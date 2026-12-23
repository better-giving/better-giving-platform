import { safeParse } from "valibot";
import { describe, expect, it } from "vitest";
import { https_url } from "./index";

describe("https_url", () => {
  const required = https_url({ required: true });
  const optional = https_url();

  it.each([
    ["example.com", "https://example.com"],
    ["  example.com  ", "https://example.com"],
    ["https://example.com", "https://example.com"],
    ["HTTPS://Example.COM/Path?a=1#top", "https://Example.COM/Path?a=1#top"],
    [
      "www.kebenei-foundation.co.ke/about",
      "https://www.kebenei-foundation.co.ke/about",
    ],
    [
      "facebook.com/kebenei.foundation",
      "https://facebook.com/kebenei.foundation",
    ],
    ["youtube.com/@kebenei", "https://youtube.com/@kebenei"],
    ["münchen.de", "https://münchen.de"],
    ["x.com", "https://x.com"],
    ["example.com:8443/path", "https://example.com:8443/path"],
  ])("accepts %s and normalizes to %s", (input, output) => {
    for (const schema of [required, optional]) {
      const res = safeParse(schema, input);
      expect(res.success).toBe(true);
      if (res.success) expect(res.output).toBe(output);
    }
  });

  it.each([
    "Kebenei Foundation Official",
    "https://Kebenei Foundation Official",
    "kebenei.org official",
    "https://exa mple.com",
    "example.com/my page",
  ])("rejects spaced input %s with a clear rule", (input) => {
    for (const schema of [required, optional]) {
      const res = safeParse(schema, input);
      expect(res.success).toBe(false);
      expect(res.issues?.[0]?.message).toBe(
        "enter a web address without spaces"
      );
    }
  });

  it.each([
    "https://",
    "//example.com",
    "https:///example.com",
    "@example.com",
    "https://@example.com",
    ":pass@example.com",
    "kebenei",
    "N/A",
    "http://example.com",
    "acme.example:web",
    "kebenei%20foundation.org",
    "user@example.com",
    "example.c",
    "my_org.org",
    ".example.com",
    "example.com.",
    "example..com",
    "-example.com",
    "example-.com",
    "127.0.0.1",
  ])("rejects invalid host %s once", (input) => {
    for (const schema of [required, optional]) {
      const res = safeParse(schema, input);
      expect(res.success).toBe(false);
      expect(res.issues?.map((i) => i.message)).toEqual(["invalid url"]);
    }
  });

  it.each(["", "   "])("treats %j as empty", (input) => {
    const req_res = safeParse(required, input);
    expect(req_res.success).toBe(false);
    expect(req_res.issues?.[0]?.message).toBe("required");

    const opt_res = safeParse(optional, input);
    expect(opt_res.success).toBe(true);
    if (opt_res.success) expect(opt_res.output).toBe("");
  });
});
