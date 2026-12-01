/**
 * Blog translation identity follows title, excerpt, and sanitized body.
 * updatedAt and publishedVersion still change for publication metadata.
 * When that metadata changes and the translatable bag does not, rows that
 * match the previous live version keep their stored translation at the new
 * version. A different bag is not moved. Older versions stay where they are.
 */

import {
  buildBlogPostTranslatableSource,
  type BlogPostContentTranslationLoadInput,
} from "./content-translation-blog-source.js";
import { reassignBlogTranslationSourceVersion } from "./persistence/content-translation.repository.js";

function proseIdentity(post: BlogPostContentTranslationLoadInput): string {
  return JSON.stringify(buildBlogPostTranslatableSource(post).fields);
}

export async function preserveBlogTranslationsForUnchangedProse(input: {
  readonly before: BlogPostContentTranslationLoadInput;
  readonly after: BlogPostContentTranslationLoadInput;
}): Promise<{ readonly reassigned: number }> {
  if (input.before.postId !== input.after.postId) {
    return { reassigned: 0 };
  }
  if (proseIdentity(input.before) !== proseIdentity(input.after)) {
    return { reassigned: 0 };
  }
  const fromSourceVersion = buildBlogPostTranslatableSource(input.before).sourceVersion;
  const toSourceVersion = buildBlogPostTranslatableSource(input.after).sourceVersion;
  if (fromSourceVersion === toSourceVersion) {
    return { reassigned: 0 };
  }
  const reassigned = await reassignBlogTranslationSourceVersion({
    postId: input.after.postId,
    fromSourceVersion,
    toSourceVersion,
  });
  return { reassigned };
}
