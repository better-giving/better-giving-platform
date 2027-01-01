import { Minus, Plus } from "lucide-react";
import { type ReactNode, type Ref, useState } from "react";

interface Props {
  title: string;
  /** at the end of the heading */
  action?: ReactNode;
  /** focuses the title programmatically; not in the tab order */
  title_ref?: Ref<HTMLParagraphElement>;
  classes?: string;
  /** none: the heading stands alone, with nothing to open */
  children?: ReactNode;
}

export function Container({
  title,
  action,
  title_ref,
  children,
  classes = "",
}: Props) {
  const [is_open, set_open] = useState(true);

  return (
    <div
      className={`w-full bg-card rounded-card border border-hairline divide-y divide-hairline ${classes}`}
    >
      <div className="@container flex flex-wrap items-center justify-between gap-x-3 gap-y-5 p-3">
        <div className="flex min-w-0 items-center gap-x-3">
          {children && (
            <button
              type="button"
              onClick={() => set_open((prev) => !prev)}
              className="btn btn-sm btn-icon btn-secondary"
              aria-label="toggle section content's visibility"
            >
              {is_open ? (
                <Minus className="icon-lg" />
              ) : (
                <Plus className="icon-lg" />
              )}
            </button>
          )}
          <p
            ref={title_ref}
            tabIndex={title_ref ? -1 : undefined}
            className="rounded text-sm font-bold first-letter:uppercase outline-ring outline-offset-2 focus-visible:outline-2"
          >
            {title}
          </p>
        </div>
        {action && <div className="flex min-w-0 items-center">{action}</div>}
      </div>
      {is_open && children}
    </div>
  );
}
