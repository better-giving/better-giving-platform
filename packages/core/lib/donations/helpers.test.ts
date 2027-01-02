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
  // paypal is the second writer of these fields: the donation may already hold
  // a name or address from intent time, so this returns a patch over that row
  test("takes the name without an email to carry it", () => {
    expect(
      paypal_donor_update(
        { name: { given_name: "Ada", surname: "Lovelace" } },
        undefined
      )
    ).toEqual({ from_name: "Ada Lovelace" });
  });

  test("leaves the form's name alone when paypal has no name", () => {
    const u = paypal_donor_update({ email_address: "a@b.c" }, undefined);
    expect(u).toEqual({ from_email: "a@b.c" });
    expect(u).not.toHaveProperty("from_name");
  });

  // a payer record with only a country is not a postal address and would
  // otherwise save a bare country on the donation
  test("does not touch the address when paypal has no street or city", () => {
    const u = paypal_donor_update(
      {
        email_address: "a@b.c",
        address: { country_code: "GB" },
      },
      undefined
    );
    expect(u).toEqual({ from_email: "a@b.c" });
  });

  test("writes paypal's address whole when none is stored, clearing parts paypal lacks", () => {
    expect(
      paypal_donor_update(
        {
          address: {
            address_line_1: "12 Fleet St",
            admin_area_2: "London",
            country_code: "GB",
          },
        },
        undefined
      )
    ).toEqual({
      from_addr_street: "12 Fleet St",
      from_addr_city: "London",
      from_addr_state: "",
      from_addr_zip_code: "",
      from_addr_country: "GB",
    });
  });

  test("joins the two street lines", () => {
    const u = paypal_donor_update(
      {
        address: { address_line_1: "12 Fleet St", address_line_2: "Flat 3" },
      },
      undefined
    );
    expect(u.from_addr_street).toBe("12 Fleet St Flat 3");
  });

  test("an empty payer is an empty patch", () => {
    expect(paypal_donor_update({}, undefined)).toEqual({});
  });

  test.each([
    [
      "street and city",
      { from_addr_street: "123 Main St", from_addr_city: "Austin" },
    ],
    ["street only", { from_addr_street: "123 Main St" }],
    ["city only", { from_addr_city: "Austin" }],
  ])(
    "keeps an existing stored address (%s) instead of replacing it with paypal's",
    (_label, existing) => {
      const u = paypal_donor_update(
        {
          email_address: "payer@paypal.example",
          name: { given_name: "Ada", surname: "Lovelace" },
          address: {
            address_line_1: "99 Old Rd",
            admin_area_2: "Boston",
            admin_area_1: "MA",
            postal_code: "02101",
            country_code: "US",
          },
        },
        existing
      );
      expect(u).toEqual({
        from_email: "payer@paypal.example",
        from_name: "Ada Lovelace",
      });
    }
  );

  test("fills in paypal's address when existing street and city are empty strings", () => {
    const u = paypal_donor_update(
      {
        address: {
          address_line_1: "12 Fleet St",
          admin_area_2: "London",
          country_code: "GB",
        },
      },
      { from_addr_street: "", from_addr_city: "" }
    );
    expect(u).toEqual({
      from_addr_street: "12 Fleet St",
      from_addr_city: "London",
      from_addr_state: "",
      from_addr_zip_code: "",
      from_addr_country: "GB",
    });
  });

  test("lowercases and trims payer email, and omits a blank email", () => {
    expect(
      paypal_donor_update(
        { email_address: "  Jane.Doe@Example.COM  " },
        undefined
      )
    ).toEqual({ from_email: "jane.doe@example.com" });
    expect(paypal_donor_update({ email_address: "   " }, undefined)).toEqual(
      {}
    );
  });
});
