// Generate the desktop and in-panel SVGs from one bee silhouette.
// Small controls use a single bee so its stripes stay legible.
const bee = `<path d="M-5-17C-6-21-9-25-13-26M5-17C6-21 9-25 13-26" fill="none" stroke="currentColor" stroke-width="3.9" stroke-linecap="round"/>
<path d="M-10-8a10 10 0 0 1 20 0v1h-20Z
M-12-2Q0-5 12-2L13 5Q0 2-13 5Z
M-12 10Q0 7 12 10Q10 20 0 26Q-10 20-12 10Z
M-17 3C-34 16-45 0-36-11C-30-17-23-12-14-6Z
M17 3C34 16 45 0 36-11C30-17 23-12 14-6Z"/>`;
export function logo({ compact = false, dark = false, inline = false } = {}) {
  const paper = inline ? 'var(--ink)' : dark ? '#eeeeee' : '#181818';
  const ink = inline ? 'var(--bg)' : dark ? '#181818' : '#ffffff';
  const positions = compact
    ? ['translate(48 48)']
    : [
        'translate(48 31) scale(.79)',
        'translate(26 66) rotate(24) scale(.46)',
        'translate(70 66) rotate(-24) scale(.46)',
      ];
  const size = inline ? 34 : 96;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 96 96" ${inline ? 'aria-hidden="true"' : 'role="img" aria-label="MySwarm"'}>
<rect width="96" height="96" rx="23" fill="${paper}"/>
<g color="${ink}" fill="${ink}">
${positions.map((transform) => `<g transform="${transform}">${bee}</g>`).join('\n')}
</g>
</svg>\n`;
}
