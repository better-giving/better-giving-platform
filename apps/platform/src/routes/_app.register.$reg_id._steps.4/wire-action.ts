import { type ActionFunctionArgs, redirect, replace } from "react-router";
import * as v from "valibot";
import { get_session, to_auth } from "#/.server/auth";
import { wizard_exit } from "#/pages/registration/data/step-loader";
import { report_error } from "@/errors/report";
import { resp } from "@/helpers/https";
import { msg } from "@/queue";
import { steps } from "@/reg/routes";
import { EDITABLE, is_wired, reg_id } from "@/reg/schema";
import { type IWireDetails, wire_details, wire_legal_name } from "@/reg/wire";
import { FOREIGN_DOC, may_store_doc } from "$/doc-access";
import { enqueue } from "$/kit/queue";
import { reg_get } from "$/pg/queries/registration";
import {
  reg_wire,
  reg_wire_confirm,
  reg_wire_read,
  reg_wire_remove,
  reg_wire_start,
} from "$/pg/queries/registration-wire";
import { read_statement } from "$/read-statement";

const body = v.variant("intent", [
  /** a statement was uploaded, or its reading was cut short */
  v.object({ intent: v.literal("read"), statement: v.string() }),
  v.object({ intent: v.literal("remove") }),
  v.object({
    intent: v.literal("confirm"),
    statement: v.string(),
    details: wire_details,
  }),
]);

/** what the step posts */
export type TWireBody =
  | { intent: "read"; statement: string }
  | { intent: "remove" }
  | { intent: "confirm"; statement: string; details: IWireDetails };

/** the banking step of an application staff set to manual wire. a post the row
 * no longer takes saves nothing and loads the step as it is now */
export const wire_action = async ({
  request,
  params,
  url,
}: ActionFunctionArgs) => {
  const { user } = await get_session(request);
  if (!user) return to_auth(url);

  const p1 = v.safeParse(reg_id, params.reg_id);
  if (p1.issues) throw resp.status(400, p1.issues[0].message);
  const id = p1.output;
  const p2 = v.safeParse(body, await request.json().catch(() => undefined));
  if (p2.issues) return resp.fail(400, p2.issues[0].message);
  const sent = p2.output;

  const reg = await reg_get(id);
  if (!reg) throw resp.status(404, `reg:${id} not found`);
  if (reg.r_id !== user.email && user.role !== "admin") {
    throw resp.status(403);
  }
  const reload = () => replace(wizard_exit(reg) ?? `../${steps.banking}`);

  if (sent.intent === "remove") {
    return (await reg_wire_remove(id)) ? null : reload();
  }

  if (sent.intent === "read") {
    if (!EDITABLE.includes(reg.status) || !is_wired(reg)) return reload();
    const { statement } = sent;
    const held = await reg_wire(id);
    if (!may_store_doc(user.id, statement, held?.statement_url)) {
      return resp.fail(400, FOREIGN_DOC);
    }
    if (held?.statement_url !== statement) {
      if (!(await reg_wire_start(id, statement))) return reload();
    } else if (held.read_at) {
      return null;
    }
    const result = await read_statement(statement, wire_legal_name(reg));
    await reg_wire_read(id, statement, result);
    return null;
  }

  let row: Awaited<ReturnType<typeof reg_wire_confirm>>;
  try {
    row = await reg_wire_confirm(id, sent.statement, sent.details);
  } catch (err) {
    report_error(err, { reg_id: id, during: "confirm wire details" });
    return resp.fail(500, "Your details weren't saved. Try again later.");
  }
  if (!row) return reload();
  await enqueue(msg("reg-updated", row));
  return redirect(`../${steps.summary}`);
};
