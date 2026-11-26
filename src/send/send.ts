import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFile, copyFile, mkdir, stat } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { Config } from '#config'
import { ArgumentError, CommandError } from '#errors'

const run = promisify(execFile)

/** The largest file sent: past it iMessage refuses, and the agent should say so rather than wait for a failure. */
const MAX_FILE_BYTES = 100 * 1024 * 1024

/**
 * The script that sends. Text and paths arrive as argv, never spliced into the source, so no message can become
 * AppleScript. Item 1 is the chat's guid, item 2 the text ("" for none), the rest files.
 */
const SEND_SCRIPT = `on run argv
  set chatId to item 1 of argv
  set theText to item 2 of argv
  tell application "Messages"
    set theChat to chat id chatId
    if theText is not "" then send theText to theChat
    repeat with i from 3 to count of argv
      send (POSIX file (item i of argv)) to theChat
    end repeat
  end tell
end run`

export type Outgoing = { chat: string; text: string; files: string[] }

/** Runs the send through Messages.app. A real one, unless a test hands in its own runner. */
export type Runner = (script: string, args: string[]) => Promise<void>

export const osascript: Runner = async (script, args) => {
  try {
    await run('osascript', ['-e', script, ...args], { timeout: 60_000 })
  } catch (error) {
    throw new CommandError(
      `Messages did not send it: ${error instanceof Error ? error.message : error}. The first send asks macOS to ` +
        'let this app control Messages (System Settings > Privacy & Security > Automation).',
    )
  }
}

/** Files checked before anyone is asked: an absolute path to a file that exists and iMessage can carry. */
export async function checkFiles(files: string[]): Promise<void> {
  for (const file of files) {
    if (!isAbsolute(file)) throw new ArgumentError(`files must be absolute paths: ${file}`)
    const info = await stat(file).catch(() => null)
    if (!info?.isFile()) throw new ArgumentError(`No file at ${file}.`)
    if (info.size > MAX_FILE_BYTES) throw new ArgumentError(`${file} is past iMessage's 100 MB.`)
  }
}

/**
 * Sends, then records it. Files are copied into Messages' own attachments folder first: since macOS Sonoma it fails
 * a file sent from elsewhere, silently, as "Not Delivered".
 */
export async function send(config: Config, outgoing: Outgoing, runner: Runner): Promise<void> {
  const staged: string[] = []
  if (outgoing.files.length > 0) {
    const dir = join(config.attachmentsRoot, 'imessage-mcp', randomUUID())
    await mkdir(dir, { recursive: true })
    for (const file of outgoing.files) {
      const copy = join(dir, basename(file))
      await copyFile(file, copy)
      staged.push(copy)
    }
  }
  await runner(SEND_SCRIPT, [outgoing.chat, outgoing.text, ...staged])
  await mkdir(config.logDir, { recursive: true })
  const entry = {
    at: new Date().toISOString(),
    chat: outgoing.chat,
    text: outgoing.text,
    files: outgoing.files,
  }
  await appendFile(join(config.logDir, 'sent.jsonl'), `${JSON.stringify(entry)}\n`)
}
