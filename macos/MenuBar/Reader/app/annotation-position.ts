type Point = { left: number; top: number };
type Viewport = Point & { width: number; height: number };

/** The anchor is a preferred position, never permission to leave the viewport. */
export function fitAnnotationPopover(anchor: Point, size: { width: number; height: number }, viewport: Viewport) {
  const inset = 14;
  const minLeft = viewport.left + inset;
  const minTop = viewport.top + inset;
  const width = Math.max(0, viewport.width - inset * 2);
  const height = Math.max(0, viewport.height - inset * 2);
  const panelWidth = Math.min(size.width, width);
  const panelHeight = Math.min(size.height, height);
  return {
    left: Math.min(Math.max(minLeft, anchor.left - panelWidth / 2), minLeft + width - panelWidth) + panelWidth / 2,
    top: Math.min(Math.max(minTop, anchor.top), minTop + height - panelHeight),
    maxWidth: width,
    maxHeight: height,
  };
}
