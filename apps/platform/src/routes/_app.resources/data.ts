import { STATIC_ORIGIN } from "#/constants/urls";

export type ResourceType = "templates" | "guides" | "whitepapers";

export const RESOURCE_TYPES: ResourceType[] = [
  "templates",
  "guides",
  "whitepapers",
];

export interface Resource {
  type: ResourceType;
  name: string;
  description: string;
  url: string;
  size?: string;
}

export const TYPE_LABELS: Record<ResourceType, string> = {
  templates: "Templates",
  guides: "Guides",
  whitepapers: "Whitepapers",
};

const RESOURCES = `${STATIC_ORIGIN}/resources`;

export const resources: Resource[] = [
  // templates
  {
    type: "templates",
    name: "Giving Tuesday Donor Email Template",
    description:
      "Ready-to-send email template for Giving Tuesday campaigns, with customizable sections for your nonprofit's story and donation ask.",
    url: `${RESOURCES}/giving-tuesday-donor-email-template.pdf`,
    size: "133 KB",
  },
  {
    type: "templates",
    name: "Marketplace Page Description Template",
    description:
      "Fill-in-the-blank template for writing a compelling nonprofit description on the Better Giving marketplace.",
    url: `${RESOURCES}/marketplace-page-description-template.pdf`,
    size: "133 KB",
  },
  {
    type: "templates",
    name: "Partnership Email Template",
    description:
      "Email template for announcing your nonprofit's partnership with Better Giving to donors and stakeholders.",
    url: `${RESOURCES}/partnership-email-template.pdf`,
    size: "5.3 MB",
  },
  {
    type: "templates",
    name: "Press Release Template",
    description:
      "Press release template for nonprofits announcing their Better Giving partnership to media outlets.",
    url: `${RESOURCES}/press-release-template.pdf`,
    size: "134 KB",
  },
  {
    type: "templates",
    name: "Social Media Partnership Announcement",
    description:
      "Social media post templates for announcing your nonprofit's partnership with Better Giving across platforms.",
    url: `${RESOURCES}/social-media-partnership-announcement-template.pdf`,
    size: "5.3 MB",
  },
  {
    type: "templates",
    name: "Campaign info templates",
    description:
      "Collection of templates for creating campaign information pages, donor communications, and campaign materials.",
    url: `${RESOURCES}/fundraiser-info-templates.pdf`,
    size: "6.0 MB",
  },
  // guides
  {
    type: "guides",
    name: "AI campaign guide (experienced)",
    description:
      "How to use AI to create a communications campaign, for nonprofits with some AI experience.",
    url: `${RESOURCES}/ai-fundraiser-campaign-guide-experienced.pdf`,
    size: "1.9 MB",
  },
  {
    type: "guides",
    name: "AI campaign guide (beginners)",
    description:
      "Step-by-step guide to using AI for campaign communications, for nonprofits new to AI.",
    url: `${RESOURCES}/ai-fundraiser-campaign-guide-beginners.pdf`,
    size: "1.7 MB",
  },
  {
    type: "guides",
    name: "Nonprofit Support & Marketing Guide",
    description:
      "Comprehensive guide covering nonprofit support resources, marketing strategies, and promotional best practices.",
    url: `${RESOURCES}/nonprofit-support-marketing-guide.pdf`,
    size: "24.5 MB",
  },
  // whitepapers
  {
    type: "whitepapers",
    name: "The Power of Better Giving for Trustees",
    description:
      "Strategic presentation for trustees and board members on how Better Giving enables sustainable fundraising.",
    url: `${RESOURCES}/power-of-better-giving-trustees.pdf`,
    size: "5.9 MB",
  },
];

/** the file name a resource is served under, taken from its catalogue url */
export const resource_file = (resource: Resource) =>
  resource.url.slice(resource.url.lastIndexOf("/") + 1);

/** the catalogue's resource for an exact file name, never a supplied address */
export const resource_for_file = (file: string) =>
  resources.find((resource) => resource_file(resource) === file);
