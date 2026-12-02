import {
  collectiveDecisionOutcomeNeedsCounts,
  type CollectiveDecisionSystemOutcomeCode,
} from "../collective-decision-system-messages";

/**
 * System voting sentences rendered from WEB_UI.
 * No Content Translation attribution and no original-text control.
 */
export function CollectiveDecisionSystemMessages({
  outcomeLabel,
  outcomeText,
  transparencyLabel,
  transparencyText,
  showTransparency,
}: {
  readonly outcomeLabel: string;
  readonly outcomeText: string;
  readonly transparencyLabel: string;
  readonly transparencyText: string;
  readonly showTransparency: boolean;
}) {
  return (
    <div data-hu-system-message="collective-decision-outcome">
      <h4>{outcomeLabel}</h4>
      <p dir="auto">{outcomeText}</p>
      {showTransparency ? (
        <>
          <h4>{transparencyLabel}</h4>
          <p dir="auto">{transparencyText}</p>
        </>
      ) : null}
    </div>
  );
}

export function collectiveDecisionOutcomeValues(
  code: CollectiveDecisionSystemOutcomeCode,
  counts: { readonly support: number; readonly doNotSupport: number; readonly abstain: number },
): { support: number; doNotSupport: number; abstain: number } | undefined {
  if (!collectiveDecisionOutcomeNeedsCounts(code)) {
    return undefined;
  }
  return counts;
}
