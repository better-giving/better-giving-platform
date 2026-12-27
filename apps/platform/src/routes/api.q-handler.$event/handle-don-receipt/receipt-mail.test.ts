import { donation_receipt as dr } from "emails";
import { render } from "react-email";
import { describe, expect, test } from "vitest";
import type { IStock } from "@/donations";
import { to_receipt } from "@/helpers/email";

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

  /** the receipt `build_receipt` mails for a $250 gift to one nonprofit, as plain text */
  const receipt_text = (via: string, stock?: IStock) =>
    render(
      dr.template(
        to_receipt(
          {
            id: "don-9",
            to_id: "20",
            to_name: "Freegan Food Foundation",
            to_type: "npo",
            created_at: "2026-10-03T00:00:00.000Z",
            amount: { base: 250, tip: 0, fee_allowance: 0 },
            upusd: 1,
            currency: "USD",
            via,
            stock,
          },
          [20],
          [{ id: 20, name: "Freegan Food Foundation" }],
          {
            from: { first_name: "Jane", full_name: "Jane Doe" },
            tax_receipt_id: "R-9",
            bg_npo_id: 1,
            base_url: "https://staging.example",
          }
        )
      ).node,
      { plainText: true }
    );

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

    expect(text).toMatch(
      /Gift type: Securities \(stock\), sold\s+Amount shown is the sale proceeds/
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

  test.each(["stripe:card", "cheque", "ach", "wire"])(
    "a %s receipt keeps the full-amount deduction line, its total and its transaction date",
    async (via) => {
      const text = await receipt_text(via);

      expect(text).toContain(
        "No goods or services were provided to you in exchange for your gift, so the full amount you paid qualifies as a charitable contribution for US tax purposes."
      );
      expect(text).toContain("Total: 250.00 USD");
      expect(text).toContain("Transaction date: 2026-10-03 00:00:00 UTC");
    }
  );

  test("a tip and covered fee in another currency read apart from the gift, each with its worth in dollars", async () => {
    const eth = (value: number, value_usd: number) => ({
      value,
      currency: "ETH",
      value_usd,
    });
    const text = await render(
      dr.template({
        ...data,
        amount: eth(0.0168, 57.28),
        lines: [
          {
            kind: "beneficiary",
            name: "Freegan Food Foundation",
            program: "Pantry",
            amount: eth(0.0153, 52.31),
          },
          { kind: "tip", name: "Better Giving", amount: eth(0.0009, 3.07) },
          { kind: "fee", name: "Better Giving", amount: eth(0.0006, 1.9) },
        ],
      }).node,
      { plainText: true }
    );
    const lines = text.split("\n").filter(Boolean);
    const from = lines.indexOf("GRANT BENEFICIARY");

    expect(lines.slice(from, from + 13)).toEqual([
      "GRANT BENEFICIARY",
      "Freegan Food Foundation: 0.0153 ETH",
      "approx. 52.31 USD",
      "Program: Pantry",
      "PAYMENT",
      "Better Giving",
      "Tip: 0.0009 ETH",
      "approx. 3.07 USD",
      "Covered processing fee: 0.0006 ETH",
      "approx. 1.90 USD",
      "Total: 0.0168 ETH",
      "approx. 57.28 USD",
      "Transaction ID: don-123",
    ]);
  });

  test.each([
    ["ach", "Donation by ACH transfer"],
    ["wire", "Donation by wire transfer"],
    ["stripe:card", "Online donation"],
  ])("a %s gift's item reads '%s'", async (via, item) => {
    expect(await receipt_text(via)).toContain(`Item: ${item}`);
  });
});
