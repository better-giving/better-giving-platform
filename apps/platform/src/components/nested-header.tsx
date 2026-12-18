import { PageHeader } from "@better-giving/ui";
import type { ComponentProps } from "react";

/** from 768px the trail's first line sits on the line of the sidebar head's
 *  mark: the middle of the head's 4rem (8 steps down). a view opens with the
 *  page gutter (8 steps) and the trail's own 20px line, so its middle is
 *  10.5 steps down: this lifts the trail by the 2.5 steps between, with
 *  `inset-bs`, which moves it without moving the page under it. the rail keeps
 *  the head's 4rem, so it holds the same line. `--ds-bar-h` cannot be read
 *  here: the shell zeroes it inside `<main>` when the bar is gone. where the
 *  bar is there (under 768px, or with something to draw) nothing moves: the
 *  bar holds the head's line, and the trail opens the page under it */
const align_to_head =
  "md:in-data-bare:relative md:in-data-bare:inset-bs-[calc(var(--spacing)*-2.5)]";

/** a trail with nothing beside it: the lift assumes the row is the trail's own
 *  20px line, and the row centres on its tallest item, so an action or tabs
 *  would move the trail off the head's line */
type Props = Omit<
  Extract<ComponentProps<typeof PageHeader>, { parents: unknown[] }>,
  "primary" | "secondary" | "more" | "more_label" | "tabs"
>;

/** the registry's page header on a nested dashboard page, lifted onto the
 *  sidebar head's line */
export function NestedHeader({ classes = "", ...props }: Props) {
  return <PageHeader {...props} classes={`${align_to_head} ${classes}`} />;
}
