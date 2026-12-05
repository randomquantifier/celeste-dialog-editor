export const uiScales = [75, 90, 100, 110, 125, 150, 175, 200] as const;
export type UiScale = typeof uiScales[number];
export const defaultUiScale = 100;

export function parseUiScale(value: unknown): UiScale {
  return uiScales.find(scale => scale === value) ?? defaultUiScale;
}

export function stepUiScale(value: UiScale, direction: -1 | 0 | 1): UiScale {
  if (direction === 0) return defaultUiScale;
  const index = uiScales.indexOf(value) + direction;
  return uiScales[Math.max(0, Math.min(uiScales.length - 1, index))];
}
