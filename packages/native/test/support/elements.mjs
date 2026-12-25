// Renders a surface with a React that only keeps state, and returns the tree of elements that the renderer creates.
import { APP_MIXER_CATALOG, createReactNativeA2UIComponent } from '../../dist/index.js';

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })
};

export function elements(components, { data, registry, os = 'ios', onAction = () => {}, variantStyles } = {}) {
  const states = [],
    refs = [];
  let effects = [],
    state = 0,
    ref = 0;
  const Component = createReactNativeA2UIComponent(
    {
      ...React,
      useState(initial) {
        const at = state++;
        if (!(at in states)) states[at] = typeof initial === 'function' ? initial() : initial;
        return [states[at], value => (states[at] = typeof value === 'function' ? value(states[at]) : value)];
      },
      useRef: initial => (refs[ref++] ??= { current: initial }),
      useEffect: effect => effects.push(effect)
    },
    { View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', Platform: { OS: os } },
    registry
  );
  const send = (receive, message) => receive({ version: 'v0.9.1', ...message });
  const props = {
    onAction,
    variantStyles,
    onError(error) {
      throw error;
    },
    subscribe(receive) {
      send(receive, { createSurface: { surfaceId: 'main', catalogId: APP_MIXER_CATALOG } });
      if (data) send(receive, { updateDataModel: { surfaceId: 'main', value: data } });
      send(receive, { updateComponents: { surfaceId: 'main', components } });
    }
  };
  const render = () => {
    state = ref = 0;
    effects = [];
    return Component(props);
  };
  render();
  for (const effect of effects) effect();
  return render();
}

/** The elements of a tree in the order in which they are drawn. */
export const all = element => (element && typeof element === 'object' ? [element, ...element.children.flatMap(all)] : []);

/** The element of a component, with its styles merged. */
export function component(tree, id) {
  const element = all(tree).find(({ props }) => props.testID === id);
  return element && { ...element, style: styleOf(element) };
}

export const styleOf = ({ props }) => Object.assign({}, ...[props.style ?? {}].flat(9).filter(Boolean));
