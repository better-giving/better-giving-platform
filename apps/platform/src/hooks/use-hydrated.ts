import { useSyncExternalStore } from "react";

const no_subscription = () => () => {};

/** false on the server and while its html hydrates */
export const use_hydrated = () =>
  useSyncExternalStore(
    no_subscription,
    () => true,
    () => false
  );
