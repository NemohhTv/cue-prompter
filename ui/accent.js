// Accent color, with dark or light text on it, whichever reads better
function accent(c) {
  const [r, g, b] = [1, 3, 5].map(i => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
  const light = .2126 * r + .7152 * g + .0722 * b > .18;
  const e = document.documentElement.style; e.setProperty('--cue', c); e.setProperty('--on', light ? '#04141f' : '#ffffff');
  e.setProperty('--cue-text', light ? c : `color-mix(in srgb, ${c}, #fff 50%)`);
}
