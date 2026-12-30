import {
  Avatar,
  Badge,
  Button,
  PageHeader,
  show_toast,
} from "@better-giving/ui";
import { useEffect, useState } from "react";
import { href, Link, useFetcher, useParams } from "react-router";
import { richtext_styles } from "#/components/rich-text";
import { ChangeTable } from "#/components/supporter-campaign/change-table";
import { keep_form } from "#/components/supporter-campaign/form";
import { MessageDialog } from "#/components/supporter-campaign/message-dialog";
import { Notice } from "#/components/supporter-campaign/notice";
import { amount } from "#/components/supporter-campaign/page";
import {
  Address,
  LabeledRows,
  stacked_header,
} from "#/components/supporter-campaign/parts";
import { PagePreview } from "#/components/supporter-campaign/preview";
import type { IRefusal } from "#/components/supporter-campaign/schema";
import { focus_without_ring } from "#/hooks/use-route-focus";
import { admin_page_meta } from "#/routes/admin.$id/page-meta";
import { format_ended_date } from "#/routes/org.$org.$campaign/format";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import type { Route } from "./+types/route";
import type { IProblem, loader, TIntent } from "./api";

export { ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";
export const links: Route.LinksFunction = () => [...richtext_styles];

type TReview = Awaited<ReturnType<typeof loader>>;

const UNNAMED = "Supporter campaign";

export const meta: Route.MetaFunction = ({ loaderData, matches }) =>
  admin_page_meta(loaderData?.name ?? UNNAMED, matches);

export const clientAction = ({ serverAction }: Route.ClientActionArgs) =>
  keep_form(serverAction);

const NEW_TAB = { target: "_blank", rel: "noopener noreferrer" };

/** a supporter's request, and the nonprofit's answer to it */
export default function Page({ loaderData }: Route.ComponentProps) {
  const data: TReview = loaderData;
  const { name, supporter, page, changes, request, notice } = data;
  const { id = "" } = useParams();
  const fetcher = useFetcher<IRefusal | IProblem | null>();
  /** the request the dialog declines */
  const [declining, set_declining] = useState<string | null>(null);
  const [first_notice] = useState(notice);

  const answer = fetcher.data;
  const failed = !!answer && "failed" in answer && answer.failed;
  const problem = answer && "problem" in answer ? answer.problem : null;
  useEffect(() => {
    if (failed) show_toast({ type: "error", message: GENERIC_ERROR_MESSAGE });
  }, [answer, failed]);

  // the pressed button leaves with a request that was answered meanwhile
  const waits = request !== null;
  useEffect(() => {
    if (waits || document.activeElement !== document.body) return;
    const h1 = document.querySelector("h1");
    if (h1) focus_without_ring(h1);
  }, [waits]);

  const pending =
    fetcher.state === "idle"
      ? null
      : (fetcher.formData?.get("intent") as TIntent | null);
  const send = (intent: TIntent, message = "") => {
    if (!request || pending) return;
    fetcher.submit(
      { intent, request_id: request.id, message },
      { method: "POST" }
    );
  };
  const supporter_name = supporter?.name ?? "";
  const is_changes = request?.kind === "changes";
  const live_to = data.is_live ? data.view_to : null;

  return (
    <div className="px-4 py-4 md:px-10 md:py-8">
      <div className="@container grid max-w-6xl gap-6">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <PageHeader
            parents={[
              {
                label: "Supporter campaigns",
                to: `${href("/admin/:id/campaigns", { id })}?tab=supporters`,
              },
            ]}
            title={name ?? UNNAMED}
            badge={
              data.is_live ? (
                <>
                  <Badge variant="success">Live</Badge>
                  {live_to && (
                    <Link
                      to={live_to}
                      {...NEW_TAB}
                      className="link text-sm font-semibold sm:hidden"
                    >
                      View live page
                    </Link>
                  )}
                </>
              ) : undefined
            }
            classes={`grow basis-80 ${stacked_header}`}
          />
          {live_to && (
            <Button
              variant="secondary"
              to={live_to}
              {...NEW_TAB}
              classes="max-sm:hidden"
            >
              View live page
            </Button>
          )}
        </div>
        <p role="status" className="sr-only">
          {notice === first_notice ? "" : notice}
        </p>
        {notice && (
          <Notice
            tone="info"
            title={notice}
            action={
              data.latest_to && (
                <Button variant="secondary" to={data.latest_to}>
                  See the latest request
                </Button>
              )
            }
          />
        )}
        {/* wide: the page beside a column that stays in view. narrow: one
            column, where that column's parts fall around the page */}
        <div
          className={`flex flex-col gap-8 @4xl:grid @4xl:items-start @4xl:gap-12 ${page || changes ? "@4xl:grid-cols-[minmax(0,1fr)_21rem]" : ""}`}
        >
          {(page || changes) && (
            <div className="min-w-0">
              {page && (
                <PagePreview
                  {...page}
                  heading="Page preview"
                  name={name ?? UNNAMED}
                  supporter_name={supporter_name}
                />
              )}
              {changes && (
                <ChangeTable rows={changes} to_label="Proposed" marked />
              )}
            </div>
          )}
          <div className="contents @4xl:sticky @4xl:top-8 @4xl:flex @4xl:flex-col @4xl:gap-6">
            {supporter && (
              <div className="order-first grid gap-6">
                <Asker {...supporter} changes_sent={changes && data.sent_at} />
                {page && <Facts page={page} sent_at={data.sent_at} />}
              </div>
            )}
            {request && (
              <div className="grid gap-4 @max-4xl:sticky @max-4xl:bottom-0 @max-4xl:z-sticky @max-4xl:-mx-4 @max-4xl:-mb-4 @max-4xl:border-t @max-4xl:border-hairline @max-4xl:bg-background @max-4xl:px-4 @max-4xl:pt-4 @max-4xl:pbe-[calc(--spacing(4)+env(safe-area-inset-bottom,0px))] md:@max-4xl:-mx-10 md:@max-4xl:-mb-8 md:@max-4xl:px-10">
                <div>
                  <p className="text-sm text-pretty wrap-anywhere @4xl:text-base">
                    {request.statement}
                  </p>
                  {/* in the page while empty, or its first text goes unread */}
                  <p
                    role="status"
                    className="text-sm font-medium text-pretty wrap-anywhere text-destructive-subtle-fg not-empty:mt-4"
                  >
                    {problem}
                  </p>
                </div>
                <div className="flex gap-3 *:flex-auto">
                  <Button
                    variant="secondary"
                    disabled={pending !== null}
                    onClick={() => set_declining(request.id)}
                  >
                    Decline
                  </Button>
                  <Button
                    variant="primary"
                    is_loading={pending === "approve"}
                    loading_text="Approving…"
                    disabled={pending === "decline"}
                    onClick={() => send("approve")}
                  >
                    {is_changes ? "Approve changes" : "Approve"}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <MessageDialog
        open={request !== null && request.id === declining}
        title={is_changes ? "Decline these changes?" : "Decline this campaign?"}
        body={
          is_changes
            ? `We'll email ${supporter_name}. The live page stays as it is.`
            : `We'll email ${supporter_name}. They can change the page and send it again.`
        }
        supporter_name={supporter_name}
        confirm={{
          label: "Decline",
          pending_label: "Declining…",
          variant: "primary",
        }}
        busy={pending === "decline"}
        on_close={() => set_declining(null)}
        on_confirm={(message) => send("decline", message)}
      />
    </div>
  );
}

interface IAsker {
  name: string;
  email: string;
  /** when their changes to a live page came in */
  changes_sent: string | null;
}

/** who is asking */
function Asker({ name, email, changes_sent }: IAsker) {
  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-3">
        <Avatar name={name} size="lg" decorative />
        <div className="min-w-0">
          <p className="font-bold wrap-anywhere @4xl:text-lg">{name}</p>
          <a
            href={`mailto:${email}`}
            className="link text-sm font-medium wrap-anywhere"
          >
            {email}
          </a>
        </div>
      </div>
      {changes_sent && (
        <p className="text-sm">
          Changes sent {format_ended_date(changes_sent)}
        </p>
      )}
    </div>
  );
}

interface IFacts {
  page: NonNullable<TReview["page"]>;
  sent_at: string | null;
}

/** what the page itself doesn't show */
function Facts({ page, sent_at }: IFacts) {
  const { ends_at, increments, address } = page;
  return (
    <LabeledRows
      rows={[
        { label: "Sent", value: sent_at && format_ended_date(sent_at) },
        {
          label: "End date",
          value: ends_at ? format_ended_date(ends_at) : "None",
        },
        {
          label: "Suggested amounts",
          value: increments.length > 0 && (
            <ul className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              {increments.map((x, i) => (
                <li key={i} className="col-span-full grid grid-cols-subgrid">
                  <span className="tabular-nums">
                    {amount(Number(x.value))}
                  </span>
                  <span>{x.label}</span>
                </li>
              ))}
            </ul>
          ),
        },
        {
          label: "Campaign link",
          value: <Address address={address} />,
          stacked: true,
        },
      ]}
    />
  );
}
