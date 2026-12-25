import { FileUpload, useFileUpload } from "@ark-ui/react/file-upload";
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
   * call site. required: zag's generic "dropzone" only reads unambiguously
   * when the form holds a single one. */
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
/** the form focuses the drop area or Replace. zag hides the file input from
 * assistive technology */
type El = Pick<HTMLElement, "focus">;

const states = ["loading", "invalid-type", "exceeds-size", "failure"];
/** a `value` that is a stored url rather than one of the machine's own states */
const is_url = (v: FileOutput | undefined): v is string =>
  !!v && !states.includes(v);

export function FileDropzone({ ref, ...props }: Props & { ref?: Ref<El> }) {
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

  // uploading is `aria-busy`, not `disabled`. routing it through zag's
  // `disabled` strips the drop area's tabIndex mid-interaction, so the
  // element the user had just activated left the tab order and focus fell to
  // <body>. zag offers no busy state — `readOnly` and `disableClick` drop
  // tabIndex too (and `disableClick` swaps role=button for role=application) —
  // so the machine is left alone and the window is guarded here instead.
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

  const handle_accept = async (files: File[]) => {
    if (busy) return;
    const f = files[0];
    if (!f) return;
    setFile(f);
    set_replace_err(undefined);
    try {
      update("loading");
      update(await props.upload(f));
    } catch (err) {
      props.report_error(err);
      if (stored) keep_stored(stored, `Upload failed for ${f.name}`);
      else update("failure");
    } finally {
      // zag keeps the accepted File and rejects an identical re-pick as
      // FILE_EXISTS — and fires that rejection only when it differs from the
      // last one, so a held file swallows every repeat after the first. holding
      // nothing makes each pick a fresh accept. the clear re-enters here with
      // `[]`, which the `!f` guard above absorbs.
      api.clearFiles();
    }
  };

  // the machine's own File is the best name; a value restored from the server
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

  const api = useFileUpload({
    translations: { dropzone: props.dropzone_name },
    accept: props.specs.mimeTypes,
    maxFileSize: props.specs.mbLimit * 1e6,
    maxFiles: 1,
    disabled: props.disabled,
    allowDrop: !busy,
    invalid: !!props.error,
    onFileAccept: (d) => handle_accept(d.files),
    onFileReject: (d) => {
      if (busy) return;
      const f = d.files[0];
      const codes = f?.errors ?? [];
      if (stored && codes.includes("FILE_INVALID_TYPE")) {
        return keep_stored(
          stored,
          `${f.file.name} is not an accepted file type`
        );
      }
      if (stored && codes.includes("FILE_TOO_LARGE")) {
        return keep_stored(
          stored,
          `${f.file.name} is larger than ${props.specs.mbLimit} MB`
        );
      }
      if (f) setFile(f.file);
      if (codes.includes("FILE_INVALID_TYPE")) {
        return update("invalid-type");
      }
      if (codes.includes("FILE_TOO_LARGE")) {
        return update("exceeds-size");
      }
    },
  });

  return (
    <FileUpload.RootProvider
      value={api}
      ref={root_ref}
      className={`${props.classes ?? ""} scroll-mt-24`}
      // zag cancels stray drops outside the root and leaves those inside it to
      // the drop area, so the browser would open a file dropped on the rest
      onDrop={(ev) => ev.preventDefault()}
    >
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
          <div className="flex min-w-0 items-center gap-3 text-sm">
            <FileText aria-hidden className="size-3.5 shrink-0 text-gray-11" />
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
              onClick={() => api.openFilePicker()}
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
                // zag reports a refused file only when it differs from the last
                // one it holds, so a refused Replace would mute the same pick
                api.clearFiles();
                props.onChange("");
              }}
            >
              <Trash2 aria-hidden className="size-3" /> Remove
            </Button>
          </div>
        </div>
      ) : (
        <FileUpload.Dropzone
          ref={dropzone_ref}
          // describedby, not invalid/errormessage: neither is global in ARIA 1.2
          // and role="button" supports neither. the
          // destructive border comes from zag's data-invalid off `invalid` above.
          aria-describedby={described_by}
          aria-busy={busy || undefined}
          // zag's own click/keydown handlers bail on a defaultPrevented event, so
          // this is the machine's documented way to refuse an activation without
          // taking the element out of the tab order
          onClickCapture={(ev) => {
            if (busy) ev.preventDefault();
          }}
          onKeyDownCapture={(ev) => {
            if (
              busy &&
              (!props.document_hint || ev.key === " " || ev.key === "Enter")
            )
              ev.preventDefault();
          }}
          className={`relative grid place-items-center rounded border border-dashed border-gray-7 w-full ${props.document_hint ? "min-h-32 max-sm:min-h-28 content-center gap-2 px-4 py-5 text-center text-sm text-gray-11" : "h-45.5"} cursor-pointer
          bg-surface
          focus-within:outline-2 data-dragging:outline-2 outline-ring
          hover:bg-secondary-hover
          aria-busy:bg-gray-3 aria-busy:cursor-progress aria-busy:hover:bg-gray-3
          data-disabled:bg-gray-3 data-disabled:pointer-events-none data-disabled:outline-0
          data-invalid:border-destructive
          `}
        >
          {!props.document_hint && <FileUpload.HiddenInput />}
          {props.document_hint && !props.value ? (
            <>
              <FileUp aria-hidden className="size-5" />
              <span className="font-medium text-gray-12 max-sm:hidden pointer-coarse:hidden">
                {api.dragging ? (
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
            <DropzoneText value={props.value} mbLimit={props.specs.mbLimit} />
          )}
        </FileUpload.Dropzone>
      )}
      {props.document_hint && <FileUpload.HiddenInput />}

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
    </FileUpload.RootProvider>
  );
}
