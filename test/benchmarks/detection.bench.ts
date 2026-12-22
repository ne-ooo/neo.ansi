import { bench, describe } from 'vitest'
import { hasAnsi, parse, strip } from '../../src/index.js'

export let result: unknown
const timing = { warmupTime: 100, time: 300 }
console.info(`Runtime: Node.js ${process.versions.node}, ${process.platform}/${process.arch}`)

describe('ANSI detection and scanning', () => {
  const cases = [
    ['short plain', 'plain text without escape codes'],
    ['short SGR', '\x1b[31mRed text\x1b[0m'],
    ['prefixed SGR', 'status: \x1b[31merror\x1b[0m'],
    ['mixed CLI', '✓ \x1b[32mpassed\x1b[0m and \x1b[31mfailed\x1b[0m'],
    ['short C1', '\u009b31mRed text\u009b0m'],
    ['sparse SGR, 10k chars', `\x1b[31m${'x'.repeat(10_000)}\x1b[0m`],
    ['C1 OSC, 100k payload', `\u009d0;${'x'.repeat(100_000)}\u009cend`],
  ] as const
  for (const [name, input] of cases) {
    bench(`strip: ${name}`, () => { result = strip(input) }, timing)
  }
  for (const [name, input] of cases.slice(0, 4)) {
    bench(`hasAnsi: ${name}`, () => { result = hasAnsi(input) }, timing)
    bench(`parse: ${name}`, () => { result = parse(input) }, timing)
  }
})
