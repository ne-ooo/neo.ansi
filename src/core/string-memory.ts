/**
 * Avoid retaining attacker-sized source strings through V8 sliced strings or
 * legacy RegExp match state after a public scan operation completes.
 */

import {
  MEMORY_DETACH_THRESHOLD,
  V8_SLICED_STRING_MIN_LENGTH,
} from './constants.js'

/**
 * Dedicated anchored pattern used solely to clear legacy RegExp.input / RegExp.$_
 * static match state without ever executing scanner RegExps on tiny subjects
 * (which can poison V8 Irregexp's 4-byte SIMD tier-up compilation cache).
 */
const REGEX_RELEASE_PATTERN = /^/

/**
 * Copy a string into fresh storage so V8 does not retain a larger sliced
 * parent. Expects `value.length >= 2` (callers guard on
 * `V8_SLICED_STRING_MIN_LENGTH`).
 */
export function copyScannedString(value: string): string {
  return (' ' + value).slice(1)
}

/**
 * Release legacy RegExp static match state (RegExp.input / RegExp.$_) after
 * any successful RegExp match, regardless of input length (so even short
 * caller-provided sliced strings cannot retain huge parents via RegExp.input).
 */
export function releaseRegexSubject(regexMatched = false): void {
  if (regexMatched) {
    REGEX_RELEASE_PATTERN.test('')
  }
}

/**
 * Finalize visible output without retaining a disproportionately large input.
 * Always clears legacy RegExp static match state when a RegExp matched.
 * Bounded-slack detachment copies unowned outputs >= 13 code units when
 * `inputLength >= 4096` and `output.length * 2 <= inputLength` (bounding
 * parent retention for flat inputs >= 4096 to <= 2x output size while avoiding
 * redundant full-output copies on short strings and sparse-ANSI tails;
 * caller-provided sliced inputs whose stripped output exceeds half the slice
 * length or whose slice is < 4096 code units are not copied).
 */
export function finalizeScannedString(
  inputLength: number,
  output: string,
  outputIsOwned = false,
  detachUnowned = false,
  regexMatched = false
): string {
  releaseRegexSubject(regexMatched)

  if (
    detachUnowned &&
    !outputIsOwned &&
    inputLength >= MEMORY_DETACH_THRESHOLD &&
    output.length >= V8_SLICED_STRING_MIN_LENGTH &&
    output.length * 2 <= inputLength
  ) {
    return copyScannedString(output)
  }

  return output
}

/** Detach a returned substring when it would retain a much larger source. */
export function detachScannedSubstring(
  inputLength: number,
  value: string
): string {
  return inputLength >= MEMORY_DETACH_THRESHOLD &&
    value.length >= V8_SLICED_STRING_MIN_LENGTH &&
    value.length * 2 <= inputLength
    ? copyScannedString(value)
    : value
}
