import { PageHeader } from "@better-giving/ui";
import type { ComponentProps } from "react";

/** from 768px the trail's first line sits on the line of the sidebar head's
 *  mark: the middle of the head's 4rem (8 steps down). a view opens with the
 *  page gutter (8 steps) and the trail's own 20px line, so its middle is
 *  10.5 steps down: this lifts the trail by the 2.5 steps between, with
 *  `inset-bs`, which moves it without moving the page under it. the rail keeps
 *  the head's 4rem, so it holds the same line. `--ds-bar-h` cannot be read
 *  here: the shell zeroes it inside `<main>` when the bar is gone. under 768px
 *  the bar row is there and nothing moves */
const align_to_head = "md:relative md:inset-bs-[calc(var(--spacing)*-2.5)]";

/** the registry's page header on a nested dashboard page, lifted onto the
 *  sidebar head's line */
export function NestedHeader({
  classes = "",
  ...props
}: ComponentProps<typeof PageHeader>) {
  return <PageHeader {...props} classes={`${align_to_head} ${classes}`} />;
}
