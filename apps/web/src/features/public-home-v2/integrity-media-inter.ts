import { Inter } from "next/font/google";

/**
 * HU-IM-PROMO-01B — Integrity Media brand lockup font only (scoped via CSS variable).
 * Self-hosted by Next.js build — no runtime stylesheet requests to Google.
 * Does not change global Humanity Union typography.
 */
export const integrityMediaInter = Inter({
  subsets: ["latin", "cyrillic"],
  display: "swap",
  variable: "--im-promo-font-inter",
});
