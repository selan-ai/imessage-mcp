import type { Config } from '#config'
import { AddressBook } from '#contacts/address-book'
import { ReadOnlyDb } from '#messages/db'

/** How long Contacts are trusted before they are read again: a name added a minute ago shows within one. */
const CONTACTS_TTL_MS = 60_000

/**
 * Messages' database and Contacts, as each call needs them. The database is opened per call and closed after, so no
 * handle is held between calls and each one reads what Messages wrote last, its WAL included.
 */
export class Store {
  private book: AddressBook | null = null
  private bookAt = 0

  readonly config: Config

  constructor(config: Config) {
    this.config = config
  }

  read<T>(use: (db: ReadOnlyDb) => T): T {
    const db = ReadOnlyDb.open(this.config.messagesDb, "Messages' database")
    try {
      return use(db)
    } finally {
      db.close()
    }
  }

  contacts(): AddressBook {
    if (!this.book || Date.now() - this.bookAt > CONTACTS_TTL_MS) {
      this.book = AddressBook.load(this.config.addressBookDir)
      this.bookAt = Date.now()
    }
    return this.book
  }
}
