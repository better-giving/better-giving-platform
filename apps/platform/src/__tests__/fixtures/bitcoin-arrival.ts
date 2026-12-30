// the $11.48 quote settles at $11.67. the contribution gets the spare cent
// ($1.51) even though its share of the deposit converts to $1.50
export const bitcoin_arrival = {
  currency: "BTC",
  base: (0.00023238 * 988) / 1148,
  tip: (0.00023238 * 148) / 1148,
  fee: (0.00023238 * 12) / 1148,
  upusd: 0.00023238 / 11.67,
  quote: {
    gift: 988,
    gift_fee_cover: 10,
    contribution: 148,
    contribution_fee_cover: 2,
  },
  amount: {
    gift: 1004,
    gift_fee_cover: 10,
    contribution: 151,
    contribution_fee_cover: 2,
  },
};

// A donor sends $50 of a $100 Bitcoin quote.
export const confirmed_bitcoin = {
  currency: "BTC",
  base: 0.001,
  tip: 0,
  fee: 0,
  upusd: 0.00002,
  amount: {
    gift: 10000,
    gift_fee_cover: 0,
    contribution: 0,
    contribution_fee_cover: 0,
  },
};
