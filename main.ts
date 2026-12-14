// Dip-bounce recycler: buy liquid Pump.fun curves that fell to 50-70% of their
// trailing peak and just bounced 5% off the post-peak low with buy-side flow,
// pyramid adds up to a 5 SOL cost target while the dip stays alive, then
// recycle the capital at +25% instead of waiting for a runner.
import { runBot } from "./vendor/makefun-bot.ts";
import type { Batch, BotState, OrderInput } from "./vendor/makefun-bot.ts";

const SOL = 1_000_000_000n;
const MIN_REAL_RESERVE = 13n * SOL; // only curves with real depth
const DIP_FLOOR = 0.5; // price at least half the trailing peak
const DIP_CEIL = 0.7; // and at most 70% of it
const BOUNCE = 1.05; // 5% off the post-peak low confirms the turn
const PEAK_WINDOW_SLOTS = 1500;
const ENTRY_STAKE = 1n * SOL;
const TARGET_COST = 5n * SOL; // pyramid adds build toward this cost basis
const ADD_MIN_GAIN = -0.1; // keep adding while the dip is only mildly red
const TAKE_PROFIT = 0.25;
const STOP_LOSS = -0.12;
const TRAIL_ARM = 0.2;
const TRAIL_GIVEBACK = 0.12;
const MAX_HOLD_SLOTS = 1200;
const COOLDOWN_SLOTS = 150;
const CASH_RESERVE = 20_000_000n; // keep 0.02 SOL back for fees
const FEE_HAIRCUT = 0.9875; // 125 bps curve fee on the way out
const BUY_SLIPPAGE_BPS = 2500;
const SELL_SLIPPAGE_BPS = 2500;

interface TapePoint { slot: number; price: number; }
interface FlowTick { buy: boolean; sol: number; }
interface HeldNote {
  enteredSlot: number;
  bestGain: number;
  bestGainSlot: number;
  exiting: boolean;
  lastAddSlot: number;
}

const tapeByMint = new Map<string, TapePoint[]>();
const flowByMint = new Map<string, FlowTick[]>();
const heldNotes = new Map<string, HeldNote>();
const cooldownUntil = new Map<string, number>();
const pendingBuyMints = new Set<string>();

function curvePrice(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  if (!curve || curve.virtual_token_reserves === 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

// What selling the whole holding into the curve would return, fee included.
function liquidationGain(state: BotState, mint: string): number | null {
  const holding = state.positions.get(mint);
  const curve = state.curves.get(mint);
  if (!holding || !curve || holding.cost_lamports === 0n) return null;
  const tokens = Number(holding.token_amount);
  const vTokens = Number(curve.virtual_token_reserves);
  const vQuote = Number(curve.virtual_quote_reserves);
  if (tokens <= 0 || vTokens <= 0) return null;
  const proceeds = tokens * (vQuote / vTokens) * FEE_HAIRCUT;
  return proceeds / Number(holding.cost_lamports) - 1;
}

function recordTape(batch: Batch, state: BotState): string[] {
  const traded: string[] = [];
  for (const event of batch.events) {
    if (event.event !== "TradeEvent") continue;
    void state;
    const price = Number(BigInt(event.virtual_quote_reserves)) /
      Number(BigInt(event.virtual_token_reserves));
    if (price <= 0) continue;
    let tape = tapeByMint.get(event.mint);
    if (!tape) { tape = []; tapeByMint.set(event.mint, tape); }
    tape.push({ slot: batch.slot, price });
    while (tape.length > 0 && tape[0].slot < batch.slot - PEAK_WINDOW_SLOTS) tape.shift();
    let flow = flowByMint.get(event.mint);
    if (!flow) { flow = []; flowByMint.set(event.mint, flow); }
    flow.push({ buy: event.is_buy, sol: Number(BigInt(event.quote_amount)) / 1e9 });
    if (flow.length > 6) flow.splice(0, flow.length - 6);
    if (!traded.includes(event.mint)) traded.push(event.mint);
  }
  return traded;
}

// Dip shape: 50-70% of the trailing peak, bounced 5% off the low since it.
function dipConfirmed(mint: string): boolean {
  const tape = tapeByMint.get(mint);
  if (!tape || tape.length < 8) return false;
  let peak = 0;
  let peakIndex = -1;
  for (let i = 0; i < tape.length; i++) {
    if (tape[i].price > peak) { peak = tape[i].price; peakIndex = i; }
  }
  const current = tape[tape.length - 1].price;
  if (current < peak * DIP_FLOOR || current > peak * DIP_CEIL) return false;
  let low = Infinity;
  for (let i = peakIndex; i < tape.length; i++) low = Math.min(low, tape[i].price);
  return current >= low * BOUNCE;
}

// Last six trades: at least three buys, net flow non-negative, last a buy.
function flowConfirmed(mint: string): boolean {
  const flow = flowByMint.get(mint);
  if (!flow || flow.length < 6) return false;
  let buys = 0;
  let net = 0;
  for (const tick of flow) {
    if (tick.buy) { buys++; net += tick.sol; } else { net -= tick.sol; }
  }
  return buys >= 3 && net >= 0 && flow[flow.length - 1].buy;
}

function spendableCash(state: BotState): bigint {
  const free = state.freeCashLamports() - CASH_RESERVE;
  return free > 0n ? free : 0n;
}

function buyOrder(mint: string, lamports: bigint): OrderInput {
  return { side: "buy", mint, quote_lamports: lamports, max_slippage_bps: BUY_SLIPPAGE_BPS };
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const traded = recordTape(batch, state);

  // Fills that landed: clear pending markers, stamp exits for cooldown.
  for (const fill of batch.fills) {
    if (fill.side === "buy") pendingBuyMints.delete(fill.mint);
    if (fill.side === "sell" && fill.status !== "filled") {
      const note = heldNotes.get(fill.mint);
      if (note) note.exiting = false;
    }
    if (fill.side === "sell" && fill.status === "filled" && !state.positions.has(fill.mint)) {
      heldNotes.delete(fill.mint);
      cooldownUntil.set(fill.mint, batch.slot + COOLDOWN_SLOTS);
    }
  }

  // Manage held positions first: exits free slots and capital for new dips.
  for (const [mint, holding] of state.positions) {
    let note = heldNotes.get(mint);
    if (!note) {
      note = { enteredSlot: batch.slot, bestGain: -Infinity, bestGainSlot: batch.slot, exiting: false, lastAddSlot: -9999 };
      heldNotes.set(mint, note);
    }
    if (note.exiting) continue;
    const gain = liquidationGain(state, mint);
    if (gain === null) continue;
    if (gain > note.bestGain) { note.bestGain = gain; note.bestGainSlot = batch.slot; }
    const heldSlots = batch.slot - note.enteredSlot;
    const trailHit = note.bestGain >= TRAIL_ARM && gain <= note.bestGain - TRAIL_GIVEBACK;
    // Stall recycler: a green position that stopped making new highs for
    // 200 slots is sold so the capital can chase the next dip instead.
    const stalled = gain > 0.1 && batch.slot - note.bestGainSlot >= 200;
    const shouldExit =
      gain >= TAKE_PROFIT || gain <= STOP_LOSS || trailHit || stalled ||
      heldSlots >= MAX_HOLD_SLOTS;
    if (shouldExit) {
      orders.push({
        side: "sell", mint, token_amount: holding.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      note.exiting = true;
      continue;
    }
    // Pyramid add: build toward the target cost while the dip stays alive.
    // Adds go out every batch; pending buys already count toward the target.
    let pendingCost = 0n;
    for (const pending of state.pending.values()) {
      if (pending.order.side === "buy" && pending.order.mint === mint) {
        pendingCost += BigInt(pending.order.quote_lamports);
      }
    }
    const buildingEntry = holding.cost_lamports + pendingCost < ENTRY_STAKE;
    if (gain >= ADD_MIN_GAIN && holding.cost_lamports + pendingCost < TARGET_COST &&
        (buildingEntry || batch.slot - note.lastAddSlot >= 150)) {
      const room = TARGET_COST - holding.cost_lamports - pendingCost;
      const cap = (state.maxBuyLamports(mint) * 85n) / 100n;
      const cash = spendableCash(state);
      let amount = room < cap ? room : cap;
      if (amount > cash) amount = cash;
      if (amount >= 10_000_000n) {
        orders.push(buyOrder(mint, amount));
        pendingBuyMints.add(mint);
        note.lastAddSlot = batch.slot;
      }
    }
  }

  // Fresh entries on mints that traded this batch and pass every filter,
  // deepest real reserve first when several dips compete for a slot.
  traded.sort((a, b) => {
    const ra = state.curves.get(a)?.real_quote_reserves ?? 0n;
    const rb = state.curves.get(b)?.real_quote_reserves ?? 0n;
    return ra === rb ? 0 : ra > rb ? -1 : 1;
  });
  for (const mint of traded) {
    if (orders.length >= 16) break;
    if (state.positions.has(mint) || pendingBuyMints.has(mint)) continue;
    if (state.committedPositionCount() + orders.filter((o) => o.side === "buy" && !state.positions.has(o.mint)).length >= 5) break;
    if ((cooldownUntil.get(mint) ?? 0) > batch.slot) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete || curve.real_quote_reserves < MIN_REAL_RESERVE) continue;
    if (!dipConfirmed(mint) || !flowConfirmed(mint)) continue;
    const cap = (state.maxBuyLamports(mint) * 85n) / 100n;
    const cash = spendableCash(state);
    let amount = ENTRY_STAKE < cap ? ENTRY_STAKE : cap;
    if (amount > cash) amount = cash;
    if (amount < 10_000_000n) continue;
    orders.push(buyOrder(mint, amount));
    pendingBuyMints.add(mint);
    heldNotes.set(mint, {
      enteredSlot: batch.slot, bestGain: -Infinity, bestGainSlot: batch.slot, exiting: false, lastAddSlot: batch.slot,
    });
  }

  return orders.slice(0, 16);
}

const diag = { rejects: {} as Record<string, number>, exits: {} as Record<string, number>, entries: 0, adds: 0 };
await runBot({
  onBatch: (state, batch) => {
    for (const fill of batch.fills) {
      if (fill.status === "rejected") diag.rejects[fill.reason ?? "?"] = (diag.rejects[fill.reason ?? "?"] ?? 0) + 1;
    }
    const orders = onBatch(state, batch);
    for (const order of orders) {
      if (order.side === "sell") diag.exits.sell = (diag.exits.sell ?? 0) + 1;
      else if (state.positions.has(order.mint)) diag.adds++;
      else diag.entries++;
    }
    return orders;
  },
  onDone: async () => {
    const fs = await import("node:fs");
    fs.writeFileSync("/tmp/pump-diag.json", JSON.stringify(diag));
  },
});
