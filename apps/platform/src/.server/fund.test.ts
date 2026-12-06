import { describe, expect, test, vi } from "vitest";
import { get_fund } from "./fund";

const fund_get = vi.hoisted(() => vi.fn());
const npos_batch_get = vi.hoisted(() => vi.fn());
vi.mock("$/pg/queries/fund", () => ({ fund_get_or_slug: fund_get }));
vi.mock("$/pg/queries/npo", () => ({ npos_batch_get }));

const member = (id: number, fiscal_sponsored: boolean, active = true) => ({
  id,
  active,
  slug: `npo-${id}`,
  published: true,
  name: `Npo ${id}`,
  logo: "",
  card_img: "",
  image: null,
  fiscal_sponsored,
});

describe("get_fund", () => {
  test("each member carries its own fiscal_sponsored flag", async () => {
    fund_get.mockResolvedValueOnce({ id: "f1", members: [1, 2] });
    npos_batch_get.mockResolvedValueOnce([member(1, false), member(2, true)]);

    const fund = await get_fund("f1");

    expect(fund?.members.map((m) => [m.id, m.fiscal_sponsored])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  test("an inactive sponsored member leaves the fund unsponsored", async () => {
    fund_get.mockResolvedValueOnce({ id: "f1", members: [1, 2] });
    npos_batch_get.mockResolvedValueOnce([
      member(1, false),
      member(2, true, false),
    ]);

    const fund = await get_fund("f1");

    expect(fund?.fiscal_sponsored).toBe(false);
  });

  test("an active sponsored member makes the fund sponsored", async () => {
    fund_get.mockResolvedValueOnce({ id: "f1", members: [1, 2] });
    npos_batch_get.mockResolvedValueOnce([member(1, false), member(2, true)]);

    const fund = await get_fund("f1");

    expect(fund?.fiscal_sponsored).toBe(true);
  });

  test("a fund with no members is not sponsored", async () => {
    fund_get.mockResolvedValueOnce({ id: "f1", members: [] });

    const fund = await get_fund("f1");

    expect(fund?.fiscal_sponsored).toBe(false);
  });
});
