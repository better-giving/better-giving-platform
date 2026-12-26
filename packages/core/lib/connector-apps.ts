/** the AI apps the connector sends people from, by the id it puts in the allow
 *  URL's `?client=`, each with the name people know it by. it is a label only
 *  and grants nothing. */
export const CONNECTOR_APP_IDS = ["chatgpt", "claude", "gemini"] as const;
export type ConnectorAppId = (typeof CONNECTOR_APP_IDS)[number];

export const connector_app_names: Record<ConnectorAppId, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
};

export const parse_connector_app = (
  raw: string | null
): ConnectorAppId | null => CONNECTOR_APP_IDS.find((id) => id === raw) ?? null;
