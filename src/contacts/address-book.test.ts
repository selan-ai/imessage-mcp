import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { AddressBook, normalize } from '#contacts/address-book'
import { World } from '#test/fixture'

const world = new World()
after(() => world.close())
world.contacts([
  { first: 'Rūta', last: 'Jonaitė', phones: ['8 612 34567'], emails: ['Ruta@Example.LT'] },
])

test('a number Messages writes in full finds the contact who saved it the local way', () => {
  const book = AddressBook.load(world.config.addressBookDir)
  assert.equal(book.lookup('+37061234567')?.name, 'Rūta Jonaitė')
  assert.equal(book.lookup('ruta@example.lt')?.name, 'Rūta Jonaitė', 'an address in any case')
  assert.equal(book.lookup('+37069999999'), null)
})

test('a short code or a sender name is its own key, not a suffix of a number', () => {
  assert.equal(normalize('Svarbu'), 'svarbu')
  assert.equal(normalize('1588'), '1588')
})

test('a Contacts folder that is not there is no names, never a failed call', () => {
  assert.equal(AddressBook.load('/nonexistent').lookup('+37061234567'), null)
})
