import type { ReactNode, Ref } from "react";
import {
  RATE_LIMIT_ACTION,
  RATE_LIMIT_CAUSE,
  RATE_LIMIT_MSG,
} from "#/helpers/rate-limit";

interface IFormNotice {
  classes?: string;
  id?: string;
  /** it sits on a `--panel` surface, whose color is the notice's own: takes the
   *  page's fill instead */
  on_panel?: boolean;
  /** the form focuses this when the notice appears, so it is announced and in view */
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

/** a form-level refusal no field owns. nothing typed was wrong, so it takes the
 * muted surface rather than the destructive one. */
export function FormNotice({
  classes = "",
  id,
  on_panel = false,
  ref,
  children,
}: IFormNotice) {
  return (
    <div
      id={id}
      ref={ref}
      role="alert"
      tabIndex={-1}
      className={`${classes} grid gap-2.5 ${on_panel ? "bg-background" : "bg-gray-3"} rounded p-4 text-sm/relaxed focus-visible:outline-2 focus-visible:outline-offset-2`}
    >
      {children}
    </div>
  );
}

export function AuthFormMessage({ message }: { message: string | undefined }) {
  if (message !== RATE_LIMIT_MSG) return <p>{message}</p>;

  return (
    <p>
      <span className="block text-base text-gray-12">{RATE_LIMIT_CAUSE}</span>{" "}
      {RATE_LIMIT_ACTION}
    </p>
  );
}

interface ITurnstileRetry {
  on_retry: () => void;
}

/** rendered inside `FormNotice` when Turnstile fails to load or errors so the
 * user can retry without losing form inputs. */
export function TurnstileRetry({ on_retry }: ITurnstileRetry) {
  return (
    <div className="grid gap-1.5">
      <p>Security check failed.</p>
      <button
        type="button"
        onClick={on_retry}
        className="btn btn-secondary btn-sm bg-background hover:bg-gray-4 active:bg-gray-5 justify-self-start"
      >
        Try again
      </button>
    </div>
  );
}
