import type { RadarCommitmentDto } from '../../api/radar'

export type AttentionKind = 'EXIT_TRIGGERED' | 'UNGUARDED' | 'REVIEW_OVERDUE'

export interface AttentionItem {
  readonly kind: AttentionKind
  readonly commitmentId: string
  readonly ticker: string
  readonly detail: string
}

/**
 * What actually needs the user today, ordered by consequence.
 *
 * The page is designed to be empty here on most days. That is the point: a banner that
 * lights up every morning stops being read within a fortnight, so only these three
 * states qualify, and each one is something the user must decide rather than merely
 * notice.
 *
 * `UNGUARDED` outranks an overdue review because it is the silent one. A commitment
 * whose exit check never ran looks identical on the card to one whose stop simply has
 * not been hit, and in the meantime nothing is watching the position at all.
 */
export function deriveAttentionItems(
  commitments: readonly RadarCommitmentDto[],
): readonly AttentionItem[] {
  const open = commitments.filter((commitment) => commitment.status === 'OPEN')
  const items: AttentionItem[] = []

  for (const commitment of open) {
    const triggered = commitment.events.find((event) => event.kind === 'EXIT_RULE_TRIGGERED')
    if (triggered) {
      items.push({
        kind: 'EXIT_TRIGGERED',
        commitmentId: commitment.id,
        ticker: commitment.ticker,
        detail: triggered.note ?? '预先承诺的出场条件已满足',
      })
    }
  }

  for (const commitment of open) {
    if (commitment.exitRule.kind === 'NONE') continue
    if (commitment.events.some((event) => event.kind === 'EXIT_RULE_TRIGGERED')) continue
    if (commitment.latestCheck === null) {
      items.push({
        kind: 'UNGUARDED',
        commitmentId: commitment.id,
        ticker: commitment.ticker,
        detail: '每日检查从未运行过——出场规则当前没有在看着',
      })
    } else if (commitment.latestCheck.status === 'INSUFFICIENT_DATA') {
      items.push({
        kind: 'UNGUARDED',
        commitmentId: commitment.id,
        ticker: commitment.ticker,
        detail: `${commitment.latestCheck.sessionDate} 检查未能完成：${commitment.latestCheck.reason}`,
      })
    }
  }

  for (const commitment of open) {
    if (commitment.reviewOverdueDays <= 0) continue
    items.push({
      kind: 'REVIEW_OVERDUE',
      commitmentId: commitment.id,
      ticker: commitment.ticker,
      detail: `复核已逾期 ${commitment.reviewOverdueDays} 天（应于 ${commitment.nextReviewDate}）`,
    })
  }

  return items
}

export function attentionKindLabel(kind: AttentionKind): string {
  switch (kind) {
    case 'EXIT_TRIGGERED': return '出场条件已触发'
    case 'UNGUARDED': return '没有被守着'
    case 'REVIEW_OVERDUE': return '复核逾期'
  }
}
