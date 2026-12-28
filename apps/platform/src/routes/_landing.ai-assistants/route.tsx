import { flushSync } from "react-dom";
import { href } from "react-router";
import type { ClientId } from "#/components/connector/clients";
import { metas } from "#/helpers/seo";
import { app_name, base_url } from "@/constants/env";
import type { Route } from "./+types/route";
import { Board } from "./board";
import { Connect, show_choice } from "./connect";
import { FigureShapes } from "./figure";
import { Hero } from "./hero";
import { use_app } from "./use-app";

export const headers: Route.HeadersFunction = () => ({
  "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
});

export const meta: Route.MetaFunction = () =>
  metas({
    url: `${base_url}${href("/ai-assistants")}`,
    title: `Connect Claude, ChatGPT or Gemini | ${app_name}`,
    description: `Ask Claude, ChatGPT or Gemini how your campaigns are doing. See what it can read, what needs your yes, and the steps to connect it to ${app_name}.`,
  });

export const handle = { markdown: true };

export default function Page() {
  const { app, pick } = use_app();

  const open = (id: ClientId) => {
    // drawn first: the page has to be long enough to scroll to the choice
    flushSync(() => pick(id));
    show_choice(id);
  };

  return (
    <main>
      <FigureShapes />
      <Hero on_open={open} />
      <Board />
      <Connect app={app} on_pick={pick} />
    </main>
  );
}
