import { FileUpload, useFileUpload } from "@ark-ui/react/file-upload";
import { FileImage, ImageUp, Trash2 } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "./button";
import { Progress } from "./progress";
import { TextButton } from "./text-button";

/** a file the app holds: the one shown in the preview. */
export type DropzoneFile = {
  name: string;
  /** bytes. absent when the app does not know it: the file row then shows
   *  only what is known (`detail`, or nothing under the name). */
  size?: number;
  /** the preview image's URL; absent, the preview shows the file row alone. */
  src?: string;
  /** the preview image's text alternative. @default "" */
  alt?: string;
  /** after the size on the file row, such as "2400 × 1350". */
  detail?: string;
};

/** a file on its way up: the app reports how far. */
export type DropzoneUpload = {
  name: string;
  size: number;
  /** 0 to 100. absent when the upload reports no progress events: the bar is
   *  then indeterminate, with no percent, and the status reads
   *  `uploading_unknown`. */
  progress?: number;
};

export type DropzoneLabels = {
  /** before the link-styled `choose`: "Drop a file here, or" */
  prompt: string;
  choose: string;
  /** while a file is held over the area */
  dragging: string;
  /** the prompt under 640px or on a coarse pointer, drawn as a button */
  add: string;
  replace: string;
  remove: string;
  cancel: string;
  /** the button after an app `error`, when `on_retry` is given */
  retry: string;
  /** after the size on the uploading row */
  uploading_detail: string;
  /** the progressbar's name */
  progress: (name: string) => string;
  /** the status line in flight, at 0, 25, 50 and 75% */
  uploading: (name: string, pct: number) => string;
  /** the status line in flight when the upload reports no progress. optional
   *  so a full set of words written before it existed still types: it falls
   *  back to "Uploading <name>". */
  uploading_unknown?: (name: string) => string;
  uploaded: (name: string) => string;
  /** a refused file: its type is not in `accept` */
  wrong_type: (file: File, types: string) => string;
  /** a refused file: over `max_size` */
  too_large: (file: File, size: string, limit: string) => string;
  /** a refused drop of more than one file */
  too_many: string;
};

const LABELS: Required<DropzoneLabels> = {
  prompt: "Drop a file here, or",
  choose: "choose a file",
  dragging: "Drop the file to upload",
  add: "Add a file",
  replace: "Replace file",
  remove: "Remove",
  cancel: "Cancel",
  retry: "Try again",
  uploading_detail: "uploading",
  progress: (name) => `Uploading ${name}`,
  uploading: (name, pct) => `Uploading ${name}, ${pct}%`,
  uploading_unknown: (name) => `Uploading ${name}`,
  uploaded: (name) => `Uploaded ${name}`,
  wrong_type: (file, types) => `${file.name} is not a ${types} file.`,
  too_large: (file, size, limit) =>
    `${file.name} is ${size}. The limit is ${limit}.`,
  too_many: "Drop one file at a time.",
};

const figure = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
/** a size as people read it, in decimal units: "8.4 MB", "5 MB", "640 KB" */
export function format_bytes(n: number): string {
  if (n >= 1e6) return `${figure.format(n / 1e6)} MB`;
  if (n >= 1e3) return `${figure.format(n / 1e3)} KB`;
  return `${n} bytes`;
}

const KIND: Record<string, string> = {
  jpeg: "JPEG",
  png: "PNG",
  webp: "WebP",
  gif: "GIF",
  "svg+xml": "SVG",
  avif: "AVIF",
};
/** the accepted types as a list: "PNG, JPEG or WebP" */
export function type_list(accept: string[]): string {
  const names = accept.map((t) => {
    const sub = t.split("/")[1] ?? t;
    return KIND[sub] ?? sub.toUpperCase();
  });
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

type Props = {
  /** names the area */
  label: string;
  /** under the area: the types, the size, the shape it should be. */
  hint?: ReactNode;
  /** true draws the label's star, false "(optional)". */
  required?: boolean;
  /** MIME types the picker offers and a drop is held to.
   *  @default ["image/png", "image/jpeg", "image/webp"] */
  accept?: string[];
  /** the largest file in bytes; a larger one is refused with `too_large`. */
  max_size?: number;
  /** the file the app holds, shown as the preview. */
  file?: DropzoneFile | null;
  /** a file in flight; it wins over `file`. */
  upload?: DropzoneUpload | null;
  /** the app's own message, such as a failed upload. a refused file's
   *  message wins while it is the latest thing that happened. */
  error?: string;
  /** a picked or dropped file that passed `accept` and `max_size`. the item
   *  uploads nothing: start the upload and report it through `upload`. */
  on_select: (file: File) => void;
  /** stop the upload in flight. */
  on_cancel?: () => void;
  /** drop the held file; focus goes back to the empty area. */
  on_remove?: () => void;
  /** draws a "Try again" after an app `error`. */
  on_retry?: () => void;
  /** greyed and inert, but still focusable, so its hint can be read. */
  disabled?: boolean;
  labels?: Partial<DropzoneLabels>;
  /** appended last, on the root. */
  classes?: string;
};

const AREA = [
  "relative grid min-block-32 content-center justify-items-center-safe gap-2 rounded px-4 py-5 text-center text-sm text-gray-11",
  "bg-panel [--ds-dropzone-edge:1px_dashed_var(--input-hover)] [border:var(--ds-dropzone-edge)] cursor-pointer transition-colors duration-fast max-sm:min-block-28",
  "hover:not-aria-disabled:not-aria-busy:bg-gray-4",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  "aria-invalid:border-destructive",
  // the 2px edge takes 1px of the padding, so the box does not move
  "data-dragging:border-2 data-dragging:border-dashed data-dragging:border-ring data-dragging:bg-secondary data-dragging:px-[calc(var(--spacing)*4-1px)] data-dragging:py-[calc(var(--spacing)*5-1px)]",
  "aria-busy:cursor-progress aria-busy:justify-items-stretch aria-busy:border-solid aria-busy:border-hairline aria-busy:bg-card aria-busy:text-start",
  "aria-disabled:cursor-not-allowed aria-disabled:bg-gray-3 aria-disabled:opacity-60",
].join(" ");

/** the file's glyph, its name and its size on one row */
function FileRow({
  name,
  meta,
  children,
}: {
  name: string;
  /** the size and detail that are known, joined; none draws no line */
  meta: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex inline-full min-inline-0 items-center-safe gap-3 text-start text-sm">
      <FileImage aria-hidden="true" className="size-6 shrink-0 text-gray-11" />
      <span className="grid min-inline-0 flex-1 leading-tight">
        <span className="min-inline-0 truncate font-semibold text-gray-12">
          {name}
        </span>
        {meta && <span className="text-xs text-gray-11">{meta}</span>}
      </span>
      {children}
    </div>
  );
}

/** a photo or file field: an area to drop on or press, the upload in flight
 *  with its bar, and the held file as a preview with Replace and Remove. */
export function FileDropzone({
  label,
  hint,
  required,
  accept = ["image/png", "image/jpeg", "image/webp"],
  max_size,
  file,
  upload,
  error,
  on_select,
  on_cancel,
  on_remove,
  on_retry,
  disabled = false,
  labels: own,
  classes = "",
}: Props) {
  const l = { ...LABELS, ...own };
  const uid = useId();
  const label_id = `${uid}label`;
  const hint_id = `${uid}hint`;
  const error_id = `${uid}error`;
  const root = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const replace_button = useRef<HTMLButtonElement>(null);
  const cancel_button = useRef<HTMLButtonElement>(null);
  const [refused, set_refused] = useState("");
  // keys the alert, so the same refusal twice in a row is said twice
  const [refusals, set_refusals] = useState(0);

  const busy = !!upload;
  const previewing = !busy && !!file;
  const message = refused || error || "";
  const refusing = disabled || busy;

  // zag guards the page against a stray drop only while it takes drops; a
  // drop it leaves alone is the browser's "open this file", which leaves the
  // page mid-upload. the area's own drop bubbles here too
  useEffect(() => {
    if (!refusing) return;
    const block = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    };
    document.addEventListener("dragover", block);
    document.addEventListener("drop", block);
    return () => {
      document.removeEventListener("dragover", block);
      document.removeEventListener("drop", block);
    };
  }, [refusing]);

  // a refusal is about the face it was made on: a new file or upload, or the
  // area coming back, takes it away
  const face = `${upload?.name}|${file?.name}|${file?.src}`;
  const [refused_on, set_refused_on] = useState(face);
  if (refused_on !== face) {
    set_refused_on(face);
    set_refused("");
  }

  // a pick, Remove and Cancel each unmount the control that held focus; it
  // moves to what takes that control's place
  const refocus = useRef(false);
  const holds_focus = () => !!root.current?.contains(document.activeElement);

  // how many files the drop or the pick in progress brings. ark counts only
  // the files that pass against its one-file limit, so a valid file dropped
  // with a refused one would be taken; every file of a many-file set is
  // refused instead
  const incoming = useRef(0);

  // the app owns the file: ark is emptied after every pick, or it refuses the
  // same file again as FILE_EXISTS (the retry after Cancel, Remove or a
  // failed upload) and stays silent about a refusal it already holds
  const forget = () => queueMicrotask(() => api.clearFiles());

  const api = useFileUpload({
    accept,
    maxFileSize: max_size,
    allowDrop: !refusing,
    invalid: !!message,
    validate: () => (incoming.current > 1 ? ["TOO_MANY_FILES"] : null),
    onFileAccept: ({ files }) => {
      const [picked] = files;
      if (!picked) return;
      forget();
      set_refused("");
      if (holds_focus()) refocus.current = true;
      on_select(picked);
    },
    onFileReject: ({ files }) => {
      // a file dropped twice in one go is taken once
      const first = files.find(
        (f) => !f.errors.every((e) => e === "FILE_EXISTS")
      );
      if (!first) return;
      forget();
      const { file: refused_file, errors } = first;
      set_refusals((n) => n + 1);
      set_refused(
        errors.includes("TOO_MANY_FILES")
          ? l.too_many
          : errors.includes("FILE_TOO_LARGE") && max_size !== undefined
            ? l.too_large(
                refused_file,
                format_bytes(refused_file.size),
                format_bytes(max_size)
              )
            : errors.includes("FILE_INVALID_TYPE")
              ? l.wrong_type(refused_file, type_list(accept))
              : l.too_many
      );
    },
  });

  useEffect(() => {
    if (!refocus.current) return;
    // focus the reader moved elsewhere in the meantime stays where it is
    const active = document.activeElement;
    if (active && active !== document.body && !root.current?.contains(active)) {
      refocus.current = false;
      return;
    }
    // in flight the next stop is Cancel; the flag holds until the upload ends
    if (busy) {
      (cancel_button.current ?? area.current)?.focus();
      return;
    }
    refocus.current = false;
    (previewing ? replace_button.current : area.current)?.focus();
  }, [previewing, busy]);

  // "Uploaded <name>" once, when the file that was in flight is the one held
  const [done_name, set_done_name] = useState("");
  const in_flight = useRef(upload?.name);
  useEffect(() => {
    const was = in_flight.current;
    in_flight.current = upload?.name;
    if (upload) set_done_name("");
    else if (was && file?.name === was) set_done_name(was);
  }, [upload, file?.name]);

  const status = upload
    ? upload.progress === undefined
      ? l.uploading_unknown(upload.name)
      : l.uploading(upload.name, Math.floor(upload.progress / 25) * 25)
    : done_name
      ? l.uploaded(done_name)
      : "";

  // the area takes no press while disabled or in flight. ark runs this before
  // its own handler and leaves a prevented event alone; a press on Cancel
  // inside the area is the button's
  const hold = (e: MouseEvent | KeyboardEvent) => {
    if (!refusing) return;
    const target = e.target as Element;
    if (target !== e.currentTarget && target.closest("button")) return;
    if ("key" in e && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
  };

  const described =
    [message ? error_id : undefined, hint ? hint_id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <div ref={root} className={`min-inline-0 ${classes}`}>
      <span
        id={label_id}
        className="label mbe-1"
        data-required={required === undefined ? undefined : String(required)}
      >
        {label}
      </span>
      <FileUpload.RootProvider value={api}>
        {previewing && file ? (
          <div className="grid justify-items-start gap-2.5">
            {file.src ? (
              <div className="aspect-video inline-full overflow-clip rounded border border-hairline">
                <img
                  src={file.src}
                  alt={file.alt ?? ""}
                  className="size-full object-cover"
                />
              </div>
            ) : null}
            <FileRow
              name={file.name}
              meta={[
                file.size === undefined ? "" : format_bytes(file.size),
                file.detail ?? "",
              ]
                .filter(Boolean)
                .join(" · ")}
            />
            <div className="flex inline-full flex-wrap items-center-safe gap-x-3 gap-y-2">
              <Button
                ref={replace_button}
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={() => api.openFilePicker()}
              >
                <ImageUp aria-hidden="true" />
                {l.replace}
              </Button>
              {on_remove ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    refocus.current = true;
                    set_refused("");
                    on_remove();
                  }}
                >
                  <Trash2 aria-hidden="true" />
                  {l.remove}
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <FileUpload.Dropzone
            ref={area}
            className={AREA}
            aria-labelledby={label_id}
            aria-describedby={described}
            aria-invalid={message ? true : undefined}
            aria-disabled={disabled || undefined}
            aria-busy={busy || undefined}
            // in flight the area is a group holding Cancel, not a button, and
            // leaves the tab order; focus already on it stays there
            role={busy ? "group" : "button"}
            tabIndex={busy ? -1 : 0}
            onClick={hold}
            onKeyDown={hold}
            // runs before ark's own drop handler, which reads the files later
            onDrop={(e) => {
              incoming.current = e.dataTransfer.files.length;
            }}
          >
            {upload ? (
              <>
                <FileRow
                  name={upload.name}
                  meta={`${format_bytes(upload.size)} · ${l.uploading_detail}`}
                >
                  {on_cancel ? (
                    <TextButton
                      ref={cancel_button}
                      onClick={() => {
                        refocus.current = true;
                        set_refused("");
                        on_cancel();
                      }}
                    >
                      {l.cancel}
                    </TextButton>
                  ) : null}
                </FileRow>
                <Progress
                  value={upload.progress}
                  max={100}
                  label={l.progress(upload.name)}
                  valuetext={(pct) => `${pct}%`}
                />
              </>
            ) : (
              <>
                <ImageUp aria-hidden="true" className="size-6" />
                <span className="font-medium text-gray-12 in-data-dragging:text-accent-12 max-sm:hidden pointer-coarse:hidden">
                  {api.dragging ? (
                    l.dragging
                  ) : (
                    <>
                      {l.prompt}{" "}
                      <span className="font-semibold text-(--link)">
                        {l.choose}
                      </span>
                    </>
                  )}
                </span>
                {/* a phone has no drag source: the prompt is a button's look,
                    and the area itself is still what is pressed */}
                <span className="btn btn-secondary btn-sm hidden max-sm:inline-flex pointer-coarse:inline-flex">
                  <ImageUp aria-hidden="true" />
                  {l.add}
                </span>
              </>
            )}
          </FileUpload.Dropzone>
        )}
        <FileUpload.HiddenInput
          onInput={(e) => {
            incoming.current = e.currentTarget.files?.length ?? 0;
          }}
        />
      </FileUpload.RootProvider>
      <p
        key={refusals}
        id={error_id}
        role="alert"
        className="field-err mbs-1 empty:hidden"
      >
        {message}
        {error && !refused && on_retry ? (
          <>
            {" "}
            <TextButton tone="destructive" onClick={on_retry}>
              {l.retry}
            </TextButton>
          </>
        ) : null}
      </p>
      <span role="status" className="sr-only">
        {status}
      </span>
      {hint ? (
        <p id={hint_id} className="mbs-2 text-sm text-gray-11 break-words">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
