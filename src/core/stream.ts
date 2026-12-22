/**
 * Incremental ANSI stripping for inputs split across arbitrary chunks.
 *
 * The state machine retains only its current parser state and, when needed,
 * one trailing UTF-16 high surrogate. Control-string payloads are never
 * buffered or rescanned.
 */

import { findNextAnsiIndex } from './scanner.js'
import {
  ANSI_INTRODUCER_TEST_PATTERN,
  isAnsiC1Code,
  OSC_STRING_CANDIDATE_PATTERN,
  OSC_STRING_CANDIDATE_TEST_PATTERN,
  REGEXP_MIN_SUBJECT_LENGTH,
  REGEXP_SCAN_THRESHOLD,
  STRING_CANDIDATE_PATTERN,
  STRING_CANDIDATE_TEST_PATTERN,
  STRING_SEARCH_THRESHOLD,
} from './constants.js'
import { finalizeScannedString } from './string-memory.js'
import type { StreamingStripper } from '../types.js'

const enum StreamState {
  Ground,
  Escape,
  EscapeIntermediate,
  CsiParameter,
  CsiIntermediate,
  Osc,
  StringControl,
  StringEscape,
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

class AnsiStreamingStripper implements StreamingStripper {
  private state = StreamState.Ground
  private pendingHighSurrogate = ''

  write(chunk: string): string {
    const len = chunk.length
    if (len === 0) return ''

    const state = this.state

    // Fast path: chunk inside an OSC or string-control payload with no
    // terminator or canceler produces no visible output and allocates nothing.
    if (state === StreamState.Osc) {
      if (len < REGEXP_MIN_SUBJECT_LENGTH) {
        let hasCandidate = false
        for (let i = 0; i < len; i++) {
          const code = chunk.charCodeAt(i)
          if (
            code === 0x07 ||
            code === 0x18 ||
            code === 0x1a ||
            code === 0x1b ||
            (code >= 0x80 && code <= 0x9f)
          ) {
            hasCandidate = true
            break
          }
        }
        if (!hasCandidate) return ''
        return this.writeSlow(chunk, false)
      }

      if (!OSC_STRING_CANDIDATE_TEST_PATTERN.test(chunk)) {
        return ''
      }
      return this.writeSlow(chunk, true)
    }

    if (state === StreamState.StringControl) {
      if (len < REGEXP_MIN_SUBJECT_LENGTH) {
        let hasCandidate = false
        for (let i = 0; i < len; i++) {
          const code = chunk.charCodeAt(i)
          if (
            code === 0x18 ||
            code === 0x1a ||
            code === 0x1b ||
            (code >= 0x80 && code <= 0x9f)
          ) {
            hasCandidate = true
            break
          }
        }
        if (!hasCandidate) return ''
        return this.writeSlow(chunk, false)
      }

      if (!STRING_CANDIDATE_TEST_PATTERN.test(chunk)) {
        return ''
      }
      return this.writeSlow(chunk, true)
    }

    // Fast path: plain ground-state chunk with no pending surrogate.
    if (state === StreamState.Ground && this.pendingHighSurrogate.length === 0) {
      if (len < REGEXP_MIN_SUBJECT_LENGTH) {
        let hasAnsi = false
        for (let i = 0; i < len; i++) {
          const code = chunk.charCodeAt(i)
          if (code === 0x1b || isAnsiC1Code(code)) {
            hasAnsi = true
            break
          }
        }
        if (!hasAnsi) {
          const lastCode = chunk.charCodeAt(len - 1)
          if (isHighSurrogate(lastCode)) {
            this.pendingHighSurrogate = String.fromCharCode(lastCode)
            return chunk.slice(0, len - 1)
          }
          return chunk
        }
        return this.writeSlow(chunk, false)
      }

      const firstCode = chunk.charCodeAt(0)
      if (firstCode !== 0x1b && !isAnsiC1Code(firstCode)) {
        if (!ANSI_INTRODUCER_TEST_PATTERN.test(chunk)) {
          const lastCode = chunk.charCodeAt(len - 1)
          if (isHighSurrogate(lastCode)) {
            this.pendingHighSurrogate = String.fromCharCode(lastCode)
            return chunk.slice(0, len - 1)
          }
          return chunk
        }
        return this.writeSlow(chunk, true)
      }
    }

    return this.writeSlow(chunk, false)
  }

  end(): string {
    const tail = this.pendingHighSurrogate
    this.state = StreamState.Ground
    this.pendingHighSurrogate = ''
    return tail
  }

  private writeSlow(input: string, initialRegexMatched: boolean): string {
    const len = input.length
    const initialState = this.state
    const hadPendingAtStart = this.pendingHighSurrogate.length > 0
    let firstPart: string | undefined
    let parts: string[] | undefined
    let inputWasTransformed = initialState !== StreamState.Ground
    let regexMatched = initialRegexMatched
    let cursor = 0

    while (cursor < len) {
      if (this.state === StreamState.Ground) {
        const sequenceStart = findNextAnsiIndex(input, cursor)
        if (sequenceStart === -1) {
          const tail = cursor === 0 ? input : input.slice(cursor)
          if (parts !== undefined) {
            parts.push(tail)
          } else if (firstPart !== undefined) {
            parts = [firstPart, tail]
          } else {
            firstPart = tail
          }
          break
        }

        if (len - cursor >= REGEXP_SCAN_THRESHOLD) {
          regexMatched = true
        }

        if (cursor < sequenceStart) {
          const segment = input.slice(cursor, sequenceStart)
          if (parts !== undefined) {
            parts.push(segment)
          } else if (firstPart !== undefined) {
            parts = [firstPart, segment]
          } else {
            firstPart = segment
          }
        }
        cursor = sequenceStart
        inputWasTransformed = true

        const introducer = input.charCodeAt(cursor++)
        if (introducer === 0x1b) {
          this.state = StreamState.Escape
        } else {
          this.startC1(introducer)
        }
        continue
      }

      switch (this.state) {
        case StreamState.Escape: {
          const code = input.charCodeAt(cursor)
          if (code === 0x5b) {
            this.state = StreamState.CsiParameter
            cursor++
          } else if (code === 0x5d) {
            this.state = StreamState.Osc
            cursor++
          } else if (
            code === 0x50 ||
            code === 0x58 ||
            code === 0x5e ||
            code === 0x5f
          ) {
            this.state = StreamState.StringControl
            cursor++
          } else if (code >= 0x30 && code <= 0x7e) {
            this.state = StreamState.Ground
            cursor++
          } else if (code >= 0x20 && code <= 0x2f) {
            this.state = StreamState.EscapeIntermediate
            cursor++
          } else {
            // The ESC is malformed; reprocess this code unit as normal input.
            this.state = StreamState.Ground
          }
          break
        }

        case StreamState.EscapeIntermediate:
          while (cursor < len) {
            const code = input.charCodeAt(cursor)
            if (code >= 0x20 && code <= 0x2f) {
              cursor++
            } else {
              if (code >= 0x30 && code <= 0x7e) cursor++
              this.state = StreamState.Ground
              break
            }
          }
          break

        case StreamState.CsiParameter:
          while (cursor < len) {
            const code = input.charCodeAt(cursor)
            if (code >= 0x30 && code <= 0x3f) {
              cursor++
            } else if (code >= 0x20 && code <= 0x2f) {
              this.state = StreamState.CsiIntermediate
              cursor++
              break
            } else {
              if (code >= 0x40 && code <= 0x7e) cursor++
              this.state = StreamState.Ground
              break
            }
          }
          break

        case StreamState.CsiIntermediate:
          while (cursor < len) {
            const code = input.charCodeAt(cursor)
            if (code >= 0x20 && code <= 0x2f) {
              cursor++
            } else {
              if (code >= 0x40 && code <= 0x7e) cursor++
              this.state = StreamState.Ground
              break
            }
          }
          break

        case StreamState.Osc:
          if (
            len >= REGEXP_SCAN_THRESHOLD &&
            len - cursor >= STRING_SEARCH_THRESHOLD
          ) {
            OSC_STRING_CANDIDATE_PATTERN.lastIndex = cursor
            if (!OSC_STRING_CANDIDATE_PATTERN.test(input)) {
              cursor = len
              break
            }
            regexMatched = true
            cursor = OSC_STRING_CANDIDATE_PATTERN.lastIndex - 1
          }

          while (cursor < len) {
            const stringCode = input.charCodeAt(cursor)
            if (
              stringCode === 0x07 ||
              stringCode === 0x9c ||
              stringCode === 0x18 ||
              stringCode === 0x1a
            ) {
              this.state = StreamState.Ground
              cursor++
              break
            }
            if (stringCode === 0x1b) {
              this.state = StreamState.StringEscape
              cursor++
              break
            }
            if (stringCode >= 0x80 && stringCode <= 0x9f) {
              this.startC1(stringCode)
              cursor++
              break
            }
            cursor++
          }
          break

        case StreamState.StringControl:
          if (
            len >= REGEXP_SCAN_THRESHOLD &&
            len - cursor >= STRING_SEARCH_THRESHOLD
          ) {
            STRING_CANDIDATE_PATTERN.lastIndex = cursor
            if (!STRING_CANDIDATE_PATTERN.test(input)) {
              cursor = len
              break
            }
            regexMatched = true
            cursor = STRING_CANDIDATE_PATTERN.lastIndex - 1
          }

          while (cursor < len) {
            const stringCode = input.charCodeAt(cursor)
            if (
              stringCode === 0x9c ||
              stringCode === 0x18 ||
              stringCode === 0x1a
            ) {
              this.state = StreamState.Ground
              cursor++
              break
            }
            if (stringCode === 0x1b) {
              this.state = StreamState.StringEscape
              cursor++
              break
            }
            if (stringCode >= 0x80 && stringCode <= 0x9f) {
              this.startC1(stringCode)
              cursor++
              break
            }
            cursor++
          }
          break

        case StreamState.StringEscape:
          if (input.charCodeAt(cursor) === 0x5c) {
            this.state = StreamState.Ground
            cursor++
          } else {
            // The prior string was canceled. Treat its ESC as the introducer
            // of a new escape sequence and process this code unit again.
            this.state = StreamState.Escape
          }
          break
      }
    }

    const visibleOutput =
      parts !== undefined ? parts.join('') : (firstPart ?? '')
    const output = this.completeVisibleOutput(visibleOutput)
    const outputIsOwned =
      parts !== undefined &&
      !hadPendingAtStart &&
      output.length === visibleOutput.length

    const detachUnowned = inputWasTransformed || hadPendingAtStart

    return finalizeScannedString(
      len,
      output,
      outputIsOwned,
      detachUnowned,
      regexMatched
    )
  }

  private completeVisibleOutput(output: string): string {
    const completed =
      this.pendingHighSurrogate.length > 0
        ? this.pendingHighSurrogate + output
        : output
    this.pendingHighSurrogate = ''

    const finalIndex = completed.length - 1
    if (finalIndex >= 0 && isHighSurrogate(completed.charCodeAt(finalIndex))) {
      this.pendingHighSurrogate = String.fromCharCode(
        completed.charCodeAt(finalIndex)
      )
      return completed.slice(0, finalIndex)
    }

    return completed
  }

  private startC1(code: number): void {
    switch (code) {
      case 0x90:
      case 0x98:
      case 0x9e:
      case 0x9f:
        this.state = StreamState.StringControl
        break
      case 0x9b:
        this.state = StreamState.CsiParameter
        break
      case 0x9d:
        this.state = StreamState.Osc
        break
      default:
        // C1 ST is a standalone control in ground state. Unsupported C1
        // controls cancel strings but otherwise remain outside ANSI grammar.
        this.state = StreamState.Ground
        break
    }
  }
}

/** Create a constant-memory ANSI stripper for arbitrarily chunked strings. */
export function createStreamingStripper(): StreamingStripper {
  return new AnsiStreamingStripper()
}
