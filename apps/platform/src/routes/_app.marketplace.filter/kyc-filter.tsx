import { use_filters } from "#/pages/marketplace/use-filters";
import { type FilterOption, FlatFilter } from "./common";

const options: FilterOption<boolean>[] = [
  { displayText: "Required", value: true, key: "true" },
  { displayText: "Not Required", value: false, key: "false" },
];

interface Props {
  classes?: string;
}

export default function KYCFilter({ classes = "" }: Props) {
  const { filters, set_filters } = use_filters();

  return (
    <FlatFilter
      classes={classes}
      label="Donor verification"
      selectedValues={filters.kyc_only ?? []}
      options={options}
      onChange={(options) => set_filters((f) => ({ ...f, kyc_only: options }))}
    />
  );
}
