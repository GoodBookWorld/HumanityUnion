import type {
  InitiativeDescription,
  InitiativeId,
  InitiativeMetadata,
  InitiativeStatus,
  InitiativeTitle,
} from "./initiative.js";
import type { InitiativeLifecycleProfile } from "./initiative-lifecycle-profile.js";
import type { InitiativeNewsSourceReference } from "./public-news-article.js";
import type { PublicSocialImage } from "./public-social-image.js";

export interface PublicInitiativeProjection {
  initiativeId: InitiativeId;
  title: InitiativeTitle;
  description: InitiativeDescription;
  status: InitiativeStatus;
  metadata: InitiativeMetadata;
  lifecycleProfile?: InitiativeLifecycleProfile;
  /** Prepared from the current public cover, omitted until ready or when unusable. */
  socialImage?: PublicSocialImage;
  stewardDisplayName: string;
  /** Public-safe steward avatar when an active profile exposes one. */
  stewardAvatarUrl?: string;
  /** UX Evolution Pack 02.4 — present only for an active, publicly visible steward profile. */
  stewardProfileUrl?: string;
  createdAt: string;
  currentVersion: number;
  sourceReferences?: InitiativeNewsSourceReference[];
  /**
   * Fix 08C — safe public moderation flag. True only when admin-blocked.
   * Never exposes admin identity or reason.
   */
  isAdministrativelyBlocked?: boolean;
}
