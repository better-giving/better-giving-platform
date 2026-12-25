import { Avatar } from "@better-giving/ui";
import { type ReactNode, useId, useMemo } from "react";
import { RichText, to_content } from "#/components/rich-text";
import { to_document } from "@/helpers/portable-text";
import { LabeledRows, Raised, Tile } from "./parts";

export interface IPagePreview {
  heading: string;
  name: string;
  supporter_name: string;
  npo: {
    name: string;
    logo: string | null;
    ein: string | null;
    /** the website's address without its scheme */
    website: string | null;
  };
  /** the page's photo, or the nonprofit's own image without one */
  image: string | null;
  /** portable text json */
  story: string;
  goal: number | null;
  /** "Ends Jan 31, 2027", where nothing beside the preview says it */
  ends?: string;
  classes?: string;
}

/** the story with its links as plain words */
function unlinked(story: string): string {
  return JSON.stringify(
    to_document(story).map((block) =>
      Array.isArray(block.markDefs)
        ? {
            ...block,
            markDefs: block.markDefs.filter(
              (d: { _type: string }) => d._type !== "link"
            ),
          }
        : block
    )
  );
}

/** a campaign page as donors would see it, with nothing in it to press */
export function PagePreview(props: IPagePreview) {
  const heading_id = useId();
  const { npo } = props;
  const story = useMemo(() => to_content(unlinked(props.story)), [props.story]);
  return (
    <section
      aria-labelledby={heading_id}
      className={`grid gap-3 ${props.classes ?? ""}`}
    >
      <h2 id={heading_id} className="text-base font-bold">
        {props.heading}
      </h2>
      <div className="@container overflow-hidden rounded-card border border-hairline">
        <div className="flex items-center gap-3 border-b border-hairline px-4 py-4 @2xl:px-6">
          <Avatar
            name={npo.name}
            src={npo.logo ?? undefined}
            size="sm"
            decorative
          />
          <span className="min-w-0 text-sm font-bold wrap-anywhere @2xl:text-base">
            {npo.name}
          </span>
        </div>
        <div className="grid gap-6 p-4 @2xl:p-6">
          <div className="grid gap-1">
            <h3 className="text-2xl leading-tight font-bold tracking-tight wrap-anywhere @2xl:text-3xl">
              {props.name}
            </h3>
            <p>Started by {props.supporter_name}</p>
          </div>
          <div className="flex flex-col gap-6 @2xl:grid @2xl:grid-cols-[2fr_1fr] @2xl:gap-8 @5xl:grid-cols-[minmax(0,1fr)_19.5rem] @5xl:gap-12">
            <Column>
              <Tile
                src={props.image}
                name={props.name}
                classes="order-2 aspect-video w-full rounded text-3xl"
              />
              <RichText
                readOnly
                content={story}
                classes={{
                  container: "order-3 min-w-0 wrap-anywhere",
                  field: "flex w-full flex-col gap-4 leading-relaxed",
                }}
              />
            </Column>
            <Column>
              <div className="order-1 grid gap-3">
                <Raised raised={0} goal={props.goal} />
                {props.ends && <p className="text-sm">{props.ends}</p>}
              </div>
              <div className="order-4 grid gap-3">
                <p className="text-sm text-pretty">
                  Gifts go to {npo.name}
                  {npo.ein ? (
                    <>
                      , a <span className="whitespace-nowrap">
                        501(c)(3)
                      </span>{" "}
                      nonprofit.
                    </>
                  ) : (
                    !npo.name.endsWith(".") && "."
                  )}
                </p>
                <LabeledRows
                  rows={[
                    { label: "EIN", value: npo.ein },
                    { label: "Website", value: npo.website },
                  ]}
                />
              </div>
            </Column>
          </div>
        </div>
      </div>
    </section>
  );
}

/** a column when there is room for two; otherwise its parts fall in line by
 * their `order` */
const Column = ({ children }: { children: ReactNode }) => (
  <div className="contents @2xl:flex @2xl:min-w-0 @2xl:flex-col @2xl:gap-6">
    {children}
  </div>
);
