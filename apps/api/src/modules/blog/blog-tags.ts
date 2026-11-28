const MAX_TAG_LENGTH = 40;
const MAX_TAGS = 12;

function canonicalTag(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Letters and numbers only, so "river care" and "river-care" are one tag. */
function tagIdentity(tag: string): string {
  return tag.replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Normalize optional lightweight tags. Not a taxonomy.
 * Collapses whitespace, lowercases, dedupes case-insensitively.
 */
export function normalizeBlogTags(input: unknown): string[] {
  if (input === undefined || input === null) {
    return [];
  }

  if (!Array.isArray(input)) {
    throw new Error("tags must be an array of strings.");
  }

  const seen = new Set<string>();
  const tags: string[] = [];

  for (const raw of input) {
    if (typeof raw !== "string") {
      throw new Error("Each tag must be a string.");
    }

    const normalized = canonicalTag(raw);

    if (!normalized) {
      continue;
    }

    if (normalized.length > MAX_TAG_LENGTH) {
      throw new Error(`Tag exceeds ${MAX_TAG_LENGTH} characters.`);
    }

    if (seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    tags.push(normalized);

    if (tags.length > MAX_TAGS) {
      throw new Error(`At most ${MAX_TAGS} tags are allowed.`);
    }
  }

  return tags;
}

/**
 * Suggestion-time form of the same tag rules.
 * Overlong tokens are dropped instead of rejecting the whole suggestion.
 */
export function normalizeSuggestedBlogTags(input: readonly string[]): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of input) {
    const normalized = canonicalTag(raw);
    if (!normalized || normalized.length > MAX_TAG_LENGTH) continue;
    const identity = tagIdentity(normalized);
    if (!identity || seen.has(identity)) continue;
    seen.add(identity);
    tags.push(normalized);
    if (tags.length === MAX_TAGS) break;
  }
  return tags;
}
