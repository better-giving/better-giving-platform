import { Button } from "@better-giving/ui";
import { useId } from "react";
import { NavLink, useFetcher } from "react-router";
import { FormNotice } from "#/pages/@sections/form-notice";
import type { IReg } from "@/reg";
import { steps } from "@/reg/routes";
import { fs_details_type, is_fs_type } from "@/reg/schema";
import { Group, Item } from "./group";
import type { submit_action } from "./submit-action";

type Props = {
  reg: IReg;
  /** why the last submit was refused */
  refusal?: string;
};

/** what the applicant filled in. every part is ticked: this page can't be
 * reached before they are all complete */
export function Application({ reg, refusal }: Props) {
  const fetcher = useFetcher<typeof submit_action>({ key: "reg-sub" });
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
            {change("Banking", steps.banking)}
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
                to={`../${steps.banking}`}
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
