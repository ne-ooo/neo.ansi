/**
 * Parse ANSI escape sequences and return stripped text plus metadata.
 *
 * Common CSI sequences are parsed inline in a single pass without re-scanning;
 * non-CSI sequences delegate to the shared allocation-light scanner.
 */

import {
  CHAR_CODE,
  isAnsiC1Code,
  MEMORY_DETACH_THRESHOLD,
  REGEXP_SCAN_THRESHOLD,
} from './constants.js'
import {
  findNextAnsiIndex,
  scanAnsiSequence,
  scannedSequenceEnd,
  scannedSequenceType,
} from './scanner.js'
import {
  detachScannedSubstring,
  finalizeScannedString,
} from './string-memory.js'
import type { AnsiSequence, ParseResult } from '../types.js'
import { AnsiType } from '../types.js'

const MAX_INLINE_TEXT_PARTS = 128

/**
 * Parse ANSI escape sequences from an input string.
 *
 * @param input - Input string potentially containing ANSI codes
 * @returns Stripped text and sequence metadata
 */
export function parse(input: string): ParseResult {
  const len = input.length
  if (len === 0) {
    return { text: '', sequences: [] }
  }

  const firstCode = input.charCodeAt(0)
  const firstSequenceStart =
    firstCode === CHAR_CODE.ESC || isAnsiC1Code(firstCode)
      ? 0
      : findNextAnsiIndex(input)
  if (firstSequenceStart === -1) {
    return { text: input, sequences: [] }
  }

  const detachMetadata = len >= MEMORY_DETACH_THRESHOLD
  const sequences: AnsiSequence[] = []
  let text = ''
  let textPartCount = 0
  let textParts: string[] | undefined
  let textStart = 0
  let sequenceStart = firstSequenceStart

  while (sequenceStart !== -1) {
    if (sequenceStart > textStart) {
      const part = input.slice(textStart, sequenceStart)
      if (textParts !== undefined) {
        textParts.push(part)
      } else if (textPartCount < MAX_INLINE_TEXT_PARTS) {
        text += part
        textPartCount++
      } else {
        textParts = [text, part]
        text = ''
      }
    }

    const introducer = input.charCodeAt(sequenceStart)
    const isEscCsi =
      introducer === CHAR_CODE.ESC &&
      sequenceStart + 1 < len &&
      input.charCodeAt(sequenceStart + 1) === CHAR_CODE.LEFT_BRACKET
    const isC1Csi = introducer === CHAR_CODE.C1_CSI

    let end: number

    if (isEscCsi || isC1Csi) {
      const parameterStart = isEscCsi ? sequenceStart + 2 : sequenceStart + 1
      let cursor = parameterStart
      let privateMarkerEnd = parameterStart
      let inPrivatePrefix = true
      let hasSemicolon = false

      while (cursor < len) {
        const code = input.charCodeAt(cursor)
        if (code < 0x30 || code > 0x3f) break
        if (inPrivatePrefix) {
          if (code >= 0x3c) {
            privateMarkerEnd = cursor + 1
          } else {
            inPrivatePrefix = false
            if (code === CHAR_CODE.SEMICOLON) hasSemicolon = true
          }
        } else if (code === CHAR_CODE.SEMICOLON) {
          hasSemicolon = true
        }
        cursor++
      }

      const parameterEnd = cursor
      const intermediateStart = cursor

      while (cursor < len) {
        const code = input.charCodeAt(cursor)
        if (code < 0x20 || code > 0x2f) break
        cursor++
      }

      const intermediateEnd = cursor

      if (cursor < len) {
        const finalCode = input.charCodeAt(cursor)
        if (finalCode >= 0x40 && finalCode <= 0x7e) {
          end = cursor + 1

          const rawValue = input.slice(sequenceStart, end)
          const raw = detachMetadata
            ? detachScannedSubstring(len, rawValue)
            : rawValue

          const parameterBytes =
            parameterEnd === parameterStart
              ? ''
              : detachMetadata
                ? detachScannedSubstring(
                    len,
                    input.slice(parameterStart, parameterEnd)
                  )
                : input.slice(parameterStart, parameterEnd)

          const intermediateBytes =
            intermediateEnd === intermediateStart
              ? ''
              : detachMetadata
                ? detachScannedSubstring(
                    len,
                    input.slice(intermediateStart, intermediateEnd)
                  )
                : input.slice(intermediateStart, intermediateEnd)

          const finalChar = input.charAt(cursor)
          const hasPrivateMarker = privateMarkerEnd > parameterStart

          let params: string[]
          if (parameterEnd === privateMarkerEnd) {
            params = []
          } else {
            const parameterData = hasPrivateMarker
              ? input.slice(privateMarkerEnd, parameterEnd)
              : parameterBytes
            if (!hasSemicolon) {
              params = [
                hasPrivateMarker && detachMetadata
                  ? detachScannedSubstring(len, parameterData)
                  : parameterData,
              ]
            } else {
              const splitParams = parameterData.split(';')
              if (detachMetadata) {
                for (let i = 0; i < splitParams.length; i++) {
                  splitParams[i] = detachScannedSubstring(len, splitParams[i]!)
                }
              }
              params = splitParams
            }
          }

          if (hasPrivateMarker) {
            const privateMarkerValue = input.slice(
              parameterStart,
              privateMarkerEnd
            )
            sequences.push({
              type: AnsiType.CSI,
              raw,
              start: sequenceStart,
              end,
              params,
              parameterBytes,
              intermediateBytes,
              privateMarker: detachMetadata
                ? detachScannedSubstring(len, privateMarkerValue)
                : privateMarkerValue,
              final: finalChar,
            })
          } else {
            sequences.push({
              type: AnsiType.CSI,
              raw,
              start: sequenceStart,
              end,
              params,
              parameterBytes,
              intermediateBytes,
              final: finalChar,
            })
          }
        } else {
          end = cursor
          const rawValue = input.slice(sequenceStart, end)
          sequences.push({
            type: AnsiType.Unknown,
            raw: detachMetadata
              ? detachScannedSubstring(len, rawValue)
              : rawValue,
            start: sequenceStart,
            end,
          })
        }
      } else {
        end = cursor
        const rawValue = input.slice(sequenceStart, end)
        sequences.push({
          type: AnsiType.Unknown,
          raw: detachMetadata
            ? detachScannedSubstring(len, rawValue)
            : rawValue,
          start: sequenceStart,
          end,
        })
      }
    } else {
      const packed = scanAnsiSequence(input, sequenceStart)
      const type = scannedSequenceType(packed)
      end = scannedSequenceEnd(packed)
      const rawValue = input.slice(sequenceStart, end)
      sequences.push({
        type,
        raw: detachMetadata ? detachScannedSubstring(len, rawValue) : rawValue,
        start: sequenceStart,
        end,
      })
    }

    textStart = end
    sequenceStart = findNextAnsiIndex(input, end)
  }

  if (textStart < len) {
    const part = input.slice(textStart)
    if (textParts !== undefined) {
      textParts.push(part)
    } else if (textPartCount < MAX_INLINE_TEXT_PARTS) {
      text += part
    } else {
      textParts = [text, part]
    }
  }

  const finalText = textParts !== undefined ? textParts.join('') : text

  return {
    text: finalizeScannedString(
      len,
      finalText,
      textParts !== undefined,
      true,
      len >= REGEXP_SCAN_THRESHOLD
    ),
    sequences,
  }
}
