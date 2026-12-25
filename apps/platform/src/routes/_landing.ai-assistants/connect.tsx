import { ExtLink } from "@better-giving/ui";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useLocation } from "react-router";
import {
  CLIENT_IDS,
  type ClientId,
  clients,
} from "#/components/connector/clients";
import { CONNECTOR_DOCS_URL } from "#/routes/agents/connector";
import { guides } from "./guides";
import { ClientLogo } from "./logo";
import { replace_hash } from "./replace-hash";

interface IConnect {
  classes?: string;
}

/** the address picks the app: a panel shows while it is `:target`, and Claude
 *  shows while neither of the others is. so a link can open any app, and the
 *  picker works before the page's script does */
export function Connect({ classes = "" }: IConnect) {
  const shown = useSyncExternalStore(on_hash_change, shown_app, () => null);
  use_jump_after_router();
  use_jump_on_return();

  return (
    <section
      id="connect"
      className={`${classes} group/picker bg-band pt-24 pb-16`}
    >
      <div className="page">
        <h2 className="section-heading text-center">Connect your app</h2>
        <nav
          aria-label="Choose your app"
          className="mx-auto mt-8 flex max-w-lg flex-wrap gap-1 rounded-card bg-accent-4 p-1"
        >
          <AppTab id="claude" shown={shown === "claude"} />
          <AppTab id="chatgpt" shown={shown === "chatgpt"} />
          <AppTab id="gemini" shown={shown === "gemini"} />
        </nav>
        <Panel id="claude" />
        <Panel id="chatgpt" />
        <Panel id="gemini" />
        <p className="mt-10 flex flex-wrap justify-center gap-x-8 gap-y-2 text-sm">
          <ExtLink
            href="https://app.connect.better.giving/support"
            className="link py-1"
          >
            Get help connecting
          </ExtLink>
          <ExtLink href={CONNECTOR_DOCS_URL} className="link py-1">
            Everything it can do
          </ExtLink>
          <ExtLink
            href="https://app.connect.better.giving/privacy"
            className="link py-1"
          >
            Connector privacy policy
          </ExtLink>
        </p>
      </div>
    </section>
  );
}

function on_hash_change(notify: () => void) {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
}

/** read from `:target` and not the hash, so it names the panel CSS shows even
 *  where a script changed the address without a jump */
function shown_app(): ClientId {
  if (document.querySelector("#chatgpt:target")) return "chatgpt";
  if (document.querySelector("#gemini:target")) return "gemini";
  return "claude";
}

/** the router saves scroll positions by key, and every hash jump it didn't make
 *  has the same one. so its scroll restoration can take a pick back to where
 *  the page was left after an earlier one. this runs after that and returns to
 *  the picked panel */
function use_jump_after_router() {
  const location = useLocation();
  const handled = useRef(location);

  useEffect(() => {
    if (handled.current === location) return;
    handled.current = location;
    if (!location.hash) return;
    document.querySelector("#connect :target")?.scrollIntoView();
  }, [location]);
}

/** when the router brings the page back, as on Back from another page, it makes
 *  no hash jump, so nothing is `:target` though the address names an app. this
 *  has the browser make that jump */
function use_jump_on_return() {
  useEffect(() => {
    const { hash } = window.location;
    if (!CLIENT_IDS.some((id) => hash === `#${id}`)) return;
    if (document.querySelector("#connect :target")) return;
    window.location.replace(hash);
    // the hash stays the same, so the browser sends no `hashchange` for this
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }, []);
}

const chosen_tab: Record<ClientId, string> = {
  claude:
    "group-not-has-[:is(#chatgpt,#gemini):target]/picker:bg-surface group-not-has-[:is(#chatgpt,#gemini):target]/picker:text-gray-12 group-not-has-[:is(#chatgpt,#gemini):target]/picker:shadow-track-fill",
  chatgpt:
    "group-has-[#chatgpt:target]/picker:bg-surface group-has-[#chatgpt:target]/picker:text-gray-12 group-has-[#chatgpt:target]/picker:shadow-track-fill",
  gemini:
    "group-has-[#gemini:target]/picker:bg-surface group-has-[#gemini:target]/picker:text-gray-12 group-has-[#gemini:target]/picker:shadow-track-fill",
};

interface IAppTab {
  id: ClientId;
  shown: boolean;
}

function AppTab({ id, shown }: IAppTab) {
  return (
    <a
      href={`#${id}`}
      onClick={replace_hash}
      aria-current={shown || undefined}
      className={`${chosen_tab[id]} flex h-12 min-w-max flex-1 items-center justify-center gap-2 rounded font-bold text-accent-12 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring not-aria-[current]:hover:bg-accent-5 max-[359px]:gap-1 max-[359px]:text-sm`}
    >
      <ClientLogo id={id} />
      {clients[id].name}
    </a>
  );
}

// a browser without `:has()` shows all three panels, one under the other
const hidden_panel: Record<ClientId, string> = {
  claude: "group-has-[:is(#chatgpt,#gemini):target]/picker:hidden",
  chatgpt: "supports-[selector(:has(a))]:not-target:hidden",
  gemini: "supports-[selector(:has(a))]:not-target:hidden",
};

interface IPanel {
  id: ClientId;
}

function Panel({ id }: IPanel) {
  return (
    <section
      id={id}
      className={`${hidden_panel[id]} mx-auto mt-4 grid max-w-5xl scroll-mt-50 gap-8 rounded-card bg-surface px-5 pt-7 pb-8 shadow-track-fill sm:p-10 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-12 lg:p-12`}
    >
      <div>
        <h3 className="flex items-center gap-2.5 font-display text-2xl font-bold tracking-tight">
          <ClientLogo id={id} />
          Connect {clients[id].name}
        </h3>
        <div className="mt-4 grid gap-3 text-pretty">{guides[id].limits}</div>
      </div>
      <ol
        // an empty marker and not `none`, which stops safari announcing a list
        className="grid list-[''] content-start gap-6 [counter-reset:step]"
      >
        {guides[id].steps}
      </ol>
    </section>
  );
}
