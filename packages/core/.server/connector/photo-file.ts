import { photo_too_large, upload_limits } from "@/constants/upload";
import { basename, IMAGE_TYPES, sniff, type_of } from "../blob-upload";

/** a multipart body's framing beside the file itself */
const MULTIPART_SLACK = 64 * 1024;

export const PHOTO_TYPE_REFUSED = "Choose a JPEG, PNG or WebP photo.";

export type UploadRead =
  | { ok: true; file: File; type: string }
  | { ok: false; status: number; error: string };

/** the photo a page post carries, checked for size, type and contents before
 * anything is claimed or stored */
export async function read_upload(request: Request): Promise<UploadRead> {
  const refuse = (status: number, error: string): UploadRead => ({
    ok: false,
    status,
    error,
  });
  // without js, or before hydration, a body over Vercel's 4.5 MB request cap
  // is refused by the platform before this function runs: the limit shown
  // beside the file input is the only defence there
  const declared = Number(request.headers.get("content-length"));
  if (declared > upload_limits.max_bytes + MULTIPART_SLACK) {
    return refuse(413, photo_too_large);
  }
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("photo");
  } catch {
    return refuse(400, "Choose a photo to upload.");
  }
  if (!(file instanceof File) || file.size === 0) {
    return refuse(400, "Choose a photo to upload.");
  }
  const type = type_of(file, basename(file.name), IMAGE_TYPES);
  if (!type) return refuse(415, PHOTO_TYPE_REFUSED);
  if (file.size > upload_limits.max_bytes) return refuse(413, photo_too_large);
  if ((await sniff(file)) !== type) {
    return refuse(
      415,
      "That file's contents don't match its type. Choose a JPEG, PNG or WebP photo."
    );
  }
  return { ok: true, file, type };
}
