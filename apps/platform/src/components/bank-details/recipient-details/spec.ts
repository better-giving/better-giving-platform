import type { IUploadSpec } from "#/components/upload/types";

export const bank_statement_spec: IUploadSpec = {
  types: ["application/pdf"],
  max_size: 4e6,
};
