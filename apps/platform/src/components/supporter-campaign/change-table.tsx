import type { ReactNode } from "react";
import {
  type IChangeRow,
  type IMark,
  type TChangeValue,
  word_marks,
} from "./page";

interface IChangeTable {
  rows: IChangeRow[];
  /** the new version's column */
  to_label: string;
  /** marks the words each side alone has */
  marked?: boolean;
  classes?: string;
}

const FROM_LABEL = "Live now";

const cell =
  "@lg:py-4 @lg:pe-10 @lg:align-top @max-lg:grid @max-lg:gap-x-4 @max-lg:gap-y-1";

/** a live page beside a changed version, one row for each changed field; each
 * field stacks its two versions in a narrow column */
export function ChangeTable(props: IChangeTable) {
  return (
    <div className={`@container ${props.classes ?? ""}`}>
      <table
        className={`w-full table-fixed @max-lg:block ${props.marked ? "" : "text-sm"}`}
      >
        <thead className="@max-lg:sr-only">
          <tr className="border-b border-hairline text-start text-sm text-gray-11">
            <th scope="col" className="w-20 pb-3 text-start font-medium">
              <span className="sr-only">Field</span>
            </th>
            <th
              scope="col"
              className={`pb-3 text-start font-medium ${props.marked ? "" : "w-[36%]"}`}
            >
              {FROM_LABEL}
            </th>
            <th scope="col" className="pb-3 text-start font-medium">
              {props.to_label}
            </th>
          </tr>
        </thead>
        <tbody className="@max-lg:grid @max-lg:gap-6">
          {props.rows.map((row) => (
            <Row
              key={row.label}
              row={row}
              to_label={props.to_label}
              marked={props.marked}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({
  row,
  to_label,
  marked,
}: {
  row: IChangeRow;
  to_label: string;
  marked?: boolean;
}) {
  const texts =
    marked && "lines" in row.from && "lines" in row.to
      ? word_marks(row.from.lines.join("\n\n"), row.to.lines.join("\n\n"))
      : undefined;
  // a narrow column has no room to repeat a text nothing was taken out of
  const only_added =
    texts?.from.every((x) => !x.changed) && texts.to.some((x) => x.changed);
  const layout = `${cell} ${marked ? "" : "@max-lg:grid-cols-[6.25rem_minmax(0,1fr)]"}`;
  return (
    <tr className="@lg:not-last:border-b @lg:not-last:border-hairline @max-lg:grid @max-lg:gap-2">
      <th
        scope="row"
        className="pe-4 text-start align-top text-sm leading-[inherit] font-bold @lg:py-4 @max-lg:text-base"
      >
        {row.label}
      </th>
      <td className={`${layout} ${only_added ? "@max-lg:hidden" : ""}`}>
        <Label>{FROM_LABEL}</Label>
        <Value
          value={row.from}
          alt="Current photo"
          marks={texts?.from}
          as="del"
        />
      </td>
      <td className={`${layout} @lg:pe-0`}>
        <Label>{to_label}</Label>
        <Value value={row.to} alt="Proposed photo" marks={texts?.to} as="ins" />
      </td>
    </tr>
  );
}

/** the column's name again, where the header row is out of sight */
const Label = ({ children }: { children: ReactNode }) => (
  <span className="text-sm text-gray-11 @lg:hidden">{children}</span>
);

function Value({
  value,
  alt,
  marks,
  as,
}: {
  value: TChangeValue;
  /** names the value when it is a photo */
  alt: string;
  marks?: IMark[];
  as: "del" | "ins";
}) {
  if ("photo" in value) {
    if (!value.photo) return <span>None</span>;
    return (
      <img
        src={value.photo}
        alt={alt}
        className="aspect-video w-full max-w-60 rounded object-cover"
      />
    );
  }
  if (value.lines.length === 0) {
    return <span className="text-gray-11">{value.empty}</span>;
  }
  if (marks) {
    return (
      <p className="whitespace-pre-line wrap-anywhere">
        {marks.map((mark, i) =>
          mark.changed
            ? // the space around a paragraph is not part of what changed in it
              mark.text
                .split(/(\s*\n\s*|^\s+|\s+$)/)
                .map((part, j) =>
                  part.trim() ? (
                    <Changed key={`${i}-${j}`} as={as} text={part} />
                  ) : (
                    part
                  )
                )
            : mark.text
        )}
      </p>
    );
  }
  return (
    <div className="grid min-w-0 gap-2">
      {value.lines.map((line, i) => (
        <p key={i} className="whitespace-pre-line wrap-anywhere">
          {line}
        </p>
      ))}
    </div>
  );
}

/** screen readers skip `<del>` and `<ins>`, so each mark says what it is */
function Changed({ as: Mark, text }: { as: "del" | "ins"; text: string }) {
  const removed = Mark === "del";
  return (
    <>
      <Mark
        className={
          removed
            ? "rounded box-decoration-clone bg-destructive-subtle px-1 py-0.5 text-destructive-subtle-fg line-through"
            : "rounded box-decoration-clone bg-success-subtle px-1 py-0.5 text-gray-12 underline decoration-success underline-offset-2"
        }
      >
        <span className="sr-only">{removed ? "removed: " : "added: "}</span>
        {text}
      </Mark>
      {/* outside the mark: a line can break before it, which would leave the
          mark's padding alone on the next line */}
      <span className="sr-only">{removed ? " end removed" : " end added"}</span>
    </>
  );
}
