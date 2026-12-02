import Link from "next/link";
import { getLocale } from "next-intl/server";

import { ProfileField } from "../../../components/member/ProfileField";
import { ProfileSection } from "../../../components/member/ProfileSection";
import { CivicIntegrationPanel } from "../../../features/capability02-integration/components/CivicIntegrationPanel";
import { getPublicOfficialResponse } from "../../../features/official-response/api";
import { listPublicCivicAccountabilitiesForResponse } from "../../../features/civic-accountability/api";
import { CivicAccountabilityPublicSection } from "../../../features/civic-accountability/components/CivicAccountabilityPublicSection";
import { CivicPublicTranslatedSection } from "../../../features/language";
import { formatOfficialResponseReceivedAt } from "../../../features/language/format-lifecycle-date-time";

interface PublicOfficialResponsePageProps {
  params: Promise<{
    responseId: string;
  }>;
}

function formatDate(value: string | undefined): string {
  if (!value) {
    return "Not specified";
  }

  return new Date(value).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function formatType(responseType: string): string {
  return responseType.replace(/_/g, " ");
}

export default async function PublicOfficialResponsePage({
  params,
}: PublicOfficialResponsePageProps) {
  const { responseId } = await params;
  const locale = await getLocale();
  const response = await getPublicOfficialResponse(responseId);
  const civicAccountability = response
    ? await listPublicCivicAccountabilitiesForResponse(responseId)
    : [];

  if (!response) {
    return (
      <main className="hu-page-container hu-page-container--sectioned">
        <h1>Official response not available</h1>
        <p>
          <Link href="/">Back to Home</Link>
        </p>
      </main>
    );
  }

  return (
    <main className="hu-page-container hu-page-container--sectioned">
      <header>
        <h1>{response.responseNumber}</h1>
        <p>Official institutional response · {response.organizationName}</p>
      </header>

      <ProfileSection title="Official Response">
        <ProfileField label="Response number" value={response.responseNumber} />
        <ProfileField label="Response type" value={formatType(response.responseType)} />
        <ProfileField
          label="Received"
          value={formatOfficialResponseReceivedAt(locale, response.receivedAt) ?? "—"}
        />
        <ProfileField label="Published" value={formatDate(response.publishedAt)} />
        <ProfileField
          label="Verification state"
          value={response.verificationState.replace(/_/g, " ")}
        />
        <ProfileField label="Publication status" value={response.publicationStatus} />
        <CivicPublicTranslatedSection
          sourceKind="official_response"
          sourceRecordId={response.responseId}
          fallbackFields={{
            subject: response.subject,
            summary: response.summary,
            responseReference: response.responseReference,
            organizationName: response.organizationName,
          }}
        />
      </ProfileSection>

      <ProfileSection title="Related Civic Records">
        <ul>
          <li>
            <Link href={response.references.capUrl}>Civic Action Package</Link>
          </li>
          <li>
            <Link href={response.references.initiativeUrl}>Public Initiative</Link>
          </li>
          <li>
            <Link href={response.references.decisionUrl}>Collective Decision</Link>
          </li>
          {response.references.deliveryUrl ? (
            <li>
              <Link href={response.references.deliveryUrl}>Civic Delivery Log</Link>
            </li>
          ) : null}
        </ul>
      </ProfileSection>

      {civicAccountability.length > 0 ? (
        <ProfileSection title="Civic Accountability">
          <CivicAccountabilityPublicSection records={civicAccountability} />
        </ProfileSection>
      ) : null}

      <CivicIntegrationPanel entityType="official-response" entityId={responseId} />

      <p>
        <Link href="/">Back to Home</Link>
      </p>
    </main>
  );
}
