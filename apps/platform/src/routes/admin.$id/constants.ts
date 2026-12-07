import {
  Blocks,
  BoxIcon,
  Building2,
  CircleDollarSign,
  HandCoins,
  HandshakeIcon,
  Heart,
  LayoutDashboard,
  ListCheck,
  MegaphoneIcon,
  PiggyBankIcon,
  PlugZap,
  Settings,
  SproutIcon,
  UsersRound,
  Wallet,
} from "lucide-react";
import type { LinkGroup } from "#/components/dashboard-frame";
import { routes } from "#/pages/admin/routes";
import { SITE_PAGES } from "@/site-pages";

const { program_editor, ...sidebar_routes } = routes;

const group1: LinkGroup = {
  links: [
    {
      title: "Dashboard",
      to: sidebar_routes.dashboard,
      icon: {
        fn: LayoutDashboard,
      },
      end: true,
    },
    {
      title: "Donations",
      to: sidebar_routes.donations,
      icon: {
        fn: CircleDollarSign,
      },
    },
    {
      title: "Campaigns",
      to: sidebar_routes.campaigns,
      icon: {
        fn: MegaphoneIcon,
      },
      end: true,
    },
    {
      title: "Donation forms",
      to: sidebar_routes.forms,
      icon: {
        fn: Blocks,
      },
    },
    {
      title: "Donors",
      to: sidebar_routes.donors,
      icon: {
        fn: Heart,
      },
    },
    {
      title: "Assets",
      to: sidebar_routes.assets,
      icon: {
        fn: BoxIcon,
      },
    },
  ],
};

const group2: LinkGroup = {
  title: "Fund Management",
  links: [
    {
      title: "Savings",
      to: sidebar_routes.savings,
      icon: {
        fn: PiggyBankIcon,
      },
    },
    {
      title: "Investments",
      to: sidebar_routes.investments,
      icon: {
        fn: SproutIcon,
      },
    },
  ],
};

const group3: LinkGroup = {
  title: "Manage",
  links: [
    {
      title: "Organization",
      to: sidebar_routes.organization,
      icon: {
        fn: Building2,
      },
    },
    {
      title: "Programs",
      to: sidebar_routes.programs,
      nests: [program_editor],
      icon: {
        fn: ListCheck,
      },
    },
    {
      title: "Settings",
      to: "settings",
      icon: {
        fn: Settings,
      },
    },
    {
      title: "Members",
      to: "members",
      icon: {
        fn: UsersRound,
      },
    },
    {
      title: "Banking",
      to: sidebar_routes.banking,
      icon: {
        fn: Wallet,
      },
    },
    {
      title: "Integrations",
      to: sidebar_routes.integrations,
      icon: {
        fn: PlugZap,
      },
    },
    {
      title: "Referrals",
      to: sidebar_routes.referrals,
      icon: {
        fn: HandshakeIcon,
      },
    },
  ],
};

export const linkGroups: LinkGroup[] = [group1, group2, group3];

/** a hosted nonprofit's menu: only the pages its layout lets through
 * (`SITE_PAGES`, the same list the layout check reads), so nothing is shown
 * only to send the person back to the landing */
export const site_link_groups: LinkGroup[] = linkGroups
  .map((g) => ({
    ...g,
    links: g.links
      .filter((l) =>
        (SITE_PAGES as readonly string[]).includes(l.to.split("/")[0])
      )
      // the landing of a hosted nonprofit is its payouts: balances, grant
      // items and the payout history, so its menu row says so
      .map((l) =>
        l.to === sidebar_routes.dashboard
          ? { ...l, title: "Payouts", icon: { fn: HandCoins } }
          : l
      ),
  }))
  .filter((g) => g.links.length > 0);
