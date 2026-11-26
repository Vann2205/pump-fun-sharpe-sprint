// Launch sniper with scale-in adds and a trailing stop, for the Pump.fun Sharpe Sprint.
//
// Idea: every coin is watched from its CreateEvent and bought only in its first few slots,
// when the opening tape is still clean. A launch is skipped when it smells like a rug: the
// creator already sold, the creator's own buy is outside a small window (no buy at all, or
// a huge one), too many wallets piled in at once (a bundle/FOMO crowd waiting to dump), or
// big sells already hit it. The per-reply size cap is 1% of the real SOL reserve, so a
// single buy is always small; winners are therefore SCALED IN (adds only while the
// position is in profit, spaced out, up to a few adds), losers stay small and are cut fast.
// Exits are a take-profit, a stop, a trailing stop from the position's peak, and a hard
// time cap. The hourly Sharpe ratio rewards many small, steady outcomes and punishes
// variance, so breadth plus tiny losses plus letting the rare clean runner pay is the game.
//
// Everything is a pure function of the batches the harness sends: no clock, no randomness,
// no I/O, so the two graded executions produce byte-identical action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin. */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: bigint;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: bigint;
  maxDevBuy: bigint;
  /** Distinct (non-creator) buyers seen before entry: at least / at most. */
  minBuyers: number;
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: bigint;
  minRecentBuyers: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys and sells (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Lamports per scale-in add (0 = no adds). */
  addStakeLamports: bigint;
  /** Max adds per coin. */
  maxAdds: number;
  /** Min slots between buys on the same coin. */
  addEverySlots: number;
  /** Add only while the position is up at least this much (bps over cost). */
  addOnProfitBps: number;
  /** Oldest age (slots since create) at which an add may still happen. */
  maxAddAge: number;
  /** Trailing stop: exit when value falls this much (bps) below its peak (0 = off). */
  trailBps: number;
  /** Trail arms only once value is this much over cost (bps). */
  trailArmBps: number;
  /** First take-profit: bank this much of the position (bps of tokens) at this gain (bps). 0 = off. */
  tp1Bps: number;
  tp1PartBps: number;
}

// Tuned on the dev window (see PROGRESS.md): a tight launch filter is the whole edge —
// the creator must have a small real buy (0.01-0.5 SOL, skin in the game but no dump
// weight), only 2-3 distinct buyers in the first slots (quiet launch, no bundle/FOMO
// crowd), real SOL >= 1 SOL. Winners are scaled in (adds of 0.05 SOL while up >=5%,
// up to 3 adds) and held up to 300 slots for the +40% take-profit; the stop is -20%.
// 25 trips on dev, Sharpe* 0.223, mean +0.145 SOL, dd 0.008 (grade-local true Sharpe
// pending). Partial take-profits and wider TPs both hurt: in this mean-reverting
// market, bank the full +40% or nothing.
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 3,
  stakeLamports: 100_000_000n,
  minBuyLamports: 5_000_000n,
  minRealSol: 1_000_000_000n,
  maxRealSol: 30_000_000_000n,
  minDevBuy: 10_000_000n,
  maxDevBuy: 500_000_000n,
  minBuyers: 2,
  maxBuyers: 3,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000n,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10_000,
  sellSlippageBps: 10_000,
  tpBps: 4000,
  slBps: 2000,
  maxHold: 300,
  exitOnDevSell: true,
  addStakeLamports: 50_000_000n,
  maxAdds: 3,
  addEverySlots: 5,
  addOnProfitBps: 500,
  maxAddAge: 60,
  trailBps: 0,
  trailArmBps: 1000,
  tp1Bps: 0,
  tp1PartBps: 5000,
};

const BPS = 10_000n;
// Curve fees on a sale: 95bps protocol + 30bps creator (fallbacks).
const FEE_BPS = 125n;

interface Trade {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: the run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  recent: Trade[];
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  devSoldAtOpen: boolean;
  buysSent: number;
  lastBuySlot: number;
  peakValue: bigint;
  tp1Done: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();

  /** Net lamports bought minus sold and distinct buyers over the last flowWindow slots. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - p.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const o of state.pending.values()) if (o.order.mint === mint && o.order.side === side) return true;
    return false;
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    // 0. Absorb this batch's events into the coin tape.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          done: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) c.done = true;
      }
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

    // 1. Track fills: note new positions, drop harness-closed ones.
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      const h = held.get(f.mint);
      if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), devSoldAtOpen: coins.get(f.mint)?.devSold ?? false, buysSent: 1, lastBuySlot: f.slot, peakValue: 0n, tp1Done: false });
      } else if (f.side === 'buy' && f.status === 'filled' && h !== undefined) {
        h.buysSent += 1;
        h.lastBuySlot = f.slot;
      }
    }
    for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
    }

    // 2. Exits first, in mint order (deterministic).
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      if (selling.has(mint)) continue;
      const c = coins.get(mint);
      let h = held.get(mint);
      if (h === undefined) {
        h = { openedSlot: state.slot, txPaid: tx, devSoldAtOpen: c?.devSold ?? false, buysSent: 1, lastBuySlot: state.slot, peakValue: 0n, tp1Done: false };
        held.set(mint, h);
      }
      let mk = marks.get(mint);
      if (mk === undefined) {
        const cv = state.curves.get(mint);
        if (cv === undefined) continue;
        mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      }
      const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.peakValue) h.peakValue = value;
      let exit = false;
      if (basis > 0n) {
        if (value * BPS >= basis * (BPS + BigInt(p.tpBps))) exit = true;
        if (value * BPS <= basis * (BPS - BigInt(p.slBps))) exit = true;
        if (p.trailBps > 0 && value * BPS >= basis * (BPS + BigInt(p.trailArmBps)) && value * BPS <= h.peakValue * (BPS - BigInt(p.trailBps))) exit = true;
      }
      if (state.slot - h.openedSlot >= p.maxHold) exit = true;
      if (p.exitOnDevSell && c !== undefined && c.devSold && !h.devSoldAtOpen) exit = true;
      // Two-stage harvest: bank part of the position at the first take-profit level,
      // let the rest run to the full TP / stop / time cap.
      if (!exit && p.tp1Bps > 0 && !h.tp1Done && basis > 0n && value * BPS >= basis * (BPS + BigInt(p.tp1Bps))) {
        const part = (pos.token_amount * BigInt(p.tp1PartBps)) / BPS;
        if (part > 0n && orders.length < cap) {
          orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlippageBps });
          selling.add(mint);
          h.tp1Done = true;
          continue;
        }
      }
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlippageBps });
      selling.add(mint);
      if (c !== undefined) c.done = true;
    }

    // 3. Entries: coins in their first slots that pass the rug filter.
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    for (const c of coins.values()) {
      if (orders.length >= cap) break;
      if (c.done) continue;
      const age = state.slot - c.createSlot;
      // Adds: scale into a winner — a held position that is in profit, spaced out,
      // while the coin is still young. Held coins never take the first-buy path.
      const pos = state.positions.get(c.mint);
      const h = held.get(c.mint);
      if (pos !== undefined && h !== undefined) {
        if (p.maxAdds > 0 && p.addStakeLamports > 0n && h.buysSent <= p.maxAdds && age <= p.maxAddAge && state.slot - h.lastBuySlot >= p.addEverySlots && !selling.has(c.mint) && !hasPending(state, c.mint, 'buy')) {
          const cv = state.curves.get(c.mint);
          if (cv !== undefined && !cv.complete) {
            let mk = marks.get(c.mint);
            if (mk === undefined) mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
            const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
            const basis = pos.cost_lamports + h.txPaid;
            if (basis > 0n && value * BPS >= basis * (BPS + BigInt(p.addOnProfitBps))) {
              const maxBuy = state.maxBuyLamports(c.mint);
              const amount = p.addStakeLamports < maxBuy ? p.addStakeLamports : maxBuy;
              if (amount >= p.minBuyLamports && free >= amount + tx) {
                orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
                free -= amount + tx;
              }
            }
          }
        }
        continue;
      }
      if (age > p.maxAge) {
        c.done = true;
        continue;
      }
      if (age < p.minAge) continue;
      if (open >= state.hello.caps.max_open_positions) break;
      const curve = state.curves.get(c.mint);
      if (curve === undefined || curve.complete) continue;
      if (c.devSold && p.skipDevSold) {
        c.done = true;
        continue;
      }
      const rq = curve.real_quote_reserves;
      if (rq < p.minRealSol || rq > p.maxRealSol) continue;
      if (c.devBuy < p.minDevBuy || c.devBuy > p.maxDevBuy) continue;
      if (c.trades < 0 || c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
      if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(p.maxSellRatioBps)) continue;
      if (c.bigSellBps > BigInt(p.maxBigSellBps)) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
      if (runup > BigInt(p.maxRunupBps) || runup < BigInt(p.minRunupBps)) continue;
      const fl = flow(c, state.slot);
      if (fl.net < p.minFlowLamports || fl.buyers < p.minRecentBuyers) continue;
      const room = p.stakeLamports;
      const maxBuy = state.maxBuyLamports(c.mint);
      const amount = room < maxBuy ? room : maxBuy;
      if (amount < p.minBuyLamports) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
      free -= amount + tx;
      open += 1;
    }
    return orders;
  }

  return { onBatch };
}
