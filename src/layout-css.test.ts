import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const stylesheet = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

function findRule(css: string, selector: string): string {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`${escapedSelector}\\s*\\{([^}]*)\\}`))

  assert.ok(match, `Expected a CSS rule for ${selector}`)
  return match[1]
}

function findWideMediaBlock(css: string): string {
  const mediaStart = /@media\s*\(min-width:\s*(\d+)px\s*\)\s*\{/g
  let match: RegExpExecArray | null

  while ((match = mediaStart.exec(css)) !== null) {
    const breakpoint = Number(match[1])
    if (breakpoint !== 1680) continue

    let depth = 1
    let cursor = match.index + match[0].length
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === '{') depth += 1
      if (css[cursor] === '}') depth -= 1
      cursor += 1
    }

    assert.equal(depth, 0, 'Expected the wide-screen media query to be balanced')
    return css.slice(match.index + match[0].length, cursor - 1)
  }

  assert.fail('Expected the wide-screen enhancement at the 1680px breakpoint')
}

function pixelValue(rule: string, property: string): number {
  const match = rule.match(new RegExp(`${property}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`))
  assert.ok(match, `Expected ${property} to use an explicit pixel value`)
  return Number(match[1])
}

test('the 1680px breakpoint removes the fixed dashboard width cap', () => {
  const wideCss = findWideMediaBlock(stylesheet)
  const dashboardRule = findRule(wideCss, '.dashboard-shell')

  assert.match(dashboardRule, /width\s*:\s*100%(?:\s|;|$)/, 'Expected the wide dashboard to fill the available width')
  assert.match(dashboardRule, /max-width\s*:\s*none\b/, 'Expected the wide dashboard to remove its fixed cap')
  assert.doesNotMatch(dashboardRule, /(?:^|;)\s*(?:max-)?width\s*:\s*\d+(?:\.\d+)?px\b/)
})

test('the 1680px breakpoint keeps the enlarged 345px primary chart', () => {
  const wideCss = findWideMediaBlock(stylesheet)
  const chartRule = findRule(wideCss, '.chart-frame')
  const chartHeight = pixelValue(chartRule, 'height')

  assert.equal(chartHeight, 345)
})

test('the wide-screen enhancement preserves the dashboard width while allowing a responsive Wheel workspace', () => {
  assert.match(stylesheet, /@media\s*\(max-width:\s*1179px\s*\)/)
  assert.match(stylesheet, /body\s*\{[^}]*min-width:\s*0/s)
  assert.match(stylesheet, /\.app-shell\s*\{[^}]*min-width:\s*1180px/s)
  assert.match(stylesheet, /\.app-shell\.wheel-shell\s*\{[^}]*min-width:\s*0/s)
  assert.match(stylesheet, /\.app-shell\.radar-shell\s*\{[^}]*min-width:\s*0/s)
  assert.match(stylesheet, /@media\s*\(max-width:\s*1179px\s*\)[\s\S]*\.wheel-shell\s+\.topbar,\s*\.wheel-shell\s+\.dashboard-shell\s*\{[^}]*visibility:\s*visible/s)
  assert.match(stylesheet, /@media\s*\(max-width:\s*1179px\s*\)[\s\S]*\.radar-shell\s+\.topbar,\s*\.radar-shell\s+\.dashboard-shell\s*\{[^}]*visibility:\s*visible/s)
  assert.doesNotMatch(stylesheet, /(?:^|[;{])\s*zoom\s*:/m)
  assert.doesNotMatch(stylesheet, /transform\s*:\s*scale(?:3d|X|Y)?\s*\(/i)
})

test('Radar keeps cards and runtime facts responsive without changing the legacy desktop shell', () => {
  assert.match(stylesheet, /\.opportunity-card-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,minmax\(0,1fr\)\)/s)
  assert.match(stylesheet, /@media\s*\(max-width:\s*1179px\s*\)[\s\S]*\.opportunity-card-grid\s*\{[^}]*grid-template-columns:\s*1fr/s)
  assert.match(stylesheet, /@media\s*\(max-width:\s*620px\s*\)[\s\S]*\.opportunity-runtime[^}]*grid-template-columns:\s*1fr/s)
})

test('completed Radar layout collapses overview, filters, dimensions and actions at phone width', () => {
  assert.match(stylesheet, /\.opportunity-overview-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,minmax\(0,1fr\)\)/s)
  assert.match(stylesheet, /@media\s*\(max-width:\s*620px\s*\)[\s\S]*\.opportunity-overview-grid[^}]*grid-template-columns:\s*1fr/s)
  assert.match(stylesheet, /@media\s*\(max-width:\s*620px\s*\)[\s\S]*\.opportunity-filters[^}]*grid-template-columns:\s*repeat\(2,minmax\(0,1fr\)\)/s)
  assert.match(stylesheet, /@media\s*\(max-width:\s*620px\s*\)[\s\S]*\.opportunity-dimensions[^}]*grid-template-columns:\s*1fr/s)
  assert.match(stylesheet, /@media\s*\(max-width:\s*620px\s*\)[\s\S]*\.opportunity-card\s*>\s*footer[^}]*grid-template-columns:\s*1fr/s)
})

test('Radar keeps every workspace entry reachable on phone-sized screens', () => {
  assert.match(
    stylesheet,
    /@media\s*\(max-width:\s*620px\s*\)[\s\S]*\.radar-shell\s+\.mode-switcher\s*\{[^}]*flex-wrap:\s*wrap/s,
  )
  assert.match(
    stylesheet,
    /@media\s*\(max-width:\s*620px\s*\)[\s\S]*\.radar-shell\s+\.mode-switcher\s+button\s*\{[^}]*flex:\s*1\s+1\s+30%/s,
  )
})

test('Wheel defines scoped readable typography and touch target tokens', () => {
  const wheelShell = findRule(stylesheet, '.app-shell.wheel-shell')

  assert.match(wheelShell, /--wheel-body-size\s*:\s*16px/)
  assert.match(wheelShell, /--wheel-label-size\s*:\s*14px/)
  assert.match(wheelShell, /--wheel-caption-size\s*:\s*13px/)
  assert.match(wheelShell, /--wheel-control-height\s*:\s*42px/)
  assert.match(stylesheet, /\.wheel-field-grid label[^}]*font-size:\s*var\(--wheel-label-size\)/s)
  assert.match(stylesheet, /\.wheel-field-grid input[^}]*min-height:\s*var\(--wheel-control-height\)/s)
})

test('the advanced chart panel does not clip markers sitting on the first or last bar', () => {
  const rule = findRule(stylesheet, '.adv-chart-panel .chart-panel')

  assert.match(rule, /padding\s*:\s*0\b/, 'the advanced layout drops the chart padding')
  assert.match(rule, /overflow\s*:\s*visible/, 'without padding, overflow:hidden halves an edge marker')
})
