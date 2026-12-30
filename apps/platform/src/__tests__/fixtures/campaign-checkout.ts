export function campaign_checkout(base_url: string) {
  const campaign_return = "4e069a9e-913b-4ebf-a5ec-a5c8b0f7f537";
  const success_redirect = `${base_url}/org/acme/winter`;
  return {
    config: {
      id: null,
      campaign_id: "89352c68-a73d-4317-b66b-364c72b5ba18",
      success_redirect,
      freq_opts: undefined,
    },
    campaign_return,
    dest: {
      url: `${success_redirect}?thanks=${campaign_return}`,
      is_custom: true,
    },
  };
}
