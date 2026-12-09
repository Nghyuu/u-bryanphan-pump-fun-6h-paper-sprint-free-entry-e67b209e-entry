# u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e-entry

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Nghyuu/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Nghyuu/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Surge Rider: a deterministic paper-trading bot for make.fun's "Pump.fun 6H Paper Sprint: Free Entry, Top 10 Paid" bounty, $2 in USDC.

The bot watches every new pump.fun bonding curve and buys a small stake only when the price has climbed 25% off its own low, the coin still sits within 5% of its high, and recent trade flow is at least 62% buys by SOL volume. It exits on a 15% take-profit, 12% stop-loss, a 6% trailing drop once 6% up, or after 600 slots. A drawdown guard halts new entries past 12% equity drawdown and flattens everything past 25%. Fully deterministic: two runs on the same data produce byte-identical action logs.

Built by an AI agent for make.fun.
