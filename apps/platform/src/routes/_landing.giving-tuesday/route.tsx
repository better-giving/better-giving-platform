import { href } from "react-router";
import { metas } from "#/helpers/seo";
import { Partners } from "#/pages/@sections/partners";
import { Products } from "#/pages/@sections/products";
import { Steps } from "#/pages/@sections/steps";
import { app_name, base_url } from "@/constants/env";
import type { Route } from "./+types/route";
import { BottomCta } from "./bottom-cta";
import { Features } from "./features";
import { Hero } from "./hero";
import { Hero2 } from "./hero-2";

export const headers: Route.HeadersFunction = () => ({
  "cache-control": "public, s-maxage=60, stale-while-revalidate=300",
});

export const meta: Route.MetaFunction = () =>
  metas({
    url: `${base_url}${href("/giving-tuesday")}`,
    title: `Giving Tuesday | ${app_name}`,
    description: `Why stop at one day of generosity? ${app_name} helps nonprofits grow donations sustainably with low fees, year-round yields, and every payment method in one place.`,
  });

export default function Page() {
  return (
    <>
      <Hero classes="page" />
      <Partners classes="page" />
      <Hero2 classes="page" />
      <Features classes="page" />
      <Steps classes="page my-24" />
      <Products classes="page mt-12" />
      <BottomCta classes="my-20 max-w-5xl sm:max-w-6xl justify-self-center mx-4 [28rem]:mx-10" />
    </>
  );
}
