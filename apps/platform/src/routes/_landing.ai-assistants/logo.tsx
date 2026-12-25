import { Image } from "@better-giving/ui";
import { type ClientId, clients } from "#/components/connector/clients";

interface IClientLogo {
  id: ClientId;
}

const fill: Record<ClientId, string> = {
  chatgpt: "bg-black",
  claude: "",
  gemini: "bg-surface",
};

/** an assistant's logo on a tile as tall as the text beside it. the name always
 *  stands next to it, so the logo itself says nothing to a screen reader */
export function ClientLogo({ id }: IClientLogo) {
  return (
    <span
      className={`${fill[id]} inline-flex size-[1em] shrink-0 items-center justify-center align-[-0.125em]`}
    >
      <Image
        src={clients[id].logo}
        className={id === "gemini" ? "size-[88%]" : "size-full"}
      />
    </span>
  );
}
