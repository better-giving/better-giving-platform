import { FileDropzone } from "@better-giving/ui";
import type { ReactNode, Ref } from "react";
import { use_hydrated } from "#/hooks/use-hydrated";
import { doc_href } from "@/docs";
import type { IUploadHandle, IUploadSpec, UploadValue } from "./types";
import { use_upload, use_upload_focus } from "./use-upload";

interface IDocUpload {
  ref?: Ref<IUploadHandle>;
  label: string;
  /** a sentence under the label. the box states the types and the limit */
  hint?: ReactNode;
  required?: boolean;
  value: UploadValue | undefined;
  on_change: (value: UploadValue) => void;
  spec: IUploadSpec;
  error?: string;
  disabled?: boolean;
  classes?: string;
}

/** a document field: the file goes to private storage, and its name opens it */
export function DocUpload({
  ref,
  label,
  hint,
  required,
  value,
  on_change,
  spec,
  error,
  disabled,
  classes = "",
}: IDocUpload) {
  const { root, dropzone } = use_upload_focus(ref);
  const upload = use_upload({
    kind: "document",
    required,
    value,
    on_change,
    error,
    disabled,
  });
  // the link is absolute, and the server's html can't name the origin
  const hydrated = use_hydrated();
  const href =
    hydrated && upload.stored
      ? (doc_href(upload.stored, window.location.origin) as `https://${string}`)
      : undefined;

  return (
    <div ref={root} className={`min-w-0 scroll-mt-24 ${classes}`}>
      <FileDropzone
        {...upload.dropzone}
        ref={dropzone}
        label={label}
        hint={hint}
        required={required}
        facts
        accept={spec.types}
        max_size={spec.max_size}
        file={upload.stored ? { name: upload.name, href } : null}
        on_select={(file) => void upload.send(file)}
        on_remove={() => on_change("")}
      />
    </div>
  );
}
