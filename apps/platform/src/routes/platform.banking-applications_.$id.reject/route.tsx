import { Prompt } from "#/pages/platform-admin/banking-applications/prompt";

export { action } from "#/pages/platform-admin/banking-applications/api";

const Rejected = () => <Prompt verdict="rejected" />;
export default Rejected;
export { ErrorModal as ErrorBoundary } from "#/components/error";

// the layout's middleware runs on a client navigation only if a loader is requested
export const loader = () => null;
