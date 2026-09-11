/**
 * Guards against a slow response overwriting a newer one.
 *
 * Refreshes can overlap — a manual refresh landing while an interval refresh is still in
 * flight — and the network gives no ordering guarantee. Without a fence the older reply
 * wins whenever it happens to arrive last, and the page silently shows stale data that
 * looks current.
 */
export interface RequestFence {
  begin(): number
  isCurrent(requestId: number): boolean
  invalidate(): void
}

export function createRequestFence(): RequestFence {
  let generation = 0
  return {
    begin: () => ++generation,
    isCurrent: (requestId) => requestId === generation,
    invalidate: () => { generation += 1 },
  }
}
