import type { SQLInputValue } from 'node:sqlite'
import { folded } from '#messages/conversations'
import type { ReadOnlyDb } from '#messages/db'
import { MESSAGE_COLUMNS, type MessageRow, messageRow } from '#messages/history'
import { toApple } from '#messages/time'

/** Rows read per step, newest first, until enough match: a decade of messages is not read to find three. */
const BATCH = 2000

export type SearchFilter = {
  /** Words every match holds, compared as a person reads them: "šiandien" finds "Šiandien" and "siandien". */
  words: string[]
  chats: number[] | null
  since: number | null
  until: number | null
  limit: number
}

/**
 * Messages that hold every word, newest first. The words cannot be matched in SQL: most text lives in an archived
 * blob, so rows are decoded here and compared folded, step by step back in time, stopping once limit match.
 */
export function search(db: ReadOnlyDb, filter: SearchFilter): MessageRow[] {
  const wanted = filter.words.map(folded).filter(Boolean)
  const found: MessageRow[] = []
  let before: bigint | number | null = filter.until === null ? null : toApple(filter.until)
  for (;;) {
    const params: SQLInputValue[] = []
    let where = 'm.associated_message_type = 0 and m.item_type = 0'
    if (filter.chats) {
      where += ` and j.chat_id in (${filter.chats.map(() => '?').join(',')})`
      params.push(...filter.chats)
    }
    if (filter.since !== null) {
      where += ' and m.date >= ?'
      params.push(toApple(filter.since))
    }
    if (before !== null) {
      where += ' and m.date < ?'
      params.push(before)
    }
    const rows = db.all(
      `select ${MESSAGE_COLUMNS}, m.date raw_date from message m
       join chat_message_join j on j.message_id = m.ROWID left join handle h on h.ROWID = m.handle_id
       where ${where} order by m.date desc limit ${BATCH}`,
      ...params,
    )
    for (const row of rows) {
      const message = messageRow(row)
      const body = folded(message.body)
      if (!message.unsent && wanted.every((w) => body.includes(w))) found.push(message)
      if (found.length >= filter.limit) return found
    }
    const last = rows.at(-1)
    if (!last || rows.length < BATCH) return found
    before = typeof last.raw_date === 'bigint' ? last.raw_date : Number(last.raw_date)
  }
}
