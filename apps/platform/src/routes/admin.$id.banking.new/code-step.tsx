import { Field } from "@better-giving/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";

export interface ICodeStep {
  state: "ask" | "too_many";
  /** seconds until another code may be sent */
  wait_s: number;
  email: string;
}

interface IAnswer {
  state?: "ok" | "wrong" | "expired" | "too_many" | "none";
  sent?: boolean;
  /** the email could not be sent */
  failed?: boolean;
  wait_s?: number;
}

const clock = (s: number) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

const ERRORS = {
  wrong: "That code is wrong. Check it and try again.",
  expired: "That code has expired. We emailed you a new one.",
  too_many: "Too many wrong codes. Send a new code to try again.",
} as const;

/** the emailed code a person signed in through their site enters before the
 * bank form opens. four states: ask, wrong, expired, too many tries.
 * the server decides all of them; this only shows what it answered */
export function BankCodeStep({ step }: { step: ICodeStep }) {
  const fetcher = useFetcher<IAnswer>();
  const answer = fetcher.data;
  const busy = fetcher.state !== "idle";
  const [counter, set_counter] = useState(step.wait_s);
  // an expired code is dead and a new one is on its way: the field starts over.
  // reset in place, not a remount, so the focused input keeps focus
  const verify_form = useRef<HTMLFormElement>(null);
  // a layout effect: a passive one can run after the paint, showing the dead
  // code for a frame beside "expired"
  useLayoutEffect(() => {
    if (answer?.state === "expired") verify_form.current?.reset();
  }, [answer]);
  // the fifth wrong code locks the field and removes Continue, so focus would
  // drop to the page body: it moves to the one action left. Send is disabled
  // while the answer's reload runs and during a resend wait, so the move waits
  // for both and happens once, and only if focus is still lost
  const send_btn = useRef<HTMLButtonElement>(null);
  const focus_pending = useRef(false);
  useEffect(() => {
    if (answer?.state === "too_many") focus_pending.current = true;
  }, [answer]);
  useEffect(() => {
    if (!focus_pending.current || busy || counter > 0) return;
    focus_pending.current = false;
    if (document.activeElement === document.body) send_btn.current?.focus();
  }, [busy, counter]);
  // a new answer carries a new wait; the count restarts from it
  useEffect(() => {
    if (answer?.wait_s) set_counter(answer.wait_s);
  }, [answer]);
  useEffect(() => {
    if (counter <= 0) return;
    const t = window.setTimeout(() => set_counter(counter - 1), 1000);
    return () => window.clearTimeout(t);
  }, [counter]);

  const locked =
    answer?.state === "too_many" ||
    (step.state === "too_many" && answer?.sent !== true);
  const error = answer?.failed
    ? "We couldn't send the code. Try again."
    : answer?.state === "wrong" ||
        answer?.state === "expired" ||
        answer?.state === "too_many"
      ? ERRORS[answer.state]
      : step.state === "too_many" && !answer
        ? ERRORS.too_many
        : undefined;

  return (
    <section className="card grid max-w-md gap-0 text-sm text-gray-11">
      <h2 className="text-lg font-bold text-gray-12">
        Enter the code we emailed you
      </h2>
      <p className="mt-1">
        We sent a 6-digit code to{" "}
        <b className="font-semibold text-gray-12">{step.email}</b>. You need it
        to add or change a bank account.
      </p>
      <fetcher.Form ref={verify_form} method="POST" className="contents">
        <Field
          label="Code"
          name="code"
          id="bank-code"
          placeholder="6-digit code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          // locked, the field starts over empty; after a wrong code the typed
          // one stays to be corrected
          key={locked ? "locked" : "open"}
          disabled={locked}
          error={error}
          classes="mt-5"
        />
        {!locked && (
          <button
            type="submit"
            name="intent"
            value="verify"
            disabled={busy}
            className="btn btn-field btn-primary mt-5"
          >
            Continue
          </button>
        )}
      </fetcher.Form>
      <fetcher.Form method="POST" className="contents">
        <button
          ref={send_btn}
          type="submit"
          name="intent"
          value="send"
          disabled={busy || counter > 0}
          className={`btn btn-field ${locked ? "btn-primary mt-5" : "btn-secondary mt-3"}`}
        >
          Send a new code
        </button>
      </fetcher.Form>
      {!locked && counter > 0 && (
        <p className="mt-3 text-center text-xs">
          Available again in {clock(counter)}
        </p>
      )}
    </section>
  );
}
