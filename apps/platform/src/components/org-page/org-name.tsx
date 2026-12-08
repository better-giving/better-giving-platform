import type { Ref } from "react";
import { NAME_DISPLAY_MAX } from "@/org-shape";

/** display size, and one rung down the type ladder. 4_5xl carries no line
 * height of its own (theme.css), so its step names one */
const DISPLAY = "text-3xl md:text-5xl";
const STEPPED = "text-2xl md:text-4_5xl/tight";

interface IOrgName {
  name: string;
  classes?: string;
  ref?: Ref<HTMLHeadingElement>;
}

/** the page's h1. a name that fits display size gets it; a longer one steps
 * down a size and wraps in full, never cut off. it never picks a layout */
export function OrgName({ name, classes = "", ref }: IOrgName) {
  // measured as the shape module measures it, so the layout and the size agree
  const long = name.trim().length > NAME_DISPLAY_MAX;
  return (
    <h1
      ref={ref}
      className={`font-bold break-words ${long ? STEPPED : DISPLAY} ${classes}`}
    >
      {name}
    </h1>
  );
}
