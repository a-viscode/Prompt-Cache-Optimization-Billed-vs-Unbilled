/**
 * Prompt-cache ordering: the invariant, the cost model, and a collapse guard.
 *
 * Zero dependencies. No provider calls. Pure functions plus one small stateful
 * guard, so it can be dropped into any agent loop.
 */

/**
 * @typedef {'stable' | 'volatile'} SegmentKind
 * @typedef {{ id: string, kind: SegmentKind, content: string }} Segment
 */

/*
 * Two kinds, deliberately. A third `history` kind looks tempting — past turns
 * are neither standing instructions nor changing reminders — but it changes no
 * byte of the request: history that must stay in conversational order simply
 * passes through untouched, and a "stable" document appended after history is a
 * tail segment wearing a prefix label. What actually matters is *when* the
 * prefix changes, which is what createPrefixTracker exists to report.
 */

/**
 * Order request segments so every stable segment precedes every volatile one.
 *
 * Stable and volatile groups each keep their original relative order; only the
 * interleaving is removed. A volatile segment that sat above a stable one is the
 * defect this function exists to correct, so every such move is reported.
 *
 * @param {Segment[]} segments
 * @returns {{ ordered: Segment[], prefix: Segment[], tail: Segment[], violations: string[] }}
 */
export function orderSegments(segments) {
  const list = Array.isArray(segments) ? segments.filter(isSegment) : []
  const prefix = list.filter(s => s.kind === 'stable')
  const tail = list.filter(s => s.kind === 'volatile')

  const violations = []
  let sawVolatile = null
  for (const segment of list) {
    if (segment.kind === 'volatile') {
      sawVolatile = segment
      continue
    }
    if (sawVolatile !== null) {
      violations.push(
        `stable segment "${segment.id}" followed volatile "${sawVolatile.id}"; `
        + 'everything after the volatile segment would re-miss every step',
      )
    }
  }

  return { ordered: [...prefix, ...tail], prefix, tail, violations, prefixHash: fingerprintOf(prefixText(prefix)) }
}

/** True when a value has the shape this module accepts as a segment. */
function isSegment(value) {
  return value !== null
    && typeof value === 'object'
    && typeof value.id === 'string'
    && (value.kind === 'stable' || value.kind === 'volatile')
    && typeof value.content === 'string'
}

/**
 * The exact bytes of a prefix block: stable segment contents, in order.
 *
 * Segment ids are deliberately excluded. An id is bookkeeping; only content
 * reaches the provider, and only content can break the cache.
 */
function prefixText(segments) {
  const list = Array.isArray(segments) ? segments.filter(isSegment) : []
  return list.filter(s => s.kind === 'stable').map(s => s.content).join('\n')
}

/**
 * Fingerprint of a prefix, or of any string (tool schemas, a serialized
 * request block). Two 32-bit FNV-1a passes at different seeds give a 64-bit
 * value with no crypto import and no allocation per character.
 *
 * This detects *change*, which is the whole job: a collision here would mean
 * silently accepting a mutated prefix, so the pair is used rather than one
 * 32-bit hash.
 *
 * @param {Segment[] | string} input
 * @returns {string} 16 hex characters
 */
export function prefixFingerprint(input) {
  return fingerprintOf(typeof input === 'string' ? input : prefixText(input))
}

function fingerprintOf(text) {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193) >>> 0
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0
  }
  return (first.toString(16).padStart(8, '0') + second.toString(16).padStart(8, '0'))
}

/**
 * A JSON serializer whose output depends only on the value, not on insertion
 * order — the thing `JSON.stringify` does not promise.
 *
 * Tool schemas assembled from a map, a plugin registry, or any object built in
 * a different iteration order between runs will serialize to different bytes.
 * Those bytes sit in the prefix, so the cache misses for reasons that never
 * appear in the diff. Use this for anything you put in front of the prompt.
 *
 * Objects are key-sorted at every depth; arrays keep their order, because array
 * order is meaningful. Values JSON cannot represent are handled as JSON does:
 * `undefined`/functions/symbols are dropped from objects, become `null` in
 * arrays, and `NaN`/`Infinity` become `null`.
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function stableStringify(value) {
  return serialize(value)
}

function serialize(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (typeof value !== 'object') return undefined
  if (typeof value.toJSON === 'function') return serialize(value.toJSON())
  if (Array.isArray(value)) {
    return `[${value.map(item => serialize(item) ?? 'null').join(',')}]`
  }
  const parts = []
  for (const key of Object.keys(value).sort()) {
    const encoded = serialize(value[key])
    if (encoded !== undefined) parts.push(`${JSON.stringify(key)}:${encoded}`)
  }
  return `{${parts.join(',')}}`
}

/**
 * Watch the stable prefix across turns and report when it moved.
 *
 * This is the half of the mid-session problem that code can actually fix. A new
 * stable reference document appended to the prefix still invalidates every token
 * after the insertion point — the whole conversation history — and no ordering
 * function can undo that. What a caller can do is find out *before* sending, and
 * know the size of the mistake:
 *
 * - `unchanged` — the prefix is byte-identical; the history behind it stays warm.
 * - `grew` — something was appended to the prefix; everything after it re-misses.
 *   A caller that must add a document mid-session should usually send it as a
 *   volatile tail segment instead: an appended prefix re-bills the history once,
 *   a tail segment re-bills only itself, every step.
 * - `rewritten` / `shrank` — the cache is invalid from `commonPrefixChars`.
 *
 * `reprimedChars` is the honest number: characters of the new prefix that no
 * longer match the old one. In tokens, that is roughly what the first request
 * after the change pays at the miss rate (plus the history behind it).
 *
 * @returns {{ observe(segments: Segment[]): {
 *   hash: string, changed: boolean, kind: 'first' | 'unchanged' | 'grew' | 'shrank' | 'rewritten',
 *   charsBefore: number, charsAfter: number, charDelta: number,
 *   commonPrefixChars: number, reprimedChars: number,
 *   added: string[], removed: string[],
 * } }}
 */
export function createPrefixTracker() {
  let previousText = null
  let previousIds = []

  return {
    observe(segments) {
      const list = Array.isArray(segments) ? segments.filter(isSegment) : []
      const stable = list.filter(s => s.kind === 'stable')
      const text = stable.map(s => s.content).join('\n')
      const ids = stable.map(s => s.id)
      const hash = fingerprintOf(text)

      const beforeText = previousText
      const beforeIds = previousIds
      const charsBefore = beforeText === null ? 0 : beforeText.length

      const result = (kind, changed, commonPrefixChars) => ({
        hash,
        changed,
        kind,
        charsBefore,
        charsAfter: text.length,
        charDelta: text.length - charsBefore,
        commonPrefixChars,
        reprimedChars: text.length - commonPrefixChars,
        added: ids.filter(id => !beforeIds.includes(id)),
        removed: beforeIds.filter(id => !ids.includes(id)),
      })

      previousText = text
      previousIds = ids

      if (beforeText === null) return result('first', false, 0)

      const unchanged = text === beforeText
      const grew = !unchanged && text.startsWith(beforeText)
      const shrank = !unchanged && beforeText.startsWith(text)
      const commonPrefixChars = commonPrefixLength(beforeText, text)

      if (unchanged) return result('unchanged', false, commonPrefixChars)
      if (grew) return result('grew', true, commonPrefixChars)
      if (shrank) return result('shrank', true, commonPrefixChars)
      return result('rewritten', true, commonPrefixChars)
    },
  }
}

/** Length of the longest shared prefix of two strings, in characters. */
function commonPrefixLength(before, after) {
  const limit = Math.min(before.length, after.length)
  let index = 0
  while (index < limit && before.charCodeAt(index) === after.charCodeAt(index)) index += 1
  return index
}

/**
 * @typedef {{
 *   hitRatePerMToken: number,
 *   missRatePerMToken: number,
 *   outputRatePerMToken: number,
 * }} Rates
 * @typedef {{ hitTokens: number, missTokens: number, outputTokens: number }} Usage
 */

/**
 * Cost of one aggregation, plus the same tokens with no cache at all.
 *
 * The counterfactual prices every cache-hit token at the miss rate. That is the
 * only honest baseline: it is what the same request would have cost if the
 * provider had no cache.
 *
 * @param {Usage} usage
 * @param {Rates} rates
 * @returns {{ actual: number, noCache: number, savingRatio: number }}
 */
export function estimateCost(usage, rates) {
  const hit = finite(usage?.hitTokens)
  const miss = finite(usage?.missTokens)
  const output = finite(usage?.outputTokens)
  const hitRate = finite(rates?.hitRatePerMToken)
  const missRate = finite(rates?.missRatePerMToken)
  const outputRate = finite(rates?.outputRatePerMToken)

  const actual = (hit * hitRate + miss * missRate + output * outputRate) / 1e6
  const noCache = ((hit + miss) * missRate + output * outputRate) / 1e6
  const savingRatio = noCache > 0 ? 1 - actual / noCache : 0
  return { actual, noCache, savingRatio }
}

/** Coerce anything non-finite to zero so a bad row never poisons a total. */
function finite(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

/** The documented causes of a hit-ratio drop, in the order worth checking. */
export const COLLAPSE_CAUSES = [
  'prefix edited mid-session (system prompt, standing instructions, stable refs)',
  'history rewritten by context compaction',
  'model or provider switched (the cache is per route)',
  'tool set changed (the schema block sits at the front of the request)',
  'idle gap exceeded the provider cache TTL',
]

/**
 * Watch the hit ratio — and the size of the context it is a ratio of.
 *
 * A ratio alone is blind in the expensive direction. A session that never
 * compacts keeps a 99% hit ratio while its prompt grows to hundreds of thousands
 * of tokens: every step is "cheap per token" and ruinous per step. So the guard
 * takes two optional ceilings:
 *
 * - `maxContextTokens` — prompt tokens (hit + miss) in one step.
 * - `maxCostPerStep` — the step's own cost, using `rates` and `estimateCost`.
 *
 * Both are level-triggered: the alert fires once when a ceiling is crossed and
 * re-arms when the step comes back under it. `collapse` keeps its original
 * edge-triggered, once-per-episode behaviour for a cold-warm-cold ratio drop.
 *
 * A cold session is not a collapse: warmth must be reached (a ratio at or above
 * the baseline) before a later drop counts. The guard re-arms after recovery.
 *
 * @param {{
 *   threshold?: number,
 *   baseline?: number,
 *   maxContextTokens?: number,
 *   maxCostPerStep?: number,
 *   rates?: Rates,
 * }} [options]
 */
export function createCacheGuard(options = {}) {
  const threshold = ratioOption(options.threshold, 0.6)
  const baseline = ratioOption(options.baseline, 0.9)
  const maxContextTokens = countOption(options.maxContextTokens)
  const maxCostPerStep = countOption(options.maxCostPerStep)
  const rates = options.rates

  let warm = false
  let warmRatio = 0
  let warned = false
  let bloated = false

  return {
    /**
     * @param {{ hitTokens: number, missTokens: number, outputTokens?: number }} usage
     * @returns {{
     *   ratio: number, collapse: boolean, warmRatio: number, causes: string[],
     *   contextTokens: number, costPerStep: number | null,
     *   bloat: boolean, bloatCauses: string[],
     * }}
     */
    observe(usage) {
      const hit = finite(usage?.hitTokens)
      const miss = finite(usage?.missTokens)
      const output = finite(usage?.outputTokens)
      const contextTokens = hit + miss
      const costPerStep = rates === undefined
        ? null
        : estimateCost({ hitTokens: hit, missTokens: miss, outputTokens: output }, rates).actual

      let collapse = false
      let ratio = 0

      if (contextTokens > 0) {
        ratio = hit / contextTokens
        if (ratio >= baseline) {
          warm = true
          warmRatio = ratio
          warned = false
        } else if (warm && ratio < threshold && !warned) {
          collapse = true
          warned = true
        }
      }

      const overContext = maxContextTokens > 0 && contextTokens > maxContextTokens
      const overCost = maxCostPerStep > 0 && costPerStep !== null && costPerStep > maxCostPerStep
      const over = overContext || overCost

      const bloatCauses = []
      if (over && !bloated) {
        if (overContext) {
          bloatCauses.push(
            `context of ${contextTokens} tokens exceeds the ${maxContextTokens}-token ceiling`,
          )
        }
        if (overCost) {
          bloatCauses.push(
            `step cost ${costPerStep.toPrecision(4)} exceeds the ${maxCostPerStep} ceiling`,
          )
        }
      }
      bloated = over

      return {
        ratio,
        collapse,
        warmRatio,
        causes: collapse ? [...COLLAPSE_CAUSES] : [],
        contextTokens,
        costPerStep,
        bloat: bloatCauses.length > 0,
        bloatCauses,
      }
    },
  }
}

/** Bound a probability option to (0, 1], falling back when unusable. */
function ratioOption(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 && number <= 1 ? number : fallback
}

/** A positive counting limit, or 0 for "no limit set". */
function countOption(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}
