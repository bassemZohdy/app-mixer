// FIX-069: what the React Native renderer asks of the layout engine. .github/scripts/native-layout-parity.mjs lays the shared layouts
// out with these styles in Yoga, and the Android and iOS workflows on a device.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NativeComponentRegistry } from '../dist/index.js';
import { compareLayouts } from '../device-test/layout-parity.js';
import { all, component, elements } from './support/elements.mjs';

const text = (id, value, variant) => ({ id, component: 'Text', text: value, ...(variant ? { variant } : {}) });
const container = (kind, id, children, more = {}) => ({ id, component: kind, children, ...more });
const long = 'The parcel left the warehouse this morning';
const field = { id: 'field', component: 'TextField', label: 'Name', value: { path: '/name' } };
const bar = { id: 'bar', component: 'Progress', label: 'Upload', value: { path: '/done' }, max: 4 };
/** What a component of a row does if there is too little room: it `keeps` its width up to a share of the row in percent, or it gives up width with a factor. */
const given = ({ style: { flexShrink, maxWidth, minWidth } }) => {
  // A minimum would let a browser break the words of a text in React Native for Web.
  assert.equal(minWidth, undefined);
  if (maxWidth === undefined) return { gives: flexShrink };
  assert.equal(flexShrink, 0);
  return { keeps: Number(maxWidth.match(/^([\d.]+)%$/)[1]) };
};
const row = (children, options) => {
  const items = children.map((value, index) => (typeof value === 'string' ? text(`c${index}`, value) : value)),
    ids = items.map(({ id }) => id),
    tree = elements([container('Row', 'root', ids), ...items], options);
  return ids.map(id => given(component(tree, id)));
};
const near = (actual, expected, tolerance = 0.01) => assert.ok(Math.abs(actual - expected) <= tolerance * expected, `${actual} instead of ${expected}`);

test('a single word keeps its width beside a longer text', () => {
  const [word, other] = row(['Status', long]);
  assert.ok(word.keeps > 30 && word.keeps < 50, `${word.keeps}`);
  assert.deepEqual(other, { gives: 1 });
  assert.deepEqual(row([long, 'Status']), [other, word]);
  // Two words share what is reserved for them by their widths.
  const [no, status] = row(['No', 'Status', long]);
  assert.ok(no.keeps < status.keeps && no.keeps + status.keeps > word.keeps);
  // However many there are, some room is left for the others.
  const many = row([...Array(20).fill('Confirmation'), long]);
  assert.ok(many.slice(0, 20).reduce((sum, { keeps }) => sum + keeps, 0) < 97);
});

test('a row of single words shrinks alike, because no other child can make room', () => {
  assert.deepEqual(row(['Cancel', 'Save', 'Publish']), [{ gives: 1 }, { gives: 1 }, { gives: 1 }]);
});

test('texts of several words give up what they have beyond their longest word', () => {
  // "In transit" can hardly get narrower, the longer text can.
  const [short, other] = row(['In transit', long]);
  assert.equal(other.gives, 1);
  assert.ok(short.gives > 0.3 && short.gives < 0.6, `${short.gives}`);
  // A text that gives almost nothing does not shrink.
  assert.ok(row(['A confirmation', 'a b c d e f', long])[0].gives > 0);
  assert.ok(row(['A verylongconfirmation', long])[0].keeps > 0);
});

test('in a row that is too narrow by far, no child ends up below zero, where Yoga would stop shrinking the others', () => {
  // The children that shrink are at most as wide as the row, and the words get no more than what is reserved for them. So this holds for every width of the row.
  for (const children of [
    [long, 'In transit', 'On Monday'],
    ['Status', long, 'In transit', 'On Monday'],
    ['Status', 'In transit', long, 'On Monday', 'By post'],
    ['Confirmation', 'Notifications', long, 'In transit']
  ]) {
    const parts = row(children),
      words = parts.reduce((sum, { keeps = 0 }) => sum + keeps / 100, 0),
      gives = parts.flatMap(({ gives }) => gives ?? []);
    const shortage = gives.length + words - 1;
    for (const factor of gives) assert.ok((shortage * factor) / gives.reduce((sum, value) => sum + value, 0) <= 1 + 1e-9, children.join(' | '));
  }
});

test('what consists of single words keeps its width: a button, a card, a column and a row of them', () => {
  const tree = elements([
    container('Row', 'root', ['button', 'card', 'column', 'words', 'text']),
    { id: 'button', component: 'Button', child: 'save', action: { event: { name: 'save' } } },
    text('save', 'Save'),
    { id: 'card', component: 'Card', child: 'new' },
    text('new', 'New'),
    container('Column', 'column', ['one', 'three']),
    text('one', 'One'),
    text('three', 'Three'),
    container('Row', 'words', ['a', 'b']),
    text('a', 'A'),
    text('b', 'B'),
    text('text', long)
  ]);
  for (const id of ['button', 'card', 'column', 'words']) assert.ok(given(component(tree, id)).keeps > 0, id);
  assert.deepEqual(given(component(tree, 'text')), { gives: 1 });
  // Inside of them the usual rules apply.
  assert.deepEqual(component(tree, 'three').style, { fontSize: 16 });
  const [empty, word] = row([container('Column', 'c', []), 'Status', long]);
  assert.deepEqual([empty, word], [{ keeps: 0 }, row(['Status', long])[0]]);
});

test('in React Native for Web, the browser itself keeps the longest word of every child', () => {
  const tree = elements([container('Row', 'root', ['word', 'text', 'column', 'bar']), text('word', 'Status'), text('text', long), container('Column', 'column', ['inner']), text('inner', long), bar], {
    os: 'web'
  });
  for (const id of ['word', 'text', 'column']) {
    const { flexShrink, minWidth, maxWidth } = component(tree, id).style;
    assert.deepEqual([flexShrink, minWidth, maxWidth], [1, 'auto', undefined], id);
  }
  // A field or bar may get narrower than its content, as in the web renderer.
  assert.deepEqual(component(tree, 'bar').style, { flexShrink: 1, minWidth: 0, flexGrow: 1, flexBasis: 160 });
});

test('the padding and border of a button count', () => {
  const button = { id: 'button', component: 'Button', child: 'label', action: { event: { name: 'go' } } };
  const share = style =>
    given(component(elements([container('Row', 'root', ['button', 'text']), button, text('label', 'OK'), text('text', long)], { variantStyles: { Button: { default: style } } }), 'button')).keeps;
  const plain = share(undefined);
  assert.ok(share({ padding: 16 }) > 1.5 * plain);
  for (const style of [{ paddingHorizontal: 16 }, { paddingLeft: 16, paddingRight: 16 }, { paddingStart: 16, paddingEnd: 16 }, { padding: 14, borderWidth: 2 }, { paddingLeft: 32 }])
    near(share(style), share({ padding: 16 }));
  // What is no number of pixels is left out.
  for (const style of [null, {}, { padding: '10%' }, { paddingVertical: 16 }]) assert.equal(share(style), plain);
});

test('a word ends where a line can break', () => {
  for (const word of ['Id', 'non\u2011breaking', '2026-12-25', '-5', 'a\u00a0b', 'x-', 'i i', 'x'.repeat(27)]) assert.ok(row([word, long])[0].keeps > 0, word);
  for (const words of ['one two', 'one\ntwo', 'e-mail', 'co\u00adoperate', 'left\u2013right', '\u4fdd\u5b58', '\u0e1a\u0e31\u0e19\u0e17', 'x'.repeat(28)])
    assert.ok(row([words, long])[0].gives > 0, words);
});

test('the size of a text and the widths of its letters count', () => {
  const [heading, body] = row([text('heading', 'Total', 'h1'), 'Total', long]);
  near(heading.keeps / body.keeps, 2);
  const [wide, narrow] = row(['WWWW', 'illi', long]);
  near(wide.keeps / narrow.keeps, 3, 0.1);
});

test('a very long text is measured without running out of stack', () => {
  assert.deepEqual(row(['Id', 'a '.repeat(5000).trim()])[1], { gives: 1 });
});

test('fields and progress bars take the room that is left in a row', () => {
  const grows = { flexShrink: 1, flexGrow: 1, flexBasis: 160 };
  for (const control of [field, bar]) {
    const tree = elements([container('Row', 'root', ['label', control.id]), text('label', 'Status'), control]);
    assert.deepEqual(component(tree, control.id).style, grows);
    assert.ok(given(component(tree, 'label')).keeps > 0);
  }
  // The same in a column or card of the row. The column takes the room, and the field is as wide as the column.
  const nested = elements([container('Row', 'root', ['label', 'column']), text('label', 'Status'), container('Column', 'column', ['card']), { id: 'card', component: 'Card', child: 'field' }, field]);
  const { flexDirection, ...style } = component(nested, 'column').style;
  assert.deepEqual([flexDirection, style], ['column', grows]);
  assert.deepEqual(component(nested, 'field').style, {});
});

test('a field or progress bar whose parent leaves its width open is 160 pixels wide, whatever is typed', () => {
  for (const align of ['start', 'center', 'end'])
    for (const name of ['', 'Ada', long]) {
      const tree = elements([container('Column', 'root', ['field', 'bar', 'row'], { align }), field, bar, container('Row', 'row', ['copy']), { ...field, id: 'copy' }], { data: { name, done: 1 } });
      for (const id of ['field', 'bar']) assert.deepEqual(component(tree, id).style, { width: 160, maxWidth: '100%' }, `${align} ${id}`);
      assert.deepEqual(component(tree, 'copy').style, { width: 160, flexShrink: 1 });
    }
  const stretched = elements([container('Column', 'root', ['field', 'bar']), field, bar]);
  for (const id of ['field', 'bar']) assert.deepEqual(component(stretched, id).style, {}, id);
});

test('what a column does not stretch is at most as wide as the column', () => {
  const items = ['row', 'card', 'button', 'text'],
    components = [
      container('Row', 'row', ['a', 'b']),
      text('a', long),
      text('b', long),
      { id: 'card', component: 'Card', child: 'c' },
      text('c', long),
      { id: 'button', component: 'Button', child: 'label', action: { event: { name: 'go' } } },
      text('label', 'Go'),
      text('text', long)
    ];
  const centered = elements([container('Column', 'root', items, { align: 'center' }), ...components]),
    stretched = elements([container('Column', 'root', items), ...components]);
  for (const id of items) {
    assert.equal(component(centered, id).style.maxWidth, '100%', id);
    assert.equal(component(stretched, id).style.maxWidth, undefined, id);
  }
});

test('a progress bar shows its label, which stays its accessible name', () => {
  const { props, children } = component(elements([container('Column', 'root', ['bar']), bar], { data: { done: 1 } }), 'bar');
  assert.deepEqual([props.accessibilityRole, props.accessibilityLabel, children.map(({ type }) => type), children[0].children], ['progressbar', 'Upload', ['Text', 'View'], ['Upload']]);
});

test('FIX-070: a progress bar is announced in whole percent, because React Native drops fractions', () => {
  const announced = (value, max, os) => {
    const { props, children } = component(elements([{ ...bar, id: 'root', max }], { data: { done: value }, os }), 'root');
    return [props.accessibilityValue, props['aria-valuemin'], props['aria-valuemax'], props['aria-valuenow'], children[1].children[0].props.style.width];
  };
  for (const os of ['android', 'ios']) {
    assert.deepEqual(announced(0.25, 1, os), [{ min: 0, max: 100, now: 25 }, undefined, undefined, undefined, '25%']);
    assert.deepEqual(announced(1, 4, os), [{ min: 0, max: 100, now: 25 }, undefined, undefined, undefined, '25%']);
    assert.deepEqual(announced(1.5, 1, os), [{ min: 0, max: 100, now: 100 }, undefined, undefined, undefined, '100%']);
    assert.deepEqual(announced('unknown', 1, os), [{ min: 0, max: 100 }, undefined, undefined, undefined, '0%']);
  }
  // React Native for Web reads other properties.
  assert.deepEqual(announced(0.25, 1, 'web'), [{ min: 0, max: 100, now: 25 }, 0, 100, 25, '25%']);
  assert.deepEqual(announced('unknown', 1, 'web').slice(1), [0, 100, undefined, '0%']);
});

test('an empty text takes no room, and an empty heading is not announced', () => {
  const tree = elements([container('Column', 'root', ['heading', 'missing', 'body']), text('heading', '', 'h1'), text('missing', { path: '/nothing' }), text('body', 'Body')]);
  for (const id of ['heading', 'missing']) {
    const { type, props, children } = component(tree, id);
    assert.deepEqual([type, props.accessibilityRole, props.accessible, props.style, children], ['View', undefined, undefined, undefined, []], id);
  }
  assert.deepEqual(
    all(tree)
      .filter(({ type }) => type === 'Text')
      .map(({ children }) => children),
    [['Body']]
  );
});

test('an extension, whose width is not known, still gets a part of the row beside a word', () => {
  const registry = new NativeComponentRegistry();
  registry.register(
    'chart',
    () => null,
    () => true
  );
  const tree = elements([container('Row', 'root', ['label', 'card']), text('label', 'Sales'), { id: 'card', component: 'Card', child: 'chart' }, { id: 'chart', component: 'chart' }], { registry });
  const [label, card] = ['label', 'card'].map(id => given(component(tree, id)));
  assert.ok(label.keeps > 50 && label.keeps < 70, `${label.keeps}`);
  assert.deepEqual(card, { gives: 1 });
});

test('the comparison of the shared layouts notices what is wrong with a place', () => {
  const reference = JSON.parse(readFileSync(new URL('../../../adapters/flutter/test/fixtures/dimensions.json', import.meta.url), 'utf8')),
    browser = Object.fromEntries(reference.cases.map(({ name, rects }) => [name, rects])),
    compare = (os, changes = {}) => compareLayouts(reference, { ...browser, ...changes }, os);
  assert.deepEqual(compare('web'), { summary: '235 components, 39 of 39 layouts as in the browser, 0 known differences', problems: [] });
  // With the places of the browser, the listed differences are wrong.
  for (const [os, listed] of [
    ['android', 5],
    ['ios', 8]
  ]) {
    const { summary, problems } = compare(os);
    assert.equal(summary, `235 components, ${39 - listed} of 39 layouts as in the browser, 0 known differences`);
    assert.equal(problems.length, listed);
    for (const problem of problems) assert.match(problem, /is as in the browser, so it is no longer a known difference/);
  }
  const wrong = (os, change) => compare(os, change).problems.filter(problem => !problem.includes('no longer a known difference'));
  const name = 'row, a word is not broken',
    { a, ...others } = browser[name];
  assert.deepEqual(wrong('ios', { [name]: others }), [`${name}: a is missing`]);
  assert.equal(compare('web', { [name]: others }).summary, '234 components, 38 of 39 layouts as in the browser, 0 known differences');
  assert.deepEqual(wrong('ios', { [name]: undefined }).length, 3);
  assert.deepEqual(wrong('ios', { [name]: { ...others, a: [a[0] + 0.9, ...a.slice(1)] } }), []);
  assert.deepEqual(wrong('ios', { [name]: { ...others, a: [a[0], a[1], 100, a[3]] } }), [`${name}: a is at [0, 0, 100, 120], in the browser at [${a.join(', ')}]`]);
  assert.match(wrong('ios', { [name]: { ...others, a: [NaN, 0, 0, 0] } })[0], /a is at \[NaN, 0, 0, 0]/);
  const known = 'row, two long texts share the width',
    places = browser[known];
  assert.deepEqual(wrong('ios', { [known]: { ...places, b: [200, 0, 200, 96] } }), [`${known}: b is outside the host`]);
  assert.deepEqual(wrong('ios', { [known]: { ...places, a: [0, 0, 40, 96] } }), [`${known}: a word of a is broken`]);
  assert.equal(compare('android', { [known]: { ...places, a: [0, 0, 180, 96] } }).summary, '235 components, 34 of 39 layouts as in the browser, 1 known differences');
  assert.equal(wrong('web', { [known]: { ...places, a: [0, 0, 40, 96] } }).length, 1);
});
