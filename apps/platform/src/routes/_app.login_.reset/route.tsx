import { is_cf_challenge } from "#/helpers/cf-challenge";
import { is_rate_limited, RATE_LIMIT_MSG } from "#/helpers/rate-limit";
import type { IFormInvalid } from "#/types/action";
import { app_name } from "@/constants/env";
import type { Route } from "./+types/route";
import { PRIVATE } from "./api";
import { CheckEmail } from "./check-email";
import { Expired } from "./expired";
import { InitForm } from "./init-form";
import { MigratedInfo } from "./migrated-info";
import type { IEmailSchema, IPasswordSchema } from "./schema";
import { SetPasswordForm } from "./set-password-form";
import { Success } from "./success";

export { ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";

/** Cloudflare challenges a new password that appears in a known breach with
 * this email, and the worker rate limiter answers 429 before the action runs.
 * Both stay on the form instead of falling to the error boundary. */
export const clientAction = async ({
  serverAction,
}: Route.ClientActionArgs) => {
  try {
    return await serverAction();
  } catch (err) {
    if (is_rate_limited(err)) {
      return {
        errors: {
          root: { server: { type: "value", message: RATE_LIMIT_MSG } },
        },
        receivedValues: {},
      } satisfies IFormInvalid<IEmailSchema & IPasswordSchema>;
    }
    if (!is_cf_challenge(err)) throw err;
    return {
      errors: {
        password: {
          type: "value",
          message: "found in a known data breach, choose a different one",
        },
      },
      receivedValues: {},
    } satisfies IFormInvalid<IPasswordSchema>;
  }
};

export const headers: Route.HeadersFunction = () => PRIVATE;

export const meta: Route.MetaFunction = () => [
  { title: `Reset Password - ${app_name}` },
  { name: "robots", content: "noindex" },
];

export default function Page({ loaderData }: Route.ComponentProps) {
  const { redirect, step } = loaderData;

  const content = (() => {
    if (step.type === "init") {
      return <InitForm to={redirect} />;
    }

    if (step.type === "migrated") {
      return <MigratedInfo email={step.email} to={redirect} />;
    }

    if (step.type === "expired") {
      return <Expired email={step.email} to={redirect} />;
    }

    if (step.type === "set-password") {
      if (!step.token) return <CheckEmail email={step.email} to={redirect} />;
      return <SetPasswordForm email={step.email} token={step.token} />;
    }

    return <Success to={redirect} />;
  })();

  return (
    <div className="grid place-items-center px-4 py-14 text-gray-11">
      {content}
    </div>
  );
}
