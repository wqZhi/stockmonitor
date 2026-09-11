/**
 * The session date in US market time.
 *
 * The browser's own date is wrong for this: a user in Asia is already on the next
 * calendar day while the US session that produced the prices has not closed, and an
 * entry date silently shifted a day forward would be rejected by the server as being
 * in the future.
 */
export function easternSessionDate(instant: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(instant)
}
