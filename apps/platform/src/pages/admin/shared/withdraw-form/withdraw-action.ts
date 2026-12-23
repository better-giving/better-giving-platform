import { type ActionFunctionArgs, data } from "react-router";
import { admin_ctx } from "#/.server/auth";
import { redirectWithSuccess } from "#/.server/toast";
import { withdraw_core } from "$/balance/withdraw";
import type { Source } from "./types";

type TRedirects = { [S in Source]: string };

export const withdraw_action =
  (redirects: TRedirects) => async (x: ActionFunctionArgs) => {
    const id = x.context.get(admin_ctx);

    const json = await x.request.json();
    const res = await withdraw_core(id, json);
    if ("refusal" in res) return data({ error: res.refusal }, { status: 400 });

    return redirectWithSuccess(redirects[res.source], "Withdrawal submitted");
  };
