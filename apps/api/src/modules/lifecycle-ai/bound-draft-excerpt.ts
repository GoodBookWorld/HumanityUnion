/**
 * HU-AI-05B — keep a draft excerpt inside the existing character limit
 * while retaining the beginning and the ending. No extra model calls.
 */

const CONTENT_HEADER = /^content:\s*/im;

export function selectBoundedDraftExcerpt(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (maxChars <= 0 || trimmed.length === 0) {
    return "";
  }
  if (trimmed.length <= maxChars) {
    return trimmed;
  }

  const contentIndex = trimmed.search(CONTENT_HEADER);
  if (contentIndex >= 0) {
    const header = trimmed.slice(0, contentIndex).trimEnd();
    const body = trimmed.slice(contentIndex).replace(CONTENT_HEADER, "").trim();
    const prefix = header.length > 0 ? `${header}\ncontent:\n` : "content:\n";
    const room = maxChars - prefix.length;
    if (room >= 80) {
      return `${prefix}${joinHeadAndTail(body, room)}`.trim();
    }
  }

  return joinHeadAndTail(trimmed, maxChars);
}

function joinHeadAndTail(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  const marker = "\n…\n";
  const room = Math.max(0, maxChars - marker.length);
  const headLength = Math.ceil(room * 0.62);
  const tailLength = Math.max(0, room - headLength);
  const head = value.slice(0, headLength).trimEnd();
  const tail = tailLength > 0 ? value.slice(value.length - tailLength).trimStart() : "";
  return `${head}${marker}${tail}`;
}
