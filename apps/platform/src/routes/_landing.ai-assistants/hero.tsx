import { type MouseEvent, useId } from "react";
import { type ClientId, clients } from "#/components/connector/clients";
import { ClientLogo } from "./logo";
import { Screen } from "./screen";
import { APPS } from "./use-app";

interface IHero {
  classes?: string;
  on_open: (id: ClientId) => void;
}

export function Hero({ classes = "", on_open }: IHero) {
  const label_id = useId();

  return (
    <section
      className={`${classes} @container relative overflow-x-clip bg-primary-deep pt-8 text-primary-deep-fg [--ring:var(--primary-deep-fg)] sm:pt-14 sm:pb-6 lg:flex lg:min-h-170 lg:items-center lg:py-20`}
    >
      <div className="page sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-6 lg:block">
        <h1 className="text-4xl/10.5 font-medium tracking-tight max-[359px]:text-3xl/9 md:text-5xl/13 xl:text-6xl/16.5">
          <span className="block">How are your</span>{" "}
          <span className="block">campaigns doing?</span>{" "}
          <span className="block">Just ask.</span>
        </h1>
        <div className="mt-5 sm:mt-0 lg:mt-14">
          <p id={label_id} className="text-lg/7 font-medium lg:text-xl/7">
            Connect Better&nbsp;Giving&nbsp;to
          </p>
          <div
            role="group"
            aria-labelledby={label_id}
            className="mt-2.5 flex flex-wrap gap-2 sm:mt-4 sm:w-60 sm:flex-col sm:gap-3"
          >
            {APPS.map((id) => (
              <AppLink key={id} id={id} on_open={on_open} />
            ))}
          </div>
          <p className="mt-2.5 text-base sm:mt-3.5 lg:text-lg/6.5">
            For nonprofits already on Better&nbsp;Giving
          </p>
        </div>
      </div>
      <div className="mt-6 sm:mt-8 lg:mt-0">
        <Screen />
      </div>
    </section>
  );
}

interface IAppLink {
  id: ClientId;
  on_open: (id: ClientId) => void;
}

/** a real link to the app's steps, which works before the script does */
function AppLink({ id, on_open }: IAppLink) {
  const open = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    e.preventDefault();
    on_open(id);
  };

  return (
    <a
      href={`#${id}`}
      onClick={open}
      className="btn btn-lg btn-secondary flex-auto gap-1.5 px-1.5 text-base sm:gap-2 sm:text-lg"
    >
      <ClientLogo id={id} />
      {clients[id].name}
    </a>
  );
}
