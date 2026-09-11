# Quick Dashboard UI/UX — TDD Evidence

## Source and journeys

No plan file was supplied. The journeys were derived from the two user-provided screenshots:

1. A user can compare all three ETFs and understand the buy, sell, and neutral evidence mix without opening details.
2. A user can expand one ETF and follow the decision chain from evidence state to impact, conclusion, action, and invalidation.
3. A keyboard user can enter and leave the modal without losing focus.

## RED → GREEN evidence

| Guarantee | Test target | RED evidence | GREEN evidence |
|---|---|---|---|
| Overview and detail use the same explicit buy/sell/neutral composition | `QuickDashboard.test.ts` | Expected `买方 3 · 卖方 0 · 中性 3`; old UI omitted zero-direction evidence | Relevant suite passes |
| Heading summarizes opportunities instead of repeating ticker symbols | `QuickDashboard.test.ts` | Expected `3 个标的 · 1 个机会形成中`; old UI rendered `SPY · QQQ · SMH` | Relevant suite passes |
| Detail exposes decision reason and moves technical metadata into a disclosure | `QuickDashboard.test.ts` | Decision readout and `数据与计算说明` were missing | Relevant suite passes |
| Each evidence card explains current value, reference condition, and impact | `QuickDashboard.test.ts` | Six value/condition labels and impact copy were missing | Relevant suite passes |
| Triggered evidence is ordered sell, then buy, before neutral background metrics | `QuickDashboard.test.ts` | SPY rendered buy evidence before sell evidence | Relevant suite passes |
| Setup status is expressed in Chinese | `QuickDashboard.test.ts` | Status badge rendered `Setup` | Relevant suite passes |
| Modal focus trap includes native disclosure and form controls | `QuickDashboard.test.ts` | `summary` could be skipped by the focus trap selector | Relevant suite passes |

RED command:

```text
node --import tsx --test src/components/QuickDashboard.test.ts
tests 12, pass 6, fail 6
```

GREEN commands:

```text
node --import tsx --test src/components/QuickDashboard.test.ts src/layout-css.test.ts
tests 16, pass 16, fail 0

npm test
tests 463, pass 463, fail 0

npm run build
TypeScript and Vite production build passed
```

## Browser verification

Chrome automation checked 2320×1100 and 1440×1000 viewports:

- Three overview cards rendered with no horizontal overflow.
- The dialog received focus when opened.
- Escape closed the dialog and restored focus to `查看 QQQ 详细证据`.
- The close control measured 44×44 CSS pixels.
- Triggered evidence appeared before four neutral background metrics.

## Coverage and gaps

The repository does not expose a coverage script, so no new numeric coverage result was produced. Structural component tests, the full 463-test suite, the production build, and a browser interaction pass are green. The existing application intentionally replaces the full dashboard below its desktop breakpoint; mobile application reflow remains outside this change.
