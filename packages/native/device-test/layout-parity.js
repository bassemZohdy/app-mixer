// Compares where the components of the shared layouts are with where the web renderer puts them in a browser. The app on the device
// uses it, and .github/scripts/native-layout-parity.mjs with Yoga, the layout engine of React Native, in place of a device.

const sizes = { h1: 32, h2: 24, h3: 18.72, h4: 16, h5: 13.28, caption: 13.33 };

/**
 * The layouts that Android and iOS place differently. Texts of several words share a row there that is too narrow for them, and they share it in other
 * proportions than in a browser: Yoga counts none wider than the row, and each gives up what it has beyond its longest word. In these layouts, too,
 * everything stays inside the host and no word is broken.
 */
const differences = ['row, two long texts share the width', 'row, three texts of different lengths', 'row of columns', 'row in a row', 'row, a column in a column gives up width'];

/**
 * Compares [places], by the name of a layout and the ID of a component its [left, top, width, height] in the host, with the reference.
 * A place may be off by one pixel, because a device rounds to its own pixels. Returns a summary for the log and one line for each problem.
 */
export function compareLayouts({ width, cases }, places, os) {
  const problems = [];
  let count = 0,
    same = 0,
    differ = 0;
  for (const { name, components, rects } of cases) {
    const known = os !== 'web' && differences.includes(name),
      moved = [],
      before = problems.length;
    for (const { id, component, text, variant } of components) {
      const place = places[name]?.[id];
      if (!place) {
        problems.push(`${name}: ${id} is missing`);
        continue;
      }
      count++;
      if (rects[id].some((value, index) => !(Math.abs(value - place[index]) <= 1)))
        moved.push(`${name}: ${id} is at [${place.map(value => Math.round(value * 100) / 100).join(', ')}], in the browser at [${rects[id].join(', ')}]`);
      if (!known) continue;
      if (place[0] < -1 || place[0] + place[2] > width + 1) problems.push(`${name}: ${id} is outside the host`);
      // In the font of the reference, every character is as wide as the text is high.
      if (component === 'Text' && Math.max(...text.split(' ').map(word => word.length)) * (sizes[variant] ?? 16) > place[2] + 1) problems.push(`${name}: a word of ${id} is broken`);
    }
    if (!known) problems.push(...moved);
    else if (moved.length) differ++;
    else problems.push(`${name} is as in the browser, so it is no longer a known difference`);
    if (!known && problems.length === before) same++;
  }
  return { summary: `${count} components, ${same} of ${cases.length} layouts as in the browser, ${differ} known differences`, problems };
}
