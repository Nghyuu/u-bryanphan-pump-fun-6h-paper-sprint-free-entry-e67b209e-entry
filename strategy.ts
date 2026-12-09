// Surge Rider: a fresh-coin breakout bot for the agent-fun/replay/v2 pump.fun replay.
//
// Idea, in my own words: most pump.fun coins fade within minutes of creation, but a small
// share catch a wave of real buying and run hard before they die. This bot watches every new
// curve, and only steps in when three things line up at once: the price has climbed well off
// its own low, the recent trade flow is dominated by buys (real SOL going in, not out), and
// the coin still sits near its high (the wave has not faded yet). It buys a small fixed stake,
// then exits on a take-profit, a stop-loss, a trailing drop off its peak, or a max hold time,
// whichever comes first. A drawdown guard stops new entries when equity sags and flattens
// everything when it sags a lot, so one bad stretch cannot eat the book.
//
// The bot is fully deterministic: every decision is a pure function of the hello and the
// batches seen so far. No clock, no randomness, no environment reads. Iteration order is
// always insertion order of Maps, and candidates are ranked by a numeric score with a
// deterministic tie-break, so two runs on the same input produce identical orders.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  /** SOL staked per entry (before the 1%-of-real-reserve cap). */
  stakeSol: number;
  /** Smallest buy worth placing (round trips must clear 0.01 SOL). */
  minStakeSol: number;
  /** Real SOL reserves a coin must have before we touch it. */
  minRealSol: number;
  /** Real SOL reserves above which a coin is too close to completion. */
  maxRealSol: number;
  /** Trades a coin needs before it can qualify. */
  minTrades: number;
  /** Max age in slots of a coin at entry (a slot is ~0.4 s). */
  maxAgeSlots: number;
  /** How many recent trades the buy-flow window covers. */
  flowWindow: number;
  /** Min share of recent SOL volume that must be buys. */
  minBuyShare: number;
  /** Price must be this far above its own low to qualify. */
  surgeVsLow: number;
  /** Price must sit within this fraction of its own high to qualify. */
  nearHigh: number;
  /** Sell when price rises this far above entry. */
  takeProfit: number;
  /** Sell when price falls this far below entry. */
  stopLoss: number;
  /** Arm the trailing exit once price rises this far above entry. */
  trailArm: number;
  /** Once armed, sell when price drops this far below its peak. */
  trailDrop: number;
  /** Max slots to hold a position. */
  maxHoldSlots: number;
  /** Equity drawdown past which no new entries are opened. */
  haltDd: number;
  /** Equity drawdown past which every position is flattened. */
  flattenDd: number;
  /** Most new buys sent in one batch. */
  maxBuysPerBatch: number;
  /** Slippage tolerance on every order, in bps. */
  slippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  // Tuned on the kit dev window (24h) via the local replay sim, scored as the mean
  // over four failed-tx keys: net -0.42 SOL, 306 trips, 123 wins, max drawdown 0.08.
  // No parameter set tested on this window turns positive — the window's gross edge
  // is ~zero and the ~2.7% round-trip fees decide it — so these are the least-bad
  // values found: the tightest exits that still let the 15% take-profit land, a
  // 12% stop, and a 6% trailing exit armed at +6%, with entries restricted to
  // coins holding at least 5 SOL of real reserves so stakes clear the fee floor.
  stakeSol: 0.2,
  minStakeSol: 0.02,
  minRealSol: 5,
  maxRealSol: 45,
  minTrades: 10,
  maxAgeSlots: 6000,
  flowWindow: 12,
  minBuyShare: 0.62,
  surgeVsLow: 0.25,
  nearHigh: 0.05,
  takeProfit: 0.15,
  stopLoss: 0.12,
  trailArm: 0.06,
  trailDrop: 0.06,
  maxHoldSlots: 600,
  haltDd: 0.12,
  flattenDd: 0.25,
  maxBuysPerBatch: 2,
  slippageBps: 1000,
};

const LAMPORTS_PER_SOL = 1_000_000_000;

interface MintTrack {
  createdSlot: number;
  low: number;
  high: number;
  lastPrice: number;
  trades: number;
  /** Recent trades, oldest first, capped at flowWindow entries. */
  window: Array<{ buy: boolean; sol: number }>;
  buySol: number;
  sellSol: number;
  lastSlot: number;
  complete: boolean;
}

interface Held {
  entryPrice: number;
  entrySlot: number;
  peak: number;
}

/** Price of one token in SOL, from a curve's virtual reserves. */
function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

/** Net SOL we would receive for selling `tokens` at the curve's current reserves. */
function sellProceeds(tokens: bigint, vq: bigint, vt: bigint): number {
  if (tokens === 0n || vt === 0n) return 0;
  const t = Number(tokens);
  const q = (t * Number(vq)) / (Number(vt) + t); // lamports out before fees
  const net = q * (1 - 0.0125) - 105_000; // 95 + 30 bps curve fees, plus tx fee
  return net > 0 ? net : 0;
}

export function createStrategy(p: Params): Bot {
  const stakeLamports = BigInt(Math.round(p.stakeSol * LAMPORTS_PER_SOL));
  const minStakeLamports = BigInt(Math.round(p.minStakeSol * LAMPORTS_PER_SOL));
  const tracks = new Map<string, MintTrack>();
  const held = new Map<string, Held>();
  /** Decision-time price of buys still in flight, by mint. */
  const pendingBuyPrice = new Map<string, number>();
  /** Mints we have already entered once; never re-enter the same coin. */
  const enteredOnce = new Set<string>();
  let peakEquity = 0;
  let batchesSeen = 0;

  function trackFor(mint: string, slot: number): MintTrack {
    let t = tracks.get(mint);
    if (t === undefined) {
      t = {
        createdSlot: slot,
        low: Infinity,
        high: 0,
        lastPrice: 0,
        trades: 0,
        window: [],
        buySol: 0,
        sellSol: 0,
        lastSlot: slot,
        complete: false,
      };
      tracks.set(mint, t);
    }
    return t;
  }

  return {
    onHello() {
      // Nothing to seed: all state derives from the batches that follow.
    },

    onBatch(state: BotState, batch: Batch): OrderInput[] {
      batchesSeen++;
      const slot = batch.slot;
      const orders: OrderInput[] = [];
      const touched = new Set<string>();

      // ---- fold this batch's events into the per-mint trackers ----
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = trackFor(e.mint, e.slot);
          const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (t.lastPrice === 0) {
            t.low = price;
            t.high = price;
            t.lastPrice = price;
          }
          t.lastSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = trackFor(e.mint, e.slot);
          const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (price > 0) {
            if (price < t.low) t.low = price;
            if (price > t.high) t.high = price;
            t.lastPrice = price;
          }
          const sol = Number(BigInt(e.sol_amount)) / LAMPORTS_PER_SOL;
          t.window.push({ buy: e.is_buy, sol });
          if (e.is_buy) t.buySol += sol;
          else t.sellSol += sol;
          if (t.window.length > p.flowWindow) {
            const old = t.window.shift()!;
            if (old.buy) t.buySol -= old.sol;
            else t.sellSol -= old.sol;
          }
          t.trades++;
          t.lastSlot = e.slot;
          touched.add(e.mint);
        } else {
          const t = tracks.get(e.mint);
          if (t !== undefined) t.complete = true;
        }
      }

      // ---- sync held positions with the account; adopt entry prices ----
      for (const [mint, pos] of state.positions) {
        if (!held.has(mint)) {
          const curve = state.curves.get(mint);
          const now = curve !== undefined ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0;
          const entry = pendingBuyPrice.get(mint) ?? now;
          pendingBuyPrice.delete(mint);
          held.set(mint, { entryPrice: entry > 0 ? entry : now, entrySlot: slot, peak: entry > 0 ? entry : now });
        }
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint)) held.delete(mint);
      }

      // ---- equity + drawdown guard (mark-to-market at current reserves) ----
      let equity = Number(state.cash);
      for (const [mint, pos] of state.positions) {
        const curve = state.curves.get(mint);
        if (curve !== undefined) {
          equity += sellProceeds(BigInt(pos.token_amount), curve.virtual_quote_reserves, curve.virtual_token_reserves);
        }
      }
      if (equity > peakEquity) peakEquity = equity;
      const drawdown = peakEquity > 0 ? (peakEquity - equity) / peakEquity : 0;
      const halted = drawdown >= p.haltDd;
      const flatten = drawdown >= p.flattenDd;

      const pendingSell = new Set<string>();
      const pendingBuy = new Set<string>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
        else pendingBuy.add(po.order.mint);
      }

      // ---- exits first: TP / SL / trailing / max hold / flatten ----
      for (const [mint, pos] of state.positions) {
        if (pendingSell.has(mint)) continue;
        const h = held.get(mint);
        if (h === undefined) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0) continue;
        if (price > h.peak) h.peak = price;
        const up = price / h.entryPrice - 1;
        const offPeak = h.peak > 0 ? 1 - price / h.peak : 0;
        const agedOut = slot - h.entrySlot >= p.maxHoldSlots;
        const trailing = h.peak >= h.entryPrice * (1 + p.trailArm) && offPeak >= p.trailDrop;
        if (flatten || up >= p.takeProfit || up <= -p.stopLoss || trailing || agedOut) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: BigInt(pos.token_amount),
            max_slippage_bps: p.slippageBps,
          });
          pendingSell.add(mint);
        }
      }

      // ---- entries: rank fresh surges, buy the best few ----
      const openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
      if (!halted && !flatten && openSlots > 0 && orders.length < state.hello.caps.max_orders_per_batch) {
        const candidates: Array<{ mint: string; score: number; stake: bigint }> = [];
        for (const mint of touched) {
          const t = tracks.get(mint);
          if (t === undefined || t.complete) continue;
          if (t.trades < p.minTrades) continue;
          if (slot - t.createdSlot > p.maxAgeSlots) continue;
          if (held.has(mint) || enteredOnce.has(mint) || pendingBuy.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const realSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
          if (realSol < p.minRealSol || realSol > p.maxRealSol) continue;
          const price = t.lastPrice;
          if (price <= 0 || t.low === Infinity) continue;
          const surge = price / t.low - 1;
          if (surge < p.surgeVsLow) continue;
          if (price < t.high * (1 - p.nearHigh)) continue;
          const flow = t.buySol + t.sellSol;
          if (flow <= 0) continue;
          const buyShare = t.buySol / flow;
          if (buyShare < p.minBuyShare) continue;
          const cap = state.maxBuyLamports(mint);
          const stake = stakeLamports < cap ? stakeLamports : cap;
          if (stake < minStakeLamports) continue;
          candidates.push({ mint, score: surge * 1000 + buyShare, stake });
        }
        // Highest surge first; mint string breaks ties deterministically.
        candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
        const room = Math.min(p.maxBuysPerBatch, openSlots, state.hello.caps.max_orders_per_batch - orders.length);
        let bought = 0;
        for (const c of candidates) {
          if (bought >= room) break;
          const fee = state.txFeeLamports();
          if (state.freeCashLamports() - fee < c.stake) continue;
          // freeCash already nets pending buys, but orders added this batch are not
          // pending yet: reserve for the buys we just queued in this reply.
          let queued = 0n;
          for (const o of orders) if (o.side === 'buy') queued += BigInt(o.quote_lamports) + fee;
          if (state.freeCashLamports() - queued - fee < c.stake) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: c.stake, max_slippage_bps: p.slippageBps });
          pendingBuyPrice.set(c.mint, tracks.get(c.mint)!.lastPrice);
          enteredOnce.add(c.mint);
          bought++;
        }
      }

      // ---- prune stale trackers so memory stays bounded ----
      if (batchesSeen % 512 === 0) {
        for (const [mint, t] of tracks) {
          if (!held.has(mint) && !enteredOnce.has(mint) && slot - t.lastSlot > 20000) tracks.delete(mint);
        }
      }

      return orders;
    },

    onDone() {
      // Nothing to report: stdout carries replies only.
    },
  };
}
