import type { CollectiveDecisionStructuredContent } from "@hu/types";

function ListSection({ title, items }: { title: string; items: readonly string[] | undefined }) {
  if (!items || items.length === 0) {
    return null;
  }

  return (
    <section className="icd-public__section">
      <h3>{title}</h3>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

function ProseSection({ title, body }: { title: string; body: string | null | undefined }) {
  const text = body?.trim() ?? "";
  if (!text) {
    return null;
  }
  return (
    <section className="icd-public__section">
      <h3>{title}</h3>
      <p dir="auto">{text}</p>
    </section>
  );
}

/**
 * Structured Collective Decision document. This is the public representation
 * of structuredContent. The raw JSON field is not rendered beside it.
 */
export function CollectiveDecisionStructuredSections({
  structured,
  labels,
}: {
  readonly structured: CollectiveDecisionStructuredContent | null;
  readonly labels: {
    readonly title: string;
    readonly decisionSummary: string;
    readonly approvedActions: string;
    readonly rejectedAlternatives: string;
    readonly roles: string;
    readonly priorities: string;
    readonly timeline: string;
    readonly rationale: string;
    readonly risks: string;
    readonly criteria: string;
    readonly requiredResources: string;
    readonly supportingReferences: string;
    readonly votingOutcomeSummary: string;
  };
}) {
  if (!structured) {
    return null;
  }

  return (
    <>
      <ProseSection title={labels.title} body={structured.title} />
      <ProseSection title={labels.decisionSummary} body={structured.decisionSummary} />
      <ListSection title={labels.approvedActions} items={structured.approvedActions} />
      <ListSection title={labels.rejectedAlternatives} items={structured.rejectedAlternatives} />
      <ListSection title={labels.roles} items={structured.responsibleRoles} />
      <ListSection title={labels.priorities} items={structured.implementationPriorities} />
      <ProseSection title={labels.timeline} body={structured.implementationTimeline} />
      <ProseSection title={labels.rationale} body={structured.decisionRationale} />
      <ListSection title={labels.risks} items={structured.decisionRisks} />
      <ListSection title={labels.criteria} items={structured.successCriteria} />
      <ListSection title={labels.requiredResources} items={structured.requiredResources} />
      <ProseSection title={labels.votingOutcomeSummary} body={structured.votingOutcomeSummary} />
      <ListSection title={labels.supportingReferences} items={structured.supportingReferences} />
    </>
  );
}
