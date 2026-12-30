import { PasswordInput } from "@better-giving/ui";
import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";
import { useRemixForm } from "remix-hook-form";
import { AuthFormMessage, FormNotice } from "#/pages/@sections/form-notice";
import type { IPasswordSchema } from "./schema";

type Props = {
  email: string;
  token: string;
};

export function SetPasswordForm(props: Props) {
  const fetcher = useFetcher();
  const notice_ref = useRef<HTMLDivElement>(null);
  const {
    register,
    formState: { errors },
  } = useRemixForm<IPasswordSchema>({ fetcher });

  const root_error = fetcher.data?.errors?.root?.server?.message;
  useEffect(() => {
    if (root_error) notice_ref.current?.focus();
  }, [root_error, fetcher.data]);

  return (
    <fetcher.Form method="POST" className="solo-card">
      <input type="hidden" name="token" value={props.token} />
      {/* password managers skip type="hidden", so without this the new
       * password is saved with no account. named `username` so Cloudflare's
       * leaked-credential check reads it with the new password */}
      <input
        type="text"
        name="username"
        autoComplete="username"
        value={props.email}
        readOnly
        tabIndex={-1}
        aria-hidden
        className="sr-only"
      />
      <h1 className="text-center text-xl sm:text-2xl font-bold">
        Set new password
      </h1>
      <p className="text-center max-sm:text-sm mt-2">
        Enter a new password for{" "}
        <span className="font-medium">{props.email}</span>
      </p>

      <div className="mt-6 grid gap-3">
        <PasswordInput
          {...register("password")}
          error={errors.password?.message}
          label="New Password"
          placeholder="New Password"
          autoComplete="new-password"
        />
        <PasswordInput
          {...register("password_confirmation")}
          error={errors.password_confirmation?.message}
          label="Confirm New Password"
          placeholder="Confirm New Password"
          autoComplete="new-password"
        />
      </div>

      <div className="mt-6 text-xs leading-5">
        In order to protect your account, make sure your password:
        <ul className="list-disc list-inside">
          <li className="ml-2">Has at least 8 characters</li>
          <li className="ml-2">Contains at least 1 number</li>
          <li className="ml-2">Contains at least 1 special character</li>
          <li className="ml-2">Contains at least 1 uppercase letter</li>
          <li className="ml-2">Contains at least 1 lowercase letter</li>
        </ul>
      </div>

      <div className="grid gap-2 mt-6">
        {root_error && (
          <FormNotice ref={notice_ref}>
            <AuthFormMessage message={root_error} />
          </FormNotice>
        )}
        <button
          name="intent"
          value="confirm"
          disabled={fetcher.state !== "idle"}
          type="submit"
          className="w-full btn btn-lg btn-primary"
        >
          Confirm
        </button>
      </div>
    </fetcher.Form>
  );
}
