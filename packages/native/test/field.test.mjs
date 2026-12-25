// What a text field gets from the renderer while someone types.
import test from 'node:test';
import assert from 'node:assert/strict';
import { all, mount } from './support/elements.mjs';

const form = ({ mock }, { os = 'ios', path = '/code' } = {}) => {
  const field = (id, variant) => ({ id, component: 'TextField', label: id, value: { path }, ...(variant ? { variant } : {}) });
  mock.timers.enable({ apis: ['setTimeout'] });
  const surface = mount([{ id: 'root', component: 'Column', children: ['code', 'copy'] }, field('code'), field('copy')], { data: { code: 'A' }, os });
  const input = name => all(surface.render()).find(({ type, props }) => type === 'TextInput' && props.accessibilityLabel === name).props;
  return {
    /** Renders the form once, and tells what text a field gets, and in which property. */
    text(name) {
      const props = input(name);
      return ['value', 'defaultValue'].filter(key => key in props).map(key => `${key} ${props[key]}`);
    },
    type: (name, text) => input(name).onChangeText(text),
    wait: milliseconds => mock.timers.tick(milliseconds),
    receive: value => surface.receive({ updateDataModel: { surfaceId: 'main', path: '/code', value } }),
    change: (id, variant) => surface.receive({ updateComponents: { surfaceId: 'main', components: [field(id, variant)] } }),
    color: color => (surface.props.variantStyles = { TextField: { shortText: { color } } })
  };
};

// React Native for iOS writes the text of a field with a `value` once more after the first characters, and puts the cursor back. Of characters that arrive at
// that moment, some end up behind the cursor or get lost.
test('on iOS a field that someone types in keeps its earlier text until they pause', t => {
  const { text, type, wait } = form(t);
  assert.deepEqual(text('code'), ['defaultValue A']);
  for (const typed of ['A1', 'A12', 'A123', '', 'B', 'BC']) {
    type('code', typed);
    assert.deepEqual(text('code'), ['defaultValue A'], typed);
    wait(999);
    assert.deepEqual(text('code'), ['defaultValue A'], typed);
  }
  // React Native writes the text that a field has been given last when the style or the font size of the system changes. So it has to be the one that the field shows.
  wait(1);
  assert.deepEqual(text('code'), ['defaultValue BC']);
  type('code', 'BCD');
  assert.deepEqual(text('code'), ['defaultValue BC']);
  wait(1000);
  assert.deepEqual(text('code'), ['defaultValue BCD']);
});

test('on iOS a field gets a value when something other than typing has changed its text', t => {
  const { text, type, wait, receive } = form(t);
  const gets = value => {
    assert.deepEqual(text('code'), [`value ${value}`]);
    // From then on this is the text that it was given.
    assert.deepEqual(text('code'), [`defaultValue ${value}`]);
  };
  assert.deepEqual(text('code'), ['defaultValue A']);
  receive('B');
  gets('B');
  type('code', 'B1');
  assert.deepEqual(text('code'), ['defaultValue B']);
  // The same text as before, which the field no longer shows.
  receive('B');
  gets('B');
  wait(1000);
  assert.deepEqual(text('code'), ['defaultValue B']);
  // What the other field shows as well changes with every character there.
  for (const typed of ['B2', 'B23']) {
    type('copy', typed);
    gets(typed);
  }
  // What the field shows already is not written again.
  type('code', 'B234');
  receive('B234');
  assert.deepEqual(text('code'), ['defaultValue B23']);
});

test('on iOS a field whose text the data model refuses gets the earlier one back', t => {
  const { text, type } = form(t, { path: '/code/name' });
  assert.deepEqual(text('code'), ['defaultValue ']);
  assert.throws(() => type('code', 'X'), /parent does not exist/);
  assert.deepEqual(text('code'), ['value ']);
  assert.deepEqual(text('code'), ['defaultValue ']);
});

test('on iOS a field gets its present text together with another style, and when it becomes a larger one', t => {
  const { text, type, color, change } = form(t);
  type('code', 'A1');
  change('code', 'longText');
  assert.deepEqual(text('code'), ['value A1']);
  assert.deepEqual(text('code'), ['defaultValue A1']);
  change('code');
  text('code');
  type('code', 'A12');
  color('white');
  assert.deepEqual(text('code'), ['value A12']);
  assert.deepEqual(text('code'), ['defaultValue A12']);
  type('code', 'A123');
  // The same style in another object.
  color('white');
  assert.deepEqual(text('code'), ['defaultValue A12']);
});

test('on other platforms a field always has a value', t => {
  for (const os of ['android', 'web']) {
    const { text, type, receive } = form(t, { os });
    assert.deepEqual(text('code'), ['value A']);
    type('code', 'A1');
    assert.deepEqual(text('code'), ['value A1']);
    receive('B');
    assert.deepEqual(text('code'), ['value B']);
    t.mock.timers.reset();
  }
});
