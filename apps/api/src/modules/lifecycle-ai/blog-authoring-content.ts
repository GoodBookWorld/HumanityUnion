/**
 * HU-AI-05B / HU-AI-08A — content-derived Blog suggestions.
 * The deterministic fallback uses complete source sentences. It does not
 * imitate semantic SEO analysis, invent tags, or present a generic template.
 */
import { normalizeSuggestedBlogTags } from "../blog/blog-tags.js";

export const BLOG_SEO_TITLE_TARGET = 60;
export const BLOG_SEO_TITLE_MAX = 70;
export const BLOG_SEO_DESCRIPTION_TARGET = 160;
export const BLOG_SEO_DESCRIPTION_MAX = 320;
export const BLOG_TITLE_MAX = 160;
export const BLOG_TAG_MAX = 40;
export const BLOG_TAG_COUNT_MAX = 12;

const EMPTY_MARKERS = new Set(["(none)", "(untitled)", "(empty)"]);
const LIMITED_SECTIONS = new Set([
  "title",
  "seoTitle",
  "seoDescription",
  "socialTitle",
  "socialDescription",
  "keywords",
]);

const BLOG_SEO_FIELDS = new Set([
  "seoTitle",
  "seoDescription",
  "keywords",
  "socialTitle",
  "socialDescription",
]);

const LIMITATION =
  "Not enough publication text is available for this suggestion. Add a title, summary, or article body, then ask again.";

const TAG_LIMITATION =
  "Reliable tags need editorial judgment. This fallback will not invent topics or extract ordinary words from the draft.";

const GENERIC_DESCRIPTION =
  /^(discover more about|learn how to make a difference|explore this interesting article)\b/i;

export interface BlogAuthoringExcerpt {
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly language: string;
}

export function readBlogAuthoringExcerpt(excerpt: string): BlogAuthoringExcerpt {
  return {
    title: meaningful(readLabeledField(excerpt, "title")),
    summary: meaningful(readLabeledField(excerpt, "excerpt")),
    body: meaningful(readContent(excerpt)),
    language: meaningful(readLabeledField(excerpt, "originalLanguage")),
  };
}

export function clipPlainText(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (max <= 0 || clean.length === 0) {
    return "";
  }
  if (clean.length <= max) {
    return clean;
  }
  const sliced = clean.slice(0, max);
  const boundary = sliced.lastIndexOf(" ");
  if (boundary >= Math.floor(max * 0.6)) {
    return sliced.slice(0, boundary).trimEnd();
  }
  return sliced.trimEnd();
}

export function authorizedBlogSeoField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const field = value.trim();
  return BLOG_SEO_FIELDS.has(field) ? field : null;
}

function fieldsAllowedForSeoRequest(requested: string): ReadonlySet<string> {
  if (requested === "socialTitle") return new Set(["socialTitle", "socialDescription"]);
  return new Set([requested]);
}

function isNonApplicableBlogSuggestion(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return true;
  if (clean === LIMITATION || clean === TAG_LIMITATION) return true;
  if (/^(editorial observation only|structural observation only)\b/i.test(clean)) return true;
  if (/^(i can't|i cannot|i won't|i will not)\b/i.test(clean)) return true;
  if (/^section:\s*\S+/im.test(text)) return true;
  return false;
}

/**
 * Bind a Blog SEO suggestion to the server-validated field.
 * Plain text does not need a model Section marker. A model field id is kept
 * only when it is the requested field, or the social description that the
 * social-title operation already returns beside its title.
 */
export function assignBlogAuthoringSuggestions<T extends {
  targetSectionId: string | null;
  suggestedText: string;
}>(input: {
  readonly requestedSectionId: unknown;
  readonly suggestions: readonly T[];
}): T[] {
  const requested = authorizedBlogSeoField(input.requestedSectionId);
  if (!requested) {
    return input.suggestions
      .map((suggestion) => ({
        ...suggestion,
        suggestedText: clampBlogAuthoringField(suggestion.targetSectionId, suggestion.suggestedText),
      }))
      .filter((suggestion) => suggestion.suggestedText.trim().length > 0);
  }

  const allowed = fieldsAllowedForSeoRequest(requested);
  const assigned: T[] = [];
  for (const suggestion of input.suggestions) {
    const modelField = suggestion.targetSectionId?.trim() || null;
    let field: string | null = null;
    if (modelField && allowed.has(modelField)) {
      field = modelField;
    } else if (!modelField && !isNonApplicableBlogSuggestion(suggestion.suggestedText)) {
      field = requested;
    } else if (modelField === "clarity" || modelField === "structure") {
      field = null;
    } else if (modelField) {
      continue;
    }

    const normalized = clampBlogAuthoringField(field, suggestion.suggestedText);
    if (!normalized.trim()) continue;
    if (field && isNonApplicableBlogSuggestion(normalized)) field = null;
    assigned.push({
      ...suggestion,
      targetSectionId: field,
      suggestedText: normalized,
    });
  }
  return assigned;
}

export function clampBlogAuthoringField(sectionId: string | null | undefined, text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!sectionId || !LIMITED_SECTIONS.has(sectionId)) {
    return text.trim();
  }
  if (sectionId === "keywords") {
    return clampKeywords(clean);
  }
  if (
    (sectionId === "seoDescription" || sectionId === "socialDescription") &&
    GENERIC_DESCRIPTION.test(clean) &&
    clean.length < 90
  ) {
    return LIMITATION;
  }
  if (sectionId === "seoTitle" || sectionId === "socialTitle") {
    const withoutBrandSuffix = clean.replace(/\s*[|–—-]\s*humanity union\s*$/i, "").trim();
    if (withoutBrandSuffix && withoutBrandSuffix.length < clean.length) {
      return clipPlainText(withoutBrandSuffix, BLOG_SEO_TITLE_MAX);
    }
  }
  const max =
    sectionId === "seoDescription" || sectionId === "socialDescription"
      ? BLOG_SEO_DESCRIPTION_MAX
      : sectionId === "title"
        ? BLOG_TITLE_MAX
        : BLOG_SEO_TITLE_MAX;
  return clipPlainText(clean, max);
}

export function buildBlogAuthoringDeterministicContent(input: {
  readonly excerpt: string;
  readonly sectionId: string;
}): string {
  const draft = readBlogAuthoringExcerpt(input.excerpt);
  const subject = draft.body || draft.summary || draft.title;
  if (!subject && input.sectionId !== "assistant") {
    return ["Section: assistant", LIMITATION].join("\n");
  }

  switch (input.sectionId) {
    case "title":
      return section("title", clipPlainText(draft.title || firstSentence(subject), BLOG_TITLE_MAX));
    case "content":
      return section("content", representativeText(draft.body || draft.summary, 2500));
    case "clarity":
      return section("clarity", editorialNote(draft, "clarity"));
    case "structure":
      return section("structure", editorialNote(draft, "structure"));
    case "seoTitle":
      return section("seoTitle", seoTitleFrom(draft));
    case "seoDescription":
      return section("seoDescription", seoDescriptionFrom(draft));
    case "keywords":
      return subject
        ? ["Section: assistant", TAG_LIMITATION].join("\n")
        : ["Section: assistant", LIMITATION].join("\n");
    case "socialTitle":
      return [
        section("socialTitle", seoTitleFrom(draft)),
        section("socialDescription", socialDescriptionFrom(draft)),
      ].join("\n");
    case "socialDescription":
      return section("socialDescription", socialDescriptionFrom(draft));
    default:
      return ["Section: assistant", LIMITATION].join("\n");
  }
}

export function inferBlogSectionFromInstructions(instructions?: string): string {
  const text = instructions?.toLowerCase() ?? "";
  if (/seo title|search title/.test(text)) return "seoTitle";
  if (/meta description|seo description/.test(text)) return "seoDescription";
  if (/social title/.test(text)) return "socialTitle";
  if (/social (description|preview|card)/.test(text)) return "socialDescription";
  if (/keyword|topic/.test(text)) return "keywords";
  if (/structure|outline|heading/.test(text)) return "structure";
  if (/clarity|readability/.test(text)) return "clarity";
  if (/correct|wording|rewrite|grammar|article content|body/.test(text)) return "content";
  if (/title/.test(text)) return "title";
  return "assistant";
}

function section(id: string, text: string): string {
  const limited = clampBlogAuthoringField(id, text);
  if (!limited) {
    return ["Section: assistant", LIMITATION].join("\n");
  }
  return [`Section: ${id}`, limited].join("\n");
}

function seoTitleFrom(draft: BlogAuthoringExcerpt): string {
  return completeSentenceWithin(draft.body || draft.summary || draft.title, BLOG_SEO_TITLE_MAX);
}

function seoDescriptionFrom(draft: BlogAuthoringExcerpt): string {
  const sentences = completeSentences(draft.body || draft.summary || draft.title);
  if (sentences.length === 0) return "";
  const first = sentences[0] ?? "";
  const last = sentences[sentences.length - 1] ?? "";
  if (last && last !== first) {
    const combined = `${first} ${last}`;
    if (combined.length <= BLOG_SEO_DESCRIPTION_MAX) return combined;
  }
  return first.length <= BLOG_SEO_DESCRIPTION_MAX ? first : "";
}

function socialDescriptionFrom(draft: BlogAuthoringExcerpt): string {
  const sentences = completeSentences(draft.body || draft.summary || draft.title);
  if (sentences.length === 0) return "";
  const last = sentences[sentences.length - 1] ?? "";
  return last.length <= BLOG_SEO_DESCRIPTION_MAX ? last : "";
}

function editorialNote(draft: BlogAuthoringExcerpt, kind: "clarity" | "structure"): string {
  const source = draft.body || draft.summary;
  if (!source) {
    return LIMITATION;
  }
  const paragraphs = source.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const opening = clipPlainText(firstSentence(source), 140);
  const closing = clipPlainText(lastSentence(source), 140);
  if (kind === "structure") {
    return `Structural observation only — not article text. Paragraphs: ${Math.max(paragraphs.length, 1)}. Opens with “${opening}”. Ends with “${closing}”.`;
  }
  return `Editorial observation only — not article text. Opens with “${opening}”. Ends with “${closing}”.`;
}

function clampKeywords(value: string): string {
  return normalizeSuggestedBlogTags(value.split(/[,\n]/)).join(", ");
}

function completeSentenceWithin(text: string, max: number): string {
  const sentence = completeSentences(text).find((item) => item.length <= max);
  return sentence ?? "";
}

function completeSentences(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  return clean
    .split(/(?<=[.!?…؟。])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 12 && /[.!?…؟。]$/.test(part));
}

function representativeText(value: string, max: number): string {
  const clean = value.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length <= max) {
    return clean;
  }
  const flat = clean.replace(/\s+/g, " ").trim();
  const tailBudget = Math.min(48, Math.floor(max * 0.28));
  const headBudget = Math.max(0, max - tailBudget - 1);
  const head = flat.slice(0, headBudget).trimEnd();
  const tail = flat.slice(flat.length - tailBudget).trimStart();
  return clipPlainText(`${head} ${tail}`, max);
}

function firstSentence(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const match = /^([\s\S]{1,280}?[.!?])(?:\s|$)/.exec(clean);
  return (match?.[1] ?? clean).trim();
}

function lastSentence(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const parts = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

function readLabeledField(excerpt: string, name: string): string {
  const match = new RegExp(`^${name}:\\s*(.*)$`, "im").exec(excerpt);
  return match?.[1]?.trim() ?? "";
}

function readContent(excerpt: string): string {
  const match = /^content:\s*([\s\S]*)$/im.exec(excerpt);
  return match?.[1]?.trim() ?? "";
}

function meaningful(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || EMPTY_MARKERS.has(trimmed)) {
    return "";
  }
  return trimmed;
}
