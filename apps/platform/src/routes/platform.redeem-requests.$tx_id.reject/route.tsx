import { Prompt } from "#/pages/platform-admin/redeem-requests/prompt";

export { action } from "#/pages/platform-admin/redeem-requests/api";

const Rejected = () => <Prompt verdict="reject" />;
export default Rejected;
export { ErrorModal as ErrorBoundary } from "#/components/error";

// the layout's middleware runs on a client navigation only if a loader is requested
export const loader = () => null;
