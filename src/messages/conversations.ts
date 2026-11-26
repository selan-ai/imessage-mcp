import { type AddressBook, normalize } from '#contacts/address-book'
import { AmbiguousError, NotFoundError } from '#errors'
import { int, type ReadOnlyDb, text } from '#messages/db'
import { fromApple } from '#messages/time'

/** Someone in a conversation: their Contacts name where Contacts has them, and the handle Messages uses. */
export type Person = { name: string; handle: string }

/**
 * A conversation as a person thinks of it: one group, or one person across every thread with them. Messages keeps a
 * separate chat for each of someone's numbers and for iMessage and SMS; here they are one, newest thread first.
 */
export type Conversation = {
  /** The chat to send to: its newest thread's guid. Any of guids names the conversation too. */
  id: string
  guids: string[]
  chats: number[]
  name: string
  group: boolean
  people: Person[]
  services: string[]
  lastAt: number | null
  unread: number
}

const GROUP_STYLE = 43

type Chat = {
  rowid: number
  guid: string
  group: boolean
  displayName: string
  service: string
  lastAt: number | null
  handles: string[]
  unread: number
}

/** Every conversation on this Mac, the most recently active first. */
export function conversations(db: ReadOnlyDb, book: AddressBook): Conversation[] {
  const chats = readChats(db)
  const merged = new Map<string, Conversation>()
  for (const chat of chats) {
    const people = chat.handles.map((handle) => person(handle, book))
    const key = chat.group ? `group:${chat.guid}` : personKey(chat.handles[0] ?? chat.guid, book)
    const known = merged.get(key)
    if (known) {
      known.guids.push(chat.guid)
      known.chats.push(chat.rowid)
      if (!known.services.includes(chat.service)) known.services.push(chat.service)
      for (const p of people)
        if (!known.people.some((k) => k.handle === p.handle)) known.people.push(p)
      known.unread += chat.unread
      continue
    }
    merged.set(key, {
      id: chat.guid,
      guids: [chat.guid],
      chats: [chat.rowid],
      name: chat.displayName || people.map((p) => p.name).join(', ') || chat.guid,
      group: chat.group,
      people,
      services: [chat.service],
      lastAt: chat.lastAt,
      unread: chat.unread,
    })
  }
  return [...merged.values()]
}

/**
 * The one conversation an agent named: by a chat guid exactly, or by a part of a name, number or address. A person's
 * name means their own conversation, or a group of that name; the groups they are only in count when nothing else
 * fits. None is NotFoundError and several are AmbiguousError listing them: never a guess at whose messages to read
 * or whom to send to.
 */
export function findConversation(all: Conversation[], asked: string): Conversation {
  const exact = all.find((c) => c.guids.includes(asked))
  if (exact) return exact
  const own = all.filter(
    (c) => folded(c.name).includes(folded(asked)) || (!c.group && fits(c, asked)),
  )
  const matches = own.length > 0 ? own : all.filter((c) => fits(c, asked))
  const [only, ...more] = matches
  if (!only) {
    throw new NotFoundError(
      `No conversation fits "${asked}". imessage_chats lists them, with their ids.`,
    )
  }
  if (more.length > 0) {
    const listed = matches
      .slice(0, 8)
      .map((c) => `${c.name} (${c.id})`)
      .join('; ')
    throw new AmbiguousError(
      `"${asked}" fits ${matches.length} conversations: ${listed}. Pass one id.`,
    )
  }
  return only
}

/** Whether a conversation is the one asked: by name or a person's name, diacritics and case aside, or by handle. */
export function fits(c: Conversation, asked: string): boolean {
  const wanted = folded(asked)
  if (wanted === '') return false
  if (folded(c.name).includes(wanted)) return true
  const handle = normalize(asked)
  return c.people.some(
    (p) =>
      folded(p.name).includes(wanted) || (handle.length >= 6 && normalize(p.handle) === handle),
  )
}

/** Text compared the way a person reads it: "žemaitė" and "Zemaite" are one name. */
export function folded(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
}

export function person(handle: string, book: AddressBook): Person {
  return { name: book.lookup(handle)?.name ?? handle, handle }
}

function personKey(handle: string, book: AddressBook): string {
  const contact = book.lookup(handle)
  return contact ? `contact:${contact.key}` : `handle:${normalize(handle)}`
}

function readChats(db: ReadOnlyDb): Chat[] {
  const handles = new Map<number, string[]>()
  for (const row of db.all(
    'select ch.chat_id chat, h.id handle from chat_handle_join ch join handle h on h.ROWID = ch.handle_id',
  )) {
    const list = handles.get(int(row.chat)) ?? []
    list.push(text(row.handle))
    handles.set(int(row.chat), list)
  }
  const unread = new Map<number, number>()
  for (const row of db.all(
    `select j.chat_id chat, count(*) n from message m join chat_message_join j on j.message_id = m.ROWID
     where m.is_read = 0 and m.is_from_me = 0 and m.item_type = 0 and m.associated_message_type = 0
     group by j.chat_id`,
  )) {
    unread.set(int(row.chat), int(row.n))
  }
  return db
    .all(
      `select c.ROWID rowid, c.guid, c.style, c.display_name, c.service_name, c.chat_identifier,
         (select max(j.message_date) from chat_message_join j where j.chat_id = c.ROWID) last_date
       from chat c order by last_date desc`,
    )
    .map((row) => {
      const rowid = int(row.rowid)
      return {
        rowid,
        guid: text(row.guid),
        group: int(row.style) === GROUP_STYLE,
        displayName: text(row.display_name),
        service: text(row.service_name) || 'iMessage',
        lastAt: fromApple(int(row.last_date)),
        handles: handles.get(rowid) ?? [text(row.chat_identifier)],
        unread: unread.get(rowid) ?? 0,
      }
    })
}
