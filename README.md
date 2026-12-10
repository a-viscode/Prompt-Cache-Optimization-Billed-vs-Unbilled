# Prompt-cache ordering: a measured 16× on agent API cost

A practical guide to making most of an agent's tokens cheap, with the arithmetic
to prove it rather than to assert it.

Most agents resend their entire conversation on every step. Providers discount
repeated prefixes heavily — often 20–50× cheaper than fresh input — but only if
the prefix is **byte-stable**. This repository documents one ordering invariant,
the failure modes that silently break it, and a reconciliation method that tells
you what you actually paid instead of what you hoped you paid.

Measured on a real agent workload over one billing hour:

| | Tokens | Rate ($/M) | Cost | Share |
|---|---|---|---|---|
| cache hit | 12,801,664 | $0.003 | **$0.0384** | 31% |
| cache miss | 484,124 | $0.15 | **$0.0726** | 59% |
| output | 21,684 | $0.60 | **$0.0130** | 10% |
| | | | **$0.1240** | |

Same tokens with no cache (every hit charged at the miss rate):

```
12.80M × $0.15/M = $1.9202
 0.484M × $0.15/M = $0.0726
 0.0217M × $0.60/M = $0.0130
                    ─────────
                     $2.0058
```

**$2.01 → $0.124, or 16.2×.** A 93.8% reduction.

Note the asymmetry that makes this work: **12.8 million cached tokens cost less
than half a million uncached ones.**

## The window: four of seven days carry data (2026-12-04 to 2026-12-10)

One hour is a snapshot and the table above is the USD wallet only, shown for illustration; the multi-currency window lives in `examples/week-billing.csv`. A week shows whether the ordering survives real work.
This export covers seven calendar days in UTC+7, and four of them carry usage.
The first day with rows is 2026-12-07; 2026-12-04 to 2026-12-06 have none, and
they are shown as absent rather than filled in. Every figure below is aggregated
from the export's own rows — token counts from its amount table, money from its
cost table, and the per-token prices it quotes. Nothing is interpolated, and the
two currencies are never added together.

| Day | Requests | Prompt tokens | Cache hits | Cache misses | Output tokens | Hit ratio | Billed |
|---|---|---|---|---|---|---|---|
| 2026-12-04 | — | — | — | — | — | — | absent |
| 2026-12-05 | — | — | — | — | — | — | absent |
| 2026-12-06 | — | — | — | — | — | — | absent |
| 2026-12-07 | 1,078 | 284,108,435 | 280,590,208 | 3,518,227 | 962,424 | 98.8% | $1.9470 |
| 2026-12-08 | 2,252 | 415,570,224 | 405,391,488 | 10,178,736 | 2,049,060 | 97.6% | ¥36.2493 + $0.0188 |
| 2026-12-09 | 366 | 72,346,730 | 71,490,176 | 856,554 | 321,604 | 98.8% | ¥3.5728 |
| 2026-12-10* | 821 | 174,884,144 | 172,775,936 | 2,108,208 | 1,271,292 | 98.8% | ¥13.3630 |
| **Total** | **4,517** | **946,909,533** | **930,247,808** | **16,661,725** | **4,604,380** | **98.2%** | **¥53.1851 + $1.9657** |

\* 2026-12-10 is the export's last day: its row is labelled to 2026-12-11T00:00
but the file was generated during 2026-12-10, so it is a partial day and will
grow. Money is rounded to four decimals for reading; `examples/week-billing.csv`
carries full precision.

Across the window **98.2% of prompt tokens were cache hits**. Priced the way
`examples/reconcile.mjs` prices them — each tier at its own rates, then summed per
wallet — the discount holds:

| Wallet | Billed | No-cache | Saved | Multiplier |
|---|---|---|---|---|
| CNY | ¥53.1851 | ¥908.7766 | 94.1% | **17.1×** |
| USD | $1.9657 | $43.7531 | 95.5% | **22.3×** |

The ratio is a little better than the single hour above; whether that is warm-step
density or something else, the export cannot say. What it does show is that the
ratio did not decay across 4,517 requests — the weakest day is still 97.6%.

## What changed since 1.1.0

Version 1.1.0 was written from a mid-window export; this one closes the window.
Three claims survive, one is unchanged, and one published line is withdrawn.

| v1.1.0 (2026-12-09) | This export (2026-12-10) | Verdict |
|---|---|---|
| "three days carry data" | four days carry data (Dec 7–10); Dec 4–6 have no rows | superseded |
| "98.0% of prompt tokens were cache hits" | 98.2% — 930,247,808 of 946,909,533 | holds, slightly better |
| "16.5× on the yuan wallet" | 17.1× — ¥53.1851 billed against ¥908.7766 | holds, better |
| "22.3× on the dollar one" | 22.3× — $1.9657 against $43.7531, the same two days | unchanged |
| Dec 9: 25.7M hit, 0.68M miss, ¥1.8764 | Dec 9: 71.5M hit, 0.86M miss, ¥3.5728 | withdrawn — restated |

**What the data supports.** Cache reuse at the top of the request is real and
stable: 97.6–98.8% hit ratio on every day with rows, 98.2% across the window, and
the savings band (93–95% of the no-cache counterfactual) is unchanged from 1.1.0.
The counterfactual is reproducible from the export's own prices, which is the
point of shipping the arithmetic.

**What the data does not support.** Billing rows cannot attribute the ratio to the
ordering invariant; there is no control run without it. `stableStringify`, the
prefix tracker and the two ceilings are invisible in this data — they may be
working, but nothing here proves it. The 16–22× figure is a counterfactual, not
an invoice line; it should be read as arithmetic, not measurement.

**The withdrawn line.** 1.1.0 printed 2026-12-09 as 25.7M hit tokens and ¥1.8764.
The closed day is 71.5M hit tokens and ¥3.5728. Both exports use the same day
boundary and the same prices, so this is the same day restated, not a saving that
has since been lost. Which number is right? The later export. Why the earlier one
was short is not verifiable from the files — treat the 1.1.0 Dec 9 row as
withdrawn.

**No regression in the ratio; a higher total that is coverage.** The window bills
¥53.1851 against 1.1.0's ¥38.1257 — ¥15.06 more. That is not a cost increase per
token: Dec 9 closed at 1.9× its earlier partial cost (2.8× the hit tokens) and
Dec 10 added ¥13.36 of new work. The ratio on those same days is no worse than
before. The one number that moved the wrong way is the Dec 8 miss line: 10,178,736
miss tokens, 61% of every miss in the window, at 97.6% — the weakest day, and it
was already the weakest day in 1.1.0. It recovers to 98.8% the next day, which is
what a cold start or a compaction looks like rather than a persistent break.

One export-shape detail matters if you reproduce this: a single-day download is
**hourly**, a multi-day download is **daily**, and one day can mix two wallets and
two price tiers (off-peak and peak). `examples/week-billing.csv` is this window's
export shaped to one row per tier — the smallest unit this script can price
correctly. A reconciler that assumes one price per row will misprice a mixed day.

---

## The invariant

> Static content belongs in the prefix. Volatile content belongs at the tail.

Every segment of a request has to be classified, and the two classes cannot be
interleaved:

**Prefix (stable):** system prompt, tool schemas, standing instructions, stable
reference documents that are always present.

**Tail (volatile):** retrieved context, task state, reminders, timestamps, the
user's message, anything that changes between turns.

The mechanism is simple: a prompt cache matches a **prefix**. Change one token in
the middle and every token after it is a miss. So a single per-turn value placed
near the top of the prompt invalidates the entire rest of the request — the most
expensive mistake available, and it looks like a harmless feature ("inject the
current time so the model knows when it is").

```
[ system prompt ][ tools ][ stable refs ]   ← must not change between steps
[ retrieved context ][ task state ][ user ][ assistant ][ tools… ]  ← changes freely
```

`src/prompt-cache.js` implements the ordering, the guards, and the prefix
tracker; see `examples/` for the reconciliation.

## Failure modes that silently break it

Each of these produces the same symptom — a sudden drop in hit ratio — and each
has a different fix.

1. **Editing anything in the prefix mid-session.** A parenthetical added to the
   system prompt at turn 40 invalidates everything behind it. On a 400k-token
   context that is one ~$0.06 miss for a five-word edit.
2. **Context compaction / history rewriting.** Summarising older turns replaces
   history, which invalidates the cache from the first replaced token onward.
3. **Switching model or provider.** The cache is per route; a switch starts cold.
4. **Changing the tool set.** Adding or removing a tool changes the schema block
   at the front of the request. Keep the tool list stable across a session.
5. **Idle gaps beyond the provider's TTL.** Caches expire — commonly on the order
   of minutes to an hour, varying by provider. A long conversation resumed after
   a night is a cold start, not a bug.

The guard in `src/prompt-cache.js` reports the ratio drop and names those causes,
because a number without a cause is not actionable.

## The three failures the ratio guard cannot see

A hit-ratio alert fires *after* the money is spent, and only for one of the three
ways a long session leaks. The module now covers the other two, and refuses one
popular "fix" outright.

### 1. A mid-session prefix edit is a one-time debt, not a violation

`orderSegments` can only reorder what you hand it. It cannot stop a plugin from
appending a new "stable" reference document at turn 40 — and that append
invalidates every token after it, which is the whole conversation history.

There is no third segment kind that repairs this. A document placed **after**
history is not stable, it is a tail segment billed on every step; a document
placed **before** history is delivered where it belongs and still cold-starts
the history. The placement is a cost decision, not a correctness decision:

| Mid-session document, 400k-token history, 1k-token doc, $0.15/M miss | First step | Each later step |
|---|---|---|
| Appended to the prefix | 401k miss → **$0.0602** | history warm again, so ~$0 |
| Sent as a tail segment | 1k miss → **$0.00015** | 1k hit → $0.000003 |

The one-time $0.06 is tolerable. The same edit repeated every turn is not — 20
appends against a 400k history is 8M miss tokens, ~$1.20, for 20k tokens of
actual new content. So the rule is: **a document needed once belongs in the tail;
a document needed every turn belongs in the prefix, and only at the start of a
session.** Promote between the two at a session boundary, not at turn 40.

When it happens anyway, `createPrefixTracker()` says so *before* the request goes
out:

```js
const tracker = createPrefixTracker()
const { kind, added, reprimedChars } = tracker.observe(prefixSegments)
// kind: 'first' | 'unchanged' | 'grew' | 'shrank' | 'rewritten'
// reprimedChars: characters of the new prefix that no longer match the old one
if (kind === 'grew') warn(`prefix appended: ${added.join(', ')} — ${reprimedChars} chars re-miss`)
```

`rewritten` is the expensive one and the one a diff review misses; the tracker
reports `commonPrefixChars`, so a five-word edit at the top of a 400k-token
system prompt is visible as `commonPrefixChars: 12`.

### 2. A ratio without a size is blind in the expensive direction

98.8% hit ratio sounds excellent. On a 600k-token context it still re-reads
594k tokens every step, which is why the guard now takes two ceilings:

```js
const guard = createCacheGuard({
  maxContextTokens: 250_000,          // prompt tokens in one step
  maxCostPerStep: 0.02,               // needs `rates`
  rates: { hitRatePerMToken: 0.003, missRatePerMToken: 0.15, outputRatePerMToken: 0.6 },
})
```

Both are level-triggered — they fire once when crossed, including on a session's
first sample, and re-arm when the step comes back under. `collapse` keeps its
original edge-triggered once-per-episode behaviour, so the two can fire on the
same step. `contextTokens` and `costPerStep` are returned on every observation,
so a dashboard does not need to recompute them.

### 3. Serialization that is not byte-stable

The module accepts pre-serialized strings on purpose. That puts the stability of
those strings on the caller, and tool schemas are the usual offender: a schema
assembled from a map or a plugin registry serializes in iteration order, which is
stable within a run and not across runs. `stableStringify` removes the variable:

```js
import { stableStringify } from './src/prompt-cache.js'
const prefix = stableStringify(toolSchemas)  // keys sorted at every depth
```

Arrays keep their order — the tool list order is meaningful, and reordering it is
a real prefix change. Objects are key-sorted recursively; `undefined`, functions
and symbols are dropped exactly where `JSON.stringify` drops them.

## How to measure honestly

Providers usually expose per-request usage (`cache_read_input_tokens`,
`input_tokens`). Aggregate those into a **billed** total, then compute the
counterfactual:

```
no_cache_cost = (hit + miss) × miss_rate + output × output_rate
actual_cost   = hit × hit_rate + miss × miss_rate + output × output_rate
saving_ratio  = 1 − actual_cost / no_cache_cost
```

`examples/reconcile.mjs` does this from a CSV export. Two rules make the result
trustworthy:

- **Prefer the provider's billed figure over your own estimate.** An estimate
  derived from the same rate table you are validating cannot detect a pricing
  error; it only agrees with itself.
- **Never sum across currencies.** If a wallet bills in more than one currency
  (some providers hold separate foreign-currency balances), adding `0.0188 USD`
  to `0.8269 CNY` produces a number that is not money. Keep per-currency totals
  apart and label every figure with its unit.

That second rule is not hypothetical: a dashboard in this project reported a
confident total that was two currencies added together and labelled as one. It
looked plausible, which is why it survived.

A third rule comes from the same place: **price each tier with its own prices.**
An export can hold several price tiers for one day (peak, off-peak, a second
wallet). Summing the tokens and applying one rate re-prices part of the day at a
rate it was never billed at; keep each tier's tokens next to the prices that were
actually charged, then sum the money.

## What this does *not* fix

Be suspicious of anyone claiming cache tuning is a universal 16×; this figure is
workload-dependent. After caching, the cost profile changes shape:

- The **miss line dominates** (59% above). That is per-turn new input: the user's
  message, injected context, tool results. Caching cannot reduce it.
- **Output tokens** are often 25–30% of spend despite being a fraction of a
  percent of tokens, because output rates run 100–200× the hit rate.
- **Compaction thresholds are roughly cost-neutral.** Lowering them shrinks the
  working context but each compaction re-primes the retained history at the miss
  rate, so frequent compaction pays that cost repeatedly. Measure before
  believing either direction.
- **Cold starts always cost full price.** The first request of a session, and
  every request after a TTL expiry, is a miss no matter how good the ordering is.

The honest framing: caching is the large, one-time architectural win. Everything
after it is single-digit percentages.

## Repository contents

```
src/prompt-cache.js        ordering, cost model, collapse + bloat guard,
                           prefix-change tracker, stable serializer
test/prompt-cache.test.js  node:test, no dependencies
examples/reconcile.mjs     billed vs no-cache counterfactual from a CSV
examples/sample-billing.csv synthetic input for the example
examples/week-billing.csv  a seven-day window of measured exports, one row per tier
```

Exports: `orderSegments`, `estimateCost`, `createCacheGuard`,
`createPrefixTracker`, `prefixFingerprint`, `stableStringify`, `COLLAPSE_CAUSES`.

Run the tests:

```sh
node --test
```

Run the reconciliation against the sample:

```sh
node examples/reconcile.mjs examples/sample-billing.csv
```

…and against the measured week (four of the seven days carry data):

```sh
node examples/reconcile.mjs examples/week-billing.csv
```

## Scope

This is a technique, not a framework. It makes no provider calls and holds no
opinion about which model you use. It exists because the ordering rule is easy to
state, easy to violate, and — without measurement — easy to believe you are
following when you are not.

## License

MIT. See `LICENSE`.

## Author

Built and documented by [A_Viscode](https://github.com/a-viscode). Designer turned system
architect: the point of this repository is that a design decision (ordering) has a measurable
price, and here is the arithmetic.

Issues, corrections and counter-examples are welcome. The numbers in this README are
measurements, not claims: if you reproduce them and get something different, that is more
interesting than agreement.
