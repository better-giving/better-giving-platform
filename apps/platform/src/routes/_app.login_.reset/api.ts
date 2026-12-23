import { valibotResolver } from "@hookform/resolvers/valibot";
import { type ActionFunction, redirect } from "react-router";
import { getValidatedFormData } from "remix-hook-form";
import { safeParse } from "valibot";
import { auth, request_password_reset } from "#/.server/auth";
import type { IFormInvalid } from "#/types/action";
import { report_error } from "@/errors/report";
import { resp, search } from "@/helpers/https";
import {
  read_turnstile_token,
  TURNSTILE_ERROR_MSG,
  verify_turnstile,
} from "$/turnstile";
import type { Route } from "./+types/route";
import {
  email_schema,
  type IEmailSchema,
  type IPasswordSchema,
  password_schema,
} from "./schema";
import { type LoaderData, step } from "./types";

export const PRIVATE = {
  "Cache-Control": "no-store",
  // the reset link carries a token in its query string
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
};

const private_redirect = (to: URL) =>
  redirect(to.pathname + to.search, { headers: PRIVATE });

export const loader = async ({ url }: Route.LoaderArgs) => {
  const { redirect: redir = "/", error, ..._step } = search(url);

  // better-auth appends ?error=INVALID_TOKEN when a legacy reset link expires
  if (error && _step.type === "set-password" && _step.email) {
    const to = new URL(url);
    to.searchParams.set("type", "expired");
    to.searchParams.set("email", _step.email);
    to.searchParams.delete("token");
    to.searchParams.delete("error");
    throw private_redirect(to);
  }

  const p = safeParse(step, _step);
  if (p.issues) throw resp.status(400, p.issues[0].message);

  if (p.output.type === "set-password" && p.output.token) {
    const ctx = await auth.$context;
    const verification = await ctx.internalAdapter.findVerificationValue(
      `reset-password:${p.output.token}`
    );
    if (!verification || verification.expiresAt < new Date()) {
      const to = new URL(url);
      to.searchParams.set("type", "expired");
      to.searchParams.set("email", p.output.email);
      to.searchParams.delete("token");
      throw private_redirect(to);
    }
  }

  return {
    redirect: redir,
    step: p.output,
  } satisfies LoaderData;
};

export const action: ActionFunction = async ({ request, url }) => {
  const fv = await request.formData();

  if (fv.get("intent") === "confirm") {
    const payload = await getValidatedFormData<IPasswordSchema>(
      fv,
      valibotResolver(password_schema),
      true
    );

    if (payload.errors) return payload;

    const token = fv.get("token")?.toString() || "";
    try {
      await auth.api.resetPassword({
        body: { newPassword: payload.data.password, token },
      });
    } catch {
      const to = new URL(url);
      // `email` is what a page loaded before the field was renamed posts
      const email = (fv.get("username") ?? fv.get("email"))?.toString() || "";
      to.searchParams.set("type", "expired");
      to.searchParams.set("email", email);
      to.searchParams.delete("token");
      return private_redirect(to);
    }

    const to = new URL(url);
    to.searchParams.set("type", "success");
    to.searchParams.delete("token");
    return private_redirect(to);
  }

  // default: init step — send reset email
  const payload = await getValidatedFormData(fv, valibotResolver(email_schema));
  if (payload.errors) return payload;

  const turnstile = await verify_turnstile({
    token: read_turnstile_token(fv),
    request,
    action: "password-reset",
  });
  if (!turnstile.ok) {
    return {
      errors: {
        email: { message: TURNSTILE_ERROR_MSG, type: "value" },
      },
      receivedValues: payload.receivedValues,
    } satisfies IFormInvalid<IEmailSchema>;
  }

  const email = payload.data.email;

  try {
    await request_password_reset(email, request);
  } catch (err) {
    report_error(err);
    return {
      errors: {
        email: { message: "Failed to send reset email", type: "value" },
      },
      receivedValues: payload.receivedValues,
    } satisfies IFormInvalid<IEmailSchema>;
  }

  const to = new URL(url);
  to.searchParams.set("type", "set-password");
  to.searchParams.set("email", email);
  to.searchParams.delete("token");
  to.searchParams.delete("error");
  // token will arrive via email link
  return private_redirect(to);
};
