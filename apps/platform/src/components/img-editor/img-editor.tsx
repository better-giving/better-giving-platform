import { FileDropzone, use_ask } from "@better-giving/ui";
import { useEffect, useMemo, useState } from "react";
import { use_upload, use_upload_focus } from "#/components/upload/use-upload";
import { get_output_size } from "./crop-output";
import { type IImgCropperProps, ImgCropper } from "./img-cropper";
import type { IImgEditor } from "./types";

/** a url for a file the browser holds */
function use_object_url(file: File | undefined): string | undefined {
  const url = useMemo(() => file && URL.createObjectURL(file), [file]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return url;
}

/** the picture can't be drawn */
function use_broken(src: string | undefined): boolean {
  const [broken, set_broken] = useState<string>();
  useEffect(() => {
    if (!src) return;
    const probe = new Image();
    probe.onerror = () => set_broken(src);
    probe.src = src;
    return () => {
      probe.onerror = null;
    };
  }, [src]);
  return !!src && broken === src;
}

/** a picture field: a picked file is cropped to the spec's `aspect`, when it
 * has one, then uploaded */
export function ImgEditor({
  ref,
  label,
  hint,
  required,
  add,
  spec,
  value,
  saved = "",
  clearable = false,
  on_change,
  disabled,
  error,
  classes = "",
}: IImgEditor) {
  const ask = use_ask();
  const { root, dropzone } = use_upload_focus(ref);
  const upload = use_upload({
    kind: "image",
    required,
    value,
    on_change,
    error,
    disabled,
  });
  const { stored, copy, picked } = upload;
  const { aspect, rounded } = spec;

  const src = use_object_url(copy) ?? stored;
  const broken = use_broken(src);

  async function crop_and_send(input: File, aspect: [number, number]) {
    const cropped = await ask<File, IImgCropperProps>(
      ImgCropper,
      {
        input,
        aspect,
        rounded,
        // the button that opened the cropper is gone once the upload starts:
        // focus goes to the field's Cancel, and the dropzone moves it on from
        // there when the upload ends
        focus_after_save: () => {
          dropzone.current?.focus();
          return document.activeElement as HTMLElement | null;
        },
      },
      // one slot keeps a double press to one cropper
      { key: "img-cropper" }
    );
    // dismissed: the field keeps what it holds
    if (!cropped) return;
    await upload.send(cropped, input);
  }

  const reverts = !!saved && stored !== saved;
  const [w, h] = aspect ? get_output_size(aspect) : [];

  return (
    <div ref={root} className={`min-w-0 scroll-mt-24 ${classes}`}>
      <FileDropzone
        {...upload.dropzone}
        ref={dropzone}
        label={label}
        hint={hint}
        required={required}
        facts={w ? { dimensions: `Best at ${w} × ${h} px` } : true}
        accept={spec.types}
        max_size={spec.max_size}
        aspect={aspect && aspect[0] / aspect[1]}
        round={rounded}
        file={
          stored ? { name: upload.name, src: broken ? undefined : src } : null
        }
        on_select={(file) =>
          void (aspect ? crop_and_send(file, aspect) : upload.send(file))
        }
        on_crop={
          aspect && picked
            ? () => void crop_and_send(picked, aspect)
            : undefined
        }
        on_remove={
          reverts
            ? () => {
                on_change(saved);
                // only a `clearable` field draws Remove on the saved picture,
                // so focus moves to Replace
                dropzone.current?.focus();
              }
            : clearable || !saved
              ? () => on_change("")
              : undefined
        }
        labels={{ add }}
      />
    </div>
  );
}
