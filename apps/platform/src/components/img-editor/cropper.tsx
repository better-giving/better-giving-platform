import {
  createImageCropperController,
  ImageCropper,
  ImageCropperHandle,
  type ImageCropperHandlePosition,
  ImageCropperImage,
  ImageCropperSelection,
  ImageCropperViewport,
} from "@ui-sdk/react/image-cropper";
import { useImperativeHandle, useRef, useState } from "react";
import {
  encode_canvas,
  frame_of,
  get_output_size,
  type ISize,
  paint_crop,
  raster_mime,
} from "./crop-output";

export interface ICropperHandle {
  get_cropped_blob(): Promise<Blob | null>;
}

interface ICropperProps {
  src: string;
  aspect: [number, number];
  /** source file mime; the raster is encoded as this when the canvas can */
  mime: string;
  rounded?: boolean;
  ref?: React.Ref<ICropperHandle>;
}

/** an empty picture of the given size */
const blank = ({ width, height }: ISize) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`)}`;

export function Cropper({ src, aspect, mime, rounded, ref }: ICropperProps) {
  const root_ref = useRef<HTMLDivElement>(null);
  const photo_ref = useRef<HTMLImageElement>(null);
  const [cropper] = useState(createImageCropperController);
  // the library keeps a crop inside its picture, and here a crop can take in
  // the bars beside a photo of another shape (a wide logo saved whole in a
  // square). so its picture is an empty frame of the target shape, as big as
  // it takes to hold the photo, and the photo is drawn under it
  const [frame, set_frame] = useState<ISize>();

  useImperativeHandle(
    ref,
    () => ({
      async get_cropped_blob() {
        const photo = photo_ref.current;
        const crop = cropper.getCrop();
        if (!photo?.complete || !frame || !crop) return null;
        const [out_w, out_h] = get_output_size(aspect);
        const canvas = document.createElement("canvas");
        canvas.width = out_w;
        canvas.height = out_h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        const root = root_ref.current;
        const ground = root ? getComputedStyle(root).backgroundColor : "";
        paint_crop(
          ctx,
          photo,
          { width: photo.naturalWidth, height: photo.naturalHeight },
          {
            frame,
            crop,
            out_w,
            out_h,
            background:
              !ground ||
              ground === "transparent" ||
              ground === "rgba(0, 0, 0, 0)"
                ? "#000101"
                : ground,
          }
        );
        return encode_canvas(canvas, raster_mime(mime));
      },
    }),
    [cropper, frame, aspect, mime]
  );

  return (
    <ImageCropper
      ref={root_ref}
      controller={cropper}
      src={frame && blank(frame)}
      aspectRatio={aspect[0] / aspect[1]}
      shape={rounded ? "circle" : "rectangle"}
      onCropChange={(_, details) => {
        // R would turn the empty frame and not the photo
        if (details.reason === "rotate-key") details.cancel();
      }}
      aria-label="Image"
      className="relative w-full h-full bg-black overflow-hidden touch-none select-none"
    >
      {({ crop }) => (
        <ImageCropperViewport className="relative w-full h-full">
          <img
            ref={photo_ref}
            src={src}
            alt=""
            draggable={false}
            onLoad={({ currentTarget: photo }) => {
              if (!photo.naturalWidth || !photo.naturalHeight) return;
              set_frame(
                frame_of(
                  { width: photo.naturalWidth, height: photo.naturalHeight },
                  aspect
                )
              );
            }}
            className="absolute inset-0 w-full h-full object-contain pointer-events-none select-none"
          />
          <ImageCropperImage alt="" />
          {/* the focus ring is the system's standard 2px --ring at offset 2, but
            here it is drawn over the donor's own photograph behind the scrim,
            so its contrast against the backdrop is whatever they uploaded and
            can fall under the apca Lc 30 a semantic non-text indicator needs.
            the selection edge goes fully opaque white on focus to pair a
            light boundary with the dark-ish blue one: against pale imagery the
            blue reads, against dark imagery the white does. no new token —
            one focus color is all the closed palette has, and inventing a
            second is a design decision, not a fix. */}
          <ImageCropperSelection
            className="border border-white/40 focus-visible:border-white focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 data-[shape=circle]:rounded-full data-dragging:cursor-grabbing!"
            style={{ boxShadow: "0 0 0 9999px rgba(0,0,0,0.5)" }}
          >
            {/* rule-of-thirds grid */}
            <div className="absolute pointer-events-none inset-x-0 inset-y-1/3 border-y border-white/15" />
            <div className="absolute pointer-events-none inset-y-0 inset-x-1/3 border-x border-white/15" />
          </ImageCropperSelection>
          {/* corners: L-brackets; edges: small white dots */}
          {HANDLES.map((position) => (
            <ImageCropperHandle
              key={position}
              position={position}
              // an edge is held anywhere along it, not only by its dot
              style={
                frame && crop
                  ? {
                      width: "ns".includes(position)
                        ? `${(crop.width / frame.width) * 96}%`
                        : undefined,
                      height: "ew".includes(position)
                        ? `${(crop.height / frame.height) * 96}%`
                        : undefined,
                    }
                  : undefined
              }
              className="flex items-center justify-center size-5 -translate-1/2 rounded focus-visible:outline-2 focus-visible:outline-ring"
            >
              <div
                className={
                  CORNER_BORDER[position] ??
                  "size-2 rounded-full bg-white shadow-handle"
                }
              />
            </ImageCropperHandle>
          ))}
        </ImageCropperViewport>
      )}
    </ImageCropper>
  );
}

/** the corners last, so they lie over the ends of the edges */
const HANDLES: ImageCropperHandlePosition[] = [
  "n",
  "e",
  "s",
  "w",
  "nw",
  "ne",
  "se",
  "sw",
];

const CORNER_BORDER: Partial<Record<ImageCropperHandlePosition, string>> = {
  nw: "size-full border-t-[3px] border-l-[3px] border-white",
  ne: "size-full border-t-[3px] border-r-[3px] border-white",
  sw: "size-full border-b-[3px] border-l-[3px] border-white",
  se: "size-full border-b-[3px] border-r-[3px] border-white",
};
