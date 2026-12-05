/**
 * POS bill print settings (customisation of sale / exchange / credit note
 * slips). Client-safe.
 */
export type PosBillSettings = {
  creditNoteTitle: string;
  exchangeTitle: string;
  /** Print the store's return policy on normal sale bills too (always printed on return bills). */
  showPolicyOnSaleBills: boolean;
  /** Customer / authorised signature lines on credit notes. */
  showSignatures: boolean;
  /** Show the GST reversed on returned items. */
  showReturnTax: boolean;
  footerLine1: string;
  footerLine2: string;
};

export const DEFAULT_POS_BILL_SETTINGS: PosBillSettings = {
  creditNoteTitle: "CREDIT NOTE",
  exchangeTitle: "EXCHANGE INVOICE",
  showPolicyOnSaleBills: false,
  showSignatures: true,
  showReturnTax: true,
  footerLine1: "*** THANK YOU ***",
  footerLine2: "VISIT AGAIN",
};

const text = (value: unknown, fallback: string, max = 120) =>
  typeof value === "string" ? value.slice(0, max) : fallback;

export function normalizePosBillSettings(input: unknown): PosBillSettings {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_POS_BILL_SETTINGS;
  return {
    creditNoteTitle: text(raw.creditNoteTitle, d.creditNoteTitle, 40) || d.creditNoteTitle,
    exchangeTitle: text(raw.exchangeTitle, d.exchangeTitle, 40) || d.exchangeTitle,
    showPolicyOnSaleBills: typeof raw.showPolicyOnSaleBills === "boolean" ? raw.showPolicyOnSaleBills : d.showPolicyOnSaleBills,
    showSignatures: typeof raw.showSignatures === "boolean" ? raw.showSignatures : d.showSignatures,
    showReturnTax: typeof raw.showReturnTax === "boolean" ? raw.showReturnTax : d.showReturnTax,
    footerLine1: text(raw.footerLine1, d.footerLine1),
    footerLine2: text(raw.footerLine2, d.footerLine2),
  };
}
