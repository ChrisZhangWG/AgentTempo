type PositionedMark = {
  segments: { paragraphIndex: number; start: number; end: number }[];
};

/** Order marks by the start of their passage, preserving input order for ties. */
export function orderMarksByPosition<T extends PositionedMark>(marks: readonly T[]): T[] {
  return [...marks].sort((a, b) => {
    const first = a.segments[0];
    const second = b.segments[0];
    if (!first) return second ? 1 : 0;
    if (!second) return -1;
    return first.paragraphIndex - second.paragraphIndex || first.start - second.start;
  });
}
