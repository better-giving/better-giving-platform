import { Check, TriangleAlert } from "lucide-react";
import { href, useFetcher } from "react-router";
import { useRemixForm } from "remix-hook-form";
import type { IEmailSubs } from "#/types/hubspot-subscription";

/** dark-footer variant of the hubspot subscription form */
export function NewsletterForm() {
  const fetcher = useFetcher<"success" | "error">();

  const {
    register,
    formState: { errors },
  } = useRemixForm<IEmailSubs>({
    fetcher,
  });
  // the form posts natively through fetcher.Form, so remix-hook-form's isSubmitting never flips
  const pending = fetcher.state !== "idle";

  return (
    <fetcher.Form
      action={href("/")}
      method="POST"
      className="grid content-start"
    >
      <div className="flex gap-2">
        <input
          {...register("email")}
          aria-label="Email address"
          className="min-w-0 flex-1 rounded bg-primary-fg/10 border border-primary-fg/20 px-3.5 py-3 text-sm text-primary-fg placeholder:text-primary-fg/50 outline-ring"
          placeholder="you@nonprofit.org"
          disabled={pending}
        />
        <button
          type="submit"
          name="intent"
          value="subscribe"
          className="btn btn-secondary"
          disabled={pending}
        >
          Subscribe
        </button>
      </div>
      {errors.email?.message && (
        <p className="text-xs font-medium text-primary-fg mt-1.5 flex items-center gap-1">
          <TriangleAlert className="shrink-0 icon-sm" />
          {errors.email.message}
        </p>
      )}
      {fetcher.data === "success" && (
        <p className="text-xs text-primary-fg/90 mt-1.5">
          <Check className="stroke-primary-fg inline mr-0.5 icon-sm" />
          The form was sent successfully. By doing so, you have agreed to our
          privacy policy
        </p>
      )}
      {fetcher.data === "error" && (
        <p className="text-xs font-medium text-primary-fg mt-1.5 flex items-center gap-1">
          <TriangleAlert className="shrink-0 icon-sm" />
          Failed to subscribe
        </p>
      )}
    </fetcher.Form>
  );
}
