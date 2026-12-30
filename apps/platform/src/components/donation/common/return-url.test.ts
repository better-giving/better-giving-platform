import { describe, expect, test } from "vitest";
import { donation_return_url } from "./return-url";

const base = {
  donation_id: "don_1",
  base_url: "https://better.giving",
  amount: 125,
  currency: "USD",
  payment_method: "card",
};

describe("where a completed donation lands", () => {
  test("our own receipt carries no params — it reads the donation row", () => {
    const dest = donation_return_url(base);

    expect(dest).toEqual({
      url: "https://better.giving/donations/don_1",
      is_custom: false,
    });
  });

  test("a merchant's success_redirect carries the donation's details", () => {
    const dest = donation_return_url({
      ...base,
      success_redirect:
        "https://better.giving.npo.org/org/acme/winter?ref=mail#end",
      campaign_return: "7154201e-0d35-4c03-8d9f-67cbe375de40",
      payment_method: "google_pay",
      donor_name: ["John", "Doe"],
    });

    expect(dest.is_custom).toBe(true);
    const u = new URL(dest.url);
    expect(u.origin + u.pathname).toBe(
      "https://better.giving.npo.org/org/acme/winter"
    );
    expect(u.hash).toBe("#end");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      ref: "mail",
      donation_amount: "125",
      donation_currency: "USD",
      donation_id: "don_1",
      payment_method: "google_pay",
      donor_name: "John Doe",
    });
  });

  test("a name we don't have is left out, never guessed at", () => {
    // a wallet mononym would reach the merchant's page as "John undefined",
    // and a donor who gave no name as the literal "Anonymous". both render
    // straight into someone's "Thank you, ___".
    const mononym = donation_return_url({
      ...base,
      success_redirect: "https://npo.org/thanks",
      donor_name: ["John", undefined],
    });
    expect(new URL(mononym.url).searchParams.get("donor_name")).toBe("John");

    const nameless = donation_return_url({
      ...base,
      success_redirect: "https://npo.org/thanks",
      donor_name: ["", "  "],
    });
    expect(new URL(nameless.url).searchParams.has("donor_name")).toBe(false);
  });

  test("an internal campaign return keeps donor details and gift id out of the url", () => {
    const dest = donation_return_url({
      ...base,
      success_redirect: "https://better.giving/org/acme/winter?ref=mail",
      donor_name: ["Ada", "Lovelace"],
    });

    expect(dest).toEqual({
      url: "https://better.giving/org/acme/winter?ref=mail&thanks=1",
      is_custom: true,
    });
  });

  test.each([
    ["https://giving.example", "https://www.giving.example"],
    ["https://www.giving.example", "https://giving.example"],
  ])(
    "a campaign link saved on the other host returns to %s with only this checkout's token",
    (base_url, other) => {
      const dest = donation_return_url({
        ...base,
        base_url,
        success_redirect: `${other}/org/acme/winter?ref=mail&thanks=1&notice=old&donation_id=old&donation_amount=50&donation_currency=EUR&donor_name=Bob&payment_method=card&payment_intent=pi&payment_intent_client_secret=secret&setup_intent=si&setup_intent_client_secret=secret&source_type=card&redirect_status=succeeded#end`,
        campaign_return: "7154201e-0d35-4c03-8d9f-67cbe375de40",
        donor_name: ["Ada", "Lovelace"],
      });

      expect(dest).toEqual({
        url: `${base_url}/org/acme/winter?ref=mail&thanks=7154201e-0d35-4c03-8d9f-67cbe375de40#end`,
        is_custom: true,
      });
    }
  );

  test("any other same-origin redirect stays clean with no donation params", () => {
    const dest = donation_return_url({
      ...base,
      success_redirect:
        "https://better.giving/org/acme?donation_id=old&donor_name=Bob",
      donor_name: ["Ada", "Lovelace"],
    });

    expect(dest).toEqual({
      url: "https://better.giving/org/acme",
      is_custom: true,
    });
  });
});
