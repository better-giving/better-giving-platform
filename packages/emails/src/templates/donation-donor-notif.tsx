import { Text } from "react-email";
import { Code } from "../components/code";
import { KeyValue, KeyValues } from "../components/key-value";
import { Link } from "../components/link";
import { PublicLayout } from "../components/public-layout";
import { APP_NAME } from "../constants";

export interface IData {
  /** the sending environment's origin, no trailing slash; every app link is built on it */
  base_url: string;
  donor_first_name: string;
  nonprofit_name: string;
  transaction_id: string;
  program_name?: string;
  is_guest?: boolean;
  is_recurring?: boolean;
}

function Jsx({
  donor_first_name,
  transaction_id,
  nonprofit_name,
  is_guest,
  is_recurring,
  program_name,
  base_url,
}: IData) {
  return (
    <PublicLayout>
      <Text>Hi {donor_first_name},</Text>

      <Text>
        Thank you for your {is_recurring && "recurring "}donation to{" "}
        {nonprofit_name} through Better Giving!
      </Text>
      <KeyValues>
        {program_name && <KeyValue label="Program" value={program_name} />}
        <KeyValue label="Reference ID" value={<Code>{transaction_id}</Code>} />
      </KeyValues>

      <Text>
        If you would like to receive a tax receipt, you can provide some
        additional information through your Better Giving account.
      </Text>

      <Text style={{ marginTop: 4 }}>
        {is_guest && (
          <>
            To get started,{" "}
            <Link href={`${base_url}/signup`}>create a {APP_NAME} account</Link>{" "}
            using this email address.{" "}
          </>
        )}
        Then visit your{" "}
        <Link href={`${base_url}/dashboard/donations`}>My Donations page</Link>{" "}
        to find your donation using the Reference ID above. From there, you can
        request a tax receipt by providing your donor information.
      </Text>

      <Text>Thank you again for your generosity!</Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: "Thank you for donating",
  };
};
