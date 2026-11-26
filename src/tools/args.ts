import { ArgumentError } from '#errors'
import { parseWhen } from '#messages/time'

/**
 * A tool call's arguments, checked against what the tool lists: a client does not hold a call to the schema, and a
 * wrong value should be the agent's error to fix, never a query that reads something else.
 */
export class Args {
  private readonly raw: Record<string, unknown>

  constructor(raw: Record<string, unknown>) {
    this.raw = raw
  }

  string(name: string): string {
    const value = this.optionalString(name)
    if (value === null) throw new ArgumentError(`${name} is required.`)
    return value
  }

  /** A string, trimmed, or null where it is left out or blank. */
  optionalString(name: string): string | null {
    const value = this.raw[name]
    if (value === undefined || value === null) return null
    if (typeof value !== 'string') throw new ArgumentError(`${name} must be a string.`)
    return value.trim() === '' ? null : value.trim()
  }

  /** Text kept as written, spaces and lines included, or "" where it is left out. */
  verbatim(name: string): string {
    const value = this.raw[name]
    if (value === undefined || value === null) return ''
    if (typeof value !== 'string') throw new ArgumentError(`${name} must be a string.`)
    return value
  }

  integer(name: string, range: { min: number; max: number; fallback: number }): number {
    const value = this.raw[name]
    if (value === undefined || value === null) return range.fallback
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < range.min ||
      value > range.max
    ) {
      throw new ArgumentError(`${name} must be a whole number from ${range.min} to ${range.max}.`)
    }
    return value
  }

  boolean(name: string): boolean {
    const value = this.raw[name]
    if (value === undefined || value === null) return false
    if (typeof value !== 'boolean') throw new ArgumentError(`${name} must be true or false.`)
    return value
  }

  strings(name: string): string[] {
    const value = this.raw[name]
    if (value === undefined || value === null) return []
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
      throw new ArgumentError(`${name} must be a list of strings.`)
    }
    return value as string[]
  }

  /** A date (2026-11-26, local midnight) or a full ISO time, as milliseconds; null where it is left out. */
  when(name: string): number | null {
    const value = this.optionalString(name)
    if (value === null) return null
    const ms = parseWhen(value)
    if (ms === null)
      throw new ArgumentError(`${name} must be a date such as 2026-11-26, or an ISO time.`)
    return ms
  }
}
