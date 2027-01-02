import { eq } from "drizzle-orm";
import type { donation_receipt } from "emails";
import { render_text } from "emails/render-text";
import { render } from "react-email";
import { createFormData } from "remix-hook-form";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import {
  calc_donation_settle,
  type IDonation,
  type IDonationSettled,
  tax_receipt_id,
  tip_receipt_id,
} from "@/donations";
import { PLACEHOLDER_EMAIL } from "@/donations/schema";
import { user } from "$/pg/schema/auth";
import { dists } from "$/pg/schema/dist";
import {
  donation_donors,
  donation_recipients,
  donation_tributes,
  donations,
} from "$/pg/schema/donation";
import { funds } from "$/pg/schema/fund";
import { npos } from "$/pg/schema/npo";
import { partner_payments } from "$/pg/schema/partner";
import { subscriptions } from "$/pg/schema/subscription";
import { user_npo_memberships } from "$/pg/schema/user";
import type { TestDb } from "$/pg/test-utils/pglite";

// --- mocks (hoisted) ---

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("$/pg/db", () => ({
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const real = test_db.current?.db;
        if (!real) throw new Error("test_db not initialized");
        return (real as any)[prop];
      },
    }
  ),
}));

// one mailbox catches duplicate sends across the form and the receipt job
const send_email_or_throw = vi.hoisted(() =>
  vi.fn(async (_i: { node: any; to: string[]; subject: string }) => ({
    id: "email-1",
    response: "250 ok",
  }))
);
vi.mock("$/email", () => ({
  send_email_or_throw,
  send_email: vi.fn(
    async (mail: Parameters<typeof send_email_or_throw>[0]) => ({
      data: await send_email_or_throw(mail),
      error: null,
    })
  ),
  sender: "test@test.com",
}));
vi.mock("#/.server/auth", async () =>
  (await import("$/auth/test-utils")).make_auth_mock()
);
const parse_cookie = vi.hoisted(() => vi.fn());
vi.mock("#/.server/cookie", () => ({
  donations_cookie: { parse: parse_cookie },
}));
vi.mock("$/kit/queue", () => ({ enqueue: vi.fn() }));
vi.mock("#/.server/toast", () => ({
  dataWithSuccess: (_: unknown, toast: string) => ({ toast }),
}));

// giving the lease back is a second db write on the way out of a failure, and
// it can fail too. the claim this suite turns on is a live UPDATE.
const fail_release = vi.hoisted(() => ({ current: false }));
// the write that records the mails as away is the one standing between the
// donor and a second tax receipt, so how many times it fails is the variable
// this suite turns on.
const fail_stamp = vi.hoisted(() => ({ times: 0 }));
vi.mock("$/pg/queries/donation", async (orig) => {
  const real = await orig<typeof import("$/pg/queries/donation")>();
  return {
    ...real,
    donation_tribute_get: vi.fn(real.donation_tribute_get),
    release_receipt_send: (
      ...args: Parameters<typeof real.release_receipt_send>
    ) => {
      if (!fail_release.current) return real.release_receipt_send(...args);
      return Promise.reject(new Error("pg unavailable"));
    },
    mark_receipt_sent: (...args: Parameters<typeof real.mark_receipt_sent>) => {
      if (fail_stamp.times <= 0) return real.mark_receipt_sent(...args);
      fail_stamp.times--;
      return Promise.reject(new Error("pg unavailable"));
    },
  };
});

const report_error = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error }));

// --- imports (after mocks) ---

import { seed_fund, seed_user } from "$/__tests__/fixtures/funds";
import { seed_partner } from "$/__tests__/fixtures/partner";
import { doc_args } from "$/__tests__/fixtures/route-args";
import { send_email } from "$/email";
import {
  claim_receipt_send,
  donation_get,
  donation_put,
  donation_tribute_get,
  RECEIPT_LEASE_MS,
} from "$/pg/queries/donation";
import { create_test_db } from "$/pg/test-utils/pglite";
import { action } from "../../donations.$id/api";
import { handle_don_fund_receipt, handle_don_receipt } from ".";

// --- setup ---

const DON_ID = "don-receipt-1";
let npo_id: number;

beforeAll(async () => {
  test_db.current = await create_test_db();
}, 30_000);

afterAll(async () => {
  await test_db.current?.client.close();
});

beforeEach(async () => {
  vi.clearAllMocks();
  parse_cookie.mockReset();
  fail_release.current = false;
  fail_stamp.times = 0;
  const db = test_db.current!.db;
  await db.delete(dists);
  await db.delete(donation_donors);
  await db.delete(donation_recipients);
  await db.delete(donations);
  await db.delete(subscriptions);
  await db.delete(funds);
  await db.delete(user_npo_memberships);
  await db.delete(user);
  await db.delete(npos);

  const [npo] = await db
    .insert(npos)
    .values({
      registration_number: "EIN-RECEIPT",
      name: "Freegan Food Foundation",
      endow_designation: "Charity",
      overview_pt: "[]",
      hq_country: "United States",
    })
    .returning();
  npo_id = npo!.id;

  await db.insert(donations).values({
    id: DON_ID,
    upusd: 1,
    status: "settled",
    amount_base: 100,
    amount_tip: 0,
    amount_fee_allowance: 0,
    currency: "USD",
    frequency: "one-time",
    source: "bg-marketplace",
    via: "stripe:card",
  });
  await db.insert(donation_recipients).values({
    donation_id: DON_ID,
    npo_id,
    name: "Freegan Food Foundation",
    type: "npo",
  });
  await db.insert(donation_donors).values({
    donation_id: DON_ID,
    email: "donor@test.com",
    name: "Ada Lovelace",
  });
});

const don = (): IDonation => ({
  id: DON_ID,
  to_id: String(npo_id),
  to_name: "Freegan Food Foundation",
  to_type: "npo",
  to_tip_allowed: false,
  to_members: [],
  from_email: "donor@test.com",
  from_name: "Ada Lovelace",
  status: "settled",
  upusd: 1,
  amount: { base: 100, tip: 0, fee_allowance: 0 },
  currency: "USD",
  source: "bg-marketplace",
  frequency: "one-time",
  via: "stripe:card",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
});

async function add_recipient(email = "mary@tribute.org") {
  const request = new Request(`https://app.test/donations/${DON_ID}`, {
    method: "POST",
    body: createFormData({
      type: "tribute",
      full_name: "Rose Alvarez",
      notif: {
        to_fullname: "Mary Johnson",
        to_email: email,
        from_msg: "Thinking of Rose today",
      },
    }),
  });
  return action({ ...doc_args(request), params: { id: DON_ID } } as any);
}

test("a change of honoree during submission leaves the recipient slot open", async () => {
  const db = test_db.current!.db;
  await db.insert(donation_tributes).values({
    donation_id: DON_ID,
    name: "Rose Alvarez",
  });
  parse_cookie.mockImplementationOnce(async () => {
    await db
      .update(donation_tributes)
      .set({ name: "Jo Lee" })
      .where(eq(donation_tributes.donation_id, DON_ID));
    return { [DON_ID]: Date.now() + 60_000 };
  });
  await add_recipient();
  expect((await donation_get(DON_ID))!.tribute).toEqual({
    full_name: "Jo Lee",
  });
  await handle_don_receipt(don());
  expect(send_email_or_throw.mock.calls.flatMap(([mail]) => mail.to)).toEqual([
    "donor@test.com",
  ]);
});

test("a refused immediate email keeps its recipient and is not retried at settlement", async () => {
  const db = test_db.current!.db;
  await db
    .update(donations)
    .set({ status: "confirmed" })
    .where(eq(donations.id, DON_ID));
  await db
    .insert(donation_tributes)
    .values({ donation_id: DON_ID, name: "Rose Alvarez" });
  const cookie = { [DON_ID]: Date.now() + 60_000 };
  parse_cookie.mockResolvedValueOnce(cookie).mockResolvedValueOnce(cookie);
  vi.mocked(send_email).mockResolvedValueOnce({
    data: null,
    error: new Error("refused"),
  });
  expect(await add_recipient()).toMatchObject({
    notification_error: expect.stringContaining("couldn't send"),
  });
  expect(await add_recipient("other@example.com")).toMatchObject({
    error: expect.stringContaining("already has a recipient"),
  });
  expect(send_email).toHaveBeenCalledOnce();
  await db
    .update(donations)
    .set({ status: "settled" })
    .where(eq(donations.id, DON_ID));
  const gift = (await donation_get(DON_ID))!;
  expect(gift.tribute?.notif?.to_email).toBe("mary@tribute.org");
  await handle_don_receipt(gift);
  await handle_don_receipt(gift);
  expect(send_email_or_throw.mock.calls.flatMap(([mail]) => mail.to)).toEqual([
    "donor@test.com",
  ]);
});

test.each([
  "intent",
  "confirmed",
  "confirmed first submission",
  "settles during submit",
] as const)(
  "a tribute gets one email across the form and settlement (%s)",
  async (scenario) => {
    const status = scenario.startsWith("confirmed") ? "confirmed" : "intent";
    const db = test_db.current!.db;
    await db.update(donations).set({ status }).where(eq(donations.id, DON_ID));
    // spaces distinguish the saved name from the trimmed form submission
    const saved_name =
      scenario === "confirmed" ? " Rose Alvarez " : "Rose Alvarez";
    if (scenario !== "confirmed first submission") {
      await db.insert(donation_tributes).values({
        donation_id: DON_ID,
        name: saved_name,
      });
    }
    const before = await donation_get(DON_ID);
    // parsing the cookie lets settlement run between the donation read and the tribute write
    parse_cookie.mockImplementationOnce(async () => {
      if (scenario === "settles during submit") {
        await db
          .update(donations)
          .set({
            status: "settled",
            amount_base: 160,
            upusd: 2,
            currency: "CAD",
          })
          .where(eq(donations.id, DON_ID));
        await handle_don_receipt((await donation_get(DON_ID))!);
      }
      return { [DON_ID]: Date.now() + 60_000 };
    });
    const result = await add_recipient();
    expect(result).toMatchObject({
      toast:
        scenario === "confirmed first submission"
          ? "Tribute added to donation."
          : "Tribute recipient added.",
    });

    const recipients = () =>
      send_email_or_throw.mock.calls.flatMap(([mail]) => mail.to);
    if (scenario === "settles during submit") {
      expect(recipients()).toEqual(["donor@test.com", "mary@tribute.org"]);
      expect(send_email_or_throw.mock.calls[1]![0].node.props.amount).toEqual({
        value: 160,
        value_usd: 80,
        currency: "CAD",
      });
      return;
    }
    expect(recipients()).toEqual(
      status === "confirmed" ? ["mary@tribute.org"] : []
    );
    // the settlement webhook can read the gift before the form saves the recipient
    const snapshot = status === "intent" ? before : await donation_get(DON_ID);
    await db
      .update(donations)
      .set({ status: "settled" })
      .where(eq(donations.id, DON_ID));
    const settled = { ...don(), tribute: snapshot!.tribute };
    await handle_don_receipt(settled);
    await handle_don_receipt(settled);
    expect(recipients().sort()).toEqual(["donor@test.com", "mary@tribute.org"]);
    const notice = send_email_or_throw.mock.calls.find(([m]) =>
      m.to.includes("mary@tribute.org")
    );
    expect(notice![0].node.props).toMatchObject({
      in_honor_of: saved_name,
      notif_to_full_name: "Mary Johnson",
      from_msg: "Thinking of Rose today",
    });
  }
);

test("a hosted crypto gift that settles during submit sends a tribute email quoting its receipt", async () => {
  const db = test_db.current!.db;
  await db
    .update(donations)
    .set({
      status: "intent",
      currency: "BTC",
      via: "crypto:btc",
      source: "partner-api",
      upusd: 0.0000202425,
      amount_base: 0.0002,
      amount_tip: 0.00003,
      amount_fee_allowance: 0.0000024,
    })
    .where(eq(donations.id, DON_ID));
  await seed_partner(db, {
    npo_id,
    donation_id: DON_ID,
    method: "crypto",
    amount: {
      gift: 988,
      gift_fee_cover: 10,
      contribution: 148,
      contribution_fee_cover: 2,
    },
  });
  // half the quote arrives while the donor is submitting
  const coin = 0.00011619;
  const in_coin = (cents: number) => (cents * coin) / 574;
  parse_cookie.mockImplementationOnce(async () => {
    await db
      .update(partner_payments)
      .set({
        arrival: {
          coin: "BTC",
          coin_amount: "0.00011619",
          valued_by: "arrival_rate",
          repeat_of: null,
          amount: {
            gift: 494,
            gift_fee_cover: 5,
            contribution: 74,
            contribution_fee_cover: 1,
          },
        },
      })
      .where(eq(partner_payments.donation_id, DON_ID));
    await db
      .update(donations)
      .set({
        status: "settled",
        upusd: coin / 5.74,
        amount_base: in_coin(494),
        amount_tip: in_coin(74),
        amount_fee_allowance: in_coin(6),
      })
      .where(eq(donations.id, DON_ID));
    return { [DON_ID]: Date.now() + 60_000 };
  });

  await add_recipient();
  await handle_don_receipt((await donation_get(DON_ID))!);

  expect(send_email_or_throw.mock.calls.map(([mail]) => mail.to)).toEqual([
    ["mary@tribute.org"],
    ["donor@test.com"],
    ["donor@test.com"],
  ]);
  const [tribute, gift] = mailed();
  expect(tribute!.amount).toEqual({
    currency: "BTC",
    value: 0.00009999,
    value_usd: 4.94,
  });
  expect(gift!.lines[0]!.amount).toEqual(tribute!.amount);
});

describe("handle_don_receipt - queue redelivery", () => {
  test("a redelivered receipt message mails the donor once", async () => {
    await handle_don_receipt(don());
    await handle_don_receipt(don());

    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });

  test("a failed tribute lookup sends no receipt until the job retries", async () => {
    vi.mocked(donation_tribute_get).mockRejectedValueOnce(
      new Error("pg unavailable")
    );
    await expect(handle_don_receipt(don())).rejects.toThrow("pg unavailable");
    expect(send_email_or_throw).not.toHaveBeenCalled();

    await handle_don_receipt(don());
    expect(send_email_or_throw.mock.calls.flatMap(([mail]) => mail.to)).toEqual(
      ["donor@test.com"]
    );
  });

  test("a refused tribute email is retried with the receipt job", async () => {
    await test_db.current!.db.insert(donation_tributes).values({
      donation_id: DON_ID,
      name: "Rose Alvarez",
      notif_email: "mary@tribute.org",
      notif_fullname: "Mary Johnson",
    });
    send_email_or_throw
      .mockResolvedValueOnce({ id: "receipt", response: "250 ok" })
      .mockRejectedValueOnce(new Error("tribute refused"));
    await expect(handle_don_receipt(don())).rejects.toThrow("tribute refused");
    send_email_or_throw.mockClear();
    await handle_don_receipt(don());
    await handle_don_receipt(don());
    expect(send_email_or_throw.mock.calls.flatMap(([mail]) => mail.to)).toEqual(
      ["donor@test.com", "mary@tribute.org"]
    );
  });

  test("the donor never sees two receipt numbers for one donation", async () => {
    // the receipt goes out, then the private message to the nonprofit fails:
    // the lease is given back and the redelivery re-sends the receipt too
    const gift = { ...don(), from_private_msg_to_npo: "keep it up" };
    send_email_or_throw
      .mockImplementationOnce(async () => ({ id: "email-1", response: "250" }))
      .mockRejectedValueOnce(new Error("resend unavailable"));
    await expect(handle_don_receipt(gift)).rejects.toThrow();
    await handle_don_receipt(gift);

    // a fresh tax_receipt_id per delivery is what makes a duplicate
    // unreconcilable: two numbers, one gift, and no way to tell which is real
    const ids = send_email_or_throw.mock.calls
      .filter(([i]) => i.to.includes("donor@test.com"))
      .map(([i]) => i.node.props.tax_receipt_id);
    expect(ids).toEqual([expect.any(String), expect.any(String)]);
    expect(ids[1]).toBe(ids[0]);
  });
});

describe("claim_receipt_send - a refund that landed first", () => {
  const set_status = async (status: IDonation["status"]) => {
    const db = test_db.current!.db;
    await db.update(donations).set({ status }).where(eq(donations.id, DON_ID));
  };

  const claimed_at = async () => {
    const db = test_db.current!.db;
    const [row] = await db
      .select({ at: donations.receipt_claimed_at })
      .from(donations)
      .where(eq(donations.id, DON_ID));
    return row!.at;
  };

  test("a settled donation with no receipt sent is claimed", async () => {
    expect(await claim_receipt_send(DON_ID)).toBe(true);
    expect(await claimed_at()).not.toBeNull();
  });

  test.each(["refunded", "refunded_loss"] as const)(
    "a %s donation is refused and left unclaimed",
    async (status) => {
      await set_status(status);

      expect(await claim_receipt_send(DON_ID)).toBe(false);
      expect(await claimed_at()).toBeNull();
    }
  );

  test("a receipt message still saying settled mails nothing for a refunded row", async () => {
    await set_status("refunded");

    // the payload was built before the refund committed, so it is the row, not
    // the message, that has to stop the tax receipt for money that went back
    await handle_don_receipt(don());

    expect(send_email_or_throw).not.toHaveBeenCalled();
  });
});

describe("handle_don_receipt - a send that fails", () => {
  test("rethrows so the failure surfaces instead of passing for sent", async () => {
    send_email_or_throw.mockRejectedValueOnce(new Error("resend unavailable"));

    await expect(handle_don_receipt(don())).rejects.toThrow(
      "resend unavailable"
    );
  });

  test("releases the claim so a later delivery still mails the donor", async () => {
    send_email_or_throw.mockRejectedValueOnce(new Error("resend unavailable"));
    await expect(handle_don_receipt(don())).rejects.toThrow();

    // a burnt claim over a refused send is permanent: the receipt is never
    // mailed, nothing retries, and the stamp says it went out
    await handle_don_receipt(don());

    expect(send_email_or_throw).toHaveBeenCalledTimes(2);
  });

  test("the claim is not released by an ordinary redelivery", async () => {
    await handle_don_receipt(don());
    await handle_don_receipt(don());
    await handle_don_receipt(don());

    // the lease is only given back on a throw — a delivery that found the
    // claim taken must not hand it to the next one
    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });

  test("a release that fails too does not bury the send failure", async () => {
    send_email_or_throw.mockRejectedValueOnce(new Error("resend unavailable"));
    fail_release.current = true;

    // the release runs on the way out of the send failure, so a throw from it
    // replaces the exception on the way up. what reaches sentry would then be
    // a db error, and the reason the donor never got the receipt is gone.
    await expect(handle_don_receipt(don())).rejects.toThrow(
      "resend unavailable"
    );
  });

  test("the release failure is still reported rather than swallowed", async () => {
    send_email_or_throw.mockRejectedValueOnce(new Error("resend unavailable"));
    fail_release.current = true;

    await expect(handle_don_receipt(don())).rejects.toThrow();

    // the lease stays held until it expires, so nothing mails this donation's
    // receipt for the length of the lease — losing that silently is how it
    // stays unnoticed until a donor asks where their receipt is.
    expect(report_error).toHaveBeenCalledOnce();
  });
});

describe("handle_don_receipt - a holder that never comes back", () => {
  /** what a function killed mid-send leaves behind: claimed, never sent */
  const abandon_claim = async (age_ms: number) => {
    const db = test_db.current!.db;
    await db
      .update(donations)
      .set({
        receipt_claimed_at: new Date(Date.now() - age_ms).toISOString(),
        receipt_sent_at: null,
      })
      .where(eq(donations.id, DON_ID));
  };

  /** age out the claim without touching whatever the sends already recorded */
  const expire_claim = async () => {
    const db = test_db.current!.db;
    await db
      .update(donations)
      .set({
        receipt_claimed_at: new Date(
          Date.now() - RECEIPT_LEASE_MS - 60_000
        ).toISOString(),
      })
      .where(eq(donations.id, DON_ID));
  };

  test("a stale claim is reclaimed so the donor still gets the receipt", async () => {
    await abandon_claim(RECEIPT_LEASE_MS + 60_000);

    // nothing released this one — the worker holding it was killed between the
    // claim and the sends, so there is no throw and no catch. without the
    // expiry the donor's receipt is lost for good.
    await handle_don_receipt(don());

    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });

  test("a claim still inside its lease is left alone", async () => {
    await abandon_claim(60_000);

    // a send in progress, not a dead one. mailing over it is the duplicate the
    // claim exists to prevent.
    await handle_don_receipt(don());

    expect(send_email_or_throw).not.toHaveBeenCalled();
  });

  test("a blip on the sent stamp does not cost the donor a second receipt", async () => {
    // a neon pool reconnect, not a one-off: the retry span exists to outlast
    // several failed attempts, so failing fewer than that proves nothing
    fail_stamp.times = 4;

    // the mails are already away at this point. losing the write that records
    // it would leave the row claimed-but-not-sent, and the lease expiry would
    // then hand a redelivery the right to mail a second receipt — the exact
    // duplicate the claim exists to prevent.
    await handle_don_receipt(don());
    await expire_claim();
    await handle_don_receipt(don());

    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });

  test("a sent stamp that never lands is reported and rethrown", async () => {
    fail_stamp.times = 99;

    await expect(handle_don_receipt(don())).rejects.toThrow("pg unavailable");
    expect(report_error).toHaveBeenCalledOnce();

    // receipts went out that the donation row does not know about. it stays
    // claimed rather than released — releasing is what would invite the
    // duplicate — so a redelivery inside the lease mails nothing
    fail_stamp.times = 0;
    await handle_don_receipt(don());

    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });

  test("an expired claim over receipts that did go out never re-sends", async () => {
    await handle_don_receipt(don());
    await expire_claim();

    // only the claim expires. the sent stamp is the permanent half, and it is
    // the reason an expiry can never mail a second receipt for one gift.
    await handle_don_receipt(don());

    expect(send_email_or_throw).toHaveBeenCalledOnce();
  });
});

/** every receipt mailed, in order */
const mailed = () =>
  send_email_or_throw.mock.calls.map(
    ([i]) => i.node.props as donation_receipt.IData
  );

describe("send_receipts - a gift to a fund", () => {
  const seed_members = async (names: string[], inactive: string[] = []) => {
    const db = test_db.current!.db;
    const rows = await db
      .insert(npos)
      .values(
        names.map((name, i) => ({
          registration_number: `EIN-FUND-${i}`,
          name,
          endow_designation: "Charity" as const,
          overview_pt: "[]",
          hq_country: "United States",
          active: !inactive.includes(name),
        }))
      )
      .returning();
    return rows.map((r) => String(r.id));
  };

  const fund_don = (to_members: string[], o: Partial<IDonation> = {}) =>
    ({
      ...don(),
      to_id: "fund-1",
      to_name: "Climate Fund",
      to_type: "fund",
      to_members,
      ...o,
    }) as IDonation;

  /** the paid dists of a split of 100 over `of` members, one per id landed */
  const seed_dists = async (ids: string[], of = ids.length) => {
    if (!ids.length) return;
    await test_db.current!.db.insert(dists).values(
      ids.map((id) => ({
        id: `dist-${id}`,
        donation_id: DON_ID,
        status: "settled" as const,
        date_created: "2026-01-01T00:00:00.000Z",
        to_id: +id,
        amount: 100 / of,
        amount_denom: "USD",
      }))
    );
  };

  /** the one receipt mailed, as each line prints */
  const printed = () => {
    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const p = send_email_or_throw.mock.calls[0]![0].node.props;
    return p.lines.map((l: any) => [l.name, l.amount.value.toFixed(2)]);
  };

  test("a tipped gift is two receipts, each under its own number: the fund's, then the tip's", async () => {
    const members = await seed_members(["Alpha", "Beta", "Gamma"]);
    await seed_dists(members);

    await handle_don_receipt(
      fund_don(members, { amount: { base: 100, tip: 5, fee_allowance: 0 } })
    );

    // the donor gave to the fund; how it split among members is not theirs
    const rs = mailed();
    expect(rs.map((r) => [r.lines.map((l) => l.name), r.amount.value])).toEqual(
      [
        [["Climate Fund"], 100],
        [["Better Giving"], 5],
      ]
    );
    expect(rs.map((r) => r.tax_receipt_id)).toEqual([
      await tax_receipt_id(DON_ID),
      await tip_receipt_id(DON_ID),
    ]);
  });

  test.each([
    ["no dist written yet", [], []],
    ["one of three dists in", ["Alpha"], []],
    ["every dist in", ["Alpha", "Beta", "Gamma"], []],
    [
      "a member deactivated since its dist",
      ["Alpha", "Beta", "Gamma"],
      ["Beta"],
    ],
    ["a member deactivated before its dist", ["Alpha", "Gamma"], ["Beta"]],
  ])(
    "%s: the receipt names the fund for the whole gift",
    async (_, paid, inactive) => {
      const members = await seed_members(["Alpha", "Beta", "Gamma"], inactive);
      const by_name = {
        Alpha: members[0]!,
        Beta: members[1]!,
        Gamma: members[2]!,
      };
      await seed_dists(
        paid.map((n) => by_name[n as keyof typeof by_name]),
        3
      );

      await handle_don_receipt(fund_don(members));

      expect(printed()).toEqual([["Climate Fund", "100.00"]]);
    }
  );

  test("mails at once and is done: nothing waits on the split", async () => {
    const members = await seed_members(["Alpha", "Beta"]);

    await handle_don_receipt(fund_don(members));

    expect(printed()).toEqual([["Climate Fund", "100.00"]]);
    // stamped sent, so a redelivery has nothing left to claim
    expect(await claim_receipt_send(DON_ID)).toBe(false);
  });

  test("a crypto gift's receipt prints the usd the gift is worth", async () => {
    const members = await seed_members(["Alpha", "Beta", "Gamma"]);

    // 0.001 btc at $100k; the usd figure is the one the donor can deduct
    await handle_don_receipt(
      fund_don(members, {
        currency: "BTC",
        upusd: 0.00001,
        amount: { base: 0.001, tip: 0, fee_allowance: 0 },
      })
    );

    const usd = send_email_or_throw.mock.calls[0]![0].node.props.lines.map(
      (l: any) => l.amount.value_usd
    );
    expect(usd).toEqual([100]);
  });
});

describe("handle_don_fund_receipt - a wait scheduled by an earlier build", () => {
  /** the seeded donation row becomes a gift to a fund */
  const as_fund_row = async () => {
    const db = test_db.current!.db;
    const creator = await seed_user(db, "creator@test.com");
    await seed_fund(db, {
      id: "fund-1",
      npo_owner: null,
      creator_id: creator!.id,
    });
    await db
      .update(donation_recipients)
      .set({
        type: "fund",
        npo_id: null,
        fund_id: "fund-1",
        name: "Climate Fund",
        members: [npo_id],
      })
      .where(eq(donation_recipients.donation_id, DON_ID));
  };

  test("lands as the fund receipt, mailed once however often it arrives", async () => {
    await as_fund_row();

    await handle_don_fund_receipt({ id: DON_ID, attempt: 3 });
    await handle_don_fund_receipt({ id: DON_ID, attempt: 4 });

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const p = send_email_or_throw.mock.calls[0]![0].node.props;
    expect(p.lines.map((l: any) => [l.name, l.amount.value])).toEqual([
      ["Climate Fund", 100],
    ]);
  });

  test("a gift refunded since mails nothing", async () => {
    await as_fund_row();
    await test_db
      .current!.db.update(donations)
      .set({ status: "refunded" })
      .where(eq(donations.id, DON_ID));

    await handle_don_fund_receipt({ id: DON_ID, attempt: 1 });

    expect(send_email_or_throw).not.toHaveBeenCalled();
  });
});

describe("send_receipts - a gift to a nonprofit", () => {
  /** the one receipt mailed */
  const receipt = () => {
    expect(send_email_or_throw).toHaveBeenCalledOnce();
    return send_email_or_throw.mock.calls[0]![0].node
      .props as donation_receipt.IData;
  };

  test("a gift made on the nonprofit's own site links there, and the link is not logged", async () => {
    const db = test_db.current!.db;
    const gift_url = "https://hope.better.giving/gift/tok_1";
    await seed_partner(db, { npo_id, donation_id: DON_ID });
    await db.update(partner_payments).set({ gift_url });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    onTestFinished(() => info.mockRestore());

    await handle_don_receipt(don());

    const html = await render(send_email_or_throw.mock.calls[0]![0].node);
    expect(html).toContain(`href="${gift_url}"`);
    expect(html).not.toContain(`/donations/${DON_ID}`);
    expect(info).toHaveBeenCalled();
    expect(JSON.stringify(info.mock.calls)).not.toContain("tok_1");
  });

  describe("where the donor of a repeating gift cancels it", () => {
    const GIFT_URL = "https://hope.better.giving/gift/tok_1";

    /** the partner payment behind `donation_id`, with `gift_url` as its link */
    const seed_site_gift = async (
      donation_id: string,
      gift_url: string | null
    ) => {
      const db = test_db.current!.db;
      await seed_partner(db, { npo_id, donation_id });
      await db
        .update(partner_payments)
        .set({ gift_url })
        .where(eq(partner_payments.donation_id, donation_id));
    };

    /** the html and the text of the last receipt mailed */
    const last_mail = async () => {
      const { node } = send_email_or_throw.mock.lastCall![0];
      return {
        html: await render(node),
        text: await render_text(node),
      };
    };

    test.each([
      ["weekly", "weekly"],
      ["monthly", "monthly"],
      ["annual", "yearly"],
    ] as const)(
      "a %s gift from the nonprofit's own site says '%s' and links its page there",
      async (frequency, word) => {
        await seed_site_gift(DON_ID, GIFT_URL);

        await handle_don_receipt({ ...don(), frequency });

        const { html, text } = await last_mail();
        const sentence = `To see or cancel your ${word} gift, open your gift page`;
        expect(text).toContain(`\n\n${sentence} ${GIFT_URL}.\n\n`);
        // react puts a comment between a sentence's text and its values
        expect(html.replaceAll("<!-- -->", "")).toMatch(
          new RegExp(
            `To see or cancel your ${word} gift, open your <a href="${GIFT_URL}"[^>]*>gift page</a>\\.</p>`
          )
        );
      }
    );

    test("the receipt for a later charge says it too, with that charge's own link", async () => {
      const later_url = `${GIFT_URL}?payment=don-2`;
      await test_db.current!.db.insert(donations).values({
        id: "don-2",
        upusd: 1,
        status: "settled",
        amount_base: 100,
        amount_tip: 0,
        amount_fee_allowance: 0,
        currency: "USD",
        frequency: "monthly",
        source: "partner-api",
        via: "stripe:card",
      });
      await seed_site_gift(DON_ID, GIFT_URL);
      await seed_site_gift("don-2", later_url);

      await handle_don_receipt({ ...don(), frequency: "monthly" });
      await handle_don_receipt({ ...don(), id: "don-2", frequency: "monthly" });

      expect(send_email_or_throw).toHaveBeenCalledTimes(2);
      expect((await last_mail()).text).toContain(
        `To see or cancel your monthly gift, open your gift page ${later_url}.`
      );
    });

    test.each([
      [
        "a one-time gift from the nonprofit's own site",
        "one-time",
        () => seed_site_gift(DON_ID, GIFT_URL),
      ],
      [
        "a monthly gift whose site sent no link",
        "monthly",
        () => seed_site_gift(DON_ID, null),
      ],
      ["a monthly gift made on better.giving", "monthly", async () => {}],
    ] as const)("%s says nothing of it", async (_, frequency, seed) => {
      await seed();

      await handle_don_receipt({ ...don(), frequency });

      const { html, text } = await last_mail();
      expect(text).toContain("Thank you once again");
      expect(html).not.toContain("cancel");
      expect(text).not.toContain("cancel");
    });
  });

  test("a tipped gift is two receipts: the nonprofit's, then the tip's", async () => {
    const db = test_db.current!.db;
    await db
      .update(npos)
      .set({ receipt_msg: "Thank you for feeding a family." })
      .where(eq(npos.id, npo_id));

    await handle_don_receipt({
      ...don(),
      program: { id: "p-1", name: "School Lunches" },
      amount: { base: 100, tip: 5, fee_allowance: 0 },
    });

    const [r, tip] = mailed();
    expect(r!.lines).toEqual([
      {
        kind: "beneficiary",
        name: "Freegan Food Foundation",
        amount: { value: 100, currency: "USD", value_usd: 100 },
        msg: "Thank you for feeding a family.",
        program: "School Lunches",
      },
    ]);
    expect(r!.amount.value).toBe(100);
    expect(tip!.lines).toEqual([
      {
        kind: "beneficiary",
        name: "Better Giving",
        amount: { value: 5, currency: "USD", value_usd: 5 },
      },
    ]);
    expect(tip!.amount.value).toBe(5);
    // the program is the nonprofit's, so it prints on the nonprofit's line
    expect(r).not.toHaveProperty("program_name");
  });

  test("an untipped gift has the nonprofit's line alone", async () => {
    await handle_don_receipt(don());

    expect(receipt().lines.map((l) => [l.kind, l.name])).toEqual([
      ["beneficiary", "Freegan Food Foundation"],
    ]);
  });

  test.each(["chariot", "daf", "match"] as const)(
    "a tipped %s gift carries no receipt number of ours on either mail",
    async (via) => {
      // daf grants are receipted by the daf, and employer matches come from the employer
      await handle_don_receipt({
        ...don(),
        via,
        amount: { base: 100, tip: 5, fee_allowance: 0 },
      });

      expect(mailed().map((r) => r.tax_receipt_id)).toEqual([
        undefined,
        undefined,
      ]);
    }
  );
});

describe("send_receipts - who it goes to", () => {
  test("a donor with an address gets it under its own subject", async () => {
    await handle_don_receipt(don());

    expect(send_email_or_throw.mock.calls[0]![0]).toMatchObject({
      to: ["donor@test.com"],
      subject: "Tax receipt: Thank you for donating",
    });
  });

  test("staff get it when the donor's address never came", async () => {
    await handle_don_receipt({ ...don(), from_email: PLACEHOLDER_EMAIL });

    expect(send_email_or_throw.mock.calls[0]![0]).toMatchObject({
      to: ["inbox@staff.test"],
      subject: "[Test] Tax receipt: Thank you for donating",
    });
  });
});

describe("send_receipts - the mail the donor reads", () => {
  test("a fund gift's receipt prints its receipt id and the fund's grant wording", async () => {
    const db = test_db.current!.db;
    const rows = await db
      .insert(npos)
      .values(
        ["Alpha", "Beta"].map((name, i) => ({
          registration_number: `EIN-RENDER-${i}`,
          name,
          endow_designation: "Charity" as const,
          overview_pt: "[]",
          hq_country: "United States",
        }))
      )
      .returning();

    await handle_don_receipt({
      ...don(),
      to_id: "fund-1",
      to_name: "Climate Fund",
      to_type: "fund",
      to_members: rows.map((r) => String(r.id)),
    });

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const text = await render_text(send_email_or_throw.mock.calls[0]![0].node);
    expect(text).toContain(`Receipt ID: ${await tax_receipt_id(DON_ID)}`);
    // a fund is not a nonprofit: better giving grants among its members
    expect(text).toContain("Fund: Climate Fund");
    expect(text).not.toContain("Grant Beneficiary");
    expect(text).toContain(
      "then grants the donation among the fund's member nonprofits on your behalf."
    );
    expect(text).not.toContain("chosen nonprofit");
  });

  test("a tax receipt says the full amount is a charitable contribution", async () => {
    await handle_don_receipt(don());

    const text = await render_text(send_email_or_throw.mock.calls[0]![0].node);
    expect(text).toContain("qualifies as a charitable contribution");
  });

  test("a chariot summary makes no deductibility claim of its own", async () => {
    // the daf issues the donor's tax receipt for a grant
    await handle_don_receipt({ ...don(), via: "chariot" });

    const text = await render_text(send_email_or_throw.mock.calls[0]![0].node);
    expect(text).toContain("YOUR DONATION SUMMARY");
    expect(text).toContain("is a US 501(c)(3) tax-exempt nonprofit");
    expect(text).not.toContain("charitable contribution");
  });

  test.each([
    ["wire", "Donation by wire transfer"],
    ["ach", "Donation by ACH transfer"],
  ])(
    "a %s gift from an organization greets the full name instead of splitting on space",
    async (via, item_label) => {
      await handle_don_receipt({
        ...don(),
        via,
        from_name: "Example Foundation",
      });

      expect(send_email_or_throw).toHaveBeenCalledOnce();
      const text = await render_text(
        send_email_or_throw.mock.calls[0]![0].node
      );
      expect(text).toContain("Hi Example Foundation");
      expect(text).toContain(`Item: ${item_label}`);
    }
  );

  test("prints a full or partial Donor address without stray commas", async () => {
    await handle_don_receipt({
      ...don(),
      from_addr_street: "123 Main St, Apt 4",
      from_addr_city: "Austin",
      from_addr_state: "TX",
      from_addr_zip_code: "78701",
      from_addr_country: "United States",
    });

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const full_text = await render_text(
      send_email_or_throw.mock.calls[0]![0].node
    );
    expect(full_text).toContain(
      "Donor address: 123 Main St, Apt 4, Austin, TX, 78701, United States"
    );

    send_email_or_throw.mockClear();
    const partial_id = "don-partial-addr";
    await donation_put(test_db.current!.db as any, {
      ...don(),
      id: partial_id,
      from_addr_street: "123 Main St",
      from_addr_city: "",
      from_addr_state: "",
      from_addr_zip_code: "",
      from_addr_country: "United States",
    });
    const loaded = await donation_get(partial_id);
    await handle_don_receipt(loaded!);

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const partial_text = await render_text(
      send_email_or_throw.mock.calls[0]![0].node
    );
    expect(partial_text).toContain("Donor address: 123 Main St, United States");
  });

  test.each([
    ["absent", {}],
    [
      "blank or whitespace strings",
      {
        from_addr_street: "   ",
        from_addr_city: "",
        from_addr_state: " ",
        from_addr_zip_code: "",
        from_addr_country: "  ",
      },
    ],
  ])("omits Donor address when fields are %s", async (_label, addr) => {
    await handle_don_receipt({ ...don(), ...addr });

    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const text = await render_text(send_email_or_throw.mock.calls[0]![0].node);
    expect(text).not.toContain("Donor address");
  });

  test("preserves Donor address on a recurring renewal saved and reloaded from the database", async () => {
    const with_addr: IDonationSettled = {
      ...don(),
      frequency: "monthly",
      source: "partner-api",
      via: "card",
      from_addr_street: "123 Main St, Apt 4",
      from_addr_city: "Austin",
      from_addr_state: "TX",
      from_addr_zip_code: "78701",
      from_addr_country: "United States",
      settlement: {
        id: "sttl-1",
        date: "2026-10-03T00:00:00.000Z",
        currency: "USD",
        net: 97,
        fee: 3,
      },
    };

    const renewal = calc_donation_settle({
      kind: "rebill",
      order_id: with_addr.id,
      prior: with_addr,
      amount: with_addr.amount,
      subs_id: "sub-1",
      new_id: "don-renewal-1",
      settlement: {
        id: "sttl-2",
        date: "2026-11-03T00:00:00.000Z",
        currency: "USD",
        net: 97,
        fee: 3,
      },
    });
    if (renewal.op !== "put")
      throw new Error(`expected put, got ${renewal.op}`);

    await test_db.current!.db.insert(subscriptions).values({
      id: "sub-1",
      interval: "month",
      interval_count: 1,
      next_billing: "2026-12-03T00:00:00.000Z",
      amount: 100,
      amount_usd: 100,
      currency: "USD",
      product_id: "prod-1",
      to_npo_id: npo_id,
      to_name: "Freegan Food Foundation",
      platform: "stripe",
      status: "active",
      from_id: "donor@test.com",
      created_at: "2026-10-03T00:00:00.000Z",
      updated_at: "2026-10-03T00:00:00.000Z",
    });
    await donation_put(test_db.current!.db as any, renewal.row);
    const reloaded = await donation_get(renewal.row.id);
    expect(reloaded).toMatchObject({
      from_addr_street: "123 Main St, Apt 4",
      from_addr_city: "Austin",
      from_addr_state: "TX",
      from_addr_zip_code: "78701",
      from_addr_country: "United States",
    });

    await handle_don_receipt(reloaded!);
    expect(send_email_or_throw).toHaveBeenCalledOnce();
    const renewal_text = await render_text(
      send_email_or_throw.mock.calls[0]![0].node
    );
    expect(renewal_text).toContain(
      "Donor address: 123 Main St, Apt 4, Austin, TX, 78701, United States"
    );
  });

  test.each([
    ["", "Donor", "Valued Donor"],
    ["   ", "Donor", "Valued Donor"],
    ["  Example Foundation  ", "Example Foundation", "Example Foundation"],
  ])(
    "normalizes %j on a bank transfer receipt to greeting %j and donor line %j",
    async (from_name, greeting, donor_line) => {
      await handle_don_receipt({
        ...don(),
        via: "wire",
        from_name,
      });

      expect(send_email_or_throw).toHaveBeenCalledOnce();
      const text = await render_text(
        send_email_or_throw.mock.calls[0]![0].node
      );
      expect(text).toMatch(new RegExp(`^Hi ${greeting}$`, "m"));
      expect(text).toMatch(new RegExp(`^Donor: ${donor_line}$`, "m"));
    }
  );

  test.each([
    ["", "Donor", "Valued Donor"],
    ["   ", "Donor", "Valued Donor"],
    ["  Mary Ann Van Dyke", "Mary", "Mary Ann Van Dyke"],
  ])(
    "normalizes %j on a card receipt to greeting %j and donor line %j",
    async (from_name, greeting, donor_line) => {
      await handle_don_receipt({
        ...don(),
        via: "stripe:card",
        from_name,
      });

      expect(send_email_or_throw).toHaveBeenCalledOnce();
      const text = await render_text(
        send_email_or_throw.mock.calls[0]![0].node
      );
      expect(text).toMatch(new RegExp(`^Hi ${greeting}$`, "m"));
      expect(text).toMatch(new RegExp(`^Donor: ${donor_line}$`, "m"));
    }
  );
});

describe("handle_don_receipt - log hygiene", () => {
  test("logs receipt ids and amounts, and private/tribute ids, without donor PII", async () => {
    const db = test_db.current!.db;
    await db.insert(donation_tributes).values({
      donation_id: DON_ID,
      name: "Rose Alvarez",
      notif_fullname: "Mary Johnson",
      notif_email: "mary@tribute.org",
      notif_msg: "Thinking of Rose today",
    });
    const admin = await seed_user(db, "admin@nonprofit.org");
    await db
      .insert(user_npo_memberships)
      .values({ user_id: admin!.id, npo_id });

    send_email_or_throw
      .mockResolvedValueOnce({ id: "mail-receipt", response: "250 ok" })
      .mockResolvedValueOnce({ id: "mail-tip", response: "250 ok" })
      .mockResolvedValueOnce({ id: "mail-private", response: "250 ok" })
      .mockResolvedValueOnce({ id: "mail-tribute", response: "250 ok" });

    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await handle_don_receipt({
      ...don(),
      from_email: "ada@donor.org",
      from_name: "Ada Lovelace",
      from_addr_street: "742 Evergreen Terrace",
      from_addr_city: "Springfield",
      from_addr_state: "IL",
      from_addr_zip_code: "62704",
      from_addr_country: "United States",
      amount: { base: 100, tip: 5, fee_allowance: 3 },
      from_private_msg_to_npo: "Please put this toward winter coats",
    });

    expect(info.mock.calls).toEqual([
      [
        "sent receipt:",
        "mail-receipt",
        {
          donation_id: DON_ID,
          currency: "USD",
          amount: { value: 103, currency: "USD", value_usd: 103 },
          lines: [
            {
              kind: "beneficiary",
              currency: "USD",
              value: 100,
              value_usd: 100,
            },
            {
              kind: "fee",
              currency: "USD",
              value: 3,
              value_usd: 3,
            },
          ],
        },
      ],
      [
        "sent receipt:",
        "mail-tip",
        {
          donation_id: DON_ID,
          currency: "USD",
          amount: { value: 5, currency: "USD", value_usd: 5 },
          lines: [
            {
              kind: "beneficiary",
              currency: "USD",
              value: 5,
              value_usd: 5,
            },
          ],
        },
      ],
      ["sent private message to npo admins:", "mail-private", DON_ID],
      ["sent tribute notification:", "mail-tribute", DON_ID],
    ]);
  });

  test.each([
    {
      currency: "BTC",
      via: "crypto:btc",
      upusd: 0.0000202208,
      base: 0.00030002,
      quote: 1483,
      expected: 14.84,
    },
    {
      currency: "JPY",
      via: "stripe:card",
      upusd: 161.87489999,
      base: 5000,
      quote: 5000,
      expected: 30.89,
    },
  ])(
    "a hosted $currency receipt without a tip or cover prints the received value",
    async ({ currency, via, upusd, base, quote, expected }) => {
      const db = test_db.current!.db;
      const crypto = currency === "BTC";
      const amount = {
        gift: quote,
        gift_fee_cover: 0,
        contribution: 0,
        contribution_fee_cover: 0,
      };
      await seed_partner(db, {
        npo_id,
        donation_id: DON_ID,
        method: crypto ? "crypto" : "card",
        currency: crypto ? "USD" : currency,
        amount,
        arrival: crypto
          ? {
              coin: "BTC",
              coin_amount: "0.00030002",
              valued_by: "arrival_rate",
              repeat_of: null,
              amount: { ...amount, gift: 1484 },
            }
          : undefined,
      });
      await handle_don_receipt({
        ...don(),
        currency,
        via,
        upusd,
        source: "partner-api",
        amount: { base, tip: 0, fee_allowance: 0 },
      });
      expect(mailed().map((receipt) => receipt.amount)).toEqual([
        { value: base, currency, value_usd: expected },
      ]);
    }
  );

  test("the last satoshis go to the contribution when the donor covers no fee", async () => {
    const db = test_db.current!.db;
    const amount = {
      gift: 1000,
      gift_fee_cover: 0,
      contribution: 150,
      contribution_fee_cover: 0,
    };
    await seed_partner(db, {
      npo_id,
      donation_id: DON_ID,
      method: "crypto",
      amount,
      arrival: {
        coin: "BTC",
        coin_amount: "0.00023238",
        valued_by: "arrival_rate",
        repeat_of: null,
        amount,
      },
    });
    const upusd = 0.00023238 / 11.5;
    await handle_don_receipt({
      ...don(),
      currency: "BTC",
      via: "crypto:btc",
      source: "partner-api",
      upusd,
      amount: { base: 10 * upusd, tip: 1.5 * upusd, fee_allowance: 0 },
    });
    const [gift, tip] = mailed();
    expect(gift!.lines).toHaveLength(1);
    expect(gift!.amount).toEqual({
      currency: "BTC",
      value: 0.00020206,
      value_usd: 10,
    });
    expect(tip!.amount).toEqual({
      currency: "BTC",
      value: 0.00003032,
      value_usd: 1.5,
    });
  });

  test.each(["processor", "staff"])(
    "hosted Bitcoin receipts match checkout after %s settlement",
    async (settled_by) => {
      const db = test_db.current!.db;
      const amount = {
        gift: 988,
        gift_fee_cover: 10,
        contribution: 148,
        contribution_fee_cover: 2,
      };
      const base = 0.000199992543554007;
      const tip_coin = 0.000029958397212544;
      const fee_allowance = 0.000002429059233449;
      await db
        .update(donations)
        .set({
          currency: "BTC",
          via: "crypto:btc",
          source: "partner-api",
          upusd: 0.0000202425,
          amount_base: base,
          amount_tip: tip_coin,
          amount_fee_allowance: fee_allowance,
        })
        .where(eq(donations.id, DON_ID));
      await seed_partner(db, {
        npo_id,
        donation_id: DON_ID,
        method: "crypto",
        amount,
        arrival:
          settled_by === "staff"
            ? undefined
            : {
                coin: "BTC",
                coin_amount: "0.00023238",
                valued_by: "arrival_rate",
                repeat_of: null,
                amount,
              },
      });
      await handle_don_receipt({
        ...don(),
        currency: "BTC",
        via: "crypto:btc",
        source: "partner-api",
        upusd: 0.0000202425,
        amount: {
          base,
          tip: tip_coin,
          fee_allowance,
        },
      });
      const [gift, tip] = mailed();
      expect(gift!.lines.map((l) => [l.kind, l.amount])).toEqual([
        [
          "beneficiary",
          { value: 0.00019999, currency: "BTC", value_usd: 9.88 },
        ],
        ["fee", { value: 0.00000244, currency: "BTC", value_usd: 0.12 }],
      ]);
      expect(gift!.amount).toEqual({
        value: 0.00020243,
        currency: "BTC",
        value_usd: 10,
      });
      expect(tip!.amount).toEqual({
        value: 0.00002995,
        currency: "BTC",
        value_usd: 1.48,
      });
    }
  );

  test.each([
    [
      "short",
      {
        gift: 988,
        gift_fee_cover: 10,
        contribution: 148,
        contribution_fee_cover: 2,
      },
    ],
    [
      "over",
      {
        gift: 488,
        gift_fee_cover: 5,
        contribution: 73,
        contribution_fee_cover: 1,
      },
    ],
  ] as const)(
    "a hosted crypto gift arriving %s uses the settled $5.74 on its receipts",
    async (_, quoted) => {
      const db = test_db.current!.db;
      const arrived = {
        gift: 494,
        gift_fee_cover: 5,
        contribution: 74,
        contribution_fee_cover: 1,
      };
      await seed_partner(db, {
        npo_id,
        donation_id: DON_ID,
        method: "crypto",
        currency: "USD",
        amount: quoted,
        arrival: {
          coin: "BTC",
          coin_amount: "0.00011619",
          valued_by: "arrival_rate",
          repeat_of: null,
          amount: arrived,
        },
      });

      const coin = 0.00011619;
      const in_coin = (cents: number) => (cents * coin) / 574;
      await handle_don_receipt({
        ...don(),
        currency: "BTC",
        via: "crypto:btc",
        source: "partner-api",
        upusd: coin / 5.74,
        amount: {
          base: in_coin(494),
          tip: in_coin(74),
          fee_allowance: in_coin(6),
        },
      });

      const [gift, tip] = mailed();
      expect(gift!.lines.map((l) => [l.kind, l.amount])).toEqual([
        [
          "beneficiary",
          { value: 0.00009999, currency: "BTC", value_usd: 4.94 },
        ],
        ["fee", { value: 0.00000123, currency: "BTC", value_usd: 0.06 }],
      ]);
      expect(gift!.amount).toEqual({
        value: 0.00010122,
        currency: "BTC",
        value_usd: 5,
      });
      expect(tip!.amount).toEqual({
        value: 0.00001497,
        currency: "BTC",
        value_usd: 0.74,
      });
    }
  );

  test("a hosted site foreign-currency gift's receipt matches the usd cents in_usd sent the site", async () => {
    const db = test_db.current!.db;
    await seed_partner(db, {
      npo_id,
      donation_id: DON_ID,
      method: "card",
      currency: "JPY",
      amount: {
        gift: 1000,
        gift_fee_cover: 30,
        contribution: 150,
        contribution_fee_cover: 5,
      },
    });

    await db.insert(donation_tributes).values({
      donation_id: DON_ID,
      name: "Rose Alvarez",
      notif_email: "mary@tribute.org",
      notif_fullname: "Mary Johnson",
      notif_msg: "For Rose",
    });

    // checkout rounds the two fees separately ($0.20 and $0.03), leaving
    // $6.75 for the gift after the $1.01 contribution comes off the $7.99 total
    await handle_don_receipt({
      ...don(),
      currency: "JPY",
      source: "partner-api",
      upusd: 1 / 0.00674,
      amount: { base: 1000, tip: 150, fee_allowance: 35 },
      from_private_msg_to_npo: "For the shelter",
    });

    const [gift, tip, message, tribute] = mailed();
    expect(message!.amount).toEqual(gift!.lines[0]!.amount);
    expect(tribute!.amount).toEqual(gift!.lines[0]!.amount);
    expect(gift!.lines.map((l) => [l.kind, l.amount])).toEqual([
      ["beneficiary", { value: 1000, currency: "JPY", value_usd: 6.75 }],
      ["fee", { value: 35, currency: "JPY", value_usd: 0.23 }],
    ]);
    expect(gift!.amount).toEqual({
      value: 1035,
      currency: "JPY",
      value_usd: 6.98,
    });
    expect(tip!.amount).toEqual({
      value: 150,
      currency: "JPY",
      value_usd: 1.01,
    });
  });
});
