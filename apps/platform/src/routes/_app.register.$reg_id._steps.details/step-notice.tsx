import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";
import { FormNotice } from "#/pages/@sections/form-notice";
import type { TStepAnswer } from "#/pages/registration/types";
import type { TRegUpdate } from "@/reg";

/** how a form on this step saves, and the refusal it gets back */
export interface IStepSubmit {
  submit: (update: TRegUpdate) => void;
  clear_refusal: () => void;
  busy: boolean;
  /** a refusal no field owns */
  message?: string;
}

export const use_step_submit = (): IStepSubmit => {
  const fetcher = useFetcher<TStepAnswer>();
  const answer =
    fetcher.state === "idle" && fetcher.data ? fetcher.data : undefined;
  return {
    submit: (update) =>
      fetcher.submit(update, { method: "PATCH", encType: "application/json" }),
    clear_refusal: () => {
      if (fetcher.data) fetcher.reset();
    },
    busy: fetcher.state !== "idle",
    message: answer && "message" in answer ? answer.message : undefined,
  };
};

export function StepNotice({ message }: Pick<IStepSubmit, "message">) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (message) ref.current?.focus();
  }, [message]);
  if (!message) return null;
  return (
    <FormNotice ref={ref} classes="mt-6">
      {message}
    </FormNotice>
  );
}
