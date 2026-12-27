import { Field, Form, Group, Label } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { useController, useForm } from "react-hook-form";
import { ImgEditor } from "#/components/img-editor";
import { MoneyField } from "#/components/money-field";
import { RichText } from "#/components/rich-text";
import type { IProgram } from "@/npo";
import { img_spec, MAX_CHARS } from "../common";
import { type FV, schema } from "./schema";
import useSubmit from "./use-submit";

export function ProgramInfo(props: IProgram) {
  const {
    register,
    handleSubmit,
    formState: { isSubmitting, isDirty, errors, dirtyFields },
    control,
  } = useForm<FV>({
    values: {
      title: props.title,
      image: props.banner ?? "",
      description: { value: props.description_pt },
      target_raise: props.target_raise?.toString() ?? "",
    },
    resolver: valibotResolver(schema),
  });
  const { field: image } = useController({ name: "image", control });
  const { field: desc } = useController({
    name: "description",
    control,
  });

  const { submit, is_loading } = useSubmit(dirtyFields);

  return (
    <Group title="Program information">
      <Form
        onSubmit={handleSubmit(submit)}
        disabled={isSubmitting}
        className="contents"
      >
        <Field
          {...register("title")}
          label="Title of program"
          required
          error={errors.title?.message}
        />
        <ImgEditor
          ref={image.ref}
          label="Banner image of program"
          add="Add banner"
          spec={img_spec([4, 1])}
          value={image.value}
          saved={props.banner ?? ""}
          on_change={image.onChange}
          // the saved program resets the form, which would drop a picture sent
          // while the save is out
          disabled={isSubmitting || is_loading}
          error={errors.image?.message}
        />

        <Label className="-mb-4" required>
          Description of program
        </Label>
        <RichText
          content={desc.value}
          onChange={desc.onChange}
          ref={desc.ref}
          charLimit={MAX_CHARS}
          classes={{
            field:
              "rich-text-toolbar text-sm grid grid-rows-[auto_1fr] p-3 min-h-60",
            counter: "text-gray-11",
          }}
          error={
            errors.description?.value?.message ||
            errors.description?.length?.message
          }
        />
        <MoneyField
          control={control}
          name="target_raise"
          classes="mb-4"
          label="Target amount to raise (USD)"
          placeholder="e.g. $1000"
          error={errors.target_raise?.message}
        />
        <button
          disabled={
            !isDirty || is_loading || isSubmitting || image.value === "loading"
          }
          type="submit"
          className="@lg:justify-self-end btn btn-primary"
        >
          {is_loading || isSubmitting ? "Saving..." : "Save changes"}
        </button>
      </Form>
    </Group>
  );
}
