import { Actions, Checkbox, Form as F } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { useId } from "react";
import { useForm } from "react-hook-form";
import { useFetcher } from "react-router";
import * as v from "valibot";
import { SaveAlert } from "./helpers";

const schema = v.object({
  fund_opt_in: v.boolean(),
});

type FV = v.InferInput<typeof schema>;

interface Props {
  fund_opt_in: boolean;
}

export function CampaignTab({ fund_opt_in }: Props) {
  const fetcher = useFetcher();
  const help_id = useId();

  const {
    reset,
    register,
    handleSubmit,
    formState: { isSubmitting, isDirty },
  } = useForm<FV>({
    resolver: valibotResolver(schema),
    values: {
      fund_opt_in,
    },
  });

  const onSubmit = handleSubmit(async (fv) => {
    fetcher.submit(
      { fund_opt_in: fv.fund_opt_in },
      {
        method: "POST",
        encType: "application/json",
      }
    );
  });

  return (
    <F
      disabled={isSubmitting || fetcher.state !== "idle"}
      onReset={(e) => {
        e.preventDefault();
        reset();
        fetcher.reset();
      }}
      onSubmit={onSubmit}
      // the panel and the card both leave room at the top
      className="-mt-4 grid content-start gap-6"
    >
      <div>
        <Checkbox
          {...register("fund_opt_in")}
          // the server's html has no form state to read it from
          defaultChecked={fund_opt_in}
          aria-describedby={help_id}
          classes="text-base font-semibold"
        >
          Let supporters start campaigns
        </Checkbox>
        <p id={help_id} className="text-sm text-pretty text-gray-11 mt-1 ms-7">
          You approve each campaign before donors see it. If you turn this off,
          campaigns already waiting or live stay as they are.
        </p>
      </div>

      <div>
        <SaveAlert data={fetcher.data} />
        <Actions>
          <button
            type="reset"
            className="btn-secondary btn"
            disabled={!isDirty}
          >
            Reset changes
          </button>
          <button type="submit" className="btn btn-primary" disabled={!isDirty}>
            Submit changes
          </button>
        </Actions>
      </div>
    </F>
  );
}
