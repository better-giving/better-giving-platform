import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { type UploadKind, uploadFile } from "#/helpers/upload-file";
import { report_error } from "@/errors/report";
import {
  is_stored,
  type IUploadHandle,
  UPLOAD_FAILED,
  type UploadValue,
} from "./types";

/** the last path segment of a stored url, percent-decoded. storage puts 16
 * random hex digits before the extension; the person who picked the file never
 * saw them. */
function file_name(url: string): string {
  const last = (url.split("?")[0].split("/").pop() || url).replace(
    /-[0-9a-f]{16}(?=\.\w+$)/,
    ""
  );
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** a file to send */
interface IOutgoing {
  file: File;
  /** the file as it was picked, when `file` was cut from it */
  picked: File;
}

interface IFailure extends IOutgoing {
  /** what the field was left with */
  left: UploadValue;
  message: string;
  /** the same file could still get through */
  retry: boolean;
}

/** an upload on its way */
interface IFlight {
  abort: AbortController;
  /** what the field held before the upload */
  before: string;
  on_change: (value: UploadValue) => void;
}

/** the server read the file and found a different type inside than its name says */
const is_mismatch = (err: unknown) =>
  err instanceof Response && err.status === 415;

interface IUseUpload {
  kind: UploadKind;
  /** the form can't go without a file: a failed first upload holds its save */
  required?: boolean;
  /** undefined until set: a form controller with no default starts here */
  value: UploadValue | undefined;
  on_change: (value: UploadValue) => void;
  /** the form's own message */
  error?: string;
  disabled?: boolean;
}

/** sends a picked file to storage and reports it as the dropzone's props. a
 * cancelled or failed upload gives the field back the file it held */
export function use_upload({
  kind,
  required,
  value,
  on_change,
  error,
  disabled,
}: IUseUpload) {
  const [sending, set_sending] = useState<File>();
  /** the last file to reach storage. one that fails or is cancelled after it
   * doesn't replace it here, since the field goes back to this one */
  const [arrived, set_arrived] = useState<IOutgoing & { url: string }>();
  const [failed, set_failed] = useState<IFailure>();
  const flight = useRef<IFlight>(null);

  // the form changed the field mid-upload, such as on a reset: the file on its
  // way no longer belongs in it
  useEffect(() => {
    if (value === "loading") return;
    flight.current?.abort.abort();
    flight.current = null;
    set_failed((x) => (x?.left === value ? x : undefined));
  }, [value]);

  // a field that unmounts mid-upload stops the upload and gives the form back the
  // file it held: a form that outlives the field would stay on "loading"
  useEffect(
    () => () => {
      const left = flight.current;
      if (!left) return;
      flight.current = null;
      left.abort.abort();
      left.on_change(left.before);
    },
    []
  );

  async function send(file: File, picked = file) {
    const abort = new AbortController();
    const before = is_stored(value) ? value : "";
    flight.current = { abort, before, on_change };
    set_sending(file);
    set_failed(undefined);
    on_change("loading");
    try {
      const url = await uploadFile(file, kind, abort.signal);
      if (abort.signal.aborted) return;
      set_arrived({ file, picked, url });
      on_change(url);
    } catch (err) {
      if (abort.signal.aborted) return;
      report_error(err);
      const left = before || (required ? "failure" : "");
      const mismatch = is_mismatch(err);
      set_failed({
        file,
        picked,
        left,
        message: mismatch
          ? `${file.name} holds a different type of file than its name says.`
          : UPLOAD_FAILED,
        retry: !mismatch,
      });
      on_change(left);
    }
  }

  const uploading = value === "loading";
  const failure = failed?.left === value ? failed : undefined;
  const stored = is_stored(value) ? value : undefined;
  const held = stored && stored === arrived?.url ? arrived : undefined;
  // the form knows only that the upload failed, and the field knows why
  const message =
    error && error !== UPLOAD_FAILED ? error : (failure?.message ?? error);

  return {
    /** the stored file's url */
    stored,
    /** the browser's own copy of the stored file, when it was sent from here */
    copy: held?.file,
    /** the file `copy` was cut from, or `copy` itself */
    picked: held?.picked,
    name: held?.file.name ?? (stored ? file_name(stored) : ""),
    send,
    dropzone: {
      disabled,
      upload: uploading
        ? { name: sending?.name ?? "file", size: sending?.size ?? 0 }
        : null,
      error: uploading ? undefined : message,
      on_cancel: () => on_change(flight.current?.before ?? ""),
      on_retry:
        failure?.retry && message === failure.message && !disabled
          ? () => void send(failure.file, failure.picked)
          : undefined,
    },
  };
}

/** the handle a form focuses an invalid upload field by. the scroll goes to the
 * field's top: put `root` on an element with `scroll-mt-24`, which clears the
 * sticky header */
export function use_upload_focus(ref: Ref<IUploadHandle> | undefined) {
  const root = useRef<HTMLDivElement>(null);
  const dropzone = useRef<{ focus(options?: FocusOptions): void }>(null);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        dropzone.current?.focus({ preventScroll: true });
        // "start", not "nearest": nearest no-ops when the field is already
        // partly in view
        root.current?.scrollIntoView({ block: "start" });
      },
    }),
    []
  );
  return { root, dropzone };
}
