import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ReadOnlyDb, text } from '#messages/db'

/** One person in Contacts: their name as Contacts would show it, and every number and address they have. */
export type Contact = { key: string; name: string; handles: string[] }

/**
 * This Mac's Contacts, every account's database (iCloud, Google, local), read for names only. A handle Messages
 * knows (+37061234567, someone@icloud.com) is looked up by its normalized form, so 8 612 34567 finds it too.
 */
export class AddressBook {
  private readonly byHandle: Map<string, Contact>
  readonly contacts: Contact[]

  private constructor(byHandle: Map<string, Contact>, contacts: Contact[]) {
    this.byHandle = byHandle
    this.contacts = contacts
  }

  static empty(): AddressBook {
    return new AddressBook(new Map(), [])
  }

  /** Reads every database under dir; one that cannot be read (no Full Disk Access) is skipped, never fatal. */
  static load(dir: string): AddressBook {
    const contacts: Contact[] = []
    for (const path of databases(dir)) {
      let db: ReadOnlyDb
      try {
        db = ReadOnlyDb.open(path, 'Contacts')
      } catch {
        continue
      }
      try {
        contacts.push(...read(db, path))
      } catch {
        // A database of another shape (an older Contacts) has no names to give; Messages still works without.
      } finally {
        db.close()
      }
    }
    const byHandle = new Map<string, Contact>()
    for (const contact of contacts) {
      for (const handle of contact.handles) {
        const key = normalize(handle)
        if (key !== '' && !byHandle.has(key)) byHandle.set(key, contact)
      }
    }
    return new AddressBook(byHandle, contacts)
  }

  /** The contact a Messages handle belongs to, or null for someone not in Contacts. */
  lookup(handle: string): Contact | null {
    return this.byHandle.get(normalize(handle)) ?? null
  }
}

function databases(dir: string): string[] {
  const paths = [join(dir, 'AddressBook-v22.abcddb')]
  const sources = join(dir, 'Sources')
  if (existsSync(sources)) {
    for (const source of readdirSync(sources))
      paths.push(join(sources, source, 'AddressBook-v22.abcddb'))
  }
  return paths.filter((path) => existsSync(path) && statSync(path).isFile())
}

function read(db: ReadOnlyDb, path: string): Contact[] {
  const people = new Map<number, Contact>()
  for (const row of db.all(
    'select Z_PK id, ZFIRSTNAME first, ZLASTNAME last, ZNICKNAME nick, ZORGANIZATION org from ZABCDRECORD',
  )) {
    const name =
      [text(row.first), text(row.last)].filter(Boolean).join(' ') || text(row.nick) || text(row.org)
    if (name !== '')
      people.set(Number(row.id), { key: `${path}#${String(row.id)}`, name, handles: [] })
  }
  const owned = [
    ...db.all('select ZOWNER owner, ZFULLNUMBER handle from ZABCDPHONENUMBER'),
    ...db.all('select ZOWNER owner, ZADDRESS handle from ZABCDEMAILADDRESS'),
  ]
  for (const row of owned) {
    const person = people.get(Number(row.owner))
    if (person && text(row.handle) !== '') person.handles.push(text(row.handle))
  }
  return [...people.values()]
}

/**
 * A handle in the one form two spellings of it share: an address lowercased, a number as its last eight digits,
 * the national number in Lithuania and most of Europe, so +370 612 34567 and 8 612 34567 are one person.
 */
export function normalize(handle: string): string {
  const trimmed = handle.trim()
  if (trimmed.includes('@')) return trimmed.toLowerCase()
  const digits = trimmed.replace(/\D/g, '')
  if (digits.length >= 8) return digits.slice(-8)
  return digits !== '' ? digits : trimmed.toLowerCase()
}
