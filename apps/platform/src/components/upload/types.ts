import type { MIMEType } from "@better-giving/ui";
import { notValue, pipe, string } from "valibot";
import { $req } from "@/schemas";

/** what an upload field says when the file didn't reach storage */
export const UPLOAD_FAILED = "The upload failed.";

/** what a form holds for an upload field: the stored file's url, or where the
 * upload stands. "failure" is a failed upload that left a required field empty */
export type UploadValue = "loading" | "failure" | (string & {});

/** a stored file's url, rather than where its upload stands */
export const is_stored = (value: UploadValue | undefined): value is string =>
  !!value && value !== "loading" && value !== "failure";

/** "loading" passes: the form holds its own save while a file uploads */
export const upload_value = ({ required = false } = {}) =>
  pipe(required ? $req : string(), notValue("failure", UPLOAD_FAILED));

/** what a field takes */
export interface IUploadSpec {
  types: MIMEType[];
  /** in bytes */
  max_size: number;
}

/** what a form library gets to focus. react-hook-form skips a field with no
 * `focus` of its own on an invalid submit */
export interface IUploadHandle {
  focus: () => void;
}
