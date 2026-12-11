import { POSTS_QUERY } from "blog-types";
import { href } from "react-router";
import { sanity } from "#/api/sanity";

export const PAGE_SIZE = 10;

export const posts = async (page: number) => {
  const from = (page - 1) * PAGE_SIZE;
  const { items, total } = await sanity.fetch(POSTS_QUERY, {
    from,
    to: from + PAGE_SIZE,
  });
  return [items, total] as const;
};

/** the post page's path, its slug encoded as one segment (slugs are studio
 * free text; `href` encodes it, but leaves `$&+,:;=@` as they are, so those
 * are escaped here: a bare `&` would break the sitemap's xml and the url stays
 * what it was); null for a slug holding a lone surrogate, which no url can
 * carry */
export const post_path = (slug: string) => {
  try {
    return href("/blog/:slug", { slug }).replace(
      /[$&+,:;=@]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
    );
  } catch {
    return null;
  }
};
