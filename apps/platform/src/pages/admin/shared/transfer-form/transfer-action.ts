import { type ActionFunctionArgs, data } from "react-router";
import { admin_ctx } from "#/.server/auth";
import { redirectWithSuccess } from "#/.server/toast";
import { transfer_core } from "$/balance/transfer";
import type { Source } from "./types";

type TRedirects = { [S in Source]: string };

export const transfer_action =
  (redirects: TRedirects) => async (x: ActionFunctionArgs) => {
    const id = x.context.get(admin_ctx);

    const json = await x.request.json();
    const res = await transfer_core(id, json);
    if ("refusal" in res) return data({ error: res.refusal }, { status: 400 });

    return redirectWithSuccess(redirects[res.source], "Transfer submitted");
  };
