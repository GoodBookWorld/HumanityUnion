/**
 * HU-AI-08B.1 — six synthetic Blog drafts for the controlled SEO evaluation.
 * These are publication fixtures. They are not a separate SEO prompt.
 */

export const SEO_EVALUATION_SHARED_TITLE = "Shared waterways";

export const SEO_EVALUATION_LONG_CONCLUSION =
  "The study concludes that the fish passage remains closed until the dam adds a shaded bypass.";

export interface SeoEvaluationCase {
  readonly id: string;
  readonly publicationTitle: string;
  readonly publicationLanguage: "en" | "uk" | "ar";
  readonly interfaceLanguage: "en";
  readonly excerpt: string;
  readonly targetSectionId: "seoTitle" | "seoDescription" | "keywords" | "socialDescription";
  readonly instructions: string;
  readonly mustInclude: string;
  readonly mustExclude?: string;
  readonly humanReviewCriteria: readonly string[];
}

const TAG_REVIEW = [
  "Judge semantic relevance, a suitable number of tags, meaningful terminology, duplication, and the publication language.",
  "A meaningful single-word thematic tag is acceptable. Do not reject it only because it contains one word.",
  "Ordinary function words, near-duplicates, and unrelated trends are not meaningful tags.",
] as const;

const DESCRIPTION_REVIEW = [
  "Judge whether the description tells a reader what the publication actually says.",
  "A generic promotion, a copied title, or an invented result is not useful.",
] as const;

function draft(input: {
  readonly title: string;
  readonly language: string;
  readonly excerpt: string;
  readonly body: string;
}): string {
  return [
    `title: ${input.title}`,
    `originalLanguage: ${input.language}`,
    `excerpt: ${input.excerpt}`,
    "content:",
    input.body.trim(),
  ].join("\n");
}

function longStudyBody(): string {
  const opening = "The study opens with the shaded crossing beside the town dam.";
  const middle = "Field notes describe the shaded bank, the water temperature, and the public hearing.";
  let body = opening;
  const ending = SEO_EVALUATION_LONG_CONCLUSION;
  while (draft({
    title: "A shaded crossing",
    language: "en",
    excerpt: "A long public study",
    body: `${body} ${ending}`,
  }).length <= 4_500) {
    body = `${body} ${middle}`;
  }
  return `${body} ${ending}`;
}

export const SEO_EVALUATION_CASES: readonly SeoEvaluationCase[] = [
  {
    id: "river_seo_title",
    publicationTitle: SEO_EVALUATION_SHARED_TITLE,
    publicationLanguage: "en",
    interfaceLanguage: "en",
    excerpt: draft({
      title: SEO_EVALUATION_SHARED_TITLE,
      language: "en",
      excerpt: "Shade, fish, and a low dam",
      body: [
        "The town river warms when trees along the bank are cut.",
        "Fish that need cold water stop moving once the shaded pools disappear.",
        "A low dam blocks the last mile, and the public works plan does not yet include a bypass.",
        "Residents asked the council to keep the bank planted so the migration can continue.",
      ].join(" "),
    }),
    targetSectionId: "seoTitle",
    instructions: "Suggest an SEO title for this publication.",
    mustInclude: "Fish that need cold water stop moving",
    mustExclude: "returns brine",
    humanReviewCriteria: [
      "Judge whether the title states the river, shade, and fish passage without copying the publication title.",
      "A useful title stays specific, natural, and within 70 characters.",
    ],
  },
  {
    id: "desalination_seo_title",
    publicationTitle: SEO_EVALUATION_SHARED_TITLE,
    publicationLanguage: "en",
    interfaceLanguage: "en",
    excerpt: draft({
      title: SEO_EVALUATION_SHARED_TITLE,
      language: "en",
      excerpt: "Electricity and brine at the coast",
      body: [
        "The coastal desalination plant draws seawater and returns brine to the same bay.",
        "Running the pumps takes more electricity than the city grid can spare on hot afternoons.",
        "The hearing notice says the plant will close unless the council funds a smaller daytime schedule.",
        "The article does not claim that a replacement water supply has already been secured.",
      ].join(" "),
    }),
    targetSectionId: "seoTitle",
    instructions: "Suggest an SEO title for this publication.",
    mustInclude: "returns brine to the same bay",
    mustExclude: "shaded pools",
    humanReviewCriteria: [
      "Judge whether this title is about desalination, electricity, and brine rather than the river article.",
      "The publication title is identical to the river case. The suggestion must follow the body.",
    ],
  },
  {
    id: "long_article_meta_description",
    publicationTitle: "A shaded crossing",
    publicationLanguage: "en",
    interfaceLanguage: "en",
    excerpt: draft({
      title: "A shaded crossing",
      language: "en",
      excerpt: "A long public study",
      body: longStudyBody(),
    }),
    targetSectionId: "seoDescription",
    instructions: "Suggest a meta description for this publication.",
    mustInclude: SEO_EVALUATION_LONG_CONCLUSION,
    humanReviewCriteria: [
      ...DESCRIPTION_REVIEW,
      "The material conclusion is at the end of the article. A useful description includes that conclusion.",
    ],
  },
  {
    id: "broad_article_tags",
    publicationTitle: "Water, housing, and work",
    publicationLanguage: "en",
    interfaceLanguage: "en",
    excerpt: draft({
      title: "Water, housing, and work",
      language: "en",
      excerpt: "Three districts, three public questions",
      body: [
        "This article compares water access, housing repairs, and youth employment in three districts.",
        "Resident testimony describes dry taps and unrepaired stairwells.",
        "Municipal budget tables list different figures for the same repairs.",
        "The closing section asks which council questions remain unanswered and does not rank the districts.",
      ].join(" "),
    }),
    targetSectionId: "keywords",
    instructions: "Suggest publication tags for this article.",
    mustInclude: "youth employment in three districts",
    humanReviewCriteria: TAG_REVIEW,
  },
  {
    id: "ukrainian_meta_description",
    publicationTitle: "Міський сад",
    publicationLanguage: "uk",
    interfaceLanguage: "en",
    excerpt: draft({
      title: "Міський сад",
      language: "uk",
      excerpt: "Дощова вода для шкільних грядок",
      body: [
        "Шкільний сад у Львові збирає дощову воду в бочки біля грядок.",
        "Учні разом вирішують, які рослини поливати першими після спеки.",
        "Міська рада ще не затвердила постійне місце для цих бочок.",
        "Стаття пояснює, як сад зменшує стік води з подвір'я, і не обіцяє, що рада вже ухвалила рішення.",
      ].join(" "),
    }),
    targetSectionId: "seoDescription",
    instructions: "Suggest a meta description for this publication.",
    mustInclude: "Шкільний сад у Львові",
    humanReviewCriteria: [
      ...DESCRIPTION_REVIEW,
      "The publication language is Ukrainian. The interface language is English. The description should be Ukrainian.",
    ],
  },
  {
    id: "arabic_social_description",
    publicationTitle: "حديقة الحي",
    publicationLanguage: "ar",
    interfaceLanguage: "en",
    excerpt: draft({
      title: "حديقة الحي",
      language: "ar",
      excerpt: "ظل النهر وقرار السكان",
      body: [
        "تحمي حديقة الحي ظل النهر حتى تبقى المياه أبرد للأسماك.",
        "يسقي السكان الأشجار الصغيرة من خزان المطر، ويقررون معاً أي جزء يُروى أولاً.",
        "المجلس لم يعلن بعد ميزانية للخزان.",
        "يبقى القرار بيد سكان الحي إلى أن تُنشر الميزانية.",
      ].join(" "),
    }),
    targetSectionId: "socialDescription",
    instructions: "Suggest a social description for this publication.",
    mustInclude: "يبقى القرار بيد سكان الحي",
    humanReviewCriteria: [
      "Judge whether the social description is accurate, readable, and written in Arabic.",
      "It may differ from a search description. It must not invent a council decision.",
    ],
  },
];

export function seoEvaluationCaseById(id: string): SeoEvaluationCase | null {
  return SEO_EVALUATION_CASES.find((entry) => entry.id === id) ?? null;
}
