import { ExtLink } from "@better-giving/ui";
import { ArrowRight } from "lucide-react";
import { referrals_hub } from "@/constants/urls";

export function Faq({ classes = "" }) {
  return (
    <section className={`${classes} grid`}>
      <h4 className="text-2xl/tight md:text-3xl/tight text-center mb-2">
        Frequently Asked Questions:
      </h4>
      <p className="px-6 max-w-5xl mx-auto md:text-xl text-pretty mb-10">
        Understand how you can earn while making a difference, here’s how it
        works.
      </p>

      <ul className="list-disc pl-5 space-y-4 text-lg">
        <li className="">
          <strong className="">Who can join?</strong>
          <p>
            Anyone with a Better Giving account - donors, consultants,
            influencers, nonprofits.
          </p>
        </li>

        <li className="">
          <strong className="">How do I earn rewards?</strong>
          <p>
            Share your link, and you earn whenever a referred nonprofit receives
            donations.
          </p>
        </li>

        <li className="">
          <strong className="">When will I get paid?</strong>
          <p>We process payouts monthly, directly to your account.</p>
        </li>

        <li>
          <strong className="">
            What if a nonprofit forgets to use my link?
          </strong>
          <p>They can manually enter your referral code during signup.</p>
        </li>
        <li>
          <strong className="">
            Why would a nonprofit want to use Better Giving?
          </strong>
          <p>
            Better Giving helps nonprofits increase donations with modern tools
            for donor engagement, easy online giving, and access to a growing
            network of supporters. There is no platform fee while the optional
            donor contribution stays on. Turning that ask off is a 1.5% fee.
          </p>
        </li>
      </ul>
      <ExtLink
        href={referrals_hub}
        className="justify-self-center flex mt-8 items-center gap-x-2 link md:text-lg font-semibold"
      >
        <span>Complete FAQs</span>
        <ArrowRight className="icon-md" />
      </ExtLink>
    </section>
  );
}
