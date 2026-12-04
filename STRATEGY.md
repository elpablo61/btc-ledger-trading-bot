# STRATEGY.md — BTC Ledger bot

## Summary
Get invested immediately, stay invested through 15-minute chop, and only
leave a position on a real trend break. Re-enter when the trend is back.
The score is final BTC × (1 − worst drawdown), so shallow drawdowns matter
as much as gains — the exits exist to cap the loss if the final window
trends down, not to chase every wiggle.

## Rules (per asset: ETH, SOL, RAY, quoted in BTC)

- **Entry — first line:** buy 33% of total holdings on the asset's very
  first candle. Three assets × 33% = 99% invested at most.
- **Entry — re-entry:** when flat, buy 33% once the close rises above the
  24-candle (6-hour) average close × 1.005.
- **Exit — trend break:** when holding, sell 100% if the close falls below
  the 24-candle average × 0.975.
- **Exit — trailing stop:** when holding, sell 100% if the close falls
  more than 6% below the highest close since the position opened.
- **Otherwise:** hold. No trade is ever smaller than 20% or larger than
  100% of total holdings; buys are always 33%, sells always 100%.

## Why these numbers

- On the practice window (1–4 Dec 2026, all three assets +7–10% vs BTC),
  15-minute noise dominates: fast crossovers and 1-candle momentum whipsaw
  and the 0.3% fee per side eats every short trade. A local simulator of
  the engine rules put 1-candle momentum at ~0.62 BTC score and fast
  MA crossovers at ~0.82, while this design scores ~1.054 BTC with 3
  trades (buy-and-hold scores the same ~1.054 with 3 trades — on the
  practice window the exits never fire, the bot is buy-and-hold there).
- The protection is nearly free on practice: on a sign-flipped
  (downtrend) copy of the practice window this design keeps ~0.95 BTC
  where buy-and-hold keeps ~0.82; on a return-shuffled (chop) copy it
  keeps ~1.04. The exits are deliberately wide (2.5% below a 6h average,
  6% trailing) so they almost never fire in a healthy uptrend.
- Nothing here is fitted to memorised practice price levels — only window
  lengths and percentage bands, picked on a plateau (exits 2.25–3% and
  trails 5–10% all give the same practice score), which is why the same
  rules survive the flipped and shuffled windows above.
- Nothing here is fitted to memorised practice price levels — only window
  lengths and percentage bands, which is why the same rules survive the
  flipped and shuffled windows above.

## Bookkeeping

The bot tracks its own BTC balance and per-asset quantities with exact
BigInt arithmetic, modelling fills at the next candle's open with the 0.3%
fee, exactly as the rules state. A pending order settles when the asset's
next line arrives exactly one step (15 min) later; otherwise it is treated
as rejected. This lets it check a buy against the BTC actually available
before sending it.

## Determinism

No randomness, no clock, no network, no file or environment reads. The
same input lines always produce the same decisions.
