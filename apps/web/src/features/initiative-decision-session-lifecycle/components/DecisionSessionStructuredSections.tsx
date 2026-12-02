import type { DecisionSessionStructuredContent } from "@hu/types";

function ListSection({ title, items }: { title: string; items: readonly string[] | undefined }) {
  if (!items || items.length === 0) {
    return null;
  }
  return (
    <section className="ids-public__section">
      <h3>{title}</h3>
      <ul>
        {items.map((item, index) => (
          <li key={`${item}-${index}`} dir="auto">
            {item}
          </li>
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
    <section className="ids-public__section">
      <h3>{title}</h3>
      <p dir="auto">{text}</p>
    </section>
  );
}

/**
 * Structured Decision Session document. This replaces the raw JSON field.
 */
export function DecisionSessionStructuredSections({
  structured,
  labels,
}: {
  readonly structured: DecisionSessionStructuredContent | null;
  readonly labels: {
    readonly context: string;
    readonly objectives: string;
    readonly options: string;
    readonly arguments: string;
    readonly risks: string;
    readonly dependencies: string;
    readonly requiredResources: string;
    readonly timeline: string;
    readonly participants: string;
    readonly roles: string;
    readonly unresolvedQuestions: string;
  };
}) {
  if (!structured) {
    return null;
  }
  return (
    <>
      <ProseSection title={labels.context} body={structured.decisionContext} />
      <ListSection title={labels.objectives} items={structured.objectives} />
      <ListSection title={labels.options} items={structured.options} />
      <ListSection title={labels.arguments} items={structured.supportingArguments} />
      <ListSection title={labels.risks} items={structured.risks} />
      <ListSection title={labels.dependencies} items={structured.dependencies} />
      <ListSection title={labels.requiredResources} items={structured.requiredResources} />
      <ProseSection title={labels.timeline} body={structured.suggestedTimeline} />
      <ListSection title={labels.participants} items={structured.suggestedParticipants} />
      <ListSection title={labels.roles} items={structured.suggestedResponsibleRoles} />
      <ListSection title={labels.unresolvedQuestions} items={structured.unresolvedQuestions} />
    </>
  );
}
