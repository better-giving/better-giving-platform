import { Image } from "@better-giving/ui";
import { Heart, X } from "lucide-react";
import { Fragment } from "react";
import laira_laptop_full from "#/assets/laira/laira-laptop-full.webp";

const solutions = [
  {
    problem: "High or Hidden Transaction Fees",
    problemDescription:
      "Platforms charge high fees, subscriptions, and hidden costs that reduce the funds your nonprofit actually receives.",
    solutionDescription:
      "No platform fee while the optional donor contribution stays on. Turning that ask off is a 1.5% fee.",
  },
  {
    problem: "Limited or Inconsistent Crypto & Donation Support",
    problemDescription:
      "Some platforms only support a few cryptocurrencies or exclude other donation methods like stock and DAFs.",
    solutionDescription:
      "Accept credit cards, crypto, stock, DAFs, and more cryptocurrencies—all in one place.",
  },
  {
    problem: "Complicated Onboarding & Setup",
    problemDescription:
      "Lengthy sign-up processes, required sales calls, and technical complexity slow down your fundraising.",
    solutionDescription:
      "Register online and add an embeddable donation form to your website.",
  },
  {
    problem: "Lack of Personalization & Branding",
    problemDescription:
      "Rigid donation pages don’t match your brand, hurting donor trust and conversions.",
    solutionDescription:
      "Customizable, embeddable forms to match your nonprofit’s branding and campaigns.",
  },
  {
    problem: "Limited Global or Fiscal Sponsorship Support",
    problemDescription:
      "International nonprofits struggle to accept U.S. tax efficient donations due to compliance barriers.",
    solutionDescription:
      "Fiscal sponsorship options for international organizations enable them to seamlessly receive U.S. donations.",
  },
  {
    problem: "Uncertain Reputation or Misalignment with Nonprofit Values",
    problemDescription:
      "Many donation platforms are for-profit companies that prioritize their own revenue over nonprofit success.",
    solutionDescription:
      "We’re a nonprofit too. Our mission aligns with yours—helping nonprofits maximize donations without unnecessary fees.",
  },
  {
    problem: "Missed Recurring or Peer-to-Peer Fundraising Opportunities",
    problemDescription:
      "Some platforms make setting up recurring gifts or peer-to-peer campaigns complicated or costly.",
    solutionDescription:
      "Recurring donations, your own campaigns and the ones your supporters start all come built in, at no extra cost. Campaigns can accept all donation types, including crypto.",
  },
  {
    problem: "Lack of Financial Security & Long-Term Growth Support",
    problemDescription:
      "Large donation platforms focus on transactions, not on helping nonprofits build sustainable revenue.",
    solutionDescription:
      "We help nonprofits create lasting financial security beyond one-time gifts, with tools for reserves and strategic fundraising.",
  },
];

export function ProbSol({ classes = "" }) {
  return (
    <section
      className={`${classes} grid justify-items-center gap-10 @6xl:justify-items-start @6xl:grid-cols-[2fr_1fr] py-24`}
    >
      <div className="order-2 @6xl:order-1">
        <h4 className="text-center @6xl:text-left @6xl:text-lg text-primary mb-5">
          CHALLENGES AND BETTER GIVING SOLUTIONS
        </h4>
        <h1 className="text-center @6xl:text-left text-4.5xl @6xl:text-5xl @6xl:leading-tight text-balance mb-4">
          High Fees, Limited Options, and <br /> Unnecessary Complexity
        </h1>
        <p className="mb-10 text-lg @6xl:text-xl text-center @6xl:text-left">
          Many donation platforms{" "}
          <span className="text-warning-subtle-fg">
            take a cut of your funds
          </span>
          , limit the types of donations you can accept, or require complicated
          onboarding—
          <span className="text-warning-subtle-fg">
            hurting your nonprofit’s ability to maximize impact.
          </span>
        </p>
      </div>

      <Image
        src={laira_laptop_full}
        width={180}
        height={180}
        className="order-1 @6xl:order-2 justify-self-center @max-6xl:w-40 @6xl:justify-self-start self-center rotate-y-180"
      />

      {/* stretched: the grid's start alignment would size it to its content,
          and the scroller's inline-size containment gives that content no width */}
      <article className="col-span-full order-3 justify-self-stretch">
        <h4 className="text-center @6xl:text-left text-lg @6xl:text-3xl mb-6">
          How Better Giving Solves It
        </h4>
        <div className="table-scroll">
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b">
                <th className="text-left font-semibold pb-2">
                  <div className="text-lg flex items-center gap-2 text-destructive-subtle-fg">
                    <X className="text-destructive" strokeWidth={3} />
                    Problem
                  </div>
                </th>
                <th className="text-left font-semibold pb-2 pl-4 @container/solution">
                  <div className="text-lg flex items-center gap-2 text-primary">
                    <Heart className="shrink-0" />
                    <span className="">Better Giving Solution</span>
                  </div>
                </th>
              </tr>
            </thead>
            <tbody className="">
              {solutions.map((solution, index) => (
                <Fragment key={index}>
                  <tr>
                    <td className="font-bold text-sm py-2 ">
                      {solution.problem}
                    </td>
                    <td />
                  </tr>
                  <tr className="border-b">
                    <td className="pb-3 text-balance align-top">
                      {solution.problemDescription}
                    </td>
                    <td className="pb-3 pl-4 text-balance align-top">
                      {solution.solutionDescription}
                    </td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </article>
    </section>
  );
}
