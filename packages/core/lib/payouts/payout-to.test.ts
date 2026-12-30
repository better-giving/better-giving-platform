import { describe, expect, it } from "vitest";
import { payout_to, stripe_standing } from "./payout-to";

const npo = (o: Record<string, unknown> = {}) => ({
  stripe_account_id: "acct_1",
  stripe_charges_enabled: true,
  stripe_payouts_enabled: true,
  stripe_details_submitted: true,
  stripe_requirements_due: [],
  stripe_deauthorized_at: null,
  fiscal_sponsored: false,
  hq_country: "United States",
  ...o,
});

const bank = { bank_summary: "Test Bank ***1234" };

describe("payout_to", () => {
  it("is the bank whenever one is on file", () => {
    expect(payout_to(bank, npo())).toEqual({
      kind: "bank",
      summary: "Test Bank ***1234",
    });
  });

  it("is a ready stripe account with no bank", () => {
    expect(payout_to(undefined, npo())).toEqual({
      kind: "stripe",
      ready: true,
    });
  });

  it("is a stripe account stripe hasn't finished, with no bank", () => {
    expect(
      payout_to(undefined, npo({ stripe_details_submitted: false }))
    ).toEqual({ kind: "stripe", ready: false });
  });

  it.each([
    [
      "a disconnected stripe account",
      npo({ stripe_deauthorized_at: "2026-11-01" }),
    ],
    ["no stripe account", npo({ stripe_account_id: null })],
    ["a fiscally sponsored npo", npo({ fiscal_sponsored: true })],
    ["an npo outside the transfer set", npo({ hq_country: "Philippines" })],
  ])("is nowhere with no bank and %s", (_, n) => {
    expect(payout_to(undefined, n)).toEqual({ kind: "none" });
  });
});

describe("stripe_standing", () => {
  it.each([
    ["ready", npo()],
    ["not yet ready", npo({ stripe_details_submitted: false })],
  ])("is linked for an account %s", (_, n) => {
    expect(stripe_standing(n)).toBe("linked");
  });

  it("is disconnected once the npo disconnected us", () => {
    expect(stripe_standing(npo({ stripe_deauthorized_at: "2026-11-01" }))).toBe(
      "disconnected"
    );
  });

  it.each([
    ["no stripe account", npo({ stripe_account_id: null })],
    ["a fiscally sponsored npo", npo({ fiscal_sponsored: true })],
    [
      "a disconnected npo outside the transfer set",
      npo({ hq_country: "Philippines", stripe_deauthorized_at: "2026-11-01" }),
    ],
  ])("is null for %s", (_, n) => {
    expect(stripe_standing(n)).toBeNull();
  });
});
