import { upload_limits } from "@/constants/upload";

const OUTPUT_SIZES: Record<string, [number, number]> = {
  "1/1": [315, 315],
  "2/1": [792, 396],
  "4/1": [1584, 396],
};

export function get_output_size(aspect: [number, number]): [number, number] {
  return (
    OUTPUT_SIZES[`${aspect[0]}/${aspect[1]}`] ?? [
      aspect[0] * 396,
      aspect[1] * 396,
    ]
  );
}

/** canvas can re-encode these. svg (and anything else) becomes a png raster. */
export function raster_mime(input_type: string): string {
  if (
    input_type === "image/jpeg" ||
    input_type === "image/png" ||
    input_type === "image/webp"
  ) {
    return input_type;
  }
  return "image/png";
}

/** keep an extension the upload route already accepts for this mime. */
export function name_for(original: string, mime: string): string {
  const allowed = upload_limits.types[mime] ?? [".png"];
  const slash = Math.max(original.lastIndexOf("/"), original.lastIndexOf("\\"));
  const base = (slash >= 0 ? original.slice(slash + 1) : original).replace(
    /^\.+/,
    ""
  );
  const dot = base.lastIndexOf(".");
  const stem = (dot > 0 ? base.slice(0, dot) : base) || "image";
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : "";
  const next = allowed.includes(ext) ? ext : (allowed[0] ?? ".png");
  return `${stem}${next}`;
}

export function file_from_crop(blob: Blob, original_name: string): File {
  const mime = (blob.type || "image/png").split(";")[0]!.trim().toLowerCase();
  return new File([blob], name_for(original_name, mime), { type: mime });
}

export interface ISize {
  width: number;
  height: number;
}

/**
 * the smallest box of the target aspect that holds the whole photo. the photo
 * sits in its middle at its own size, with bars on two sides when its shape is
 * another one. a crop is measured in it, in the photo's own pixels.
 */
export function frame_of(photo: ISize, aspect: [number, number]): ISize {
  const ratio = aspect[0] / aspect[1];
  return photo.width / photo.height > ratio
    ? { width: photo.width, height: photo.width / ratio }
    : { width: photo.height * ratio, height: photo.height };
}

interface IPaintCrop {
  frame: ISize;
  /** in the frame, at the output's aspect to the nearest pixel */
  crop: ISize & { x: number; y: number };
  out_w: number;
  out_h: number;
  /** the cropper's ground, so letterbox matches the preview */
  background: string;
}

/**
 * paint the crop window the way the preview shows it: the photo in the middle
 * of its frame, one scale for both axes, so a photo that is not already the
 * target ratio is never squashed.
 */
export function paint_crop(
  ctx: CanvasRenderingContext2D,
  photo: CanvasImageSource,
  natural: ISize,
  { frame, crop, out_w, out_h, background }: IPaintCrop
) {
  // the ground is only the letterbox: crop area the photo does not cover.
  // it is not a matte under the photo. a logo's clear pixels have to stay
  // clear. the public profile paints the logo object-cover on bg-panel, so
  // those pixels show the panel. filling and drawing over that fill would
  // composite them onto the ground and bake the black in. the photo's own
  // rectangle is punched out of this fill before the draw, below.
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, out_w, out_h);

  const scale = out_w / crop.width;
  if (!Number.isFinite(scale) || scale <= 0) return;
  // the crop's height is a whole number of pixels, a hair off the aspect, which
  // would leave a strip of ground on a small crop. its middle is what counts
  const top = crop.y + (crop.height - out_h / scale) / 2;
  const x = ((frame.width - natural.width) / 2 - crop.x) * scale;
  const y = ((frame.height - natural.height) / 2 - top) * scale;
  const w = natural.width * scale;
  const h = natural.height * scale;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000";
  ctx.fillRect(x, y, w, h);
  ctx.globalCompositeOperation = "source-over";
  ctx.drawImage(photo, x, y, w, h);
  ctx.restore();
}

function to_blob(
  canvas: HTMLCanvasElement,
  type: string
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, 0.92);
  });
}

/** encode as `mime` when the browser can; otherwise png, whose type is on the blob. */
export async function encode_canvas(
  canvas: HTMLCanvasElement,
  mime: string
): Promise<Blob | null> {
  const blob = await to_blob(canvas, mime);
  if (blob) return blob;
  if (mime === "image/png") return null;
  return to_blob(canvas, "image/png");
}
