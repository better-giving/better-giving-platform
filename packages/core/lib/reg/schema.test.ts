import { flatten, parse, safeParse } from "valibot";
import { describe, expect, it } from "vitest";
import { npo_update, reg_number } from "../npo/schema";
import type { IReg } from "./schema";
import {
  all_signed,
  fsa_docs_fv,
  open_docs,
  reg_new,
  reg_start_fv,
  reg_update,
  sign_docs,
  signing_status,
} from "./schema";
import {
  type IWireDetails,
  type IWireRead,
  name_differs,
  wire_changes,
  wire_details,
  wire_legal_name,
  wire_read_of,
} from "./wire";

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

describe("bank details for a manual wire", () => {
  const abroad: IWireDetails = {
    account_holder: "Asha Foundation",
    bank_country: "Bangladesh",
    currency: "BDT",
    bank_name: "BRAC Bank",
    bank_code: "BRAKBDDH",
    account_number: "1501 2020 3344 5566",
    holder_address: "12 Lake Road, Dhaka",
  };
  const problems = (o: Partial<IWireDetails>) => {
    // one message a field, as the form shows it
    const r = safeParse(
      wire_details,
      { ...abroad, ...o },
      { abortPipeEarly: true }
    );
    return r.issues
      ? (flatten<typeof wire_details>(r.issues).nested ?? {})
      : {};
  };

  it("keeps the account number as typed, and the bank code bare and in capitals", () => {
    const typed = { ...abroad, bank_code: " brak-bddh " };
    expect(parse(wire_details, typed)).toEqual(abroad);
  });

  it("asks for every value, a blank one included", () => {
    const blank = Object.fromEntries(
      Object.keys(abroad).map((k) => [k, "  "])
    ) as unknown as IWireDetails;
    const r = problems({ ...blank, bank_country: "", currency: "" });
    expect(r).toEqual(
      Object.fromEntries(Object.keys(abroad).map((k) => [k, ["Required"]]))
    );
  });

  it.each([
    ["Bangladesh", "BRAKBDDH", undefined],
    ["Bangladesh", "BRAKBDDH123", undefined],
    ["Bangladesh", "BRAKBDDH1", "Enter the 8 or 11 characters"],
    ["Bangladesh", "021000021", "Enter the 8 or 11 characters"],
    ["United States", "021000021", undefined],
    ["Puerto Rico", "021502011", undefined],
    ["United States", "CHASUS33", "Enter the 9 digits"],
  ])("a bank in %s with the code %s: %s", (bank_country, bank_code, error) => {
    expect(problems({ bank_country, bank_code }).bank_code).toEqual(
      error && [error]
    );
  });

  const answer = { ...abroad, bank_country: "BD" };
  it("takes the country ai names by its code", () => {
    expect(wire_read_of(answer)).toEqual(abroad);
  });

  it.each([
    ["a country that is no country", { bank_country: "ZZ" }, "bank_country"],
    ["a currency that is none", { currency: "TAKA" }, "currency"],
    ["a code of the wrong length", { bank_code: "BRAKBD" }, "bank_code"],
    ["a blank", { bank_name: "  " }, "bank_name"],
  ] as const)("%s counts as not read", (_, o, key) => {
    expect(wire_read_of({ ...answer, ...o })?.[key]).toBeNull();
  });

  it("a document that names no account was not read", () => {
    expect(
      wire_read_of({
        ...answer,
        account_holder: null,
        account_number: null,
        bank_name: null,
      })
    ).toBeNull();
  });

  it("lists the read values an applicant changed, not the ones they filled in", () => {
    const read: IWireRead = { ...abroad, bank_code: null };
    const now = { ...abroad, holder_address: "14 Lake Road, Dhaka" };
    expect(wire_changes(read, now)).toEqual(["holder_address"]);
    expect(wire_changes(null, now)).toEqual([]);
  });

  const off = { name_sent: "Asha Foundation", name_matches: false };
  const ok = { ...off, name_matches: true };
  it.each([
    ["ai's no stands", off, "Rahim Uddin", "Asha Foundation", true],
    ["ai's yes stands", ok, "Asha Fdn.", "Asha Foundation", false],
    [
      "typed over with its own",
      off,
      "ASHA, Foundation",
      "Asha Foundation",
      false,
    ],
    ["renamed since ai compared", ok, "Asha Fdn.", "Asha Trust", true],
    ["no verdict", { name_sent: null, name_matches: null }, "X", "Asha", false],
    ["no legal name yet", off, "Rahim Uddin", undefined, false],
  ])("the holder's name, %s", (_, wire, holder, legal_name, differs) => {
    expect(name_differs(wire, holder, legal_name)).toBe(differs);
  });

  it("compares a project's account with the holder it chose, and with nothing until then", () => {
    const o = { o_type: "us-model-c", o_name: "River Cleanup" } as const;
    expect(wire_legal_name(reg(o))).toBeUndefined();
    const person = {
      o_payout_holder_type: "person",
      o_payout_holder_name: "Maria Lopez",
    } as const;
    expect(wire_legal_name(reg({ ...o, ...person }))).toBe("Maria Lopez");
    expect(wire_legal_name(reg({ ...o, o_type: "other" }))).toBe(
      "River Cleanup"
    );
  });
});

describe("international registration number agreement across application and organization", () => {
  const intl_start = (o_registration_number: string) => ({
    o_type: "other" as const,
    o_hq_country: "Kenya",
    o_registration_number,
  });

  const valid = [
    "1234567",
    " NGO-98765 ",
    "OP.218/051/20-123/4567",
    "12345 6789 RR0001",
    "E-1234 (M)",
    "NGO_123",
    "İST-123",
    "a".repeat(100),
  ];

  const invalid: [string, string][] = [
    ["", "Enter your registration number."],
    ["   ", "Enter your registration number."],
    ["---", "Include a letter or number"],
    ["ngo@98765", "Use only letters, numbers, spaces, and - / . ( ) _"],
    [
      "project:550e8400-e29b-41d4-a716-446655440000",
      "Use only letters, numbers, spaces, and - / . ( ) _",
    ],
    ["a".repeat(101), "Use 100 characters or fewer"],
    ["line1\nline2", "Use only letters, numbers, spaces, and - / . ( ) _"],
  ];

  it.each(valid)(
    "application intake and Manage -> Organization both accept %j with expected normalization",
    (value) => {
      const trimmed = value.trim();
      const lower = trimmed.toLowerCase();

      const start = safeParse(reg_start_fv, intl_start(value));
      expect(start.success).toBe(true);
      if (start.success) expect(start.output.o_registration_number).toBe(lower);

      const created = safeParse(reg_new, {
        r_id: "a@example.com",
        ...intl_start(value),
      });
      expect(created.success).toBe(true);
      if (created.success && created.output.o_type === "other") {
        expect(created.output.o_registration_number).toBe(lower);
      }

      const fsa = safeParse(fsa_docs_fv, {
        o_legal_entity_type: "Trust",
        o_registration_number: value,
      });
      expect(fsa.success).toBe(true);
      if (fsa.success) expect(fsa.output.o_registration_number).toBe(lower);

      const rn = safeParse(reg_number, value);
      expect(rn.success).toBe(true);
      if (rn.success) expect(rn.output).toBe(trimmed);

      const upd = safeParse(npo_update, { registration_number: value });
      expect(upd.success).toBe(true);
      if (upd.success) expect(upd.output.registration_number).toBe(trimmed);
    }
  );

  it.each(invalid)(
    "application intake and Manage -> Organization both reject %j",
    (value, expected_msg) => {
      const start = safeParse(reg_start_fv, intl_start(value));
      expect(start.success).toBe(false);
      if (!start.success) {
        expect(
          flatten<typeof reg_start_fv>(start.issues).nested
            ?.o_registration_number
        ).toEqual([expected_msg]);
      }

      expect(
        safeParse(reg_new, { r_id: "a@example.com", ...intl_start(value) })
          .success
      ).toBe(false);
      expect(safeParse(reg_number, value).success).toBe(false);
      expect(
        safeParse(npo_update, { registration_number: value }).success
      ).toBe(false);

      if (value.trim()) {
        expect(
          safeParse(fsa_docs_fv, {
            o_legal_entity_type: "Trust",
            o_registration_number: value,
          }).success
        ).toBe(false);
      }
    }
  );

  it("fsa_docs_fv allows blank or omitted o_registration_number", () => {
    expect(
      safeParse(fsa_docs_fv, {
        o_legal_entity_type: "Trust",
        o_registration_number: "   ",
      }).success
    ).toBe(true);
    expect(
      safeParse(fsa_docs_fv, { o_legal_entity_type: "Trust" }).success
    ).toBe(true);
  });

  it("reg_start_fv ignores invalid o_registration_number on U.S. types", () => {
    expect(
      safeParse(reg_start_fv, {
        o_type: "501c3",
        o_ein: "12-3456789",
        o_registration_number: "ngo@98765",
      }).success
    ).toBe(true);
  });
});
