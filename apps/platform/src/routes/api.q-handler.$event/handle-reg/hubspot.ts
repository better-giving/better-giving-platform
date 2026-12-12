import type {
  CompanyProperties,
  ContactProperties,
  DealProperties,
} from "@/hubspot";
import { hubspot as hubspot_env } from "$/env";
import {
  crm,
  hubspot_create,
  hubspot_search,
  hubspot_update,
} from "$/kit/hubspot";

const get_hubspot_contact = (email: string) =>
  hubspot_search("contacts", { query: email });

const get_hubspot_company = (reg_id: string) =>
  hubspot_search("companies", {
    filterGroups: [
      {
        filters: [
          {
            propertyName: "angel_giving_registration_number",
            operator: "EQ",
            value: reg_id,
          },
        ],
      },
    ],
  });

export const update_or_create_contact = (
  email: string,
  properties: ContactProperties
) =>
  crm("contact sync", async () => {
    const existing = await get_hubspot_contact(email);
    if (!existing) return hubspot_create("contacts", properties);
    return hubspot_update("contacts", existing.id, properties);
  });

export const update_or_create_company = (
  reg_id: string,
  properties: CompanyProperties
) =>
  crm("company sync", async () => {
    const existing = await get_hubspot_company(reg_id);
    if (!existing) return hubspot_create("companies", properties);
    return hubspot_update("companies", existing.id, properties);
  });

export const create_deal = async (org_name: string) => {
  const props: DealProperties = {
    dealname: org_name,
    pipeline: "default",
    dealstage: hubspot_env.deal_stage_id,
    hubspot_owner_id: hubspot_env.owner_id,
  };
  return crm("deal", () => hubspot_create("deals", props));
};
