import { fs_details_type } from "@/reg/schema";
import type { Route } from "./+types/route";
import { InternationalForm } from "./international-form";
import { UsForm } from "./us-form";

export { ErrorBoundary } from "#/components/error";
export { action, loader } from "./api";

export default function Page({ loaderData: reg }: Route.ComponentProps) {
  // the row's version keys the form, so a saved answer is its new clean state
  const key = reg.updated_at;
  return (
    <div className="w-full max-w-3xl px-5 justify-self-center">
      <div className="card">
        <h1 className="text-xl font-bold text-balance">
          Sign your fiscal sponsorship agreement
        </h1>
        {fs_details_type(reg.o_type) ? (
          <UsForm key={key} reg={reg} />
        ) : (
          <InternationalForm key={key} reg={reg} />
        )}
      </div>
    </div>
  );
}
