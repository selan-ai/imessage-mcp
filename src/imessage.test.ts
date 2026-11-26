import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Client, PNG, recorder, World } from '#test/fixture'

/**
 * One Mac's Messages: Rūta, saved in Contacts with her local number, writes over SMS and iMessage from two threads;
 * a group plans a trip; a bank sends codes. Every tool is called through the real protocol.
 */
const world = new World()
const ruta = { iMessage: 0, sms: 0 }
const msg: Record<string, string> = {}
let tripChat = 0
let bank = 0

before(() => {
  world.contacts([
    { first: 'Rūta', last: 'Jonaitė', phones: ['8 612 34567'], emails: [] },
    { first: 'Jonas', last: 'Petraitis', phones: ['+370 699 00001'], emails: [] },
  ])
  const rutaPhone = world.handle('+37061234567', 'iMessage')
  const rutaSms = world.handle('+37061234567', 'SMS')
  const jonas = world.handle('+37069900001', 'iMessage')
  bank = world.handle('Swedbank', 'SMS')
  ruta.iMessage = world.chat('iMessage;-;+37061234567', [rutaPhone], null)
  ruta.sms = world.chat('SMS;-;+37061234567', [rutaSms], null)
  tripChat = world.chat('iMessage;+;chat123', [rutaPhone, jonas], { name: 'Kelionė į Nidą' })
  const bankChat = world.chat('SMS;-;Swedbank', [bank], null)
  msg.sms = world.message({
    chat: ruta.sms,
    from: rutaSms,
    body: 'Ar gavai mano SMS?',
    minutesAgo: 300,
  })
  msg.hello = world.message({
    chat: ruta.iMessage,
    from: rutaPhone,
    body: 'Labas! Šiandien susitinkam?',
    minutesAgo: 60,
  })
  msg.reply = world.message({
    chat: ruta.iMessage,
    from: 'me',
    body: 'Taip, 18:00',
    minutesAgo: 50,
    replyTo: msg.hello,
  })
  msg.edited = world.message({
    chat: ruta.iMessage,
    from: rutaPhone,
    body: 'Gerai, iki',
    minutesAgo: 40,
    edited: true,
    read: false,
  })
  msg.unsent = world.message({
    chat: ruta.iMessage,
    from: rutaPhone,
    body: 'oops secret',
    minutesAgo: 39,
    unsent: true,
  })
  msg.photo = world.message({ chat: ruta.iMessage, from: rutaPhone, body: '￼', minutesAgo: 30 })
  world.attach(msg.photo, { name: 'IMG_0001.png', mime: 'image/png', bytes: PNG })
  msg.cloud = world.message({ chat: ruta.iMessage, from: rutaPhone, body: '￼', minutesAgo: 29 })
  world.attach(msg.cloud, { name: 'IMG_0002.heic', mime: 'image/heic', bytes: null })
  world.reaction({ chat: ruta.iMessage, from: 'me', on: msg.hello, kind: 2000, minutesAgo: 59 })
  world.reaction({ chat: ruta.iMessage, from: 'me', on: msg.hello, kind: 2003, minutesAgo: 58 })
  world.reaction({ chat: ruta.iMessage, from: 'me', on: msg.hello, kind: 3003, minutesAgo: 57 })
  msg.trip = world.message({
    chat: tripChat,
    from: jonas,
    body: 'Važiuojam į Nidą šeštadienį',
    minutesAgo: 20,
  })
  msg.code = world.message({
    chat: bankChat,
    from: bank,
    body: 'Jūsų kodas: 123456',
    minutesAgo: 10,
  })
})
after(() => world.close())

async function client(answer: Parameters<typeof Client.of>[2] = null, allowSend = false) {
  world.config.allowSend = allowSend
  const { runner, runs } = recorder()
  return { client: await Client.of(world, runner, answer), runs }
}

test('a person is one conversation across their threads, named as Contacts saves them, newest first', async () => {
  const { client: c } = await client()
  const { json } = await c.call('imessage_chats', {})
  const chats = json.chats as Record<string, unknown>[]
  assert.deepEqual(
    chats.map((x) => x.name),
    ['Swedbank', 'Kelionė į Nidą', 'Rūta Jonaitė'],
  )
  const rutaChat = chats[2] as Record<string, unknown>
  assert.deepEqual(rutaChat.services, ['iMessage', 'SMS'])
  assert.equal(rutaChat.unread, 1)
  assert.equal((rutaChat.last as { text: string }).text, '[image]')
  assert.deepEqual(
    (chats[1] as { people: { name: string }[] }).people.map((p) => p.name),
    ['Rūta Jonaitė', 'Jonas Petraitis'],
  )
  await c.close()
})

test('a conversation reads oldest to newest with its edits, unsends, replies, reactions and attachments', async () => {
  const { client: c } = await client()
  const { json, isError, text } = await c.call('imessage_messages', { chat: 'ruta' })
  assert.equal(isError, false, text)
  const messages = json.messages as Record<string, unknown>[]
  const byId = new Map(messages.map((m) => [m.id, m]))
  assert.equal(messages[0]?.id, msg.sms, "both of Rūta's threads, the SMS one included")
  assert.deepEqual(
    byId.get(msg.hello)?.reactions,
    [{ from: 'me', reaction: 'loved' }],
    'a laugh taken back is gone',
  )
  assert.equal(byId.get(msg.reply)?.reply_to, msg.hello)
  assert.equal(byId.get(msg.reply)?.from, 'me')
  assert.equal(byId.get(msg.edited)?.edited, true)
  assert.equal(byId.get(msg.unsent)?.text, '', "an unsent message's words are not shown")
  assert.equal(byId.get(msg.hello)?.from, 'Rūta Jonaitė')
  const [photo] = byId.get(msg.photo)?.attachments as Record<string, unknown>[]
  assert.equal(photo?.kind, 'image')
  assert.equal(photo?.on_this_mac, true)
  assert.equal(
    (byId.get(msg.cloud)?.attachments as { on_this_mac: boolean }[])[0]?.on_this_mac,
    false,
  )
  await c.close()
})

test('a page goes back with older and ends where the conversation began', async () => {
  const { client: c } = await client()
  const first = await c.call('imessage_messages', { chat: 'iMessage;-;+37061234567', limit: 3 })
  assert.equal((first.json.messages as unknown[]).length, 3)
  const second = await c.call('imessage_messages', {
    chat: 'iMessage;-;+37061234567',
    limit: 10,
    older: first.json.older,
  })
  const ids = (second.json.messages as { id: string }[]).map((m) => m.id)
  assert.equal(ids.at(-1), msg.edited, 'the page before ends right before the first')
  assert.equal(ids[0], msg.sms, "a thread's id still reads the person's every thread")
  assert.equal(second.json.older, null)
  await c.close()
})

test('search finds words in any case and without accents, newest first, each with its conversation', async () => {
  const { client: c } = await client()
  const { json } = await c.call('imessage_search', { query: 'SIANDIEN susitinkam' })
  const found = json.messages as { id: string; chat: { name: string } }[]
  assert.deepEqual(
    found.map((m) => m.id),
    [msg.hello],
  )
  assert.equal(found[0]?.chat.name, 'Rūta Jonaitė')
  const nida = await c.call('imessage_search', { query: 'nida', chat: 'Kelionė' })
  assert.deepEqual(
    (nida.json.messages as { id: string }[]).map((m) => m.id),
    [msg.trip],
  )
  const unsent = await c.call('imessage_search', { query: 'secret' })
  assert.deepEqual(unsent.json.messages, [], "an unsent message's words are not found either")
  await c.close()
})

test("a person's name is their own conversation; one that fits several is a question back, never a guess", async () => {
  const { client: c } = await client()
  const { isError, text } = await c.call('imessage_messages', { chat: 'a' })
  assert.equal(isError, true)
  assert.match(text, /fits 3 conversations/)
  const jonas = await c.call('imessage_messages', { chat: 'Jonas' })
  assert.equal(
    jonas.isError,
    false,
    'a person with no conversation of their own is found in their group',
  )
  assert.equal((jonas.json.chat as { name: string }).name, 'Kelionė į Nidą')
  await c.close()
})

test('a photo comes back as a JPEG the agent can see; one iCloud keeps says how to fetch it', async () => {
  const { client: c } = await client()
  const { json } = await c.call('imessage_messages', { chat: 'Rūta' })
  const photo = (json.messages as { id: string; attachments?: { id: string }[] }[]).find(
    (m) => m.id === msg.photo,
  )
  const shown = await c.call('imessage_attachment', { id: photo?.attachments?.[0]?.id })
  assert.equal(shown.image?.mimeType, 'image/jpeg')
  assert.ok(
    Buffer.from(shown.image?.data ?? '', 'base64')
      .subarray(0, 2)
      .equals(Buffer.from([0xff, 0xd8])),
  )
  const cloud = (json.messages as { id: string; attachments?: { id: string }[] }[]).find(
    (m) => m.id === msg.cloud,
  )
  const missing = await c.call('imessage_attachment', { id: cloud?.attachments?.[0]?.id })
  assert.equal(missing.isError, true)
  assert.match(missing.text, /iCloud keeps it/)
  await c.close()
})

test('a wait answers the first message that fits, sent after it began', async () => {
  const { client: c } = await client()
  const waiting = c.call('imessage_wait', {
    chat: 'Swedbank',
    matching: '/\\b\\d{6}\\b/',
    timeout_seconds: 10,
  })
  setTimeout(() => {
    world.message({ chat: 4, from: bank, body: 'Sveiki', minutesAgo: 0 })
    world.message({ chat: 4, from: bank, body: 'Kodas 654321', minutesAgo: 0 })
  }, 300)
  const { json } = await waiting
  assert.equal(
    (json.message as { text: string }).text,
    'Kodas 654321',
    'the code, not the earlier one nor Sveiki',
  )
  const quiet = await c.call('imessage_wait', { timeout_seconds: 1 })
  assert.deepEqual(quiet.json, { timed_out: true, waited_seconds: 1 })
  await c.close()
})

test('nothing can be sent until the person turns sending on', async () => {
  const { client: c } = await client()
  const { tools } = (await c.request('tools/list', {})).result as { tools: { name: string }[] }
  assert.equal(
    tools.some((t) => t.name === 'imessage_send'),
    false,
  )
  await c.close()
})

test('a send the person approves goes to the newest thread, its file staged in Messages and logged', async () => {
  const file = join(world.dir, 'to-send.png')
  writeFileSync(file, PNG)
  const { client: c, runs } = await client(
    () => ({ action: 'accept', content: { send: true } }),
    true,
  )
  const sent = await c.call('imessage_send', { chat: 'Rūta', text: 'Atvažiuoju', files: [file] })
  assert.equal(sent.isError, false, sent.text)
  assert.equal(c.asked.length, 1)
  assert.match(String(c.asked[0]?.message), /Rūta Jonaitė[\s\S]*Atvažiuoju[\s\S]*to-send\.png/)
  const [args] = runs
  assert.equal(args?.[0], 'iMessage;-;+37061234567')
  assert.equal(args?.[1], 'Atvažiuoju')
  assert.ok(args?.[2]?.startsWith(join(world.config.attachmentsRoot, 'imessage-mcp')))
  assert.ok(existsSync(args?.[2] ?? ''))
  const log = readFileSync(join(world.config.logDir, 'sent.jsonl'), 'utf8')
  assert.match(log, /"text":"Atvažiuoju"/)
  await c.close()
})

test('a send the person declines, or one no person was asked about, is never made', async () => {
  const declined = await client(() => ({ action: 'accept', content: { send: false } }), true)
  const no = await declined.client.call('imessage_send', { chat: 'Rūta', text: 'x' })
  assert.equal(no.isError, true)
  assert.match(no.text, /said no/)
  assert.equal(declined.runs.length, 0)
  await declined.client.close()
  const cannotAsk = await client(null, true)
  const unasked = await cannotAsk.client.call('imessage_send', { chat: 'Rūta', text: 'x' })
  assert.match(unasked.text, /cannot ask the person first/)
  assert.equal(cannotAsk.runs.length, 0)
  await cannotAsk.client.close()
})

test('a send to nobody it knows, of nothing, or of a file that is not there is refused before anyone is asked', async () => {
  const { client: c, runs } = await client(
    () => ({ action: 'accept', content: { send: true } }),
    true,
  )
  for (const args of [
    { chat: '+37060000000', text: 'hi' },
    { chat: 'Rūta' },
    { chat: 'Rūta', files: ['relative.png'] },
    { chat: 'Rūta', files: ['/nonexistent/x.png'] },
  ]) {
    const refused = await c.call('imessage_send', args)
    assert.equal(refused.isError, true, JSON.stringify(args))
  }
  assert.equal(c.asked.length, 0)
  assert.equal(runs.length, 0)
  await c.close()
})

test('a database that cannot be opened names Full Disk Access and the app to turn it on for', async () => {
  const saved = world.config.messagesDb
  world.config.messagesDb = join(world.dir, 'missing', 'chat.db')
  const { client: c } = await client()
  const { isError, text } = await c.call('imessage_chats', {})
  assert.equal(isError, true)
  assert.match(text, /Full Disk Access/)
  world.config.messagesDb = saved
  await c.close()
})
