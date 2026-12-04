# STRATEGY.md — how this bot decides

## The game

The bot starts with 1 BTC of paper money and answers one line per 15-minute
candle (ETH, SOL, RAY, quoted in BTC) with `hold`, `buy N` or `sell N`, where
N is a whole percent (20–100) of total holdings. Orders fill at the next
candle's open and pay a 0.3% fee. The score is final BTC × (1 − worst
drawdown), computed from exact integers. At least one filled trade is needed
to be prize-eligible.

## What the data says

On the practice window (1–4 Dec 2026, 288 steps):

- All three assets drifted up vs BTC (ETH +9.5%, SOL +7.1%, RAY +9.9%), but
  with sharp dips along the way (RAY's worst peak-to-trough was 4.7%).
- 15-minute log returns show mild mean reversion (lag-1 autocorrelation about
  −0.13 for ETH, −0.16 for SOL): after a dip, prices tend to bounce a little.
- But a dip only recovers ~0.8% within the next 8 candles about half the
  time, and a round trip costs 0.6% in fees — so scalping small dips is
  roughly breakeven on its own. The big money is catching a deep dip and
  riding the multi-day move that follows it (the practice window's best
  single buy-and-hold, RAY bought at its step-221 dip, scored 1.0824).
- The kit momentum baseline (buy up candles, sell down candles) scores 0.6209:
  trading every candle is destroyed by fees and whipsaw. The bot therefore
  trades rarely (3 trades on the practice window).

## The signal

For each asset, let `med12` be the median of its last 12 closes and `med24`
the median of its last 24 closes, in log price. The per-asset signal is
`log(close / med)`, shrunk 50% toward the median signal across the three
assets (`signal = s + 0.5 * (global_median - s)`). The shrink keeps the bot
from chasing a move that is only BTC itself spiking; it trades the
asset-specific part of the dip. Signals need at least 12 closes on every
asset before any trade.

## The two legs

**Scalp leg (small, quick).** When the shrunk med12 signal says the price is
more than 0.8% below its median, buy 20% of total holdings. Exit when the
price reverts to 0.2% above the median, or on a 1% trailing stop from the
position's peak, or a 1% stop-loss below entry. Small size and a quick exit
keep the chop regime roughly breakeven instead of fee-bleeding.

**Ride leg (large, patient).** When the shrunk med24 signal says the price is
more than 1.2% below its median, buy 80% of total holdings and hold it to
the end of the window, exiting only on a wide 5% trailing stop or a 1.5%
stop-loss below entry. A deep dip is where the big 3-day moves start; the
wide trail lets a rally run instead of selling it back at the median.

A scalp position that later shows a deep-dip signal is pyramided into a ride
position (another 80% buy, same asset). At most three assets are held at
once, with a 2-step cooldown between buys of the same asset.

## Bookkeeping

The bot mirrors the house ledger exactly in BigInt (BTC balance, quantities,
pending orders, latest closes), so every `pct` is sized off exact total
holdings and a buy is never placed that the balance cannot cover. A pending
order is settled on the asset's next line: filled at that candle's open when
it is the very next step, otherwise rejected (no candle) and forgotten. Prices
are compared as integers; only the log-price signals use floating point, and
only for threshold comparisons. There is no randomness and no clock: the same
candles always produce the same answers.

## Practice-window result (DEV, not the final)

Score **1.0595 BTC** (final 1.1016 BTC, worst drawdown 3.82%, 3 trades) vs
hold 1.0000 and momentum baseline 0.6209. Per 12-hour block (fresh 1 BTC each):
1.0003, 1.0017, 1.0000, 0.9916, 1.0119, 1.0017 — ahead of hold in 4 of 6
blocks. The final window (11–14 Dec 2026) is a different 72 hours; the
parameters were chosen on the plateau where neighbouring thresholds give the
same result, not on a single sharp optimum.
