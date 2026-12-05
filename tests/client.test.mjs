/**
 * Client-half surface: which slots the browser bundle fills, and what the one
 * sidebar entry it adds actually does.
 *
 * The bundle is loaded the way the app loads it — through the module loader's
 * `factory(require)` — with a stub React, a stub slot host and a stub document,
 * so the test sees the real registration options and the real element tree
 * without a browser.
 *
 * It guards the things a UI regression would otherwise only show up as "the row
 * is missing" much later:
 *
 *   1. The sidebar entry lives in the More menu (`sidebar.panellist.actions`)
 *      and nothing registers into the foot's action strip
 *      (`sidebar.footer.action`), whose single non-wrapping row used to push
 *      other plugins' actions out of the sidebar.
 *   2. Clicking it closes the menu first, then lands on the Presets tab — and
 *      still does that when the tab appears a few frames late.
 *   3. Both degraded hosts work: no menu primitive, and no `pluginNavigation`.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

const TAB_SELECTOR = '[role="tab"][id$="-bundle-presets"]'
const TAB_SELECTOR_FALLBACK = '[id$="-bundle-presets"][role]'

/** Minimal React: enough for the element trees this bundle builds. */
function makeReact() {
  const Fragment = Symbol('Fragment')
  return {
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
}

/**
 * Load the bundle and apply it to a stub slot host.
 *
 * @param {object} [options]
 * @param {string} [options.language] navigator.language seen by the bundle
 * @param {boolean} [options.failPrimitives] make the primitives require throw
 * @param {number} [options.tabAfter] how many null answers before the tab exists
 * @param {boolean} [options.tabNever] never render the tab (give-up path)
 * @param {object} [options.navigation] `pluginNavigation`; `null` removes it
 * @param {object} [options.locale] fake locale service (register/bind/resolveText)
 */
function load(options = {}) {
  const opts = { language: 'zh-CN', tabAfter: 0, tabNever: false, ...options }
  const react = makeReact()
  const calls = []
  const registrations = []
  const warnings = []
  const selectors = []
  const clock = { ms: 0 }

  const requireStub = specifier => {
    if (specifier === 'react') return react
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives') {
      if (opts.failPrimitives === true) throw new Error('primitives unavailable')
      return { MenuItemButton: props => react.createElement('MenuItemButton', props) }
    }
    throw new Error(`unexpected require(${specifier})`)
  }

  const button = {
    click: () => calls.push('tab-click'),
    focus: () => calls.push('tab-focus'),
  }
  let answers = 0
  const document = {
    querySelector(selector) {
      selectors.push(selector)
      if (selector !== TAB_SELECTOR) return null
      if (opts.tabNever === true) return null
      answers += 1
      return answers > opts.tabAfter ? button : null
    },
  }

  const window = {
    __ModuleLoader__: { load: ({ factory }) => { entry = factory(requireStub) } },
    // One animation frame is 16 ms, as on a 60 Hz display.
    requestAnimationFrame: next => { clock.ms += 16; next() },
  }
  const performance = { now: () => clock.ms }
  const console = { warn: (...parts) => warnings.push(parts.join(' ')) }

  let entry
  const factory = new Function(
    'window', 'document', 'navigator', 'performance', 'console',
    `${source}\nreturn undefined`,
  )
  factory(window, document, { language: opts.language, languages: [opts.language] }, performance, console)
  assert.ok(entry !== undefined, 'the module loader entry was never loaded')

  const ctx = {
    effect: () => {},
    get(name) {
      if (name === 'locale') return opts.locale
      if (name === 'layout') return { selectPanel: panel => calls.push(`panel:${panel}`) }
      if (name === 'pluginNavigation') {
        if (opts.navigation === null) return undefined
        if (opts.navigation !== undefined) return opts.navigation
        return { openList: () => calls.push('openList') }
      }
      return undefined
    },
    slots: {
      inject: (name, register) => { register() },
      register(options_, component) {
        registrations.push({ options: options_, component })
        return { dispose() {} }
      },
    },
  }
  entry.apply(ctx)

  return { registrations, calls, warnings, selectors, button }
}

/**
 * Render the row the sidebar would render, down to the element that owns the
 * click: the host `MenuItemButton` stub, or the fallback `<button>`.
 */
function renderRow(loaded, ownerProps = {}) {
  const menu = loaded.registrations.find(item => item.options.name === 'sidebar.panellist.actions')
  assert.ok(menu !== undefined, 'no sidebar.panellist.actions registration')
  // The registration returns `<PresetsMenuRow …/>`; render the component to get
  // the element that owns the click (the primitive stub, or the fallback button).
  const wrapper = menu.component({ entries: [], onOpen: () => {}, onPinnedChange: () => {}, ...ownerProps })
  const row = wrapper.type(wrapper.props)
  const host = typeof row.type === 'function' ? row.type(row.props) : row
  return { menu, row, host }
}

// ---------------------------------------------------------------------------
// 1. Registration surface
// ---------------------------------------------------------------------------
{
  const { registrations } = load()
  const names = registrations.map(item => item.options.name)

  assert.deepEqual(
    [...new Set(names)].sort(),
    ['plugins.tab', 'sidebar.panellist.actions'],
    `the client must fill exactly the Plugins tab and the More menu, got ${JSON.stringify(names)}`,
  )
  assert.equal(names.includes('sidebar.footer.action'), false,
    'the foot action strip must stay empty: one 100%-wide row there hides every other action')
  assert.equal(source.includes('sidebar.footer.action'), false)
  assert.equal(source.includes('dbp-fly'), false, 'the removed flyout left its styles behind')

  const menu = registrations.find(item => item.options.name === 'sidebar.panellist.actions')
  assert.equal(menu.options.id, 'bundle-presets')
  assert.equal(menu.options.order, 40)
  assert.equal(menu.options.locale, 'dshBundlePresets')
  assert.equal(/[…]$/.test(source.match(/menuRow: '([^']*)'/)[1]), false, 'the row label keeps a trailing ellipsis')
}

// ---------------------------------------------------------------------------
// 2. The row: host primitive, localized label, tolerant owner props
// ---------------------------------------------------------------------------
{
  const loaded = load()
  const { host } = renderRow(loaded)
  assert.equal(host.type, 'MenuItemButton', 'the row should use the host menu primitive')
  assert.equal(host.props.children, '插件组合预设')
  assert.equal(host.props.icon.type(host.props.icon.props).type, 'svg', 'the row needs its glyph')
}

// ---------------------------------------------------------------------------
// 3. Click: menu closes first, then navigation, then the tab is selected+focused
// ---------------------------------------------------------------------------
{
  const loaded = load()
  const order = []
  const { host } = renderRow(loaded, { onDismiss: () => order.push('dismiss') })
  host.props.onSelect()

  assert.deepEqual(loaded.calls, ['openList', 'tab-click', 'tab-focus'])
  assert.deepEqual(order, ['dismiss'])
  assert.equal(loaded.selectors[0], TAB_SELECTOR, 'the documented tab selector is the one queried')
}

// ---------------------------------------------------------------------------
// 4. A tab that renders a few frames late is still selected
// ---------------------------------------------------------------------------
{
  const loaded = load({ tabAfter: 3 })
  renderRow(loaded).host.props.onSelect()
  assert.deepEqual(loaded.calls, ['openList', 'tab-click', 'tab-focus'])
  assert.equal(loaded.warnings.length, 0)
}

// ---------------------------------------------------------------------------
// 5. A tab that never renders gives up after the budget, with one warning
// ---------------------------------------------------------------------------
{
  const loaded = load({ tabNever: true })
  renderRow(loaded).host.props.onSelect()
  assert.equal(loaded.calls.includes('tab-click'), false)
  assert.equal(loaded.warnings.length, 1)
  assert.match(loaded.warnings[0], /did not render the Presets tab/)
  // ~3 s at 16 ms per frame; allow slack but prove it is time-bounded.
  assert.ok(loaded.selectors.length < 400, `polled ${loaded.selectors.length} times without a bound`)
}

// ---------------------------------------------------------------------------
// 6. No menu primitive: a plain menuitem still dismisses and navigates
// ---------------------------------------------------------------------------
{
  const dismissed = []
  const loaded = load({ failPrimitives: true })
  const { host } = renderRow(loaded, { onDismiss: () => dismissed.push('dismiss') })
  assert.equal(host.type, 'button')
  assert.equal(host.props.role, 'menuitem')
  host.props.onClick()
  assert.deepEqual(dismissed, ['dismiss'])
  assert.deepEqual(loaded.calls, ['openList', 'tab-click', 'tab-focus'])
  assert.equal(loaded.warnings.some(line => line.includes('menu primitives unavailable')), true)
}

// ---------------------------------------------------------------------------
// 7. No `pluginNavigation`: fall back to the layout's panel selection
// ---------------------------------------------------------------------------
{
  const loaded = load({ navigation: null })
  renderRow(loaded).host.props.onSelect()
  assert.deepEqual(loaded.calls, ['panel:plugins', 'tab-click', 'tab-focus'])
}

// ---------------------------------------------------------------------------
// 8. Owner props are optional: no `onDismiss` must not throw
// ---------------------------------------------------------------------------
{
  const loaded = load()
  const { host } = renderRow(loaded, { onDismiss: undefined })
  assert.doesNotThrow(() => host.props.onSelect())
  assert.deepEqual(loaded.calls, ['openList', 'tab-click', 'tab-focus'])
}

// ---------------------------------------------------------------------------
// 9. The label follows the host locale, not a hardcoded string
// ---------------------------------------------------------------------------
{
  const en = load({ language: 'en-US' })
  assert.equal(renderRow(en).host.props.children, 'Bundle presets')

  const locale = {
    register: () => () => {},
    bind: () => key => `«${key}»`,
    resolveText: value => value,
  }
  const bound = load({ locale })
  assert.equal(renderRow(bound).host.props.children, '«menuRow»',
    'a bound namespace must win over the bundled fallback dictionary')
}

console.log('client.test.mjs: all assertions passed')
