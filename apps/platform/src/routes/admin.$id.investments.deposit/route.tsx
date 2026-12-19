import type { MetaFunction } from "react-router";
import { DepositForm } from "#/pages/admin/shared/deposit-form";
import { use_admin_data } from "#/pages/admin/use-admin-data";
import { admin_page_meta } from "#/routes/admin.$id/page-meta";
import { memo_name } from "@/deposit";

// the layout's middleware runs on a client navigation only if a loader is requested
export const loader = () => null;

export const meta: MetaFunction = ({ matches }) =>
  admin_page_meta("Deposit funds", matches);

export default function Page() {
  const data = use_admin_data();
  const npo_name = memo_name(data?.endow.name);
  const npo_id = String(data?.id ?? "");

  return (
    <DepositForm
      account_type="investments"
      npo_name={npo_name}
      npo_id={npo_id}
    />
  );
}
