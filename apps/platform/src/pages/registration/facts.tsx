import { ein } from "@better-giving/ui/masks";
import { Arrow, Content, Tooltip } from "@better-giving/ui/tooltip";
import { CircleHelp } from "lucide-react";
import { type ReactNode, useId } from "react";
import { href, NavLink } from "react-router";
import type { IReg } from "@/reg";
import {
  EDITABLE,
  ein_type,
  needs_us_choice,
  org_type_labels,
} from "@/reg/schema";

type Props = {
  reg: IReg;
  /** the application is being submitted: Change doesn't respond */
  locked?: boolean;
  /** the step on screen has the registration number in its form */
  asks_number?: boolean;
  classes?: string;
};

/** what the applicant registered as, and the reference that brings them back.
 * no step asks for the organization type again, and stored rows exist with no
 * identity and even with no type at all, so every part of it is allowed to be
 * missing — what must always be reachable is the way to correct it. */
export function Facts({
  reg,
  locked = false,
  asks_number = false,
  classes = "",
}: Props) {
  const help_id = useId();
  const choose = needs_us_choice(reg);
  const international = reg.o_type === "other";
  const identity = href("/register/:reg_id/identity", { reg_id: reg.id });

  return (
    <dl
      className={`${classes} grid gap-4 md:flex md:flex-wrap md:gap-x-12 text-sm`}
    >
      <Fact label="Organization type">
        {choose ? (
          <NavLink to={identity} className={`link ${hit_area}`}>
            Choose your organization type
          </NavLink>
        ) : (
          <>
            {reg.o_type ? org_type_labels[reg.o_type] : "Not set"}
            {/* in review and approved are closed to edits; rejected is reopened */}
            {reg.status && EDITABLE.includes(reg.status) && (
              <NavLink
                to={identity}
                aria-label="Change organization type"
                aria-disabled={locked}
                onClick={(e) => locked && e.preventDefault()}
                className={`link md:ml-2 max-md:mt-1 max-md:block max-md:w-fit ${hit_area}`}
              >
                Change
              </NavLink>
            )}
          </>
        )}
      </Fact>
      {ein_type(reg.o_type) && reg.o_ein && (
        <Fact label="EIN" mono>
          {ein.format(reg.o_ein)}
        </Fact>
      )}
      {international && reg.o_hq_country && (
        <Fact label="Country">{reg.o_hq_country}</Fact>
      )}
      {international &&
        !choose &&
        !asks_number &&
        reg.o_registration_number && (
          <Fact label="Registration number" mono>
            {/* stored in lowercase */}
            {reg.o_registration_number.toUpperCase()}
          </Fact>
        )}
      <Fact
        label="Registration reference"
        mono
        help={
          <>
            <Tooltip
              tip={
                <Content className="text-xs max-w-xs">
                  {reference_help}
                  <Arrow />
                </Content>
              }
            >
              <button
                type="button"
                aria-label="What is this?"
                aria-describedby={help_id}
                className={`rounded-full focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 ${hit_area}`}
              >
                <CircleHelp className="icon-sm" />
              </button>
            </Tooltip>
            {/* the tip is mounted only while open: this describes the button
              when it is closed */}
            <span id={help_id} hidden>
              {reference_help}
            </span>
          </>
        }
      >
        {reg.id}
      </Fact>
    </dl>
  );
}

const reference_help =
  "Enter this reference on the registration page to resume your application.";

/** a 44px target around a control the size of its text */
const hit_area =
  "relative after:absolute after:top-1/2 after:left-1/2 after:size-11 after:min-w-full after:-translate-1/2";

type FactProps = {
  label: string;
  help?: ReactNode;
  mono?: boolean;
  children: ReactNode;
};

function Fact({ label, help, mono, children }: FactProps) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-gray-11">
        <span>{label}</span>
        {help}
      </dt>
      <dd className={`mt-0.5 wrap-anywhere ${mono ? "font-mono" : ""}`}>
        {children}
      </dd>
    </div>
  );
}
