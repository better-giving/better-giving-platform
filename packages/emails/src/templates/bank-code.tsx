import { flat_colors } from "@better-giving/brand/flat";
import { Text } from "react-email";
import { PublicLayout } from "../components/public-layout";
import { APP_NAME } from "../constants";

export interface IData {
  /** the 6 digits, shown once */
  code: string;
  /** must quote the same ttl the code is issued with */
  expires_in: string;
}

function Jsx({ code, expires_in }: IData) {
  return (
    <PublicLayout>
      <Text>Hello,</Text>
      <Text>
        Use this code to add or change a bank account for your nonprofit on{" "}
        {APP_NAME}:
      </Text>
      <Text
        style={{
          textAlign: "center",
          fontSize: 32,
          fontWeight: 700,
          letterSpacing: "0.3em",
          color: flat_colors.gray_12,
          margin: "24px 0",
        }}
      >
        {code}
      </Text>
      <Text>
        It expires in {expires_in} and works for one change. If it stops
        working, ask for a new one.
      </Text>
      <Text>
        If you didn't ask for this, someone else may be using your site's
        sign-in. Do not share the code, and ask a teammate to check the site's
        Members.
      </Text>
    </PublicLayout>
  );
}

export const template = (data: IData) => {
  return {
    node: <Jsx {...data} />,
    subject: `Your ${APP_NAME} bank account code`,
  };
};
