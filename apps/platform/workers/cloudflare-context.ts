import { createContext } from "react-router";
import type { IWorkerCtx, IWorkerEnv } from "$/cloudflare";

export interface ICloudflare {
  env: IWorkerEnv;
  ctx: IWorkerCtx;
}

/** set by workers/app.ts on every request the pages answer; reading it outside
 * one throws. it has a file of its own because the partner api loads
 * $/cloudflare.ts, which must not import react-router */
export const cloudflare_context = createContext<ICloudflare>();
