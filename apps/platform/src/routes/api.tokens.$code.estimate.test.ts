import { describe, expect, test, vi } from "vitest";

vi.mock("$/kit/coingecko", () => ({ coingecko: vi.fn() }));
const np = vi.hoisted(() => ({ min_amount: vi.fn(), estimate: vi.fn() }));
vi.mock("$/kit/nowpayments", () => ({ np }));
vi.mock("@/errors/report", () => ({ report_error: vi.fn() }));

const { NowpaymentsError } = await import("@/nowpayments");
const { loader } = await import("./api.tokens.$code.estimate");

describe("GET /api/tokens/:code/estimate", () => {
  // before: a thrown text/plain "not found"
  test("answers an unlisted token code with a not_found json error", async () => {
    const res = await loader({
      request: new Request("https://x/api/tokens/NOPE/estimate"),
      params: { code: "NOPE" },
    } as any);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: "not_found", message: "No token has this code." },
    });
  });

  test("answers a coin nowpayments won't take now apart from a price it couldn't read", async () => {
    np.estimate.mockResolvedValue({ usdpu: 0.1 });
    const answer_to = async (status: number) => {
      np.min_amount.mockRejectedValueOnce(
        new NowpaymentsError(status, "", "v1/min-amount")
      );
      const res = await loader({
        request: new Request("https://x/api/tokens/DOGE/estimate"),
        params: { code: "DOGE" },
      } as any);
      return [res.status, (await res.json()).error.code];
    };

    expect(await answer_to(400)).toEqual([422, "coin_not_accepted"]);
    expect(await answer_to(503)).toEqual([500, "internal_error"]);
    // a refused key is ours to fix, and says nothing about the coin
    expect(await answer_to(403)).toEqual([500, "internal_error"]);
  });
});
