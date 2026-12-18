/** A prepared, publicly deliverable social link image, not arbitrary cover media. */
export interface PublicSocialImage {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType: "image/jpeg" | "image/png";
  readonly alt?: string;
}
