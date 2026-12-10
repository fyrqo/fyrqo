/**
 * `SourceEdits` keeps magic-string's semantics for the operations the compiler uses (the expected strings are what
 * magic-string 1.4.5 gives), so compiled output did not change when it replaced magic-string.
 */
import { describe, expect, test } from 'bun:test'
import { SourceEdits } from '../../src/compiler/edits.ts'

const edit = (source: string, f: (s: SourceEdits) => void): string => {
  const s = new SourceEdits(source)
  f(s)
  return s.toString()
}

describe('SourceEdits', () => {
  test('no edits: the source as it is', () => {
    expect(edit('const a = <p />', () => {})).toBe('const a = <p />')
    expect(edit('', () => {})).toBe('')
  })

  test('insertions at one index: left before right, in call order, prependRight first', () => {
    expect(
      edit('abcdef', (s) => {
        s.appendLeft(3, 'L1')
        s.appendRight(3, 'R1')
        s.prependRight(3, 'P1')
        s.appendLeft(3, 'L2')
        s.appendRight(3, 'R2')
      }),
    ).toBe('abcL1L2P1R1R2def')
    expect(
      edit('abcdef', (s) => {
        s.appendRight(3, 'R')
        s.appendLeft(3, 'L')
      }),
    ).toBe('abcLRdef')
    expect(
      edit('abcdef', (s) => {
        s.prependRight(3, 'P')
        s.appendRight(3, 'R')
        s.prependRight(3, 'Q')
      }),
    ).toBe('abcQPRdef')
  })

  test('at the start and the end, with prepend and append', () => {
    expect(
      edit('abc', (s) => {
        s.prepend('P')
        s.appendLeft(0, 'L')
        s.appendRight(0, 'R')
        s.prependRight(0, 'Q')
      }),
    ).toBe('PLQRabc')
    expect(
      edit('abc', (s) => {
        s.appendRight(3, 'R')
        s.append('A')
        s.appendLeft(3, 'L')
        s.prependRight(3, 'Q')
      }),
    ).toBe('abcLQRA')
  })

  test('an empty source: a right insert comes before a left one', () => {
    expect(
      edit('', (s) => {
        s.appendLeft(0, 'L')
        s.appendRight(0, 'R')
        s.prepend('<')
        s.append('>')
      }),
    ).toBe('<RL>')
  })

  test('overwrite drops what was inserted at its edges, and keeps what is outside them', () => {
    expect(
      edit('abcdef', (s) => {
        s.appendRight(1, '[')
        s.appendLeft(4, ']')
        s.appendLeft(1, '<')
        s.appendRight(4, '>')
        s.overwrite(1, 4, 'X')
      }),
    ).toBe('a<X>ef')
    // Inserted at its edges afterwards: attached to the new text.
    expect(
      edit('abcdef', (s) => {
        s.overwrite(1, 4, 'X')
        s.appendLeft(4, '!')
        s.appendRight(1, '?')
        s.prependRight(1, '¿')
      }),
    ).toBe('a¿?X!ef')
  })

  test('overwrite again: the same range, a larger one; never inside an overwritten one', () => {
    expect(
      edit('abcdef', (s) => {
        s.overwrite(1, 3, 'X')
        s.overwrite(1, 3, 'Y')
      }),
    ).toBe('aYdef')
    expect(
      edit('abcdef', (s) => {
        s.overwrite(1, 3, 'X')
        s.overwrite(0, 4, 'Y')
      }),
    ).toBe('Yef')
    expect(
      edit('abcdef', (s) => {
        s.appendLeft(2, 'x')
        s.remove(3, 4)
        s.overwrite(1, 5, 'Y')
      }),
    ).toBe('aYf')
    const s = new SourceEdits('abcdef').overwrite(1, 4, 'X')
    expect(() => s.appendLeft(2, 'y')).toThrow('cannot insert at 2')
    expect(() => new SourceEdits('abcdef').overwrite(1, 3, 'X').overwrite(2, 4, 'Y')).toThrow(
      'cannot insert at 2',
    )
  })

  test('remove drops what was inserted inside, and keeps what is at its edges', () => {
    expect(
      edit('abcdef', (s) => {
        s.appendLeft(2, 'i')
        s.appendRight(1, 's')
        s.appendLeft(4, 'e')
        s.appendLeft(1, '<')
        s.appendRight(4, '>')
        s.remove(1, 4)
      }),
    ).toBe('a<se>ef')
  })

  test('remove, then insert into the removed range; overlapping removes; remove and overwrite', () => {
    expect(
      edit('abcdef', (s) => {
        s.remove(1, 5)
        s.appendLeft(3, 'x')
      }),
    ).toBe('axf')
    expect(
      edit('abcdef', (s) => {
        s.remove(1, 3)
        s.remove(2, 5)
      }),
    ).toBe('af')
    expect(
      edit('abcdef', (s) => {
        s.overwrite(1, 3, 'X')
        s.remove(1, 3)
      }),
    ).toBe('adef')
    expect(
      edit('abcdef', (s) => {
        s.remove(1, 3)
        s.overwrite(1, 3, 'X')
      }),
    ).toBe('aXdef')
  })

  test('edits in any order', () => {
    expect(
      edit('abcdef', (s) => {
        s.overwrite(4, 6, 'Z')
        s.overwrite(0, 2, 'A')
        s.appendLeft(3, '-')
      }),
    ).toBe('Ac-dZ')
  })

  test('empty ranges: remove does nothing, overwrite refuses', () => {
    expect(edit('abcdef', (s) => s.remove(2, 2))).toBe('abcdef')
    expect(() => new SourceEdits('abcdef').overwrite(2, 2, 'x')).toThrow(RangeError)
    expect(() => new SourceEdits('abcdef').overwrite(3, 2, 'x')).toThrow(RangeError)
  })

  test('offsets are UTF-16 code units, as the parser gives them', () => {
    expect(
      edit('😀é中', (s) => {
        s.overwrite(2, 3, 'e')
        s.appendRight(3, '|')
        s.appendLeft(2, '^')
      }),
    ).toBe('😀^e|中')
  })

  test('offsets outside the source are refused (magic-string counts a negative one from the end)', () => {
    expect(() => new SourceEdits('abc').appendLeft(4, 'x')).toThrow(RangeError)
    expect(() => new SourceEdits('abc').appendRight(-1, 'x')).toThrow(RangeError)
    expect(() => new SourceEdits('abc').prependRight(1.5, 'x')).toThrow(RangeError)
    expect(() => new SourceEdits('abc').remove(0, 4)).toThrow(RangeError)
  })

  test('the compiler’s island wrapper: an overwritten JSX root inside a wrapped initializer', () => {
    const source = 'export const Counter = () => <button>+</button>\n'
    const start = source.indexOf('() =>')
    const jsx = source.indexOf('<button>')
    const end = source.lastIndexOf('>') + 1
    expect(
      edit(source, (s) => {
        s.overwrite(jsx, end, 'h("button")')
        s.prependRight(start, 'island("Counter", ')
        s.appendLeft(end, ')')
        s.prepend('import { island } from "x";\n')
      }),
    ).toBe(
      'import { island } from "x";\nexport const Counter = island("Counter", () => h("button"))\n',
    )
  })
})
