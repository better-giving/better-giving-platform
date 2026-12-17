import { Input } from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { Mail } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useFetcher } from "react-router";
import { useRemixForm } from "remix-hook-form";
import { Turnstile } from "#/components/turnstile";
import { login_url } from "#/helpers/login-url";
import { TURNSTILE_FIELD } from "@/turnstile";
import { email_schema, type IEmailSchema } from "./schema";

type Props = { to: string };

export function InitForm(props: Props) {
  const fetcher = useFetcher();
  const [turnstile_token, set_turnstile_token] = useState("");
  const submit_data = useMemo(
    () =>
      turnstile_token ? { [TURNSTILE_FIELD]: turnstile_token } : undefined,
    [turnstile_token]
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

  useEffect(() => {
    if (fetcher.data?.errors?.email) setFocus("email");
  }, [fetcher.data, setFocus]);

  return (
    <fetcher.Form
      method="POST"
      onSubmit={(e) => {
        if (fetcher.state !== "idle") {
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

      <fieldset disabled={fetcher.state !== "idle"} className="contents">
        <Input
          {...register("email")}
          placeholder="Email address"
          classes={{ container: "mt-6" }}
          icon={Mail}
          error={errors.email?.message}
        />

        <Turnstile
          action="password-reset"
          on_token={set_turnstile_token}
          reset_key={fetcher.data}
          classes="mt-4"
        />

        <button
          disabled={fetcher.state !== "idle"}
          type="submit"
          className="mt-6 w-full btn btn-lg btn-primary"
        >
          {fetcher.state !== "idle" ? "Sending..." : "Send Code"}
        </button>
      </fieldset>

      <Link
        to={login_url(props.to)}
        className="mt-5 link aria-disabled:text-gray-11 max-sm:text-sm font-medium underline text-center"
        aria-disabled={fetcher.state !== "idle"}
      >
        Back to sign in
      </Link>
    </fetcher.Form>
  );
}
