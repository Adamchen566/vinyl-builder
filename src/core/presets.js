// 载体规格预设。minutes 是每面能放的大致时长，各家定制商家的上限不一样，界面上可以改。
export const PRESETS = [
  { id: 'lp12-33', label: '12 寸黑胶 · 33 转', minutes: 20, sides: 2, kind: 'vinyl' },
  { id: 'lp12-45', label: '12 寸黑胶 · 45 转', minutes: 12, sides: 2, kind: 'vinyl' },
  { id: 'lp10-33', label: '10 寸黑胶 · 33 转', minutes: 12, sides: 2, kind: 'vinyl' },
  { id: 'sp7-45', label: '7 寸黑胶 · 45 转', minutes: 4.5, sides: 2, kind: 'vinyl' },
  { id: 'c60', label: '磁带 C60', minutes: 30, sides: 2, kind: 'tape' },
  { id: 'c90', label: '磁带 C90', minutes: 45, sides: 2, kind: 'tape' },
  { id: 'cd', label: 'CD', minutes: 80, sides: 1, kind: 'cd' },
];
export const DEFAULT_PRESET = 'lp12-33';

/** 按 id 找预设；找不到（包括「自定义」）返回 null。 */
export const presetOf = id => PRESETS.find(p => p.id === id) || null;

/**
 * 当前设置对应的规格：{ name, label, sides, kind, custom }。name 是规格本名，label 在改过时长时会带上「每面 N 分钟」。
 * 选了预设又把分钟数改掉的，算「自定义」，面数和类型沿用原预设。
 */
export function formatOf(settings) {
  const p = presetOf(settings.preset) || presetOf(DEFAULT_PRESET);
  const custom = settings.limit !== p.minutes;
  return { name: p.label, label: custom ? `${p.label}（每面 ${settings.limit} 分钟）` : p.label, sides: p.sides, kind: p.kind, custom };
}
