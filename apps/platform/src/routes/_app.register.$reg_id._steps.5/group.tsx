import { CircleCheck, CircleDashed } from "lucide-react";
import { type ReactNode, useId } from "react";

type GroupProps = {
  title: string;
  /** the part of the application that is moving now: one group in every state */
  current: boolean;
  /** the group's `Item`s */
  items: ReactNode;
  /** under the items. a grid child: it sets its own columns */
  children?: ReactNode;
};

export function Group({ title, current, items, children }: GroupProps) {
  const title_id = useId();
  return (
    <section
      aria-labelledby={title_id}
      aria-current={current ? "step" : undefined}
      className={`grid md:grid-cols-[13rem_minmax(0,1fr)] md:items-baseline p-4 md:px-6 rounded ${
        current ? "bg-panel" : "text-gray-11"
      }`}
    >
      {/* the title's line is 4px taller than an item's: from md, where they
          share a row, the margin keeps it from pushing the next group away */}
      <h3
        id={title_id}
        className="text-lg font-semibold text-gray-12 max-md:mb-3 md:-mb-1"
      >
        {title}
      </h3>
      <ul className="grid gap-4">{items}</ul>
      {children}
    </section>
  );
}

type ItemProps = {
  done: boolean;
  /** what the tick is read out as
   *  @default "Done" */
  done_label?: string;
  /** on the item's text */
  classes?: string;
  children: ReactNode;
};

export function Item({
  done,
  done_label = "Done",
  classes = "",
  children,
}: ItemProps) {
  return (
    <li className="flex gap-2">
      {done ? (
        <CircleCheck
          role="img"
          aria-label={done_label}
          className="size-4 mt-1 shrink-0 text-success-subtle-fg"
        />
      ) : (
        <CircleDashed
          role="img"
          aria-label="Not done yet"
          className="size-4 mt-1 shrink-0 text-gray-11"
        />
      )}
      <div className={`grow min-w-0 ${classes}`}>{children}</div>
    </li>
  );
}
