"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import {
  getCommunityLabel,
  getLocalizedAdminRegionDisplayName,
  toGeographyCountryOptions,
} from "@hu/geography";
import type {
  AuthUserPublic,
  CountryAffiliationEntry,
  CountryAffiliationEntryType,
  EditorCapabilityId,
  EditorDirectoryEntry,
  EditorDirectoryResponse,
  Initiative,
  MediaResource,
  MediaResourceScopeType,
  MediaResourceType,
} from "@hu/types";

import { ProfileSection } from "../../../components/member/ProfileSection";
import { Button } from "../../../design-system/components/Button";
import { StatusBanner } from "../../../design-system/components/StatusBanner";
import { formatAuthFormError } from "../../../lib/api-client";
import { CitySelect } from "../../geography-integrity/CitySelect";
import { RegionSelect } from "../../geography-integrity/RegionSelect";
import { useCountryDisplayName } from "../../geography-display/GeographyDisplayProvider";
import { getMyMemberProfile } from "../../member-profile/member-profile-api";
import { resolveDisplayName } from "../../member-profile/participant-profile-surface-presentation";
import { resolveInitiativeStatusDisplayLabel } from "../../public-initiative-experience/initiative-experience-i18n";
import { isInvalidPublicChoiceInformationPageUrlError } from "../../public-choice-candidate/api";
import {
  activateEditorCountryPerson,
  activateEditorMediaResource,
  blockEditorInitiative,
  blockEditorPublicChoiceCandidate,
  createEditorBetaInvite,
  createEditorCountryPerson,
  createEditorMediaResource,
  deactivateEditorCountryPerson,
  deactivateEditorMediaResource,
  fetchEditorBetaInvites,
  fetchEditorCountryPeople,
  fetchEditorDirectory,
  fetchEditorInitiative,
  fetchEditorInitiatives,
  fetchEditorMediaResources,
  fetchEditorPanel,
  fetchEditorPublicChoice,
  fetchEditorPublicChoiceCandidates,
  unblockEditorInitiative,
  unblockEditorPublicChoiceCandidate,
  updateEditorCountryPerson,
  updateEditorMediaResource,
  updateEditorPublicChoiceCandidate,
  type EditorCountryPeopleWriteInput,
  type EditorInitiativeRow,
  type EditorMediaResourceWriteInput,
  type EditorPanelPayload,
  type EditorPanelToolId,
  type EditorPublicChoiceCandidateRow,
  type EditorPublicChoiceRow,
} from "../editor-panel-api";
import { EditorInitiativeEditPanel } from "./EditorInitiativeEditPanel";
import { EditorAnalyticsSection } from "./EditorAnalyticsSection";
import { EditorGeoDevelopmentSection } from "./EditorGeoDevelopmentSection";
import { EditorRegionalDevelopmentSection } from "./EditorRegionalDevelopmentSection";
import { EditorModerationHistorySection } from "./EditorModerationHistorySection";
import { EditorNotificationWidget } from "./EditorNotificationWidget";

import "./editor-panel.css";

interface EditorPanelSectionProps {
  user: AuthUserPublic;
}

type EditorPanelSectionId =
  | "overview"
  | "directory"
  | "initiatives"
  | "public-choice"
  | "country-people"
  | "media-resources"
  | "beta-access"
  | "analytics"
  | "geo-development"
  | "regional-development"
  | "moderation-history";

const PAGE_SIZE = 25;

function emptyMediaForm(): EditorMediaResourceWriteInput {
  return {
    resourceType: "TRUSTED_MEDIA",
    scopeType: "WORLD",
    countryCode: null,
    name: "",
    logoLabel: "",
    logoUrl: null,
    websiteUrl: "",
    rssUrl: null,
    description: null,
    active: true,
    sortOrder: 100,
  };
}

function emptyPeopleForm(defaultCountry: string): EditorCountryPeopleWriteInput {
  return {
    countryCode: defaultCountry || "CA",
    entryType: "TEAM_MEMBER",
    name: "",
    roleOrPosition: "",
    imageUrl: null,
    email: "",
    websiteUrl: "",
    sortOrder: 100,
    active: true,
  };
}

function resolveSectionId(value: string | null): EditorPanelSectionId {
  switch (value) {
    case "directory":
    case "initiatives":
    case "public-choice":
    case "country-people":
    case "media-resources":
    case "beta-access":
    case "analytics":
    case "geo-development":
    case "regional-development":
    case "moderation-history":
      return value;
    default:
      return "overview";
  }
}

export function EditorPanelSection({ user }: EditorPanelSectionProps) {
  const t = useTranslations("editorPanel");
  const tExperience = useTranslations("initiativeExperience");
  const locale = useLocale();
  const resolveCountryName = useCountryDisplayName();
  const searchParams = useSearchParams();
  const requestedSection = resolveSectionId(searchParams.get("section"));

  const [panel, setPanel] = useState<EditorPanelPayload | null>(null);
  const [profileName, setProfileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sectionLoading, setSectionLoading] = useState(false);
  const [sectionError, setSectionError] = useState<string | null>(null);

  const [initiatives, setInitiatives] = useState<EditorInitiativeRow[]>([]);
  const [initiativeTotal, setInitiativeTotal] = useState(0);
  const [initiativeOffset, setInitiativeOffset] = useState(0);
  const [initiativeHasMore, setInitiativeHasMore] = useState(false);
  const [editingInitiative, setEditingInitiative] = useState<Initiative | null>(null);

  const [elections, setElections] = useState<EditorPublicChoiceRow[]>([]);
  const [electionTotal, setElectionTotal] = useState(0);
  const [electionOffset, setElectionOffset] = useState(0);
  const [electionHasMore, setElectionHasMore] = useState(false);
  const [pcDetailId, setPcDetailId] = useState<string | null>(null);
  const [pcCandidates, setPcCandidates] = useState<EditorPublicChoiceCandidateRow[]>([]);
  const [pcElectionTitle, setPcElectionTitle] = useState("");
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null);
  const [editCandidateName, setEditCandidateName] = useState("");
  const [editCandidatePhoto, setEditCandidatePhoto] = useState("");
  const [editCandidateCampaign, setEditCandidateCampaign] = useState("");

  const [media, setMedia] = useState<MediaResource[]>([]);
  const [mediaFormOpen, setMediaFormOpen] = useState(false);
  const [mediaEditingId, setMediaEditingId] = useState<string | null>(null);
  const [mediaForm, setMediaForm] = useState<EditorMediaResourceWriteInput>(emptyMediaForm());

  const [people, setPeople] = useState<CountryAffiliationEntry[]>([]);
  const [peopleFormOpen, setPeopleFormOpen] = useState(false);
  const [peopleEditingId, setPeopleEditingId] = useState<string | null>(null);
  const [peopleForm, setPeopleForm] = useState<EditorCountryPeopleWriteInput>(emptyPeopleForm("CA"));

  const [invites, setInvites] = useState<Array<{ inviteId: string; email: string; status: string }>>(
    [],
  );
  const [inviteEmail, setInviteEmail] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const [directory, setDirectory] = useState<EditorDirectoryResponse | null>(null);
  const [directorySearch, setDirectorySearch] = useState("");
  const [directoryRegion, setDirectoryRegion] = useState("");
  const [directoryCommunity, setDirectoryCommunity] = useState("");
  const [directoryMembership, setDirectoryMembership] = useState("");
  const [directoryOffset, setDirectoryOffset] = useState(0);

  const countryOptions = useMemo(
    () => [...toGeographyCountryOptions()].sort((a, b) => a.label.localeCompare(b.label)),
    [],
  );

  const reloadPanel = useCallback(async () => {
    const next = await fetchEditorPanel();
    setPanel(next);
    return next;
  }, []);

  useEffect(() => {
    let cancelled = false;

    void Promise.all([reloadPanel(), getMyMemberProfile().catch(() => null)])
      .then(([panelPayload, profile]) => {
        if (cancelled) {
          return;
        }
        setPanel(panelPayload);
        setProfileName(
          profile ? resolveDisplayName(profile) : resolveDisplayName({ displayName: user.displayName }),
        );
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(formatAuthFormError(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reloadPanel, user.displayName]);

  useEffect(() => {
    setInitiatives([]);
    setElections([]);
    setMedia([]);
    setPeople([]);
    setInvites([]);
    setDirectory(null);
    setSectionError(null);
  }, [panel?.editor.capabilities.join("|"), panel?.editor.geographicScope.summary]);

  const hasTool = (id: EditorPanelToolId) => Boolean(panel?.tools.some((tool) => tool.toolId === id));
  const toolMeta = (id: EditorPanelToolId) => panel?.tools.find((tool) => tool.toolId === id);

  const sectionAllowed = useMemo(() => {
    if (!panel) {
      return requestedSection === "overview";
    }
    if (requestedSection === "overview") {
      return true;
    }
    return panel.tools.some((tool) => tool.toolId === requestedSection);
  }, [panel, requestedSection]);

  const activeSection: EditorPanelSectionId = sectionAllowed ? requestedSection : "overview";

  const formatGeography = useCallback(
    (row: {
      geographyLabel?: string;
      countryCode?: string;
      regionCode?: string;
      communityCode?: string;
    }) => {
      const parts = [
        row.countryCode ? resolveCountryName(row.countryCode, row.geographyLabel) : null,
        row.countryCode && row.regionCode
          ? getLocalizedAdminRegionDisplayName(row.countryCode, row.regionCode, locale, row.regionCode)
          : null,
        row.countryCode && row.regionCode && row.communityCode
          ? getCommunityLabel(row.countryCode, row.regionCode, row.communityCode) ?? row.communityCode
          : null,
      ].filter((part): part is string => Boolean(part));
      return parts.length > 0 ? parts.join(" → ") : t("unclassified");
    },
    [locale, resolveCountryName, t],
  );

  const formatStatus = useCallback(
    (status: string) => resolveInitiativeStatusDisplayLabel(status, tExperience) || status,
    [tExperience],
  );

  const localizeLifecycle = useCallback(
    (value: string) => {
      if (value === "active" || value === "ACTIVE") {
        return t("active");
      }
      if (value === "inactive" || value === "INACTIVE" || value === "revoked") {
        return t("inactive");
      }
      return formatStatus(value);
    },
    [formatStatus, t],
  );

  useEffect(() => {
    if (
      !panel ||
      activeSection === "overview" ||
      activeSection === "analytics" ||
      activeSection === "geo-development" ||
      activeSection === "regional-development" ||
      activeSection === "moderation-history"
    ) {
      return;
    }

    let cancelled = false;
    setSectionLoading(true);
    setSectionError(null);

    async function loadSection() {
      try {
        if (activeSection === "initiatives" && hasTool("initiatives")) {
          const result = await fetchEditorInitiatives({
            limit: PAGE_SIZE,
            offset: initiativeOffset,
          });
          if (!cancelled) {
            setInitiatives(result.items);
            setInitiativeTotal(result.total);
            setInitiativeHasMore(result.hasMore);
          }
        }
        if (activeSection === "public-choice" && hasTool("public-choice")) {
          const result = await fetchEditorPublicChoice({
            limit: PAGE_SIZE,
            offset: electionOffset,
          });
          if (!cancelled) {
            setElections(result.items);
            setElectionTotal(result.total);
            setElectionHasMore(result.hasMore);
          }
        }
        if (activeSection === "media-resources" && hasTool("media-resources")) {
          const result = await fetchEditorMediaResources();
          if (!cancelled) {
            setMedia(result.items);
          }
        }
        if (activeSection === "country-people" && hasTool("country-people")) {
          const result = await fetchEditorCountryPeople();
          if (!cancelled) {
            setPeople(result.items);
          }
        }
        if (activeSection === "beta-access" && hasTool("beta-access")) {
          const result = await fetchEditorBetaInvites();
          if (!cancelled) {
            setInvites(result.invites as typeof invites);
          }
        }
        if (activeSection === "directory" && hasTool("directory")) {
          const result = await fetchEditorDirectory({
            search: directorySearch.trim() || undefined,
            regionCode: directoryRegion || undefined,
            communityCode: directoryCommunity || undefined,
            membership:
              directoryMembership === "participant" || directoryMembership === "member"
                ? directoryMembership
                : undefined,
            limit: PAGE_SIZE,
            offset: directoryOffset,
          });
          if (!cancelled) {
            setDirectory(result);
          }
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setSectionError(formatAuthFormError(err));
        }
      } finally {
        if (!cancelled) {
          setSectionLoading(false);
        }
      }
    }

    void loadSection();
    return () => {
      cancelled = true;
    };
  }, [
    panel,
    activeSection,
    initiativeOffset,
    electionOffset,
    directoryOffset,
    directorySearch,
    directoryRegion,
    directoryCommunity,
    directoryMembership,
  ]);

  if (loading) {
    return <p className="hu-body">{t("loading")}</p>;
  }

  if (error || !panel) {
    return (
      <StatusBanner
        title={t("unavailableTitle")}
        message={error ?? t("unavailableMessage")}
      />
    );
  }

  const scope = panel.editor.geographicScope;
  const capabilityLabels = panel.editor.capabilities
    .map((id: EditorCapabilityId) => t(`capabilities.${id}`))
    .join(", ");

  const navItems: Array<{ id: EditorPanelSectionId; label: string; visible: boolean }> = [
    { id: "overview", label: t("nav.overview"), visible: true },
    { id: "analytics", label: t("nav.analytics"), visible: hasTool("analytics") },
    { id: "geo-development", label: t("nav.geoDevelopment"), visible: hasTool("geo-development") },
    { id: "directory", label: t("nav.directory"), visible: hasTool("directory") },
    { id: "initiatives", label: t("nav.initiatives"), visible: hasTool("initiatives") },
    { id: "public-choice", label: t("nav.publicChoice"), visible: hasTool("public-choice") },
    { id: "country-people", label: t("nav.teamPartners"), visible: hasTool("country-people") },
    {
      id: "regional-development",
      label: t("nav.regionalDevelopment"),
      visible: hasTool("regional-development"),
    },
    {
      id: "moderation-history",
      label: t("nav.moderationHistory"),
      visible: hasTool("moderation-history"),
    },
    { id: "media-resources", label: t("nav.mediaResources"), visible: hasTool("media-resources") },
    { id: "beta-access", label: t("nav.betaAccess"), visible: hasTool("beta-access") },
  ];

  async function reloadInitiatives() {
    const result = await fetchEditorInitiatives({ limit: PAGE_SIZE, offset: initiativeOffset });
    setInitiatives(result.items);
    setInitiativeTotal(result.total);
    setInitiativeHasMore(result.hasMore);
  }

  async function reloadElections() {
    const result = await fetchEditorPublicChoice({ limit: PAGE_SIZE, offset: electionOffset });
    setElections(result.items);
    setElectionTotal(result.total);
    setElectionHasMore(result.hasMore);
  }

  return (
    <div className="editor-panel">
      <EditorNotificationWidget
        enabled={panel.editor.capabilities.includes("EDITOR_NOTIFICATIONS_READ")}
      />
      <nav className="editor-panel-navigation" aria-label={t("navAria")}>
        <ul className="editor-panel-navigation__list">
          {navItems
            .filter((item) => item.visible)
            .map((item) => {
              const href =
                item.id === "overview" ? "/workspace/editor" : `/workspace/editor?section=${item.id}`;
              const active = item.id === activeSection;
              return (
                <li key={item.id} className="editor-panel-navigation__item">
                  <Link
                    href={href}
                    className={`editor-panel-navigation__link${active ? " editor-panel-navigation__link--active" : ""}`}
                    aria-current={active ? "page" : undefined}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
        </ul>
      </nav>

      {actionError ? (
        <StatusBanner title={t("actionFailed")} message={actionError} />
      ) : null}
      {sectionError ? (
        <StatusBanner title={t("sectionErrorTitle")} message={sectionError} />
      ) : null}

      {activeSection === "overview" ? (
        <>
          <ProfileSection title={t("title")}>
            <dl className="editor-panel__header" aria-label={t("identityAria")}>
              <div>
                <dt>{t("editor")}</dt>
                <dd>{profileName ?? panel.displayName}</dd>
              </div>
              <div>
                <dt>{t("status")}</dt>
                <dd>
                  <span className="editor-panel__status editor-panel__status--active">
                    {t("active")}
                  </span>
                </dd>
              </div>
              <div>
                <dt>{t("editingArea")}</dt>
                <dd>
                  <strong>{scope.summary}</strong>
                  {scope.detail ? <div className="hu-caption">{scope.detail}</div> : null}
                </dd>
              </div>
              <div>
                <dt>{t("permissions")}</dt>
                <dd>{capabilityLabels}</dd>
              </div>
            </dl>
          </ProfileSection>

          {panel.statistics.length > 0 ? (
            <ProfileSection title={t("statisticsTitle")}>
              <ul className="editor-panel__stats" aria-label={t("statisticsAria")}>
                {panel.statistics.map((stat) => (
                  <li key={stat.toolId}>
                    <span>{t(`statistics.${stat.toolId}`)}</span>
                    <strong>
                      {stat.value === null
                        ? stat.unavailableReason
                          ? t("notScoped")
                          : t("unavailable")
                        : String(stat.value)}
                    </strong>
                  </li>
                ))}
              </ul>
              <p className="hu-caption">{t("statisticsHint")}</p>
            </ProfileSection>
          ) : null}

          <ProfileSection title={t("overviewToolsTitle")}>
            <ul>
              {navItems
                .filter((item) => item.visible && item.id !== "overview")
                .map((item) => (
                  <li key={item.id}>
                    <Link href={`/workspace/editor?section=${item.id}`}>{item.label}</Link>
                  </li>
                ))}
            </ul>
          </ProfileSection>
        </>
      ) : null}

      {activeSection !== "overview" && sectionLoading ? (
        <p className="hu-body">{t("sectionLoading")}</p>
      ) : null}

      {activeSection === "analytics" && hasTool("analytics") ? (
        <EditorAnalyticsSection capabilities={panel.editor.capabilities} />
      ) : null}

      {activeSection === "geo-development" && hasTool("geo-development") ? (
        <EditorGeoDevelopmentSection />
      ) : null}

      {activeSection === "regional-development" && hasTool("regional-development") ? (
        <EditorRegionalDevelopmentSection />
      ) : null}

      {activeSection === "moderation-history" && hasTool("moderation-history") ? (
        <EditorModerationHistorySection />
      ) : null}

      {activeSection === "directory" && hasTool("directory") && !sectionLoading ? (
        <ProfileSection title={t("nav.directory")}>
          <p className="hu-caption">{t("directoryPrivacy")}</p>
          {directory ? (
            <ul className="editor-panel__stats" aria-label={t("directoryCountsAria")}>
              <li>
                <span>{t("visibleDirectoryTotal")}</span>
                <strong>{directory.counts.visibleDirectoryTotal}</strong>
              </li>
              <li>
                <span>{t("visibleParticipants")}</span>
                <strong>{directory.counts.visibleParticipants}</strong>
              </li>
              <li>
                <span>{t("visibleMembers")}</span>
                <strong>{directory.counts.visibleMembers}</strong>
              </li>
              <li>
                <span>{t("countryPopulationParticipants")}</span>
                <strong>{directory.counts.countryPopulationParticipants}</strong>
              </li>
              <li>
                <span>{t("countryPopulationMembers")}</span>
                <strong>{directory.counts.countryPopulationMembers}</strong>
              </li>
            </ul>
          ) : null}
          <div className="editor-panel__filters">
            <label>
              {t("searchDisplayName")}
              <input
                value={directorySearch}
                onChange={(event) => {
                  setDirectoryOffset(0);
                  setDirectorySearch(event.target.value);
                }}
              />
            </label>
            {scope.countryCode ? (
              <RegionSelect
                id="editor-directory-region"
                countryCode={scope.countryCode}
                value={directoryRegion}
                onChange={(next) => {
                  setDirectoryOffset(0);
                  setDirectoryRegion(next);
                  setDirectoryCommunity("");
                }}
                includeOther={false}
                label={t("regionFilter")}
              />
            ) : null}
            {scope.countryCode && directoryRegion ? (
              <CitySelect
                id="editor-directory-community"
                countryCode={scope.countryCode}
                regionCode={directoryRegion}
                value={directoryCommunity}
                onChange={(next) => {
                  setDirectoryOffset(0);
                  setDirectoryCommunity(next);
                }}
                includeOther={false}
                label={t("communityFilter")}
              />
            ) : null}
            <label>
              {t("membershipFilter")}
              <select
                value={directoryMembership}
                onChange={(event) => {
                  setDirectoryOffset(0);
                  setDirectoryMembership(event.target.value);
                }}
              >
                <option value="">{t("membershipAll")}</option>
                <option value="participant">{t("participant")}</option>
                <option value="member">{t("member")}</option>
              </select>
            </label>
          </div>
          <EditorScopedTable
            empty={t("directoryEmpty")}
            headers={[
              t("displayName"),
              t("publicProfile"),
              t("geography"),
              t("designation"),
            ]}
            rows={(directory?.items ?? []).map((row: EditorDirectoryEntry) => [
              row.displayName,
              row.publicProfileHref ? (
                <Link className="admin-panel__link" href={row.publicProfileHref}>
                  {t("viewProfile")}
                </Link>
              ) : (
                t("profileUnavailable")
              ),
              formatGeography(row),
              row.membershipDesignation === "member" ? t("member") : t("participant"),
            ])}
          />
          <EditorPager
            offset={directoryOffset}
            total={directory?.total ?? 0}
            hasMore={directory?.hasMore ?? false}
            pageSize={PAGE_SIZE}
            previousLabel={t("previous")}
            nextLabel={t("next")}
            summary={t("pageSummary", {
              from: (directory?.total ?? 0) === 0 ? 0 : directoryOffset + 1,
              to: directoryOffset + (directory?.items.length ?? 0),
              total: directory?.total ?? 0,
            })}
            onPrevious={() => setDirectoryOffset(Math.max(0, directoryOffset - PAGE_SIZE))}
            onNext={() => setDirectoryOffset(directoryOffset + PAGE_SIZE)}
          />
        </ProfileSection>
      ) : null}

      {activeSection === "initiatives" && hasTool("initiatives") && !sectionLoading ? (
        <ProfileSection title={t("nav.initiatives")}>
          {editingInitiative ? (
            <EditorInitiativeEditPanel
              initiativeId={editingInitiative.initiativeId}
              initial={editingInitiative}
              onClose={() => setEditingInitiative(null)}
              onSaved={async () => {
                await reloadInitiatives();
                await reloadPanel();
              }}
            />
          ) : (
            <>
              <EditorScopedTable
                empty={t("initiativesEmpty")}
                headers={[t("initiative"), t("geography"), t("status"), t("actions")]}
                rows={initiatives.map((row) => [
                  row.title,
                  formatGeography(row),
                  row.blockLabel ?? formatStatus(row.status),
                  <div key={row.initiativeId} className="editor-panel__actions">
                    <Link className="admin-panel__link" href={row.publicHref}>
                      {t("view")}
                    </Link>
                    {toolMeta("initiatives")?.mutationSupported &&
                    !row.administrativelyBlocked ? (
                      <Button
                        variant="tertiary"
                        onClick={() => {
                          setActionError(null);
                          void fetchEditorInitiative(row.initiativeId)
                            .then((initiative) => setEditingInitiative(initiative))
                            .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                        }}
                      >
                        {t("edit")}
                      </Button>
                    ) : null}
                    {toolMeta("initiatives")?.moderationSupported ? (
                      row.blockAuthority === "ADMIN" ? (
                        <span className="hu-caption">{t("blockedByAdministrator")}</span>
                      ) : row.administrativelyBlocked ? (
                        <Button
                          variant="tertiary"
                          onClick={() => {
                            setActionError(null);
                            void unblockEditorInitiative(row.initiativeId)
                              .then(async () => {
                                await reloadInitiatives();
                                await reloadPanel();
                              })
                              .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                          }}
                        >
                          {t("unblock")}
                        </Button>
                      ) : (
                        <Button
                          variant="tertiary"
                          onClick={() => {
                            setActionError(null);
                            void blockEditorInitiative(row.initiativeId)
                              .then(async () => {
                                await reloadInitiatives();
                                await reloadPanel();
                              })
                              .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                          }}
                        >
                          {t("block")}
                        </Button>
                      )
                    ) : null}
                  </div>,
                ])}
              />
              <EditorPager
                offset={initiativeOffset}
                total={initiativeTotal}
                hasMore={initiativeHasMore}
                pageSize={PAGE_SIZE}
                previousLabel={t("previous")}
                nextLabel={t("next")}
                summary={t("pageSummary", {
                  from: initiativeTotal === 0 ? 0 : initiativeOffset + 1,
                  to: initiativeOffset + initiatives.length,
                  total: initiativeTotal,
                })}
                onPrevious={() => setInitiativeOffset(Math.max(0, initiativeOffset - PAGE_SIZE))}
                onNext={() => setInitiativeOffset(initiativeOffset + PAGE_SIZE)}
              />
            </>
          )}
        </ProfileSection>
      ) : null}

      {activeSection === "public-choice" && hasTool("public-choice") && !sectionLoading ? (
        <ProfileSection title={t("nav.publicChoice")}>
          <p className="hu-caption">{t("publicChoiceHint")}</p>
          {editingInitiative &&
          editingInitiative.lifecycleProfile === "PUBLIC_CHOICE" &&
          !hasTool("initiatives") ? (
            <EditorInitiativeEditPanel
              initiativeId={editingInitiative.initiativeId}
              initial={editingInitiative}
              onClose={() => setEditingInitiative(null)}
              onSaved={async () => {
                await reloadElections();
                await reloadPanel();
              }}
            />
          ) : null}
          {pcDetailId ? (
            <div className="editor-panel__edit">
              <div className="editor-panel__actions">
                <strong>{pcElectionTitle}</strong>
                <Button
                  type="button"
                  variant="tertiary"
                  onClick={() => {
                    setPcDetailId(null);
                    setEditingCandidateId(null);
                  }}
                >
                  {t("backToElections")}
                </Button>
              </div>
              <EditorScopedTable
                empty={t("candidatesEmpty")}
                headers={[
                  t("name"),
                  tExperience("collaboration.vote.campaignPage"),
                  t("blocked"),
                  t("actions"),
                ]}
                rows={pcCandidates.map((candidate) => {
                  const isEditing = editingCandidateId === candidate.candidateId;
                  if (isEditing) {
                    return [
                      <input
                        key="name"
                        value={editCandidateName}
                        onChange={(event) => setEditCandidateName(event.target.value)}
                      />,
                      <div key="fields" className="editor-panel__invite">
                        <input
                          aria-label={tExperience("publicChoice.candidateSubmit.informationPageUrlLabel")}
                          placeholder={tExperience("publicChoice.candidateSubmit.informationPageUrlLabel")}
                          inputMode="url"
                          value={editCandidateCampaign}
                          onChange={(event) => setEditCandidateCampaign(event.target.value)}
                        />
                        <input
                          placeholder={t("photoUrl")}
                          value={editCandidatePhoto}
                          onChange={(event) => setEditCandidatePhoto(event.target.value)}
                        />
                      </div>,
                      candidate.isBlocked ? t("yes") : t("no"),
                      <div key="actions" className="editor-panel__actions">
                        <Button
                          variant="primary"
                          onClick={() => {
                            setActionError(null);
                            void updateEditorPublicChoiceCandidate(pcDetailId, candidate.candidateId, {
                              name: editCandidateName.trim(),
                              campaignPageUrl: editCandidateCampaign.trim() || null,
                              photoUrl: editCandidatePhoto.trim() || null,
                            })
                              .then(async () => {
                                const detail = await fetchEditorPublicChoiceCandidates(pcDetailId);
                                setPcCandidates(detail.candidates);
                                setEditingCandidateId(null);
                              })
                              .catch((err: unknown) =>
                                setActionError(
                                  isInvalidPublicChoiceInformationPageUrlError(err)
                                    ? tExperience("publicChoice.candidateSubmit.invalidInformationPageUrl")
                                    : formatAuthFormError(err),
                                ),
                              );
                          }}
                        >
                          {t("save")}
                        </Button>
                        <Button
                          variant="tertiary"
                          onClick={() => setEditingCandidateId(null)}
                        >
                          {t("cancel")}
                        </Button>
                      </div>,
                    ];
                  }
                  return [
                    candidate.name,
                    candidate.campaignPageUrl ?? "—",
                    candidate.blockLabel ?? (candidate.isBlocked ? t("blocked") : t("no")),
                    <div key={candidate.candidateId} className="editor-panel__actions">
                      {toolMeta("public-choice")?.mutationSupported &&
                      !candidate.isBlocked ? (
                        <Button
                          variant="tertiary"
                          onClick={() => {
                            setEditingCandidateId(candidate.candidateId);
                            setEditCandidateName(candidate.name);
                            setEditCandidateCampaign(candidate.campaignPageUrl ?? "");
                            setEditCandidatePhoto(candidate.photoUrl ?? "");
                          }}
                        >
                          {t("edit")}
                        </Button>
                      ) : null}
                      {toolMeta("public-choice")?.moderationSupported ? (
                        candidate.blockAuthority === "ADMIN" ? (
                          <span className="hu-caption">{t("blockedByAdministrator")}</span>
                        ) : candidate.isBlocked ? (
                          <Button
                            variant="tertiary"
                            onClick={() => {
                              setActionError(null);
                              void unblockEditorPublicChoiceCandidate(
                                pcDetailId,
                                candidate.candidateId,
                              )
                                .then(async () => {
                                  const detail =
                                    await fetchEditorPublicChoiceCandidates(pcDetailId);
                                  setPcCandidates(detail.candidates);
                                })
                                .catch((err: unknown) =>
                                  setActionError(formatAuthFormError(err)),
                                );
                            }}
                          >
                            {t("unblock")}
                          </Button>
                        ) : (
                          <Button
                            variant="tertiary"
                            onClick={() => {
                              setActionError(null);
                              void blockEditorPublicChoiceCandidate(
                                pcDetailId,
                                candidate.candidateId,
                              )
                                .then(async () => {
                                  const detail =
                                    await fetchEditorPublicChoiceCandidates(pcDetailId);
                                  setPcCandidates(detail.candidates);
                                })
                                .catch((err: unknown) =>
                                  setActionError(formatAuthFormError(err)),
                                );
                            }}
                          >
                            {t("block")}
                          </Button>
                        )
                      ) : candidate.isBlocked ? (
                        <span className="hu-caption">
                          {candidate.blockLabel ?? t("blocked")}
                        </span>
                      ) : null}
                    </div>,
                  ];
                })}
              />
            </div>
          ) : (
            <>
              <EditorScopedTable
                empty={t("electionsEmpty")}
                headers={[t("election"), t("geography"), t("candidates"), t("status"), t("actions")]}
                rows={elections.map((row) => [
                  row.electionTitle,
                  formatGeography(row),
                  String(row.candidateCount),
                  row.blockLabel ?? formatStatus(row.votingStatus),
                  <div key={row.initiativeId} className="editor-panel__actions">
                    <Link className="admin-panel__link" href={row.publicHref}>
                      {t("view")}
                    </Link>
                    {toolMeta("public-choice")?.mutationSupported &&
                    !row.administrativelyBlocked ? (
                      <Button
                        variant="tertiary"
                        onClick={() => {
                          setActionError(null);
                          void fetchEditorInitiative(row.initiativeId)
                            .then((initiative) => setEditingInitiative(initiative))
                            .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                        }}
                      >
                        {t("editElection")}
                      </Button>
                    ) : null}
                    <Button
                      variant="tertiary"
                      onClick={() => {
                        setActionError(null);
                        void fetchEditorPublicChoiceCandidates(row.initiativeId)
                          .then((detail) => {
                            setPcDetailId(detail.initiativeId);
                            setPcElectionTitle(detail.electionTitle);
                            setPcCandidates(detail.candidates);
                          })
                          .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                      }}
                    >
                      {t("candidates")}
                    </Button>
                    {toolMeta("public-choice")?.moderationSupported ? (
                      row.blockAuthority === "ADMIN" ? (
                        <span className="hu-caption">{t("blockedByAdministrator")}</span>
                      ) : row.administrativelyBlocked ? (
                        <Button
                          variant="tertiary"
                          onClick={() => {
                            setActionError(null);
                            void unblockEditorInitiative(row.initiativeId)
                              .then(async () => {
                                await reloadElections();
                                await reloadPanel();
                              })
                              .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                          }}
                        >
                          {t("unblock")}
                        </Button>
                      ) : (
                        <Button
                          variant="tertiary"
                          onClick={() => {
                            setActionError(null);
                            void blockEditorInitiative(row.initiativeId)
                              .then(async () => {
                                await reloadElections();
                                await reloadPanel();
                              })
                              .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                          }}
                        >
                          {t("block")}
                        </Button>
                      )
                    ) : null}
                  </div>,
                ])}
              />
              <EditorPager
                offset={electionOffset}
                total={electionTotal}
                hasMore={electionHasMore}
                pageSize={PAGE_SIZE}
                previousLabel={t("previous")}
                nextLabel={t("next")}
                summary={t("pageSummary", {
                  from: electionTotal === 0 ? 0 : electionOffset + 1,
                  to: electionOffset + elections.length,
                  total: electionTotal,
                })}
                onPrevious={() => setElectionOffset(Math.max(0, electionOffset - PAGE_SIZE))}
                onNext={() => setElectionOffset(electionOffset + PAGE_SIZE)}
              />
            </>
          )}
        </ProfileSection>
      ) : null}

      {activeSection === "media-resources" && hasTool("media-resources") && !sectionLoading ? (
        <ProfileSection title={t("nav.mediaResources")}>
          {toolMeta("media-resources")?.mutationSupported === false ? (
            <p className="hu-caption">{t("mediaRegionCityUnavailable")}</p>
          ) : (
            <>
              <div className="editor-panel__actions">
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setMediaEditingId(null);
                    setMediaForm(emptyMediaForm());
                    setMediaFormOpen(true);
                  }}
                >
                  {t("addMedia")}
                </Button>
              </div>
              {mediaFormOpen ? (
                <form
                  className="editor-panel__invite"
                  onSubmit={(event) => {
                    event.preventDefault();
                    setActionError(null);
                    const payload: EditorMediaResourceWriteInput = {
                      ...mediaForm,
                      countryCode: mediaForm.scopeType === "WORLD" ? null : mediaForm.countryCode,
                    };
                    void (mediaEditingId
                      ? updateEditorMediaResource(mediaEditingId, {
                          scopeType: payload.scopeType,
                          countryCode: payload.countryCode,
                          name: payload.name,
                          logoLabel: payload.logoLabel,
                          logoUrl: payload.logoUrl,
                          websiteUrl: payload.websiteUrl,
                          rssUrl: payload.rssUrl,
                          description: payload.description,
                          active: payload.active,
                          sortOrder: payload.sortOrder,
                        })
                      : createEditorMediaResource(payload)
                    )
                      .then(async () => {
                        setMediaFormOpen(false);
                        setMediaEditingId(null);
                        const result = await fetchEditorMediaResources();
                        setMedia(result.items);
                        await reloadPanel();
                      })
                      .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                  }}
                >
                  <h3>{mediaEditingId ? t("editMedia") : t("addMedia")}</h3>
                  <label>
                    {t("type")}
                    <select
                      value={mediaForm.resourceType}
                      disabled={Boolean(mediaEditingId)}
                      onChange={(event) =>
                        setMediaForm((current) => ({
                          ...current,
                          resourceType: event.target.value as MediaResourceType,
                        }))
                      }
                    >
                      <option value="TRUSTED_MEDIA">{t("trustedMedia")}</option>
                      <option value="NEWS_SOURCE">{t("newsSource")}</option>
                      <option value="FACT_CHECKING">{t("factChecking")}</option>
                      <option value="PROPAGANDA_ANALYSIS">{t("propagandaAnalysis")}</option>
                    </select>
                  </label>
                  <label>
                    {t("scope")}
                    <select
                      value={mediaForm.scopeType}
                      onChange={(event) => {
                        const scopeType = event.target.value as MediaResourceScopeType;
                        setMediaForm((current) => ({
                          ...current,
                          scopeType,
                          countryCode: scopeType === "WORLD" ? null : current.countryCode,
                        }));
                      }}
                    >
                      <option value="WORLD">{t("world")}</option>
                      <option value="COUNTRY">{t("country")}</option>
                    </select>
                  </label>
                  {mediaForm.scopeType === "COUNTRY" ? (
                    <label>
                      {t("country")}
                      <select
                        value={mediaForm.countryCode ?? ""}
                        onChange={(event) =>
                          setMediaForm((current) => ({
                            ...current,
                            countryCode: event.target.value || null,
                          }))
                        }
                        required
                      >
                        <option value="">{t("selectCountry")}</option>
                        {countryOptions.map((country) => (
                          <option key={country.code} value={country.code}>
                            {resolveCountryName(country.code, country.label)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label>
                    {t("name")}
                    <input
                      value={mediaForm.name}
                      onChange={(event) =>
                        setMediaForm((current) => ({ ...current, name: event.target.value }))
                      }
                      required
                    />
                  </label>
                  <label>
                    {t("logoLabel")}
                    <input
                      value={mediaForm.logoLabel}
                      onChange={(event) =>
                        setMediaForm((current) => ({ ...current, logoLabel: event.target.value }))
                      }
                      required
                    />
                  </label>
                  <label>
                    {t("websiteUrl")}
                    <input
                      value={mediaForm.websiteUrl}
                      onChange={(event) =>
                        setMediaForm((current) => ({ ...current, websiteUrl: event.target.value }))
                      }
                      required
                    />
                  </label>
                  <label>
                    {t("logoUrl")}
                    <input
                      value={mediaForm.logoUrl ?? ""}
                      onChange={(event) =>
                        setMediaForm((current) => ({
                          ...current,
                          logoUrl: event.target.value || null,
                        }))
                      }
                    />
                  </label>
                  <div className="editor-panel__actions">
                    <Button type="submit" variant="primary">
                      {mediaEditingId ? t("save") : t("create")}
                    </Button>
                    <Button
                      type="button"
                      variant="tertiary"
                      onClick={() => {
                        setMediaFormOpen(false);
                        setMediaEditingId(null);
                      }}
                    >
                      {t("cancel")}
                    </Button>
                  </div>
                </form>
              ) : null}
              <EditorScopedTable
                empty={t("mediaEmpty")}
                headers={[t("name"), t("scope"), t("status"), t("actions")]}
                rows={media.map((row) => [
                  row.name,
                  row.scopeType === "WORLD"
                    ? t("world")
                    : `${t("country")} ${row.countryCode ? resolveCountryName(row.countryCode, row.countryCode) : ""}`,
                  row.active ? t("active") : t("inactive"),
                  <div key={row.id} className="editor-panel__actions">
                    <Button
                      variant="tertiary"
                      onClick={() => {
                        setMediaEditingId(row.id);
                        setMediaForm({
                          resourceType: row.resourceType,
                          scopeType: row.scopeType,
                          countryCode: row.countryCode ?? null,
                          name: row.name,
                          logoLabel: row.logoLabel,
                          logoUrl: row.logoUrl ?? null,
                          websiteUrl: row.websiteUrl,
                          rssUrl: row.rssUrl ?? null,
                          description: row.description ?? null,
                          active: row.active,
                          sortOrder: row.sortOrder,
                        });
                        setMediaFormOpen(true);
                      }}
                    >
                      {t("edit")}
                    </Button>
                    <Button
                      variant="tertiary"
                      onClick={() => {
                        setActionError(null);
                        void (row.active
                          ? deactivateEditorMediaResource(row.id)
                          : activateEditorMediaResource(row.id)
                        )
                          .then(async () => {
                            const result = await fetchEditorMediaResources();
                            setMedia(result.items);
                            await reloadPanel();
                          })
                          .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                      }}
                    >
                      {row.active ? t("deactivate") : t("activate")}
                    </Button>
                  </div>,
                ])}
              />
            </>
          )}
        </ProfileSection>
      ) : null}

      {activeSection === "country-people" && hasTool("country-people") && !sectionLoading ? (
        <ProfileSection title={t("nav.teamPartners")}>
          {toolMeta("country-people")?.mutationSupported === false ? (
            <p className="hu-caption">{t("peopleRegionCityUnavailable")}</p>
          ) : (
            <>
              <div className="editor-panel__actions">
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setPeopleEditingId(null);
                    setPeopleForm(
                      emptyPeopleForm(
                        scope.level === "COUNTRY" && scope.countryCode
                          ? scope.countryCode
                          : "CA",
                      ),
                    );
                    setPeopleFormOpen(true);
                  }}
                >
                  {t("addEntry")}
                </Button>
              </div>
              {peopleFormOpen ? (
                <form
                  className="editor-panel__invite"
                  onSubmit={(event) => {
                    event.preventDefault();
                    setActionError(null);
                    void (peopleEditingId
                      ? updateEditorCountryPerson(peopleEditingId, peopleForm)
                      : createEditorCountryPerson(peopleForm)
                    )
                      .then(async () => {
                        setPeopleFormOpen(false);
                        setPeopleEditingId(null);
                        const result = await fetchEditorCountryPeople();
                        setPeople(result.items);
                        await reloadPanel();
                      })
                      .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                  }}
                >
                  <h3>{peopleEditingId ? t("editEntry") : t("addEntry")}</h3>
                  <label>
                    {t("country")}
                    <select
                      value={peopleForm.countryCode}
                      onChange={(event) =>
                        setPeopleForm((current) => ({
                          ...current,
                          countryCode: event.target.value,
                        }))
                      }
                    >
                      {countryOptions.map((country) => (
                        <option key={country.code} value={country.code}>
                          {resolveCountryName(country.code, country.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t("type")}
                    <select
                      value={peopleForm.entryType}
                      disabled={Boolean(peopleEditingId)}
                      onChange={(event) =>
                        setPeopleForm((current) => ({
                          ...current,
                          entryType: event.target.value as CountryAffiliationEntryType,
                        }))
                      }
                    >
                      <option value="TEAM_MEMBER">{t("teamMember")}</option>
                      <option value="PARTNER">{t("partner")}</option>
                    </select>
                  </label>
                  <label>
                    {t("name")}
                    <input
                      value={peopleForm.name}
                      onChange={(event) =>
                        setPeopleForm((current) => ({ ...current, name: event.target.value }))
                      }
                      required
                    />
                  </label>
                  <label>
                    {t("roleOrPosition")}
                    <input
                      value={peopleForm.roleOrPosition ?? ""}
                      onChange={(event) =>
                        setPeopleForm((current) => ({
                          ...current,
                          roleOrPosition: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <label>
                    {t("websiteUrl")}
                    <input
                      value={peopleForm.websiteUrl ?? ""}
                      onChange={(event) =>
                        setPeopleForm((current) => ({
                          ...current,
                          websiteUrl: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <div className="editor-panel__actions">
                    <Button type="submit" variant="primary">
                      {peopleEditingId ? t("save") : t("create")}
                    </Button>
                    <Button
                      type="button"
                      variant="tertiary"
                      onClick={() => {
                        setPeopleFormOpen(false);
                        setPeopleEditingId(null);
                      }}
                    >
                      {t("cancel")}
                    </Button>
                  </div>
                </form>
              ) : null}
              <EditorScopedTable
                empty={t("peopleEmpty")}
                headers={[t("name"), t("country"), t("type"), t("status"), t("actions")]}
                rows={people.map((row) => [
                  row.name,
                  resolveCountryName(row.countryCode, row.countryCode),
                  row.entryType === "PARTNER" ? t("partner") : t("teamMember"),
                  row.active ? t("active") : t("inactive"),
                  <div key={row.entryId} className="editor-panel__actions">
                    <Button
                      variant="tertiary"
                      onClick={() => {
                        setPeopleEditingId(row.entryId);
                        setPeopleForm({
                          countryCode: row.countryCode,
                          entryType: row.entryType,
                          name: row.name,
                          roleOrPosition: row.roleOrPosition ?? "",
                          imageUrl: row.imageUrl ?? null,
                          email: row.email ?? "",
                          websiteUrl: row.websiteUrl ?? "",
                          sortOrder: row.sortOrder,
                          active: row.active,
                        });
                        setPeopleFormOpen(true);
                      }}
                    >
                      {t("edit")}
                    </Button>
                    <Button
                      variant="tertiary"
                      onClick={() => {
                        setActionError(null);
                        void (row.active
                          ? deactivateEditorCountryPerson(row.entryId)
                          : activateEditorCountryPerson(row.entryId)
                        )
                          .then(async () => {
                            const result = await fetchEditorCountryPeople();
                            setPeople(result.items);
                            await reloadPanel();
                          })
                          .catch((err: unknown) => setActionError(formatAuthFormError(err)));
                      }}
                    >
                      {row.active ? t("deactivate") : t("activate")}
                    </Button>
                  </div>,
                ])}
              />
            </>
          )}
        </ProfileSection>
      ) : null}

      {activeSection === "beta-access" && hasTool("beta-access") && !sectionLoading ? (
        <ProfileSection title={t("nav.betaAccess")}>
          <form
            className="editor-panel__invite"
            onSubmit={(event) => {
              event.preventDefault();
              setActionError(null);
              void createEditorBetaInvite(inviteEmail)
                .then(async () => {
                  setInviteEmail("");
                  const result = await fetchEditorBetaInvites();
                  setInvites(result.invites as typeof invites);
                })
                .catch((err: unknown) => setActionError(formatAuthFormError(err)));
            }}
          >
            <label htmlFor="editor-beta-email">{t("inviteEmail")}</label>
            <input
              id="editor-beta-email"
              type="email"
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              required
            />
            <Button type="submit" variant="primary">
              {t("createInvite")}
            </Button>
          </form>
          <EditorScopedTable
            empty={t("invitesEmpty")}
            headers={[t("email"), t("status")]}
            rows={invites.map((row) => [row.email, localizeLifecycle(row.status)])}
          />
        </ProfileSection>
      ) : null}
    </div>
  );
}

function EditorPager(props: {
  offset: number;
  total: number;
  hasMore: boolean;
  pageSize: number;
  previousLabel: string;
  nextLabel: string;
  summary: string;
  onPrevious: () => void;
  onNext: () => void;
}) {
  if (props.total <= props.pageSize && props.offset === 0) {
    return null;
  }
  return (
    <div className="editor-panel__pager">
      <span className="hu-caption">{props.summary}</span>
      <Button
        type="button"
        variant="tertiary"
        disabled={props.offset <= 0}
        onClick={props.onPrevious}
      >
        {props.previousLabel}
      </Button>
      <Button
        type="button"
        variant="tertiary"
        disabled={!props.hasMore}
        onClick={props.onNext}
      >
        {props.nextLabel}
      </Button>
    </div>
  );
}

function EditorScopedTable(props: {
  headers: string[];
  rows: Array<Array<ReactNode>>;
  empty: string;
}) {
  return (
    <div className="editor-panel__table-wrap">
      <table className="editor-panel__table">
        <thead>
          <tr>
            {props.headers.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.length === 0 ? (
            <tr>
              <td colSpan={props.headers.length}>{props.empty}</td>
            </tr>
          ) : (
            props.rows.map((cells, index) => (
              <tr key={index}>
                {cells.map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
