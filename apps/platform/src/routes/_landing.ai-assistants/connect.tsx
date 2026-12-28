import { Tabs } from "@ark-ui/react/tabs";
import { ExtLink } from "@better-giving/ui";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { type ClientId, clients } from "#/components/connector/clients";
import { CONNECTOR_DOCS_URL } from "#/routes/agents/connector";
import { Facts, guides } from "./guides";
import { ClientLogo } from "./logo";
import { Notes } from "./notes";
import { APPS } from "./use-app";

const tab_id = (id: string) => `tab-${id}`;

// the panels are ours: given their ids, the tabs would take away the tab stop,
// and with it the focus, of one that has links in it
const ids = { trigger: tab_id };

interface IConnect {
  classes?: string;
  /** null: none is chosen. undefined: not known yet, the address decides */
  app: ClientId | null | undefined;
  on_pick: (id: ClientId) => void;
}

export function Connect({ classes = "", app, on_pick }: IConnect) {
  return (
    <section
      className={`${classes} group/choice pt-14 pb-20 md:pt-24 ${app ? "md:pb-24" : "md:pb-32"}`}
    >
      <Tabs.Root
        ids={ids}
        value={app ?? null}
        onValueChange={(e) => on_pick(e.value as ClientId)}
        // arrow keys only move between the apps: choosing swaps the whole page
        // below, and the address with it
        activationMode="manual"
        className="page"
      >
        <h2
          id="connect"
          className="scroll-mt-6 text-3xl/9 font-medium tracking-tight sm:text-4.5xl/12 lg:text-5xl/14"
        >
          Connect the one you&nbsp;use.
        </h2>
        <Tabs.List
          aria-label="Your app"
          // as many beside each other as their names have room for
          className="mt-6 grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.25rem),1fr))] gap-2 sm:gap-4 md:mt-10 lg:gap-6 [@media(scripting:none)]:hidden"
        >
          {APPS.map((id) => (
            <AppTab
              key={id}
              id={id}
              pending={app === undefined}
              // with none chosen, the tab key still has to land on one
              tab_stop={app ? app === id : id === APPS[0]}
            />
          ))}
        </Tabs.List>
        {APPS.map((id) => (
          <Panel
            key={id}
            id={id}
            shown={app === undefined ? undefined : app === id}
          />
        ))}
      </Tabs.Root>
    </section>
  );
}

/** moves to the choice after an app was opened from further up the page */
export function show_choice(id: ClientId) {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document
    .getElementById("connect")
    ?.scrollIntoView({ behavior: reduce ? "auto" : "smooth" });
  document.getElementById(tab_id(id))?.focus({ preventScroll: true });
}

/** the chosen look before the script runs, for an address that names the app */
const target_tab: Record<ClientId, string> = {
  claude:
    "group-has-[#claude:target]/choice:border-primary group-has-[#claude:target]/choice:bg-accent-3 group-has-[#claude:target]/choice:inset-ring group-has-[#claude:target]/choice:before:block",
  chatgpt:
    "group-has-[#chatgpt:target]/choice:border-primary group-has-[#chatgpt:target]/choice:bg-accent-3 group-has-[#chatgpt:target]/choice:inset-ring group-has-[#chatgpt:target]/choice:before:block",
  gemini:
    "group-has-[#gemini:target]/choice:border-primary group-has-[#gemini:target]/choice:bg-accent-3 group-has-[#gemini:target]/choice:inset-ring group-has-[#gemini:target]/choice:before:block",
};

interface IAppTab {
  id: ClientId;
  /** the choice isn't known yet */
  pending: boolean;
  tab_stop: boolean;
}

function AppTab({ id, pending, tab_stop }: IAppTab) {
  return (
    <Tabs.Trigger
      value={id}
      aria-controls={id}
      tabIndex={tab_stop ? 0 : -1}
      // the bar at the foot says which one is chosen without color
      className={`${pending ? target_tab[id] : ""} btn btn-secondary min-h-26 min-w-0 flex-col gap-2.5 overflow-hidden px-1 text-lg/6 font-semibold inset-ring-primary transition-none before:absolute before:inset-x-0 before:bottom-0 before:hidden before:h-1.25 before:bg-primary aria-selected:border-primary aria-selected:bg-accent-3 aria-selected:inset-ring aria-selected:before:block sm:min-h-30 sm:flex-row sm:gap-3.5 sm:rounded-card sm:text-2xl/8 sm:tracking-tight sm:before:h-1.75 lg:text-3xl/10 forced-colors:before:bg-[Highlight]`}
    >
      <ClientLogo id={id} size="size-7 sm:size-[1em]" />
      {clients[id].name}
    </Tabs.Trigger>
  );
}

const help = [
  {
    label: "Help connecting",
    url: "https://app.connect.better.giving/support",
  },
  { label: "What it can do", url: CONNECTOR_DOCS_URL },
  {
    label: "Connector privacy policy",
    url: "https://app.connect.better.giving/privacy",
  },
];

interface IPanel {
  id: ClientId;
  /** undefined: not known yet, the address decides */
  shown: boolean | undefined;
}

/** always on the page, for a reader without the script and for the page's
 *  markdown version. so css hides it, and not the `hidden` attribute, which the
 *  markdown version leaves out */
function Panel({ id, shown }: IPanel) {
  const { limit, steps, notes } = guides[id];
  const hides =
    shown === undefined
      ? "[@media(scripting:enabled)]:[&:not(:target,:has(:target))]:hidden"
      : shown
        ? ""
        : "hidden";

  return (
    <section
      id={id}
      role="tabpanel"
      aria-labelledby={tab_id(id)}
      // none without the script, which shows every app's
      tabIndex={shown ? 0 : undefined}
      className={`${hides} scroll-mt-47 pt-8 text-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:scroll-mt-60 md:pt-14 [@media(scripting:none)]:scroll-mt-0 [@media(scripting:none)]:not-first-of-type:pt-28`}
    >
      {/* the tabs name the app, and without the script there are none */}
      <h3 className="mb-6 hidden items-center gap-3 text-2xl/8 font-semibold [@media(scripting:none)]:flex">
        <ClientLogo id={id} />
        {clients[id].name}
      </h3>
      <Row title="Before you connect">
        <div className="grid max-w-152 gap-3.5">
          <Facts app={id} />
        </div>
      </Row>
      <Row title={`Connect ${clients[id].name}`} classes="mt-14 md:mt-20">
        <div className="max-w-163">
          <p>For admins. It reaches only the nonprofit you&nbsp;connect.</p>
          <p className="mt-3.5">{limit}</p>
          <ol className="mt-7 grid list-[''] gap-6 [counter-reset:step] md:mt-8">
            {steps}
          </ol>
        </div>
      </Row>
      <div className="mt-14 grid gap-4 md:mt-16 lg:grid-cols-3 lg:gap-6">
        <ul
          aria-label="Help"
          className="grid content-start list-[''] lg:-mt-2.5"
        >
          {help.map(({ label, url }) => (
            <li key={url}>
              <ExtLink
                href={url}
                className="link inline-flex min-h-11 items-center gap-2 font-semibold"
              >
                {label}
                <ExternalLink className="icon-md" />
              </ExtLink>
            </li>
          ))}
        </ul>
        <div className="lg:col-span-2">
          <Notes app={id} notes={notes} />
        </div>
      </div>
    </section>
  );
}

interface IRow {
  classes?: string;
  title: string;
  children: ReactNode;
}

/** a heading with its text beside it, on the columns of the three tabs */
function Row({ classes = "", title, children }: IRow) {
  return (
    <div
      className={`${classes} grid gap-4 lg:grid-cols-3 lg:items-start lg:gap-6`}
    >
      <h3 className="text-2xl/7.5 font-medium tracking-tight md:text-3xl/9">
        {title}
      </h3>
      <div className="lg:col-span-2 lg:pt-1.5">{children}</div>
    </div>
  );
}
