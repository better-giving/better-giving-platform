import { Button } from "@better-giving/ui";
import { useId } from "react";
import { NavLink, useFetcher } from "react-router";
import { FormNotice } from "#/pages/@sections/form-notice";
import type { IReg } from "@/reg";
import { before_banking, steps } from "@/reg/routes";
import { fs_details_type, is_fs_type, wired_without_bank } from "@/reg/schema";
import { Group, Item } from "./group";

type Props = {
  reg: IReg;
  /** why the last submit was refused */
  refusal?: string;
};

/** the parts of the application. every part is ticked: a draft reaches this
 * page only once all are complete, and one in review was complete when it was
 * submitted */
export function Application({ reg, refusal }: Props) {
  const fetcher = useFetcher({ key: "reg-sub" });
  const is_submitting = fetcher.state !== "idle";
  const refusal_id = useId();
  const editable = reg.status !== "02";

  const change = (part: string, step: string) =>
    editable && (
      <NavLink
        to={`../${step}`}
        aria-label={`Change ${part}`}
        aria-disabled={is_submitting}
        onClick={(e) => is_submitting && e.preventDefault()}
        // 40px tall, the distance between two rows, so targets don't overlap
        className="link ml-2 text-sm relative after:absolute after:inset-x-0 after:top-1/2 after:h-10 after:-translate-y-1/2"
      >
        Change
      </NavLink>
    );

  // a manual wire with no bank skips banking: step 4 redirects here
  const no_banking_step = wired_without_bank(reg);
  const docs = reg.o_type === "us-model-c" ? "Project" : "Documents";

  return (
    <Group
      title="Application"
      current={editable}
      items={
        <>
          <Item done>
            <span>Contact Details</span>
            {change("Contact Details", steps.contact)}
          </Item>
          <Item done>
            <span>Organization</span>
            {change("Organization", steps.org_details)}
            {/* not a link: the page isn't live until approval */}
            {reg.o_slug && (
              <p className="mt-0.5 font-mono text-sm text-gray-11">
                better.giving/org/
                <wbr />
                <span className="inline-block max-w-full align-top wrap-anywhere">
                  {reg.o_slug}
                </span>
              </p>
            )}
          </Item>
          {is_fs_type(reg.o_type) && (
            <Item done>
              <span>{docs}</span>
              {change(
                docs,
                fs_details_type(reg.o_type) ? steps.fs_details : steps.fs_docs
              )}
            </Item>
          )}
          <Item done>
            <span>Banking</span>
            {!no_banking_step && change("Banking", steps.banking)}
          </Item>
        </>
      }
    >
      {editable && (
        <div className="col-span-full mt-8">
          {refusal && (
            <FormNotice id={refusal_id} on_panel classes="mb-4">
              {refusal}
            </FormNotice>
          )}
          <fetcher.Form method="POST" className="actions">
            {reg.status !== "04" && (
              <Button
                variant="secondary"
                to={`../${no_banking_step ? before_banking(reg.o_type) : steps.banking}`}
                disabled={is_submitting}
                classes="min-w-32"
              >
                Back
              </Button>
            )}
            <Button
              variant="primary"
              type="submit"
              is_loading={is_submitting}
              aria-describedby={refusal ? refusal_id : undefined}
              classes="min-w-32"
            >
              {reg.status === "04" ? "Resubmit" : "Submit application"}
            </Button>
          </fetcher.Form>
        </div>
      )}
    </Group>
  );
}
