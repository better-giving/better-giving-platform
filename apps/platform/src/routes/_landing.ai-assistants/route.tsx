import { href } from "react-router";
import { metas } from "#/helpers/seo";
import { app_name, base_url } from "@/constants/env";
import type { Route } from "./+types/route";
import { Connect } from "./connect";
import { Hero } from "./hero";
import { Safety } from "./safety";

export const headers: Route.HeadersFunction = () => ({
  "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
});

export const meta: Route.MetaFunction = () =>
  metas({
    url: `${base_url}${href("/ai-assistants")}`,
    title: `Connect Claude, ChatGPT or Gemini | ${app_name}`,
    description: `Connect Claude, ChatGPT or Gemini to your nonprofit's ${app_name} account. See who can use it, what it can and can't do, and the steps for each app.`,
  });

export const handle = { markdown: true };

export default function Page() {
  return (
    <main>
      <Hero />
      <Safety />
      <Connect />
    </main>
  );
}
