import { type ReactNode, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

const never = () => () => {};

/** `children` at the end of `<body>`, out of reach of an ancestor that clips,
 *  transforms or themes them. on the server, and until hydration, they render
 *  where they are. */
export function BodyPortal({ children }: { children: ReactNode }) {
  const hydrated = useSyncExternalStore(
    never,
    () => true,
    () => false
  );
  return hydrated ? createPortal(children, document.body) : children;
}
