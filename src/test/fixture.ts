import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PassThrough } from 'node:stream'
import type { Config } from '#config'
import type { McpServer } from '#mcp/server'
import { toApple } from '#messages/time'
import type { Runner } from '#send/send'
import { serverFor } from '#serve'

/** A 1x1 PNG, as a photo someone sent: sips turns it into a JPEG like any picture. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** An NSAttributedString archive as Messages writes one: the text where a reader finds it, never in text. */
export function archive(body: string): Uint8Array {
  const utf8 = Buffer.from(body, 'utf8')
  const length =
    utf8.length < 0x80
      ? Buffer.from([utf8.length])
      : Buffer.concat([Buffer.from([0x81]), Buffer.from(Uint16Array.of(utf8.length).buffer)])
  return Buffer.concat([
    Buffer.from(
      '\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08',
      'latin1',
    ),
    Buffer.from('NSString'),
    Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]),
    length,
    utf8,
    Buffer.from('\x86\x84\x02iI\x01', 'latin1'),
  ])
}

type MessageSpec = {
  chat: number
  from: number | 'me'
  body: string
  minutesAgo: number
  edited?: boolean
  unsent?: boolean
  replyTo?: string
  read?: boolean
}

/** A Mac's Messages and Contacts in a temp folder, written as macOS writes them, for the server to read. */
export class World {
  readonly dir: string
  readonly config: Config
  readonly db: DatabaseSync
  private guid = 0

  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), 'imessage-mcp-test-'))
    const book = join(this.dir, 'AddressBook')
    mkdirSync(join(book, 'Sources', 'icloud'), { recursive: true })
    this.config = {
      messagesDb: join(this.dir, 'chat.db'),
      attachmentsRoot: join(this.dir, 'Attachments'),
      addressBookDir: book,
      logDir: join(this.dir, 'Logs'),
      allowSend: false,
      sendWithoutAsking: false,
    }
    this.db = new DatabaseSync(this.config.messagesDb)
    this.db.exec(`
      create table chat (ROWID integer primary key, guid text, style integer, display_name text,
        service_name text, chat_identifier text);
      create table handle (ROWID integer primary key, id text, service text);
      create table chat_handle_join (chat_id integer, handle_id integer);
      create table message (ROWID integer primary key, guid text, text text, attributedBody blob, date integer,
        is_from_me integer default 0, handle_id integer default 0, service text, date_edited integer default 0,
        date_retracted integer default 0, thread_originator_guid text, cache_has_attachments integer default 0,
        associated_message_guid text, associated_message_type integer default 0, associated_message_emoji text,
        item_type integer default 0, is_read integer default 1);
      create table chat_message_join (chat_id integer, message_id integer, message_date integer);
      create table attachment (ROWID integer primary key, guid text, filename text, mime_type text,
        transfer_name text, total_bytes integer, uti text, hide_attachment integer default 0);
      create table message_attachment_join (message_id integer, attachment_id integer);`)
  }

  contacts(people: { first: string; last: string; phones: string[]; emails: string[] }[]): void {
    const db = new DatabaseSync(
      join(this.config.addressBookDir, 'Sources', 'icloud', 'AddressBook-v22.abcddb'),
    )
    db.exec(`create table ZABCDRECORD (Z_PK integer primary key, ZFIRSTNAME text, ZLASTNAME text, ZNICKNAME text,
        ZORGANIZATION text);
      create table ZABCDPHONENUMBER (ZOWNER integer, ZFULLNUMBER text);
      create table ZABCDEMAILADDRESS (ZOWNER integer, ZADDRESS text);`)
    people.forEach((p, i) => {
      db.prepare('insert into ZABCDRECORD (Z_PK, ZFIRSTNAME, ZLASTNAME) values (?, ?, ?)').run(
        i + 1,
        p.first,
        p.last,
      )
      for (const phone of p.phones)
        db.prepare('insert into ZABCDPHONENUMBER values (?, ?)').run(i + 1, phone)
      for (const email of p.emails)
        db.prepare('insert into ZABCDEMAILADDRESS values (?, ?)').run(i + 1, email)
    })
    db.close()
  }

  handle(id: string, service: string): number {
    return Number(
      this.db.prepare('insert into handle (id, service) values (?, ?)').run(id, service)
        .lastInsertRowid,
    )
  }

  chat(guid: string, handles: number[], group: { name: string } | null): number {
    const chat = Number(
      this.db
        .prepare(
          'insert into chat (guid, style, display_name, service_name, chat_identifier) values (?, ?, ?, ?, ?)',
        )
        .run(
          guid,
          group ? 43 : 45,
          group?.name ?? '',
          guid.split(';')[0] ?? 'iMessage',
          guid.split(';').at(-1) ?? '',
        ).lastInsertRowid,
    )
    for (const h of handles)
      this.db.prepare('insert into chat_handle_join values (?, ?)').run(chat, h)
    return chat
  }

  message(spec: MessageSpec): string {
    const guid = `MSG-${++this.guid}`
    const at = toApple(Date.now() - spec.minutesAgo * 60_000)
    const id = this.db
      .prepare(
        `insert into message (guid, text, attributedBody, date, is_from_me, handle_id, service, date_edited,
          date_retracted, thread_originator_guid, is_read) values (?, null, ?, ?, ?, ?, 'iMessage', ?, ?, ?, ?)`,
      )
      .run(
        guid,
        archive(spec.body),
        at,
        spec.from === 'me' ? 1 : 0,
        spec.from === 'me' ? 0 : spec.from,
        spec.edited ? at : 0,
        spec.unsent ? at : 0,
        spec.replyTo ?? null,
        spec.read === false ? 0 : 1,
      ).lastInsertRowid
    this.db.prepare('insert into chat_message_join values (?, ?, ?)').run(spec.chat, id, at)
    return guid
  }

  reaction(spec: {
    chat: number
    from: number | 'me'
    on: string
    kind: number
    minutesAgo: number
  }): void {
    const at = toApple(Date.now() - spec.minutesAgo * 60_000)
    const id = this.db
      .prepare(
        `insert into message (guid, date, is_from_me, handle_id, associated_message_guid, associated_message_type)
         values (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `R-${++this.guid}`,
        at,
        spec.from === 'me' ? 1 : 0,
        spec.from === 'me' ? 0 : spec.from,
        `p:0/${spec.on}`,
        spec.kind,
      ).lastInsertRowid
    this.db.prepare('insert into chat_message_join values (?, ?, ?)').run(spec.chat, id, at)
  }

  /** Attaches a file to a message; with bytes it is on this Mac, without them iCloud keeps it. */
  attach(message: string, file: { name: string; mime: string; bytes: Buffer | null }): string {
    const path = join(this.dir, 'files', file.name)
    if (file.bytes) {
      mkdirSync(join(this.dir, 'files'), { recursive: true })
      writeFileSync(path, file.bytes)
    }
    const guid = `ATT-${++this.guid}`
    const attachment = this.db
      .prepare(
        'insert into attachment (guid, filename, mime_type, transfer_name, total_bytes) values (?, ?, ?, ?, ?)',
      )
      .run(guid, path, file.mime, file.name, file.bytes?.length ?? 1000).lastInsertRowid
    const row = this.db.prepare('select ROWID id from message where guid = ?').get(message) as {
      id: number | bigint
    }
    this.db.prepare('update message set cache_has_attachments = 1 where ROWID = ?').run(row.id)
    this.db.prepare('insert into message_attachment_join values (?, ?)').run(row.id, attachment)
    return guid
  }

  close(): void {
    this.db.close()
    rmSync(this.dir, { recursive: true, force: true })
  }
}

/** How a test's person answers an elicitation, or null for a client that cannot ask. */
export type Answer = ((params: Record<string, unknown>) => Record<string, unknown>) | null

/** A client on the other end of a server's stdio: requests out, answers in, elicitations answered by answer. */
export class Client {
  private readonly input = new PassThrough()
  private readonly output = new PassThrough()
  private readonly waiting = new Map<number, (message: Record<string, unknown>) => void>()
  private buffer = ''
  private id = 0
  readonly asked: Record<string, unknown>[] = []
  readonly done: Promise<void>

  private readonly answer: Answer

  constructor(server: McpServer, answer: Answer) {
    this.answer = answer
    this.done = server.serve(this.input, this.output)
    this.output.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString()
      for (let at = this.buffer.indexOf('\n'); at >= 0; at = this.buffer.indexOf('\n')) {
        const message = JSON.parse(this.buffer.slice(0, at)) as Record<string, unknown>
        this.buffer = this.buffer.slice(at + 1)
        this.received(message)
      }
    })
  }

  static async of(world: World, runner: Runner, answer: Answer): Promise<Client> {
    const client = new Client(serverFor(world.config, runner), answer)
    await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: answer ? { elicitation: {} } : {},
      clientInfo: { name: 'test', version: '0' },
    })
    return client
  }

  request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = ++this.id
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  send(raw: string): void {
    this.input.write(`${raw}\n`)
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.input.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  /** A tool's answer: its JSON when it gave text, with isError and any image beside it. */
  async call(name: string, args: Record<string, unknown>): Promise<Called> {
    const response = await this.request('tools/call', { name, arguments: args })
    const result = response.result as {
      content: { type: string; text?: string; data?: string; mimeType?: string }[]
      isError: boolean
    }
    const text = result.content.find((c) => c.type === 'text')?.text ?? ''
    let json: Record<string, unknown> = {}
    try {
      json = JSON.parse(text) as Record<string, unknown>
    } catch {
      // An error's answer is a sentence, not JSON.
    }
    return {
      isError: result.isError,
      text,
      json,
      image: result.content.find((c) => c.type === 'image') ?? null,
    }
  }

  close(): Promise<void> {
    this.input.end()
    return this.done
  }

  private received(message: Record<string, unknown>): void {
    if (message.method === 'elicitation/create') {
      const params = message.params as Record<string, unknown>
      this.asked.push(params)
      const result = this.answer?.(params) ?? { action: 'cancel' }
      this.input.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`)
      return
    }
    const resolve = this.waiting.get(message.id as number)
    this.waiting.delete(message.id as number)
    resolve?.(message)
  }
}

export type Called = {
  isError: boolean
  text: string
  json: Record<string, unknown>
  image: { type: string; data?: string; mimeType?: string } | null
}

/** A runner that sends nothing and records what it was handed. */
export function recorder(): { runner: Runner; runs: string[][] } {
  const runs: string[][] = []
  return { runs, runner: async (_script, args) => void runs.push(args) }
}
