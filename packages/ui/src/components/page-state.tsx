import { Copy } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { BareIconButton } from "./bare-icon-button";
import { useDone } from "./form/field";
import { Spinner } from "./spinner";

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. a column that centres its content in what the user sees:
 *  the first child's top margin and the last child's bottom margin are
 *  auto, so the block takes the free space on both sides, and `safe` lets
 *  content taller than the view start at the top. the view is the viewport
 *  below the bar: `100svh` less `--ds-bar-h` on a bare page, and the flex
 *  <main> of an app shell (which sets `--ds-page-min` to 0) hands it the
 *  rest. the bottom padding is the top's 56px plus `--ds-view-lift` (0.2)
 *  of the view's height, so the block's middle sits at 40% of the view. 20px at the sides, its
 *  parts 8px apart. */
const root_class =
  "flex min-block-[var(--ds-page-min,calc(100svh_-_var(--ds-bar-h,0px)))] inline-full flex-1 flex-col items-center-safe gap-2 px-5 pbs-14 pbe-[calc(--spacing(14)+var(--ds-view-h,calc(100svh_-_var(--ds-bar-h,0px)))*var(--ds-view-lift,0.2))] text-center text-gray-11 [&>:first-child]:mbs-auto [&>:last-child]:mbe-auto";
const title_class =
  "font-display font-bold tracking-tight text-balance outline-none";
/** the title's size: 24px on a 32px line, or the smaller step, 16px on 24px */
const TITLE_SIZE = { md: "text-2xl", sm: "text-base" } as const;

/** an error: 404, 403 or 500. empty and filtered draw no code. */
type Code = "404" | "403" | "500";

/** the reference's fixed words */
export type ReferenceLabels = {
  /** before the value. @default "Reference" */
  reference: string;
  /** the copy button's name. @default "Copy reference" */
  copy: string;
  /** what the status region says once it is copied. @default "Copied" */
  copied: string;
};

const REFERENCE_LABELS: ReferenceLabels = {
  reference: "Reference",
  copy: "Copy reference",
  copied: "Copied",
};

type Content = {
  /** the title: what happened, or what is missing ("No campaigns yet",
   *  "No campaigns match these filters"). */
  title: string;
  /** a sentence under it, 28rem at most. */
  body?: ReactNode;
  /** the buttons: the one way out, or the primary and a secondary. */
  actions?: ReactNode;
  /** one text button on its own row under the actions ("How campaigns
   *  work"). */
  aside?: ReactNode;
  /** the title's element: `h1` where the state is the page (an error),
   *  `h2` under the page's own header (an empty list). @default "h1" */
  heading?: "h1" | "h2";
  /** the title's size: `md` 24px, or `sm` 16px on a 24px line for a state
   *  inside a page whose text stops at 16px. @default "md" */
  titleSize?: "md" | "sm";
  /** move focus to the title once it mounts: the route changed to this
   *  state, and focus would otherwise stay on what was pressed, or on
   *  <body>. */
  focusOnMount?: boolean;
  /** appended last, on the root. */
  classes?: string;
};

type Props =
  | ({
      /** `404` and `403`: a code over the title. `500`: the code, the
       *  title in the destructive ink, `role="alert"`, and the reference. */
      kind: Code;
      /** 500: the incident's reference, selectable, with a copy button. */
      reference?: string;
      /** 500: a retry is in flight (`aria-busy`). Put the Try again button
       *  in flight yourself (`is_loading`). */
      busy?: boolean;
      /** 500: the reference's words. */
      labels?: Partial<ReferenceLabels>;
    } & Content)
  | ({
      /** `empty`: nothing yet. `filtered`: nothing matches the filters. */
      kind: "empty" | "filtered";
    } & Content)
  | {
      /** the page's content on its way: a polite status. */
      kind: "loading";
      /** the line beside the spinner: "Loading campaigns…". */
      line: string;
      classes?: string;
    };

/** a state that fills the content area: an error (404, 403, 500), a list with
 *  nothing in it yet or nothing matching, or content on its way. */
export function PageState(props: Props) {
  return props.kind === "loading" ? (
    <Loading line={props.line} classes={props.classes} />
  ) : (
    <Panel {...props} />
  );
}

function Panel(props: Exclude<Props, { kind: "loading" }>) {
  const {
    kind,
    title,
    body,
    actions,
    aside,
    heading: Heading = "h1",
    titleSize = "md",
    focusOnMount = false,
    classes = "",
  } = props;
  const error = kind === "500";
  const code = kind === "404" || kind === "403" || kind === "500";
  const reference = props.kind === "500" ? props.reference : undefined;
  const busy = props.kind === "500" ? props.busy : undefined;
  const labels = props.kind === "500" ? props.labels : undefined;
  const title_ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnMount) title_ref.current?.focus();
  }, [focusOnMount]);
  const message = (
    <>
      <Heading
        ref={title_ref}
        tabIndex={-1}
        className={`${title_class} ${TITLE_SIZE[titleSize]} ${error ? "text-destructive-subtle-fg" : "text-gray-12"}`}
      >
        {title}
      </Heading>
      {body && (
        <p
          className={`max-inline-112 text-base text-pretty wrap-anywhere [&_code]:rounded [&_code]:bg-gray-3 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.875em] [&_code]:text-gray-12 [&_code]:wrap-anywhere [&_code]:box-decoration-clone [&_code]:select-all ${error ? "text-gray-12" : ""}`}
        >
          {body}
        </p>
      )}
    </>
  );
  return (
    <div aria-busy={busy || undefined} className={`${root_class} ${classes}`}>
      {code && <p className="font-mono text-xs text-gray-11">{kind}</p>}
      {/* the 500's alert is the message alone: the buttons, the reference and
          its status stay out of it, so they are not read as part of it, and
          "Copied" or a retry does not set it off again */}
      {error ? (
        <div role="alert" className="flex flex-col items-center-safe gap-2">
          {message}
        </div>
      ) : (
        message
      )}
      {actions && (
        <div className="mbs-4 flex flex-wrap items-center-safe justify-center-safe gap-3">
          {actions}
        </div>
      )}
      {aside && <p className="mbs-1 text-sm">{aside}</p>}
      {reference && (
        <Reference
          value={reference}
          labels={{ ...REFERENCE_LABELS, ...labels }}
        />
      )}
    </div>
  );
}

/** the incident's reference, in mono, selected whole by one press, and a
 *  copy button that shows done for 2000ms and says so in a status region.
 *  `navigator.clipboard` is absent off a secure origin: the copy then does
 *  nothing, as a refused one does. */
function Reference({
  value,
  labels,
}: {
  value: string;
  labels: ReferenceLabels;
}) {
  const [done, mark] = useDone();
  return (
    <p className="mbs-2 flex items-center-safe gap-1 font-mono text-xs text-gray-11">
      {labels.reference} <span className="select-all">{value}</span>
      <BareIconButton
        aria-label={labels.copy}
        icon={<Copy />}
        size="sm"
        is_done={done}
        onClick={() =>
          navigator.clipboard?.writeText(value).then(mark, () => {})
        }
      />
      <span role="status" className="sr-only">
        {done ? labels.copied : ""}
      </span>
    </p>
  );
}

/** state-card's loading line: the spinner, and the line, drawn from the first
 *  paint but written into the status region after mount, since a live region
 *  announces changes inside it, not what it arrived holding. */
function Loading({ line, classes = "" }: { line: string; classes?: string }) {
  const [announced, set_announced] = useState("");
  useEffect(() => set_announced(line), [line]);
  return (
    <div
      role="status"
      aria-live="polite"
      className={`${root_class} text-sm ${classes}`}
    >
      <Spinner />
      <span>
        <span aria-hidden="true">{line}</span>
        <span className="sr-only">{announced}</span>
      </span>
    </div>
  );
}
