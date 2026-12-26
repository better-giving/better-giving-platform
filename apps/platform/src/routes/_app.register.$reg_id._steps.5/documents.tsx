import { Button } from "@better-giving/ui";
import type { ReactNode } from "react";
import { href } from "react-router";
import type { IReg } from "@/reg";
import { open_docs, sign_docs, type TSignDoc } from "@/reg/schema";
import { Group, Item } from "./group";

const names: Record<TSignDoc, string> = {
  w9: "W-9",
  fsa: "Fiscal sponsorship agreement",
};

/** why the applicant is asked to sign it */
const reasons: Record<TSignDoc, ReactNode> = {
  w9: (
    <>
      Grants can count as taxable income. The{" "}
      <span className="whitespace-nowrap">W-9</span> gives us the name and{" "}
      <span className="whitespace-nowrap">tax number</span> to report them to
      the IRS.
    </>
  ),
  fsa: (
    <>
      This makes Better Giving your sponsor. We receive{" "}
      <span className="whitespace-nowrap">tax-deductible</span> donations for
      your work and pay them to you as grants.
    </>
  ),
};

type Props = { reg: IReg; current: boolean };

/** every document this application takes, from before it is submitted */
export function Documents({ reg, current }: Props) {
  const docs = sign_docs(reg);
  if (docs.length === 0) return null;

  const [to_sign, next] = open_docs(reg);
  const unsent =
    reg.status === "02" ? docs.filter((d) => !d.sent_at && !d.signed_url) : [];

  return (
    <Group
      title="Documents to sign"
      current={current}
      items={docs.map(({ doc, signed_url }) => {
        if (signed_url) {
          return (
            <Item
              key={doc}
              done
              done_label="Signed"
              classes={current ? "text-gray-11" : ""}
            >
              {names[doc]}
            </Item>
          );
        }
        // the one to act on or, with none open, each one still to come
        const leads = current && (to_sign ? doc === to_sign : true);
        const note =
          doc === next
            ? "Sign your W-9 first."
            : unsent.length === 1 && doc === unsent[0].doc
              ? "We'll email you when it's ready to sign."
              : undefined;
        return (
          <Item key={doc} done={false}>
            <p className={leads ? "font-semibold" : ""}>{names[doc]}</p>
            <p className="mt-0.5 max-w-md text-sm text-balance">
              {reasons[doc]}
            </p>
            {doc === to_sign && (
              // a full page load: the w-9 opens on anvil's site, and the
              // browser shows the wait for it
              <Button
                variant="primary"
                href={href("/register/:reg_id/sign", { reg_id: reg.id })}
                classes="mt-2 min-w-32 w-full md:w-fit"
              >
                {doc === "w9" ? "Sign your W-9" : "Sign your agreement"}
              </Button>
            )}
            {note && (
              <p className="mt-2 text-sm text-gray-11 text-balance">{note}</p>
            )}
          </Item>
        );
      })}
    >
      {unsent.length > 1 && (
        <p className="mt-4 pl-6 md:col-start-2 text-sm text-gray-11 text-balance">
          We'll email you when each is ready to sign.
        </p>
      )}
    </Group>
  );
}
