/** Messages counts time from 2001-01-01 UTC, in nanoseconds since macOS 10.13 and in seconds before. */
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1)

/** A message date as milliseconds since 1970, or null for none (a 0 Messages writes for "not yet"). */
export function fromApple(value: number): number | null {
  if (!value) return null
  const seconds = Math.abs(value) > 1e11 ? value / 1e9 : value
  return APPLE_EPOCH_MS + seconds * 1000
}

/** Milliseconds since 1970 as Messages stores them, in nanoseconds. */
export function toApple(ms: number): number {
  return Math.round((ms - APPLE_EPOCH_MS) * 1e6)
}

/** A time as this Mac's clock reads it, with its offset: 2026-11-26T14:34:10+02:00, the way a person says it. */
export function localIso(ms: number): string {
  const date = new Date(ms)
  const offset = -date.getTimezoneOffset()
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, '0')
  const sign = offset >= 0 ? '+' : '-'
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(offset / 60)}:${pad(offset % 60)}`
  )
}

/** A date an agent sent (2026-11-26, or a full ISO time), as milliseconds, or null for one that is not a date. */
export function parseWhen(value: string): number | null {
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value)
  return Number.isNaN(ms) ? null : ms
}
