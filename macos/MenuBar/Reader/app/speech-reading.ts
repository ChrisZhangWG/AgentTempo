export type SpeechSegment = { paragraphIndex: number; start: number; end: number; text: string };
export type SpeechRange = { paragraphIndex: number; start: number; end: number };
export type SpeechChunk = SpeechSegment & { sentences: SpeechSegment[] };

/** Split at sentence boundaries, keeping the original offsets for visual tracking. */
export function buildSpeechSegments(paragraphs: string[], ranges: SpeechRange[]): SpeechSegment[] {
  const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : null;
  return ranges.flatMap(({ paragraphIndex, start, end }) => {
    const paragraph = paragraphs[paragraphIndex] ?? "";
    const from = Math.max(0, Math.min(start, paragraph.length));
    const to = Math.max(from, Math.min(end, paragraph.length));
    const selected = paragraph.slice(from, to);
    const sentences = segmenter
      ? Array.from(segmenter.segment(selected), (part) => ({ index: part.index, text: part.segment }))
      : Array.from(selected.matchAll(/[^.!?。！？]+[.!?。！？]*|[.!?。！？]+/g), (part) => ({ index: part.index, text: part[0] }));
    return sentences.filter((part) => part.text.trim()).map((part) => ({
      paragraphIndex, start: from + part.index, end: from + part.index + part.text.length, text: part.text,
    }));
  });
}

/** Speak multiple sentences together to avoid a pause after every sentence. */
export function buildSpeechChunks(paragraphs: string[], ranges: SpeechRange[], limit = 500): SpeechChunk[] {
  const chunks: SpeechChunk[] = [];
  for (const range of ranges) {
    const sentences = buildSpeechSegments(paragraphs, [range]);
    let chunk: SpeechChunk | undefined;
    for (const sentence of sentences) {
      let position = sentence.start;
      while (position < sentence.end) {
        let end = Math.min(sentence.end, position + limit);
        if (end < sentence.end && /[\uD800-\uDBFF]/.test(paragraphs[sentence.paragraphIndex][end - 1])) end -= 1;
        const part = { paragraphIndex: sentence.paragraphIndex, start: position, end, text: paragraphs[sentence.paragraphIndex].slice(position, end) };
        if (!chunk || chunk.end !== part.start || part.end - chunk.start > limit) {
          chunk = { ...part, sentences: [part] };
          chunks.push(chunk);
        } else {
          chunk.end = part.end;
          chunk.text += part.text;
          chunk.sentences.push(part);
        }
        position = end;
      }
    }
  }
  return chunks;
}
