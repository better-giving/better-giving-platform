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
}

const item = { margin: "4px 0", lineHeight: "24px" } as const;

function Jsx({ first_name, npo_name, site_host, email }: IData) {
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
      <Text>
        <Link href={site}>Sign in at {site_host}</Link> with {email}.
      </Text>
      <Text>If something looks wrong, reply to this email.</Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => ({
  node: <Jsx {...data} />,
  subject: `${APP_NAME}: Your site is live`,
});
