import { describe, expect, test } from "vitest";
import {
  derive_bank_amounts,
  format_iso_day,
  local_today_iso,
  resolved_bank_fields,
  validate_bank_step,
  validate_donor_step,
} from "./bank-amounts";
import type { IFormValues } from "./types";

const base_wire: IFormValues = {
  from: "wire",
  npo: { id: 1, name: "Freegan Food Foundation" },
  donor_name: "",
  donor_email: "",
  net: "995.75",
  gross: "",
  gross_manual: false,
  incoming_fee: "3.99",
  received_on: "2026-11-30",
  receipt_to: "",
  reference: "TRANSFER-401",
  for_donation_id: "",
  pledge_id: "",
  stock_name: "",
  stock_ticker: "",
  stock_shares: "",
};

describe("derive_bank_amounts", () => {
  test("auto-fills gross from posted deposit + incoming fee with zero intermediary", () => {
    const d = derive_bank_amounts({
      net: "123.45",
      incoming_fee: "0.00",
      gross: "",
      gross_manual: false,
    });
    expect(d).toEqual({
      net_cents: 12345,
      incoming_cents: 0,
      auto_gross_cents: 12345,
      gross_cents: 12345,
      intermediary_cents: 0,
      shortage_cents: null,
      balanced: true,
    });
  });

  test("derives intermediary deduction automatically when gross is edited higher", () => {
    const d = derive_bank_amounts({
      net: "995.75",
      incoming_fee: "3.99",
      gross: "1000.00",
      gross_manual: true,
    });
    expect(d).toEqual({
      net_cents: 99575,
      incoming_cents: 399,
      auto_gross_cents: 99974,
      gross_cents: 100000,
      intermediary_cents: 26,
      shortage_cents: null,
      balanced: true,
    });
    expect(
      resolved_bank_fields({
        ...base_wire,
        gross: "1000.00",
        gross_manual: true,
      })
    ).toEqual({
      net: "995.75",
      incoming_fee: "3.99",
      gross: "1000.00",
      intermediary_fee: "0.26",
    });
  });

  test("reports shortage and no intermediary when gross is lower than posted + incoming", () => {
    const d = derive_bank_amounts({
      net: "1005.75",
      incoming_fee: "3.99",
      gross: "1000.00",
      gross_manual: true,
    });
    expect(d).toEqual({
      net_cents: 100575,
      incoming_cents: 399,
      auto_gross_cents: 100974,
      gross_cents: 100000,
      intermediary_cents: null,
      shortage_cents: 974,
      balanced: false,
    });
  });
});

describe("validate_bank_step — progressive error disclosure and field attribution", () => {
  test("empty required fields report only missing prompts", () => {
    const errs = validate_bank_step(
      {
        ...base_wire,
        npo: undefined,
        received_on: "",
        reference: "",
        net: "",
        incoming_fee: "",
      },
      { today_iso: "2026-12-17", last_edited_amount: "net" }
    );
    expect(errs).toEqual({
      npo: "Select a nonprofit.",
      received_on: "Enter the date the bank received the gift.",
      reference: "Enter the bank transfer reference.",
      net: "Enter the posted deposit.",
      incoming_fee: "Enter the incoming bank fee. Enter 0.00 if none.",
    });
  });

  test("filled future date reports only what is invalid, while today is accepted and impossible dates fail", () => {
    expect(
      validate_bank_step(
        { ...base_wire, received_on: "2026-12-17" },
        { today_iso: "2026-12-17", last_edited_amount: "net" }
      )
    ).toEqual({});

    expect(
      validate_bank_step(
        { ...base_wire, received_on: "2026-12-18" },
        { today_iso: "2026-12-17", last_edited_amount: "net" }
      )
    ).toEqual({
      received_on: "Date can't be later than today.",
    });

    expect(
      validate_bank_step(
        { ...base_wire, received_on: "2026-02-30" },
        { today_iso: "2026-12-17", last_edited_amount: "net" }
      )
    ).toEqual({
      received_on: "Enter a valid date.",
    });
  });

  test("rejects invalid amount strings, accepts explicit zero incoming fee, and suppresses shortage errors until inputs parse", () => {
    expect(
      validate_bank_step(
        {
          ...base_wire,
          net: "0.00",
          incoming_fee: "-1",
          gross: "",
          gross_manual: true,
        },
        { today_iso: "2026-12-17", last_edited_amount: "gross" }
      )
    ).toEqual({
      net: "Enter an amount greater than $0.00.",
      incoming_fee: "Enter a valid fee in USD.",
      gross: "Enter the gross gift.",
    });

    expect(
      validate_bank_step(
        {
          ...base_wire,
          net: "12.345",
          incoming_fee: "0",
          gross: "0",
          gross_manual: true,
        },
        { today_iso: "2026-12-17", last_edited_amount: "gross" }
      )
    ).toEqual({
      net: "Enter a valid amount in USD.",
      gross: "Enter an amount greater than $0.00.",
    });

    // Zero incoming fee is explicitly valid
    expect(
      validate_bank_step(
        { ...base_wire, net: "100", incoming_fee: "0", gross_manual: false },
        { today_iso: "2026-12-17", last_edited_amount: "net" }
      )
    ).toEqual({});
  });

  test("balance shortage attaches only to the field that caused it", () => {
    const bad = {
      ...base_wire,
      net: "1005.75",
      incoming_fee: "3.99",
      gross: "1000.00",
      gross_manual: true,
    };

    expect(
      validate_bank_step(bad, {
        today_iso: "2026-12-17",
        last_edited_amount: "gross",
      })
    ).toEqual({
      gross:
        "Gross gift can't be less than Posted deposit plus Incoming bank fee ($1,009.74).",
    });

    expect(
      validate_bank_step(bad, {
        today_iso: "2026-12-17",
        last_edited_amount: "net",
      })
    ).toEqual({
      net: "Posted deposit plus Incoming bank fee ($1,009.74) can't exceed Gross gift ($1,000.00).",
    });

    expect(
      validate_bank_step(bad, {
        today_iso: "2026-12-17",
        last_edited_amount: "incoming_fee",
      })
    ).toEqual({
      incoming_fee:
        "Incoming bank fee plus Posted deposit ($1,009.74) can't exceed Gross gift ($1,000.00).",
    });
  });
});

describe("validate_donor_step — receipt choice and conditional donor rules", () => {
  test("requires an explicit receipt choice", () => {
    expect(validate_donor_step(base_wire)).toEqual({
      receipt_to: "Choose whether to send the donor a tax receipt.",
    });
  });

  test("requires donor name and non-house email when sending a tax receipt", () => {
    expect(validate_donor_step({ ...base_wire, receipt_to: "donor" })).toEqual({
      donor_name: "Enter the donor's name.",
      donor_email: "Enter the donor's email.",
    });

    expect(
      validate_donor_step({
        ...base_wire,
        receipt_to: "donor",
        donor_name: "Example Foundation",
        donor_email: "not-an-email",
      })
    ).toEqual({
      donor_email: "Enter a valid email.",
    });

    expect(
      validate_donor_step({
        ...base_wire,
        receipt_to: "donor",
        donor_name: "Example Foundation",
        donor_email: "  SETTLEMENT@BETTER.GIVING  ",
      })
    ).toEqual({
      donor_email: "Enter the donor's own email to send a tax receipt.",
    });

    expect(
      validate_donor_step({
        ...base_wire,
        receipt_to: "donor",
        donor_name: "Anonymous",
        donor_email: "donor@example.org",
      })
    ).toEqual({
      donor_name: "Enter the donor's own name to send a tax receipt.",
    });
  });

  test("formats calendar days without UTC drift and reads local today", () => {
    expect(format_iso_day("2026-11-30")).toBe("Nov 30, 2026");
    expect(format_iso_day("2026-02-30")).toBe("2026-02-30");
    expect(local_today_iso(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  test("allows empty donor fields when no tax receipt is sent, but rejects malformed email", () => {
    expect(validate_donor_step({ ...base_wire, receipt_to: "none" })).toEqual(
      {}
    );

    expect(
      validate_donor_step({
        ...base_wire,
        receipt_to: "none",
        donor_email: "bad",
      })
    ).toEqual({
      donor_email: "Enter a valid email.",
    });
  });
});
