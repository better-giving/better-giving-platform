import { Button, PageState } from "@better-giving/ui";
import {
  href,
  isRouteErrorResponse,
  useLocation,
  useMatches,
  useRevalidator,
  useRouteError,
} from "react-router";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";

interface IStatusConfig {
  kind: "403" | "404" | "500";
  title: string;
  description: string;
  action: "back" | "retry";
}

const STATUS_CONFIG: Record<number, IStatusConfig> = {
  403: {
    kind: "403",
    title: "Access denied",
    description: "You don't have permission to access this resource.",
    action: "back",
  },
  404: {
    kind: "404",
    title: "Page not found",
    description: "We couldn't find what you're looking for.",
    action: "back",
  },
  500: {
    kind: "500",
    title: "Something went wrong",
    description: "Something went wrong on our end. Please try again.",
    action: "retry",
  },
};

function use_back_path(): string {
  const matches = useMatches();
  const pathname = matches.at(-1)?.pathname ?? "";

  if (pathname.startsWith("/admin/")) {
    // extract /admin/:id
    const segments = pathname.split("/");
    return segments.length >= 3
      ? `/admin/${segments[2]}`
      : href("/marketplace");
  }
  if (pathname.startsWith("/dashboard")) return href("/dashboard");
  if (pathname.startsWith("/platform")) return href("/platform");
  return href("/marketplace");
}

export function ErrorElement() {
  // this only renders the fallback UI: entry.server's handleError reports what
  // failed on the server, entry.client's onCaughtError a render that threw here
  const error = useRouteError();
  const revalidator = useRevalidator();
  const back_path = use_back_path();
  // "default" is the location the document loaded on: a dead link opened
  // directly starts at the top of the page, not on the title
  const arrived_by_navigation = useLocation().key !== "default";

  if (isRouteErrorResponse(error)) {
    const config = STATUS_CONFIG[error.status];
    if (config) {
      const retrying = revalidator.state !== "idle";
      return (
        <PageState
          kind={config.kind}
          title={config.title}
          body={config.description}
          busy={config.action === "retry" ? retrying : undefined}
          focusOnMount={arrived_by_navigation}
          actions={
            config.action === "back" ? (
              <Button variant="primary" to={back_path}>
                Go back
              </Button>
            ) : (
              <Button
                variant="primary"
                is_loading={retrying}
                loading_text="Trying again…"
                onClick={() => revalidator.revalidate()}
              >
                Try again
              </Button>
            )
          }
        />
      );
    }
  }

  // unknown / unexpected errors
  return (
    <>
      <PageState
        kind="500"
        title="Oops, something went wrong"
        body={GENERIC_ERROR_MESSAGE}
        focusOnMount={arrived_by_navigation}
        actions={
          <>
            <Button variant="primary" onClick={() => window.location.reload()}>
              Reload
            </Button>
            <Button variant="secondary" to={back_path}>
              Go back
            </Button>
          </>
        }
      />
      {/* beside PageState, not in its body: the body renders inside a <p>,
          and a <pre> there breaks hydration */}
      {import.meta.env.DEV && error instanceof Error && (
        <pre className="bg-gray-3 p-4 rounded text-xs text-gray-11 mx-auto mbe-14 max-w-2xl overflow-auto scrollbars text-left">
          {error.message}
          {"\n"}
          {error.stack}
        </pre>
      )}
    </>
  );
}
