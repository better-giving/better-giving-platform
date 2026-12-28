import { Image } from "@better-giving/ui";
import { type ClientId, clients } from "#/components/connector/clients";

interface IClientLogo {
  id: ClientId;
  /** its box, as tall as the text beside it unless given */
  size?: string;
}

const fill: Record<ClientId, string> = {
  chatgpt: "bg-black",
  claude: "",
  gemini: "",
};

/** an assistant's logo. the name always stands next to it, so the logo itself
 *  says nothing to a screen reader. forced colors would drop the fill the
 *  ChatGPT one needs */
export function ClientLogo({ id, size = "size-[1em]" }: IClientLogo) {
  return (
    <span
      className={`${fill[id]} ${size} inline-flex forced-color-adjust-none shrink-0 items-center justify-center align-[-0.125em]`}
    >
      <Image src={clients[id].logo} className="size-full" />
    </span>
  );
}
