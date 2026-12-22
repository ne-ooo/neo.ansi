import { describe, expect, it } from 'vitest'
import { findNextAnsiIndex, findNextC1AnsiIndex } from '../../src/core/scanner.js'
import { hasAnsi, parse, strip } from '../../src/index.js'

describe('ANSI introducer searches', () => {
  it('reports UTF-16 offsets across byte-loop and native-search boundaries', () => {
    for (const length of [0, 1, 14, 15, 16, 17, 127, 128, 1024]) {
      const prefix = '🚀' + 'x'.repeat(length)
      const input = `${prefix}\x1b[31mred\u009b0mend`
      const first = prefix.length
      const second = first + '\x1b[31mred'.length
      expect(findNextAnsiIndex(input)).toBe(first)
      expect(findNextAnsiIndex(input, first)).toBe(first)
      expect(findNextAnsiIndex(input, first + 1)).toBe(second)
      expect(findNextC1AnsiIndex(input)).toBe(second)
      expect(findNextAnsiIndex(input, second + 1)).toBe(-1)
      expect(strip(input)).toBe(`${prefix}redend`)
      expect(parse(input).sequences.map(({ start }) => start)).toEqual([first, second])
    }
  })

  it('recognizes exactly the supported C1 controls after a long prefix', () => {
    const prefix = 'x'.repeat(32)
    for (let code = 0x80; code <= 0x9f; code++) {
      const supported = code === 0x90 || code === 0x98 || code >= 0x9b
      const input = prefix + String.fromCharCode(code)
      expect(hasAnsi(input)).toBe(supported)
      expect(findNextAnsiIndex(input)).toBe(supported ? prefix.length : -1)
      expect(findNextC1AnsiIndex(input)).toBe(supported ? prefix.length : -1)
    }
  })

  it('resets native search state between matches and misses', () => {
    const prefix = 'x'.repeat(128)
    for (let index = 0; index < 4; index++) {
      expect(findNextAnsiIndex(`${prefix}\x1b[0m`)).toBe(128)
      expect(findNextAnsiIndex(prefix)).toBe(-1)
      expect(findNextAnsiIndex(`\x1b[0m${prefix}`)).toBe(0)
    }
  })
})
