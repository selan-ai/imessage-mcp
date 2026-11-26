const NSSTRING = new TextEncoder().encode('NSString')
const STRING_TYPE = 0x2b // '+': the typedstream type of the C string that follows
const decoder = new TextDecoder('utf-8')

/**
 * A message's text. Since macOS Ventura Messages leaves the text column empty for all but a handful of messages and
 * keeps the words only in attributedBody, an NSAttributedString in Apple's typedstream archive, so a server reading
 * only text sees almost nothing.
 */
export function messageText(text: string, attributedBody: Uint8Array | null): string {
  const raw = text !== '' ? text : attributedBody ? archivedString(attributedBody) : ''
  return clean(raw)
}

/**
 * The first NSString in a typedstream archive: after the class name, a few class-version bytes, then '+' and the
 * length (one byte under 0x80, or 0x81 and two bytes, or 0x82 and four, little-endian) and the UTF-8 bytes.
 */
export function archivedString(archive: Uint8Array): string {
  const at = indexOf(archive, NSSTRING)
  if (at < 0) return ''
  let p = at + NSSTRING.length
  const typeAt = archive.indexOf(STRING_TYPE, p)
  if (typeAt < 0 || typeAt - p > 8) return ''
  p = typeAt + 1
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  let length = archive[p] ?? 0
  if (length === 0x81 && p + 3 <= archive.length) {
    length = view.getUint16(p + 1, true)
    p += 3
  } else if (length === 0x82 && p + 5 <= archive.length) {
    length = view.getUint32(p + 1, true)
    p += 5
  } else {
    p += 1
  }
  return decoder.decode(archive.subarray(p, Math.min(p + length, archive.length)))
}

/** Text without the U+FFFC marks Messages leaves where an attachment sits, and without trailing space. */
function clean(raw: string): string {
  return raw.replaceAll('￼', '').trim()
}

function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
  const first = needle[0]
  if (first === undefined) return -1
  for (let i = haystack.indexOf(first); i >= 0 && i <= haystack.length - needle.length; ) {
    let match = true
    for (let j = 1; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false
        break
      }
    }
    if (match) return i
    i = haystack.indexOf(first, i + 1)
  }
  return -1
}
