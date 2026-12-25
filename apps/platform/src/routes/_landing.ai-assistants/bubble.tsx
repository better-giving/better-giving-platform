import type { ReactNode } from "react";

interface IBubble {
  classes?: string;
  children: ReactNode;
}

/** something the person types in a chat, without quote marks: the shape and
 *  fill already say it is their message */
export function Bubble({ classes = "", children }: IBubble) {
  return (
    <span
      className={`${classes} rounded-card rounded-br-(--radius) bg-accent-4 px-3.5 py-2 text-base font-medium text-accent-12`}
    >
      {children}
    </span>
  );
}
