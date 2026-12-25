import {
  createFileInputController,
  FileInput,
  FileInputDropzone,
} from "@ui-sdk/react/file-input";
import { FileText, FileUp, SquareArrowOutUpRight, Trash2 } from "lucide-react";
import type { ReactNode, Ref } from "react";
import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../button";
import { ExtLink } from "../ext-link";
import { DropzoneText, file_name } from "./dropzone-text";
import type { FileOutput, FileSpec } from "./types";

interface Props {
  label?: ReactNode;
  /** accessible name of the drop area, derived from the visible label at the
   * call site. required: a generic name only reads unambiguously when the
   * form holds a single drop area. */
  dropzone_name: string;
  /** undefined until set: a form controller with no default starts here */
  value: FileOutput | undefined;
  onChange: (val: FileOutput) => void;
  disabled?: boolean;
  classes?: string;
  specs: FileSpec;
  /** opts into the document row with Replace and Remove and supplies its format hint */
  document_hint?: string;
  /** shows `document_hint` only while the field holds no file */
  empty_hint?: boolean;
  /** the text and the name of the button that picks another file. without one
   * it reads "Replace" and is named after `dropzone_name` */
  replace_label?: string;
  error?: string;
  /** hands the accepted file to the app's upload endpoint and resolves to the
   * stored url. injected: the endpoint is the app's, not the design system's. */
  upload: (file: File) => Promise<string>;
  /** the link the stored value opens at. injected for the same reason as
   * `upload`: where a stored file is served from is the app's. without it no
   * link renders — a stored value may be a private-store url, which opens
   * nothing on its own. */
  view_href?: (value: string) => string;
  /** where a failed upload goes (sentry, a logger). required: only the
   * person uploading sees the failure, so without this nobody else hears of
   * it. */
  report_error: (err: unknown) => void;
}
/** the form focuses the drop area or Replace. the file input is hidden from
 * assistive technology */
type El = Pick<HTMLElement, "focus">;

const states = ["loading", "invalid-type", "exceeds-size", "failure"];
/** a `value` that is a stored url rather than one of the upload's own states */
const is_url = (v: FileOutput | undefined): v is string =>
  !!v && !states.includes(v);

export function FileDropzone({ ref, ...props }: Props & { ref?: Ref<El> }) {
  const [picker] = useState(createFileInputController);
  const [file, setFile] = useState<File>();
  const root_ref = useRef<HTMLDivElement>(null);
  const dropzone_ref = useRef<HTMLDivElement>(null);
  const error_id = useId();
  const hint_id = useId();
  const replace_ref = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const [replace_err, set_replace_err] = useState<string>();
  const stored =
    props.document_hint && is_url(props.value) ? props.value : undefined;

  const hint =
    props.empty_hint && props.value && props.value !== "failure"
      ? undefined
      : props.document_hint;

  // a pick or removal swaps the focused control; focus stays put when the
  // applicant is on another field while the document uploads
  useLayoutEffect(() => {
    if (!refocus.current) return;
    const active = document.activeElement;
    if (active === document.body || root_ref.current?.contains(active)) {
      (replace_ref.current ?? dropzone_ref.current)?.focus();
    }
    refocus.current = false;
  }, [stored, props.value]);

  useImperativeHandle(
    ref,
    () => ({
      // the root scrolls, not the drop area: scroll-mt-24 lives there and clears
      // the sticky header, and it carries the label the drop area is named for
      focus: () => {
        (replace_ref.current ?? dropzone_ref.current)?.focus({
          preventScroll: true,
        });
        // "start", not "nearest": nearest no-ops when the field is already
        // partly in view, which is the case scroll-mt-24 exists to correct
        root_ref.current?.scrollIntoView({ block: "start" });
      },
    }),
    []
  );

  // uploading is `aria-busy` on the drop area, not a lost tab stop: the user has
  // just activated it, and focus would fall to <body>. the file input itself
  // is disabled meanwhile, so a pick, a drop or a paste does nothing
  const busy = props.value === "loading";

  const update = (value: FileOutput) => {
    if (props.document_hint) {
      refocus.current = !!root_ref.current?.contains(document.activeElement);
    }
    props.onChange(value);
  };

  // a failed Replace leaves the document it was meant to replace in the field
  const keep_stored = (url: string, err: string) => {
    setFile(file);
    set_replace_err(err);
    update(url);
  };

  const handle_accept = async (f: File) => {
    setFile(f);
    set_replace_err(undefined);
    try {
      update("loading");
      update(await props.upload(f));
    } catch (err) {
      props.report_error(err);
      if (stored) keep_stored(stored, `Upload failed for ${f.name}`);
      else update("failure");
    }
  };

  const handle_reject = (f: File, value: "invalid-type" | "exceeds-size") => {
    if (stored) {
      return keep_stored(
        stored,
        value === "invalid-type"
          ? `${f.name} is not an accepted file type`
          : `${f.name} is larger than ${props.specs.mbLimit} MB`
      );
    }
    setFile(f);
    update(value);
  };

  // the picked File is the best name; a value restored from the server
  // arrives as a url with no File behind it, and a bare "loading" has neither
  const subject =
    file?.name || (is_url(props.value) ? file_name(props.value) : "") || "file";
  // one polite region for every transition, always mounted with only its text
  // changing — an element inserted at the same moment as its text is announced
  // unreliably. it sits outside the drop area so it is a status rather than
  // part of the button's name. rejection is polite too, not assertive: it only
  // ever lands right after the user's own action, with nothing else speaking.
  const status = busy
    ? `Uploading ${subject}`
    : props.value === "invalid-type"
      ? `Rejected ${subject}: not an accepted file type`
      : props.value === "exceeds-size"
        ? `Rejected ${subject}: larger than ${props.specs.mbLimit} MB`
        : props.value === "failure"
          ? `Upload failed for ${subject}`
          : stored && replace_err
            ? `${replace_err}. ${subject} is still attached`
            : is_url(props.value)
              ? `Uploaded ${subject}`
              : "";

  const error = props.error || (stored && replace_err);
  const described_by =
    [error && error_id, hint && hint_id].filter(Boolean).join(" ") || undefined;

  return (
    <FileInput
      ref={root_ref}
      controller={picker}
      accept={props.specs.mimeTypes}
      maxSize={props.specs.mbLimit * 1e6}
      disabled={props.disabled || busy}
      // the status line below speaks for every change
      announcement={() => null}
      onValueChange={([f], d) => {
        // it holds nothing: `value` is the caller's, and an empty input lets
        // the same file be picked again
        d.cancel();
        // one file at a time. of several, none is taken rather than the first
        if (f && d.rejected.length === 0) handle_accept(f);
      }}
      onReject={([r]) => {
        if (!r) return;
        if (r.reasons.includes("file-type")) {
          handle_reject(r.file, "invalid-type");
        } else if (r.reasons.includes("file-too-large")) {
          handle_reject(r.file, "exceeds-size");
        }
      }}
      className={`${props.classes ?? ""} scroll-mt-24`}
    >
      {({ dragging }) => (
        <>
          {props.label}
          {!props.document_hint && (
            <p className="text-sm text-gray-11 mb-2">
              Valid types are:{" "}
              {props.specs.mimeTypes
                .map((m) => m.split("/")[1].toUpperCase())
                .join(", ")}
              . File should be less than {props.specs.mbLimit} MB{" "}
            </p>
          )}
          {stored ? (
            <div className="grid min-w-0 gap-2.5">
              {/* no drop area to see here, but one that is mounted stops the browser
              opening a file dropped anywhere on the page. the file is not taken
              as a Replace */}
              <FileInputDropzone hidden />
              <div className="flex min-w-0 items-center gap-3 text-sm">
                <FileText
                  aria-hidden
                  className="size-3.5 shrink-0 text-gray-11"
                />
                <span className="min-w-0 flex-1 truncate font-semibold text-gray-12">
                  {subject}
                </span>
                {props.view_href && (
                  <ExtLink
                    href={props.view_href(stored)}
                    className="link inline-flex shrink-0 items-center gap-1"
                  >
                    View uploaded file
                    <span className="sr-only">{` ${subject}`}</span>
                    <SquareArrowOutUpRight className="size-3.5" aria-hidden />
                  </ExtLink>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button
                  variant="secondary"
                  size="sm"
                  ref={replace_ref}
                  disabled={props.disabled}
                  aria-label={
                    props.replace_label
                      ? undefined
                      : `Replace ${props.dropzone_name}`
                  }
                  aria-describedby={described_by}
                  onClick={() => picker.open()}
                >
                  <FileUp aria-hidden className="size-3" />{" "}
                  {props.replace_label ?? "Replace"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={props.disabled}
                  aria-label={`Remove ${props.dropzone_name}`}
                  aria-describedby={described_by}
                  onClick={() => {
                    refocus.current = true;
                    setFile(undefined);
                    set_replace_err(undefined);
                    props.onChange("");
                  }}
                >
                  <Trash2 aria-hidden className="size-3" /> Remove
                </Button>
              </div>
            </div>
          ) : (
            <FileInputDropzone
              ref={dropzone_ref}
              // the drop area is the button that opens the picker
              role="button"
              tabIndex={props.disabled ? -1 : 0}
              aria-label={props.dropzone_name}
              aria-disabled={props.disabled || undefined}
              // describedby, not invalid/errormessage: neither is global in ARIA 1.2
              // and role="button" supports neither
              aria-describedby={described_by}
              data-invalid={props.error ? "" : undefined}
              aria-busy={busy || undefined}
              onClick={() => picker.open()}
              onKeyDown={(ev) => {
                if (ev.target !== ev.currentTarget) return;
                if (ev.key !== "Enter" && ev.key !== " ") return;
                ev.preventDefault();
                picker.open();
              }}
              className={`relative grid place-items-center rounded border border-dashed border-gray-7 w-full ${props.document_hint ? "min-h-32 max-sm:min-h-28 content-center gap-2 px-4 py-5 text-center text-sm text-gray-11" : "h-45.5"} cursor-pointer
          bg-surface
          focus-within:outline-2 data-dragging:outline-2 outline-ring
          hover:bg-secondary-hover
          aria-busy:bg-gray-3 aria-busy:cursor-progress aria-busy:hover:bg-gray-3
          aria-disabled:bg-gray-3 aria-disabled:pointer-events-none aria-disabled:outline-0
          data-invalid:border-destructive
          `}
            >
              {props.document_hint && !props.value ? (
                <>
                  <FileUp aria-hidden className="size-5" />
                  <span className="font-medium text-gray-12 max-sm:hidden pointer-coarse:hidden">
                    {dragging ? (
                      "Drop the file here"
                    ) : (
                      <>
                        Drop a file here, or{" "}
                        <span className="link">choose a file</span>
                      </>
                    )}
                  </span>
                  <span className="btn btn-secondary btn-sm hidden max-sm:inline-flex pointer-coarse:inline-flex">
                    <FileUp aria-hidden className="size-3" /> Add a file
                  </span>
                </>
              ) : (
                <DropzoneText
                  value={props.value}
                  mbLimit={props.specs.mbLimit}
                />
              )}
            </FileInputDropzone>
          )}

          {/* the link sits outside the button so each has a separate accessible name. */}
          {!stored && is_url(props.value) && props.view_href && (
            <ExtLink
              href={props.view_href(props.value)}
              className="text-sm link mt-1 inline-block"
            >
              View uploaded file
            </ExtLink>
          )}

          <span role="status" className="sr-only">
            {status}
          </span>

          <span id={error_id} className="field-err mt-1 empty:hidden">
            {error}
          </span>
          {hint && (
            <p id={hint_id} className="mt-2 text-sm text-gray-11">
              {hint}
            </p>
          )}
        </>
      )}
    </FileInput>
  );
}
