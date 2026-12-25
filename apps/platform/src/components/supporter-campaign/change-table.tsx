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
  "@lg:py-4 @lg:pe-6 @lg:align-top max-@lg:grid max-@lg:grid-cols-[1fr_2fr] max-@lg:gap-4";

/** a live page beside a changed version, one row for each changed field; each
 * field stacks its two versions in a narrow column */
export function ChangeTable(props: IChangeTable) {
  return (
    <div className={`@container ${props.classes ?? ""}`}>
      <table className="w-full table-fixed text-sm max-@lg:block">
        <thead className="max-@lg:sr-only">
          <tr className="border-b border-hairline text-start text-gray-11">
            <th scope="col" className="w-1/5 pb-3 text-start font-medium">
              <span className="sr-only">Field</span>
            </th>
            <th scope="col" className="pb-3 text-start font-medium">
              {FROM_LABEL}
            </th>
            <th scope="col" className="pb-3 text-start font-medium">
              {props.to_label}
            </th>
          </tr>
        </thead>
        <tbody className="max-@lg:block">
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
  return (
    <tr className="border-b border-hairline max-@lg:grid max-@lg:gap-3 max-@lg:py-4">
      <th
        scope="row"
        className="pe-4 text-start align-top font-bold @lg:py-4 max-@lg:text-base"
      >
        {row.label}
      </th>
      <td className={cell}>
        <Label>{FROM_LABEL}</Label>
        <Value value={row.from} marks={texts?.from} as="del" />
      </td>
      <td className={`${cell} @lg:pe-0`}>
        <Label>{to_label}</Label>
        <Value value={row.to} marks={texts?.to} as="ins" />
      </td>
    </tr>
  );
}

/** the column's name again, where the header row is out of sight */
const Label = ({ children }: { children: ReactNode }) => (
  <span className="text-gray-11 @lg:hidden">{children}</span>
);

function Value({
  value,
  marks,
  as,
}: {
  value: TChangeValue;
  marks?: IMark[];
  as: "del" | "ins";
}) {
  if ("photo" in value) {
    if (!value.photo) return <span>None</span>;
    return (
      <img
        src={value.photo}
        alt=""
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
          mark.changed ? (
            <Changed key={i} as={as} text={mark.text} />
          ) : (
            mark.text
          )
        )}
      </p>
    );
  }
  return (
    <div className="grid min-w-0 gap-2">
      {value.lines.map((line, i) => (
        <p key={i} className="wrap-anywhere">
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
    <Mark
      className={
        removed
          ? "bg-destructive-subtle text-destructive-subtle-fg line-through"
          : "bg-success-subtle text-success-subtle-fg underline"
      }
    >
      <span className="sr-only">{removed ? "removed: " : "added: "}</span>
      {text}
      <span className="sr-only">{removed ? " end removed" : " end added"}</span>
    </Mark>
  );
}
