import type { Direction, SignalStage } from '../types'

const directionCopy: Record<Direction, string> = {
  BUY: '买方偏向',
  SELL: '卖方偏向',
  NEUTRAL: '中性',
  CONFLICT: '方向分歧',
}

const stageCopy: Record<SignalStage, string> = {
  NORMAL: '正常',
  WATCH: '观察',
  SETUP: 'Setup',
  CONFIRMED: '已确认',
  INVALIDATED: '已失效',
}

export function DirectionStage({ direction, stage }: { direction: Direction; stage: SignalStage }) {
  return (
    <span className={`direction-stage direction-${direction.toLowerCase()} stage-${stage.toLowerCase()}`}>
      {directionCopy[direction]} <span aria-hidden="true">·</span> {stageCopy[stage]}
    </span>
  )
}

export function StageText({ stage }: { stage: SignalStage }) {
  return <span className={`stage-text stage-${stage.toLowerCase()}`}>{stageCopy[stage]}</span>
}

export function DirectionText({ direction }: { direction: Direction }) {
  return <span className={`direction-text direction-${direction.toLowerCase()}`}>{directionCopy[direction]}</span>
}
