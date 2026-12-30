import { Input } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { Mail } from "lucide-react";
import { useEffect, useId, useMemo, useRef } from "react";
import { Link, useFetcher } from "react-router";
import { useRemixForm } from "remix-hook-form";
import { Turnstile, use_turnstile } from "#/components/turnstile";
import { login_url } from "#/helpers/login-url";
import {
  AuthFormMessage,
  FormNotice,
  TurnstileRetry,
} from "#/pages/@sections/form-notice";
import { TURNSTILE_ERROR_MSG, TURNSTILE_FIELD } from "@/turnstile";
import { email_schema, type IEmailSchema } from "./schema";

type Props = { to: string };

export function InitForm(props: Props) {
  const fetcher = useFetcher();
  const notice_ref = useRef<HTMLDivElement>(null);
  const submit_ref = useRef<HTMLButtonElement>(null);
  const notice_id = useId();
  const check_status_id = useId();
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

  const raw_email_error = errors.email?.message;
  const is_turnstile_email_error = raw_email_error === TURNSTILE_ERROR_MSG;
  const email_error = is_turnstile_email_error ? undefined : raw_email_error;
  const server_error =
    errors.root?.server?.message ||
    (is_turnstile_email_error ? raw_email_error : undefined);
  const show_server_error = Boolean(
    server_error &&
    !(turnstile.supersedes_error && server_error === TURNSTILE_ERROR_MSG)
  );
  const notice_visible = show_server_error || turnstile.failed;

  useEffect(() => {
    if (show_server_error) {
      notice_ref.current?.focus();
      return;
    }
    const fetched_email_error = fetcher.data?.errors?.email?.message;
    if (fetched_email_error && fetched_email_error !== TURNSTILE_ERROR_MSG) {
      setFocus("email");
    }
  }, [show_server_error, fetcher.data, setFocus]);

  const retry_turnstile = () => {
    turnstile.retry();
    submit_ref.current?.focus();
  };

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
        error={email_error}
      />

      <Turnstile
        action="password-reset"
        on_token={turnstile.set_token}
        on_status={turnstile.set_status}
        reset_key={turnstile.reset_key}
        classes="mt-4"
      />

      <div className="grid gap-2 mt-6">
        {notice_visible && (
          <FormNotice id={notice_id} ref={notice_ref}>
            {show_server_error && <AuthFormMessage message={server_error} />}
            {turnstile.failed && <TurnstileRetry on_retry={retry_turnstile} />}
          </FormNotice>
        )}
        <div className="grid gap-1 mb-2">
          <button
            ref={submit_ref}
            disabled={is_submitting || turnstile.native_disabled}
            aria-disabled={turnstile.blocked || undefined}
            aria-busy={is_submitting || undefined}
            aria-describedby={
              turnstile.pending
                ? check_status_id
                : notice_visible
                  ? notice_id
                  : undefined
            }
            onClick={(e) => {
              if (is_submitting || turnstile.blocked) e.preventDefault();
            }}
            type="submit"
            className="w-full btn btn-lg btn-primary"
          >
            {is_submitting ? "Sending..." : "Send reset link"}
          </button>
          <p
            id={check_status_id}
            role="status"
            className="min-h-4 text-center text-xs text-gray-11"
          >
            {!is_submitting && turnstile.pending
              ? "Checking your browser…"
              : ""}
          </p>
        </div>
      </div>

      <Link
        to={login_url(props.to)}
        className="link aria-disabled:text-gray-11 max-sm:text-sm font-medium text-center"
        aria-disabled={is_submitting}
      >
        Back to sign in
      </Link>
    </fetcher.Form>
  );
}
