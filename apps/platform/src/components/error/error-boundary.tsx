import { Component, type PropsWithChildren, type ReactNode } from "react";
import { DefaultFallback } from "./default-fallback";

type Props = PropsWithChildren<{ fallback?: ReactNode }>;

type State = { error: Error | undefined };

// https://reactjs.org/docs/error-boundaries.html#introducing-error-boundaries
// only renders the fallback UI: entry.client's onCaughtError reports the crash
export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    error: undefined,
  };

  static getDerivedStateFromError(error: Error): State {
    // update state so the next render will show the fallback UI.
    return { error };
  }

  render() {
    return this.state.error
      ? this.props.fallback || <DefaultFallback />
      : this.props.children;
  }
}
