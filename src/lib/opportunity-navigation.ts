export interface OpportunityAnalysisTarget {
  readonly watched: boolean
  readonly opportunityId: string
  readonly ticker: string
}

export interface OpportunityAnalysisActions {
  readonly add: (opportunityId: string, ticker: string) => Promise<void>
  readonly navigate: (ticker: string) => void
}

export async function openOpportunityAnalysis(
  target: OpportunityAnalysisTarget,
  actions: OpportunityAnalysisActions,
): Promise<void> {
  if (!target.watched) await actions.add(target.opportunityId, target.ticker)
  actions.navigate(target.ticker)
}
