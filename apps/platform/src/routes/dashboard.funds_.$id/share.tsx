import { Clipboard } from "@ark-ui/react/clipboard";
import { share_links } from "#/components/share-btn";
import { Address } from "#/components/supporter-campaign/parts";

const COPIED_MS = 2000;

interface IShare {
  campaign: string;
  url: string;
}

/** a live campaign's link, to copy or to post */
export function Share({ campaign, url }: IShare) {
  return (
    <section aria-labelledby="share-title" className="@container grid gap-4">
      <h2 id="share-title" className="text-2xl font-bold">
        Share your page
      </h2>
      <Clipboard.Root value={url} timeout={COPIED_MS}>
        <Clipboard.Context>
          {({ copied }) => (
            <div className="flex flex-col gap-3 sm:flex-row">
              <p className="grid min-h-13 min-w-0 flex-1 content-center rounded border border-input bg-surface px-4 py-3 text-sm wrap-anywhere select-all sm:text-base">
                <span>
                  <Address address={url.replace(/^https?:\/\//, "")} />
                </span>
              </p>
              <Clipboard.Trigger
                aria-label={copied ? "Copied" : "Copy link"}
                className="btn btn-primary btn-lg sm:min-w-37"
              >
                {copied ? "Copied" : "Copy link"}
              </Clipboard.Trigger>
              <span role="status" className="sr-only">
                {copied ? "Copied" : ""}
              </span>
            </div>
          )}
        </Clipboard.Context>
      </Clipboard.Root>
      <ul className="grid grid-cols-5 gap-1 @2xl:gap-3">
        {share_links({ orgName: campaign, url }).map((x) => (
          <li key={x.name}>
            <a
              href={x.href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 flex-col items-center justify-center gap-1.5 rounded py-2 text-xs font-medium text-gray-12 transition-colors duration-base hover:bg-gray-4 focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 @2xl:flex-row @2xl:gap-2 @2xl:border @2xl:border-gray-7 @2xl:px-2 @2xl:text-sm @2xl:font-semibold"
            >
              <span className="grid shrink-0 place-items-center *:size-5 *:object-contain @2xl:*:size-3.5">
                {x.icon}
              </span>
              {x.name}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
