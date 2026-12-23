import { createContext } from "react-router";
import type { IWorkerCtx, IWorkerEnv } from "./cloudflare";

export interface ICloudflare {
  env: IWorkerEnv;
  ctx: IWorkerCtx;
}

/** set by workers/app.ts on every request the pages answer; reading it outside
 * one throws. apart from cloudflare.ts, which the partner api loads and which
 * stays clear of react-router */
export const cloudflare_context = createContext<ICloudflare>();
