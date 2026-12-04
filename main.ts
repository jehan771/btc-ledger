// BTC Ledger bot — "DipScalp + DeepDip Ride" (combo).
//
// Idea: alts vs BTC mean-revert a little at the 15-minute scale (lag-1 return
// autocorrelation is negative for ETH/SOL) but the big money in a 72-hour window
// comes from riding a multi-day move once it starts. So the bot runs two legs:
//
//   * SCALP leg: when an asset dips ~0.8% below its 12-candle median (log price,
//     shrunk 50% toward the median signal across ETH/SOL/RAY), buy a small 20%
//     of holdings; sell when the price reverts to ~0.2% above that median, or on
//     a 1% trailing stop / 1% stop-loss. Small size, quick exit, grinds a little
//     in flat/choppy regimes and never risks much on one dip.
//   * RIDE leg: when an asset dips ~1.2% below its 24-candle median (same 50%
//     shrink toward the cross-asset median), buy a large 80% of holdings and
//     hold it to the end of the window with only a wide 5% trailing stop and a
//     1.5% stop-loss. A deep dip is where the big 3-day moves start; the wide
//     trail lets a rally run instead of selling it back at the median.
//
// A scalp position that later shows a deep-dip signal is pyramided into a ride
// position. At most one ride-scale position is chased per asset, cooldown 2
// steps between buys of the same asset. No randomness, no network, no floats
// in the accounting: balances and quantities are BigInt, exactly like the
// house ledger (fee 0.3%, fills at the next candle's open, spend =
// floor(E * pct / 100)). Signals use log prices (Number) only for the
// median/threshold comparisons.
//
// The protocol (agent-fun/btc-ledger/v1): one JSON object per line in, one
// decision per line out, in lockstep; {"action":"hold"} or
// {"action":"buy"|"sell","pct":N} with N a whole number 20..100. Prices are
// decimal integer strings in pBTC per whole unit. Lines arrive per 15-minute
// step in the order ETH, SOL, RAY. Read until stdin ends, then exit.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const WIN = 12; // scalp median window (candles)
const RIDE_WIN = 24; // ride median window (candles)
const SHRINK = 0.5; // shrink each signal 50% toward the cross-asset median
const SCALP_THR = 0.008; // buy a scalp when price is this far below med12
const SCALP_EXIT = 0.002; // sell the scalp when price is this far above med12
const SCALP_SIZE = 20; // % of total holdings per scalp buy
const SCALP_TRAIL = 0.01; // scalp trailing stop (log points below peak)
const SCALP_STOP = 0.01; // scalp stop-loss (log points below entry)
const RIDE_THR = 0.012; // buy a ride when price is this far below med24
const RIDE_SIZE = 80; // % of total holdings per ride buy
const RIDE_TRAIL = 0.05; // ride trailing stop (log points below peak)
const RIDE_STOP = 0.015; // ride stop-loss (log points below entry)
const COOLDOWN = 2; // min steps between buys of the same asset
const MIN_HIST = 12; // closes needed before any signal is trusted
const MAX_POS = 3; // max assets held at once
const HOLD_LINE = '{"action":"hold"}\n';

const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n;
const valueOf = (q: bigint, p: bigint): bigint => (q * p) / PBTC;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** One asset's view: price history, position mirror, and order state. */
interface AssetView {
  closes: number[]; // log closes, newest last (kept to 64)
  held: boolean;
  mode: 'none' | 'scalp' | 'ride';
  entry: number; // fill price of the position (pBTC, as Number)
  peak: number; // highest close since entry (pBTC, as Number)
  entryStep: number; // step the position filled (-1: not yet marked)
  lastBuyStep: number;
  lastSellStep: number;
}

const ASSETS = ['ETH', 'SOL', 'RAY'];
const views = new Map<string, AssetView>();
for (const a of ASSETS) {
  views.set(a, {
    closes: [],
    held: false,
    mode: 'none',
    entry: 0,
    peak: 0,
    entryStep: -1,
    lastBuyStep: -999,
    lastSellStep: -999,
  });
}

// --- exact ledger mirror (BigInt, same arithmetic as the house engine) ---
let btc = PBTC; // BTC balance, pBTC
const qty = new Map<string, bigint>(ASSETS.map((a) => [a, 0n]));
const latest = new Map<string, bigint>(); // latest close per asset
const pending = new Map<string, { side: 'buy' | 'sell'; amount: bigint; t: number }>();

function equity(): bigint {
  let e = btc;
  for (const [a, q] of qty) if (q > 0n) e += valueOf(q, latest.get(a)!);
  return e;
}

/**
 * Settle this asset's pending order against the candle now closing: it filled
 * at this candle's open when this is the very next step, otherwise it was
 * rejected (no candle at the next step) and nothing changed.
 */
function settle(asset: string, cd: { t: number; o: bigint }): void {
  const p = pending.get(asset);
  if (!p) return;
  if (cd.t !== p.t + STEP_MS) {
    pending.delete(asset);
    return;
  }
  const v = views.get(asset)!;
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / cd.o;
    if (q > 0n) {
      btc -= p.amount;
      const wasHeld = qty.get(asset)! > 0n;
      qty.set(asset, qty.get(asset)! + q);
      v.held = true;
      if (!wasHeld) {
        v.entry = Number(cd.o);
        v.peak = Number(cd.o);
        v.entryStep = -1;
      }
    }
  } else {
    const gross = valueOf(p.amount, cd.o);
    btc += afterFee(gross);
    qty.set(asset, qty.get(asset)! - p.amount);
    if (qty.get(asset)! === 0n) v.held = false;
  }
  pending.delete(asset);
}

let firstT = -1; // close ms of the first line seen; steps count from it

/**
 * The decision for one candle line. Returns the exact line to write.
 * A line it cannot read is answered hold, so it stays in lockstep.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD_LINE;
  }
  if (c === null || typeof c !== 'object') return HOLD_LINE;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !ASSETS.includes(asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD_LINE;
  }
  const a = asset as string;
  const step = firstT < 0 ? ((firstT = t as number), 0) : Math.round(((t as number) - firstT) / STEP_MS);
  const v = views.get(a)!;
  const cd = { t: t as number, o: BigInt(open), c: BigInt(close) };
  settle(a, cd);
  latest.set(a, cd.c);
  const closeNum = Number(cd.c);
  v.closes.push(Math.log(closeNum));
  if (v.closes.length > 64) v.closes.shift();

  // Signals need MIN_HIST closes on every asset before any trade.
  const sigs = new Map<string, number>();
  let ready = true;
  for (const x of ASSETS) {
    const vx = views.get(x)!;
    if (vx.closes.length < MIN_HIST) {
      ready = false;
      break;
    }
    sigs.set(x, vx.closes[vx.closes.length - 1] - median(vx.closes.slice(-WIN)));
  }
  if (!ready) return HOLD_LINE;
  const g = median([...sigs.values()]);
  const sig = sigs.get(a)! + SHRINK * (g - sigs.get(a)!); // shrunk med12 signal
  const scalpSig = -sig; // > 0 while the price sits below its median

  // Ride signal: dip vs the 24-candle median, shrunk toward the cross-asset median.
  let rideSig = -99;
  const m24s = new Map<string, number>();
  let have24 = true;
  for (const x of ASSETS) {
    const vx = views.get(x)!;
    if (vx.closes.length < RIDE_WIN) {
      have24 = false;
      break;
    }
    m24s.set(x, vx.closes[vx.closes.length - 1] - median(vx.closes.slice(-RIDE_WIN)));
  }
  if (have24) {
    const g24 = median([...m24s.values()]);
    rideSig = -(m24s.get(a)! + SHRINK * (g24 - m24s.get(a)!));
  }

  const E = equity();
  const heldCount = ASSETS.filter((x) => views.get(x)!.held).length;

  const tryBuy = (pct: number): string | null => {
    let waiting = 0n;
    for (const p of pending.values()) if (p.side === 'buy') waiting += p.amount;
    const want = (E * BigInt(pct)) / 100n;
    if (want <= 0n || want > btc - waiting) return null;
    pending.set(a, { side: 'buy', amount: want, t: cd.t });
    v.lastBuyStep = step;
    return `{"action":"buy","pct":${pct}}\n`;
  };
  const trySell = (): string | null => {
    const q = qty.get(a)!;
    if (q <= 0n) return null;
    const want = E; // sell 100% of holdings: the engine caps it at the position
    const n = (want * PBTC) / cd.c;
    if (n <= 0n) return null;
    pending.set(a, { side: 'sell', amount: n >= q ? q : n, t: cd.t });
    v.lastSellStep = step;
    v.mode = 'none';
    return '{"action":"sell","pct":100}\n';
  };

  if (!v.held) {
    if (rideSig > RIDE_THR && heldCount < MAX_POS) {
      const r = tryBuy(RIDE_SIZE);
      if (r) {
        v.mode = 'ride';
        return r;
      }
    }
    if (
      scalpSig > SCALP_THR &&
      heldCount < MAX_POS &&
      step - v.lastBuyStep >= COOLDOWN &&
      step - v.lastSellStep >= COOLDOWN
    ) {
      const r = tryBuy(SCALP_SIZE);
      if (r) {
        v.mode = 'scalp';
        return r;
      }
    }
    return HOLD_LINE;
  }

  // Held: pyramid a scalp position into a ride on a deep dip.
  if (v.mode === 'scalp' && rideSig > RIDE_THR) {
    const r = tryBuy(RIDE_SIZE);
    if (r) {
      v.mode = 'ride';
      return r;
    }
  }

  if (v.entryStep < 0) v.entryStep = step;
  if (closeNum > v.peak) v.peak = closeNum;
  const closeLog = Math.log(closeNum);
  const peakLog = Math.log(v.peak);
  const entryLog = Math.log(v.entry);
  let exit = false;
  if (v.mode === 'scalp') {
    if (sig > SCALP_EXIT && step - v.entryStep >= 1) exit = true; // reverted to the median
    if (closeLog < peakLog - SCALP_TRAIL) exit = true;
    if (closeLog < entryLog - SCALP_STOP) exit = true;
  } else {
    if (closeLog < peakLog - RIDE_TRAIL) exit = true;
    if (closeLog < entryLog - RIDE_STOP) exit = true;
  }
  if (exit) {
    const r = trySell();
    if (r) return r;
  }
  return HOLD_LINE;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8; an empty line
 * is a line, and a last line with no newline is yielded too. Each is answered
 * before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
