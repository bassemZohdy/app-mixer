// Lays the shared layout reference out as React Native does, with the elements that the adapter creates and with Yoga, its layout engine, and
// compares the places with those that the web renderer gives the components in a browser. The Android and iOS workflows do the same on a device.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareLayouts } from '../../packages/native/device-test/layout-parity.js';
import { component, elements, styleOf } from '../../packages/native/test/support/elements.mjs';
if (!process.env.REACT_SMOKE_DEPS) throw Error('REACT_SMOKE_DEPS is required');
const require = createRequire(resolve(process.env.REACT_SMOKE_DEPS, 'package.json'));
const { default: Yoga } = await import(pathToFileURL(require.resolve('yoga-layout')));
const reference = JSON.parse(readFileSync(new URL('../../adapters/flutter/test/fixtures/dimensions.json', import.meta.url), 'utf8'));

// React Native runs Yoga with its old behavior (YGErrataAll). Rounding to the pixels of a screen is left out.
const config = Yoga.Config.create();
config.setUseWebDefaults(false);
config.setErrata(Yoga.ERRATA_ALL);
config.setPointScaleFactor(0);

/** The width of the longest line and the number of lines of a text in a [room]. A word breaks only if it is wider than the room. */
function lines(text, width, room) {
  const result = [''],
    fits = line => width(line) <= room + 0.01;
  for (const word of text.split(' ')) {
    const line = result.at(-1);
    if (line && fits(`${line} ${word}`)) result[result.length - 1] = `${line} ${word}`;
    else {
      if (line) result.push('');
      for (const letter of word) {
        if (result.at(-1) && !fits(result.at(-1) + letter)) result.push('');
        result[result.length - 1] += letter;
      }
    }
  }
  return { longest: Math.max(...result.map(width)), count: result.length };
}

const constant = (prefix, value) => Yoga[`${prefix}_${value.toUpperCase().replaceAll('-', '_')}`] ?? assert.fail(`Yoga has no ${prefix} ${value}`);
const setters = {
  flexDirection: (node, value) => node.setFlexDirection(constant('FLEX_DIRECTION', value)),
  justifyContent: (node, value) => node.setJustifyContent(constant('JUSTIFY', value)),
  alignItems: (node, value) => node.setAlignItems(constant('ALIGN', value)),
  flexGrow: (node, value) => node.setFlexGrow(value),
  flexShrink: (node, value) => node.setFlexShrink(value),
  flexBasis: (node, value) => node.setFlexBasis(value),
  width: (node, value) => node.setWidth(value),
  minWidth: (node, value) => node.setMinWidth(value),
  maxWidth: (node, value) => node.setMaxWidth(value),
  paddingHorizontal: (node, value) => node.setPadding(Yoga.EDGE_HORIZONTAL, value)
};

/** [font] gives a function for the width of a text in a style. */
function build(element, places, os, font) {
  const node = Yoga.Node.createWithConfig(config),
    { fontSize, fontWeight, ...style } = styleOf(element);
  for (const [name, value] of Object.entries(style)) (setters[name] ?? assert.fail(`The style ${name} is not laid out here`))(node, value);
  if (element.type === 'Text')
    node.setMeasureFunc((width, mode) => {
      const room = mode === Yoga.MEASURE_MODE_UNDEFINED ? Infinity : width,
        { longest, count } = lines(element.children.join(''), font({ fontSize, fontWeight }), room);
      // Android gives a text that wraps all the room it was offered, iOS only that of its longest line.
      return { width: mode === Yoga.MEASURE_MODE_EXACTLY || (os === 'android' && count > 1 && room < Infinity) ? width : longest, height: count * fontSize * 1.5 };
    });
  else element.children.forEach((child, index) => node.insertChild(build(child, places, os, font), index));
  if (element.props.testID) places.set(element.props.testID, node);
  return node;
}

function place(node) {
  let left = 0,
    top = 0;
  for (let at = node; at; at = at.getParent()) {
    left += at.getComputedLeft();
    top += at.getComputedTop();
  }
  return [left, top, node.getComputedWidth(), node.getComputedHeight()];
}

/** The places of the components of a tree in a host of the given width, by ID. */
function layOut(tree, { width, direction, os, font }) {
  const nodes = new Map(),
    root = build(tree, nodes, os, font);
  root.setWidth(width);
  root.calculateLayout(width, undefined, direction === 'rtl' ? Yoga.DIRECTION_RTL : Yoga.DIRECTION_LTR);
  const places = Object.fromEntries([...nodes].map(([id, node]) => [id, place(node)]));
  root.freeRecursive();
  return places;
}

for (const os of ['android', 'ios']) {
  const places = {};
  // In the font of the reference, every character is as wide as the text is high.
  const font =
    ({ fontSize }) =>
    text =>
      text.length * fontSize;
  for (const { name, direction, components } of reference.cases) places[name] = layOut(elements(components), { width: reference.width, direction, os, font });
  const { summary, problems } = compareLayouts(reference, places, os);
  assert.deepEqual(problems, []);
  console.log(`${os}: ${summary}`);
}

// Rows as they occur in forms and lists. Their letters are as wide as those of Roboto, the font of Android: in thousandths of the font size, from the space to "~".
const letters = {
  normal:
    '248 257 320 616 562 732 622 174 342 348 431 567 196 276 263 412 562 562 562 562 562 562 562 562 562 562 242 211 508 549 522 472 898 652 623 651 656 568 553 681 713 272 552 627 538 873 713 688 ' +
    '631 688 616 593 597 648 636 887 627 601 599 265 410 265 418 451 309 544 561 523 564 530 347 561 551 243 239 507 243 876 552 570 561 568 338 516 327 551 484 751 496 473 496 338 244 338 680',
  bold:
    '249 272 321 596 574 738 656 162 351 353 453 546 244 388 291 374 574 574 574 574 574 574 574 574 574 574 282 262 509 572 517 498 895 673 638 654 650 562 548 681 707 292 559 635 542 876 706 690 ' +
    '645 690 638 615 619 658 654 875 635 618 606 278 422 278 437 446 331 536 563 521 563 541 358 571 560 265 260 534 265 866 560 565 563 565 365 514 338 560 505 735 509 502 509 330 253 330 648'
};
for (const weight in letters) letters[weight] = letters[weight].split(' ').map(Number);
const long = 'The parcel left our warehouse this morning and arrives on Monday',
  heading = (variant, text) => ({ text, variant }),
  button = text => ({ button: text }),
  column = (...children) => ({ children });
// The width of the row, how much larger than usual the system font is, and the children.
const rows = [
  [360, 1, 'Id', long],
  [360, 1, 'Status', 'Delivered', long],
  [360, 1, 'WWW', 'illicit', long],
  [360, 1, heading('h1', 'Communication'), long],
  [328, 1, 'Department', button('X'), 'Before Monday', 'Cancelled'],
  [328, 1, column('Order', '#10423'), long, button('View details')],
  [328, 1, 'Remaining', column(long, 'Delivered on Monday'), button('Edit')],
  [328, 1.3, 'Price', 'For the order', button('X')],
  [328, 1.3, column('Customer', 'Ada'), 'Payment received', button('Cancel')],
  [360, 2, 'Paid', 'W', button('Try again')],
  [360, 2, 'Total', long],
  [240, 1, heading('h2', 'Orders'), 'Payment received for order', button('+')]
];
for (const os of ['android', 'ios'])
  for (const [width, scale, ...children] of rows) {
    const components = [],
      add = child => {
        const id = `c${components.length}`,
          { button: label, children: inner, ...text } = typeof child === 'string' ? { text: child } : child;
        components.push({ id });
        const parts = (label ? [label] : (inner ?? [])).map(add);
        Object.assign(
          components[Number(id.slice(1))],
          label ? { component: 'Button', child: parts[0], action: { event: { name: 'go' } } } : inner ? { component: 'Column', children: parts } : { component: 'Text', ...text }
        );
        return id;
      },
      font =
        ({ fontSize, fontWeight = 'normal' }) =>
        text =>
          (Array.from(text).reduce((sum, letter) => sum + letters[fontWeight][letter.charCodeAt(0) - 32], 0) * fontSize * scale) / 1000,
      padding = 12;
    components.push({ id: 'root', component: 'Row', children: children.map(add) });
    const tree = elements(components, { variantStyles: { Button: { default: { paddingHorizontal: padding } } } }),
      texts = components.filter(({ component }) => component === 'Text').map(({ id, text }) => ({ id, text, width: font(styleOf(component(tree, id))) })),
      places = layOut(tree, { width, os, font }),
      wide = layOut(tree, { width: 100000, os, font }),
      fits = components.at(-1).children.reduce((sum, id) => sum + wide[id][2], 0) <= width;
    for (const { id, text, width: measure } of texts) {
      const least = Math.max(...text.split(' ').map(measure));
      assert.ok(places[id][2] >= least - 0.01, `${os}, ${width} px, font x${scale}: a word of "${text}" is broken, because it has ${places[id][2]} px and needs ${least}`);
      if (fits) assert.ok(places[id][2] >= measure(text) - 0.01, `${os}, ${width} px, font x${scale}: "${text}" wraps although everything fits`);
    }
    for (const id in places) assert.ok(places[id][0] + places[id][2] <= width + 0.01, `${os}, ${width} px, font x${scale}: ${id} is outside the row`);
  }
console.log(`${rows.length} rows of a form or list: no word is broken, and nothing is outside`);
