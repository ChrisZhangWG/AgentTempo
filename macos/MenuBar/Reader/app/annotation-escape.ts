export const ANNOTATION_ESCAPE_CONFIRMATION_MS = 650;

export type AnnotationEscapeResult = {
  shouldClose: boolean;
  nextEscapeAt: number;
};

// Keep a non-empty annotation draft safe from an accidental Escape press.
// A second Escape within the short confirmation window intentionally discards it.
export function resolveAnnotationEscape(
  hasDraft: boolean,
  lastEscapeAt: number,
  now: number,
): AnnotationEscapeResult {
  if (!hasDraft || now - lastEscapeAt <= ANNOTATION_ESCAPE_CONFIRMATION_MS) {
    return { shouldClose: true, nextEscapeAt: 0 };
  }

  return { shouldClose: false, nextEscapeAt: now };
}
