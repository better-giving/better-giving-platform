import * as v from "valibot";
import { upload_value } from "#/components/upload/types";

export const schema = v.object({
  first_name: v.pipe(v.string("required"), v.nonEmpty("required")),
  last_name: v.pipe(v.string("required"), v.nonEmpty("required")),
  avatar_url: upload_value(),
});

export interface FV extends v.InferOutput<typeof schema> {}
