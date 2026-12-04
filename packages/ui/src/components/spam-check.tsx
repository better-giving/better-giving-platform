import { CircleCheck, CircleX } from "lucide-react";
import {
  type FocusEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Spinner } from "./spinner";
import { TextButton } from "./text-button";

/** the provider's states, by ALTCHA's names, plus the script not loading */
export type SpamCheckState =
  | "unverified"
  | "verifying"
  | "verified"
  | "error"
  | "expired"
  | "unavailable";

export type SpamCheckLabels = {
  /** beside the box, unverified */
  check: string;
  verifying: string;
  verified: string;
  error: string;
  expired: string;
  unavailable: string;
  retry: string;
  reload: string;
  /** under the slot when the form is sent before a pass */
  required: string;
};

const LABELS: SpamCheckLabels = {
  check: "I'm not a robot",
  verifying: "Checking…",
  verified: "Verified",
  error: "Verification failed.",
  expired: "Verification expired. Check the box again.",
  unavailable: "The check couldn't load.",
  retry: "Try again",
  reload: "Reload",
  required: "Confirm you're not a robot before sending.",
};

type Props = {
  /** where the check is; the app drives it from its provider. */
  state: SpamCheckState;
  /** the box pressed, unverified or expired: start the check. */
  on_check?: () => void;
  /** draws Try again after a failed check. */
  on_retry?: () => void;
  /** draws Reload when the provider's script did not load. */
  on_reload?: () => void;
  /** the provider's line at the end of the box: "Protected by <a>…</a>". */
  provider?: ReactNode;
  /** the form was sent before a pass: the destructive edge, and the
   *  `required` message under the slot. move focus to the box (`ref`). */
  invalid?: boolean;
  /** the provider runs without a box: the slot holds `provider` alone, or
   *  nothing. */
  invisible?: boolean;
  /** a provider widget that draws itself (an iframe, a custom element),
   *  mounted in the slot in place of the box. the slot keeps its height. */
  children?: ReactNode;
  labels?: Partial<SpamCheckLabels>;
  /** the box, for the focus a refused send moves to it. */
  ref?: Ref<HTMLInputElement>;
  /** appended last, on the slot. */
  classes?: string;
};

const BOX = [
  "flex min-block-16.25 inline-full items-center-safe gap-3 rounded border border-input bg-surface px-4 py-3 text-sm text-gray-12 max-md:flex-wrap",
  "data-[state=verifying]:text-gray-11",
  "data-[state=verified]:border-success-6 data-[state=verified]:bg-success-subtle data-[state=verified]:text-success-subtle-fg",
  "data-[state=error]:border-destructive-6 data-[state=error]:bg-destructive-subtle data-[state=error]:text-destructive-subtle-fg",
  "data-[state=unavailable]:border-destructive-6 data-[state=unavailable]:bg-destructive-subtle data-[state=unavailable]:text-destructive-subtle-fg",
  "data-invalid:border-destructive",
].join(" ");

/** the provider's line: under the label at a phone's width, on its start */
const BY =
  "shrink-0 text-end text-xs text-gray-11 max-md:basis-full max-md:ps-8.5 max-md:text-start [&_a]:font-semibold [&_a]:text-(--link)";

/** a spam check in the form's last slot before the actions: the box a
 *  provider's check is drawn in, its six states, the message a send before a
 *  pass shows under it, and one status for what changed. it ships no widget
 *  and no endpoint: the app runs the provider and passes `state`. */
export function SpamCheck({
  state,
  on_check,
  on_retry,
  on_reload,
  provider,
  invalid = false,
  invisible = false,
  children,
  labels: own,
  ref,
  classes = "",
}: Props) {
  const l = { ...LABELS, ...own };
  const uid = useId();
  const box_id = `${uid}box`;
  const label_id = `${uid}label`;
  const error_id = `${uid}error`;
  const panel = useRef<HTMLDivElement>(null);

  // what changed, said once: a pass or an expiry politely, a failure as an
  // alert. the state the slot mounts in is never said
  const [said, set_said] = useState({ status: "", alert: "" });
  const was = useRef(state);
  const words = useRef(l);
  useEffect(() => {
    words.current = l;
  });
  useEffect(() => {
    if (was.current === state) return;
    was.current = state;
    const line = words.current[state === "unverified" ? "check" : state];
    set_said(
      state === "error" || state === "unavailable"
        ? { status: "", alert: line }
        : state === "unverified"
          ? { status: "", alert: "" }
          : { status: line, alert: "" }
    );
  }, [state]);

  // the box unmounts while checking: focus that was on it would fall to the
  // page, so it lands on what the new state offers
  const held = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new state is what replaces the box
  useLayoutEffect(() => {
    if (!held.current || !panel.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && panel.current.contains(active))
      return;
    const next = panel.current.querySelector<HTMLElement>("input, button");
    (next ?? panel.current).focus();
  }, [state]);
  const track = {
    onFocus: () => {
      held.current = true;
    },
    onBlur: (e: FocusEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null))
        held.current = false;
    },
  };

  const boxed = state === "unverified" || state === "expired";
  const label = l[state === "unverified" ? "check" : state];

  return (
    <div className={`grid gap-1 ${classes}`}>
      {invisible ? (
        provider ? (
          <p className="text-xs text-gray-11 [&_a]:font-semibold [&_a]:text-(--link)">
            {provider}
          </p>
        ) : null
      ) : children ? (
        <div className="min-block-16.25">{children}</div>
      ) : (
        <div
          ref={panel}
          tabIndex={-1}
          data-state={state}
          data-invalid={invalid || undefined}
          aria-busy={state === "verifying" || undefined}
          className={`${BOX} focus:outline-none`}
          {...track}
        >
          {boxed ? (
            <span className="relative grid shrink-0">
              <input
                ref={ref}
                id={box_id}
                type="checkbox"
                checked={false}
                onChange={() => on_check?.()}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? error_id : undefined}
                className="size-5.5 cursor-pointer appearance-none rounded border border-input bg-surface hover:border-input-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
              {/* the hit area: --ds-hit-target square at least, centred on the
                  22px box. a label for the box, so a press on it checks the
                  box; Gecko draws no ::after on an <input> */}
              {/* biome-ignore lint/a11y/noLabelWithoutControl: an empty hit area, named by the label beside the box */}
              <label
                htmlFor={box_id}
                aria-hidden="true"
                className="absolute inset-[min(0px,calc((100%-var(--ds-hit-target))/2))] cursor-pointer"
              />
            </span>
          ) : state === "verifying" ? (
            <Spinner />
          ) : state === "verified" ? (
            <CircleCheck aria-hidden="true" className="size-5 shrink-0" />
          ) : (
            <CircleX aria-hidden="true" className="size-5 shrink-0" />
          )}
          {boxed ? (
            <label
              id={label_id}
              htmlFor={box_id}
              className="min-inline-0 flex-1 font-medium"
            >
              {label}
            </label>
          ) : (
            <span id={label_id} className="min-inline-0 flex-1 font-medium">
              {label}
              {state === "error" && on_retry ? (
                <>
                  {" "}
                  <TextButton tone="destructive" onClick={on_retry}>
                    {l.retry}
                  </TextButton>
                </>
              ) : null}
              {state === "unavailable" && on_reload ? (
                <>
                  {" "}
                  <TextButton tone="destructive" onClick={on_reload}>
                    {l.reload}
                  </TextButton>
                </>
              ) : null}
            </span>
          )}
          {provider ? <span className={BY}>{provider}</span> : null}
        </div>
      )}
      <p id={error_id} role="alert" className="field-err mbs-1 empty:hidden">
        {invalid ? l.required : ""}
      </p>
      <span role="status" className="sr-only">
        {said.status}
      </span>
      <span role="alert" className="sr-only">
        {said.alert}
      </span>
    </div>
  );
}

/** load the provider's widget script on the first focus inside the form, so a
 *  form nobody touches costs nothing: spread the result on the `<form>`.
 *  react's onFocus bubbles, as focusin does. */
export function useLoadOnFocus(load: () => void) {
  const requested = useRef(false);
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  const onFocus = useCallback(() => {
    if (requested.current) return;
    requested.current = true;
    latest.current();
  }, []);
  return { onFocus };
}
