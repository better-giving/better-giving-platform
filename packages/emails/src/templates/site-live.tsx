import { Text } from "react-email";
import { Link } from "../components/link";
import { PublicLayout } from "../components/public-layout";
import { APP_NAME } from "../constants";

export interface IData {
  first_name: string;
  npo_name: string;
  /** the site's address, no scheme: lantern-street.better.giving */
  site_host: string;
  /** the address the reader signs in with on the site */
  email: string;
  /** the reader's own link to join the site, when they have not joined yet */
  join?: { url: string; /** ISO 8601 */ expires_at: string };
}

const ZONE = "America/Los_Angeles";

/** the moment a link stops, with its time: a date alone reads as the whole
 * day */
const moment_of = (iso: string) => {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: ZONE,
  });
  const time = d
    .toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: ZONE,
    })
    // newer runtimes put a narrow no-break space before AM and PM
    .replace(/\s/g, " ");
  // as the banking emails name it: "PST" or "PDT" reads as a code
  return `${day}, at ${time} Pacific Time`;
};

const item = { margin: "4px 0", lineHeight: "24px" } as const;

function Jsx({ first_name, npo_name, site_host, email, join }: IData) {
  const site = `https://${site_host}`;
  return (
    <PublicLayout
      reason={`You received this email because your organization's site is hosted by ${APP_NAME}.`}
    >
      <Text>Hi {first_name},</Text>
      <Text>
        The {APP_NAME} site for {npo_name} is live at{" "}
        <Link href={site} style={{ whiteSpace: "nowrap" }}>
          {site_host}
        </Link>
        .
      </Text>
      <Text style={{ marginBottom: 0, fontWeight: 600 }}>
        Where things live
      </Text>
      <ul style={{ marginTop: 4, paddingLeft: 20, fontSize: 14 }}>
        <li style={item}>
          <strong>On your site:</strong> your donation forms, fundraisers and
          your page. Share the address with your donors. You also manage your
          team there.
        </li>
        <li style={item}>
          <strong>On better.giving:</strong> payouts, bank details, savings,
          investments and referrals.
        </li>
        <li style={item}>
          <strong>Signing in:</strong> your team signs in on your site. They
          reach the better.giving pages from the site, or with “Sign in with
          your hosted site” on better.giving.
        </li>
      </ul>
      {join ? (
        <Text>
          <Link href={join.url}>Accept your invitation</Link> to sign in at{" "}
          {site_host} with {email}. The link is for you only and expires{" "}
          {moment_of(join.expires_at)}.
        </Text>
      ) : (
        <Text>
          <Link href={site}>Sign in at {site_host}</Link> with {email}.
        </Text>
      )}
      <Text>If something looks wrong, reply to this email.</Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => ({
  node: <Jsx {...data} />,
  subject: `${APP_NAME}: Your site is live`,
});
