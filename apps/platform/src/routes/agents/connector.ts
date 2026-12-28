/** the hosted MCP server a nonprofit connects to its own account. it is a
 *  separate service on its own host, so a preview names the same one */
export const CONNECTOR_URL = "https://app.connect.better.giving/mcp";
export const CONNECTOR_DOCS_URL = "https://app.connect.better.giving/docs";

export const CONNECTOR_NAME = "better-giving-connector";
export const CONNECTOR_TITLE = "Better Giving Connector";
export const CONNECTOR_DESCRIPTION =
  "For nonprofits: connect Claude, ChatGPT or Gemini to your own Better Giving account. Read campaigns, donation forms, donors, gifts and results, and create, edit and publish campaigns and donation forms. Requires an existing Better Giving account that runs a nonprofit. It cannot move money. Sign-in works only from Claude, ChatGPT and Gemini.";

/** the connector's section of /llms.txt, /agents and /agents/skill.md. some
 *  assistants can open those files and no web page, so it carries the whole
 *  setup. public/llm.txt holds the same words, and its test compares them. what
 *  to tell the person is what /ai-assistants tells them: its two sentences on
 *  donor data are fixed by a legal check, never shorten or reword them */
export const CONNECTOR_GUIDE = `## Better Giving Connector (MCP, for nonprofits)

People who run a nonprofit on Better Giving can manage its account from Claude, ChatGPT or Gemini. This is a separate server from agent donations above: that one is for donors, and this one is for a nonprofit's own account.

- Endpoint: ${CONNECTOR_URL} (MCP over Streamable HTTP, OAuth sign-in, no API key or local install)
- [Setup guide](${CONNECTOR_DOCS_URL}): how to connect, what it can do, and example requests
- [Connect page](https://better.giving/ai-assistants): the steps for each app, to give to a person
- [Support](https://app.connect.better.giving/support)
- [Privacy](https://app.connect.better.giving/privacy)

Who can use it: an admin of a nonprofit that already has a Better Giving account. A new nonprofit registers first at https://better.giving/register.

If you are an assistant: sign-in works only from the Claude web, desktop, and mobile apps, ChatGPT, and custom apps in Gemini. From anywhere else, including a coding tool or an agent on the person's own computer, do not try to connect to the endpoint yourself. Give the person the steps below for the app they use.

Tell the person this before they connect:

- It can read donors' names, email addresses and donations. Your AI assistant's provider handles donor data under its own terms and privacy policy. You remain [responsible](https://app.connect.better.giving/terms) for that data.
- New donation forms can go live without asking you.
- Publishing or ending a campaign needs your yes. It can't move money. Revoke it any time, under Integrations in your dashboard.

To connect in ChatGPT:

1. Open [Better Giving in ChatGPT](https://chatgpt.com/plugins/plugin_asdk_app_6ae1304e738c8191a9ba2c0d10fe2f14), or open Plugins and search for "Better Giving". Availability depends on the ChatGPT plan and workspace.
2. Choose Install plugin if it is shown, then Connect.
3. Log in at better.giving, choose your nonprofit, and choose Allow.

To connect in Claude:

1. Open https://claude.ai/customize/connectors, choose Add, then Add custom connector. On Team and Enterprise plans, an owner first adds it in Organization settings, under Connectors. Members then open https://claude.ai/customize/connectors and go to step 4.
2. Enter ${CONNECTOR_URL} and choose Continue.
3. Check that Sign-in method says OAuth, then choose Add.
4. Choose Connect, log in at better.giving, choose your nonprofit, and choose Allow.

To connect in Gemini:

Google allows this only for personal Google accounts, not work or school ones, for people 18 or over in the US who use English and have History on. Add it on the Gemini website, on a computer or in a phone's browser, not in the Gemini app.

1. Open https://gemini.google.com/customize/connectors?mcp_url=https%3A%2F%2Fapp.connect.better.giving%2Fmcp. If no box opens, go to Customize, then Connectors, choose + Custom, and enter ${CONNECTOR_URL}.
2. Choose Next, tick the checkbox to accept, then choose Connect. Scroll down and choose Agree and continue.
3. Log in at better.giving, choose your nonprofit, and choose Allow.
4. Back in Gemini, choose Connect again.
5. In a chat, type @Better and choose Better Giving.

Gemini can start and publish a campaign too, and say how it is doing. It answers in text, with no campaign card or Publish button: to publish, the person says yes in the chat, then chooses Allow when Gemini asks.

To check that it worked, in any of these apps, ask: "Show me my published campaigns."

What it can do:

- Read campaigns, the donation page, donation forms, donors, gifts, monthly gifts, and fundraising results
- Create and edit campaigns, add photos to them, and publish or end one after the person says yes
- Create, edit, and publish donation forms. A new form can go live without asking; a change donors would see on a live form needs the person's yes

Limits: it acts only on the one nonprofit account that was connected. It cannot charge a card, refund a gift, change a monthly gift, or pay out funds.
`;
