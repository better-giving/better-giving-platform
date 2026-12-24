import { fs_details_type, open_docs } from "@/reg/schema";
import type { Route } from "./+types/route";
import { InternationalForm } from "./international-form";
import { UsForm } from "./us-form";
import { W9Form } from "./w9-form";

export { ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";

export default function Page({ loaderData: reg }: Route.ComponentProps) {
  // the row's version keys the form, so a saved answer is its new clean state
  const key = reg.updated_at;
  if (open_docs(reg)[0] === "w9") {
    return (
      <div className="w-full max-w-3xl px-5 justify-self-center">
        <div className="card">
          <h1 className="text-xl font-bold text-balance">Sign your W-9</h1>
          <p className="text-gray-11 text-sm mt-1.5 text-pretty">
            We need this IRS tax form before we can approve your application.
          </p>
          <W9Form />
        </div>
      </div>
    );
  }
  return (
    <div className="w-full max-w-3xl px-5 justify-self-center">
      <div className="card">
        <h1 className="text-xl font-bold text-balance">
          Sign your fiscal sponsorship agreement
        </h1>
        <p className="text-gray-11 text-sm mt-1.5 text-pretty">
          These answers go into your agreement. Our team makes the final
          decision once everything is signed.
        </p>
        {fs_details_type(reg.o_type) ? (
          <UsForm key={key} reg={reg} />
        ) : (
          <InternationalForm key={key} reg={reg} />
        )}
      </div>
    </div>
  );
}
