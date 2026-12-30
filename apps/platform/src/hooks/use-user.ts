import useSWR from "swr";
import type { PublicUser } from "#/types/auth";

const fetcher = (url: string) =>
  fetch(url).then((r) => (r.ok ? r.json() : undefined));

export function use_user() {
  const {
    data,
    isLoading: is_loading,
    mutate,
  } = useSWR<PublicUser | undefined>("/api/me", fetcher);

  const user: PublicUser | undefined | "loading" = is_loading
    ? "loading"
    : data;

  /** revalidate user data from server */
  function revalidate() {
    mutate();
  }

  return { user, revalidate };
}
