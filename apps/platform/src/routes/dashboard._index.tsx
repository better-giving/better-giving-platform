import { Avatar, Image } from "@better-giving/ui";
import { PlusIcon, ShieldIcon } from "lucide-react";
import { href, Link } from "react-router";
import { user_ctx } from "#/.server/auth";
import { user_npos } from "#/.server/user";
import { metas } from "#/helpers/seo";
import { user_get } from "$/pg/queries/user";
import type { Route } from "./+types/dashboard._index";

export const meta: Route.MetaFunction = () => metas({ title: "My account" });

export const loader = async ({ context }: Route.LoaderArgs) => {
  const user = context.get(user_ctx);

  const [orgs, db_user] = await Promise.all([
    user_npos(user.id),
    user_get(user.email),
  ]);

  return {
    name: `${user.first_name} ${user.last_name}`.trim(),
    email: user.email,
    avatar_url: db_user?.avatar_url ?? undefined,
    is_admin: user.role === "admin",
    orgs,
    // empty list kept for older browser tabs expecting an array
    bookmarks: [] as never[],
  };
};

export default function Page({ loaderData: d }: Route.ComponentProps) {
  return (
    <div className="grid grid-cols-1 content-start relative px-4 py-4 md:px-10 md:py-8">
      {/* identity header — name is the page's primary heading */}
      <div className="flex items-center gap-x-3 mb-8">
        <Avatar name={d.name} src={d.avatar_url} size="lg" decorative />
        <div className="grid">
          <h1 className="text-xl font-semibold">{d.name}</h1>
          <span className="text-sm text-gray-11">{d.email}</span>
        </div>
      </div>

      {/* platform admin — surfaced first for the few users who have it */}
      {d.is_admin && (
        <Link
          to={href("/platform")}
          className="card flex items-center gap-x-3 mb-8 transition-colors hover:border-gray-8 hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="size-8 rounded-full bg-secondary text-accent-11 grid place-items-center shrink-0">
            <ShieldIcon className="icon-lg" />
          </span>
          <span className="text-sm font-medium">Platform admin</span>
        </Link>
      )}

      {/* organizations */}
      <section aria-labelledby="hub-orgs" className="mb-8">
        <h2 id="hub-orgs" className="text-xl font-semibold mb-3">
          My organizations
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {d.orgs.map((org) => (
            <Link
              key={org.id}
              to={href("/admin/:id", { id: org.id.toString() })}
              className="card flex items-center gap-x-3 transition-colors hover:border-gray-8 hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
            >
              <LogoTile src={org.logo} />
              <span className="text-sm font-medium truncate">{org.name}</span>
            </Link>
          ))}
          <Link
            to={href("/register")}
            className="flex items-center gap-x-3 border border-dashed border-gray-7 rounded-card p-6 text-gray-11 transition-colors hover:border-gray-8 hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
          >
            {/* placeholder slot sized to match the org logos */}
            <span className="size-8 rounded-full bg-gray-3 grid place-items-center shrink-0">
              <PlusIcon className="icon-lg" />
            </span>
            <span className="text-sm font-medium">
              Register an organization
            </span>
          </Link>
        </div>
      </section>
    </div>
  );
}

interface ILogoTile {
  src?: string;
}

/** one fixed tile for every org mark, so a missing or transparent logo still
 *  holds the slot and the names beside them share an edge */
function LogoTile({ src }: ILogoTile) {
  return (
    <span className="size-8 shrink-0 overflow-hidden rounded-full bg-gray-3">
      <Image
        loading="lazy"
        src={src}
        className="size-full object-cover"
        height={32}
        width={32}
      />
    </span>
  );
}
