import type { PurchaseUnitsRequest } from "@better-giving/paypal";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { paypal_currencies } from "@/constants/paypal";
import { paypal_charge } from "@/donations/paypal-charge";

const create_order_mock = vi.hoisted(() => vi.fn());

vi.mock("$/kit/paypal", () => ({
  paypal: { create_order: create_order_mock },
}));
vi.mock("$/env", () => ({
  base_url: "https://bg.test",
}));

const { create_order } = await import("./create-order");

const unit_for = async (
  currency: string,
  base: number,
  tip: number,
  fee_allowance: number
): Promise<PurchaseUnitsRequest> => {
  await create_order({
    order_id: "don-1",
    currency,
    to: { to_id: "1", to_type: "npo" },
    npo_name: "Acme",
    charge: paypal_charge(
      { base, tip, fee_allowance },
      paypal_currencies[currency]!
    ),
  });
  return create_order_mock.mock.calls[0]![0].purchase_units[0];
};

const values = (u: PurchaseUnitsRequest) => ({
  total: u.amount?.value,
  item_total: u.amount?.breakdown?.item_total?.value,
  items: u.items?.map((i) => i.unit_amount.value),
});

beforeEach(() => {
  vi.clearAllMocks();
  create_order_mock.mockResolvedValue({ id: "ORDER-1" });
});

describe("create_order purchase unit", () => {
  it("totals exactly the sum of its items", async () => {
    const u = await unit_for("USD", 5, 0.05, 0.14);
    expect(values(u)).toEqual({
      total: "5.19",
      item_total: "5.19",
      items: ["5.00", "0.05", "0.14"],
    });
  });

  it("names the nonprofit on a donation with no tip or fee coverage", async () => {
    const u = await unit_for("USD", 25, 0, 0);
    expect(u.items?.map((i) => i.name)).toEqual(["Donation to Acme"]);
    expect(values(u)).toEqual({
      total: "25.00",
      item_total: "25.00",
      items: ["25.00"],
    });
  });

  it("leaves out a zero fee-coverage line", async () => {
    const u = await unit_for("USD", 25, 2.5, 0);
    expect(u.items?.map((i) => i.name)).toEqual([
      "Donation to Acme",
      "Donation to Better Giving",
    ]);
    expect(values(u).item_total).toBe("27.50");
  });

  it("leaves out a zero tip line", async () => {
    const u = await unit_for("USD", 25, 0, 1.03);
    expect(u.items?.map((i) => i.name)).toEqual([
      "Donation to Acme",
      "Fee coverage",
    ]);
    expect(values(u).item_total).toBe("26.03");
  });

  it("leaves out a tip that truncates to zero minor units", async () => {
    const u = await unit_for("USD", 25, 0.004, 1.03);
    expect(u.items?.map((i) => i.name)).toEqual([
      "Donation to Acme",
      "Fee coverage",
    ]);
    expect(values(u).total).toBe("26.03");
  });

  it("sends whole numbers in a zero-decimal currency", async () => {
    const u = await unit_for("JPY", 1500.5, 75.9, 45.2);
    expect(values(u)).toEqual({
      total: "1620",
      item_total: "1620",
      items: ["1500", "75", "45"],
    });
  });
});

describe("create_order payment_source", () => {
  it("sends PayPal NO_SHIPPING experience_context with PAY_NOW and NPO return/cancel URLs", async () => {
    await create_order({
      order_id: "don-1",
      currency: "USD",
      to: { to_id: "1", to_type: "npo" },
      npo_name: "Acme",
      charge: paypal_charge({ base: 25, tip: 0, fee_allowance: 0 }, 2),
      via_extra: "",
    });

    const req = create_order_mock.mock.calls[0]![0];
    expect(req.payment_source).toStrictEqual({
      paypal: {
        experience_context: {
          shipping_preference: "NO_SHIPPING",
          user_action: "PAY_NOW",
          return_url: "https://bg.test/donations/don-1",
          cancel_url: "https://bg.test/donate/1",
        },
      },
    });
    expect(req).not.toHaveProperty("application_context");
  });

  it("uses /donate-fund/:id as the cancel URL for a fund donation", async () => {
    await create_order({
      order_id: "don-2",
      currency: "USD",
      to: { to_id: "fund-9", to_type: "fund" },
      npo_name: "Relief Fund",
      charge: paypal_charge({ base: 25, tip: 0, fee_allowance: 0 }, 2),
      via_extra: "",
    });

    expect(create_order_mock.mock.calls[0]![0].payment_source).toStrictEqual({
      paypal: {
        experience_context: {
          shipping_preference: "NO_SHIPPING",
          user_action: "PAY_NOW",
          return_url: "https://bg.test/donations/don-2",
          cancel_url: "https://bg.test/donate-fund/fund-9",
        },
      },
    });
  });

  it("sends Venmo NO_SHIPPING experience_context without paypal or redirect URLs", async () => {
    await create_order({
      order_id: "don-3",
      currency: "USD",
      to: { to_id: "1", to_type: "npo" },
      npo_name: "Acme",
      charge: paypal_charge({ base: 25, tip: 0, fee_allowance: 0 }, 2),
      via_extra: "venmo",
    });

    const req = create_order_mock.mock.calls[0]![0];
    expect(req.payment_source).toStrictEqual({
      venmo: {
        experience_context: {
          shipping_preference: "NO_SHIPPING",
        },
      },
    });
    expect(req).not.toHaveProperty("application_context");
  });
});
