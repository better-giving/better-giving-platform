import { wise as wise_env } from "../env";
import { wise } from "../kit/wise";
import { NotFundedError } from "./transfer";

/** awaiting our funding: the one status in which funding is ours to ask for */
const UNFUNDED = "incoming_payment_waiting";
/** funded, and the money on its way or delivered */
const FUNDED = new Set([
  "incoming_payment_initiated",
  "processing",
  "funds_converted",
  "outgoing_payment_sent",
]);

/**
 * pays `amount` USD to wise recipient `to` under `ref`, wise's idempotency key:
 * quote → transfer → fund. resolves with the transfer id once funding was
 * accepted. throws `NotFundedError` only when no money moved; any other throw
 * means it may have.
 */
export async function wise_pay(
  to: number,
  amount: number,
  ref: string
): Promise<number | string> {
  const transfer = await create_transfer(to, amount, ref);

  // guards for a ref reused within one claim: wise answers a reused ref with
  // its original transfer, funded or cancelled. the crons never reach these on
  // their own: each claim draws a fresh ref, and a claim left processing is
  // not retried, so only a caller re-sending a claim's stored ref meets them.
  if (FUNDED.has(transfer.status ?? "")) return transfer.id;
  if (transfer.status === "cancelled") {
    // cancelled before it was funded: no money moved
    throw new NotFundedError(
      new Error(
        `transfer ${transfer.id} (customerTransactionId ${ref}) is cancelled`
      ),
      "transfer"
    );
  }
  if (transfer.status !== UNFUNDED) {
    // refunded, bounced, charged back or unrecognised: money may have moved
    throw new Error(
      `transfer ${transfer.id} (customerTransactionId ${ref}) is ${transfer.status}`
    );
  }
  const funding = await wise.fund_transfer(transfer.id, +wise_env.profile_id, {
    type: "BALANCE",
  });

  if (funding.status === "REJECTED") {
    throw new NotFundedError(
      new Error(`funding failed ${funding.errorCode}`),
      "fund"
    );
  }
  return transfer.id;
}

type Transfer = Awaited<ReturnType<typeof wise.transfer>>;

/** the transfer, created and not yet funded */
async function create_transfer(
  to: number,
  amount: number,
  ref: string
): Promise<Transfer> {
  const recipient = await wise.v2_account(to).catch((err) => {
    throw new NotFundedError(err, "recipient");
  });
  const quote = await wise
    .quote(wise_env.profile_id, {
      sourceCurrency: "USD",
      targetCurrency: recipient.currency,
      sourceAmount: amount,
      targetAmount: null,
      payOut: null,
      // priced for the balance we fund it from: without it wise quotes a
      // bank-transfer pay-in fee, and the balance then debits another total
      preferredPayIn: "BALANCE",
      targetAccount: to.toString(),
    })
    .catch((err) => {
      throw new NotFundedError(err, "quote");
    });
  const transfer = await wise
    .transfer({
      targetAccount: to.toString(),
      quoteUuid: quote.id,
      customerTransactionId: ref,
      details: {
        transferPurpose: "verification.transfers.purpose.other",
        sourceOfFunds: "verification.source.of.funds.other",
      },
    })
    .catch((err) => {
      throw new NotFundedError(err, "transfer");
    });

  if (transfer.errors) throw new NotFundedError(transfer.errors, "transfer");
  return transfer;
}
