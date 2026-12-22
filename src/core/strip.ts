/**
 * Strip ANSI escape codes from strings
 *
 * Zero-dependency implementation combining an order-resolved linear-time
 * ECMA-48 RegExp fast path with the allocation-light scanner for selective
 * preservation, tiny inputs, and large control-string payloads.
 */

import {
  findNextAnsiIndex,
  findNextC1AnsiIndex,
  scanAnsiSequence,
  scannedSequenceEnd,
  scannedSequenceType,
} from './scanner.js'
import {
  ANSI_STRIP_PATTERN,
  isAnsiC1Code,
  MEMORY_DETACH_THRESHOLD,
  REGEXP_MIN_SUBJECT_LENGTH,
  REGEXP_SCAN_THRESHOLD,
} from './constants.js'
import { finalizeScannedString } from './string-memory.js'
import type { StripOptions } from '../types.js'
import { AnsiType } from '../types.js'

function ansiTypeBit(type: AnsiType): number {
  switch (type) {
    case AnsiType.CSI:
      return 1 << 0
    case AnsiType.OSC:
      return 1 << 1
    case AnsiType.DCS:
      return 1 << 2
    case AnsiType.SOS:
      return 1 << 3
    case AnsiType.PM:
      return 1 << 4
    case AnsiType.APC:
      return 1 << 5
    case AnsiType.Simple:
      return 1 << 6
    case AnsiType.Unknown:
      return 1 << 7
  }
}

function createPreserveMask(preserve: readonly AnsiType[] | undefined): number {
  let mask = 0
  if (!preserve) return mask

  for (let i = 0; i < preserve.length; i++) {
    const type = preserve[i]
    if (type !== undefined) mask |= ansiTypeBit(type)
  }

  return mask
}

function isStringControlAt(input: string, index: number): boolean {
  const c0 = input.charCodeAt(index)
  if (c0 === 0x1b) {
    if (index + 1 >= input.length) return false
    const c1 = input.charCodeAt(index + 1)
    return (
      c1 === 0x5d ||
      c1 === 0x50 ||
      c1 === 0x58 ||
      c1 === 0x5e ||
      c1 === 0x5f
    )
  }
  return (
    c0 === 0x9d ||
    c0 === 0x90 ||
    c0 === 0x98 ||
    c0 === 0x9e ||
    c0 === 0x9f
  )
}

function stripWithScanner(
  input: string,
  firstAnsi: number,
  preserveMask: number,
  hasC1: boolean
): string {
  const shouldPreserve = preserveMask !== 0
  const parts: string[] = []
  let cursor = 0
  let sequenceStart = firstAnsi

  while (sequenceStart !== -1) {
    const packed = scanAnsiSequence(input, sequenceStart)
    const end = scannedSequenceEnd(packed)

    if (sequenceStart > cursor) {
      parts.push(input.slice(cursor, sequenceStart))
    }

    if (
      shouldPreserve &&
      (preserveMask & ansiTypeBit(scannedSequenceType(packed))) !== 0
    ) {
      parts.push(input.slice(sequenceStart, end))
    }

    cursor = end
    sequenceStart = hasC1
      ? findNextAnsiIndex(input, end)
      : input.indexOf('\x1b', end)
  }

  if (cursor < input.length) {
    parts.push(input.slice(cursor))
  }

  return finalizeScannedString(
    input.length,
    parts.join(''),
    parts.length > 1,
    true,
    input.length >= REGEXP_SCAN_THRESHOLD
  )
}

function stripDefault(input: string): string {
  const len = input.length
  if (len === 0) return input

  if (len < REGEXP_MIN_SUBJECT_LENGTH) {
    for (let i = 0; i < len; i++) {
      const code = input.charCodeAt(i)
      if (code === 0x1b || isAnsiC1Code(code)) {
        return stripWithScanner(input, i, 0, true)
      }
    }
    return input
  }

  // Large inputs whose first sequence is a control string (OSC/DCS/SOS/PM/APC)
  // use the standalone candidate-search scanner to avoid Irregexp's slower
  // negated payload loop inside the unified alternation; plain large inputs
  // return directly on miss.
  if (len >= MEMORY_DETACH_THRESHOLD) {
    const firstCode = input.charCodeAt(0)
    const firstAnsi =
      firstCode === 0x1b || isAnsiC1Code(firstCode)
        ? 0
        : findNextAnsiIndex(input)
    if (firstAnsi === -1) return input
    if (isStringControlAt(input, firstAnsi)) {
      return stripWithScanner(input, firstAnsi, 0, true)
    }
  }

  const result = input.replace(ANSI_STRIP_PATTERN, '')
  if (result.length === len) return input
  return finalizeScannedString(len, result, false, true, true)
}

function stripWithPreserveMask(input: string, preserveMask: number): string {
  const len = input.length
  if (len === 0) return input

  const firstCode = input.charCodeAt(0)
  const firstAnsi =
    firstCode === 0x1b || isAnsiC1Code(firstCode)
      ? 0
      : findNextAnsiIndex(input)
  if (firstAnsi === -1) return input

  const hasC1 =
    input.charCodeAt(firstAnsi) !== 0x1b ||
    findNextC1AnsiIndex(input, firstAnsi + 1) !== -1

  return stripWithScanner(input, firstAnsi, preserveMask, hasC1)
}

/**
 * Strip supported ANSI escape sequences from a string
 *
 * This is the primary function for removing ANSI codes.
 * It handles CSI, string controls, simple ESC sequences, and 8-bit C1 forms.
 *
 * @param input - Input string with ANSI codes
 * @param options - Optional configuration for stripping behavior
 * @returns String with ANSI codes removed
 *
 * @example
 * ```ts
 * strip('\x1b[31mRed text\x1b[0m')
 * // => 'Red text'
 *
 * strip('\x1b[1;32mBold green\x1b[0m text')
 * // => 'Bold green text'
 *
 * strip('Normal \x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\ text')
 * // => 'Normal link text'
 * ```
 */
export function strip(input: string, options?: StripOptions): string {
  const preserveMask = createPreserveMask(options?.preserve)
  if (preserveMask === 0) {
    return stripDefault(input)
  }

  return stripWithPreserveMask(input, preserveMask)
}

/**
 * Strip ANSI codes from multiple lines
 *
 * Convenience function for processing multiple lines at once.
 * More efficient than calling strip() on each line separately.
 *
 * @param lines - Array of strings with ANSI codes
 * @param options - Optional configuration for stripping behavior
 * @returns Array of strings with ANSI codes removed
 *
 * @example
 * ```ts
 * stripLines([
 *   '\x1b[31mLine 1\x1b[0m',
 *   '\x1b[32mLine 2\x1b[0m',
 *   'Line 3'
 * ])
 * // => ['Line 1', 'Line 2', 'Line 3']
 * ```
 */
export function stripLines(lines: string[], options?: StripOptions): string[] {
  const len = lines.length
  const result = new Array<string>(len)
  const preserveMask = createPreserveMask(options?.preserve)

  if (preserveMask === 0) {
    for (let i = 0; i < len; i++) {
      result[i] = stripDefault(lines[i]!)
    }
  } else {
    for (let i = 0; i < len; i++) {
      result[i] = stripWithPreserveMask(lines[i]!, preserveMask)
    }
  }

  return result
}
