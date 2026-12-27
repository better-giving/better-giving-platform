import { Text } from "react-email";
import { Amount } from "../components/amount";
import { Code } from "../components/code";
import { Hr } from "../components/hr";
import { KeyValue, KeyValues } from "../components/key-value";
import { Link } from "../components/link";
import { PlatformLayout } from "../components/platform-layout";
import { UtcDate } from "../components/utc-date";
import type { IDonation, IDonor } from "../types";

/**
 * internal heads-up: a donor says they filed a matching-gift claim.
 *
 * goes to us, never to the beneficiary nonprofit. Better Giving is the 501(c)(3)
 * on the donor's receipt, so an employer verifying the gift writes to us — the
 * nonprofit could not answer them and has nothing to do with the claim.
 *
 * self-reported and unverified by construction: employers verify with the
 * charity, they don't report back, so the donor is the only source. that is why
 * the body promises nothing about the employer's side and only says what to
 * expect on ours.
 */
export interface IData extends IDonation {
  /** the sending environment's origin, no trailing slash; every app link is built on it */
  base_url: string;
  from: IDonor;
  /** where the donor is reachable if the verification needs matching up */
  from_email: string;
  /** the donor's own input, echoed back — never treated as a known employer */
  employer_name?: string;
}

function Jsx(d: IData) {
  return (
    <PlatformLayout>
      <Text>
        {d.from.full_name} says they filed a matching-gift claim for this
        donation. Expect a verification request from{" "}
        {/* the button is on the universal panel, so a donor who never named an
            employer can file — the prose has to read without a name */}
        {d.employer_name || "their employer"} and answer it — we're the charity
        of record on the receipt, so it comes to us.
      </Text>

      <Hr />

      <KeyValues>
        <KeyValue label="Donation ID" value={<Code>{d.id}</Code>} />
        <KeyValue label="Donor" value={d.from.full_name} />
        <KeyValue label="Donor email" value={d.from_email} />
        {/* the donor's typed employer, unresolved — the claim is filed with them,
            but we hold nothing about whether they run a program at all */}
        <KeyValue
          label="Employer"
          value={d.employer_name || "Not given"}
          note={d.employer_name && "Entered by the donor"}
        />
        <KeyValue label="Beneficiary" value={d.to_name} />
        <KeyValue label="Donation date" value={<UtcDate>{d.date}</UtcDate>} />
        <KeyValue label="Amount" value={<Amount {...d.amount} />} />
        <KeyValue
          label="Donation page"
          value={
            <Link href={`${d.base_url}/donations/${d.id}`}>
              {`${d.base_url}/donations/${d.id}`}
            </Link>
          }
        />
      </KeyValues>
    </PlatformLayout>
  );
}

export const template = (data: IData) => ({
  node: <Jsx {...data} />,
  // names what happened, not an outcome — nothing here confirms a match will
  // ever be paid
  subject: `Match claim filed: ${data.employer_name || "employer not given"}`,
});
