// Renders a surface with a React that only keeps state, and returns the tree of elements that the renderer creates.
import { APP_MIXER_CATALOG, createReactNativeA2UIComponent } from '../../dist/index.js';

/** Shows a surface. `render()` returns its elements, `receive()` gives it another message, and the host can change its `props`. Its components have to stay the same, because state belongs to a place in the tree. */
export function mount(components, { data, registry, os = 'ios', onAction = () => {}, variantStyles } = {}) {
  const hooks = [];
  let at = 0,
    effects = [],
    receive;
  const Component = createReactNativeA2UIComponent(
    {
      createElement: (type, props, ...children) => (typeof type === 'function' ? type({ ...props, children: children.flat() }) : { type, props: props ?? {}, children: children.flat() }),
      useState(initial) {
        const hook = (hooks[at++] ??= { value: initial });
        const set = value => {
          hook.value = typeof value === 'function' ? value(hook.value) : value;
        };
        return [hook.value, set];
      },
      useRef: initial => (hooks[at++] ??= { current: initial }),
      useEffect(effect, dependencies) {
        const hook = (hooks[at++] ??= {});
        if (hook.dependencies && dependencies.every((value, index) => Object.is(value, hook.dependencies[index]))) return;
        hook.dependencies = dependencies;
        effects.push(() => {
          hook.cleanup?.();
          hook.cleanup = effect();
        });
      }
    },
    { View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', Platform: { OS: os } },
    registry
  );
  const props = {
    onAction,
    variantStyles,
    onError(error) {
      throw error;
    },
    subscribe(listener) {
      receive = message => listener({ version: 'v0.9.1', ...message });
      receive({ createSurface: { surfaceId: 'main', catalogId: APP_MIXER_CATALOG } });
      if (data) receive({ updateDataModel: { surfaceId: 'main', value: data } });
      receive({ updateComponents: { surfaceId: 'main', components } });
    }
  };
  /** What the renderer returns, before and after its effects have run. */
  const render = () => {
    at = 0;
    const tree = Component(props);
    for (const effect of effects.splice(0)) effect();
    return tree;
  };
  render();
  return { render, props, receive: message => receive(message) };
}

/** The elements of a surface that has been shown. */
export const elements = (components, options) => mount(components, options).render();

/** The elements of a tree in the order in which they are drawn. */
export const all = element => (element && typeof element === 'object' ? [element, ...element.children.flatMap(all)] : []);

/** The element of a component, with its styles merged. */
export function component(tree, id) {
  const element = all(tree).find(({ props }) => props.testID === id);
  return element && { ...element, style: styleOf(element) };
}

export const styleOf = ({ props }) => Object.assign({}, ...[props.style ?? {}].flat(9).filter(Boolean));
