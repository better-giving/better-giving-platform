import type { ImageMIMEType } from "@better-giving/ui";
import type { ReactNode, Ref } from "react";
import type {
  IUploadHandle,
  IUploadSpec,
  UploadValue,
} from "#/components/upload/types";

export interface ImgSpec extends IUploadSpec {
  types: ImageMIMEType[];
  /** the shape the picture is cropped to. absent, it is stored as picked */
  aspect?: [number, number];
  /** a round picture, cropped to a square */
  rounded?: boolean;
}

export interface IImgEditor {
  ref?: Ref<IUploadHandle>;
  label: string;
  /** a sentence under the label. the box states the types, the limit and the
   * best dimensions */
  hint?: ReactNode;
  required?: boolean;
  /** the empty box's prompt on a phone: "Add logo" */
  add: string;
  spec: ImgSpec;
  value: UploadValue;
  /** the picture the form was loaded with. Remove on a newer one goes back to
   * it */
  saved?: string;
  /** the form can be saved with no picture, so Remove is offered on the saved
   * one too */
  clearable?: boolean;
  on_change: (value: UploadValue) => void;
  disabled?: boolean;
  error?: string;
  classes?: string;
}
