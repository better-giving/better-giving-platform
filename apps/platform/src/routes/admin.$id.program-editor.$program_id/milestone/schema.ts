import * as v from "valibot";
import { upload_value } from "#/components/upload/types";
import { richtext_content } from "#/types/components";
import { $req } from "@/schemas";
import { MAX_CHARS } from "../common";

export const schema = v.object({
  date: v.pipe(
    v.string(),
    v.transform((x) => new Date(x)),
    v.date("invalid date"),
    v.transform((x) => x.toISOString())
  ),
  description: richtext_content({ maxChars: MAX_CHARS, required: true }),
  title: $req,
  media: upload_value(),
});

export interface FV extends v.InferOutput<typeof schema> {}
