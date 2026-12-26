import { ExtLink } from "@better-giving/ui";
import { href, Link } from "react-router";
import { metas } from "#/helpers/seo";
import { app_name, base_url } from "@/constants/env";
import type { Route } from "./+types/route";

export const headers: Route.HeadersFunction = () => ({
  "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
});

export const meta: Route.MetaFunction = () =>
  metas({
    url: `${base_url}${href("/security-policy")}`,
    title: `Security policy - ${app_name}`,
  });

export default function SecurityPolicy() {
  return (
    <div className="page min-h-screen pb-6 prose pt-24">
      <h1 className="text-center">
        <strong>{app_name} Security Policy</strong>
      </h1>
      <p className="text-center">
        <em>Last updated: December 26, 2026</em>
      </p>
      <p>
        At {app_name}, safeguarding donor and member data is central to our
        mission. As a nonprofit ourselves, we treat every record with the same
        care we expect for our own. The trust of the communities we serve
        depends on it.
      </p>

      <h2>Our Commitment</h2>
      <p>
        {app_name} operates as a U.S. 501(c)(3) public charity with a Candid
        Platinum Seal of Transparency. We provide donation processing, savings,
        and investment services to fellow nonprofits and faith organizations,
        and we take data protection seriously at every layer of that work.
      </p>
      <p>
        We do not sell or rent donors' or users' personal data for money. If you
        accept analytics, advertising, or tracking cookies, the companies that
        provide them may collect information about your visit and what you do on
        our pages, including our donation pages, and may receive details you
        enter, such as your name and email address. Some of these tools can
        record how you use a page. You can decline them when our cookie notice
        appears. Our chat and payment providers run on our pages whether or not
        you accept these cookies, so that you can contact us and give.
      </p>
      <p>
        The information we collect is used for purposes that include completing
        donations, providing statements, maintaining member accounts, and
        meeting reporting obligations.
      </p>

      <h2>Data Security</h2>

      <h3>Hosting &amp; Infrastructure</h3>
      <p>
        Our application runs on Cloudflare's global network. Cloudflare holds
        ISO 27001 certification and a SOC 2 Type II report. Our database is
        managed by Neon and hosted on Amazon Web Services (AWS) in the United
        States, with its storage spread across several data centers in one AWS
        region.
      </p>

      <h3>Encryption</h3>
      <p>
        Connections to better.giving and to our database are{" "}
        <strong>encrypted in transit (TLS 1.2+)</strong>. Our database and file
        storage are <strong>encrypted at rest (AES-256)</strong>.
      </p>

      <h3>Access Controls</h3>
      <p>
        Access is <strong>role-based</strong>. Only accounts with a staff role
        can open our staff tools, and only users linked to a nonprofit's account
        and our staff can open its dashboard.
      </p>

      <h3>Payment Security</h3>
      <p>
        On our donation form, card and bank payments, Apple Pay, and Google Pay
        are handled by <strong>Stripe</strong>, a{" "}
        <ExtLink
          href="https://docs.stripe.com/security"
          className="link underline"
        >
          PCI DSS Level 1-certified
        </ExtLink>{" "}
        processor. Donors enter their card details directly with Stripe, so full
        card numbers never reach {app_name} servers.
      </p>
      <p>
        The form also takes PayPal and Venmo through <strong>PayPal</strong>,
        grants from donor-advised funds through <strong>Chariot</strong>, and
        most cryptocurrency through <strong>NOWPayments</strong>. Gifts of stock
        and gifts from an IRA come to {app_name} from the donor's broker or IRA
        custodian, not through a payment processor.
      </p>

      <h3 id="savings">Savings &amp; Investment Custody</h3>
      <p>
        {app_name} is not a bank. Savings are placed at{" "}
        <strong>JPMorgan Chase Bank, N.A., Member FDIC</strong>. FDIC insurance
        covers only the failure of that bank, up to $250,000 in total for all of{" "}
        {app_name}'s money there, if certain conditions are met. The
        Sustainability Fund is not a deposit, is not FDIC-insured and may lose
        value.
      </p>
      <p>
        Almost all investment assets are held at a brokerage firm that is a
        member of <strong>SIPC</strong>. SIPC coverage has limits and doesn't
        protect against a loss in market value.
      </p>

      <h3>Backups &amp; Continuity</h3>
      <p>
        Database snapshots are taken daily and kept for 14 days to protect
        against data loss.
      </p>

      <h3>Incident Response</h3>
      <p>
        If a security incident affects personal data we hold, we will notify the
        people affected, and any nonprofit whose donors' or members' data is
        affected, as applicable law requires.
      </p>

      <h2>Privacy &amp; Data Use</h2>
      <p>
        For details on how information is collected and used, see our{" "}
        <Link to={href("/privacy-policy")}>Privacy Policy</Link>.
      </p>

      <h2>Compliance &amp; Transparency</h2>
      <ul>
        <li>
          <strong>Annual Form 990</strong>: filed with the IRS and open to the
          public.
        </li>
        <li>
          <strong>Candid Platinum transparency seal</strong>: active and
          publicly viewable.
        </li>
      </ul>
    </div>
  );
}
