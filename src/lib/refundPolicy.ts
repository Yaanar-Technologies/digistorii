/**
 * Refund policy (business decision, set in Settings) and shared wallet / credit
 * note types. Client-safe: no server imports.
 *
 * POS:
 *   refund_allowed  - the return makes a credit note; if it is worth more than
 *                     the new items, the difference is paid back (cash/UPI/...).
 *   exchange_only   - no money back; any excess credit goes to the customer's
 *                     store-credit wallet for later purchases.
 * Online store:
 *   refund_to_source - refund goes back to the original card/bank/UPI (gateway).
 *   wallet_only      - refund value goes to the customer's wallet.
 * In every case an exchange works the same way: if the new items cost more the
 * customer pays the balance, if they cost less the policy above decides.
 */

export type PosRefundMode = "refund_allowed" | "exchange_only";
export type EcomRefundMode = "refund_to_source" | "wallet_only";

export type RefundPolicy = {
  posMode: PosRefundMode;
  ecomMode: EcomRefundMode;
  /** Printed on return / credit note bills. */
  returnPolicyText: string;
};

export const DEFAULT_REFUND_POLICY: RefundPolicy = {
  posMode: "refund_allowed",
  ecomMode: "refund_to_source",
  returnPolicyText: "",
};

export function normalizeRefundPolicy(input: unknown): RefundPolicy {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    posMode: raw.posMode === "exchange_only" ? "exchange_only" : "refund_allowed",
    ecomMode: raw.ecomMode === "wallet_only" ? "wallet_only" : "refund_to_source",
    returnPolicyText: typeof raw.returnPolicyText === "string" ? raw.returnPolicyText.slice(0, 500) : "",
  };
}

export const POS_REFUND_MODE_LABELS: Record<PosRefundMode, string> = {
  refund_allowed: "Refund allowed: pay back the difference (cash / UPI / card)",
  exchange_only: "Exchange only: no refund, difference goes to store credit (wallet)",
};

export const ECOM_REFUND_MODE_LABELS: Record<EcomRefundMode, string> = {
  refund_to_source: "Refund to the original payment (card / bank / UPI)",
  wallet_only: "No refund: add the value to the customer's wallet",
};

/** Name of the payment mode used to spend wallet balance at the POS. */
export const WALLET_PAYMENT_MODE_NAME = "Store Credit (Wallet)";

export const RETURN_REASONS = [
  "Size issue",
  "Colour / design not liked",
  "Defective / damaged",
  "Wrong item billed",
  "Quality issue",
  "Changed mind",
  "Other",
] as const;

export type WalletEntry = {
  id: number;
  customer_id: number;
  entry_type: "credit" | "debit";
  amount: number;
  source: string;
  ref_type: string | null;
  ref_id: string | null;
  note: string | null;
  balance_after: number;
  created_by: string | null;
  created_at: string;
};

export const WALLET_SOURCE_LABELS: Record<string, string> = {
  pos_return: "POS return credit",
  pos_redeem: "Used at POS",
  ecom_return: "Online return credit",
  manual: "Manual adjustment",
};

export type CreditNoteRow = {
  channel: "pos" | "ecom";
  credit_note_no: string;
  date: string;
  customer_name: string | null;
  customer_phone: string | null;
  against_bill: string | null;
  exchange_bill: string | null;
  reason: string | null;
  credit_amount: number;
  adjusted_in_exchange: number;
  refund_paid: number;
  wallet_credit: number;
  settlement: string;
};

export type CreditNoteReport = {
  rows: CreditNoteRow[];
  totals: {
    count: number;
    credit_amount: number;
    adjusted_in_exchange: number;
    refund_paid: number;
    wallet_credit: number;
  };
};
