import { Button, Image } from "@better-giving/ui";
import { href } from "react-router";
import hero from "./hero.webp";

export default function Hero({ classes = "" }: { classes?: string }) {
  return (
    <div
      className={`${classes} grid grid-cols-1 lg:grid-cols-[3fr_2fr] gap-4 justify-items-center lg:content-start`}
    >
      <div className="self-center">
        <p className="max-lg:text-center mb-2 font-bold">
          Raise Funds. Fuel Impact
        </p>
        <h1 className="mb-4 capitalize text-center text-2xl lg:text-4xl text-pretty lg:text-left">
          Fundraising, The&nbsp;Better&nbsp;Giving Way
        </h1>

        <p className="text-xl lg:text-2xl max-lg:text-center text-balance ">
          Pick a nonprofit and write your page. It goes live once they approve
          it.
        </p>
        <Button
          to={href("/campaigns/new")}
          variant="secondary"
          size="lg"
          classes="mt-6 max-lg:w-full lg:w-fit"
        >
          Start a campaign
        </Button>
      </div>

      <Image width={600} src={hero} className="rounded" />
    </div>
  );
}
