import { FileUpload, useFileUpload } from "@ark-ui/react/file-upload";
import {
  Crop,
  FileImage,
  FileText,
  FileUp,
  ImageUp,
  Trash2,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Button } from "./button";
import { ExtLink } from "./ext-link";
import { Progress } from "./progress";
import { TextButton } from "./text-button";

/** a file the app holds. */
export type DropzoneFile = {
  name: string;
  /** the image's URL. an image field shows it in the field's shape; absent,
   *  or in a field that takes any type outside image/, the name stands in the
   *  box instead. */
  src?: string;
  /** the image's text alternative. @default "" */
  alt?: string;
  /** Opens a displayed name in a new tab. Image previews ignore this URL. */
  href?: `http://${string}` | `https://${string}`;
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
  /** the prompt under 640px or on a coarse pointer */
  add: string;
  /** the held file's buttons. each one's accessible name ends in the field's
   *  label: "Replace Photo". */
  replace: string;
  crop?: string;
  remove: string;
  cancel: string;
  /** the button after an app `error`, when `on_retry` is given */
  retry: string;
  /** before the size on the uploading row ("Uploading 1.8 MB"), so it starts
   *  with a capital; a shaped area has no row */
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
  /** the size limit in the empty box, with `facts` on. optional for the reason
   *  `uploading_unknown` is: it falls back to "Up to 5 MB". */
  limit?: (size: string) => string;
};

const LABELS: Required<DropzoneLabels> = {
  prompt: "Drop a file here, or",
  choose: "choose a file",
  dragging: "Drop the file to upload",
  add: "Add a file",
  replace: "Replace",
  crop: "Crop",
  remove: "Remove",
  cancel: "Cancel",
  retry: "Try again",
  uploading_detail: "Uploading",
  progress: (name) => `Uploading ${name}`,
  uploading: (name, pct) => `Uploading ${name}, ${pct}%`,
  uploading_unknown: (name) => `Uploading ${name}`,
  uploaded: (name) => `Uploaded ${name}`,
  wrong_type: (file, types) => `${file.name} is not a ${types} file.`,
  too_large: (file, size, limit) =>
    `${file.name} is ${size}. The limit is ${limit}.`,
  too_many: "Drop one file at a time.",
  limit: (size) => `Up to ${size}`,
};

/** the refusals' words with `facts` on: a list that starts with a name such as
 *  "image", "Excel" or "SVG" takes "an", and the two sizes can round to one
 *  figure */
const FACTS_LABELS: Pick<DropzoneLabels, "wrong_type" | "too_large"> = {
  wrong_type: (file, types) =>
    `${file.name} is not ${/^(AVIF|SVG|RTF|Excel|image)\b/.test(types) ? "an" : "a"} ${types} file.`,
  too_large: (file, size, limit) =>
    size === limit
      ? `${file.name} is just over the ${limit} limit.`
      : `${file.name} is ${size}, over the ${limit} limit.`,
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
const type_name = (type: string) => {
  const sub = type.split("/")[1] ?? type;
  return KIND[sub] ?? sub.toUpperCase();
};
const join_names = (names: string[]) =>
  names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
/** the accepted types as a list: "PNG, JPEG or WebP" */
export function type_list(accept: string[]): string {
  return join_names(accept.map(type_name));
}

/** the names `facts` adds, by whole type. apart from KIND, whose words an app
 *  that calls `type_list` already shows */
const FACT_KIND: Record<string, string> = {
  "application/msword": "Word",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "Word",
  "application/vnd.ms-excel": "Excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "application/vnd.ms-powerpoint": "PowerPoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "PowerPoint",
  "text/plain": "TXT",
  "image/jpg": "JPEG",
  "image/*": "image",
};
const fact_names = (accept: string[]) => [
  ...new Set(accept.map((type) => FACT_KIND[type] ?? type_name(type))),
];
/** the types as the box writes them, where any image is a kind of its own */
const types_fact = (accept: string[]) =>
  join_names(
    fact_names(accept).map((name, i) =>
      name === "image" ? (i === 0 ? "Any image" : "any image") : name
    )
  );

type Props = {
  /** names the area */
  label: string;
  /** draws the accepted types and the size limit inside the empty box, and
   *  the picture's dimensions in the app's own phrase: "Best at 1584 × 396 px"
   *  advises, "At least 1200 px wide" is a rule. the field does not measure a
   *  picture, so `dimensions` refuses nothing. @default false */
  facts?: boolean | { dimensions: string };
  /** under the area: the types, the size, the shape it should be. with `facts`
   *  on it is the app's own sentence and stands under the label. */
  hint?: ReactNode;
  /** true draws the label's star, false "(optional)". */
  required?: boolean;
  /** MIME types the picker offers and a drop is held to.
   *  @default ["image/png", "image/jpeg", "image/webp"] */
  accept?: string[];
  /** the largest file in bytes; a larger one is refused with `too_large`. */
  max_size?: number;
  /** an image field's shape, width over height, such as 4 for a banner or 1
   *  for a logo: the empty area, the upload and the held image all take it.
   *  over 1 it fills the field; 1 and under is a 192px box, 112px under 640px
   *  unless `facts` is on. absent, the area is the plain one and a held image
   *  is 16:9. a field that takes any type outside image/ ignores it. */
  aspect?: number;
  /** an image field for a round picture: `aspect` 1, drawn as a circle. */
  round?: boolean;
  /** the file the app holds. */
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
  /** draws Crop beside a held image: open the app's cropper on it. */
  on_crop?: () => void;
  /** drop the held file; focus goes back to the empty area. */
  on_remove?: () => void;
  /** draws a "Try again" after an app `error`. */
  on_retry?: () => void;
  /** greyed and inert, but still focusable, so its hint can be read. */
  disabled?: boolean;
  labels?: Partial<DropzoneLabels>;
  /** `focus()` goes to the empty box, to Cancel in flight, or to a held file's
   *  Replace. with no Cancel, or with Replace disabled, it goes to the group. */
  ref?: Ref<{ focus(options?: FocusOptions): void }>;
  /** appended last, on the root. */
  classes?: string;
};

/** the dashed box, full literal class strings: the empty area and a held
 *  file's name stand in the same one */
const BOX =
  "relative grid [align-content:safe_center] justify-items-center-safe px-4 text-center text-sm text-gray-11 bg-panel [--ds-dropzone-edge:1px_dashed_var(--input-hover)] [border:var(--ds-dropzone-edge)]";

// the 2px edge takes 1px of the padding, so the box does not move
const DRAG =
  "data-dragging:border-2 data-dragging:border-dashed data-dragging:border-ring data-dragging:bg-secondary data-dragging:px-[calc(var(--spacing)*4-1px)]";

const PAD = "py-5 data-dragging:py-[calc(var(--spacing)*5-1px)]";
/** less padding, so the plain box keeps its height with the facts in it */
const FACTS_PAD = "py-3 data-dragging:py-[calc(var(--spacing)*3-1px)]";
/** a circle narrows at the foot: its lines sit 8px higher */
const FACTS_PAD_CIRCLE =
  "pbs-1 pbe-5 data-dragging:pbs-[calc(var(--spacing)-1px)] data-dragging:pbe-[calc(var(--spacing)*5-1px)]";
/** on a phone the glyph stands beside the prompt, which saves the line the
 *  facts need */
const FACTS_ROW =
  "max-sm:flex max-sm:flex-wrap max-sm:justify-center-safe max-sm:items-center-safe";

const AREA = [
  BOX,
  "gap-2 cursor-pointer transition-colors duration-fast",
  "hover:not-aria-disabled:not-aria-busy:bg-gray-4 active:not-aria-disabled:not-aria-busy:bg-gray-5",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  "aria-invalid:border-destructive",
  DRAG,
  "aria-busy:cursor-progress aria-busy:border-solid aria-busy:border-hairline aria-busy:bg-card",
  "aria-disabled:cursor-not-allowed aria-disabled:bg-gray-3 aria-disabled:opacity-60",
].join(" ");

const HEIGHT = "min-block-32 max-sm:min-block-28";

/** the area with no shape of its own; in flight its rows start at the edge */
const PLAIN = `${HEIGHT} aria-busy:justify-items-stretch aria-busy:text-start`;

/** a phone banner needs room for the glyph and prompt. the ratio
 *  is a floor: content taller than it grows the box */
const WIDE =
  "aspect-(--ds-dropzone-aspect) max-sm:px-3 max-sm:py-2 max-sm:data-dragging:px-[calc(var(--spacing)*3-1px)] max-sm:data-dragging:py-[calc(var(--spacing)*2-1px)]";

const SQUARE = "aspect-(--ds-dropzone-aspect) inline-48 max-inline-full";
/** the facts do not fit at 112px, and a box that grew once empty would jump,
 *  so a field with `facts` on leaves this off in every state */
const SQUARE_PHONE = "max-sm:inline-28";

/** the name in the held box, one line cut with an ellipsis */
const NAME = "min-inline-0 truncate";

/** the upload in flight: the file's glyph, its name and its size on one row */
function FileRow({
  name,
  meta,
  documents,
  children,
}: {
  name: string;
  meta: string;
  /** the field takes a type outside image/: a document glyph */
  documents: boolean;
  children?: ReactNode;
}) {
  const Glyph = documents ? FileText : FileImage;
  return (
    <div className="flex inline-full min-inline-0 items-center-safe gap-3 text-start text-sm">
      <Glyph aria-hidden="true" className="size-6 shrink-0 text-gray-11" />
      <span className="grid min-inline-0 flex-1 leading-tight">
        <span className="min-inline-0 truncate font-semibold text-gray-12">
          {name}
        </span>
        <span className="text-xs text-gray-11">{meta}</span>
      </span>
      {children}
    </div>
  );
}

/** a file or image field: an area to drop on or press, the upload in flight
 *  with its bar, and the held file. a file is its name in the same dashed box
 *  over Replace and Remove; an image is the picture in the field's own shape
 *  over Replace, Crop and Remove. */
export function FileDropzone({
  label,
  facts = false,
  hint,
  required,
  accept = ["image/png", "image/jpeg", "image/webp"],
  max_size,
  aspect,
  round = false,
  file,
  upload,
  error,
  on_select,
  on_cancel,
  on_crop,
  on_remove,
  on_retry,
  disabled = false,
  labels: own,
  ref,
  classes = "",
}: Props) {
  const l = { ...LABELS, ...(facts ? FACTS_LABELS : undefined), ...own };
  const uid = useId();
  const label_id = `${uid}label`;
  const hint_id = `${uid}hint`;
  const error_id = `${uid}error`;
  const facts_id = `${uid}facts`;
  const root = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const replace_button = useRef<HTMLButtonElement>(null);
  const cancel_button = useRef<HTMLButtonElement>(null);
  const [refused, set_refused] = useState("");
  // keys the alert, so the same refusal twice in a row is said twice
  const [refusals, set_refusals] = useState(0);

  // a field that takes any type outside image/ draws document glyphs
  const documents = accept.some((t) => !t.startsWith("image/"));
  const Up = documents ? FileUp : ImageUp;
  const shape = documents ? undefined : round ? 1 : aspect;
  const square = shape !== undefined && shape <= 1;
  const circle = round && !documents;
  // a file field never shows a picture, even when the file it holds is one
  const picture = documents ? undefined : file?.src;
  const busy = !!upload;
  const previewing = !busy && !!file;
  const message = refused || error || "";
  const refusing = disabled || busy;

  const types = facts ? types_fact(accept) : "";
  const limit =
    facts && max_size !== undefined ? l.limit(format_bytes(max_size)) : "";
  const dimensions = typeof facts === "object" ? facts.dimensions.trim() : "";
  const more = limit || dimensions;
  const shown_facts = !busy && !previewing && !!(types || more);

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
  const face = `${upload?.name}|${file?.name}|${file?.src}|${file?.href}`;
  const [refused_on, set_refused_on] = useState(face);
  if (refused_on !== face) {
    set_refused_on(face);
    set_refused("");
  }

  // follow focus through a pick, Remove and Cancel, unless the reader has put
  // it on a control outside this field
  const refocus = useRef(false);
  const holds_focus = () => !!root.current?.contains(document.activeElement);

  // read off the page when called, so one handle serves every state
  useImperativeHandle(
    ref,
    () => ({
      focus(options) {
        // focus put on an upload moves on when it ends, as a pick's does
        if (area.current?.ariaBusy === "true") refocus.current = true;
        const replace = replace_button.current;
        (
          cancel_button.current ??
          (replace?.disabled ? null : replace) ??
          area.current
        )?.focus(options);
      },
    }),
    []
  );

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
              ? l.wrong_type(
                  refused_file,
                  facts ? join_names(fact_names(accept)) : type_list(accept)
                )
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
    // a disabled Replace cannot take focus: the group does
    const replace = previewing ? replace_button.current : null;
    (replace?.disabled === false ? replace : area.current)?.focus();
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
    : done_name && done_name === file?.name
      ? l.uploaded(done_name)
      : "";

  const described =
    [
      message ? error_id : undefined,
      hint ? hint_id : undefined,
      shown_facts ? facts_id : undefined,
    ]
      .filter(Boolean)
      .join(" ") || undefined;

  // the field's name tells one field's Replace from the next by Tab and in a
  // list of buttons; the visible word comes first for voice control
  const actions = (
    <div
      className={`flex flex-wrap items-center-safe [&>button:enabled]:cursor-pointer gap-x-3 gap-y-2 ${picture ? "inline-full" : "justify-center-safe"}`}
    >
      <Button
        ref={replace_button}
        variant="secondary"
        size="sm"
        disabled={disabled}
        aria-label={`${l.replace} ${label}`}
        onClick={() => api.openFilePicker()}
      >
        <Up aria-hidden="true" />
        {l.replace}
      </Button>
      {picture && on_crop ? (
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          aria-label={`${l.crop} ${label}`}
          onClick={on_crop}
        >
          <Crop aria-hidden="true" />
          {l.crop}
        </Button>
      ) : null}
      {on_remove ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={`${l.remove} ${label}`}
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
  );

  const cancel = on_cancel ? (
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
  ) : null;

  return (
    <div
      ref={root}
      className={`min-inline-0 ${classes}`}
      style={
        shape === undefined
          ? undefined
          : ({ "--ds-dropzone-aspect": shape } as CSSProperties)
      }
    >
      <span
        id={label_id}
        className={facts && hint ? "label" : "label mbe-1"}
        data-required={required === undefined ? undefined : String(required)}
      >
        {label}
      </span>
      {facts && hint ? (
        <p id={hint_id} className="text-gray-11 text-sm mbe-2 break-words">
          {hint}
        </p>
      ) : null}
      <FileUpload.RootProvider value={api}>
        <FileUpload.Dropzone
          ref={area}
          disableClick={refusing || previewing}
          onFocus={(event) => {
            // A crop dialog can restore focus after the picker has become a group.
            if (
              previewing &&
              picture &&
              on_crop &&
              event.target === event.currentTarget
            )
              replace_button.current?.focus();
          }}
          onKeyDown={(event) => {
            if (
              refusing &&
              event.target === event.currentTarget &&
              event.key === " "
            )
              event.preventDefault();
          }}
          role={busy || previewing ? "group" : "button"}
          tabIndex={busy || previewing ? -1 : 0}
          aria-labelledby={label_id}
          aria-describedby={described}
          aria-invalid={!busy && !previewing && message ? true : undefined}
          aria-disabled={disabled && !previewing ? true : undefined}
          aria-busy={busy || undefined}
          className={
            previewing
              ? picture
                ? "grid grid-cols-1 justify-items-start gap-2.5"
                : `${BOX} ${HEIGHT} ${DRAG} ${PAD} rounded grid-cols-1 gap-2.5 data-invalid:border-destructive`
              : `${AREA} ${shape === undefined ? PLAIN : square ? SQUARE : WIDE} ${square && !facts ? SQUARE_PHONE : ""} ${shown_facts ? `${circle ? FACTS_PAD_CIRCLE : FACTS_PAD} ${square ? "" : FACTS_ROW}` : PAD} ${circle ? "rounded-full" : "rounded"}`
          }
          // runs before ark's own drop handler, which reads the files later
          onDrop={(e) => {
            incoming.current = e.dataTransfer.files.length;
          }}
        >
          {previewing && file ? (
            <>
              {picture ? (
                <div
                  className={`aspect-[var(--ds-dropzone-aspect,16/9)] max-inline-full overflow-clip border border-hairline bg-panel in-data-dragging:border-ring ${square ? `inline-48 ${facts ? "" : SQUARE_PHONE}` : "inline-full"} ${circle ? "rounded-full" : "rounded"}`}
                >
                  <img
                    src={picture}
                    alt={file.alt ?? ""}
                    className="size-full object-cover"
                  />
                </div>
              ) : file.href ? (
                // the press area reaches 24px up into the box's empty space, so
                // a finger has 44px without covering the buttons under the name
                <ExtLink
                  href={file.href}
                  classes="relative inline-flex min-inline-0 max-inline-full items-center-safe font-normal [&>svg]:shrink-0 after:absolute after:inset-x-0 after:-inset-bs-6 after:inset-be-0"
                >
                  <span title={file.name} className={NAME}>
                    {file.name}
                  </span>
                </ExtLink>
              ) : (
                <span className="inline-flex min-inline-0 max-inline-full items-center-safe font-normal text-gray-12">
                  <span title={file.name} className={NAME}>
                    {file.name}
                  </span>
                </span>
              )}
              {actions}
            </>
          ) : upload ? (
            <>
              {shape === undefined ? (
                <FileRow
                  name={upload.name}
                  meta={`${l.uploading_detail} ${format_bytes(upload.size)}`}
                  documents={documents}
                >
                  {cancel}
                </FileRow>
              ) : null}
              <Progress
                value={upload.progress}
                max={100}
                label={l.progress(upload.name)}
                valuetext={(pct) => `${pct}%`}
                show_percent={shape === undefined}
                classes={shape === undefined ? "" : "inline-full max-inline-48"}
              />
              {shape === undefined ? null : cancel}
            </>
          ) : (
            <>
              <Up
                aria-hidden="true"
                className={
                  shown_facts && !square ? "size-6 max-sm:size-5" : "size-6"
                }
              />
              <span
                className={`font-medium text-gray-12 in-data-dragging:text-accent-12 max-sm:hidden pointer-coarse:hidden ${shown_facts && square ? "max-inline-34 text-balance" : ""}`}
              >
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
              {/* The whole area opens the picker, including the touch prompt. */}
              <span className="hidden font-semibold text-(--link) max-sm:inline-flex pointer-coarse:inline-flex">
                {l.add}
              </span>
              {shown_facts ? (
                <div
                  id={facts_id}
                  className="grid justify-items-center-safe gap-1 inline-full text-xs text-gray-12 break-words text-balance"
                >
                  {/* the hidden full stops part the facts in the description */}
                  {types ? (
                    <span>
                      {types}
                      {more ? <span className="sr-only">. </span> : null}
                    </span>
                  ) : null}
                  {more ? (
                    <span
                      className={
                        square
                          ? "grid justify-items-center-safe gap-1"
                          : "flex flex-wrap justify-center-safe gap-x-4 gap-y-1"
                      }
                    >
                      {limit ? (
                        <span className="font-medium text-gray-11">
                          {limit}
                          {dimensions ? (
                            <span className="sr-only">. </span>
                          ) : null}
                        </span>
                      ) : null}
                      {dimensions ? (
                        <span className="text-gray-11">{dimensions}</span>
                      ) : null}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </FileUpload.Dropzone>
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
        // no edge turns red on a held picture, which has no box, or during an
        // upload, so the error's words are
        className={`field-err mbs-1 empty:hidden wrap-anywhere ${facts ? "flex flex-wrap gap-x-3" : ""} ${busy || (previewing && picture) ? "text-destructive-subtle-fg" : ""}`}
      >
        {facts && message ? (
          <span className="min-inline-0">{message}</span>
        ) : (
          message
        )}
        {error && !refused && on_retry ? (
          <>
            {facts ? null : " "}
            <TextButton tone="primary" onClick={on_retry}>
              {l.retry}
            </TextButton>
          </>
        ) : null}
      </p>
      <span role="status" className="sr-only">
        {status}
      </span>
      {hint && !facts ? (
        <p id={hint_id} className="mbs-2 text-xs text-gray-11 break-words">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
