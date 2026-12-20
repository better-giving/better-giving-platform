import { Button } from "@better-giving/ui";
import type { ReactNode } from "react";
import { data, Form, useNavigation } from "react-router";
import {
  type ConfirmPage,
  confirm_bank_request,
  read_confirm_page,
} from "$/banking/confirm-request";
import { db } from "$/pg/db";
import type { Route } from "./+types/bank-confirm";

const token_of = (request: Request): string =>
  new URL(request.url).searchParams.get("token") ?? "";

// signed out by design: the token in the query string is the whole credential.
// opening the link only shows the request; a mail scanner that follows it
// confirms nothing, since only the form's post does
export async function loader({ request }: Route.LoaderArgs) {
  const { page, status } = await read_confirm_page(db, token_of(request));
  return data(page, { status });
}

export async function action({ request }: Route.ActionArgs) {
  const { page, status } = await confirm_bank_request(db, token_of(request));
  return data(page, { status });
}

const PRIVATE = {
  "Cache-Control": "no-store",
  // the token is in the url; a referer would hand it to the next host
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
};

/** static, so a thrown error answered by this route's boundary carries them too */
export function headers() {
  return PRIVATE;
}

export function meta() {
  return [
    { title: "Confirm a payout account - Better Giving" },
    { name: "robots", content: "noindex" },
  ];
}

interface IShell {
  title: string;
  children?: ReactNode;
}

function Shell({ title, children }: IShell) {
  return (
    <main className="page py-16">
      <div className="card grid gap-4 max-w-xl">
        <h1 className="text-2xl font-semibold text-gray-12">{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function ConfirmView({
  page,
  pending = false,
}: {
  page: ConfirmPage;
  pending?: boolean;
}) {
  switch (page.state) {
    case "gone":
      return (
        <Shell title="This link can't be used">
          <p className="text-gray-11">
            Confirm links expire after 72 hours, and a newer email replaces an
            older link. Use the link in our latest email, or add the bank
            account again from your website once the request expires.
          </p>
        </Shell>
      );
    case "confirmed":
      return (
        <Shell title="Request confirmed">
          <p className="text-gray-11">
            {page.account} for {page.npo_name} is with Better Giving staff for
            review. Your team gets an email when it is approved.
          </p>
        </Shell>
      );
    case "refused":
      return (
        <Shell title="This account can't be added yet">
          <p className="text-gray-11">
            {page.account} for {page.npo_name}: {page.message}
          </p>
        </Shell>
      );
    case "ready":
      return (
        <Shell title="Confirm a new payout account">
          <p className="text-gray-11">
            Add {page.account} as a payout account for {page.npo_name}? Better
            Giving staff review it before any payout goes to it.
          </p>
          <Form method="post">
            <Button
              variant="primary"
              size="lg"
              type="submit"
              aria-disabled={pending || undefined}
              classes="w-full"
            >
              {pending ? "Confirming…" : "Confirm"}
            </Button>
          </Form>
          <p className="text-sm text-gray-11">
            If you didn't ask for this, close this page: the account won't be
            added.
          </p>
        </Shell>
      );
  }
}

export default function BankConfirm({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const nav = useNavigation();
  return (
    <ConfirmView
      page={actionData ?? loaderData}
      pending={nav.state !== "idle" && nav.formMethod === "POST"}
    />
  );
}

export function ErrorBoundary() {
  return (
    <Shell title="Something went wrong">
      <p className="text-gray-11">Reload the page to try again.</p>
    </Shell>
  );
}
