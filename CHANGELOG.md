# Changelog

Measured releases of this repository. A version changes when the measurements or
the code they describe change; the date is the day the data was extracted.

## 1.1.1 — 2026-12-10

### Measured

- Replaced the four-day window with the 2026-12-04 → 2026-12-10 export (UTC+7).
  Four days carry usage, three have no rows and are shown as absent.
- Window: 4,517 requests · 946,909,533 prompt tokens · 930,247,808 cache hits ·
  16,661,725 cache misses · 4,604,380 output tokens · 98.2% hit ratio.
- Billed ¥53.1851 CNY and $1.9657 USD. The two wallets are kept apart; no total
  across currencies is stated.
- Per-day rows for 2026-12-07 … 2026-12-10. 2026-12-10 is the export's last day
  and is partial.
- Regenerated `examples/week-billing.csv` from the same export, one row per price
  tier, so `node examples/reconcile.mjs examples/week-billing.csv` reproduces the
  window: 17.1× on the yuan wallet (¥908.7766 → ¥53.1851) and 22.3× on the dollar
  one ($43.7531 → $1.9657).

### Corrected against 1.1.0

- 2026-12-09 is withdrawn as published: 1.1.0 printed 25.7M hit tokens and
  ¥1.8764 for the day; the closed day is 71.5M hit tokens and ¥3.5728. Same day,
  same boundary, same prices — a restatement, not a lost saving.
- "three days carry data" → four days carry data.
- "98.0% of prompt tokens were cache hits" → 98.2%.
- "16.5× on the yuan wallet" → 17.1×. "22.3× on the dollar one" is unchanged.
- The window total (¥53.1851) is higher than 1.1.0's ¥38.1257 because the window
  is more complete, not because a token got dearer. The 2026-12-08 miss line
  (10,178,736 tokens, 97.6%) is still the weakest day; it recovers to 98.8% on
  2026-12-09 and 2026-12-10.

### Changed

- `package.json` version 1.1.1.
- README: the four-day section, and a "What changed since 1.1.0" cross-check.
- Author credit uses the A_Viscode brand link only; no other content changed.
