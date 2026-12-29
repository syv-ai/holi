import { describe, expect, it } from 'vitest'
import { readVCard } from '../main/carddav-vcard'

const scope = { vault: 'ada/notes', provider: 'open-standards', account: 'work' }

describe('CardDAV vCard mapping', () => {
  it('preserves Unicode names and every email address with address-book scope', () => {
    const contact = readVCard(
      [
        'BEGIN:VCARD',
        'VERSION:4.0',
        'UID:person-1',
        'FN;CHARSET=UTF-8:Zoë 李',
        'EMAIL;TYPE=work:zoe@example.test',
        'EMAIL;TYPE=home:zoe.home@example.test',
        'END:VCARD',
      ].join('\r\n'),
      scope,
      'book-a',
      'person-1.vcf',
    )
    expect(contact).toMatchObject({
      ...scope,
      id: 'person-1.vcf',
      parentId: 'book-a',
      name: 'Zoë 李',
      addresses: [
        { address: 'zoe@example.test', type: 'work' },
        { address: 'zoe.home@example.test', type: 'home' },
      ],
    })
  })

  it('ignores malformed or unusable cards', () => {
    expect(readVCard('', scope, 'book-a', 'empty-input')).toBeNull()
    expect(
      readVCard(
        'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:First\r\nEMAIL:first@example.test\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:4.0\r\nFN:Second\r\nEMAIL:second@example.test\r\nEND:VCARD',
        scope,
        'book-a',
        'multiple',
      ),
    ).toBeNull()
    expect(readVCard('not a card', scope, 'book-a', 'broken')).toBeNull()
    expect(
      readVCard(
        'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:No address\r\nEND:VCARD',
        scope,
        'book-a',
        'empty',
      ),
    ).toBeNull()
  })
})
