import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { connector_route } from "$/connector/http";
import { answer_unserved } from "$/connector/unserved";
import { db } from "$/pg/db";

// no action of Platform's lives here: see `answer_unserved`
const unserved = connector_route(({ request }: LoaderFunctionArgs) =>
  answer_unserved(db, request)
);

export const loader = unserved;

export const action = (args: ActionFunctionArgs) => unserved(args);
