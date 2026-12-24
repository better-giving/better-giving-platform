import { donation_receipt as dr } from "emails";
import { render } from "react-email";
import { describe, expect, test } from "vitest";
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
  const receipt_text = (via: string, extras = { tip: 0, fee_allowance: 0 }) =>
    render(
      dr.template(
        to_receipt(
          {
            id: "don-9",
            to_id: "20",
            to_name: "Freegan Food Foundation",
            to_type: "npo",
            created_at: "2026-10-03T00:00:00.000Z",
            amount: { base: 250, ...extras },
            upusd: 1,
            currency: "USD",
            via,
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

  test("a nonprofit gift names the recommendation and who decides the grant", async () => {
    const text = await receipt_text("stripe:card", {
      tip: 10,
      fee_allowance: 5,
    });

    expect(text).toContain(
      "donation to Better Giving, recommended for Freegan Food Foundation."
    );
    expect(text).toContain(
      "You recommended this donation for Freegan Food Foundation. Better Giving has exclusive legal control over it and makes the final decision on grants."
    );
  });

  test("a recurring gift for multiple nonprofits refers to the list", async () => {
    const amount = { value: 50, currency: "USD", value_usd: 50 };
    const { node } = dr.template({
      ...data,
      to_name: "Alder Pantry and Birch Kitchen",
      is_recurring: true,
      lines: [
        { kind: "beneficiary", name: "Alder Pantry", amount },
        { kind: "beneficiary", name: "Birch Kitchen", amount },
      ],
    });
    const text = await render(node, { plainText: true });

    expect(text).toContain(
      "recurring donation to Better Giving, recommended for Alder Pantry and Birch Kitchen."
    );
    expect(text).toContain(
      "You recommended this donation for the nonprofits listed above."
    );
  });

  test("a direct gift thanks the donor without a grant recommendation", async () => {
    const { node } = dr.template({
      ...data,
      to_name: "Better Giving",
      is_bg: true,
      lines: [
        { kind: "beneficiary", name: "Better Giving", amount: data.amount },
      ],
    });
    const text = await render(node, { plainText: true });

    expect(text).toContain("generous donation. Your support for Better Giving");
    expect(text).not.toContain("You recommended");
    expect(text).not.toContain("exclusive legal control");
  });

  test("a settled stock gift reads as securities sold, keeps its USD total, and drops the cash deduction claim", async () => {
    const text = await receipt_text("stocks");

    expect(text).toContain(
      "Gift type: Securities (stock), sold — amount shown is the sale proceeds"
    );
    expect(text).toContain("Total: 250.00 USD");
    expect(text).toContain(
      "No goods or services are provided to you in exchange for your gift."
    );
    expect(text).not.toContain("the full amount you paid");
  });

  test.each(["stripe:card", "cheque", "ach", "wire"])(
    "a %s receipt keeps the full-amount deduction line and no gift type",
    async (via) => {
      const text = await receipt_text(via);

      expect(text).toContain(
        "No goods or services are provided to you in exchange for your gift, so the full amount you paid qualifies as a charitable contribution for US tax purposes."
      );
      expect(text).not.toContain("Gift type");
    }
  );

  test.each([
    ["ach", "Donation by ACH transfer"],
    ["wire", "Donation by wire transfer"],
    ["stripe:card", "Online donation"],
  ])("a %s gift's item reads '%s'", async (via, item) => {
    expect(await receipt_text(via)).toContain(`Item: ${item}`);
  });
});
