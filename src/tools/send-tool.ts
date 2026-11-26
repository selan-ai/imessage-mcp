import { basename } from 'node:path'
import { ArgumentError, SendRefusedError } from '#errors'
import type { Tool } from '#mcp/server'
import { conversations, findConversation } from '#messages/conversations'
import type { Store } from '#messages/store'
import { localIso } from '#messages/time'
import { checkFiles, type Runner, send } from '#send/send'
import { Args } from '#tools/args'
import { json } from '#tools/read-tools'

/**
 * Sends text and files to a conversation the person already has, after asking them. Listed only with
 * IMESSAGE_ALLOW_SEND=1. The person sees the recipient, the text and the files and says yes; a client that cannot
 * ask (no MCP elicitation) cannot send unless IMESSAGE_SEND_WITHOUT_ASKING=1 says it may.
 */
export function sendTool(store: Store, runner: Runner): Tool {
  return {
    name: 'imessage_send',
    description:
      "Sends a message, a photo or any file, or several, to a conversation in this Mac's Messages, as the " +
      'person. Only to a conversation they already have (imessage_chats), never a new number. The person is ' +
      'asked first and sees exactly what goes and to whom; a declined send is an error saying so. Write what ' +
      'they asked you to send, nothing they did not.',
    inputSchema: {
      type: 'object',
      properties: {
        chat: {
          type: 'string',
          description: "The conversation's id from imessage_chats, or a person's name.",
        },
        text: { type: 'string', description: 'The message, as it should read.' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Absolute paths of files to send, such as a photo: /Users/me/Desktop/photo.jpg.',
        },
      },
      required: ['chat'],
    },
    annotations: {
      title: 'Send a message',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async handle(raw, context) {
      const args = new Args(raw)
      const asked = args.string('chat')
      const text = args.verbatim('text')
      const files = args.strings('files')
      if (text.trim() === '' && files.length === 0)
        throw new ArgumentError('Send text, files, or both.')
      await checkFiles(files)
      const c = store.read((db) => findConversation(conversations(db, store.contacts()), asked))
      const shown = [
        `Send to ${c.name} (${c.services[0] ?? 'iMessage'})?`,
        text.trim() === '' ? '' : `\n${text}`,
        files.length === 0 ? '' : `\nFiles: ${files.map((f) => basename(f)).join(', ')}`,
      ].join('\n')
      const answer = await context.elicit(shown, {
        type: 'object',
        properties: {
          send: { type: 'boolean', title: 'Send it', description: 'Yes sends it now.' },
        },
        required: ['send'],
      })
      if (answer === null && !store.config.sendWithoutAsking) {
        throw new SendRefusedError(
          'Not sent: this client cannot ask the person first (it has no MCP elicitation). Ask them in the chat, ' +
            'or they can set IMESSAGE_SEND_WITHOUT_ASKING=1 to let it send without asking.',
        )
      }
      if (answer !== null && (answer.action !== 'accept' || answer.content.send !== true)) {
        throw new SendRefusedError(`Not sent: the person said no to sending it to ${c.name}.`)
      }
      await send(store.config, { chat: c.id, text, files }, runner)
      return json({ sent: true, to: c.name, chat: c.id, at: localIso(Date.now()) })
    },
  }
}
