/**
 * Client-half surface: which slots the browser bundle fills, and what the one
 * sidebar entry it adds actually does.
 *
 * The bundle is loaded the way the app loads it — through the module loader's
 * `factory(require)` — with a stub React and a stub slot host, so the test sees
 * the real registration options and the real rendered element tree without a
 * browser. It guards two things a UI regression would otherwise only show up as
 * "the row is missing" much later:
 *
 *   1. The sidebar entry lives in the More menu (`sidebar.panellist.actions`)
 *      and nothing registers into the foot's action strip
 *      (`sidebar.footer.action`), whose single non-wrapping row used to push
 *      other plugins' actions out of the sidebar.
 *   2. Clicking it closes the menu first and then lands on the Presets tab.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** Minimal React: enough for the element trees this bundle builds. */
const Fragment = Symbol('Fragment')
const react = {
  Fragment,
  createElement(type, props, ...children) {
    const merged = { ...(props ?? {}) }
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    return { type, props: merged }
  },
  useCallback: fn => fn,
  useEffect: () => {},
  useRef: value => ({ current: value }),
  useState: initial => [initial, () => {}],
}

const primitives = {
  MenuItemButton: props => react.createElement('MenuItemButton', props),
}

const requireStub = specifier => {
  if (specifier === 'react') return react
  if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`unexpected require(${specifier})`)
}

/** Load the bundle and apply it to a stub slot host. */
function load() {
  let entry
  const window = {
    __ModuleLoader__: { load: ({ factory }) => { entry = factory(requireStub) } },
    requestAnimationFrame: fn => fn(),
  }
  const clicks = []
  const tabButton = { click: () => clicks.push('tab') }
  const document = { querySelector: () => tabButton }

  const registrations = []
  const injected = []
  const ctx = {
    effect: () => {},
    get(name) {
      if (name === 'locale') return undefined
      if (name === 'layout') return { selectPanel: panel => injected.push(`panel:${panel}`) }
      if (name === 'pluginNavigation') return { openList: () => injected.push('openList') }
      return undefined
    },
    slots: {
      inject(name, register) { register() },
      register(options, component) {
        registrations.push({ options, component })
        return { dispose() {} }
      },
    },
  }

  const factory = new Function('window', 'document', 'navigator', `${source}\nreturn undefined`)
  factory(window, document, { language: 'zh-CN', languages: ['zh-CN'] })
  assert.ok(entry !== undefined, 'the module loader entry was never loaded')
  entry.apply(ctx)
  return { registrations, injected, clicks }
}

const { registrations, injected, clicks } = load()
const names = registrations.map(item => item.options.name)

assert.deepEqual(
  [...new Set(names)].sort(),
  ['plugins.tab', 'sidebar.panellist.actions'],
  `the client must fill exactly the Plugins tab and the More menu, got ${JSON.stringify(names)}`,
)
assert.equal(names.includes('sidebar.footer.action'), false,
  'the foot action strip must stay empty: one 100%-wide row there hides every other action')

const menu = registrations.find(item => item.options.name === 'sidebar.panellist.actions')
assert.equal(menu.options.id, 'bundle-presets')
assert.equal(menu.options.order, 40)
assert.equal(menu.options.locale, 'dshBundlePresets')

// Render the row the sidebar would render inside its Menu, then click it.
const dismissed = []
const wrapper = menu.component({ onDismiss: () => dismissed.push('dismiss'), entries: [] })
const MenuItemButton = wrapper.type(wrapper.props).type
assert.equal(MenuItemButton, primitives.MenuItemButton, 'the row should use the host menu primitive')
const element = MenuItemButton(wrapper.type(wrapper.props).props)
assert.equal(element.type, 'MenuItemButton')
assert.equal(element.props.children, '插件组合预设')
const glyph = element.props.icon
assert.equal(typeof glyph?.type, 'function', 'the row needs its glyph component')
assert.equal(glyph.type(glyph.props).type, 'svg', 'the glyph renders an inline svg')
assert.equal(typeof element.props.onSelect, 'function')

element.props.onSelect()
assert.deepEqual(dismissed, ['dismiss'], 'the menu closes before navigating')
assert.deepEqual(injected, ['openList'], 'navigation goes through pluginNavigation.openList')
assert.deepEqual(clicks, ['tab'], 'the Presets tab is selected after the page renders')

// The removed foot row must not leave its styles behind.
assert.equal(source.includes('sidebar.footer.action'), false)
assert.equal(source.includes('dbp-fly'), false)

console.log('client.test.mjs: all assertions passed')
