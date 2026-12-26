import { type ClientId, clients } from "#/components/connector/clients";
import { Demo } from "./demo";
import { ClientLogo } from "./logo";
import { replace_hash } from "./replace-hash";

interface IHero {
  classes?: string;
}

export function Hero({ classes = "" }: IHero) {
  return (
    <section
      className={`${classes} overflow-x-clip bg-linear-to-b from-background to-band pt-10 pb-20 md:pt-16`}
    >
      <div className="page grid items-center gap-12 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="grid gap-5">
          <h1 className="hero-heading">
            Connect your Better&nbsp;Giving account to{" "}
            <span className="text-primary">Claude, ChatGPT or&nbsp;Gemini</span>
          </h1>
          <p className="max-w-lg text-lg/relaxed text-pretty text-gray-11">
            <span className="sm:block">
              For admins of nonprofits already on Better&nbsp;Giving.
            </span>{" "}
            Pick your app to connect.
          </p>
          <div className="flex flex-wrap gap-2 sm:gap-3 lg:mt-1 lg:max-w-[33rem]">
            <AppLink id="claude" />
            <AppLink id="chatgpt" />
            <AppLink id="gemini" />
          </div>
        </div>
        <Demo classes="mx-auto w-full max-w-lg" />
      </div>
    </section>
  );
}

interface IAppLink {
  id: ClientId;
}

/** a plain link, not the router's: the panels show by `:target`, which only the
 *  browser's own jump to a hash updates */
function AppLink({ id }: IAppLink) {
  return (
    <a
      href={`#${id}`}
      onClick={replace_hash}
      className="btn btn-lg btn-secondary min-w-max flex-1 gap-1.5 px-1 text-base max-[359px]:gap-0.5 max-[359px]:px-0.5 sm:gap-2 max-[359px]:text-sm lg:text-lg"
    >
      <ClientLogo id={id} />
      <span>
        <span className="sr-only">Connect </span>
        {clients[id].name}
      </span>
    </a>
  );
}
