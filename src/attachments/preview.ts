import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { CommandError } from '#errors'

const run = promisify(execFile)

/** The longest side a picture is sent at: what Claude reads images at, so a larger one costs tokens and adds nothing. */
export const MAX_SIDE = 1568

/** A picture's largest size in bytes; past it the next step down is tried. */
export const MAX_BYTES = 600 * 1024

const STEPS = [
  { side: MAX_SIDE, quality: 70 },
  { side: 1024, quality: 60 },
  { side: 768, quality: 50 },
] as const

export type Picture = { data: string; mimeType: 'image/jpeg' | 'image/png' }

/**
 * A picture an agent can see: an image as a JPEG at most MAX_SIDE a side (iPhones send HEIC, which no model reads),
 * by sips; anything else Quick Look can draw (a PDF's first page, a video's frame) as its thumbnail, by qlmanage.
 * Both ship with macOS: nothing is installed for this.
 */
export async function picture(path: string, isImage: boolean): Promise<Picture> {
  const dir = await mkdtemp(join(tmpdir(), 'imessage-mcp-'))
  try {
    if (isImage) {
      const out = join(dir, 'picture.jpg')
      // Smaller until it fits: a client carries a tool's answer whole, and some refuse one past a megabyte.
      for (const step of STEPS) {
        await command('sips', [
          '-s',
          'format',
          'jpeg',
          '-s',
          'formatOptions',
          String(step.quality),
          '-Z',
          String(step.side),
          path,
          '--out',
          out,
        ])
        const jpeg = await readFile(out)
        if (jpeg.length <= MAX_BYTES || step === STEPS.at(-1)) {
          return { data: jpeg.toString('base64'), mimeType: 'image/jpeg' }
        }
      }
    }
    await command('qlmanage', ['-t', '-s', String(MAX_SIDE), '-o', dir, path])
    const drawn = (await readdir(dir)).find((name) => name.startsWith(basename(path)))
    if (!drawn) throw new CommandError(`Quick Look has no picture of ${basename(path)}.`)
    return { data: (await readFile(join(dir, drawn))).toString('base64'), mimeType: 'image/png' }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function command(file: string, args: string[]): Promise<void> {
  try {
    await run(file, args, { timeout: 30_000 })
  } catch (error) {
    throw new CommandError(
      `${file} could not read the file: ${error instanceof Error ? error.message : error}`,
    )
  }
}
