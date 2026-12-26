import { Image } from "@better-giving/ui";
import { ArrowUp, TrendingUp } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import laira_cheering from "#/assets/laira/laira-cheering.webp";
import laira_trophy from "#/assets/laira/laira-trophy.webp";
import laira_waving from "#/assets/laira/laira-waiving.webp";
import girl_watering_plant from "#/assets/landing/girl-watering-plant.webp";
import { SectionLink } from "#/components/org-page/section-link";
import { Bubble } from "./bubble";

const ASK = "Start a year-end campaign: $12,000 by Dec 31.";
const ASK_RESULTS = "How is it doing?";
const ORG = "Cherry Street Food Pantry";
const TITLE = "Year-end giving";

type State = "start" | "live" | "results";

/** what a screen reader hears when a press swaps the state */
const news: Record<State, string> = {
  start: "",
  live: "Published. Donors can open it now.",
  results: "$9,840 raised of $12,000, 82% of goal.",
};

interface IDemo {
  classes?: string;
}

export function Demo({ classes = "" }: IDemo) {
  const [state, set_state] = useState<State>("start");

  return (
    <figure
      className={`${classes} grid gap-3.5 rounded-card bg-surface p-5 shadow-lift-media sm:p-7 lg:-rotate-1`}
    >
      <figcaption className="text-sm text-gray-11">
        Try this Claude or ChatGPT example
      </figcaption>
      {/* one cell for all three states, so the tallest sets the height and a
          press never moves the page */}
      <div className="grid grid-cols-1">
        <Layer shown={state === "start"} ask={ASK}>
          <Scene
            classes="min-h-37.5 flex-1 lg:min-h-45.5"
            img_classes="lg:inset-auto lg:-top-[22%] lg:left-[11%] lg:h-[172%] lg:w-[78%] lg:scale-100 lg:mask-x-from-86%"
          />
          <div>
            <p className={title_cls}>{TITLE}</p>
            <p className="text-gray-11">Donors can’t see it yet</p>
          </div>
          <dl className="flex gap-8">
            <div>
              <dt className="text-sm text-gray-11">Goal</dt>
              <dd className="figures text-2xl/tight font-bold">$12,000</dd>
            </div>
            <div>
              <dt className="text-sm text-gray-11">Ends</dt>
              <dd className="figures text-2xl/tight font-bold">Dec&nbsp;31</dd>
            </div>
          </dl>
          <button
            type="button"
            onClick={() => set_state("live")}
            className="btn btn-primary min-h-12 self-start px-5 text-base"
          >
            Publish
          </button>
          <Laira src={laira_waving} classes="w-26" />
        </Layer>

        <Layer shown={state === "live"} ask={ASK}>
          <div>
            <LiveTitle />
            <p className="text-gray-11">Donors can open it now</p>
          </div>
          <DonorPage />
          <button
            type="button"
            onClick={() => set_state("results")}
            className="btn min-h-12 gap-2 self-start rounded-card rounded-br-(--radius) bg-accent-4 px-5 text-base text-accent-12 hover:bg-accent-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:bg-accent-5"
          >
            {ASK_RESULTS}
            <ArrowUp className="icon-md" />
          </button>
          <Laira src={laira_cheering} classes="w-26" />
        </Layer>

        <Layer shown={state === "results"} ask={ASK_RESULTS}>
          <LiveTitle />
          <Raised filled={state === "results"} />
          <LastWeek />
          <div className="mt-auto flex flex-wrap items-center gap-x-3.5">
            <SectionLink
              id="connect"
              classes="btn btn-primary min-h-12 px-4 text-base"
            >
              Connect yours
            </SectionLink>
            <button
              type="button"
              onClick={() => set_state("start")}
              className="link py-3 text-sm font-medium"
            >
              Start over
            </button>
          </div>
          <Laira src={laira_trophy} classes="w-18 sm:w-26" />
        </Layer>
      </div>
      <p role="status" className="sr-only">
        {news[state]}
      </p>
    </figure>
  );
}

const title_cls = "font-display text-xl font-bold tracking-tight lg:text-2xl";

interface ILayer {
  shown: boolean;
  /** the message this state answers */
  ask: string;
  children: ReactNode;
}

function Layer({ shown, ask, children }: ILayer) {
  const ref = useRef<HTMLDivElement>(null);
  const was_shown = useRef(shown);

  // the pressed button leaves with its state, so focus goes on to the next one
  useEffect(() => {
    if (shown && !was_shown.current) {
      ref.current?.querySelector<HTMLElement>("a, button")?.focus();
    }
    was_shown.current = shown;
  }, [shown]);

  return (
    <div
      ref={ref}
      inert={!shown}
      // `inert` alone would leave a state's example figures in the page's
      // markdown version, which drops what is aria-hidden but not what is inert
      aria-hidden={!shown || undefined}
      className={`relative col-start-1 row-start-1 flex flex-col gap-3.5 ${
        shown
          ? "transition-[opacity,translate] duration-base ease-out"
          : "invisible translate-y-2 opacity-0"
      }`}
    >
      <p className="flex justify-end">
        <Bubble classes="max-w-[88%] text-balance">
          <span className="sr-only">You ask: </span>
          {ask}
        </Bubble>
      </p>
      <div className="flex flex-1 flex-col gap-3.5 rounded-card bg-band p-4 lg:gap-4 lg:p-5">
        <span className="sr-only">It answers: </span>
        {children}
      </div>
    </div>
  );
}

interface ILaira {
  src: string;
  classes?: string;
}

function Laira({ src, classes = "" }: ILaira) {
  return (
    <Image
      src={src}
      className={`${classes} pointer-events-none absolute -right-7 -bottom-11.5 max-[374px]:w-13 sm:-right-9 sm:-bottom-13.5 lg:-right-13 lg:-bottom-14.5 lg:w-33`}
    />
  );
}

interface IScene {
  classes?: string;
  img_classes?: string;
}

function Scene({ classes = "", img_classes = "" }: IScene) {
  return (
    <div className={`${classes} relative overflow-hidden rounded bg-surface`}>
      <Image
        src={girl_watering_plant}
        className={`${img_classes} absolute inset-0 size-full scale-105 object-cover object-[50%_16%]`}
      />
    </div>
  );
}

function LiveTitle() {
  return (
    <div className="flex items-center gap-3">
      <p className={title_cls}>{TITLE}</p>
      <span className="rounded bg-success-11 px-2 py-0.5 text-xs font-bold text-white">
        Live
      </span>
    </div>
  );
}

function DonorPage() {
  return (
    <div
      role="img"
      aria-label="The donor’s page: Year-end giving, with a Donate button and a picture"
      className="mx-auto grid w-full max-w-68 flex-1 rounded-card bg-gray-12 px-2 pt-2 mask-b-from-[calc(100%-1.75rem)]"
    >
      <div className="flex flex-col gap-2 rounded-t bg-surface px-4 pt-4 lg:px-5">
        <p className="text-xs text-gray-11">{ORG}</p>
        <p className="font-display text-xl font-bold tracking-tight">{TITLE}</p>
        <p className="mt-1 rounded bg-primary p-2 text-center text-sm font-bold text-primary-fg">
          Donate
        </p>
        <Scene classes="mt-1 min-h-24 flex-1" />
      </div>
    </div>
  );
}

interface IRaised {
  filled: boolean;
}

function Raised({ filled }: IRaised) {
  return (
    <div className="grid gap-2">
      <p className="text-gray-11">
        <b className="figures text-3xl/tight font-bold text-gray-12 lg:text-4xl/tight">
          $9,840
        </b>{" "}
        raised of $12,000
      </p>
      <div
        aria-hidden
        className="h-2.5 overflow-hidden rounded-full bg-accent-5"
      >
        <div
          className={`h-full rounded-full bg-primary ${
            filled
              ? "-translate-x-[18%] transition-[translate] delay-(--duration-base) duration-slow ease-out"
              : "-translate-x-full"
          }`}
        />
      </div>
      <p className="text-sm text-gray-11">82% of goal</p>
    </div>
  );
}

function LastWeek() {
  return (
    <div className="mt-auto">
      <p className="text-sm text-gray-11">Last 7 days</p>
      <p className="flex items-center gap-3">
        <b className="figures text-2xl/tight font-bold lg:text-3xl/tight">
          $2,480
        </b>
        <span className="flex items-center gap-1 text-sm font-bold">
          <TrendingUp className="icon-sm text-success-11" />
          Up 25%
        </span>
      </p>
      <svg
        viewBox="0 0 400 56"
        preserveAspectRatio="none"
        fill="none"
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className="h-10 w-full overflow-visible lg:h-14"
      >
        <path
          d="M2 46 32 42 62 44 92 37 122 40 152 33 182 36 200 35"
          vectorEffect="non-scaling-stroke"
          className="stroke-accent-8"
        />
        <path
          d="M200 35 233 30 266 32 299 22 332 24 365 13 398 5"
          vectorEffect="non-scaling-stroke"
          className="stroke-primary"
        />
      </svg>
    </div>
  );
}
