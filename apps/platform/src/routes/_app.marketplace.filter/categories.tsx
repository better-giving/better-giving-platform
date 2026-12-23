import { categories } from "#/constants/unsdgs";
import { use_filters } from "#/pages/marketplace/use-filters";
import type { SDGGroup } from "#/types/lists";
import type { UnSdgNum } from "@/schemas";
import { FlatFilter } from "./common";

const groups = Object.entries(categories).map(
  ([group, val]) => [+group, val.sdgs] as [SDGGroup, UnSdgNum[]]
);

interface Props {
  classes?: string;
}

export default function Categories({ classes = "" }: Props) {
  const { filters, set_filters } = use_filters();
  const { sdgs: psdgs = [] } = filters;
  const activeGroups = groups
    .filter(([, sdgs]) => sdgs.every((sdg) => psdgs.includes(sdg)))
    .map(([g]) => g);

  return (
    <FlatFilter
      classes={classes}
      label="Categories"
      selectedValues={activeGroups}
      options={Object.entries(categories).map(([num, { name }]) => ({
        key: num,
        value: +num as SDGGroup,
        displayText: name,
      }))}
      onChange={(values) => {
        const n: UnSdgNum[] = [];
        for (const v of values) {
          n.push(...categories[v].sdgs);
        }
        set_filters((f) => ({ ...f, sdgs: n }));
      }}
    />
  );
}
