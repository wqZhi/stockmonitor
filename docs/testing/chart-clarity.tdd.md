# Chart clarity TDD evidence

## User journey

A beginner should be able to distinguish the solid price line from the dashed VWAP line, understand that VWAP is not a forecast, and interpret realized volatility as the magnitude of price movement rather than market direction.

## RED

- Command: `node --import tsx --test src/components/PriceChart.test.ts`
- Result before implementation: 11 tests, 8 passed, 3 failed.
- Expected failures covered the missing plain-language series legend, volatility explanation, visible range, and range-specific calculation wording.

## GREEN

- Targeted component tests: 11/11 passed.
- Full test suite: 268/268 passed.
- TypeScript: `npx --no-install tsc --noEmit` passed.
- Production build: `npm run build` passed.

## Coverage

- Repository: 91.43% lines, 82.45% branches, 88.05% functions.
- `PriceChart.tsx`: 98.85% lines, 89.04% branches, 96.00% functions.

## Browser verification

- Confirmed the price/VWAP legend is visible and sequential.
- Confirmed the VWAP line renders dashed and is labelled as not being a prediction.
- Confirmed the volatility panel shows its visible range, overall trend, calculation window, and directionless explanation.
- No browser console errors or observed label overlap at 1920px viewport width.
