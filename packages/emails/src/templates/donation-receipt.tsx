import { ADDRESS, EIN, LEGAL_NAME } from "@better-giving/brand";
import { flat_colors } from "@better-giving/brand/flat";
import { type CSSProperties, Fragment, type ReactNode } from "react";
import { Text } from "react-email";
import { Code } from "../components/code";
import { Hr } from "../components/hr";
import { Link } from "../components/link";
import { Note } from "../components/note";
import { PublicLayout } from "../components/public-layout";
import { APP_NAME, HELP } from "../constants";
import { approx_usd, format_value } from "../helpers";
import type { IAmount, IDonation, IDonor } from "../types";

export interface IReceiptLine {
  name: string;
  amount: IAmount;
  /**
   * `fee`: the processing fee the donor chose to cover; labelled
   * "Covered processing fee", its `name` ignored
   */
  kind: "beneficiary" | "fee";
  /** this nonprofit's receipt message to the donor */
  msg?: string;
  /** the beneficiary's program the gift is for */
  program?: string;
}

export interface IData extends Omit<IDonation, "program_name"> {
  /** the sending environment's origin, no trailing slash; every app link is built on it */
  base_url: string;
  /** the gift's page on the nonprofit's own site; a private link, for the donor
   * only. without one, the gift's receipt links to its page on `base_url`; a
   * tip's receipt links to neither */
  gift_url?: string;
  /** how often the gift repeats; missing on a one-time gift and on a tip's
   * receipt. with `gift_url`, the receipt sends the donor to that page to see
   * or cancel the gift */
  repeats?: "weekly" | "monthly" | "yearly";
  is_recurring?: boolean;
  /** is donation to Better Giving directly (vs through NPO) */
  is_bg?: boolean;
  /** is a gift's tip: leaves out the employer matching paragraph, since the
   * donation page it links to shows only the gift */
  is_tip?: boolean;
  /** is donation to a fund, which Better Giving grants among its members */
  is_fund?: boolean;
  /** the shares of a stock gift, such as "10.5 shares of ACME Corporation
   * common stock (ACME)"; `amount` is what Better Giving sold them for */
  stock?: string;
  /** is a stock gift whose shares staff didn't record; `amount` is the sale
   * proceeds */
  is_securities?: boolean;
  /** the shares paid for a tip too: this receipt, the gift's or the tip's,
   * covers part of them, and `amount` is its part of the sale */
  is_part_of_sale?: boolean;
  /** is a gift from the donor's IRA, whose receipt makes no deduction claim */
  is_ira_qcd?: boolean;
  /** is a check the donor pledged, then mailed to us */
  is_check?: boolean;
  /** the day the shares, the IRA gift or the check reached us, in place of
   * `date` */
  received_on?: string;
  from: IDonor;
  /** tax receipt ID - if provided, shows as tax receipt */
  tax_receipt_id?: string;
  /** every part of what this receipt covers, `amount` their total. a gift's tip
   * is never on the gift's receipt: it is a donation to Better Giving, with a
   * receipt of its own */
  lines: IReceiptLine[];
}

interface IRow {
  label: string;
  value: ReactNode;
  /** first of its group: the space above it is what sets the group apart */
  opens?: boolean;
  /** `total` is the one line that stands out, `reference` is there to look up */
  kind?: "total" | "reference";
  /** what qualifies the value, on its own line under it */
  note?: string;
}

/** a fact as one line of text, not a `KeyValue`, by the owner's choice */
function Row({ label, value, opens, kind, note }: IRow) {
  const line = (
    <Text
      style={{
        margin: opens ? "20px 0 2px" : "2px 0",
        ...(kind && row_styles[kind]),
      }}
    >
      <strong>{label}</strong>: {value}
    </Text>
  );
  if (!note) return line;
  return (
    <>
      {line}
      <Note>{note}</Note>
    </>
  );
}

const row_styles = {
  total: { fontSize: 18, lineHeight: "28px", fontWeight: 600 },
  reference: {
    fontSize: 12,
    lineHeight: "20px",
    color: flat_colors.gray_11,
  },
} satisfies Record<NonNullable<IRow["kind"]>, CSSProperties>;

/** a non-usd amount's worth in dollars is gray, so it isn't read as the amount
 * given */
function Money(a: IAmount) {
  return (
    <>
      {format_value(a)} {a.currency}
      {a.currency !== "USD" && (
        <>
          {" "}
          <span
            style={{
              fontSize: 14,
              fontWeight: 400,
              color: flat_colors.gray_11,
              whiteSpace: "nowrap",
            }}
          >
            ({approx_usd(a)})
          </span>
        </>
      )}
    </>
  );
}

/** as the nonprofit typed it, line breaks included */
function Message({ children }: { children: string }) {
  return (
    <Text
      style={{
        marginTop: 4,
        overflowWrap: "anywhere",
        // for clients that don't know "anywhere"
        wordBreak: "break-word",
      }}
    >
      {children
        .trim()
        .split(/\r\n|\r|\n/)
        .map((line, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {line}
          </Fragment>
        ))}
    </Text>
  );
}

const item = (d: IData) => {
  if (d.stock) return d.is_part_of_sale ? `Part of ${d.stock}` : d.stock;
  if (d.is_ira_qcd) return "Donation from your IRA";
  if (d.is_check) return "Donation by check";
  if (d.bank_transfer) return `Donation by ${d.bank_transfer}`;
  return "Online donation";
};

function Jsx(d: IData) {
  const part = d.is_part_of_sale ? "this receipt's part of " : "";
  const beneficiaries = d.lines.filter((l) => l.kind === "beneficiary");
  // a gift to Better Giving itself is kept, not granted on
  const n_grants = d.is_bg ? 0 : beneficiaries.length;
  const about: IRow[] = beneficiaries.flatMap((l) => [
    ...(n_grants > 0
      ? [{ label: d.is_fund ? "Fund" : "Grant Beneficiary", value: l.name }]
      : []),
    ...(l.program ? [{ label: "Program", value: l.program }] : []),
  ]);
  about.push({
    label: "Item",
    value: item(d),
    note: d.is_ira_qcd
      ? "We received this gift from your IRA custodian on your behalf."
      : undefined,
  });
  if (d.is_securities) {
    about.push({
      label: "Gift type",
      value: `Securities (stock), sold — amount shown is ${part}the sale proceeds`,
    });
  }
  about.push(
    d.received_on
      ? {
          label: "Received on",
          value: d.received_on,
          note: d.is_check
            ? "If you mailed your check before this date, the IRS generally treats it as given on the day you mailed it. Keep your own record of the mailing date."
            : undefined,
        }
      : { label: "Transaction date", value: d.date }
  );
  return (
    <PublicLayout type="donation">
      <Text>Hi {d.from.first_name}</Text>
      <Text>
        We want to express our deepest gratitude for your generous{" "}
        {d.is_recurring && "recurring "}donation
        {d.is_bg
          ? "."
          : ` via ${APP_NAME} to ${d.to_name}${d.to_name.endsWith(".") ? "" : "."}`}{" "}
        Your support for {d.is_bg ? APP_NAME : "them"} plays a pivotal role in
        driving positive change within our global community.
      </Text>
      <Text>
        {d.tax_receipt_id && (
          <>
            Below, you'll find your official tax receipt, which you can use for
            your records when tax season rolls around.{" "}
          </>
        )}
        Don't forget,{" "}
        <Link href={HELP.personal_account_signin}>you can sign in</Link> to keep
        track of all your donations
        {d.tax_receipt_id && " and download further receipts"}, if you have
        created your free {APP_NAME} personal account.
      </Text>
      <Text>
        If you know of any other nonprofits that could benefit from our Better
        Giving services, just direct them to our{" "}
        <Link href={`${d.base_url}/register`}>registration page</Link> so they
        can sign up and start to collect donations.
      </Text>
      {!d.is_tip && (
        <Text>
          Many employers match their employees' charitable donations, but the
          match only happens if the employee files a short form with them. If
          yours has a matching program, everything that form asks for — our
          legal name, EIN and address, and this donation's details — is on your{" "}
          <Link href={d.gift_url ?? `${d.base_url}/donations/${d.id}`}>
            donation page
          </Link>
          .
        </Text>
      )}
      {d.gift_url && d.repeats && (
        <Text>
          To see or cancel your {d.repeats} gift, open your{" "}
          <Link href={d.gift_url}>gift page</Link>.
        </Text>
      )}
      <Text>
        Thank you once again for your incredible support. We look forward to
        continuing this journey of giving with you.
      </Text>
      <Text style={{ margin: 0 }}>Warm regards,</Text>
      <Text
        style={{
          margin: 0,
          marginBottom: 20,
          fontWeight: 600,
          color: flat_colors.primary,
        }}
      >
        The {APP_NAME} Team
      </Text>

      {d.lines.map(
        (l, i) =>
          l.msg && (
            <Fragment key={`${l.kind}-${i}`}>
              <Hr />
              <h2 style={{ fontSize: 14, marginBottom: 0 }}>
                A message from {l.name}
              </h2>
              <Message>{l.msg}</Message>
            </Fragment>
          )
      )}

      <Hr />
      <h2 style={{ fontSize: 16, marginTop: 20 }}>
        {d.tax_receipt_id ? "Your Tax Receipt" : "Your donation summary"}
      </h2>
      {/* who */}
      <Row label="Issued by" value={APP_NAME} />
      <Row label="Donor" value={d.from.full_name} />
      {d.from.address && <Row label="Donor address" value={d.from.address} />}

      {/* what, and when */}
      {about.map((r, i) => (
        <Row key={i} opens={i === 0} {...r} />
      ))}

      {/* how much: one amount is its own total */}
      {d.lines.length > 1 && (
        <>
          {d.lines.map((l, i) => (
            <Row
              key={i}
              opens={i === 0}
              label={
                l.kind === "fee"
                  ? "Covered processing fee"
                  : beneficiaries.length > 1
                    ? l.name
                    : "Donation"
              }
              value={<Money {...l.amount} />}
            />
          ))}
          <Hr style={{ margin: "4px 0" }} />
        </>
      )}
      <Row
        opens={d.lines.length === 1}
        kind="total"
        label={d.stock ? "Sale amount" : "Total"}
        value={<Money {...d.amount} />}
        note={
          d.stock
            ? `This is ${part}the amount we received when we sold the shares, not the value of your gift. IRS Publication 561 explains how to work out that value.`
            : undefined
        }
      />

      {d.tax_receipt_id && (
        <Row
          opens
          kind="reference"
          label="Receipt ID"
          value={<Code>{d.tax_receipt_id}</Code>}
        />
      )}
      <Row
        opens={!d.tax_receipt_id}
        kind="reference"
        label="Transaction ID"
        value={<Code>{d.id}</Code>}
      />

      <Text
        style={{
          marginTop: 20,
          fontSize: 12,
          color: flat_colors.gray_11,
          lineHeight: 1.4,
        }}
      >
        {LEGAL_NAME} ({APP_NAME}) is a US 501(c)(3) tax-exempt nonprofit with
        EIN {EIN}, {ADDRESS}.
        {d.tax_receipt_id &&
          (d.stock || d.is_securities || d.is_ira_qcd
            ? " No goods or services were provided to you in exchange for your gift."
            : " No goods or services were provided to you in exchange for your gift, so the full amount you paid qualifies as a charitable contribution for US tax purposes.")}
        {n_grants > 0 &&
          (d.is_fund
            ? ` ${APP_NAME} then grants the donation among the fund's member nonprofits on your behalf.`
            : ` ${APP_NAME} then grants the donation to the ${n_grants === 1 ? "chosen nonprofit" : "nonprofits listed above"} on your behalf.`)}
      </Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: `${data.tax_receipt_id ? "Tax receipt: " : ""}Thank you for donating`,
  };
};
