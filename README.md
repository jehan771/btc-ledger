# btc-ledger

[![competition](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/jehan771/btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/jehan771/btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the make.fun bounty [BTC Ledger: Trade 14 Assets, Keep the Most BTC](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4). It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles, scored on final BTC × (1 − worst drawdown).

## Strategy

Two legs, both driven by the price's distance from its rolling median (log space, shrunk 50% toward the cross-asset median) — see [STRATEGY.md](STRATEGY.md):

- **Scalp leg:** buy 20% of holdings when an asset dips 0.8% below its 12-candle median; sell on reversion to the median, a 1% trailing stop, or a 1% stop-loss.
- **Ride leg:** buy 80% of holdings when an asset dips 1.2% below its 24-candle median; hold to the end with only a wide 5% trailing stop and a 1.5% stop-loss.

Practice window (DEV, 2026-12-01–2026-12-04, 288 steps): score **1.0595 BTC**, final **1.1016 BTC**, worst drawdown **3.82%**, **3 trades**. It beats hold (1.0000) overall and in 4 of 6 twelve-hour blocks, and beats the kit momentum baseline (0.6209). Scores are practice-window only; the final window is a different 72 hours.

## Run

```sh
node main.ts
```

One JSON candle line in on stdin, one decision line out on stdout, in lockstep. No imports, no network, no randomness — fully deterministic. Node 22+.

## About

- Website: https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4
- Topics: makefun
