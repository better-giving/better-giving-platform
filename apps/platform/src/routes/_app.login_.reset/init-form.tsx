import { Input } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { Mail } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { Link, useFetcher } from "react-router";
import { useRemixForm } from "remix-hook-form";
import { Turnstile, use_turnstile } from "#/components/turnstile";
import { login_url } from "#/helpers/login-url";
import { FormNotice } from "#/pages/@sections/form-notice";
import { TURNSTILE_FIELD } from "@/turnstile";
import { email_schema, type IEmailSchema } from "./schema";

type Props = { to: string };

export function InitForm(props: Props) {
  const fetcher = useFetcher();
  const notice_ref = useRef<HTMLDivElement>(null);
  const is_submitting = fetcher.state !== "idle";
  const turnstile = use_turnstile(is_submitting, fetcher.data);
  const submit_data = useMemo(
    () =>
      turnstile.token ? { [TURNSTILE_FIELD]: turnstile.token } : undefined,
    [turnstile.token]
  );
  const {
    handleSubmit,
    register,
    setFocus,
    formState: { errors },
  } = useRemixForm<IEmailSchema>({
    fetcher,
    resolver: valibotResolver(email_schema),
    submitData: submit_data,
  });

  const root_error = errors.root?.server?.message;
  useEffect(() => {
    if (root_error) {
      notice_ref.current?.focus();
      return;
    }
    if (fetcher.data?.errors?.email) setFocus("email");
  }, [root_error, fetcher.data, setFocus]);

  return (
    <fetcher.Form
      method="POST"
      onSubmit={(e) => {
        if (is_submitting || turnstile.blocked) {
          e.preventDefault();
          return;
        }
        return handleSubmit(e);
      }}
      className="solo-card"
    >
      <h1 className="text-center text-xl sm:text-2xl font-bold">
        Reset your password
      </h1>
      <p className="mt-2 text-center max-sm:text-sm">
        Enter your registered email to reset password
      </p>

      <Input
        {...register("email")}
        placeholder="Email address"
        classes={{ container: "mt-6" }}
        icon={Mail}
        error={errors.email?.message}
      />

      <Turnstile
        action="password-reset"
        on_token={turnstile.set_token}
        on_status={turnstile.set_status}
        reset_key={turnstile.reset_key}
        classes="mt-4"
      />

      {root_error && (
        <FormNotice ref={notice_ref} classes="mt-4">
          {root_error}
        </FormNotice>
      )}
      {turnstile.failed && (
        <FormNotice classes="mt-4">
          <p>
            Security check failed.{" "}
            <button
              type="button"
              onClick={turnstile.retry}
              className="link font-medium"
            >
              Try again
            </button>
          </p>
        </FormNotice>
      )}

      <button
        disabled={is_submitting || turnstile.blocked}
        aria-busy={is_submitting || turnstile.pending || undefined}
        type="submit"
        className="mt-6 w-full btn btn-lg btn-primary"
      >
        {is_submitting ? "Sending..." : "Send Code"}
      </button>

      <Link
        to={login_url(props.to)}
        className="mt-5 link aria-disabled:text-gray-11 max-sm:text-sm font-medium text-center"
        aria-disabled={is_submitting}
      >
        Back to sign in
      </Link>
    </fetcher.Form>
  );
}
