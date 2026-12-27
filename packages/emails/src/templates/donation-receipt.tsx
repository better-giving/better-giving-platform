import { ADDRESS, EIN, LEGAL_NAME } from "@better-giving/brand";
import { flat_colors } from "@better-giving/brand/flat";
import type { CSSProperties } from "react";
import { Text } from "react-email";
import { Amount } from "../components/amount";
import { Code } from "../components/code";
import { SectionHeading } from "../components/heading";
import { Hr } from "../components/hr";
import { KeyValue, KeyValues } from "../components/key-value";
import { Link } from "../components/link";
import { Note } from "../components/note";
import { PublicLayout } from "../components/public-layout";
import { TitledMessage } from "../components/quoted-message";
import { SumLine } from "../components/sum-line";
import { TextColon } from "../components/text-colon";
import { UtcDate } from "../components/utc-date";
import { APP_NAME, HELP } from "../constants";
import type { IAmount, IDonation, IDonor } from "../types";

export interface IReceiptLine {
  name: string;
  amount: IAmount;
  /**
   * `tip`: the donor's tip to Better Giving.
   * `fee`: the processing fee the donor chose to cover; labelled
   * "Covered processing fee", its `name` ignored
   */
  kind: "beneficiary" | "tip" | "fee";
  /** this nonprofit's receipt message to the donor */
  msg?: string;
  /** the beneficiary's program the gift is for */
  program?: string;
}

export interface IData extends Omit<IDonation, "program_name"> {
  /** the sending environment's origin, no trailing slash; every app link is built on it */
  base_url: string;
  /** the gift's page on the nonprofit's own site; a private link, for the donor
   * only. without one, the receipt links to the gift's page on `base_url` */
  gift_url?: string;
  is_recurring?: boolean;
  /** is donation to Better Giving directly (vs through NPO) */
  is_bg?: boolean;
  /** is donation to a fund, which Better Giving grants among its members */
  is_fund?: boolean;
  /** the shares of a stock gift, such as "10.5 shares of ACME Corporation
   * common stock (ACME)"; `amount` is what Better Giving sold them for */
  stock?: string;
  /** is a stock gift whose shares staff didn't record; `amount` is the sale
   * proceeds */
  is_securities?: boolean;
  /** is a gift from the donor's IRA, whose receipt makes no deduction claim */
  is_ira_qcd?: boolean;
  /** the day the shares or the IRA gift reached us, in place of `date` */
  received_on?: string;
  from: IDonor;
  /** tax receipt ID - if provided, shows as tax receipt */
  tax_receipt_id?: string;
  /** every part of the gift under this one receipt; `amount` is their total */
  lines: IReceiptLine[];
}

/** wide enough for a long nonprofit name, with the figure still near it */
const SUM_WIDTH = 426;

interface ISubheading {
  children: string;
}

function Subheading({ children }: ISubheading) {
  return (
    <h3 style={{ fontSize: 14, fontWeight: 600, margin: "19px 0 3px" }}>
      {children}
    </h3>
  );
}

function Line({ kind, name, program, amount }: IReceiptLine) {
  return (
    <SumLine
      kind="name"
      label={kind === "fee" ? "Covered processing fee" : name}
      note={kind === "tip" ? "Tip" : undefined}
      detail={program && <Program name={program} />}
      value={<Amount {...amount} />}
      max_width={SUM_WIDTH}
    />
  );
}

interface IProgram {
  name: string;
}

/** under its nonprofit's name; a long one wraps under itself, not its label */
function Program({ name }: IProgram) {
  return (
    <table
      role="presentation"
      border={0}
      cellPadding={0}
      cellSpacing={0}
      style={{ marginTop: 2 }}
    >
      <tbody>
        <tr>
          <td
            style={{
              ...program_text,
              paddingRight: 8,
              color: flat_colors.gray_11,
            }}
          >
            Program
            <TextColon />
          </td>
          <td style={program_text}>{name}</td>
        </tr>
      </tbody>
    </table>
  );
}

const program_text: CSSProperties = {
  fontSize: 12,
  lineHeight: "16px",
  verticalAlign: "baseline",
};

const item = (d: IData) => {
  if (d.stock) return d.stock;
  if (d.is_ira_qcd) return "Donation from your IRA";
  if (d.bank_transfer) return `Donation by ${d.bank_transfer}`;
  return "Online donation";
};

function Jsx(d: IData) {
  const messages = d.lines.flatMap(({ name, msg }) =>
    msg ? [{ name, msg }] : []
  );
  const beneficiaries = d.lines.filter((l) => l.kind === "beneficiary");
  // tip before fee coverage, whatever order the lines arrive in
  const extras = [
    ...d.lines.filter((l) => l.kind === "tip"),
    ...d.lines.filter((l) => l.kind === "fee"),
  ];
  // a gift to Better Giving itself is kept, not granted on
  const n_grants = d.is_bg ? 0 : beneficiaries.length;
  return (
    <PublicLayout type="donation">
      <Text>Hi {d.from.first_name}</Text>
      <Text>
        We want to express our deepest gratitude for your generous{" "}
        {d.is_recurring && "recurring "}donation
        {d.is_bg ? "." : ` via ${APP_NAME} to ${d.to_name}.`} Your support for{" "}
        {d.is_bg ? APP_NAME : "them"} plays a pivotal role in driving positive
        change within our global community.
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
      <Text>
        Many employers match their employees' charitable donations, but the
        match only happens if the employee files a short form with them. If
        yours has a matching program, everything that form asks for — our legal
        name, EIN and address, and this donation's details — is on your{" "}
        <Link href={d.gift_url ?? `${d.base_url}/donations/${d.id}`}>
          donation page
        </Link>
        .
      </Text>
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

      <Hr />
      {messages.map((m, i) => (
        <TitledMessage
          key={i}
          title={`A message from ${m.name}`}
          under_rule={i === 0}
        >
          {m.msg}
        </TitledMessage>
      ))}

      <SectionHeading under_rule={messages.length === 0}>
        {d.tax_receipt_id ? "Your Tax Receipt" : "Your donation summary"}
      </SectionHeading>
      <KeyValues margin="0">
        <KeyValue label="Non-profit Organization" value={APP_NAME} />
        <KeyValue label="Full name" value={d.from.full_name} />
        {d.from.address && <KeyValue label="Address" value={d.from.address} />}
        <KeyValue
          label="Item"
          value={item(d)}
          note={
            d.is_ira_qcd
              ? "We received this gift from your IRA custodian on your behalf."
              : undefined
          }
        />
      </KeyValues>
      {n_grants > 0 && (
        <Subheading>
          {d.is_fund
            ? "Fund"
            : n_grants === 1
              ? "Grant Beneficiary"
              : "Grant Beneficiaries"}
        </Subheading>
      )}
      {beneficiaries.map((l, i) => (
        <Line key={i} {...l} />
      ))}
      {/* a sibling of the beneficiaries heading, so the rows below leave its outline scope */}
      <Subheading>Payment</Subheading>
      {d.is_securities && (
        <KeyValue
          label="Gift type"
          value="Securities (stock), sold"
          note="Amount shown is the sale proceeds"
        />
      )}
      {extras.map((l, i) => (
        <Line key={i} {...l} />
      ))}
      <SumLine
        kind="total"
        label={d.stock ? "Sale amount" : "Total"}
        value={<Amount {...d.amount} />}
        alone={extras.length === 0 && !d.is_securities}
        max_width={SUM_WIDTH}
      />
      {d.stock && (
        <div style={{ maxWidth: SUM_WIDTH }}>
          <Note>
            This is the amount we received when we sold the shares, not the
            value of your gift. IRS Publication 561 explains how to work out
            that value.
          </Note>
        </div>
      )}
      <KeyValues margin="19px 0 11px">
        {d.tax_receipt_id && (
          <KeyValue
            label="Receipt ID"
            value={<Code>{d.tax_receipt_id}</Code>}
          />
        )}
        <KeyValue label="Transaction ID" value={<Code>{d.id}</Code>} />
        {d.received_on ? (
          <KeyValue label="Received on" value={d.received_on} />
        ) : (
          <KeyValue
            label="Transaction date"
            value={<UtcDate>{d.date}</UtcDate>}
          />
        )}
      </KeyValues>

      <Text
        style={{
          marginTop: 10,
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
