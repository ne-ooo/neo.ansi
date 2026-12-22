# Benchmarks

The benchmark suite compares `neo.ansi` with the pinned `strip-ansi@7.2.0`
development dependency. Every comparison verifies output equality before the
benchmark is registered.

```bash
lpm run bench
```

## Full-stack optimization: December 22, 2026

Replaced the default `strip()` double-scan + JS scanner path with an
order-resolved, linear-time ECMA-48 RegExp (`ANSI_STRIP_PATTERN`) guarded
against V8's `< 4`-unit Irregexp tier-up cliff, while routing large
(`>= 4096`) inputs that begin with control-string introducers (OSC/DCS/SOS/PM/APC)
to the standalone candidate-search scanner. Fixed `releaseRegexSubject()` using
a dedicated `/^/.test('')` pattern invoked on every match (eliminating a 7.5×
V8 `CompilationCacheRegExp` slowdown on 1MB strings while still clearing
`RegExp.input` even for short sliced inputs), switched `copyScannedString` to
`(' ' + value).slice(1)` with bounded-slack detachment (`inputLength >= 4096`,
`output.length >= 13`, and `output.length * 2 <= inputLength`), switched
`hasAnsi()` to a non-global introducer test, refactored `parse()` to a
single-pass CSI parser, and added zero-allocation fast paths and tight
per-state loops to `createStreamingStripper()`.

Memory-retention policy note: legacy `RegExp.input` state is always cleared
after every successful match regardless of input length. Substring detachment
uses a bounded-slack policy (`inputLength >= 4096`, `output.length >= 13`, and
`output.length * 2 <= inputLength`), bounding parent retention to ≤2× output
length for flat inputs `>= 4096`; shorter inputs (`< 4096`) and outputs
exceeding half the input length (including caller-provided V8 sliced inputs)
are returned without an extra copy.

Environment: macOS (arm64), Node.js 24.22.1, Vitest 3.2.7, `strip-ansi@7.2.0`.
Results are operations per second from one `lpm run bench` run; higher is
better.

| Workload | neo.ansi (before) | neo.ansi (after) | strip-ansi | Relative vs strip-ansi |
|---|---:|---:|---:|---:|
| Plain text | 10.61M | 19.99M | 15.76M | 1.27× |
| Simple SGR | 7.00M | 8.25M | 10.50M | 0.79× |
| Mixed CLI output | 2.04M | 4.61M | 4.10M | 1.12× |
| OSC hyperlink | 3.37M | 9.13M | 8.93M | 1.02× |
| 100 log lines | 195.7K | 388.5K | 375.6K | 1.03× |
| 10KB sparse ANSI | 1.10M | 2.61M | 404.4K | 6.45× |
| 1MB plain text | 4.19K | 32.06K | 32.99K | 0.97× |
| Clustered CSI prefix + 1MB plain tail | 4.14K | 31.90K | 4.15K | 7.69× |
| 1,000 consecutive sequences | 47.65K | 98.16K | 77.34K | 1.27× |
| 1,000 CSI parameters | 568.8K | 1.75M | 476.5K | 3.67× |
| Unterminated CSI parameters | 503.7K | 1.73M | 505.6K | 3.41× |

Selected `neo.ansi` feature benchmarks (before → after on Node.js 24.22.1):

| Feature workload | Before | After | Speedup |
|---|---:|---:|---:|
| `parse()` mixed CLI output | 346.1K | 690.4K | 1.99× |
| `hasAnsi()` short plain | 7.33M | 24.28M | 3.31× |
| C1 CSI stripping | 3.35M | 12.62M | 3.77× |
| Sparse CSI: sampled-window trap (1MB) | 3.03K | 32.62K | 10.77× |
| Sparse CSI: 64KiB boundary trap | 144.4K | 491.4K | 3.40× |
| 1MB unterminated 7-bit OSC | 3.64K | 4.23K | 1.16× |
| 1MB unterminated 7-bit DCS | 3.60K | 4.20K | 1.17× |
| 1MB unterminated C1 OSC | 4.14K | 4.22K | 1.02× |
| 1MB unterminated C1 DCS | 4.09K | 4.24K | 1.04× |
| C1 OSC, 100k payload (`detection.bench`) | 34.2K | 42.1K | 1.23× |
| Streaming 1MB OSC (7-unit chunks) | 80.5 | 340.0 | 4.22× |
| Streaming 1MB OSC (8-unit chunks) | 139.4 | 383.8 | 2.75× |
| 1,000 dense sequences with visible text | 36.2K | 90.8K | 2.51× |

## Detection optimization: September 22, 2026

ANSI introducer detection now uses `RegExp.test()` and its end offset. It no
longer creates a match array for searches that start at offset zero. Stripping
also skips an unused ESC search when the first introducer is a C1 control.
The sequence grammar and string-detachment rules retain their existing behavior.

Baseline: commit `2e9d228`, package version `1.1.0`. Candidate: the working tree
with this optimization. Environment: Apple M5 Pro, 48 GiB physical memory,
macOS 27.0 (arm64), Node.js 26.5.0, Vitest 3.2.7.

The focused Vitest benchmark consumes each result. A follow-up used identical
source bundles, a 100 ms warmup, and five alternating samples per version.
Each sample ran for at least 120 ms. The table reports median microseconds
from that follow-up.

| Operation | Before | After | Speedup |
| --- | ---: | ---: | ---: |
| Detect ANSI after a plain text prefix | 0.0244 µs | 0.0183 µs | 1.33× |
| Parse metadata from the same string | 0.248 µs | 0.245 µs | 1.01× |
| Strip short SGR text | 0.0723 µs | 0.0723 µs | 1.00× |
| Strip a C1 OSC with a 100,000-character payload | 29.6 µs | 28.0 µs | 1.06× |

Detection shows a small but consistent gain. Metadata parsing and short SGR
stripping remain effectively unchanged. These results measure selected inputs
and do not establish a general speedup for every stripping operation.

Run the focused benchmark:

```bash
lpm exec vitest bench --run test/benchmarks/detection.bench.ts --pool=forks --maxWorkers=1 --minWorkers=1
```

For a baseline comparison, copy the same benchmark file into a separate
checkout at `2e9d228`. Keep the runtime and dependencies identical.
[Recorded output](test/benchmarks/results/detection-2026-09-22.txt) includes
the Vitest runs and alternating samples.

## Reference run

Recorded on 31 August 2026 using Node.js 26.5.0, Vitest 3.2.7, macOS 26.5.2,
and an Apple M5 Pro. Results are operations per second from one Vitest bench
run; higher is better.

| Workload | neo.ansi | strip-ansi | Relative |
|---|---:|---:|---:|
| Plain text | 10.92M | 13.32M | 0.82x |
| Simple SGR | 7.15M | 9.96M | 0.72x |
| Mixed CLI output | 2.39M | 4.30M | 0.55x |
| OSC hyperlink | 4.10M | 8.57M | 0.48x |
| 100 log lines | 193.7K | 372.3K | 0.52x |
| 10KB sparse ANSI | 1.15M | 398.0K | 2.90x |
| 1MB plain text | 32.2K | 32.3K | 1.00x |
| Clustered CSI prefix + 1MB plain tail | 5.61K | 4.10K | 1.37x |
| 1,000 consecutive sequences | 44.4K | 47.0K | 0.94x |
| 1,000 CSI parameters | 552.8K | 394.3K | 1.40x |
| Unterminated CSI parameters | 607.6K | 456.7K | 1.33x |

The common short, mixed, OSC, and multi-line cases were between 18% and 52%
behind in this run; the dense repeated-sequence case was about 6% behind. The
1MB plain case was within 1%, while the sparse and long-parameter cases were
1.33x to 2.90x ahead. Near-parity results should not be treated as universal
wins: Node version, CPU, string shape, and runtime load all affect small
benchmarks. Run the suite on the intended deployment environment before
making capacity decisions.

Vitest also prints sample counts, minimum/maximum latency, percentiles, and
relative margin of error. The 1,000-consecutive-sequence comparator had a high
relative margin of error in this reference run, so its exact ratio warrants
extra caution.

## What is measured

The comparison corpus covers:

- short and 1MB plain strings, plus simple SGR;
- mixed and multi-line CLI output;
- OSC hyperlinks;
- large strings with sparse ANSI, including a clustered-prefix regression;
- dense repeated sequences;
- complete and unterminated long CSI parameter lists.

Additional neo.ansi-only benches measure metadata parsing, selective
preservation, 8-bit C1 stripping, sparse-dispatch regressions, and 1MB
unterminated 7-bit/C1 control strings because `strip-ansi` does not expose
equivalent behavior for all of these cases.

## Implementation notes

- Default stripping uses an order-resolved, linear-time ECMA-48 RegExp
  (`ANSI_STRIP_PATTERN`) guarded by a tiny byte-loop fast path for inputs
  shorter than 4 code units (avoiding V8 Irregexp's `< 4`-byte SIMD tier-up
  cliff), and delegates large (`>= 4096`) inputs whose first sequence is a
  control string (OSC/DCS/SOS/PM/APC) to the standalone candidate-search
  scanner (returning plain large inputs immediately on miss).
- Plain strings skip output copying and `RegExp` state cleanup when
  `result.length === input.length`.
- Selective `preserve` stripping uses the allocation-light byte-class scanner.
- `hasAnsi()` uses a non-global introducer test and clears legacy `RegExp.input`
  match state via a dedicated `/^/.test('')` pattern on every match.
- `parse()` parses CSI sequences in a single pass and allocates lossless
  sequence metadata only when the caller requests it.
- `stripLines()` preallocates its result array and hoists `preserve` mask
  computation out of the loop.
- `createStreamingStripper()` uses zero-allocation fast paths for plain ground
  chunks and non-terminating control-string chunks, plus tight per-state loops.

The scanner uses ordered, disjoint byte classes. The security suite separately
verifies large complete, incomplete, repeated, and string-control inputs.

## Reproducing comparisons

For useful comparisons:

1. Install from the committed lockfile with `lpm install --frozen-lockfile`.
2. Use the same Node version and an otherwise idle machine.
3. Run `lpm run bench` more than once and compare the reported variance.
4. Keep only workloads where both packages produce identical output.
5. Record the exact environment and package lock revision with published
   results.

CVE-2021-3807 applies to historical vulnerable `ansi-regex` versions, not the
current pinned `strip-ansi` release used here.
