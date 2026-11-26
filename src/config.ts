import { homedir } from 'node:os'
import { join } from 'node:path'

/** Where this Mac keeps what the server reads, and whether it may send. Every path can be moved for a test. */
export type Config = {
  messagesDb: string
  attachmentsRoot: string
  addressBookDir: string
  logDir: string
  /** Sending tools exist only when IMESSAGE_ALLOW_SEND=1: a server set up to read cannot send even by mistake. */
  allowSend: boolean
  /** A client that cannot ask the person (no MCP elicitation) may send only when this is set too. */
  sendWithoutAsking: boolean
}

export function configFrom(env: NodeJS.ProcessEnv): Config {
  const home = homedir()
  return {
    messagesDb: env.IMESSAGE_DB_PATH || join(home, 'Library/Messages/chat.db'),
    attachmentsRoot: join(home, 'Library/Messages/Attachments'),
    addressBookDir:
      env.IMESSAGE_ADDRESSBOOK_DIR || join(home, 'Library/Application Support/AddressBook'),
    logDir: join(home, 'Library/Logs/imessage-mcp'),
    allowSend: env.IMESSAGE_ALLOW_SEND === '1',
    sendWithoutAsking: env.IMESSAGE_SEND_WITHOUT_ASKING === '1',
  }
}
