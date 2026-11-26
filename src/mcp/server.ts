import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { ToolError } from '#errors'
import {
  type Content,
  type Elicited,
  ErrorCode,
  type Id,
  type JsonSchema,
  PROTOCOL_VERSIONS,
  type Response,
  type ToolResult,
  type ToolSpec,
} from '#mcp/protocol'

/** What a tool's handler gets besides its arguments: a way to ask the person, and the call's cancellation. */
export type CallContext = {
  signal: AbortSignal
  /** Asks the person through the client, or answers null where the client cannot ask (no elicitation). */
  elicit: (message: string, schema: JsonSchema) => Promise<Elicited | null>
}

export type Tool = ToolSpec & {
  handle: (args: Record<string, unknown>, context: CallContext) => Promise<Content[]>
}

export type ServerInfo = { name: string; version: string; instructions: string }

/** An MCP server over one pair of streams: a client's stdio, or a test's. Nothing but JSON-RPC goes to output. */
export class McpServer {
  private readonly tools = new Map<string, Tool>()
  private readonly running = new Map<Id, AbortController>()
  private readonly asked = new Map<Id, (answer: Record<string, unknown> | null) => void>()
  private nextId = 0
  private canElicit = false

  private readonly info: ServerInfo

  constructor(info: ServerInfo, tools: Tool[]) {
    this.info = info
    for (const tool of tools) this.tools.set(tool.name, tool)
  }

  /** Serves until input ends, which is how a client says it is done. */
  serve(input: Readable, output: Writable): Promise<void> {
    const write = (message: unknown) => output.write(`${JSON.stringify(message)}\n`)
    const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })
    lines.on('line', (line) => {
      if (line.trim() !== '') void this.receive(line, write)
    })
    return new Promise((resolve) => lines.on('close', resolve))
  }

  private async receive(line: string, write: (message: unknown) => void): Promise<void> {
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        throw new SyntaxError()
      message = parsed as Record<string, unknown>
    } catch {
      write(failure(null, ErrorCode.parse, 'not a JSON-RPC message'))
      return
    }
    const id = message.id
    const method = message.method
    if (typeof method !== 'string') {
      if (isId(id)) this.answered(id, message)
      return
    }
    const params = isRecord(message.params) ? message.params : {}
    if (!isId(id)) {
      this.notified(method, params)
      return
    }
    write(await this.respond(id, method, params, write))
  }

  private async respond(
    id: Id,
    method: string,
    params: Record<string, unknown>,
    write: (message: unknown) => void,
  ): Promise<Response> {
    switch (method) {
      case 'initialize':
        return success(id, this.initialize(params))
      case 'ping':
        return success(id, {})
      case 'tools/list':
        return success(id, { tools: [...this.tools.values()].map(spec) })
      case 'tools/call':
        return this.call(id, params, write)
      default:
        return failure(id, ErrorCode.methodNotFound, `no method ${method}`)
    }
  }

  private initialize(params: Record<string, unknown>): Record<string, unknown> {
    const capabilities = isRecord(params.capabilities) ? params.capabilities : {}
    this.canElicit = isRecord(capabilities.elicitation)
    const asked = params.protocolVersion
    const version = PROTOCOL_VERSIONS.find((v) => v === asked) ?? PROTOCOL_VERSIONS[0]
    return {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: this.info.name, version: this.info.version },
      instructions: this.info.instructions,
    }
  }

  private async call(
    id: Id,
    params: Record<string, unknown>,
    write: (message: unknown) => void,
  ): Promise<Response> {
    const tool = typeof params.name === 'string' ? this.tools.get(params.name) : undefined
    if (!tool) return failure(id, ErrorCode.invalidParams, `no tool ${String(params.name)}`)
    const args = isRecord(params.arguments) ? params.arguments : {}
    const controller = new AbortController()
    this.running.set(id, controller)
    const context: CallContext = {
      signal: controller.signal,
      elicit: (message, schema) =>
        this.elicit({ message, requestedSchema: schema }, controller.signal, write),
    }
    try {
      const content = await tool.handle(args, context)
      return success(id, { content, isError: false } satisfies ToolResult)
    } catch (error) {
      // A ToolError is the tool's answer; anything else is a bug, said plainly rather than as a stack.
      const text =
        error instanceof ToolError ? error.message : `${tool.name} failed: ${messageOf(error)}`
      return success(id, { content: [{ type: 'text', text }], isError: true } satisfies ToolResult)
    } finally {
      this.running.delete(id)
    }
  }

  /** Asks the person; a call cancelled while they think is their cancel, never a yes. */
  private elicit(
    params: { message: string; requestedSchema: JsonSchema },
    signal: AbortSignal,
    write: (message: unknown) => void,
  ): Promise<Elicited | null> {
    if (!this.canElicit) return Promise.resolve(null)
    const id = `elicit-${++this.nextId}`
    return new Promise((resolve) => {
      const cancelled = () => {
        this.asked.delete(id)
        resolve({ action: 'cancel', content: {} })
      }
      signal.addEventListener('abort', cancelled, { once: true })
      this.asked.set(id, (answer) => {
        signal.removeEventListener('abort', cancelled)
        resolve(answer === null ? { action: 'cancel', content: {} } : elicited(answer))
      })
      write({ jsonrpc: '2.0', id, method: 'elicitation/create', params })
    })
  }

  private answered(id: Id, message: Record<string, unknown>): void {
    const resolve = this.asked.get(id)
    if (!resolve) return
    this.asked.delete(id)
    resolve(isRecord(message.result) ? message.result : null)
  }

  private notified(method: string, params: Record<string, unknown>): void {
    if (method === 'notifications/cancelled' && isId(params.requestId)) {
      this.running.get(params.requestId)?.abort()
    }
  }
}

function spec(tool: Tool): ToolSpec {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: tool.annotations,
  }
}

/** A client's elicitation answer read defensively: anything but accept, decline or cancel is a cancel. */
function elicited(result: Record<string, unknown>): Elicited {
  const action =
    result.action === 'accept' || result.action === 'decline' ? result.action : 'cancel'
  return { action, content: isRecord(result.content) ? result.content : {} }
}

function success(id: Id, result: unknown): Response {
  return { jsonrpc: '2.0', id, result }
}

function failure(id: Id | null, code: number, message: string): Response {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function isId(value: unknown): value is Id {
  return typeof value === 'string' || typeof value === 'number'
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
