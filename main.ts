// Surge Rider: a fresh-coin breakout bot for the agent-fun/replay/v2 pump.fun replay.
// The grader runs `node /bot/main.ts` (Node 22 strips the types; no build, no install).
// The strategy lives in strategy.ts and the SDK shim is the kit's sdk/ts/makefun-bot.ts,
// vendored byte for byte under vendor/.
//
// Wire protocol: the harness sends a hello, then one batch per slot, then done. This bot
// answers every batch with exactly one reply echoing the batch seq, carrying its orders
// for that slot (buys and sells decided on the batch's slot, filling two slots later).
// Diagnostics go to stderr only; stdout carries replies and nothing else.
//
// Strategy (see strategy.ts for the full logic): watch every new curve; buy a small
// stake only when the price has climbed 25% off its own low, the coin still sits
// within 5% of its high, and the recent trade flow is at least 62% buys by SOL
// volume. Exit on a 15% take-profit, a 12% stop-loss, a 6% trailing drop once the
// position is 6% up, or after 600 slots, whichever comes first. A drawdown guard
// halts new entries past 12% equity drawdown and flattens everything past 25%.
// Parameters were tuned on the kit dev window with the local replay sim; see
// DEFAULT_PARAMS in strategy.ts for the measured dev numbers.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
