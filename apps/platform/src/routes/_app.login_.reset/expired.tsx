import { CircleAlert } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, useFetcher } from "react-router";
import { Turnstile, use_turnstile } from "#/components/turnstile";
import { login_url } from "#/helpers/login-url";
import { FormNotice } from "#/pages/@sections/form-notice";
import { TURNSTILE_ERROR_MSG } from "@/turnstile";

type Props = { email: string; to: string };

export function Expired(props: Props) {
  const fetcher = useFetcher();
  const notice_ref = useRef<HTMLDivElement>(null);
  const is_submitting = fetcher.state !== "idle";
  const turnstile = use_turnstile(is_submitting, fetcher.data);

  const server_error =
    fetcher.data?.errors?.root?.server?.message ||
    fetcher.data?.errors?.email?.message;
  const show_server_error = Boolean(
    server_error && !(turnstile.failed && server_error === TURNSTILE_ERROR_MSG)
  );
  useEffect(() => {
    if (show_server_error) notice_ref.current?.focus();
  }, [show_server_error, fetcher.data]);

  return (
    <div className="solo-card justify-items-center">
      <div className="grid place-items-center size-16 sm:size-20 rounded-full bg-secondary">
        <CircleAlert className="size-8 sm:size-10 text-destructive" />
      </div>

      <h1 className="text-center text-xl sm:text-2xl font-bold mt-5">
        Link expired
      </h1>
      <p className="mt-3 max-sm:text-sm leading-relaxed text-center">
        This password reset link has expired or is no longer valid. Request a
        new one and it will be sent to{" "}
        <span className="font-medium">{props.email}</span>.
      </p>

      <fetcher.Form
        method="POST"
        onSubmit={(e) => {
          if (is_submitting || turnstile.blocked) e.preventDefault();
        }}
        className="w-full mt-6"
      >
        <input type="hidden" name="email" value={props.email} />
        <Turnstile
          action="password-reset"
          on_token={turnstile.set_token}
          on_status={turnstile.set_status}
          reset_key={turnstile.reset_key}
          classes="mb-4"
        />
        <button
          disabled={is_submitting || turnstile.blocked}
          aria-busy={is_submitting || turnstile.pending || undefined}
          type="submit"
          className="w-full btn btn-lg btn-primary"
        >
          {is_submitting ? "Sending..." : "Resend reset email"}
        </button>
        {show_server_error && (
          <FormNotice ref={notice_ref} classes="mt-3 text-left">
            {server_error}
          </FormNotice>
        )}
        {turnstile.failed && (
          <FormNotice classes="mt-3 text-left">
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
      </fetcher.Form>

      <Link
        to={login_url(props.to)}
        className="mt-5 link max-sm:text-sm font-medium text-center"
      >
        Back to sign in
      </Link>
    </div>
  );
}
