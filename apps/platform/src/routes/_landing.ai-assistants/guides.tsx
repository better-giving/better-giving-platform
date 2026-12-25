import { ExtLink } from "@better-giving/ui";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { ClientId } from "#/components/connector/clients";
import { CONNECTOR_URL } from "#/routes/agents/connector";
import { Address } from "./address";
import { Bubble } from "./bubble";

const CHATGPT_PLUGIN_URL =
  "https://chatgpt.com/plugins/plugin_asdk_app_6ae1304e738c8191a9ba2c0d10fe2f14";

interface IGuide {
  /** who can connect this app, read before step 1 */
  limits: ReactNode;
  steps: ReactNode;
}

export const guides: Record<ClientId, IGuide> = {
  claude: {
    limits: (
      <>
        <p>
          <b>On Team or Enterprise</b>, an owner adds it first, under
          Organization settings&nbsp;&gt; Connectors&nbsp;&gt; Add&nbsp;&gt;
          Custom&nbsp;&gt; Web. Members then do steps 1, 5 and 6.
        </p>
        <p>
          <b>Claude Free</b> holds one custom connector.
        </p>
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
          Press <b>+ Add</b>, then <b>Add custom connector</b>.
        </Step>
        <Step>
          Paste this address and press <b>Continue</b>.
          <Address variant="primary" />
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
          To check it worked, ask <CheckBubble inline />
        </Step>
      </>
    ),
  },
  chatgpt: {
    limits: <p>Availability depends on your ChatGPT plan and workspace.</p>,
    steps: (
      <>
        <Step>
          <OpenApp href={CHATGPT_PLUGIN_URL}>
            Open Better&nbsp;Giving in&nbsp;ChatGPT
          </OpenApp>
        </Step>
        <Step>
          Press <b>Install plugin</b> if you see it, then <b>Connect</b>.
        </Step>
        <Step>
          Log in at better.giving, choose your nonprofit and press <b>Allow</b>.
        </Step>
        <Step>
          To check it worked, ask <CheckBubble inline />
        </Step>
      </>
    ),
  },
  gemini: {
    limits: (
      <>
        <p>
          <b>Personal Google accounts only</b>, not work or school. You must be
          18 or over, in the US and using English, with History on.
        </p>
        <p>
          <b>Add it on the Gemini website</b>, on a computer or in your phone’s
          browser, not in the Gemini app. Once added, it works in both.
        </p>
        <p>
          <b>It can start and publish a campaign too.</b> Gemini answers in
          text, with no Publish button, so you say yes in the chat.
        </p>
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
          <p className="mt-4 text-base text-balance text-gray-11">
            If no box opens, go to <b>Customize</b>, then <b>Connectors</b>,
            press <b>+&nbsp;Custom</b> and paste this address.
          </p>
          <Address variant="secondary" />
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
          In a chat, type <b>@Better</b> and choose <b>Better Giving</b>. To
          check it worked, ask <CheckBubble />
        </Step>
      </>
    ),
  },
};

interface IStep {
  children: ReactNode;
}

/** the number is painted by CSS, to sit beside the tall first link; the list
 *  itself still counts for a screen reader */
function Step({ children }: IStep) {
  return (
    <li className="relative ps-9 text-lg text-pretty [counter-increment:step] before:absolute before:start-0 before:top-0 before:font-display before:text-xl/7 before:font-bold before:text-primary before:content-[counter(step)] first:before:leading-13">
      {children}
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
      className="btn btn-lg btn-primary w-full justify-between px-3.5 text-start text-base text-balance whitespace-normal sm:w-fit sm:text-lg"
    >
      {children}
      <ExternalLink className="icon-md" />
    </ExtLink>
  );
}

interface ICheckBubble {
  /** sits on the sentence's own line where there is room */
  inline?: boolean;
}

function CheckBubble({ inline = false }: ICheckBubble) {
  return (
    <Bubble
      classes={
        inline
          ? "my-2 block w-fit max-w-51 sm:-my-2 sm:ms-1 sm:inline-block sm:max-w-none"
          : "my-2 block w-fit max-w-51 sm:max-w-none"
      }
    >
      Show me my published campaigns.
    </Bubble>
  );
}
