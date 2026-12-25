import {
  createToaster,
  Toast,
  ToastClose,
  ToastRegion,
  ToastTitle,
} from "@ui-sdk/react/toast";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

// global manager — usable outside the react tree
const toaster = createToaster();

export function show_toast(opts: {
  type?: "success" | "error" | "info";
  message: string;
}) {
  toaster(opts.message, {
    type: opts.type,
    duration: opts.type === "success" ? 2000 : undefined,
  });
}

// the manager is module-global, so a toast outlives the tree that raised it and
// shows up in the next Toaster that mounts. for tests: it drops every toast,
// including one a user has not read yet, so app code should not call it
export function clear_toasts() {
  toaster.dismiss();
}

const icons: Record<string, React.ReactNode> = {
  success: <CircleCheck className="icon-lg text-success shrink-0" />,
  error: <CircleAlert className="icon-lg text-destructive shrink-0" />,
  info: <Info className="icon-lg text-primary shrink-0" />,
};

/** the newest toast lies on the others, each 8px higher and a little smaller.
 * under the pointer or the keyboard's focus the pile opens into a list. the
 * library writes the `--toast-*` numbers, and tells a dialog under the region
 * that a press or an Escape here is not its own */
const pile = [
  "absolute inset-x-0 bottom-0 h-(--toast-height) overflow-hidden",
  "not-data-front:not-data-expanded:h-(--toast-front-height)",
  "[--rise:calc(var(--toast-index)*-8px)] data-expanded:[--rise:calc(-1*(var(--toast-offset)+var(--toast-index)*8px))]",
  "translate-x-(--toast-swipe-x,0px) translate-y-[calc(var(--rise)+var(--toast-swipe-y,0px))]",
  "scale-[calc(1-var(--toast-index)*0.05)] data-expanded:scale-100",
  "transition-[translate,scale,opacity,height] data-swiping:transition-none",
  "data-starting-style:scale-95 data-starting-style:opacity-0",
  "data-ending-style:scale-95 data-ending-style:opacity-0",
].join(" ");

export function Toaster({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <ToastRegion
        toaster={toaster}
        className="fixed bottom-4 end-4 z-floating w-[356px] max-w-[calc(100vw-2rem)] h-(--toast-front-height) data-expanded:h-[calc(var(--toast-stack-height)+(var(--toast-count)-1)*8px)] outline-none"
      >
        {(toast) => (
          <Toast
            className={`${pile} bg-popover text-gray-12 border border-hairline rounded-card shadow-floating px-4 py-3 flex items-center gap-3 outline-none focus-visible:outline-2 focus-visible:outline-ring`}
            style={{ zIndex: "calc(10 - var(--toast-index))" }}
          >
            {icons[toast.type]}
            <ToastTitle className="text-sm flex-1" />
            <ToastClose
              aria-label="Dismiss"
              className="glyph-btn text-gray-11 hover:text-gray-12"
            >
              <X className="icon-md" />
            </ToastClose>
          </Toast>
        )}
      </ToastRegion>
    </>
  );
}
