import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { McpServer, type Tool } from '#mcp/server'
import { Client, World } from '#test/fixture'

const world = new World()
after(() => world.close())

const slow: Tool = {
  name: 'slow',
  description: 'Waits until cancelled.',
  inputSchema: { type: 'object', properties: {} },
  annotations: {
    title: 'Slow',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  async handle(_args, context) {
    await sleep(10_000, undefined, { signal: context.signal }).catch(() => undefined)
    return [{ type: 'text', text: context.signal.aborted ? 'cancelled' : 'finished' }]
  },
}

const asking: Tool = {
  ...slow,
  name: 'asking',
  async handle(_args, context) {
    const answer = await context.elicit('Go?', {
      type: 'object',
      properties: { go: { type: 'boolean' } },
    })
    return [{ type: 'text', text: JSON.stringify(answer) }]
  },
}

function server(): McpServer {
  return new McpServer({ name: 't', version: '0', instructions: 'i' }, [slow, asking])
}

test('a client asking a version this server speaks gets it, any other the newest', async () => {
  const client = new Client(server(), null)
  const old = await client.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
  })
  assert.equal((old.result as { protocolVersion: string }).protocolVersion, '2024-11-05')
  const future = await client.request('initialize', {
    protocolVersion: '2099-01-01',
    capabilities: {},
  })
  assert.equal((future.result as { protocolVersion: string }).protocolVersion, '2025-11-25')
  await client.close()
})

test('what is not JSON-RPC, or a method nobody serves, is a JSON-RPC error and the server keeps serving', async () => {
  const client = new Client(server(), null)
  const unknown = await client.request('resources/list', {})
  assert.equal((unknown.error as { code: number }).code, -32601)
  client.send('{not json')
  const ping = await client.request('ping', {})
  assert.deepEqual(ping.result, {})
  await client.close()
})

test('a call the client cancels is aborted, not left running', async () => {
  const client = new Client(server(), null)
  await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} })
  const pending = client.call('slow', {})
  await sleep(20)
  client.notify('notifications/cancelled', { requestId: 2 })
  assert.equal((await pending).text, 'cancelled')
  await client.close()
})

test("the person's answer reaches the tool, and a client that cannot ask answers null", async () => {
  const asks = new Client(server(), () => ({ action: 'accept', content: { go: true } }))
  await asks.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: { elicitation: {} },
  })
  assert.deepEqual(JSON.parse((await asks.call('asking', {})).text), {
    action: 'accept',
    content: { go: true },
  })
  await asks.close()
  const cannot = new Client(server(), null)
  await cannot.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} })
  assert.equal((await cannot.call('asking', {})).text, 'null')
  await cannot.close()
})
