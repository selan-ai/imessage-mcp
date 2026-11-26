import { execFileSync } from 'node:child_process'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { NoAccessError } from '#errors'

export type Row = Record<string, unknown>

/** A read-only handle on a SQLite file Messages or Contacts keeps; the server never writes to either. */
export class ReadOnlyDb {
  private readonly db: DatabaseSync

  private constructor(db: DatabaseSync) {
    this.db = db
  }

  /**
   * Opens path for reading, or throws NoAccessError naming the app that needs Full Disk Access: macOS refuses the
   * open itself, and "unable to open database file" tells a person nothing about the switch they have to turn on.
   */
  static open(path: string, what: string): ReadOnlyDb {
    try {
      const db = new DatabaseSync(path, { readOnly: true })
      db.prepare('select 1 from sqlite_master limit 1').get()
      return new ReadOnlyDb(db)
    } catch (error) {
      throw new NoAccessError(
        `${what} cannot be read (${path}): macOS lets only apps with Full Disk Access read it. Turn it on for ` +
          `${responsibleApp()} in System Settings > Privacy & Security > Full Disk Access, then quit and reopen ` +
          `it. (${error instanceof Error ? error.message : String(error)})`,
      )
    }
  }

  all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.statement(sql).all(...params) as Row[]
  }

  get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.statement(sql).get(...params) as Row | undefined
  }

  /** Integers as BigInt: Messages' dates are nanoseconds past 2^53, which node:sqlite refuses as a number. */
  private statement(sql: string): StatementSync {
    const statement = this.db.prepare(sql)
    statement.setReadBigInts(true)
    return statement
  }

  close(): void {
    this.db.close()
  }
}

/** The .app that started this process, the one macOS asks Full Disk Access of, or a plain description. */
export function responsibleApp(): string {
  let pid = process.ppid
  for (let hop = 0; hop < 12 && pid > 1; hop++) {
    try {
      const [ppid, ...command] = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], {
        encoding: 'utf8',
      })
        .trim()
        .split(/\s+/)
      const app = command.join(' ').match(/\/([^/]+)\.app\//)
      if (app?.[1]) return app[1]
      pid = Number(ppid)
    } catch {
      break
    }
  }
  return 'the app that runs this server (Claude, your terminal, or your editor)'
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function int(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  return 0
}

export function bytes(value: unknown): Uint8Array | null {
  return value instanceof Uint8Array ? value : null
}
