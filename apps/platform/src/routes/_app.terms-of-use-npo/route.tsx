import { EMAILS } from "@better-giving/brand";
import type { PropsWithChildren } from "react";
import { href, Link } from "react-router";
import { metas } from "#/helpers/seo";
import { base_url } from "@/constants/env";
import { TERMS_RECOVERY_FROM, TERMS_ZONE, terms_date_label } from "@/terms";
import type { Route } from "./+types/route";

const EFFECTIVE = terms_date_label("2027-01-11");
const RECOVERY_FROM = terms_date_label(TERMS_RECOVERY_FROM);

const U = ({ children }: PropsWithChildren) => (
  <span className="underline">{children}</span>
);

export const headers: Route.HeadersFunction = () => ({
  "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
});

export const meta: Route.MetaFunction = () =>
  metas({
    url: `${base_url}${href("/terms-of-use-npo")}`,
    title: "Terms of use (NPO)",
  });
export default function TermsNonprofits() {
  return (
    <main className="page prose lg:prose-lg py-20">
      <i className="text-gray-11 text-right block">Effective {EFFECTIVE}</i>
      <h2 className="text-center">
        <span className="block">Better Giving</span>
        <span className="block">Nonprofit Organization</span>
        <span>Terms of Use</span>
      </h2>

      <p>
        These Terms of Use (the “<b>Terms</b>”) are a binding contract (“
        <b>Agreement</b>”) by and between you and Better Giving, Inc. (“
        <b>Better Giving</b>,” “<b>we</b>,” “<b>us</b>,” or “<b>our</b>”).
        Better Giving is a public charity recognized by the Internal Revenue
        Service (the “<b>IRS</b>”) under Section 501(c)(3) of the Internal
        Revenue Code (Federal Tax ID # 87-3758939). Better Giving provides and
        offers a charitable giving platform (the “<b>Platform</b>”) through
        which we accept and receive charitable contributions from donors (“
        <b>Donors</b>”) and make grants to qualified participating nonprofit
        organizations and fiscally sponsored individuals, unincorporated groups
        and companies (together, “<b>NPOs</b>”, “<b>you</b>” or “<b>your</b>”)
        to advance their charitable missions. The Platform enables Donors to
        make donations of fiat currency, cryptocurrencies and securities, and
        make grant recommendations to NPOs.
      </p>

      <p>
        In furtherance of its charitable mission, Better Giving (1) receives
        donations from Donors and makes follow-on grants to NPOs based upon
        Donor recommendations; (2) provides fiscal sponsorship services to
        qualifying NPOs, accepting donations and grants for their projects and
        making grants to them; and (3) maintains and manages a board designated
        endowment fund (or quasi-endowment) (hereinafter the “<b>Fund</b>”) to
        support NPOs with sustainable grant funding, at Better Giving’s sole
        discretion. Please read this Agreement carefully as these Terms explain
        our commitments to you and our requirements of you as an NPO.
      </p>

      <p>
        By using the Platform and/or registering your account, you acknowledge
        and represent that you are at least eighteen (18) years of age and have
        read, understand and agree to be bound by the Terms. If you are agreeing
        to these Terms on behalf of an organization or legal entity, you
        represent and warrant that you are authorized to agree to these Terms on
        that organization’s or entity’s behalf and bind them to these Terms (in
        which case, the references to “you” and “your” in these Terms, except
        for in this sentence, refer to that organization or entity). You further
        represent that you have the full authority to enter into and comply with
        the Terms of this Agreement and have obtained the required
        organizational approval to use the Platform. You further represent that
        your access and use of the Platform will fully comply with all
        applicable laws and regulations, as well as any and all internal
        policies, including but not limited to, gift acceptance, investment and
        fundraising policies. You agree that you will not access or use the
        Platform to conduct, execute, promote, or otherwise engage in any
        illegal activity.
      </p>

      <p>
        We may revise and update these Terms from time to time in our sole
        discretion. As set out in Section 9(d), a change takes effect seven (7)
        days after we post it, unless the posting states a later date. Earlier
        versions of these Terms remain available: the version effective from
        January 4, 2027 until {EFFECTIVE} at{" "}
        <Link to={href("/terms-of-use-npo-2027-01-04")}>
          Nonprofit Terms of Use (January 4, 2027)
        </Link>
        , the version effective from October 23, 2026 until January 4, 2027 at{" "}
        <Link to={href("/terms-of-use-npo-2026-10")}>
          Nonprofit Terms of Use (October 2026)
        </Link>
        , and the version effective from October 25, 2024 until October 23, 2026
        at{" "}
        <Link to={href("/terms-of-use-npo-2024")}>
          Nonprofit Terms of Use (October 2024)
        </Link>
        .
      </p>

      <p>
        Your continued use of the Platform after revised Terms take effect means
        that you accept and agree to the changes. You are expected to check this
        page from time to time so you are aware of any changes, as they are
        binding on you.
      </p>

      <p>
        The headings and subheadings are for reference only and do not limit the
        terms or application of the applicable section. Your trust is very
        important to us. If you have questions about this Agreement, please
        contact {EMAILS.hi}.
      </p>

      <ol type="1">
        <li>
          <h3>Our relationship with You</h3>
          <ol type="a">
            <li>
              We register vetted NPOs and provide information about them to
              Donors that are interested in donating assets to Better Giving and
              disburse grants to NPOs based on grant recommendations made by
              Donors.
            </li>
            <li>
              We accept unrestricted donations of fiat currency, securities,
              cryptocurrency and digital assets to make grants to NPOs. When
              Donors donate to Better Giving, they may recommend a specific
              qualified NPO to support with their donation to Better Giving.
              Donors may make a one-time donation or recurring donations to
              support your organization.{" "}
              <U>
                Better Giving retains the ultimate authority and discretion to
                approve and disburse any grants in accordance with this
                Agreement and any applicable laws and regulations.
              </U>
            </li>
            <li>
              {" "}
              As an NPO on the Platform, you have the ability to make investment
              recommendations for the donations contributed to Better Giving to
              support your organization. You may make recommendations from the
              following options, or any combination thereof.
              <ol type="1">
                <li>
                  <U>
                    <i>Immediate Grant (“Grant”)</i>
                  </U>
                  . Donations allocated for Grant are granted to the NPO at
                  least monthly, on a schedule set by Better Giving, once the
                  NPO’s balance reaches its payout minimum, at the discretion of
                  Better Giving. For fiscally sponsored individuals,
                  unincorporated groups and companies in the United States, this
                  schedule does not apply. Grants are made in installments
                  against an approved project budget, as the Fiscal Sponsorship
                  and Grant Agreement sets out.
                </li>
                <li>
                  <U>
                    <i>Money-Market (“Savings”)</i>
                  </U>
                  . Donations allocated to Savings are maintained in a
                  money-market account to accrue interest until the NPO makes a
                  grant request (“Withdrawal”) to Better Giving. Unless you make
                  a different recommendation, all donations are allocated to
                  Grant. Any Withdrawal requests are reviewed and processed on a
                  monthly basis.
                </li>
                <li>
                  <U>
                    <i>Sustainability Fund (“Investment”)</i>
                  </U>
                  . Donations allocated to Investment are maintained in the
                  Better Giving Sustainability Fund and are invested per Better
                  Giving’s Investment Policy. Assets in the Fund are
                  unrestricted contributions and per the Investment Policy both
                  principal and income are maintained in the Fund and are
                  available for expenditure by Better Giving. Although we view
                  contributions in the Fund as long-term investments with
                  principal remaining intact to support NPOs in furtherance of
                  our mission, we also believe in your right to organizational
                  autonomy and allow for Withdrawal at the discretion of Better
                  Giving. Any Withdrawal requests are reviewed and processed on
                  a monthly basis.
                </li>
              </ol>
            </li>
            <li>
              We facilitate the issuance of tax receipts showing the donation
              transaction between the Donor and Better Giving. Because Donors
              donate to Better Giving and not to you, you must not issue your
              own tax receipt for a donation made through the Platform (see
              Section 3(d)). It is the sole responsibility of the Donor to
              ensure that their contribution qualifies for tax relief, if tax
              relief is sought, as permitted by applicable tax law.
            </li>
          </ol>
        </li>
        <li>
          <h3>Grant Eligibility</h3>
          <ol type="a">
            <li>
              We take steps to confirm that each NPO meets the requirements
              below that apply to it.
              <ol type="1">
                <li>
                  <U>
                    <i>U.S. Charities</i>
                  </U>
                  . If you are legally registered in the United States and are
                  not a fiscally sponsored NPO, we take steps to confirm that
                  you are recognized by the Internal Revenue Service as exempt
                  from federal income tax under Internal Revenue Code 501(c)(3),
                  and have public charity status under section 509(a)(1) or
                  509(a)(2), and that such recognition is not currently revoked.
                </li>
                <li>
                  <U>
                    <i>Non-U.S. Charities</i>
                  </U>
                  . If you are legally registered outside of the United States,
                  we take steps to confirm that you are recognized as the
                  equivalent of the charitable organization by the relevant
                  regulatory and/or governmental agencies in your jurisdiction,
                  and that such recognition is not currently revoked. You may
                  receive grants only as a fiscally sponsored NPO.
                </li>
                <li>
                  <U>
                    <i>Fiscally Sponsored U.S. Nonprofit Corporations</i>
                  </U>
                  . If you are a nonprofit corporation organized in the United
                  States and do not hold IRS recognition under Section
                  501(c)(3), you may receive grants only as a fiscally sponsored
                  NPO. You must meet the eligibility requirements of the Fiscal
                  Sponsorship and Grant Agreement, including active status with
                  your State, and we take steps to confirm them.
                </li>
                <li>
                  <U>
                    <i>
                      Other Fiscally Sponsored Projects in the United States
                    </i>
                  </U>
                  . Individuals resident in the United States, unincorporated
                  groups based in the United States and companies organized in
                  the United States, carrying out a charitable project, may
                  receive grants only as fiscally sponsored NPOs under the
                  Fiscal Sponsorship and Grant Agreement, on the additional
                  conditions it sets out. Outside the United States, an
                  individual, unincorporated group or company is not eligible,
                  and only an organization registered as the equivalent of a
                  charitable organization in its own jurisdiction may apply.
                </li>
                <li>
                  <U>
                    <i>Fiscal Sponsorship and Grant Agreement</i>
                  </U>
                  . If you are a fiscally sponsored NPO of any kind, you are
                  required to enter into and comply with the terms and
                  conditions of the Fiscal Sponsorship and Grant Agreement,
                  which is incorporated by reference herein. If there is any
                  conflict between this Agreement and the Fiscal Sponsorship and
                  Grant Agreement, the Fiscal Sponsorship and Grant Agreement
                  shall control.
                </li>
                <li>
                  You must promptly update and notify us in case of any changes
                  to your status as an NPO, and/or if the Internal Revenue
                  Service or any state, local or national government agency
                  initiates an inquiry into your status. You agree to provide
                  any information that we may reasonably request related to your
                  status as an NPO in good standing. NPOs may be required to
                  submit information to us which allows us to validate their
                  continued eligibility to use the Platform. We reserve the
                  right to deny or revoke NPO status to any organization that
                  fails, in our sole discretion and determination, to meet these
                  standards.
                </li>
              </ol>
            </li>
            <li>
              To be eligible to receive grants from us you must provide us with
              information which includes, but is not limited to the following:
              <ol>
                <li>
                  Your organization’s current legal name (or d/b/a) and, if you
                  have one, an electronic version of your logo that meets our
                  technical requirements;
                </li>
                <li>
                  A written statement that describes your charitable purposes;
                </li>
                <li>
                  A valid form of personal identification. (Only for fiscally
                  sponsored NPOs registered outside the United States);
                </li>
                <li>
                  Your organization’s registration/organizing documents, and any
                  certificates and/or other official documents issued by any
                  regulatory/governmental agencies evidencing charitable status
                  in the jurisdiction in which you are organized. (Only for
                  fiscally sponsored NPOs registered outside the United States);
                </li>
                <li>
                  For fiscally sponsored U.S. nonprofit corporations: your filed
                  articles of incorporation, a current certificate of status
                  from your Secretary of State and your EIN confirmation letter;
                </li>
                <li>
                  For fiscally sponsored U.S. individuals, unincorporated groups
                  and companies: a signed IRS Form W-9, a budget for your
                  project, and a valid government-issued ID for each responsible
                  individual you list in your registration;
                </li>
                <li>
                  Bank account information for a current bank account held
                  solely in the name of your organization. If you are a fiscally
                  sponsored NPO, the account must be held solely in your own
                  legal name or, if you are an unincorporated group, in the name
                  of a responsible individual named in Attachment A to your
                  Fiscal Sponsorship and Grant Agreement;
                </li>
                <li>
                  If you add a bank account, a bank statement or bank
                  verification letter for that account;
                </li>
                <li>
                  If you are registered in the U.S., your organization’s
                  Employer Identification Number (EIN) or the relevant NPO
                  registration number for your jurisdiction. (Fiscally sponsored
                  U.S. individuals, unincorporated groups and companies: only if
                  you have one);
                </li>
                <li>
                  A signed copy of the Fiscal Sponsorship and Grant Agreement
                  (Only for fiscally sponsored NPOs);
                </li>
                <li>A valid, working email address; and</li>
                <li>
                  Completion of the Better Giving registration form and process.
                </li>
              </ol>
            </li>
            <li>
              You will be eligible to receive grants in accordance with this
              Agreement only after we have reviewed your submitted information
              and materials and approved you as an NPO.
            </li>
            <li>
              We reserve the right to request any additional information we may
              require to assess your eligibility as a qualified NPO, on an
              ongoing basis and at our sole discretion.
            </li>
          </ol>
        </li>
        <li>
          <h3>Your Obligations</h3>
          <ol type="a">
            <li>
              You hereby grant Better Giving a non-exclusive license to use your
              name and logo during the term of this Agreement. We acknowledge
              that you retain ownership of your trademarks, trade names and
              service marks and any associated goodwill.
            </li>
            <li>
              NPOs bear sole responsibility for complying with all laws, rules
              and regulations applicable to your activities under this Agreement
              and to your status as an NPO and, where it applies, as a public
              charity. You understand that you may have obligations to register
              under state charitable solicitation laws. You agree that we have
              no liability for your failure to register properly. You agree to
              bear all costs associated with your compliance with such
              requirements. You agree that, for purposes of state charitable
              solicitation laws or regulations, nothing in this Agreement is
              intended to cause Better Giving in any way to act as a
              professional fundraiser or fundraising counsel on your behalf.
            </li>
            <li>
              You hereby agree to promptly notify Better Giving in the event
              there is any change to your status as an NPO, or ability to carry
              out the charitable purposes for which you have received grant
              disbursements.
            </li>
            <li>
              Better Giving, as the recipient of every donation made through the
              Platform, issues the Donor’s tax receipt. You must not issue a tax
              receipt, or any written acknowledgment stating that a donation
              made through the Platform was a contribution to your organization,
              for any such donation. You may thank Donors for their support,
              provided you do not describe the donation as deductible as a gift
              to you.
            </li>
          </ol>
        </li>
        <li>
          <h3>Receiving Grants from Better Giving</h3>
          <ol type="a">
            <li>
              You acknowledge that we make no promise that you will receive any
              grants from us as a result of your status as an NPO.
            </li>
            <li>
              You understand that Donors make their donations to Better Giving
              and not to NPOs. Better Giving retains exclusive legal control
              over all donations received from Donors, and exercises sole
              discretion in making any and all grants to NPOs. We make grant
              distributions to qualified NPOs based upon recommendations made by
              Donors, and consequently any grants received in accordance with
              this Agreement will be received by you from Better Giving.
            </li>
            <li>
              Pursuant to our{" "}
              <Link to={href("/privacy-policy")}>Privacy Policy</Link>, we may
              disclose to you information about Donors, including name and
              contact information. You agree that we disclose this information
              to you only for the purpose of enabling you to thank Donors for
              their support and to provide a reasonable amount of information
              about your charitable work. You become the data controller of the
              Donor’s personal information that we provide to you for this
              limited purpose. You must not use the Donor’s personal information
              for any other purpose without the Donor’s further consent,
              including but not limited to for marketing purposes. You agree
              that you will obtain consent from Donors to use the information we
              provide to you for any purpose beyond what is contained in this
              clause.
            </li>
            <li>
              On an ongoing basis, all grant recommendations made by Donors are
              reviewed and approved by Better Giving. All grant disbursements we
              may make to you will be made by direct bank transfer. As a
              condition of receiving grants in accordance with the Agreement,
              you hereby represent and warrant that all bank account information
              provided to Better Giving pertains to bank account(s) held solely
              in the name of your NPO (for a fiscally sponsored NPO, its own
              legal name) or, for a fiscally sponsored unincorporated group, in
              the name of a responsible individual named in Attachment A to its
              Fiscal Sponsorship and Grant Agreement, and managed and maintained
              by duly authorized legal representatives in accordance with any
              and all applicable state, federal and national laws.
            </li>
            <li>
              All grant disbursements made by Better Giving to you may only be
              used for charitable purposes in accordance with any and all
              applicable local, state, federal or national laws. Such donations
              may not confer impermissible private benefit(s), and may also not
              be used to engage in, support, or promote hate, violence,
              terrorist activity, related training of any kind, money
              laundering, or other illegal activities, or be used for any
              impermissible political activities.
            </li>
            <li>
              In the event you lose your status as an NPO, cease your charitable
              operations or breach these Terms, Better Giving, in its sole
              discretion may select another NPO to receive any grants or use the
              donation(s) in any manner consistent with our charitable purpose.
            </li>
            <li>
              <b>Refunds and Chargebacks.</b> Better Giving may, in its sole
              discretion, refund a donation to a Donor, and a Donor’s bank or
              payment provider may reverse or charge back a Donor’s payment
              (each, a “<b>Reversed Donation</b>”). If Better Giving has already
              granted you any part of a Reversed Donation, including through a
              Withdrawal, you agree that Better Giving may recover the Recovery
              Amount by deducting it from any grant later payable to you, until
              it is recovered in full, or as Section 4(j) provides. The “
              <b>Recovery Amount</b>” is the part of the Reversed Donation
              granted to you, plus the card and other payment processing fees
              and the dispute fees Better Giving paid on that donation. It does
              not include any fee Better Giving keeps for itself, such as a
              Donor Fee. If only part of a donation is refunded or reversed, the
              Recovery Amount is the refunded or reversed fraction of the amount
              granted to you from that donation (for example, if a quarter of
              the donation is refunded, a quarter of that grant), plus the same
              fraction of its payment processing fees, plus any dispute fee in
              full (split in proportion to the amounts allocated to each NPO
              where the donation supported more than one NPO). Better Giving
              will notify you of each Recovery Amount when it is created or
              increases, identifying the donation and the date it was reversed,
              before deducting it.
            </li>
            <li>
              <b>Savings and Investment Balances.</b> If any part of a Reversed
              Donation has not yet been granted to you — because it is held in
              your Savings or Investment balance, or in a grant that has not yet
              been paid — Better Giving may take that part back from the
              balance, or cancel that grant, instead of treating it as a
              Recovery Amount. For Investment, Better Giving redeems units of
              the Fund equal in value to the part of that donation’s Investment
              allocation that is reversed and not yet granted to you, at the
              Fund’s unit value on the day of the reversal. If the balance is
              not enough to cover that part, for example because of a
              Withdrawal, Better Giving may instead treat the whole part, with
              its payment processing fees, as a Recovery Amount. Any dispute fee
              on the donation is a Recovery Amount in every case.
            </li>
            <li>
              <b>Disputed Payments.</b> If a Donor disputes a payment with the
              Donor’s bank or payment provider, the disputed part of the
              donation is a Reversed Donation from the day the dispute is
              opened, and Better Giving may deduct its Recovery Amount,
              including the dispute fee, from then on. When the dispute closes:
              <ol>
                <li>
                  if it is resolved in Better Giving’s favor, or the Donor
                  withdraws it, or it closes without the payment being reversed,
                  Better Giving will cancel that Recovery Amount, including the
                  dispute fee;
                </li>
                <li>
                  if it is resolved partly in Better Giving’s favor, the
                  Recovery Amount is reduced to the fraction of the donation the
                  Donor keeps, calculated as in Section 4(g) (including the
                  dispute fee in full), and the rest is cancelled; and
                </li>
                <li>
                  if the Donor keeps the whole disputed amount, the Recovery
                  Amount stands.
                </li>
              </ol>
              Any part of a cancelled Recovery Amount already deducted from you
              under Section 4(g) or 4(j), and any part of the disputed amount
              the Donor does not keep that was taken back from your Savings or
              Investment balance or from a grant cancelled under Section 4(h),
              will be added to your next grant or, if no grant is payable to you
              or this Agreement has ended, paid to you. If a dispute that closed
              in Better Giving’s favor is later reopened, appealed or reversed
              and the Donor keeps all or part of the payment, that part is again
              a Reversed Donation, and Better Giving may recover its Recovery
              Amount under this Section 4. The Donor Terms of Use treat disputed
              payments the same way.
            </li>
            <li>
              <b>Outstanding Recovery Amounts.</b> If the grants payable to you
              are not enough to cover a Recovery Amount, the rest stays owed and
              Better Giving may deduct it from later grants until it is
              recovered in full. Better Giving may waive any Recovery Amount in
              whole or in part at its discretion. Sections 4(g), 4(h) and 4(j),
              and Section 4(i) as it applies to Recovery Amounts, apply only to
              donations made on or after the later of (i) 12:00 a.m. Eastern
              Time ({TERMS_ZONE}) on{" "}
              {/* the recovery cut-off follows TERMS_RECOVERY_FROM, not the effective line */}
              {RECOVERY_FROM} and (ii) the date the October 2026 version of
              these Terms took effect under Section 9(d). A donation is “made”
              when the Donor’s payment is authorized or, for securities,
              cryptocurrency or other digital assets, when Better Giving
              receives the asset. The terms “Reversed Donation” and “Recovery
              Amount” defined in Section 4(g) apply throughout Section 4.
            </li>
            <li>
              <b>Fees:</b> Registering on the Platform is free. For fiscally
              sponsored NPOs, Better Giving’s fiscal sponsorship fee is 2.9% of
              each donation and grant received for the NPO’s sponsored fund, as
              set out in the Fiscal Sponsorship and Grant Agreement. The only
              fees and amounts that can apply to donations made to support you
              are those described in this Section 4(k) and any Recovery Amount
              under Sections 4(g) through 4(j), which can include the payment
              processing and dispute fees that a Reversed Donation cost Better
              Giving. There are no other fees or recurring charges for using the
              Platform or for fiscal sponsorship. Better Giving may offer
              optional paid services to fiscally sponsored NPOs, such as funder
              research and letters of inquiry, under separate terms that the NPO
              accepts before the service starts. The fiscal sponsorship fee
              covers administering the NPO’s fund and grants. Fees for these
              optional services are separate, are paid by the NPO from its own
              funds, and are never taken from donations or grants.
              <ol>
                <li>
                  <U>Donor Fees</U>. NPOs may elect to have Donor Fees set as
                  either (1) an optional donation to Better Giving at the
                  Donor’s sole discretion; or (2) a flat 1.5% fee on all
                  donations made.
                </li>
                <li>
                  <U>Better Giving Alliance Fees</U>: On occasion, Better Giving
                  provides special services including launching exclusive
                  campaigns with partner organizations. For these efforts,
                  Better Giving assesses a 2.9% flat fee on all donations made.
                </li>
                <li>
                  <U>External Bank Transfer Fees</U>. External fees are applied
                  by the transacting banks when funds are granted out from
                  Better Giving to your bank account. These could include just
                  the transaction costs, or, if required, currency exchange
                  costs.
                </li>
                <li>
                  <U>Payment Processing Fees</U>. Card, bank and other payment
                  processing fees charged on a donation are deducted from it
                  before it is allocated, unless the Donor chooses to cover
                  them.
                </li>
              </ol>
            </li>
          </ol>
        </li>
        <li>
          <h3>Warranties and Disclaimers.</h3>
          <ol type="a">
            <li>
              You represent and warrant to us that: (i) you are, and at all
              times during the term of this Agreement will remain, an eligible
              NPO as described in Section 2(a); (ii) you will utilize grants
              received from Better Giving solely in a manner that is consistent
              with such status; (iii) you will at all times be in compliance
              with all applicable laws, rules and regulations, including any
              requirements governing charitable status and solicitation of
              charitable donations in your jurisdiction; (iv) all information
              you have provided to us is true and accurate at all times; (v) you
              have the right to enter into this Agreement on behalf of your
              organization; (vi) you have the right to grant the licenses to
              Better Giving hereunder; and our use, as contemplated by this
              Agreement, of materials or rights licensed hereunder, will not
              infringe the intellectual property rights or similar rights of any
              third party; and (vii) you will at all times comply with the terms
              and conditions of this Agreement.
            </li>
            <li>
              You agree and acknowledge that all Donors who make grant
              recommendations to support you have not received and will not
              receive any goods or services of value in return for their
              Donation to Better Giving, except where such goods or services are
              disregarded in accordance with guidance provided by the Internal
              Revenue Service.
            </li>
            <li>
              Our failure to partially or fully exercise any right will not be
              considered a waiver of that right unless we so state in writing to
              you. The waiver of any breach shall not prevent a subsequent
              exercise of such right or be deemed a waiver of any subsequent
              breach of the same or any other term of this Agreement. Any
              remedies made available to us by the terms of this Agreement are
              cumulative and are without prejudice to any other remedies that
              may be available to us in law or equity.
            </li>
            <li>
              Executive Orders and Laws of many countries, including those of
              the United States, prohibit transactions with, and the provision
              of resources and support to, individuals and organizations
              associated with terrorism. You hereby represent and warrant that
              you are compliant with all applicable provisions of such Executive
              Orders and Laws, and that you have not provided, and will take all
              reasonable steps to ensure that you do not and will not knowingly
              provide, material support or resources to any individual or entity
              that commits, attempts to commit, advocates, facilitates, or
              participates in terrorist acts, or has committed, attempted to
              commit, facilitated, or participated in terrorist acts.
            </li>
            <li>
              You agree to indemnify, hold harmless, and, at our option, defend
              Better Giving and its directors, employees, licensees, agents and
              vendors from and against all claims, costs, losses, damages,
              expenses (including attorneys’ fees and court costs) and
              liabilities arising from your breach or alleged breach of any
              obligation, covenant, representation or warranty under this
              Agreement. If Better Giving requires you to provide defense of any
              matter for which indemnity is or may be due hereunder, Better
              Giving may participate in such defense by counsel of its choice at
              its own expense. You will not settle any claim for which indemnity
              is due hereunder unless such settlement completely and forever
              releases Better Giving and the other indemnified parties with
              respect to such claim, or unless Better Giving provides its prior
              written consent. Any settlement imposing or requiring Better
              Giving to take or refrain from taking any action will require the
              prior written consent of Better Giving.
            </li>
            <li>
              YOU ACKNOWLEDGE THAT THE PLATFORM AND OUR PERFORMANCE HEREUNDER
              ARE PROVIDED ON AN “AS IS” BASIS, AND WE DISCLAIM ALL
              REPRESENTATIONS AND WARRANTIES UNDER THIS AGREEMENT, WHETHER
              EXPRESS, IMPLIED OR STATUTORY, INCLUDING, WITHOUT LIMITATION, ANY
              WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE,
              TITLE, NON-INFRINGEMENT, QUIET ENJOYMENT, DATA ACCURACY OR SYSTEM
              INTEGRATION. NO WARRANTY IS MADE BY US ON THE BASIS OF TRADE
              USAGE, COURSE OF DEALING, OR COURSE OF PERFORMANCE. YOU
              ACKNOWLEDGE THAT WE MAKE NO REPRESENTATIONS OR WARRANTIES
              REGARDING THE PERFORMANCE, EFFICIENCY OR AVAILABILITY OF THE
              PLATFORM. NO REPRESENTATION OR WARRANTY IS MADE THAT OPERATION OF
              THE PLATFORM WILL BE UNINTERRUPTED OR ERROR-FREE, OR THAT THE
              PLATFORM WILL OPERATE AS EXPECTED OR WILL MEET YOUR PARTICULAR
              NEEDS OR PURPOSES. YOU ACKNOWLEDGE THAT WE MAKE NO REPRESENTATIONS
              OR WARRANTIES REGARDING ANY LEGAL REQUIREMENTS TO WHICH YOUR
              ORGANIZATION MAY BE SUBJECT, SUCH AS, BY WAY OF EXAMPLE, ANY
              REGISTRATION REQUIREMENTS RELATED TO CHARITABLE SOLICITATIONS; NOR
              DO WE MAKE ANY REPRESENTATIONS OR WARRANTIES REGARDING THE
              APPLICABILITY OF TAX LAWS TO YOUR ORGANIZATION OR TO ANY DONOR,
              SUCH AS, BY WAY OF EXAMPLE, ANY DONOR’S ABILITY TO OBTAIN TAX
              DEDUCTIONS OR OTHER TAX BENEFITS IN CONNECTION WITH DONATIONS MADE
              THROUGH THE PLATFORM. YOU ACKNOWLEDGE THAT WE MAKE NO
              REPRESENTATIONS OR WARRANTIES TO YOU THAT YOU WILL RECEIVE ANY
              MINIMUM AMOUNT OF DONATIONS OR ANY DONATIONS AT ALL UNDER THIS
              AGREEMENT.
            </li>
            <li>
              IN NO EVENT SHALL WE OR ANY OF OUR OFFICERS, DIRECTORS, EMPLOYEES,
              CONTRACTORS OR AFFILIATES BE LIABLE TO YOU FOR ANY INCIDENTAL,
              INDIRECT, SPECIAL, CONSEQUENTIAL OR PUNITIVE DAMAGES, REGARDLESS
              OF THE NATURE OF THE CLAIM, INCLUDING, WITHOUT LIMITATION, LOST
              REVENUES, COSTS OF DELAY, ANY FAILURE OF DELIVERY, BUSINESS
              INTERRUPTION, COSTS OF LOST OR DAMAGED DATA OR DOCUMENTATION OR
              LIABILITIES TO THIRD PARTIES ARISING FROM ANY SOURCE, NOR WILL WE
              BE RESPONSIBLE FOR ANY DAMAGE, LOSS, OR INJURY RESULTING FROM
              HACKING, TAMPERING, OR OTHER UNAUTHORIZED ACCESS OR USE OF THE
              PLATFORM OR THE INFORMATION CONTAINED WITHIN IT, EVEN IF WE HAVE
              BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGES. OUR CUMULATIVE
              LIABILITY TO YOU FOR ALL CLAIMS ARISING FROM OR RELATING TO THIS
              AGREEMENT, INCLUDING, WITHOUT LIMITATION, ANY CAUSE OF ACTION
              SOUNDING IN CONTRACT, TORT OR STRICT LIABILITY, SHALL NOT EXCEED
              THE AMOUNT YOU PAID TO US TO USE THE PLATFORM, OR $100, WHICHEVER
              IS GREATER. THAT LIMIT DOES NOT APPLY TO ANY AMOUNT BETTER GIVING
              OWES YOU UNDER THIS AGREEMENT, INCLUDING A GRANT, OR PART OF ONE,
              THAT BETTER GIVING DEDUCTED OR WITHHELD FROM YOU IN ERROR, AND ANY
              PART OF A CANCELLED RECOVERY AMOUNT TO BE ADDED TO YOUR NEXT GRANT
              OR PAID TO YOU UNDER SECTION 4(i). THE FOREGOING LIMITATIONS AND
              EXCLUSIONS OF LIABILITY ARE INTENDED TO APPLY WITHOUT REGARD TO
              WHETHER OTHER PROVISIONS OF THIS AGREEMENT HAVE BEEN BREACHED OR
              HAVE PROVEN INEFFECTIVE. IF YOU HAVE AUTHORIZED ANY THIRD PARTY TO
              ENTER THIS AGREEMENT ON YOUR BEHALF (e.g., AN ASSOCIATION OF
              NONPROFIT ORGANIZATIONS OR AGENT), OR TO PERFORM ON YOUR BEHALF
              (e.g., TO RECEIVE AND PROCESS ANY DONATIONS MADE TO YOU), YOU
              UNDERSTAND AND AGREE THAT YOU ARE RESPONSIBLE FOR THE ACTS AND
              OMISSIONS OF THAT THIRD PARTY, AND WE HAVE NO RESPONSIBILITY UNDER
              THIS AGREEMENT OR ANY LIABILITY TO YOU ARISING DIRECTLY OR
              INDIRECTLY FROM OR IN CONNECTION WITH THAT THIRD PARTY’S ACTS OR
              OMISSIONS. YOU ACKNOWLEDGE THAT THE PROVISIONS OF THIS PARAGRAPH
              AND THE PRECEDING PARAGRAPH FORM AN ESSENTIAL BASIS OF THE
              ARRANGEMENT BETWEEN YOU AND US, AND ABSENT THE DISCLAIMERS,
              LIMITATIONS AND EXCLUSIONS OF OUR LIABILITY SET FORTH ABOVE, THE
              TERMS OF THIS AGREEMENT WOULD BE SUBSTANTIALLY DIFFERENT.
            </li>
            <li>
              YOU ACKNOWLEDGE THAT ANY PAST PERFORMANCE OF BETTER GIVING’S
              SAVINGS AND SUSTAINABILITY FUND INVESTMENTS MAY NOT BE INDICATIVE
              OF FUTURE RESULTS. DIFFERENT TYPES OF INVESTMENTS MADE BY BETTER
              GIVING INVOLVE VARYING DEGREES OF RISK, AND THERE CAN BE NO
              ASSURANCE THAT THE FUTURE PERFORMANCE OF ANY SPECIFIC INVESTMENT
              OR INVESTMENT STRATEGY MADE REFERENCE TO IN OUR INVESTMENT POLICY
              WILL BE PROFITABLE OR EQUAL ANY CORRESPONDING HISTORICAL
              PERFORMANCE LEVEL(S).
            </li>
          </ol>
        </li>
        <li>
          <h3 className="inline">Taxes.</h3> Notwithstanding your status as an
          NPO, you will be solely responsible for any and all taxes, duties,
          levies, charges or assessments applicable or payable in connection
          with any and all charitable grants made to you pursuant to this
          Agreement.
        </li>
        <li>
          <h3 className="inline">No Professional Advice.</h3> All information
          provided by Better Giving and the Platform is for informational
          purposes only and should not be construed as professional advice.
          Before accepting these Terms and using the Platform, you should seek
          independent professional advice from an individual who is licensed and
          qualified in the area for which such advice would be appropriate. We
          do not offer any tax, accounting or legal advice. Please consider
          engaging the appropriate professional to address any questions you may
          have concerning the impact of utilizing the Platform and receiving
          charitable grants in accordance with these Terms.
        </li>
        <li>
          <h3>Term and Termination.</h3>
          <ol type="a">
            <li>
              This Agreement becomes effective when you have accepted it by
              following the instructions to register as an NPO on the Platform.
              Once in effect, this Agreement will continue until terminated by
              either you or us.
            </li>
            <li>
              This Agreement may be terminated at any time by either you or
              Better Giving, with or without cause, with notice provided by one
              party to the other.
            </li>
            <li>
              Upon termination, we will deactivate the donation function to your
              NPO on the Platform, as well as on any donation widgets, and
              Donors will no longer be able to donate to you. Better Giving
              will, subject to the terms and conditions of this Agreement, grant
              any donations made to you up until the date of termination.
            </li>
            <li>
              Once this Agreement is terminated, Better Giving will no longer
              disburse any grants to you from the Fund, as of the date of
              termination.
            </li>
            <li>
              Neither you nor Better Giving shall have any obligation to each
              other following the termination of this Agreement, except those
              obligations that survive this Agreement, as set forth in Section
              8(f).
            </li>
            <li>
              The obligations of Sections 3(b), 3(d), 4(c), 4(e), 4(g) through
              4(j) (in each case as limited by the effective-date provision in
              Section 4(j)), 5, 6, 7, 8 and 9 will survive the termination of
              this Agreement. Any Recovery Amount still owed at termination
              stays owed: Better Giving may deduct it from any grant made after
              termination.
            </li>
          </ol>
        </li>
        <li>
          <h3>Miscellaneous Terms and Conditions.</h3>
          <ol type="a">
            <li>
              This Agreement, together with any other documents incorporated
              herein by reference, constitutes the entire Agreement between us
              and supersedes all previous negotiations, understandings and
              agreements between us in relation to its subject matter.
            </li>
            <li>
              You acknowledge that nothing in this Agreement creates a
              partnership, joint venture, or employer-employee relationship, and
              neither party is acting as an agent of the other party. For
              purposes of clarity, neither party has any authority to make any
              commitments on behalf of the other party or to purport to bind the
              other party in any manner or to any extent.
            </li>
            <li>
              We may give notice pursuant to this Agreement by any means of
              contact you have provided us and notice will be effective when
              sent. If you fail to provide valid and current contact information
              as required, you waive your right to receive notices under this
              Agreement during the period of such failure.
            </li>
            <li>
              We may amend this Agreement at any time by posting amended terms.
              Unless such a posting expressly states a later effective date, all
              amended terms shall automatically be effective and legally binding
              upon you seven (7) days after having been posted. Your
              continuation as an NPO will constitute your complete consent and
              acceptance to all such amended terms. If you do not accept the
              amended terms you may terminate this Agreement as set forth in
              Section 8 of this Agreement. Apart from such posting by us, this
              Agreement may not otherwise be amended except in a written
              document (i) that expressly references this Agreement and/or any
              affected amended terms as posted by us and (ii) that is executed
              by both you and us.
            </li>
            <li>
              Should any provision of this Agreement be held by a court or other
              tribunal of competent jurisdiction to be void, illegal, invalid,
              inoperative, or unenforceable, the remaining provisions of this
              Agreement shall not be affected and shall continue in effect, and
              the invalid provision shall be deemed modified to the least degree
              necessary to remedy such invalidity.
            </li>
            <li>
              You may not assign this Agreement without our prior written
              consent; any attempted assignment in violation of the foregoing
              will be null and void. We may assign this Agreement to any third
              party without your consent. All the terms and provisions of this
              Agreement shall be binding upon, shall inure to the benefit of,
              and shall be enforceable by the respective successors and
              permitted assigns of you and us.
            </li>
            <li>
              Our failure to partially or fully exercise any right will not be
              considered a waiver of that right unless we so state in writing to
              you. The waiver of any breach shall not prevent a subsequent
              exercise of such right or be deemed a waiver of any subsequent
              breach of the same or any other term of this Agreement. Any
              remedies made available to us by the terms of this Agreement are
              cumulative and are without prejudice to any other remedies that
              may be available to us in law or equity.
            </li>
            <li>
              <U>Dispute Resolution</U>. Any dispute between you and Better
              Giving which cannot be resolved by negotiation shall be submitted
              to mediation or arbitration, under the rules of the American
              Arbitration Association (“<b>AAA</b>”) or any entity that you and
              we may subsequently agree upon in writing. Any arbitration award
              issued by the arbitrator shall be final, binding, and enforceable
              in any court of competent jurisdiction. Notwithstanding the
              foregoing, you acknowledge that unauthorized use of our
              proprietary materials, information or technology may cause
              irreparable harm to Better Giving for which monetary damages would
              be an inadequate remedy. Accordingly, we have the right, without
              the necessity of posting bond, to seek injunctive or other
              equitable relief from any court of competent jurisdiction to
              protect our rights in intellectual property or confidential
              information.
            </li>
            <li>
              <U>Governing Law.</U> This Agreement will be governed by and
              construed in accordance with the substantive laws of the State of
              Delaware without regard to conflicts of laws and all disputes
              arising under and relating to this Agreement shall be brought and
              resolved exclusively in the State of Delaware.
            </li>
          </ol>
        </li>
      </ol>
    </main>
  );
}
