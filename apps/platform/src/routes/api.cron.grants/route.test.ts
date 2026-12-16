import { test, vi, expect, beforeEach } from "vitest";
import { retired_cron } from "$/kit/retired-cron";
import { action as commissions } from "../api.cron.commissions/route";
import { action as rates } from "../api.cron.currencies/route";
import { action as nav } from "../api.cron.nav-update/route";
import { action as notices } from "../api.cron.owed-notices/route";
import { action as savings } from "../api.cron.savings-snapshot/route";
import { action as wise } from "../api.cron.wise-returns/route";
import { action as grants } from "./route";
const verify = vi.hoisted(() => vi.fn());
vi.mock("$/kit/queue", () => ({ verify_qstash: verify }));
beforeEach(() => {
  vi.clearAllMocks();
});
test.each(
  Object.entries({
    grants,
    currencies: rates,
    commissions,
    "savings-snapshot": savings,
    "nav-update": nav,
    "wise-returns": wise,
    "owed-notices": notices,
  })
)(
  "only authenticated stale %s ticks are acknowledged without doing work",
  async (name, action) => {
    expect(action).toBe(retired_cron);
    const request = new Request("https://bg.test/api/cron/" + name, {
      method: "POST",
    });
    verify.mockRejectedValueOnce(new Response(null, { status: 401 }));
    await expect(action({ request } as never)).rejects.toMatchObject({
      status: 401,
    });
    await expect(action({ request } as never)).resolves.toMatchObject({
      status: 204,
    });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledWith(request);
  }
);
