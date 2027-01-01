// A4 portrait. This pure module is mirrored in the web bundle and parity-tested.
export type Sheet = {
  columns: number;
  rows: number;
  marginMm: number;
  gapMm: number;
  distribution?: 'manual' | 'auto';
};
const units = (n: number, min: number, max: number) => {
  if (!Number.isFinite(n) || n < min || n > max || Math.abs(n * 100 - Math.round(n * 100)) > 1e-8) return null;
  return Math.round(n * 100);
};
export function sheetLayout(width: number, height: number, settings: Partial<Sheet>) {
  const w = units(width, 20, 210),
    h = units(height, 10, 297);
  const margin = units(settings.marginMm ?? 6, 0, 30),
    gap = units(settings.gapMm ?? 3, 0, 20);
  const columns = settings.columns ?? 3,
    rows = settings.rows ?? 7;
  if (
    !w ||
    !h ||
    margin === null ||
    gap === null ||
    !Number.isInteger(columns) ||
    !Number.isInteger(rows) ||
    columns < 1 ||
    columns > 12 ||
    rows < 1 ||
    rows > 30 ||
    (settings.distribution !== undefined && !['manual', 'auto'].includes(settings.distribution))
  )
    return null;
  const availableWidth = 21000 - 2 * margin,
    availableHeight = 29700 - 2 * margin;
  const maxColumns = Math.floor((availableWidth + gap) / (w + gap)),
    maxRows = Math.floor((availableHeight + gap) / (h + gap));
  const automatic = settings.distribution === 'auto';
  const cols = automatic ? maxColumns : columns,
    lineCount = automatic ? maxRows : rows;
  const usedWidth = cols * w + Math.max(0, cols - 1) * gap,
    usedHeight = lineCount * h + Math.max(0, lineCount - 1) * gap;
  const valid = cols > 0 && lineCount > 0 && usedWidth <= availableWidth && usedHeight <= availableHeight;
  const capacity = valid ? cols * lineCount : 0;
  return {
    valid,
    cols,
    rows: lineCount,
    capacity,
    selected: columns * rows,
    maxColumns,
    maxRows,
    maxCapacity: maxColumns * maxRows,
    remainingWidth: (availableWidth - usedWidth) / 100,
    remainingHeight: (availableHeight - usedHeight) / 100,
    utilization: (100 * capacity * w * h) / (21000 * 29700),
    gap: gap / 100,
    margin: margin / 100,
    // Horizontal centering, top alignment and RTL order match the existing renderer.
    position(index: number) {
      if (!valid || !Number.isSafeInteger(index) || index < 0 || index >= capacity) throw RangeError('A4');
      return {
        x: ((21000 - usedWidth) / 2 + (cols - 1 - (index % cols)) * (w + gap)) / 100,
        y: (margin + Math.floor(index / cols) * (h + gap)) / 100,
      };
    },
  };
}

export function sheetPages(quantity: number, capacity: number, partSize = quantity) {
  if (![quantity, capacity, partSize].every((n) => Number.isSafeInteger(n) && n > 0)) return null;
  const files = Math.ceil(quantity / partSize);
  const lastFile = ((quantity - 1) % partSize) + 1;
  return {
    files,
    pages: (files - 1) * Math.ceil(partSize / capacity) + Math.ceil(lastFile / capacity),
    last: ((lastFile - 1) % capacity) + 1,
    suggested: Math.floor(500 / capacity) * capacity,
  };
}
