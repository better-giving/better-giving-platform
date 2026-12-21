import { href, NavLink } from "react-router";
import type { IReg, TOrgType } from "@/reg";
import { EDITABLE, ein_type } from "@/reg/schema";

type Props = {
  reg: IReg;
  classes?: string;
};

const type_label: Record<TOrgType, string> = {
  "501c3": "U.S. 501(c)(3)",
  "us-npo-no-irs-letter": "U.S. nonprofit corporation",
  "us-model-c": "U.S. project (individual or group)",
  other: "International",
};

/** the one answer the wizard never asks again: what the applicant said they
 * are. Stored rows exist with no identity and even with no type at all, so
 * every part of this is allowed to be missing — what must always be reachable
 * is the way to correct it. */
export function IdentitySummary({ reg, classes = "" }: Props) {
  const label = reg.o_type && type_label[reg.o_type];
  const detail = (() => {
    if (ein_type(reg.o_type)) return reg.o_ein ? `EIN ${reg.o_ein}` : "";
    if (reg.o_type === "us-model-c") return "";
    if (reg.o_type === "other") {
      return [reg.o_hq_country, reg.o_registration_number]
        .filter(Boolean)
        .join(" · ");
    }
    // with no type, the country on the row says nothing about identity
    return "";
  })();

  return (
    <div
      className={`${classes} flex flex-wrap items-center gap-x-3 gap-y-1 px-6 py-3 text-sm text-gray-11 border-t border-hairline`}
    >
      <span>
        {label ?? "Organization type not set"}
        {detail ? ` · ${detail}` : ""}
      </span>
      {/* in review and approved are closed to edits; rejected is reopened */}
      {reg.status && EDITABLE.includes(reg.status) && (
        <NavLink
          to={href("/register/:reg_id/identity", { reg_id: reg.id })}
          className="ml-auto underline link"
        >
          Change
        </NavLink>
      )}
    </div>
  );
}
