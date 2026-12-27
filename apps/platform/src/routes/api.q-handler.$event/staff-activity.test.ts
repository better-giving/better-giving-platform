import { beforeEach, expect, test, vi } from "vitest";

const send_email_or_throw = vi.hoisted(() => vi.fn());
vi.mock("$/email", () => ({ send_email_or_throw }));
vi.mock("$/pg/queries/npo", () => ({
  npo_get: async () => ({ name: "Save the Whales" }),
}));

import { handle_lock_tx_created } from "./handle-bal-tx";
import { handle_tip_received } from "./handle-rev-log";

beforeEach(() => {
  send_email_or_throw.mockReset().mockResolvedValue({ id: "m-1" });
});

const to = ["activity-a@staff.test", "activity-b@staff.test"];

test("a contribution is mailed to the staff who follow activity", async () => {
  await handle_tip_received({
    id: "don-1",
    date: "2026-12-20T10:00:00.000Z",
    npo_id: 42,
    npo_name: "Save the Whales",
    is_recurring: false,
    type_tip: { input: 5, input_usd: 5, denom: "USD" },
  });

  expect(send_email_or_throw).toHaveBeenCalledOnce();
  expect(send_email_or_throw.mock.calls[0]![0]).toMatchObject({
    to,
    subject: "[Test] Tip",
  });
});

test("an investment trade is mailed to the staff who follow activity", async () => {
  await handle_lock_tx_created({
    npo_id: 42,
    account: "lock",
    account_other: "liq",
    amount: 25,
    bal_begin: 0,
    bal_end: 25,
    date_created: "2026-12-20T10:00:00.000Z",
  });

  expect(send_email_or_throw).toHaveBeenCalledOnce();
  expect(send_email_or_throw.mock.calls[0]![0]).toMatchObject({
    to,
    subject: "[Test] Investments: units purchase ",
  });
});
