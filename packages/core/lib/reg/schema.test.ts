import { parse } from "valibot";
import { expect, it } from "vitest";
import type { IReg } from "./schema";
import {
  all_signed,
  open_docs,
  reg_update,
  sign_docs,
  signing_status,
} from "./schema";

const at = "2026-12-24T00:00:00.000Z";
const w9_signed = { w9_sent_at: at, o_w9_doc_eid: "w9" };
const fsa_signed = {
  fsa_released_at: at,
  o_fsa_signed_doc_url: "https://s/signed",
};
const reg = (o: Partial<IReg>): IReg => ({
  id: "reg-1",
  r_id: "applicant@example.com",
  status: "02",
  created_at: at,
  updated_at: at,
  ...o,
});

it.each([
  ["501c3", []],
  ["other", ["fsa"]],
  ["us-npo-no-irs-letter", ["fsa"]],
  ["us-model-c", ["w9", "fsa"]],
] as const)("%s signs %j", (o_type, docs) => {
  expect(sign_docs(reg({ o_type })).map((d) => d.doc)).toEqual(docs);
});

it.each<[string, Partial<IReg>, string[], string | undefined, boolean]>([
  ["nothing sent", {}, [], undefined, false],
  [
    "the agreement sent",
    { fsa_released_at: at },
    ["fsa"],
    "Waiting for signature",
    false,
  ],
  [
    "both sent",
    { w9_sent_at: at, fsa_released_at: at },
    ["w9", "fsa"],
    "Waiting for signature",
    false,
  ],
  // staff have a document left to send
  [
    "the W-9 signed and the agreement not sent",
    w9_signed,
    [],
    undefined,
    false,
  ],
  [
    "both signed",
    { ...w9_signed, ...fsa_signed },
    [],
    "Ready to approve",
    true,
  ],
])("a project with %s", (_, o, open, status, signed) => {
  const project = reg({ o_type: "us-model-c", ...o });
  expect(open_docs(project)).toEqual(open);
  expect(signing_status(project)).toBe(status);
  expect(all_signed(project)).toBe(signed);
});

it("nothing is open to sign outside review", () => {
  const rejected = reg({ o_type: "other", fsa_released_at: at, status: "04" });
  expect(open_docs(rejected)).toEqual([]);
});

it("an applicant's save can't set how the nonprofit is paid", () => {
  const sent = { update_type: "banking", payout_method: "manual_wire" };
  expect(parse(reg_update, sent)).toEqual({ update_type: "banking" });
});
