const NAMED = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00',
  orange: '#ffa500', purple: '#800080', gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000',
  navy: '#000080', teal: '#008080', aqua: '#00ffff', cyan: '#00ffff', fuchsia: '#ff00ff', magenta: '#ff00ff',
  lime: '#00ff00', olive: '#808000', pink: '#ffc0cb', brown: '#a52a2a', gold: '#ffd700', crimson: '#dc143c',
  darkgray: '#a9a9a9', darkgrey: '#a9a9a9', lightgray: '#d3d3d3', lightgrey: '#d3d3d3', indigo: '#4b0082',
  violet: '#ee82ee', coral: '#ff7f50', salmon: '#fa8072', turquoise: '#40e0d0', darkblue: '#00008b',
  darkred: '#8b0000', darkgreen: '#006400', royalblue: '#4169e1', skyblue: '#87ceeb', tomato: '#ff6347',
  orangered: '#ff4500', goldenrod: '#daa520', khaki: '#f0e68c', beige: '#f5f5dc', ivory: '#fffff0',
};

const hex2 = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
export const rgbToHex = (r, g, b) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

export function hexToRgb(h) {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  const f = (n) => {
    const k = (n + h * 12) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

// Returns '#rrggbb', or null when the value is not a plain colour.
export function parseColor(v) {
  if (!v) return null;
  v = v.trim().toLowerCase();
  let m;
  if ((m = /^#([0-9a-f]{3,8})$/.exec(v))) {
    const h = m[1];
    if (h.length === 3 || h.length === 4) return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    if (h.length === 6 || h.length === 8) return `#${h.slice(0, 6)}`;
    return null;
  }
  if ((m = /^rgba?\(([^)]*)\)$/.exec(v))) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3);
    if (p.length < 3) return null;
    const c = p.map((s) => (s.endsWith('%') ? (parseFloat(s) / 100) * 255 : parseFloat(s)));
    if (c.some(Number.isNaN)) return null;
    return rgbToHex(...c);
  }
  if ((m = /^hsla?\(([^)]*)\)$/.exec(v))) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(parseFloat);
    if (p.length < 3 || p.some(Number.isNaN)) return null;
    return rgbToHex(...hslToRgb(p[0], p[1] / 100, p[2] / 100));
  }
  return NAMED[v] ?? null;
}
