import { Minus, Plus } from "lucide-react";
import { type ReactNode, type Ref, useState } from "react";

interface Props {
  title: string;
  /** at the end of the heading */
  action?: ReactNode;
  /** focuses the title, which holds a tab stop only while focused */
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
      <div className="flex items-center gap-x-3 p-3">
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
        {/* narrows to its button, so a message under the button wraps */}
        {action && <div className="ms-auto">{action}</div>}
      </div>
      {is_open && children}
    </div>
  );
}
