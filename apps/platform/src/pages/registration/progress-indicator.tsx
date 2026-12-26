import { Steps } from "@ark-ui/react/steps";
import { DrawerIcon } from "@better-giving/ui";
import { useState } from "react";
import { useLocation } from "react-router";
import type { IReg, Progress } from "@/reg";
import { steps } from "@/reg/routes";
import { fs_details_type } from "@/reg/schema";

interface IRow {
  label: string;
  /** the step's path segment */
  key: string;
  /** the `Progress["step"]` the row stands for */
  rank: number;
}

const rows_of = (o_type: IReg["o_type"]): IRow[] => {
  const head: IRow[] = [
    { label: "Contact Details", key: steps.contact, rank: 1 },
    { label: "Organization", key: steps.org_details, rank: 2 },
  ];
  const tail: IRow[] = [
    { label: "Banking", key: steps.banking, rank: 4 },
    { label: "Review", key: steps.summary, rank: 5 },
  ];
  if (o_type === "501c3") return [...head, ...tail];
  const docs: IRow = {
    label: o_type === "us-model-c" ? "Project" : "Documents",
    // the u.s. fiscal sponsorship paths answer step 3 on a page of their own
    key: fs_details_type(o_type) ? steps.fs_details : steps.fs_docs,
    rank: 3,
  };
  return [...head, docs, ...tail];
};

interface IProgressIndicator {
  step: Progress["step"];
  o_type: IReg["o_type"];
  classes?: string;
}

export function ProgressIndicator({
  step,
  o_type,
  classes = "",
}: IProgressIndicator) {
  const { pathname } = useLocation();
  const curr_path = pathname.split("/").at(-1);
  // a 501(c)(3) with no EIN on file is sent to step 3, the documents
  // page, which has no row for its type: Banking, the next row, shows as current
  const curr_key =
    o_type === "501c3" && curr_path === steps.fs_docs
      ? steps.banking
      : curr_path;

  const labels = rows_of(o_type);
  const active_index = labels.findIndex((r) => r.key === curr_key);
  // an unmatched segment shows the first row, so the narrow stepper stays visible
  const current_index = Math.max(active_index, 0);

  // `Steps.Item` carries no completion state of its own — zag puts
  // `data-complete` on Trigger/Indicator/Separator, none of which this stepper
  // renders — so the rows behind the current step are marked here instead.
  // `step` is where the row data says the applicant is, which can sit ahead of
  // the page being viewed (back button, a stale link).
  const completed = labels.filter((r) => r.rank < step).length;

  // mobile expansion only; desktop renders all items via CSS regardless.
  // avoids JS-driven `isDesktop` state which caused SSR/hydration layout flash.
  const [is_expanded, set_expanded] = useState(false);

  // anchor mobile toggle button to whichever row is first-visible:
  // expanded → row 0 (Contact); collapsed → the active row (only one shown).
  const first_visible = is_expanded ? 0 : current_index;

  return (
    <div
      style={{ "--gutter": "2.5rem" } as React.CSSProperties}
      className={`py-4 md:pt-0 max-md:pr-(--gutter) pl-12 md:pl-14 max-md:border-b border-hairline ${classes}`}
    >
      <Steps.Root
        step={current_index}
        count={labels.length}
        orientation="vertical"
        data-expanded={is_expanded || undefined}
        className="group/root w-full"
      >
        <Steps.List>
          {labels.map(({ label }, i) => (
            <Steps.Item
              key={label}
              index={i}
              data-curr={i === current_index || undefined}
              data-complete={i < completed || undefined}
              className="group hidden data-curr:block group-data-expanded/root:block md:block"
            >
              {/* collapsed below md, the current row shows alone: no row above it to connect to */}
              <div className="h-5.5 border-l group-data-complete:border-primary group-data-curr:border-primary my-2 group-first:hidden max-md:group-[:not([data-expanded])]/root:hidden" />
              <div className="flex items-center w-full">
                {/* the --primary fill carries "complete"; a pending dot is a
                    marker on the step-6 line, so it takes the line's step */}
                <div className="w-4 aspect-square bg-gray-6 group-data-complete:bg-primary rounded-full transform -translate-x-1/2" />
                <span className="text-sm text-gray-11 group-data-curr:text-primary">
                  {label}
                </span>
                {i === first_visible && (
                  <button
                    type="button"
                    onClick={() => set_expanded((p) => !p)}
                    style={{ marginRight: "calc(var(--gutter) * -0.5)" }}
                    className="md:hidden ml-auto grid size-11 place-items-center -my-3"
                    aria-label={is_expanded ? "Collapse steps" : "Expand steps"}
                    aria-expanded={is_expanded}
                  >
                    <DrawerIcon is_open={is_expanded} className="icon-sm" />
                  </button>
                )}
              </div>
            </Steps.Item>
          ))}
        </Steps.List>
      </Steps.Root>
    </div>
  );
}
