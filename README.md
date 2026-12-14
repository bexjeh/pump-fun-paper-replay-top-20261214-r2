# pump-fun-paper-replay-top-20261214-r2

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/bexjeh/pump-fun-paper-replay-top-20261214-r2/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/bexjeh/pump-fun-paper-replay-top-20261214-r2/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for make.fun's Pump.fun 6h replay. It buys
liquid bonding curves (real reserve at least 13 SOL) that have fallen to
50-70% of their trailing 1500-slot peak and bounced 5% off the post-peak low
with buy-side flow in the last six trades. Adds pyramid the cost basis toward
5 SOL while the position is no worse than -10% on liquidation value; exits
recycle capital at +25%, cut at -12%, trail a +20% peak by 12 points, sell a
stalled green position after 200 slots, cap holds at 1200 slots, and take
only one trip per mint so capital keeps rotating into fresh dips.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/replay/v2 protocol on stdin/stdout through the
vendored SDK in `vendor/makefun-bot.ts`. Grade it locally with the kit's
`grade-local` command before entering.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
