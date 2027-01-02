import type { MetaDescriptor } from "react-router";
import { describe, expect, test } from "vitest";
import { meta as donor_2026_10_meta } from "#/routes/_app.terms-of-use-2026-10/route";
import { meta as npo_2024_meta } from "#/routes/_app.terms-of-use-npo-2024/route";
import { meta as npo_2026_10_meta } from "#/routes/_app.terms-of-use-npo-2026-10/route";
import { meta as npo_2027_01_04_meta } from "#/routes/_app.terms-of-use-npo-2027-01-04/route";
import { meta as npo_meta } from "#/routes/_app.terms-of-use-npo/route";
import { meta as referrals_meta } from "#/routes/_app.terms-of-use-referrals/route";
import { meta as sms_meta } from "#/routes/_app.terms-of-use-sms/route";
import { meta as donor_meta } from "#/routes/_app.terms-of-use/route";
import { base_url } from "@/constants/env";

// each `meta` ignores its args
const descriptors = (meta: (args: never) => unknown) =>
  meta(undefined as never) as (MetaDescriptor & Record<string, unknown>)[];

const pages = [
  ["/terms-of-use", donor_meta],
  ["/terms-of-use-npo", npo_meta],
  ["/terms-of-use-referrals", referrals_meta],
  ["/terms-of-use-sms", sms_meta],
  ["/terms-of-use-npo-2024", npo_2024_meta],
  ["/terms-of-use-npo-2026-10", npo_2026_10_meta],
  ["/terms-of-use-npo-2027-01-04", npo_2027_01_04_meta],
  ["/terms-of-use-2026-10", donor_2026_10_meta],
] as const;

const ARCHIVES: readonly string[] = [
  "/terms-of-use-npo-2024",
  "/terms-of-use-npo-2026-10",
  "/terms-of-use-npo-2027-01-04",
  "/terms-of-use-2026-10",
];

describe("terms meta", () => {
  test.each(pages)(
    "%s canonicalizes to its own url, not the homepage",
    (path, meta) => {
      const ds = descriptors(meta);
      const url = `${base_url}${path}`;

      expect(ds.find((d) => d.rel === "canonical")?.href).toBe(url);
      expect(ds.find((d) => d.property === "og:url")?.content).toBe(url);
      expect(ds.find((d) => d.property === "twitter:url")?.content).toBe(url);
    }
  );

  test.each(pages)(
    "%s is noindex only when it is an archived version",
    (path, meta) => {
      const robots = descriptors(meta).find((d) => d.name === "robots");

      expect(robots?.content).toBe(
        ARCHIVES.includes(path) ? "noindex" : undefined
      );
    }
  );
});
