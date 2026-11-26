import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname } from 'node:path'
import type { SQLInputValue } from 'node:sqlite'
import type { AddressBook } from '#contacts/address-book'
import { messageText } from '#messages/body'
import { bytes, int, type ReadOnlyDb, type Row, text } from '#messages/db'
import { fromApple, localIso, toApple } from '#messages/time'

/** One message as an agent reads it. Keys that would say nothing (no reactions, not edited) are left out. */
export type Message = {
  id: string
  at: string
  from: string
  handle?: string
  text: string
  service: string
  edited?: true
  unsent?: true
  reply_to?: string
  reactions?: Reaction[]
  attachments?: Attachment[]
}

export type Reaction = { from: string; reaction: string }

export type Attachment = {
  id: string
  name: string
  kind: AttachmentKind
  mime: string
  bytes: number
  /** False where iCloud keeps the file and this Mac has only its record: opening the chat in Messages fetches it. */
  on_this_mac: boolean
}

export const ATTACHMENT_KINDS = ['image', 'video', 'audio', 'file'] as const
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number]

/** The reaction a tapback's type names; 3000 and up take back the one 1000 below. */
const REACTIONS: Record<number, string> = {
  2000: 'loved',
  2001: 'liked',
  2002: 'disliked',
  2003: 'laughed',
  2004: 'emphasized',
  2005: 'questioned',
  2006: 'emoji',
  2007: 'sticker',
}

export const MESSAGE_COLUMNS = `m.ROWID rowid, j.chat_id chat, m.guid, m.text, m.attributedBody, m.date, m.is_from_me, h.id handle,
  m.service, m.date_edited, m.date_retracted, m.thread_originator_guid, m.cache_has_attachments`

/** A message row read by the queries here: one of a conversation's, a search's or a wait's. */
export type MessageRow = {
  rowid: number
  chat: number
  guid: string
  at: number
  fromMe: boolean
  handle: string
  body: string
  service: string
  edited: boolean
  unsent: boolean
  replyTo: string
  hasAttachments: boolean
}

/** Messages people wrote in chats, newest first, older than before (milliseconds) where it is not null. */
export function readMessages(db: ReadOnlyDb, chats: number[], page: Page): MessageRow[] {
  const params: SQLInputValue[] = [...chats]
  let where = `j.chat_id in (${chats.map(() => '?').join(',')}) and m.associated_message_type = 0
    and m.item_type = 0`
  if (page.before !== null) {
    where += ' and m.date < ?'
    params.push(page.before)
  }
  params.push(page.limit)
  return db
    .all(
      `select ${MESSAGE_COLUMNS} from message m join chat_message_join j on j.message_id = m.ROWID
       left join handle h on h.ROWID = m.handle_id where ${where} order by m.date desc limit ?`,
      ...params,
    )
    .map(messageRow)
}

/** A page of messages: up to limit, older than before (Messages' own nanosecond date, exact) unless it is null. */
export type Page = { before: bigint | null; limit: number }

export function messageRow(row: Row): MessageRow {
  return {
    rowid: int(row.rowid),
    chat: int(row.chat),
    guid: text(row.guid),
    at: fromApple(int(row.date)) ?? 0,
    fromMe: int(row.is_from_me) === 1,
    handle: text(row.handle),
    body: messageText(text(row.text), bytes(row.attributedBody)),
    service: text(row.service),
    edited: int(row.date_edited) > 0,
    unsent: int(row.date_retracted) > 0,
    replyTo: text(row.thread_originator_guid),
    hasAttachments: int(row.cache_has_attachments) === 1,
  }
}

/**
 * Rows as an agent reads them: names from Contacts, the reactions people left on each, its attachments, oldest first.
 * Reactions are their own rows in Messages, pointing at the message they react to; here they sit on it.
 */
export function present(db: ReadOnlyDb, rows: MessageRow[], book: AddressBook): Message[] {
  const reactions = reactionsOn(db, rows, book)
  const attachments = attachmentsOf(db, rows)
  return rows
    .slice()
    .sort((a, b) => a.at - b.at)
    .map((row) => {
      const message: Message = {
        id: row.guid,
        at: localIso(row.at),
        from: row.fromMe ? 'me' : (book.lookup(row.handle)?.name ?? row.handle),
        text: row.unsent ? '' : row.body,
        service: row.service,
      }
      if (!row.fromMe && message.from !== row.handle) message.handle = row.handle
      if (row.edited) message.edited = true
      if (row.unsent) message.unsent = true
      if (row.replyTo !== '') message.reply_to = row.replyTo
      const reacted = reactions.get(row.guid)
      if (reacted && reacted.length > 0) message.reactions = reacted
      const attached = attachments.get(row.rowid)
      if (attached && attached.length > 0) message.attachments = attached
      return message
    })
}

function reactionsOn(
  db: ReadOnlyDb,
  rows: MessageRow[],
  book: AddressBook,
): Map<string, Reaction[]> {
  const byTarget = new Map<string, Map<string, Reaction>>()
  if (rows.length === 0) return new Map()
  const targets = new Set(rows.map((r) => r.guid))
  const since = Math.min(...rows.map((r) => r.at))
  const found = db.all(
    `select m.associated_message_guid target, m.associated_message_type kind, m.associated_message_emoji emoji,
       m.is_from_me, h.id handle from message m left join handle h on h.ROWID = m.handle_id
     where m.associated_message_type between 2000 and 3999 and m.date >= ? order by m.date`,
    toApple(since),
  )
  for (const row of found) {
    const target = text(row.target).replace(/^(p:\d+\/|bp:)/, '')
    if (!targets.has(target)) continue
    const from =
      int(row.is_from_me) === 1 ? 'me' : (book.lookup(text(row.handle))?.name ?? text(row.handle))
    const kind = int(row.kind)
    const on = byTarget.get(target) ?? new Map<string, Reaction>()
    const name = REACTIONS[kind >= 3000 ? kind - 1000 : kind] ?? 'reacted'
    const reaction = name === 'emoji' && text(row.emoji) !== '' ? text(row.emoji) : name
    // One reaction per person and kind: a later 3000-series row takes back the earlier one.
    if (kind >= 3000) on.delete(`${from}|${name}`)
    else on.set(`${from}|${name}`, { from, reaction })
    byTarget.set(target, on)
  }
  return new Map([...byTarget].map(([target, on]) => [target, [...on.values()]]))
}

function attachmentsOf(db: ReadOnlyDb, rows: MessageRow[]): Map<number, Attachment[]> {
  const withFiles = rows.filter((r) => r.hasAttachments).map((r) => r.rowid)
  const byMessage = new Map<number, Attachment[]>()
  if (withFiles.length === 0) return byMessage
  for (const row of db.all(
    `select maj.message_id message, a.guid, a.filename, a.mime_type, a.transfer_name, a.total_bytes, a.uti
     from message_attachment_join maj join attachment a on a.ROWID = maj.attachment_id
     where maj.message_id in (${withFiles.map(() => '?').join(',')}) and a.hide_attachment = 0`,
    ...withFiles,
  )) {
    const list = byMessage.get(int(row.message)) ?? []
    list.push(attachment(row))
    byMessage.set(int(row.message), list)
  }
  return byMessage
}

export function attachment(row: Row): Attachment {
  const path = expandHome(text(row.filename))
  const mime = text(row.mime_type) || mimeOf(path || text(row.transfer_name))
  return {
    id: text(row.guid),
    name: text(row.transfer_name) || path.split('/').pop() || '',
    kind: kindOf(mime, text(row.uti)),
    mime,
    bytes: int(row.total_bytes),
    on_this_mac: path !== '' && existsSync(path),
  }
}

export function expandHome(path: string): string {
  return path.startsWith('~/') ? homedir() + path.slice(1) : path
}

function kindOf(mime: string, uti: string): AttachmentKind {
  if (mime.startsWith('image/') || uti.startsWith('public.heic') || uti === 'public.jpeg')
    return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'file'
}

/** A file's type by its extension, for the many attachments Messages records with no mime type at all. */
function mimeOf(name: string): string {
  const types: Record<string, string> = {
    '.heic': 'image/heic',
    '.heif': 'image/heif',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.tiff': 'image/tiff',
    '.mov': 'video/quicktime',
    '.mp4': 'video/mp4',
    '.m4a': 'audio/mp4',
    '.caf': 'audio/x-caf',
    '.amr': 'audio/amr',
    '.pdf': 'application/pdf',
    '.vcf': 'text/vcard',
  }
  return types[extname(name).toLowerCase()] ?? 'application/octet-stream'
}
