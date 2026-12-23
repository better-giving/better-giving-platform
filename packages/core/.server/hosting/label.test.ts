import { afterEach, describe, expect, test, vi } from "vitest";
import {
  is_valid_label,
  label_base,
  pick_label,
  RESERVED_LABELS,
  site_host,
  slugify,
} from "./label";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const pick = (
  slug: string | null,
  taken: string[] = [],
  extra: { name?: string; npo_id?: number } = {}
) =>
  pick_label({ slug, name: extra.name ?? "", npo_id: extra.npo_id ?? 1 }, (l) =>
    taken.includes(l)
  );

describe("reserved labels", () => {
  test("lists the deeper-host first labels", () => {
    expect(RESERVED_LABELS).toContain("outbound");
    expect(RESERVED_LABELS).toContain("rsend");
  });

  test.each(RESERVED_LABELS)("%s is refused and takes a suffix", (word) => {
    expect(is_valid_label(word)).toBe(false);
    const got = pick(word);
    expect(got).not.toBe(word);
    // a suffixed word can itself be reserved (`staging-2`), so it goes on
    expect(got.startsWith(`${word}-`)).toBe(true);
    expect(RESERVED_LABELS).not.toContain(got);
    expect(is_valid_label(got)).toBe(true);
  });
});

// each names a host the platform runs or keeps
test.each(["auth", "cf-bounce", "connector", "docs", "notify"])(
  "no site is ever named %s",
  (word) => {
    expect(pick(word)).toBe(`${word}-2`);
  }
);

describe("slugify", () => {
  test("lower-cases, and turns dots, underscores, tildes and spaces into hyphens", () => {
    expect(slugify("Hope.Water_Fund~Now Inc")).toBe("hope-water-fund-now-inc");
  });

  test("collapses repeated hyphens and drops edge ones", () => {
    expect(slugify("--a---b--")).toBe("a-b");
  });

  test("cuts at 30 without leaving a trailing hyphen", () => {
    const out = slugify(`${"a".repeat(29)}-${"b".repeat(30)}`)!;
    expect(out).toBe("a".repeat(29));
    expect(slugify("x".repeat(60))).toBe("x".repeat(30));
  });

  test("returns null for nothing usable", () => {
    expect(slugify("")).toBeNull();
    expect(slugify(null)).toBeNull();
    expect(slugify("...")).toBeNull();
  });

  test("never starts with xn--", () => {
    expect(slugify("xn--bcher-kva")).toBe("xn-bcher-kva");
    expect(slugify("--xn--a")?.startsWith("xn--")).toBe(false);
    expect(is_valid_label("xn--bcher-kva")).toBe(false);
  });
});

describe("pick_label", () => {
  test("a plain slug is its own label", () => {
    expect(pick("hope-water")).toBe("hope-water");
  });

  test("a 60-character slug is cut to 30", () => {
    expect(pick("z".repeat(60))).toBe("z".repeat(30));
  });

  test("an all-digit slug takes a suffix", () => {
    const got = pick("12345");
    expect(got).toBe("12345-2");
    expect(/^[0-9]+$/.test(got)).toBe(false);
  });

  test("a short slug takes a suffix", () => {
    expect(pick("ab")).toBe("ab-2");
  });

  test("a slug with nothing usable falls to the name, then np-<id>", () => {
    expect(pick("", [], { name: "Hope Water" })).toBe("hope-water");
    expect(pick(null, [], { name: "!!", npo_id: 42 })).toBe("np-42");
    expect(label_base({ slug: "---", name: "", npo_id: 7 })).toBe("np-7");
  });

  test("a collision takes the next free suffix", () => {
    expect(pick("hope", ["hope"])).toBe("hope-2");
    expect(pick("hope", ["hope", "hope-2"])).toBe("hope-3");
  });

  test("a suffix on a 30-character label stays within 30", () => {
    const base = "y".repeat(30);
    const got = pick(base, [base]);
    expect(got).toBe(`${"y".repeat(28)}-2`);
    expect(got.length).toBe(30);
  });

  test("two nonprofits never get one label", () => {
    const held: string[] = [];
    for (const npo_id of [1, 2, 3]) {
      const l = pick_label({ slug: "Same.Slug", name: "", npo_id }, (x) =>
        held.includes(x)
      );
      held.push(l);
    }
    expect(new Set(held).size).toBe(3);
  });
});

describe("site_host", () => {
  test("joins the label with the configured SITE_DOMAIN", async () => {
    expect(site_host("demo")).toBe("demo.better.giving");

    vi.stubEnv("SITE_DOMAIN", "better-giving.dev");
    vi.resetModules();
    const mod = await import("./label");
    expect(mod.site_host("demo")).toBe("demo.better-giving.dev");
  });
});
