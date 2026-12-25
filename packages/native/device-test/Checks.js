// The screen behind "More checks" in App.js. It first compares the shared layouts with the places that the web renderer gives their
// components in a browser. Then it shows a form that android-smoke.py and MixerDeviceUITests.swift look at and use.
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import { APP_MIXER_CATALOG, createReactNativeA2UIComponent } from './app-mixer';
import reference from './dimensions.json';
import { compareLayouts } from './layout-parity';

const surface = (components, data) => receive => {
  receive({ version: 'v0.9.1', createSurface: { surfaceId: 'main', catalogId: APP_MIXER_CATALOG } });
  if (data) receive({ version: 'v0.9.1', updateDataModel: { surfaceId: 'main', value: data } });
  receive({ version: 'v0.9.1', updateComponents: { surfaceId: 'main', components } });
};

/** The layouts of the reference in its font, in which every character is a square. A larger system font does not change them. */
const layouts = reference.cases.map(({ name, direction = 'ltr', components }) => {
  const nodes = new Map(),
    keep = id => node => {
      if (node) nodes.set(id, node);
      else nodes.delete(id);
    },
    Tracked = ({ ...props }) => <View {...props} ref={props.testID ? keep(props.testID) : undefined} />,
    TrackedText = ({ style, ...props }) => (
      <Text
        {...props}
        ref={props.testID ? keep(props.testID) : undefined}
        allowFontScaling={false}
        style={[style, { fontFamily: 'Box', lineHeight: style.fontSize * 1.5, includeFontPadding: false }]}
      />
    );
  return { name, direction, components, nodes, keep, Renderer: createReactNativeA2UIComponent(React, { View: Tracked, Text: TrackedText, Platform }), subscribe: surface(components) };
});
const host = ' host';
const place = (node, { left, top }) => {
  const rect = node.getBoundingClientRect();
  return [rect.left - left, rect.top - top, rect.width, rect.height];
};

function LayoutParity({ onError }) {
  const [result, setResult] = useState();
  useEffect(() => {
    if (result) return;
    let tries = 0;
    const timer = setInterval(() => {
      // The renderers show their components in a later pass. After ten seconds, whatever is missing is reported.
      if (++tries < 100 && !layouts.every(({ components, nodes }) => nodes.has(host) && components.every(({ id }) => nodes.has(id)))) return;
      clearInterval(timer);
      const places = {};
      for (const { name, nodes } of layouts) {
        const origin = nodes.get(host)?.getBoundingClientRect();
        if (origin) places[name] = Object.fromEntries([...nodes].filter(([id]) => id !== host).map(([id, node]) => [id, place(node, origin)]));
      }
      const compared = compareLayouts(reference, places, Platform.OS);
      console.log(`layout parity: ${compared.summary}`);
      for (const problem of compared.problems) console.log(`layout parity problem: ${problem}`);
      setResult(compared);
    }, 100);
    return () => clearInterval(timer);
  }, [result]);
  if (result)
    return (
      <View>
        <Text allowFontScaling={false}>{`${result.problems.length ? 'FAIL ' : ''}layout parity: ${result.summary}`}</Text>
        {result.problems.slice(0, 20).map(problem => (
          <Text key={problem} allowFontScaling={false}>{`FAIL ${problem}`}</Text>
        ))}
      </View>
    );
  return (
    <View style={{ width: reference.width }}>
      {layouts.map(({ name, direction, keep, Renderer, subscribe }) => (
        <View key={name} ref={keep(host)} style={{ direction }}>
          <Renderer subscribe={subscribe} onError={onError} />
        </View>
      ))}
    </View>
  );
}

const Renderer = createReactNativeA2UIComponent(React, { View, Text, TextInput, Pressable, Platform });
const subscribeForm = surface(
  [
    { id: 'root', component: 'Column', children: ['line', 'status', 'fields', 'upload', 'centre'] },
    { id: 'line', component: 'Text', text: 'One line' },
    { id: 'status', component: 'Row', align: 'start', children: ['label', 'message'] },
    { id: 'label', component: 'Text', text: 'Status' },
    { id: 'message', component: 'Text', text: 'The parcel left the warehouse this morning and arrives on Monday' },
    { id: 'fields', component: 'Row', align: 'start', children: ['order', 'number'] },
    { id: 'order', component: 'Text', text: 'Order' },
    { id: 'number', component: 'TextField', label: 'Order number', value: { path: '/number' } },
    { id: 'upload', component: 'Row', align: 'start', children: ['photo', 'bar'] },
    { id: 'photo', component: 'Text', text: 'Photo' },
    { id: 'bar', component: 'Progress', label: 'Upload', value: { path: '/uploaded' }, max: 1 },
    { id: 'centre', component: 'Column', align: 'center', children: ['code', 'send'] },
    { id: 'code', component: 'TextField', label: 'Code', value: { path: '/code' } },
    { id: 'send', component: 'Button', child: 'go', action: { event: { name: 'send', context: { code: { path: '/code' } } } } },
    { id: 'go', component: 'Text', text: 'Send' }
  ],
  { number: '', code: '', uploaded: 0.25 }
);

/** Temporary: fields that show how often very fast typing arrives out of order on iOS. */
function Fields() {
  const [value, setValue] = useState('');
  return (
    <View>
      <TextInput accessibilityLabel="Plain" style={{ width: 160 }} />
      <TextInput accessibilityLabel="Controlled" style={{ width: 160 }} value={value} onChangeText={setValue} />
      <Renderer subscribe={subscribeForm} onAction={() => {}} />
    </View>
  );
}
function Typing() {
  const [round, setRound] = useState(0);
  return (
    <View>
      <Pressable accessibilityRole="button" style={{ padding: 8 }} onPress={() => setRound(round + 1)}>
        <Text>New fields</Text>
      </Pressable>
      <Fields key={round} />
    </View>
  );
}

export default function Checks() {
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  const [typing, setTyping] = useState(false);
  const onError = problem => setError(`FAIL renderer: ${problem?.message ?? problem}`);
  if (typing) return <Typing />;
  return (
    <View>
      <LayoutParity onError={onError} />
      <View testID="form-host">
        <Renderer subscribe={subscribeForm} onError={onError} onAction={event => setSent(`Sent ${event?.action?.context?.code}`)} />
      </View>
      <Text allowFontScaling={false}>{sent}</Text>
      <Text allowFontScaling={false}>{error}</Text>
      {Platform.OS === 'ios' && (
        <Pressable accessibilityRole="button" style={{ padding: 8 }} onPress={() => setTyping(true)}>
          <Text>Measure typing</Text>
        </Pressable>
      )}
    </View>
  );
}
