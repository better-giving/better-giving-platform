import { ExtLink } from "@better-giving/ui";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { ClientId } from "#/components/connector/clients";
import { CONNECTOR_URL } from "#/routes/agents/connector";
import { Address } from "./address";
import { ASK } from "./example";
import { inline_link, NoteMark } from "./notes";

const CHATGPT_PLUGIN_URL =
  "https://chatgpt.com/plugins/plugin_asdk_app_6ae1304e738c8191a9ba2c0d10fe2f14";

/** what a new donation form does today. when the connector starts asking first,
 *  this changes together with every place `CONNECTOR_GUIDE` says it */
const FORMS_FACT = <>New donation forms can go live without asking&nbsp;you.</>;

interface IFacts {
  app: ClientId;
}

/** what to know before connecting, the same for every app */
export function Facts({ app }: IFacts) {
  return (
    <>
      <p>
        It can read donors’ names, email addresses and donations.{" "}
        {/* fixed by a legal check: never shorten, reword or part these two
            sentences */}
        Your AI assistant’s provider handles donor data under its own terms and
        privacy policy. You remain{" "}
        <ExtLink
          href="https://app.connect.better.giving/terms"
          className={`${inline_link} py-3`}
        >
          responsible
        </ExtLink>{" "}
        for that data.
      </p>
      <p>{FORMS_FACT}</p>
      <p>
        Publishing or ending a campaign needs your&nbsp;yes.
        <NoteMark app={app} n={1} /> It can’t move money. Revoke it any time,
        under Integrations in your&nbsp;dashboard.
      </p>
    </>
  );
}

const DRAFTS_NOTE =
  "New campaigns start as drafts. Changing a live donation form in a way donors would see needs your yes too.";

interface IGuide {
  /** who can connect this app */
  limit: ReactNode;
  steps: ReactNode;
  /** what the marks in the facts and the limit point at, in their order */
  notes: ReactNode[];
}

export const guides: Record<ClientId, IGuide> = {
  claude: {
    limit: (
      <>
        On Team or Enterprise, an owner adds it&nbsp;first.
        <NoteMark app="claude" n={2} />
      </>
    ),
    steps: (
      <>
        <Step>
          <OpenApp href="https://claude.ai/customize/connectors">
            Open connectors in Claude
          </OpenApp>
        </Step>
        <Step>
          Press <b>+&nbsp;Add</b>, then <b>Add custom connector</b>.
        </Step>
        <Step>
          Paste this address and press <b>Continue</b>.
          <Address />
        </Step>
        <Step>
          Check that <b>Sign-in method</b> says <b>OAuth</b>, then press{" "}
          <b>Add</b>.
        </Step>
        <Step>
          Press <b>Connect</b>, log in at better.giving, choose your nonprofit
          and press <b>Allow</b>.
        </Step>
        <Step>
          To check it worked, ask <Check />
        </Step>
      </>
    ),
    notes: [
      DRAFTS_NOTE,
      <>
        On Claude Team and Enterprise, owners add it under Organization
        settings&nbsp;&gt; Connectors&nbsp;&gt; Add&nbsp;&gt; Custom&nbsp;&gt;
        Web. Members then do steps 1, 5 and&nbsp;6. Claude Free holds one custom
        connector.
      </>,
    ],
  },
  chatgpt: {
    limit: "Availability depends on your ChatGPT plan and workspace.",
    steps: (
      <>
        <Step>
          <OpenApp href={CHATGPT_PLUGIN_URL}>
            Open Better&nbsp;Giving in ChatGPT
          </OpenApp>
        </Step>
        <Step>
          Press <b>Install plugin</b> if you see it, then <b>Connect</b>.
        </Step>
        <Step>
          Log in at better.giving, choose your nonprofit and press <b>Allow</b>.
        </Step>
        <Step>
          To check it worked, ask <Check />
        </Step>
      </>
    ),
    notes: [DRAFTS_NOTE],
  },
  gemini: {
    limit: (
      <>
        Personal Google accounts only, not work or&nbsp;school.
        <NoteMark app="gemini" n={2} />
      </>
    ),
    steps: (
      <>
        <Step>
          <OpenApp
            href={`https://gemini.google.com/customize/connectors?mcp_url=${encodeURIComponent(CONNECTOR_URL)}`}
          >
            Open connectors in Gemini
          </OpenApp>
          <p className="mt-3">
            If no box opens, go to <b>Customize</b>, then <b>Connectors</b>,
            press <b>+&nbsp;Custom</b> and paste this address.
          </p>
          <Address />
        </Step>
        <Step>
          Press <b>Next</b>, tick the checkbox to accept, then press{" "}
          <b>Connect</b>. Scroll down and press <b>Agree and continue</b>.
        </Step>
        <Step>
          Log in at better.giving, choose your nonprofit and press <b>Allow</b>.
        </Step>
        <Step>
          Back in Gemini, press <b>Connect</b> again.
        </Step>
        <Step>
          In a chat, type <Typed>@Better</Typed> and choose <b>Better Giving</b>
          . To check it worked,&nbsp;ask <Check />
        </Step>
      </>
    ),
    notes: [
      DRAFTS_NOTE,
      "You must be 18 or over, in the US and using English, with History on. Add it on the Gemini website, on a computer or in your phone’s browser, not in the Gemini app. Google says it then works in both. It can start and publish a campaign too. Gemini answers in text, so you say yes in the chat.",
    ],
  },
};

interface IStep {
  children: ReactNode;
}

/** css counts: a number in the text would double the one the markdown version
 *  gives a list. the first stands beside a tall link */
function Step({ children }: IStep) {
  return (
    <li className="grid grid-cols-[--spacing(8.5)_minmax(0,1fr)] [counter-increment:step] before:font-semibold before:content-[counter(step)] first:before:leading-13 md:grid-cols-[--spacing(11)_minmax(0,1fr)]">
      <div>{children}</div>
    </li>
  );
}

interface IOpenApp {
  href: string;
  children: ReactNode;
}

function OpenApp({ href, children }: IOpenApp) {
  return (
    <ExtLink
      href={href}
      className="btn btn-lg btn-primary px-2.5 text-base wrap-anywhere whitespace-normal md:w-fit md:px-5 md:text-lg"
    >
      {children}
      <ExternalLink className="icon-md md:icon-lg" />
    </ExtLink>
  );
}

interface ITyped {
  children: ReactNode;
}

/** words to type, without quote marks somebody might copy */
function Typed({ children }: ITyped) {
  return (
    <code className="rounded bg-gray-3 box-decoration-clone px-1.5 py-0.5 text-sm tracking-tight sm:text-base">
      {children}
    </code>
  );
}

function Check() {
  return (
    <>
      <br />
      <Typed>{ASK}</Typed>
    </>
  );
}
