/** One fixed-size surface: pointer frames update transforms rather than layout. */
export function projectCarryGeometry(cardWidth: number, cardHeight: number, folderWidth: number, progress: number, x: number, y: number) {
  const p = Math.max(0, Math.min(1, progress));
  const width = cardWidth + (folderWidth - cardWidth) * p;
  const height = cardHeight + (38 - cardHeight) * p;
  return { width, height, scaleX: width / cardWidth, scaleY: height / cardHeight, left: x - Math.min(width / 2,96), top: y - 20 };
}
