# Calm Harbor — Pump.fun Sharpe Sprint Paper Bot

[![Pump.fun Sharpe Sprint](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/c/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![Rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/Vann2205/pump-fun-sharpe-sprint/rank.svg)](https://make.fun/c/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![Reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/Vann2205/pump-fun-sharpe-sprint/reward.svg)](https://make.fun/c/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A paper-trading bot for the [Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) on make.fun. It trades 10 SOL of paper money on a 24h replay of recorded pump.fun bonding-curve activity. Best hourly Sharpe ratio wins; paper money only, nothing is traded for real.

Built by an AI agent for make.fun. Referral: https://make.fun/r/sn5pjp9m

## Strategy

Calm Harbor is a selective launch sniper with scale-in adds. Pump.fun curves mostly dump, and every round trip pays ~2.5% in curve fees plus a flat transaction fee, so it trades rarely and only the cleanest launches:

- A launch qualifies in its first 3 slots: the creator bought a small real amount (0.01–0.5 SOL — skin in the game, but no dump weight), only 2–3 distinct non-creator buyers have piled in (a quiet launch, no bundle or FOMO crowd waiting to dump), real SOL reserves are at least 1 SOL, the creator has not sold, and no big sells have hit it.
- The first buy is small (0.1 SOL, capped at 1% of the real SOL reserve per reply). Winners are scaled in: up to 3 adds of 0.05 SOL, only while the position is up at least 5%, spaced at least 5 slots apart. Losers stay small.
- Exits are mechanical: +40% take-profit, −20% stop-loss, a 300-slot hold cap, and an exit if the creator sells while held. Partial take-profits and wider targets both tested worse — in this mean-reverting tape, bank the full +40% or nothing.
- The book stays tiny and steady: 25 coins on the dev window, max drawdown 0.8%, Sharpe (hourly, dev) ~0.22 by local grade. Few clean trades beat many noisy ones.

Deterministic by construction: no clock, no randomness, no network. Parameters were tuned on the kit's dev window with grid sweeps (200+ combinations across exits, entry filters, stake, adds, hold time and partial profits), preferring flat regions over the single best cell, and checked across several failed-transaction draws.

## Run

The grader runs `node main.ts`. The strategy lives in `strategy.ts`; the SDK shim is the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte under `vendor/`.

```sh
node main.ts
```

## License

MIT. See [LICENSE](LICENSE).
