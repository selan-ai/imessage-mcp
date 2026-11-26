import assert from 'node:assert/strict'
import { test } from 'node:test'
import { archivedString, messageText } from '#messages/body'
import { archive } from '#test/fixture'

test('the text Messages keeps only in attributedBody is read, short and long alike', () => {
  assert.equal(archivedString(archive('Labas, rytoj 9:00?')), 'Labas, rytoj 9:00?')
  const long = 'ą'.repeat(300)
  assert.equal(
    archivedString(archive(long)),
    long,
    'a length past 0x80 is written as 0x81 and two bytes',
  )
})

test('the text column wins where Messages still fills it', () => {
  assert.equal(messageText('plain', archive('archived')), 'plain')
})

test('the marks Messages leaves where an attachment sits are not text', () => {
  assert.equal(messageText('', archive('￼￼žiūrėk ')), 'žiūrėk')
})

test('a blob with no NSString is no text rather than an error', () => {
  assert.equal(archivedString(Uint8Array.of(1, 2, 3)), '')
})
