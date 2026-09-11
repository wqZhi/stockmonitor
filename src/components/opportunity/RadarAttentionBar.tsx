import { attentionKindLabel, deriveAttentionItems } from './radar-attention'
import type { RadarCommitmentDto } from '../../api/radar'

export interface RadarAttentionBarProps {
  readonly commitments: readonly RadarCommitmentDto[]
  readonly onOpenCommitments: () => void
}

/**
 * The only thing above the candidate list, and only when something is actually wrong.
 *
 * Rendering nothing on a quiet day is the feature. Whatever occupies this position gets
 * read first, so it has to be reserved for the three states that require a decision —
 * anything routine placed here trains the eye to skip it.
 */
export function RadarAttentionBar(props: RadarAttentionBarProps) {
  const items = deriveAttentionItems(props.commitments)
  if (items.length === 0) return null

  return (
    <section className="radar-attention" role="alert" aria-label="需要你处理">
      <header>
        <h2>需要你处理</h2>
        <span>{items.length} 项</span>
      </header>
      <ul>
        {items.map((item) => (
          <li key={`${item.kind}-${item.commitmentId}`} className={`radar-attention-${item.kind.toLowerCase()}`}>
            <strong>{item.ticker}</strong>
            <span className="radar-attention-kind">{attentionKindLabel(item.kind)}</span>
            <span className="radar-attention-detail">{item.detail}</span>
            <button type="button" onClick={props.onOpenCommitments}>去处理</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
