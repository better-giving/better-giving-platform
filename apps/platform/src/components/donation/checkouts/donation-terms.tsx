import { ExtLink } from "@better-giving/ui";
import { DEDUCTIBILITY_STATEMENT } from "@/constants/common";
import { app_name } from "@/constants/env";
import { PRIVACY_POLICY, TERMS_OF_USE_DONOR } from "@/constants/urls";
import { BG_RECIPIENT_ID, type DonationRecipient } from "../types";

interface Props {
  classes?: string;
  recipient: DonationRecipient;
}
export function DonationTerms({ classes = "", recipient }: Props) {
  const direct = recipient.id === BG_RECIPIENT_ID;
  return (
    <p className={`${classes} text-sm leading-normal text-gray-11`}>
      {DEDUCTIBILITY_STATEMENT} Your donation is made to {app_name}, a{" "}
      {direct ? (
        <>
          tax-exempt US 501(c)(3) charity that grants unrestricted funds to{" "}
          {recipient.name} on your behalf. As a legal matter, {app_name} must
          provide any donations to {recipient.name} on an unrestricted basis,
          regardless of any designations or restrictions made by you.
        </>
      ) : (
        <>
          US 501(c)(3) charity, as a recommendation for{" "}
          {recipient.name.replace(/\.$/, "")}. {app_name} makes the final
          decision and may grant it to another eligible charity.
        </>
      )}{" "}
      By making a donation to {app_name}, you agree to our{" "}
      <A href={TERMS_OF_USE_DONOR}>Terms of Service</A>
      {direct ? ", " : " and "}
      <A href={PRIVACY_POLICY}>Privacy Policy</A>.
    </p>
  );
}

const A: typeof ExtLink = ({ className, ...props }) => {
  return <ExtLink {...props} className={`${className} font-medium link`} />;
};
