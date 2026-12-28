import { render } from "react-email";
import { beforeEach, expect, test, vi } from "vitest";
import type { IReg } from "@/reg/schema";

const send_email_or_throw = vi.hoisted(() =>
  vi.fn(async (_i: { node: any; to: string[]; subject: string }) => ({
    id: "email-1",
  }))
);
const reg_get = vi.hoisted(() => vi.fn());
vi.mock("$/email", () => ({ send_email_or_throw }));
vi.mock("$/env", () => ({ base_url: "http://x" }));
vi.mock("$/pg/queries/registration", () => ({ reg_get }));

const { handle_reg_doc_sent } = await import("./doc-sent");

const SENT = "2026-12-24T10:20:30.456Z";
const on_row = (o: Partial<IReg>) =>
  reg_get.mockResolvedValue({
    id: "reg-1",
    r_id: "ada@test.com",
    r_first_name: "Ada",
    o_name: "River Project",
    status: "02",
    w9_sent_at: SENT,
    fsa_released_at: SENT,
    ...o,
  });

beforeEach(() => {
  vi.clearAllMocks();
});

test.each([
  ["w9", "Your W-9 is ready to sign", "Grants can count as taxable income."],
  [
    "fsa",
    "Your fiscal sponsorship agreement is ready to sign",
    "This makes Better Giving your sponsor.",
  ],
] as const)(
  "sending the %s mails the applicant its link and why it is asked for",
  async (doc, s, reason) => {
    on_row({});
    await handle_reg_doc_sent({ id: "reg-1", doc, sent_at: SENT });

    const { node, subject, to } = send_email_or_throw.mock.calls[0]![0];
    expect({ subject, to }).toEqual({ subject: s, to: ["ada@test.com"] });
    const text = await render(node, { plainText: true });
    expect(text).toContain("http://x/register/reg-1/sign");
    expect(text).toContain(reason);
  }
);

test.each<[string, "w9" | "fsa", Partial<IReg>]>([
  ["was signed", "w9", { o_w9_doc_eid: "w9-doc" }],
  ["was signed", "fsa", { o_fsa_signed_doc_url: "/api/anvil-doc/a" }],
  ["was sent again", "w9", { w9_sent_at: "2026-12-24T11:00:00.000Z" }],
  ["was withdrawn", "fsa", { fsa_released_at: null }],
  ["belongs to a rejected application", "w9", { status: "04" }],
])("no mail for a document that %s (%s)", async (_, doc, o) => {
  on_row(o);
  await handle_reg_doc_sent({ id: "reg-1", doc, sent_at: SENT });
  expect(send_email_or_throw).not.toHaveBeenCalled();
});
