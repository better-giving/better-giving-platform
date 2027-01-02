import { describe, expect, test } from "vitest";
import {
  charged_amount,
  no_tax_receipt_reason,
  paypal_donor_update,
  via_name,
} from "./helpers";

describe("no_tax_receipt_reason", () => {
  test.each(["daf", "match"])("explains why %s gets no tax receipt", (via) => {
    expect(no_tax_receipt_reason(via)).toMatch(/tax receipt/i);
  });

  test.each([
    "stripe:card",
    "chariot",
    "chariot:daf",
    "ach",
    "wire",
    "cheque",
    "stocks",
  ])("leaves %s eligible", (via) => {
    expect(no_tax_receipt_reason(via)).toBeUndefined();
  });
});

describe("via_name", () => {
  // the label is donor- and nonprofit-visible: it feeds the zapier trigger and
  // the admin donations table, so the employer's gift must not surface as the
  // raw `match` token the funnel keys off
  test("names the employer's own gift", () => {
    expect(via_name("match")).toBe("Employer match");
  });

  test("leaves the neighbouring vias alone", () => {
    expect(via_name("cheque")).toBe("Cheque");
    expect(via_name("check")).toBe("Cheque");
    expect(via_name("cash")).toBe("Cash");
    expect(via_name("daf")).toBe("DAF");
    expect(via_name("stocks")).toBe("Stocks");
    expect(via_name("ira_qcd")).toBe("IRA / QCD");
  });
});

describe("charged_amount", () => {
  test.each([
    // paypal adds a failed cycle to the next charge: two $118 cycles at once
    [
      "USD",
      { base: 100, tip: 15, fee_allowance: 3.87 },
      236,
      { base: 198.54, tip: 29.78, fee_allowance: 7.68 },
    ],
    // each third rounds up to 9.67, so base takes the remainder
    [
      "USD",
      { base: 10, tip: 10, fee_allowance: 10 },
      29,
      { base: 9.66, tip: 9.67, fee_allowance: 9.67 },
    ],
    // no smaller unit than the yen
    [
      "JPY",
      { base: 1000, tip: 0, fee_allowance: 36.6 },
      1036,
      { base: 999, tip: 0, fee_allowance: 37 },
    ],
  ])(
    "a %s charge other than its order's total is split in the order's proportions, at the currency's precision, into parts that sum to it",
    (currency, order, charged, expected) => {
      expect(charged_amount(order, charged, currency)).toEqual(expected);
    }
  );

  test.each([
    ["USD", { base: 100, tip: 15, fee_allowance: 3.8749 }, 118.87],
    ["JPY", { base: 1000, tip: 0, fee_allowance: 36.6 }, 1037],
  ])(
    "a %s charge of the order's whole total keeps its amounts to the digit",
    (currency, order, charged) => {
      expect(charged_amount(order, charged, currency)).toEqual(order);
    }
  );
});

describe("paypal_donor_update", () => {
  // paypal is the SECOND writer of these fields: the donor already typed a
  // name and address into the form at intent time, so what this returns is a
  // patch over their entry rather than a record of its own
  test("takes the name without an email to carry it", () => {
    expect(
      paypal_donor_update({ name: { given_name: "Ada", surname: "Lovelace" } })
    ).toEqual({ from_name: "Ada Lovelace" });
  });

  test("leaves the form's name alone when paypal has no name", () => {
    const u = paypal_donor_update({ email_address: "a@b.c" });
    expect(u).toEqual({ from_email: "a@b.c" });
    expect(u).not.toHaveProperty("from_name");
  });

  // the mixed-provenance case: a payer record with only a country would
  // otherwise stamp that country onto the street, city and zip the donor typed
  test("does not touch the address when paypal has no street or city", () => {
    const u = paypal_donor_update({
      email_address: "a@b.c",
      address: { country_code: "GB" },
    });
    expect(u).toEqual({ from_email: "a@b.c" });
  });

  test("replaces the address whole, clearing the parts paypal lacks", () => {
    expect(
      paypal_donor_update({
        address: {
          address_line_1: "12 Fleet St",
          admin_area_2: "London",
          country_code: "GB",
        },
      })
    ).toEqual({
      from_addr_street: "12 Fleet St",
      from_addr_city: "London",
      from_addr_state: "",
      from_addr_zip_code: "",
      from_addr_country: "GB",
    });
  });

  test("joins the two street lines", () => {
    const u = paypal_donor_update({
      address: { address_line_1: "12 Fleet St", address_line_2: "Flat 3" },
    });
    expect(u.from_addr_street).toBe("12 Fleet St Flat 3");
  });

  test("an empty payer is an empty patch", () => {
    expect(paypal_donor_update({})).toEqual({});
  });

  test("lowercases and trims payer email, and omits a blank email", () => {
    expect(
      paypal_donor_update({ email_address: "  Jane.Doe@Example.COM  " })
    ).toEqual({ from_email: "jane.doe@example.com" });
    expect(paypal_donor_update({ email_address: "   " })).toEqual({});
  });
});
