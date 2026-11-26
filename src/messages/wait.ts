import type { SQLInputValue } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { folded } from '#messages/conversations'
import { int } from '#messages/db'
import { MESSAGE_COLUMNS, type MessageRow, messageRow } from '#messages/history'
import type { Store } from '#messages/store'

/** How often Messages' database is read while waiting: a code arrives within a second of the phone showing it. */
const POLL_MS = 1000

export type WaitFor = {
  chats: number[] | null
  /** A word the message must hold, folded as search folds it, or a /regular expression/; null for any message. */
  matching: string | null
  timeoutMs: number
}

/**
 * The first message someone else sends from now on that fits, or null when timeout passes first. Only messages
 * newer than the call are seen: a code that came before it is history, for imessage_search.
 */
export async function waitForMessage(
  store: Store,
  wait: WaitFor,
  signal: AbortSignal,
): Promise<MessageRow | null> {
  const fits = matcher(wait.matching)
  let after = store.read((db) => int(db.get('select max(ROWID) n from message')?.n))
  const deadline = Date.now() + wait.timeoutMs
  while (Date.now() < deadline && !signal.aborted) {
    const rows = store.read((db) => {
      const params: SQLInputValue[] = [after]
      let where = `m.ROWID > ? and m.is_from_me = 0 and m.associated_message_type = 0 and m.item_type = 0`
      if (wait.chats) {
        where += ` and j.chat_id in (${wait.chats.map(() => '?').join(',')})`
        params.push(...wait.chats)
      }
      return db
        .all(
          `select ${MESSAGE_COLUMNS} from message m join chat_message_join j on j.message_id = m.ROWID
           left join handle h on h.ROWID = m.handle_id where ${where} order by m.ROWID`,
          ...params,
        )
        .map(messageRow)
    })
    for (const row of rows) {
      if (fits(row.body)) return row
      after = Math.max(after, row.rowid)
    }
    try {
      await sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())), undefined, { signal })
    } catch {
      return null
    }
  }
  return null
}

function matcher(matching: string | null): (body: string) => boolean {
  if (matching === null) return () => true
  const pattern = matching.match(/^\/(.+)\/([a-z]*)$/)
  if (pattern?.[1]) {
    const regex = new RegExp(pattern[1], pattern[2]?.includes('i') ? 'iu' : 'u')
    return (body) => regex.test(body)
  }
  const wanted = folded(matching)
  return (body) => folded(body).includes(wanted)
}
