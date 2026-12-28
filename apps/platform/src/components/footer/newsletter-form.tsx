import { BareIconButton, Modal } from "@better-giving/ui";
import { CircleCheck, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { href, useLocation } from "react-router";
import { is_donation_page } from "#/donation-pages";
import {
  mount_hubspot_newsletter_form,
  watch_recaptcha_challenge,
} from "./hubspot-newsletter-embed";

type Phase =
  | "loading"
  | "ready"
  | "submitting"
  | "failed"
  | "confirmed"
  | "blocked";

/** Footer trigger and modal hosting the published HubSpot newsletter form. */
export function NewsletterForm() {
  const { pathname } = useLocation();
  const [open, set_open] = useState(false);
  const [phase, set_phase] = useState<Phase>("loading");
  const [retry_key, set_retry_key] = useState(0);
  const [challenge_open, set_challenge_open] = useState(false);
  const [slot, set_slot] = useState<HTMLDivElement | null>(null);
  const outcome_ref = useRef<HTMLDivElement | null>(null);
  const opened_path = useRef(pathname);
  const closed_by_nav = useRef(false);

  useEffect(() => {
    if (open && pathname !== opened_path.current) {
      closed_by_nav.current = true;
      set_open(false);
    }
  }, [open, pathname]);

  useEffect(() => {
    if (!open) {
      set_challenge_open(false);
      return;
    }
    return watch_recaptcha_challenge(set_challenge_open);
  }, [open]);

  // Keep keyboard focus inside the dialog when swapping to outcome phases.
  useEffect(() => {
    if (open && (phase === "confirmed" || phase === "blocked")) {
      outcome_ref.current?.focus();
    }
  }, [open, phase]);

  // Mount the HubSpot embed only while the modal is open and in a form phase;
  // cleanup detaches the target so closing or navigating never duplicates forms.
  const mount_form = open && phase !== "confirmed" && phase !== "blocked";

  useEffect(() => {
    if (!mount_form || !slot) return;

    return mount_hubspot_newsletter_form(
      slot,
      {
        on_ready: () => set_phase("ready"),
        on_submitting: () => set_phase("submitting"),
        on_submitted: () => set_phase("confirmed"),
        on_validation_failed: () => set_phase("ready"),
        on_failed: () => set_phase("failed"),
        on_blocked: () => set_phase("blocked"),
      },
      { untracked: is_donation_page(opened_path.current) }
    );
  }, [mount_form, slot]);

  const open_modal = () => {
    closed_by_nav.current = false;
    opened_path.current = pathname;
    set_phase("loading");
    set_retry_key((n) => n + 1);
    set_open(true);
  };

  const close_modal = () => {
    if (phase === "submitting") return;
    closed_by_nav.current = false;
    set_open(false);
  };

  const retry_load = () => {
    set_phase("loading");
    set_retry_key((n) => n + 1);
  };

  const show_heading = phase !== "confirmed" && phase !== "blocked";

  return (
    <>
      <button
        type="button"
        onClick={open_modal}
        className="relative cursor-pointer text-left text-sm font-medium text-primary-fg underline decoration-primary-fg/55 underline-offset-3 hover:decoration-primary-fg after:absolute after:-inset-x-2 after:-inset-y-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Subscribe to our newsletter
      </button>

      <Modal
        open={open}
        onClose={close_modal}
        size="sm"
        busy={phase === "submitting" || challenge_open}
        title={show_heading ? undefined : "Newsletter signup"}
        returnFocusFallback={closed_by_nav.current ? () => null : undefined}
        classes="grid bg-popover text-gray-12 px-3.5 py-5 sm:p-6"
      >
        {phase === "confirmed" ? (
          <div
            ref={outcome_ref}
            tabIndex={-1}
            className="flex items-start justify-between gap-4 outline-0"
          >
            <div className="flex items-start gap-2.5">
              <span
                aria-hidden="true"
                className="flex h-lh shrink-0 items-center text-success-subtle-fg"
              >
                <CircleCheck className="icon-md" />
              </span>
              <div role="status" className="grid gap-1">
                <p className="text-base leading-snug font-medium text-gray-12">
                  You’re subscribed
                </p>
                <p className="text-sm leading-normal text-gray-11">
                  Future Better Giving newsletters will arrive in your inbox.
                  You can unsubscribe anytime from any email.
                </p>
              </div>
            </div>
            <BareIconButton
              aria-label="Close"
              icon={<X aria-hidden="true" />}
              size="sm"
              tip={false}
              onClick={close_modal}
            />
          </div>
        ) : phase === "blocked" ? (
          <div
            ref={outcome_ref}
            tabIndex={-1}
            className="flex items-start justify-between gap-4 outline-0"
          >
            <div className="flex items-start gap-2.5">
              <span
                aria-hidden="true"
                className="flex h-lh shrink-0 items-center text-destructive-subtle-fg"
              >
                <TriangleAlert className="icon-md" />
              </span>
              <div className="grid justify-items-start gap-4">
                <div role="alert" className="grid gap-1">
                  <p className="text-base leading-snug font-medium text-gray-12">
                    Newsletter form could not load
                  </p>
                  <p className="text-sm leading-normal text-gray-11">
                    A browser extension or tracker blocker may be blocking the
                    signup form. Allow HubSpot forms for this site, then try
                    loading it again.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={retry_load}
                  className="btn btn-secondary"
                >
                  Retry loading form
                </button>
              </div>
            </div>
            <BareIconButton
              aria-label="Close"
              icon={<X aria-hidden="true" />}
              size="sm"
              tip={false}
              onClick={close_modal}
            />
          </div>
        ) : (
          <div className="grid gap-4">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-xl leading-tight tracking-tight text-gray-12">
                Stay in the loop
              </h2>
              <BareIconButton
                aria-label="Close"
                icon={<X aria-hidden="true" />}
                size="sm"
                tip={false}
                disabled={phase === "submitting"}
                onClick={close_modal}
              />
            </div>

            {phase === "loading" && (
              <div className="grid gap-3 py-2 text-sm text-gray-11">
                <span>Loading newsletter form...</span>
              </div>
            )}

            <div className="grid gap-3">
              <div
                key={retry_key}
                ref={set_slot}
                inert={phase === "loading"}
                className={
                  phase === "loading"
                    ? "h-0 overflow-hidden opacity-0"
                    : "min-w-0 max-w-full"
                }
              />

              <div role="alert" className="empty:hidden">
                {phase === "failed" && (
                  <div className="flex items-start gap-2 rounded border border-destructive bg-destructive-subtle px-3 py-2.5 text-sm leading-normal text-destructive-subtle-fg">
                    <span
                      aria-hidden="true"
                      className="flex h-lh shrink-0 items-center"
                    >
                      <TriangleAlert className="icon-sm" />
                    </span>
                    <span>
                      Unable to subscribe right now. Check your connection and
                      try again.
                    </span>
                  </div>
                )}
              </div>

              {phase !== "loading" && (
                <p className="text-xs leading-normal text-gray-11">
                  By submitting, you agree to receive newsletters from Better
                  Giving and to our{" "}
                  <a
                    href={href("/privacy-policy")}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="link font-medium"
                  >
                    Privacy Policy
                  </a>
                  . You can unsubscribe at any time.
                </p>
              )}
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
