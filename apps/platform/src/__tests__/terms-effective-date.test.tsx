import { createRoutesStub } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";

vi.mock("@/terms", async (io) => ({
  ...(await io<typeof import("@/terms")>()),
  TERMS_RECOVERY_FROM: "2027-03-05",
}));

import TermsNonprofits2024 from "#/routes/_app.terms-of-use-npo-2024/route";
import TermsNonprofits2026Oct from "#/routes/_app.terms-of-use-npo-2026-10/route";
import TermsNonprofits2027Jan04 from "#/routes/_app.terms-of-use-npo-2027-01-04/route";
import TermsNonprofits from "#/routes/_app.terms-of-use-npo/route";
import TermsReferrals from "#/routes/_app.terms-of-use-referrals/route";
import TermsDonors from "#/routes/_app.terms-of-use/route";
import { TERMS_ZONE } from "@/terms";

describe("terms pages", () => {
  test.each([
    {
      name: "nonprofit",
      page: TermsNonprofits,
      effective_line: "Effective January 11, 2027",
      n: 1,
      cutoff: `the later of (i) 12:00 a.m. Eastern Time (${TERMS_ZONE}) on March 5, 2027 and (ii) the date the October 2026 version of these Terms took effect under Section 9(d).`,
    },
    {
      name: "donor",
      page: TermsDonors,
      effective_line: "Effective January 4, 2027",
      n: 0,
    },
    {
      name: "referral",
      page: TermsReferrals,
      effective_line: "Effective Date: October 23, 2026",
      n: 1,
      cutoff: `the later of (i) 12:00 a.m. Eastern Time (${TERMS_ZONE}) on March 5, 2027 and (ii) the date these revised Program Terms take effect.`,
    },
    {
      name: "2024 nonprofit",
      page: TermsNonprofits2024,
      effective_line: "Effective October 25, 2024",
      n: 1,
      cutoff: "effective from October 25, 2024 until March 5, 2027.",
    },
    {
      name: "October 2026 nonprofit",
      page: TermsNonprofits2026Oct,
      effective_line: "Effective October 23, 2026",
      n: 0,
      cutoff: `the later of (i) 12:00 a.m. Eastern Time (${TERMS_ZONE}) on October 23, 2026 and (ii) the date these Terms take effect under Section 9(d).`,
    },
    {
      name: "January 4, 2027 nonprofit",
      page: TermsNonprofits2027Jan04,
      effective_line: "Effective January 4, 2027",
      n: 0,
      cutoff: `the later of (i) 12:00 a.m. Eastern Time (${TERMS_ZONE}) on October 23, 2026 and (ii) the date the October 2026 version of these Terms took effect under Section 9(d).`,
    },
  ])(
    "$name terms keep their own header date and print TERMS_RECOVERY_FROM only where their wording follows it",
    async ({ page, effective_line, n, cutoff }) => {
      const Stub = createRoutesStub([{ path: "/", Component: page }]);
      const screen = await render(<Stub />);

      await expect
        .element(screen.getByText(effective_line, { exact: true }))
        .toBeVisible();
      expect(screen.container.textContent?.split("March 5, 2027").length).toBe(
        n + 1
      );
      if (cutoff) expect(screen.container.textContent).toContain(cutoff);
    }
  );
});
