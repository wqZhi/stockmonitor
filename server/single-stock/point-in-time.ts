import type { CompanyFacts, XbrlEntry } from './financial-safety.ts'

/**
 * Restricts XBRL facts to what had actually been filed as of a given date.
 *
 * Financial statements get restated. Reading `companyfacts` today returns the revised
 * 2020 figures, but the market in 2020 saw the originals. A backtest built on revised
 * numbers knows things that were unknowable at the time, so it looks good and then fails
 * live — and nothing in the code errors to tell you.
 *
 * SEC stamps every fact with `filed`, so the as-of view is reconstructible: keep only
 * facts filed on or before the date, then for each period keep the latest such filing.
 * That is what a reader on that date would have had in front of them.
 *
 * An entry without a `filed` stamp is dropped rather than assumed visible — an unknown
 * filing date cannot be shown to have preceded the as-of date.
 */
export function asOfCompanyFacts(facts: CompanyFacts, asOf: string): CompanyFacts {
  const cutoff = Date.parse(asOf)
  if (Number.isNaN(cutoff)) throw new Error(`point-in-time 日期无效：${asOf}`)

  const taxonomies: Record<string, Record<string, { units?: Record<string, readonly XbrlEntry[]> }>> = {}
  for (const [taxonomyName, tags] of Object.entries(facts.facts ?? {})) {
    const kept: Record<string, { units?: Record<string, readonly XbrlEntry[]> }> = {}
    for (const [tag, concept] of Object.entries(tags)) {
      const units: Record<string, readonly XbrlEntry[]> = {}
      for (const [unit, entries] of Object.entries(concept.units ?? {})) {
        const visible = entries.filter((entry) => {
          if (typeof entry.filed !== 'string') return false
          const filed = Date.parse(entry.filed)
          return Number.isFinite(filed) && filed <= cutoff
        })
        const latest = keepLatestFilingPerPeriod(visible)
        if (latest.length > 0) units[unit] = latest
      }
      if (Object.keys(units).length > 0) kept[tag] = { units }
    }
    if (Object.keys(kept).length > 0) taxonomies[taxonomyName] = kept
  }
  return { cik: facts.cik, entityName: facts.entityName, facts: taxonomies }
}

/**
 * One entry per reporting period: the most recent filing that existed at the cutoff.
 * A later restatement of the same period is invisible on that date, so the original
 * stands even though a newer figure exists today.
 */
function keepLatestFilingPerPeriod(entries: readonly XbrlEntry[]): readonly XbrlEntry[] {
  const byPeriod = new Map<string, XbrlEntry>()
  for (const entry of entries) {
    const key = `${entry.start ?? ''}|${entry.end ?? ''}`
    const existing = byPeriod.get(key)
    if (!existing || Date.parse(entry.filed as string) > Date.parse(existing.filed as string)) {
      byPeriod.set(key, entry)
    }
  }
  return [...byPeriod.values()]
}
