import { donation_receipt as dr } from "emails";
import { render } from "react-email";
import { describe, expect, test } from "vitest";
import type { IStock } from "@/donations";
import { to_receipt, to_tip_receipt } from "@/helpers/email";

const data: dr.IData = {
  base_url: "https://staging.example",
  id: "don-123",
  date: "2026-10-03",
  amount: { value: 100, currency: "USD", value_usd: 100 },
  to_name: "Save The Rainforest Foundation",
  from: { first_name: "Jane", full_name: "Jane Doe" },
  lines: [
    {
      kind: "beneficiary",
      name: "Save The Rainforest Foundation",
      amount: { value: 100, currency: "USD", value_usd: 100 },
    },
  ],
};

describe("donation receipt mail", () => {
  test("links to the sending environment, not production", async () => {
    const html = await render(dr.template(data).node);

    expect(html).toContain('href="https://staging.example/donations/don-123"');
    expect(html).toContain('href="https://staging.example/register"');
    expect(html).not.toContain("better.giving/donations");
    expect(html).not.toContain("better.giving/register");
  });

  const text_of = (d: dr.IData) =>
    render(dr.template(d).node, { plainText: true });

  /** a $250 gift to one nonprofit, from better.giving unless `source` is given */
  const don_by = (
    via: string,
    stock?: IStock,
    tip = 0,
    source = "bg-marketplace"
  ) => ({
    id: "don-9",
    to_id: "20",
    to_name: "Freegan Food Foundation",
    to_type: "npo" as const,
    created_at: "2026-10-03T00:00:00.000Z",
    amount: { base: 250, tip, fee_allowance: 0 },
    upusd: 1,
    currency: "USD",
    via,
    source,
    stock,
    frequency: "one-time" as const,
  });

  const ctx = {
    from: { first_name: "Jane", full_name: "Jane Doe" },
    tax_receipt_id: "R-9",
    bg_npo_id: 1,
    base_url: "https://staging.example",
  };

  /** the receipt `build_receipts` mails for the gift, as plain text */
  const receipt_text = (
    via: string,
    stock?: IStock,
    tip?: number,
    source?: string
  ) =>
    text_of(
      to_receipt(
        don_by(via, stock, tip, source),
        [20],
        [{ id: 20, name: "Freegan Food Foundation" }],
        ctx
      )
    );

  /** the receipt it mails for a $25 tip on that gift */
  const tip_text = (via: string, stock?: IStock) =>
    text_of(to_tip_receipt(don_by(via, stock, 25), ctx));

  test("a stock gift's receipt names the shares and the day they came, says its amount is not their value, and makes no deduction claim", async () => {
    const text = await receipt_text("stocks", {
      name: "ACME Corporation common stock",
      ticker: "ACME",
      shares: 1250.123456,
    });

    expect(text).toContain(
      "Item: 1,250.123456 shares of ACME Corporation common stock (ACME)"
    );
    expect(text).toContain("Received on: Oct 3, 2026");
    expect(text).toMatch(
      /Sale amount: 250\.00 USD\s+This is the amount we received when we sold the shares, not the value of your gift\. IRS Publication 561 explains how to work out that value\./
    );
    expect(text).toContain(
      "No goods or services were provided to you in exchange for your gift."
    );
    expect(text).not.toContain("the full amount you paid");
  });

  test("shares that paid for a gift and its tip are named on both receipts as a part, each with its part of the sale", async () => {
    const stock = { name: "ACME Corporation", ticker: "ACME", shares: 10 };
    const gift = await receipt_text("stocks", stock, 25);
    const tip = await tip_text("stocks", stock);

    expect(gift).toMatch(
      /Sale amount: 250\.00 USD\s+This is this receipt's part of the amount we received when we sold the shares, not the value of your gift\./
    );
    expect(tip).toMatch(
      /Sale amount: 25\.00 USD\s+This is this receipt's part of the amount we received when we sold the shares, not the value of your gift\./
    );
    for (const text of [gift, tip]) {
      expect(text).toContain("Item: Part of 10 shares of ACME Corporation");
      expect(text).not.toContain("the full amount you paid");
    }
  });

  test.each([
    [
      "stocks",
      "Gift type: Securities (stock), sold — amount shown is this receipt's part of the sale proceeds",
    ],
    ["ira_qcd", "Item: Donation from your IRA"],
  ])(
    "the tip on a %s gift is receipted as one, with no deduction claim",
    async (via, line) => {
      const text = await tip_text(via);

      expect(text).toContain(line);
      expect(text).toContain("Total: 25.00 USD");
      expect(text).not.toContain("the full amount you paid");
    }
  );

  test("a gift of one share is not called shares", async () => {
    expect(
      await receipt_text("stocks", {
        name: "ACME Corporation",
        ticker: "ACME",
        shares: 1,
      })
    ).toContain("Item: 1 share of ACME Corporation (ACME)");
  });

  test("a stock gift with no shares recorded reads as securities sold, keeps its USD total, and drops the cash deduction claim", async () => {
    const text = await receipt_text("stocks");

    expect(text).toContain(
      "Gift type: Securities (stock), sold — amount shown is the sale proceeds"
    );
    expect(text).toContain("Total: 250.00 USD");
    expect(text).toContain(
      "No goods or services were provided to you in exchange for your gift."
    );
    expect(text).not.toContain("the full amount you paid");
  });

  test("an ira gift's receipt names the custodian as its sender and the day it came, and makes no deduction claim", async () => {
    const text = await receipt_text("ira_qcd");

    expect(text).toMatch(
      /Item: Donation from your IRA\s+We received this gift from your IRA custodian on your behalf\./
    );
    expect(text).toContain("Received on: Oct 3, 2026");
    expect(text).toContain(
      "No goods or services were provided to you in exchange for your gift."
    );
    expect(text).not.toContain("the full amount you paid");
  });

  test("a pledged check's receipt names it, gives the day it came, says the mailing day can count, and keeps the full-amount deduction line", async () => {
    const text = await receipt_text("cheque", undefined, 0, "partner-api");

    expect(text).toContain("Item: Donation by check");
    expect(text).toContain("Received on: Oct 3, 2026");
    expect(text).toContain("treats it as given on the day you mailed it");
    expect(text).toContain("the full amount you paid qualifies");
  });

  test.each(["stripe:card", "cheque", "ach", "wire"])(
    "a %s receipt keeps the full-amount deduction line, its total and its transaction date",
    async (via) => {
      const text = await receipt_text(via);

      expect(text).toContain(
        "No goods or services were provided to you in exchange for your gift, so the full amount you paid qualifies as a charitable contribution for US tax purposes."
      );
      expect(text).toContain("Total: 250.00 USD");
      expect(text).toContain("Transaction date: 2026-10-03 00:00:00 (UTC)");
    }
  );

  test("a gift in another currency reads with its message, program and covered fee, each amount with its worth in dollars", async () => {
    const eth = (value: number, value_usd: number) => ({
      value,
      currency: "ETH",
      value_usd,
    });
    const text = await render(
      dr.template({
        ...data,
        from: { ...data.from, address: "1 Main St, Springfield" },
        amount: eth(0.0159, 54.21),
        lines: [
          {
            kind: "beneficiary",
            name: "Freegan Food Foundation",
            program: "Pantry",
            msg: "You filled forty plates.\nCome cook with us.",
            amount: eth(0.0153, 52.31),
          },
          { kind: "fee", name: "Better Giving", amount: eth(0.0006, 1.9) },
        ],
      }).node,
      { plainText: true }
    );

    // the text part sets headings in capitals
    expect(text).toMatch(
      /A MESSAGE FROM FREEGAN FOOD FOUNDATION\s+You filled forty plates\.\nCome cook with us\./
    );
    expect(text).toContain("Donor: Jane Doe");
    expect(text).toContain("Donor address: 1 Main St, Springfield");
    expect(text).toContain("Grant Beneficiary: Freegan Food Foundation");
    expect(text).toContain("Program: Pantry");
    expect(text).toContain("Donation: 0.0153 ETH (approx. 52.31 USD)");
    expect(text).toContain(
      "Covered processing fee: 0.0006 ETH (approx. 1.90 USD)"
    );
    expect(text).toContain("Total: 0.0159 ETH (approx. 54.21 USD)");
    expect(text).toContain("Transaction ID: don-123");
    expect(text).toContain("Transaction date: 2026-10-03");
  });

  test.each(["Example Shelter", "Example Shelter, Inc."])(
    "the thank-you line ends in one period after '%s'",
    async (to_name) => {
      const text = await render(dr.template({ ...data, to_name }).node, {
        plainText: true,
      });

      expect(text).toMatch(
        /via Better Giving to Example Shelter(, Inc)?\.\s+Your/
      );
    }
  );

  test("a gift to Better Giving itself names its program and no grant", async () => {
    const text = await render(
      dr.template({
        ...data,
        is_bg: true,
        lines: [{ ...data.lines[0]!, program: "Donor Help Desk" }],
      }).node,
      { plainText: true }
    );

    expect(text).toContain("Program: Donor Help Desk");
    expect(text).toMatch(/^Total: 100\.00 USD$/m);
    expect(text).not.toContain("via Better Giving to");
    expect(text).not.toContain("Grant Beneficiary");
    expect(text).not.toContain("then grants the donation");
  });

  test("a tip's receipt sends no employer's form to the gift's page", async () => {
    const mail = (is_tip: boolean) =>
      render(dr.template({ ...data, is_bg: true, is_tip }).node, {
        plainText: true,
      });

    expect(await mail(false)).toContain("/donations/don-123");
    expect(await mail(true)).not.toContain("/donations/don-123");
  });

  test.each([
    ["ach", "Donation by ACH transfer"],
    ["wire", "Donation by wire transfer"],
    ["stripe:card", "Online donation"],
  ])("a %s gift's item reads '%s'", async (via, item) => {
    expect(await receipt_text(via)).toContain(`Item: ${item}`);
  });

  test("small crypto fee amounts render in plain decimal notation, not scientific notation", async () => {
    const text = await render(
      dr.template({
        ...data,
        amount: { value: 0.00020029, currency: "BTC", value_usd: 9.91 },
        lines: [
          {
            kind: "beneficiary",
            name: "Freegan Food Foundation",
            amount: { value: 0.00019999, currency: "BTC", value_usd: 9.88 },
          },
          {
            kind: "fee",
            name: "Better Giving",
            amount: { value: 0.0000003, currency: "BTC", value_usd: 0.03 },
          },
        ],
      }).node,
      { plainText: true }
    );

    expect(text).toContain("Donation: 0.00019999 BTC (approx. 9.88 USD)");
    expect(text).toContain(
      "Covered processing fee: 0.0000003 BTC (approx. 0.03 USD)"
    );
    expect(text).not.toContain("3e-7");
  });
});
