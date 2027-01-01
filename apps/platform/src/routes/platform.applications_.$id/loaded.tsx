import {
  Actions,
  Badge,
  BareIconButton,
  Button,
  ExtLink,
} from "@better-giving/ui";
import { Check, FileSearch, SquareArrowOutUpRight } from "lucide-react";
import { type PropsWithChildren, type ReactNode, useRef } from "react";
import { href, NavLink, Outlet, useLocation } from "react-router";
import { list_url } from "#/routes/platform.applications/list-url";
import type { V2RecipientAccount } from "#/types/bank-details";
import { doc_href } from "@/docs";
import { toPP } from "@/helpers/date";
import type { IReg } from "@/reg";
import { agreement_of } from "@/reg/agreement";
import { Progress } from "@/reg/progress";
import {
  all_signed,
  EDITABLE,
  is_fs_type,
  is_wired,
  org_type_labels,
  payout_holder_name,
  sign_docs,
  signing_status,
  type TSignDoc,
} from "@/reg/schema";
import {
  bank_code_label,
  currency_name,
  type IRegWire,
  name_differs,
  type TWireKey,
  wire_changes,
  wire_legal_name,
} from "@/reg/wire";
import { is_stripe_only, lost_payout } from "./approvable";
import { Container } from "./container";
import { PayoutSwitch } from "./payout-switch";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export default function Loaded(
  props: IReg & {
    bank: V2RecipientAccount | null;
    /** wise was unreachable; the account may still exist */
    bank_unavailable: boolean;
    /** what the applicant confirmed for a manual wire, once they have */
    wire: IRegWire | null;
    /** `is_approvable`, judged on the server */
    approvable: boolean;
  }
) {
  const { search } = useLocation();
  const prev_verdict =
    props.status === "03"
      ? "approved"
      : props.status === "04"
        ? "rejected"
        : null;

  const path_a = props.o_type === "us-npo-no-irs-letter";
  const model_c = props.o_type === "us-model-c";
  const draft = props.status === "01";
  const review_status = signing_status(props);
  const grantee_holds = props.o_payout_holder_type === "grantee";
  const holder_name = payout_holder_name(props);
  const holder =
    model_c &&
    (holder_name || (grantee_holds && "The project's own legal name"));
  const holder_row = holder && (
    <Row label="Account must be in the name of">
      <span className="grid gap-1">
        <span>{holder}</span>
        <span className="text-gray-11">
          {!grantee_holds
            ? "Responsible individual"
            : holder_name
              ? "Legal name on the agreement"
              : "The applicant gives it with the agreement"}
        </span>
      </span>
    </Row>
  );

  const can_mark = EDITABLE.includes(props.status);
  const banking_title = useRef<HTMLParagraphElement>(null);
  const statement_row = (
    <Row label="Bank statement document">
      <MaybeDoc url={props.o_bank_statement} />
    </Row>
  );
  const payout_rows: ReactNode = is_wired(props) ? (
    <Rows>
      {holder_row}
      <Row label="Payout method">Manual wire</Row>
      {!props.o_bank_id && props.o_stripe_account_id && (
        <Row label="Stripe account ID">{props.o_stripe_account_id}</Row>
      )}
      {props.wire?.confirmed ? (
        <WireRows
          wire={props.wire}
          legal_name={wire_legal_name(props)}
          project={model_c}
        />
      ) : (
        <Row label="Bank statement document">Waiting for the applicant</Row>
      )}
    </Rows>
  ) : props.bank ? (
    <Rows>
      {holder_row}
      {holder && (
        <Row label="Name on the bank account">{props.bank.name.fullName}</Row>
      )}
      {props.bank.displayFields.map((f) => (
        <Row key={f.label} label={f.label}>
          {f.value}
        </Row>
      ))}
      {statement_row}
    </Rows>
  ) : props.bank_unavailable ? (
    <>
      <Rows>
        {/* our own registration data — it outlives a wise outage */}
        {holder_row}
        {statement_row}
      </Rows>
      <p className="p-3 text-sm text-gray-11">
        Bank account details couldn't be loaded from the payout provider.
      </p>
    </>
  ) : is_stripe_only(props) ? (
    <Rows>
      {holder_row}
      <Row label="Payout method">Stripe only, no bank account</Row>
      <Row label="Stripe account ID">{props.o_stripe_account_id}</Row>
    </Rows>
  ) : lost_payout(props) ? (
    <>
      <Rows>
        {holder_row}
        <Row label="Payout method">None on file (Stripe disconnected)</Row>
      </Rows>
      <p className="p-3 text-sm text-gray-11">
        The applicant disconnected their Stripe account after submitting, so
        this application can't be approved. Reject it so the applicant can add a
        bank account or connect Stripe again, then resubmit.
      </p>
    </>
  ) : null;

  return (
    <>
      {(prev_verdict || review_status) && (
        <Badge
          variant={
            review_status
              ? "neutral"
              : prev_verdict === "approved"
                ? "success"
                : "destructive"
          }
          classes="justify-self-start -mt-3"
        >
          {review_status ??
            (prev_verdict === "approved" ? "Approved" : "Rejected")}
        </Badge>
      )}
      {props.status_approved_npo_id && (
        <NavLink
          className="link [.pending]:text-gray-11 block -mt-4 text-sm"
          to={href("/org/:org", {
            org: props.status_approved_npo_id.toString(),
          })}
        >
          Endowment ID: {props.status_approved_npo_id}
        </NavLink>
      )}
      {props.status_rejected_reason && (
        <div className="flex max-sm:flex-col gap-x-4">
          <span className="text-sm font-semibold">Rejection reason:</span>
          <span className="text-sm">{props.status_rejected_reason}</span>
        </div>
      )}
      <div className="flex max-sm:flex-col gap-x-4">
        <span className="text-sm font-semibold">Application ID:</span>
        <span className="text-sm">{props.id}</span>
      </div>
      <div className="flex max-sm:flex-col gap-x-4 -mt-2 lg:-mt-4">
        <span className="text-sm font-semibold">Last updated:</span>
        <span className="text-sm">
          {new Date(props.updated_at).toLocaleDateString()}
        </span>
      </div>

      <DocsToSign reg={props} approvable={props.approvable} />
      <Container
        title="nonprofit application"
        action={
          props.status !== "03" && (
            <>
              <Button
                variant="secondary"
                size="sm"
                to={href("/register/:reg_id", { reg_id: props.id })}
                nav
                classes="@max-sm:hidden"
              >
                Inspect application
              </Button>
              <BareIconButton
                aria-label="Inspect application"
                icon={<FileSearch aria-hidden="true" />}
                size="xs-plus"
                to={href("/register/:reg_id", { reg_id: props.id })}
                classes="@sm:hidden"
              />
            </>
          )
        }
      >
        <dl className="grid sm:grid-cols-[auto_auto_1fr]">
          {props.o_type && (
            <Row label="Organization type">{org_type_labels[props.o_type]}</Row>
          )}
          {path_a && (
            <>
              <Row label="Articles of incorporation">
                <MaybeDoc url={props.o_articles_of_incorporation} />
              </Row>
              <Row label="Certificate of good standing">
                <MaybeDoc url={props.o_good_standing_cert} />
              </Row>
              <Row label="IRS EIN letter">
                <MaybeDoc url={props.o_ein_letter} />
              </Row>
            </>
          )}
          {model_c && (
            <>
              <Row label="Responsible individuals">
                {props.o_responsible_individuals?.length ? (
                  <ul className="grid gap-4 w-full">
                    {props.o_responsible_individuals.map((p, i) => (
                      <li key={i} className="grid gap-1">
                        <span className="font-semibold">{p.name}</span>
                        <span className="text-gray-11">{p.role}</span>
                        <span className="text-gray-11 wrap-anywhere">
                          {p.email}
                        </span>
                        <DocLink url={p.id_doc} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  "N/A"
                )}
              </Row>
              <Row label="Expected budget for the next 12 months">
                {props.o_budget_doc ? (
                  <DocLink url={props.o_budget_doc} />
                ) : (
                  <span className="grid gap-1">
                    <span>
                      {props.o_budget_amount != null
                        ? `${usd.format(props.o_budget_amount)} USD`
                        : "N/A"}
                    </span>
                    {props.o_budget_costs && (
                      <span className="text-gray-11 whitespace-pre-line">
                        {props.o_budget_costs}
                      </span>
                    )}
                  </span>
                )}
              </Row>
            </>
          )}
          {props.o_type === "501c3" || path_a ? (
            <Row label="EIN">{props.o_ein}</Row>
          ) : model_c ? null : (
            <Row label="Registration No.">{props.o_registration_number}</Row>
          )}
          {path_a && (
            <Row label="State of incorporation">
              {props.o_incorporation_state}
            </Row>
          )}
          <Row label="HQ Country">{props.o_hq_country}</Row>
          <Row label="Countries active in">
            {props.o_active_in_countries?.join(", ") ?? "N/A"}
          </Row>
          <Row label="Contact name">
            {[props.r_first_name, props.r_last_name]
              .filter(Boolean)
              .join(" ") || "N/A"}
          </Row>
          <Row label="Contact email">{props.r_id}</Row>
          {props.r_proof_of_identity && (
            <Row label="Contact national ID">
              <DocLink url={props.r_proof_of_identity} />
            </Row>
          )}
          {props.o_proof_of_reg && (
            <Row label="Nonprofit registration doc">
              <DocLink url={props.o_proof_of_reg} />
            </Row>
          )}
        </dl>
      </Container>
      {/* answered only after staff send the agreement */}
      {is_fs_type(props.o_type) && props.o_legal_entity_type && (
        <Agreement {...props} />
      )}
      {(payout_rows || can_mark) && (
        <Container
          title={
            is_stripe_only(props) || lost_payout(props)
              ? "Payout"
              : "Banking details"
          }
          title_ref={banking_title}
          action={
            can_mark && <PayoutSwitch reg={props} heading={banking_title} />
          }
        >
          {payout_rows}
        </Container>
      )}
      <Actions>
        <NavLink to={list_url(search)} className="min-w-24 btn btn-secondary">
          Back
        </NavLink>
        {!draft && (
          <NavLink
            aria-disabled={!!prev_verdict}
            to={{ pathname: "rejected", search }}
            className="min-w-24 btn btn-destructive"
            preventScrollReset
          >
            Reject
          </NavLink>
        )}
        {!draft && (
          <NavLink
            // approval reads a bank account on file, so wise unreachable
            // disables it; so does having no way to be paid, or a document
            // still unsigned
            aria-disabled={!props.approvable || !all_signed(props)}
            to={{ pathname: "approved", search }}
            className="min-w-24 btn btn-success"
            preventScrollReset
          >
            Approve
          </NavLink>
        )}
        {/** review route renders here */}
        <Outlet context={props satisfies IReg} />
      </Actions>
    </>
  );
}

const doc_labels: Record<TSignDoc, { row: string; short: string }> = {
  w9: { row: "W-9", short: "W-9" },
  fsa: { row: "Fiscal sponsorship agreement", short: "agreement" },
};

interface IDocsToSign {
  reg: IReg;
  approvable: boolean;
}

/** what a fiscal sponsorship applicant signs before approval: each document is
 * sent from here, and its signed copy opens from here */
function DocsToSign({ reg, approvable }: IDocsToSign) {
  const { search } = useLocation();
  const in_review = reg.status === "02";
  const docs = sign_docs(reg).filter((d) => in_review || d.signed_url);
  if (docs.length === 0) return null;
  return (
    <Container title="Documents to sign">
      <dl className="grid sm:grid-cols-[auto_auto_1fr]">
        {docs.map(({ doc, sent_at, signed_url }) => {
          const { row, short } = doc_labels[doc];
          return (
            <Row key={doc} label={row}>
              <span className="flex flex-wrap items-center gap-x-4 gap-y-2 max-sm:mt-2 sm:min-h-6">
                {signed_url ? (
                  <>
                    <span className="flex items-center gap-1.5 text-success-subtle-fg">
                      <Check className="icon-sm" aria-hidden />
                      Signed
                    </span>
                    <DocLink url={signed_url} label={`Open ${short}`} direct />
                  </>
                ) : (
                  <>
                    {sent_at && <span>Sent {toPP(sent_at)}</span>}
                    <NavLink
                      aria-label={`Send ${short}${sent_at ? " again" : ""}`}
                      aria-disabled={!approvable}
                      to={{ pathname: `send-${doc}`, search }}
                      className={
                        sent_at
                          ? "btn btn-secondary sm:btn-sm"
                          : "btn btn-primary sm:btn-sm"
                      }
                      preventScrollReset
                    >
                      {sent_at ? "Send again" : "Send"}
                    </NavLink>
                  </>
                )}
              </span>
            </Row>
          );
        })}
      </dl>
    </Container>
  );
}

/** the applicant's answers on the agreement */
function Agreement(props: IReg) {
  const a = agreement_of(props);
  const model_c = props.o_type === "us-model-c";
  const attachment = new Progress(props).attachment_a;
  return (
    <Container title="Agreement details">
      <dl className="grid sm:grid-cols-[auto_auto_1fr]">
        <Row label="Grantee legal name">{a.legal_name}</Row>
        <Row label="Entity type">{a.entity_type}</Row>
        <Row label="Organized under the laws of">{a.jurisdiction}</Row>
        {model_c && (
          <Row label="EIN or registration number">
            {a.registration_number || (
              <span className="text-gray-11">None given</span>
            )}
          </Row>
        )}
        {!attachment && props.o_project_description && (
          <Row label="Project description">
            <span className="whitespace-pre-line">
              {props.o_project_description}
            </span>
          </Row>
        )}
      </dl>
      {attachment && (
        <>
          <h3 className="p-3 text-sm font-semibold">Attachment A</h3>
          <dl className="grid sm:grid-cols-[auto_auto_1fr]">
            <Row label="Project name">{a.project_name}</Row>
            <Row label="Purpose">{a.project_purpose}</Row>
            <Row label="Main activities">{a.project_activities}</Row>
            <Row label="Countries and locations">{a.project_locations}</Row>
            {!model_c && (
              <>
                <Row label="Expected budget for the next 12 months">
                  <span className="whitespace-pre-line">
                    {a.project_budget_summary}
                  </span>
                </Row>
                <Row label="Responsible individuals">
                  <span className="whitespace-pre-line">
                    {a.project_individuals}
                  </span>
                </Row>
              </>
            )}
            <Row label="How results are made public">
              {a.project_public_results}
            </Row>
          </dl>
        </>
      )}
    </Container>
  );
}

interface IWireRows {
  wire: IRegWire;
  legal_name: string | undefined;
  project: boolean;
}

/** the bank details an applicant confirmed for a manual wire, each against
 * what ai read in the statement */
function WireRows({ wire, legal_name, project }: IWireRows) {
  const { read, confirmed } = wire;
  if (!confirmed) return null;
  const changed = wire_changes(read, confirmed);
  const differs = name_differs(wire, confirmed.account_holder, legal_name);

  const row = (key: TWireKey, label: string, mono = false) => {
    const is_changed = changed.includes(key);
    const name_off = key === "account_holder" && differs;
    const cls = `wrap-anywhere${mono ? " font-mono" : ""}`;
    const shown = (x: string) =>
      key === "currency" ? (
        <>
          {x} <span className="text-gray-11">{currency_name(x)}</span>
        </>
      ) : (
        x
      );
    if (!is_changed && !name_off) {
      return (
        <Row label={label}>
          <span className={cls}>{shown(confirmed[key])}</span>
        </Row>
      );
    }
    return (
      <Row label={label} top>
        <span className="grid gap-1">
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className={cls}>{shown(confirmed[key])}</span>
            {name_off ? (
              <Badge variant="warning">Name differs</Badge>
            ) : (
              <Badge>Corrected</Badge>
            )}
          </span>
          {name_off && (
            <span className="text-gray-11 wrap-anywhere">
              {project ? "Expected holder" : "Organization name"}: {legal_name}
            </span>
          )}
          {is_changed && read?.[key] && (
            <span className="text-gray-11">
              Read from the statement as{" "}
              <span className={cls}>{shown(read[key])}</span>
            </span>
          )}
        </span>
      </Row>
    );
  };

  return (
    <>
      <Row label="Source">
        {read
          ? "Statement, confirmed by the applicant"
          : "Typed by the applicant"}
      </Row>
      {row("account_holder", "Account holder")}
      {row("bank_country", "Bank country")}
      {row("currency", "Currency")}
      {row("bank_name", "Bank")}
      {row("bank_code", bank_code_label(confirmed.bank_country), true)}
      {row("account_number", "Account number", true)}
      {row("holder_address", "Account holder address")}
      <Row label="Bank statement document">
        <DocLink url={wire.statement_url} />
      </Row>
    </>
  );
}

const Rows = ({ children }: PropsWithChildren) => (
  <dl className="grid sm:grid-cols-[auto_auto_1fr]">{children}</dl>
);

interface IMaybeDoc {
  url?: string | null;
}

function MaybeDoc({ url }: IMaybeDoc) {
  return url ? <DocLink url={url} /> : "N/A";
}

interface IDocLink {
  url: string;
  /** the link's text. when not given: an uploaded file's name, or the url
   * itself for a file stored elsewhere */
  label?: string;
  /** the file is served by its url as it is, not through `doc_href` */
  direct?: boolean;
}

function DocLink({ url, label, direct }: IDocLink) {
  return (
    <ExtLink href={direct ? url : doc_href(url)} className="link">
      <span className="break-all">{label ?? url.replace(/^r2:.*\//, "")}</span>
      <SquareArrowOutUpRight className="inline relative bottom-px ml-2 icon-sm" />
    </ExtLink>
  );
}

type Props = PropsWithChildren<{
  label: string;
  /** the value has more than one line: its label stands at the first */
  top?: boolean;
}>;
function Row(props: Props) {
  return (
    <>
      <dt
        className={`px-3 max-sm:pt-3 sm:p-3 flex text-sm font-semibold text-gray-11 ${props.top ? "items-start" : "items-center"}`}
      >
        {props.label}
      </dt>
      <div
        aria-hidden={true}
        className="max-sm:hidden w-px border-r border-hairline last:border-none"
      />
      <dd className="px-3 max-sm:pb-3 sm:p-3 flex items-center text-sm">
        {props.children}
      </dd>
      <div
        aria-hidden={true}
        className="h-px col-span-full border-b border-hairline last:border-none"
      />
    </>
  );
}
