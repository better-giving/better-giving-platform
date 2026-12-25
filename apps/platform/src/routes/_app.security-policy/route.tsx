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
        <em>Last updated: December 2026</em>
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
        We never sell, rent, or monetize user or donor data. Information is
        collected only for legitimate operational purposes—such as completing
        donations, providing statements, and maintaining member accounts.
      </p>

      <h2>Data Security</h2>

      <h3>Hosting &amp; Infrastructure</h3>
      <p>
        We run on secure, certified cloud infrastructure: the majority of our
        application is hosted on Vercel (SOC 2 Type II + ISO 27001) with
        built-in global redundancy, while our database is hosted on Amazon Web
        Services (AWS) with SOC 1/2/3, ISO 27001, and FedRAMP Moderate
        authorisations. All systems include geographic redundancy and strict
        physical/environmental controls.
      </p>

      <h3>Encryption</h3>
      <p>
        All data is <strong>encrypted in transit (TLS 1.2+)</strong> and{" "}
        <strong>encrypted at rest (AES-256)</strong>. No plaintext card or
        banking data ever passes through or is stored on {app_name} servers.
      </p>

      <h3>Access Controls</h3>
      <p>
        Staff access follows a{" "}
        <strong>least-privilege, role-based model</strong>. Multi-factor
        authentication (MFA) is required for all administrative accounts. Access
        reviews occur regularly and are logged.
      </p>

      <h3>Payment Security</h3>
      <p>
        {app_name} never stores or processes raw cardholder data. All donations
        are handled by <strong>Stripe</strong>, a{" "}
        <strong>PCI DSS Level 1–certified</strong> processor. We complete the
        required <strong>PCI Self-Assessment Questionnaire A</strong> each year
        and retain Stripe's Attestation of Compliance on file.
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
        Investment assets are custodied with regulated partners and protected by{" "}
        <strong>SIPC</strong> coverage where applicable.
      </p>

      <h3>Backups &amp; Continuity</h3>
      <p>
        Database snapshots are taken daily and stored in encrypted form across
        multiple AWS regions to protect against data loss or regional outages.
      </p>

      <h3>Incident Response</h3>
      <p>
        {app_name} maintains an <strong>incident-response plan</strong> that
        includes rapid containment, root-cause analysis, and timely notification
        to affected partners in accordance with applicable law.
      </p>

      <h2>Privacy &amp; Data Use</h2>
      <ul>
        <li>
          We collect only the minimum data necessary to provide services and
          meet reporting obligations.
        </li>
        <li>
          Donor and member information is used solely for the purpose for which
          it was provided.
        </li>
        <li>
          We do <strong>not</strong> sell or exchange personal data with third
          parties.
        </li>
        <li>
          Data access is logged, monitored, and reviewed for unusual activity.
        </li>
      </ul>
      <p>
        For details on how information is collected and used, see our{" "}
        <Link to={href("/privacy-policy")}>Privacy Policy</Link>.
      </p>

      <h2>Compliance &amp; Transparency</h2>
      <ul>
        <li>
          <strong>PCI DSS 4.0 (SAQ A)</strong> — maintained through Stripe
          integration.
        </li>
        <li>
          <strong>Annual financial review</strong> — published via Form 990.
        </li>
        <li>
          <strong>Candid Platinum transparency seal</strong> — active and
          publicly viewable.
        </li>
      </ul>
    </div>
  );
}
