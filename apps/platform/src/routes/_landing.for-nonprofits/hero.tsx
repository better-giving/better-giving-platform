import { ExtLink } from "@better-giving/ui";
import { SectionLink } from "#/components/org-page/section-link";
import { BOOK_A_DEMO } from "@/constants/urls";

interface IHero {
  classes?: string;
}

export function Hero({ classes = "" }: IHero) {
  return (
    <div
      className={`${classes} grid max-lg:justify-items-center max-lg:text-center`}
    >
      <h1 className="hero-heading max-w-4xl">
        Fundraising you can audit. Free, forever.
      </h1>
      <p className="section-body mt-5 max-w-2xl text-gray-11">
        Accept cards, bank, stocks, DAFs, and crypto. No platform fee while the
        optional donor contribution stays on (1.5% if you turn it off). Our code
        is public, so you can read it.
      </p>
      {/* only while the form sits beside this copy. once the columns stack the
          form is directly below, and its own submit is the primary action —
          two "join free forever" buttons a screen apart is one too many. the
          demo link moves inside the form to keep that door open. the primary
          targets the form's EIN field and replaces the hash in place so Back
          never replays an anchor jump. */}
      <div className="max-lg:hidden flex flex-wrap gap-3.5 mt-7">
        <SectionLink id="o_ein" classes="btn btn-lg btn-primary">
          Join free forever
        </SectionLink>
        <ExtLink href={BOOK_A_DEMO} className="btn btn-lg btn-secondary">
          Book a demo
        </ExtLink>
      </div>
    </div>
  );
}
