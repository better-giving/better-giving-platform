import { Popover } from "@ark-ui/react/popover";
import { Portal } from "@ark-ui/react/portal";
import {
  Actions,
  DrawerIcon,
  Field,
  popup_anim,
  Select,
} from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { FilterIcon } from "lucide-react";
import { useState } from "react";
import { useController, useForm } from "react-hook-form";
import * as v from "valibot";
import { use_live_params } from "#/hooks/use-live-params";
import { statuses } from "./constants";

type Props = {
  classes?: string;
  isDisabled: boolean;
};

const int_id_param = v.lazy((x) => {
  if (!x) return v.string();
  return v.pipe(
    v.string(),
    v.trim(),
    v.transform((x) => +x),
    v.integer("invalid id"),
    v.minValue(1, "invalid id"),
    v.transform((x) => x.toString())
  );
});

const schema = v.object({
  endowment_id: int_id_param,
  status: v.string(),
});

interface FV extends v.InferOutput<typeof schema> {}

export function Filter({ classes = "", isDisabled }: Props) {
  const [params, set_params] = use_live_params();
  const [open, set_open] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
    control,
  } = useForm<FV>({
    mode: "onChange",
    reValidateMode: "onChange",
    resolver: valibotResolver(schema),
    values: {
      endowment_id: params.get("endowmentID") || "",
      status: params.has("status") ? params.get("status")! : "under-review",
    },
  });

  const { field: stat } = useController({ control, name: "status" });

  function submit(fv: FV) {
    set_params((p) => {
      // always set status so "" (all) reaches the loader
      p.set("status", fv.status);
      if (fv.endowment_id) p.set("endowmentID", fv.endowment_id);
      else p.delete("endowmentID");
      p.delete("nextPageKey");
      return p;
    });
    set_open(false);
  }

  return (
    <div className={`${classes} flex relative items-center`}>
      <Popover.Root
        open={open}
        onOpenChange={(e) => set_open(e.open)}
        positioning={{ placement: "bottom", gutter: 4 }}
      >
        <Popover.Trigger
          disabled={isDisabled}
          className="w-full flex justify-center items-center p-3 rounded bg-primary text-primary-fg hover:bg-primary-hover lg:text-gray-11 lg:bg-surface lg:border lg:border-input lg:hover:bg-gray-4 lg:hover:border-input-hover lg:w-[22.3rem] lg:justify-between disabled:bg-gray-3 disabled:text-gray-11 lg:disabled:bg-gray-3 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <FilterIcon className="mr-1 lg:hidden icon-md" />
          <div className="font-semibold text-sm">Filter</div>
          <DrawerIcon is_open={open} className="hidden lg:inline icon-xl" />
        </Popover.Trigger>

        <Portal>
          <Popover.Positioner>
            <Popover.Content
              asChild
              className={`z-floating grid content-start gap-4 w-(--reference-width) bg-popover rounded-card shadow-floating text-gray-12 ${popup_anim}`}
            >
              <form
                onSubmit={handleSubmit(submit)}
                onReset={(e) => {
                  e.preventDefault();
                  reset();
                  set_params(
                    () => new URLSearchParams({ status: "under-review" })
                  );
                  set_open(false);
                }}
              >
                <Field
                  {...register("endowment_id")}
                  label="Endowment ID"
                  classes="mx-6 mt-4"
                  error={errors.endowment_id?.message}
                />

                <Select
                  ref={stat.ref}
                  value={stat.value ?? ""}
                  onChange={stat.onChange}
                  label="Application Status"
                  options={Object.keys(statuses)}
                  option_disp={(s) => (statuses as any)[s]}
                  classes={{
                    button: "",
                    options: "text-sm",
                    container: "px-5",
                  }}
                />

                <Actions band align="split" classes="lg:mt-2">
                  <button
                    type="reset"
                    className="text-primary underline text-sm"
                  >
                    Reset filters
                  </button>
                  <button type="submit" className="btn btn-primary font-bold">
                    Apply filters
                  </button>
                </Actions>
              </form>
            </Popover.Content>
          </Popover.Positioner>
        </Portal>
      </Popover.Root>
    </div>
  );
}
