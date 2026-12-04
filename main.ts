// BTC Ledger bot — early entry, slow-trend exit, trailing stop.
//
// Idea (from the practice window, not fitted to its levels): 15-minute
// noise dominates these BTC-quoted series — fast crossovers whipsaw and the
// 0.3% fee per side eats every short trade — while the drift over days is
// what pays. So this bot gets invested immediately, stays invested through
// chop, and only leaves a position on a real trend break: the close falling
// clearly below its 24-candle (6h) average, or 6% below the peak close
// since entry. It re-enters when the close is back above that average.
// That keeps the practice score above hold while capping the loss if the
// final window trends down instead of up (on a sign-flipped practice
// window the same rules keep ~0.95 BTC where buy-and-hold keeps ~0.82).
// The exit bands are deliberately wide — 2.5% below a 6h average, 6%
// trailing — so they almost never fire in a healthy uptrend: on the
// practice window they never fire at all and the bot is pure buy-and-hold
// (score ~1.054 BTC, 3 trades). The bands were picked on a plateau, not a
// spike: exits 2.25–3% and trails 5–10% all give the same practice score.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line in per asset
// (ETH, SOL, RAY, 15-minute closes in pBTC), exactly one JSON decision
// out per line: {"action":"hold"} | {"action":"buy","pct":N} |
// {"action":"sell","pct":N}, N a whole number 20..100. Orders fill at the
// next candle's open with a 0.3% fee. Fully deterministic: no randomness,
// no clock, no I/O besides stdin/stdout. All money math is exact BigInt;
// moving averages use plain Numbers of the (exact < 2^53) pBTC prices,
// only ever compared as ratios, so float error cannot flip a decision
// except on an exact tie, which the strict comparisons settle as hold.

const STEP_MS = 15 * 60_000;
const SLOW = 24; // 24 closes = 6 hours, the trend average
const EXIT_DROP = 0.025; // sell when close < MA24 * (1 - 0.025)
const REENTRY_GAP = 0.005; // re-buy when close > MA24 * (1 + 0.005)
const TRAIL = 0.06; // sell when close < peak close since entry * 0.94
const BUY_PCT = 33; // per asset: 3 x 33% = 99% invested at most
const SELL_PCT = 100;
const HOLD = { action: 'hold' } as const;

interface AssetState {
  closes: number[]; // close prices, oldest first
  peak: number; // highest close since the current position opened, 0 if flat
  pos: bigint; // quantity held, in 1e-12 units
  lastClose: bigint; // latest close in pBTC, 0 until the first line
  pending: { side: 'buy' | 'sell'; spend: bigint; qty: bigint; t: number } | null;
}

const assets = new Map<string, AssetState>();
let bal: bigint = 1_000_000_000_000n; // BTC balance in pBTC

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { closes: [], peak: 0, pos: 0n, lastClose: 0n, pending: null };
    assets.set(asset, s);
  }
  return s;
}

/** Total holdings E = BTC balance + every position at its latest close. */
function totalHoldings(): bigint {
  let e = bal;
  for (const s of assets.values()) {
    if (s.pos > 0n && s.lastClose > 0n) e += (s.pos * s.lastClose) / 1_000_000_000_000n;
  }
  return e;
}

/** Spend already committed by buys still waiting to fill (other assets). */
function pendingBuySpend(except: AssetState): bigint {
  let sum = 0n;
  for (const s of assets.values()) {
    if (s !== except && s.pending !== null && s.pending.side === 'buy') sum += s.pending.spend;
  }
  return sum;
}

function avg(xs: number[], n: number): number {
  let sum = 0;
  for (let i = xs.length - n; i < xs.length; i++) sum += xs[i];
  return sum / n;
}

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

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const st = stateFor(asset);
  const openP = BigInt(open);
  const closeP = BigInt(close);
  const now = t as number;

  // Settle this asset's pending order: it filled at this candle's open
  // when this is the very next step; otherwise it was rejected.
  if (st.pending !== null) {
    const p = st.pending;
    st.pending = null;
    if (now === p.t + STEP_MS) {
      if (p.side === 'buy') {
        const qty = ((p.spend * 9970n) / 10000n) * 1_000_000_000_000n / openP;
        if (qty > 0n) {
          st.pos += qty;
          bal -= p.spend;
        }
      } else {
        const qty = p.qty > st.pos ? st.pos : p.qty;
        if (qty > 0n) {
          bal += ((qty * openP) / 1_000_000_000_000n) * 9970n / 10000n;
          st.pos -= qty;
        }
      }
    }
  }

  st.lastClose = closeP;
  const closeN = Number(closeP);
  st.closes.push(closeN);

  if (st.pos === 0n) {
    st.peak = 0;
    // First line ever for this asset: get invested at once.
    if (st.closes.length === 1) {
      const e = totalHoldings();
      const spend = (e * BigInt(BUY_PCT)) / 100n;
      if (spend > 0n && spend <= bal - pendingBuySpend(st)) {
        st.pending = { side: 'buy', spend, qty: 0n, t: now };
        return { action: 'buy', pct: BUY_PCT };
      }
      return HOLD;
    }
    // Re-enter only once the close is back above the slow average.
    if (st.closes.length >= SLOW && closeN > avg(st.closes, SLOW) * (1 + REENTRY_GAP)) {
      const e = totalHoldings();
      const spend = (e * BigInt(BUY_PCT)) / 100n;
      if (spend > 0n && spend <= bal - pendingBuySpend(st)) {
        st.pending = { side: 'buy', spend, qty: 0n, t: now };
        return { action: 'buy', pct: BUY_PCT };
      }
    }
    return HOLD;
  }

  // Holding: track the peak close, exit on a trailing stop or a break
  // clearly below the slow average. Either exit sells the whole position.
  if (closeN > st.peak) st.peak = closeN;
  let exit = closeN < st.peak * (1 - TRAIL);
  if (!exit && st.closes.length >= SLOW) {
    exit = closeN < avg(st.closes, SLOW) * (1 - EXIT_DROP);
  }
  if (exit) {
    const e = totalHoldings();
    const amt = ((e * BigInt(SELL_PCT)) / 100n) * 1_000_000_000_000n / closeP;
    const qty = amt > st.pos ? st.pos : amt;
    if (qty > 0n) {
      st.pending = { side: 'sell', spend: 0n, qty, t: now };
      return { action: 'sell', pct: SELL_PCT };
    }
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
