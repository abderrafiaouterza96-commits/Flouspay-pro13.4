// FlousPay v13.0 — finance.js
// Pure financial ledger engine + locked async database mutators over store.js.
import { db, uid, withWriteLock, envelopeRowId, currencyDecimals, toMinorInt, fromMinorInt } from "./db.js";
import { kvGet, readTable, readArchive, writeBatchUnlocked as writeBatch, attachReceiptUnlocked as attachReceipt, getReceiptDataUrl, createBackup } from "./store.js";
import {
  CURRENCIES, CURRENCY_BY_CODE, DEFAULT_MAIN_CURRENCY, DEFAULT_SPLIT, ACCOUNT_TYPES, TX_TYPES,
  RECURRENCE, BUDGET_GROUPS, BUDGET_MODES, DEFAULT_CATEGORIES, CATEGORY_BY_KEY, SPECIAL_CATEGORIES,
  CUSTOM_CATEGORY_PALETTE, DEFAULT_ACCOUNT_IDS, DEFAULT_QUICK_BUTTONS, LEGACY_WALLET_TO_ACCOUNT, LIMITS,
  SAVINGS_KINDS, GOAL_PRIORITIES, SEASONAL_PRESETS, HEALTH_LIMITS, ADVISOR_CONSTANTS, TX_KIND,
  CITY_TIERS, HOUSING_TYPES, TRANSPORT_TYPES, INCOME_STABILITY_TYPES,
  CITY_COST_FACTORS, TRANSPORT_DAILY_DEFAULTS, LIVING_STANDARD_DEFAULTS,
  LIVING_PROFILE_DEFAULTS, ADEQUACY_BANDS,
} from "./constants.js";

export class FinanceError extends Error {
  constructor(code, detail) { super(code); this.name = "FinanceError"; this.code = code; if (detail) Object.assign(this, detail); }
}

/* ================================ dates & numbers ================================ */
const p2 = (n) => String(n).padStart(2, "0");
const utc = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));

/** Symmetric half-away-from-zero rounding (A9 / T13). */
export const r2 = (x, decimals = 2) => {
  const n = Number(x || 0);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** decimals;
  return Math.sign(n) * (Math.round(Math.abs(n) * factor + 1e-7) / factor);
};
export const toMinor = (x, decimals = 2) => toMinorInt(x, decimals);
export const fromMinor = (n, decimals = 2) => fromMinorInt(n, decimals);
export const roundCurrency = (x, code) => r2(x, currencyDecimals(code));

export function newOpId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return "op" + b64;
}
export const opTxId = (opId) => (opId ? "op-" + String(opId).slice(0, 150).replace(/\//g, "_") : undefined);

export const todayStr = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

/** Strict Gregorian calendar validation via UTC round-trip (A7 / T12). */
export const isDate = (s) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)));
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const monthOf = (d) => String(d || "").slice(0, 7);
export const addMonths = (m, n) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1)); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}`; };
export const daysInMonth = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
export const clampDay = (m, day) => `${m}-${p2(Math.min(Math.max(1, Math.floor(+day || 1)), daysInMonth(m)))}`;
export const endOfMonth = (m) => `${m}-${p2(daysInMonth(m))}`;
export const addDays = (d, n) => { const t = new Date(utc(d) + n * 864e5); return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}`; };
export const dayDiff = (a, b) => Math.round((utc(b) - utc(a)) / 864e5);
const weekday = (d) => new Date(utc(d)).getUTCDay();
export const monthRange = (a, b) => { const o = []; for (let m = a; m <= b && o.length < 600; m = addMonths(m, 1)) o.push(m); return o; };
const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
const remainingOf = (d) => Math.max(r2((+d.total || 0) - (+d.paid || 0) - (+d.writtenOff || 0)), 0);
const txType = (t) => t.type || TX_TYPES.expense;
const typeInfo = (id) => ACCOUNT_TYPES.find((a) => a.id === id) || ACCOUNT_TYPES[0];

export const normalizeText = (s) =>
  String(s || "").toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f\u064B-\u065F\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");

export function getLivingProfile(L) {
  const raw = (L && L.settings && L.settings.livingProfile) || {};
  return {
    ...LIVING_PROFILE_DEFAULTS,
    ...raw,
    adults: Math.max(1, Math.min(20, Math.floor(+raw.adults || LIVING_PROFILE_DEFAULTS.adults))),
    children: Math.max(0, Math.min(20, Math.floor(+raw.children ?? LIVING_PROFILE_DEFAULTS.children))),
    cityTier: CITY_TIERS.includes(raw.cityTier) ? raw.cityTier : LIVING_PROFILE_DEFAULTS.cityTier,
    housingType: HOUSING_TYPES.includes(raw.housingType) ? raw.housingType : LIVING_PROFILE_DEFAULTS.housingType,
    transportType: TRANSPORT_TYPES.includes(raw.transportType) ? raw.transportType : LIVING_PROFILE_DEFAULTS.transportType,
    incomeStability: INCOME_STABILITY_TYPES.includes(raw.incomeStability) ? raw.incomeStability : LIVING_PROFILE_DEFAULTS.incomeStability,
    weakestIncomeFallback: Math.max(0, r2(+raw.weakestIncomeFallback || 0)),
    ramadanBoost: !!raw.ramadanBoost,
    customDailyFood: raw.customDailyFood != null && raw.customDailyFood !== "" && +raw.customDailyFood >= 0 ? r2(+raw.customDailyFood) : null,
    customDailyTransport: raw.customDailyTransport != null && raw.customDailyTransport !== "" && +raw.customDailyTransport >= 0 ? r2(+raw.customDailyTransport) : null,
    customDailyHealth: raw.customDailyHealth != null && raw.customDailyHealth !== "" && +raw.customDailyHealth >= 0 ? r2(+raw.customDailyHealth) : null,
    configured: !!raw.configured,
  };
}

export function computeMinimumLivingStandard(L, { cycleDays = 30 } = {}) {
  const lp = getLivingProfile(L);
  const cityFactor = CITY_COST_FACTORS[lp.cityTier] ?? 1.0;
  const equivAdults = 1 + Math.max(0, lp.adults - 1) * LIVING_STANDARD_DEFAULTS.extraAdultWeight + lp.children * LIVING_STANDARD_DEFAULTS.childWeight;
  let autoFoodDaily = LIVING_STANDARD_DEFAULTS.foodAdultBaseDaily * equivAdults * cityFactor;
  if (lp.ramadanBoost) autoFoodDaily *= LIVING_STANDARD_DEFAULTS.ramadanFoodMultiplier;
  const mainCur = (L && L.main) || DEFAULT_MAIN_CURRENCY;
  const madScale = L ? rateRel(L, DEFAULT_MAIN_CURRENCY, mainCur) : 1;
  const foodDaily = lp.customDailyFood != null ? lp.customDailyFood : (madScale === 1 ? r2(autoFoodDaily) : roundCurrency(autoFoodDaily * madScale, mainCur));
  const rawTrans = TRANSPORT_DAILY_DEFAULTS[lp.transportType] ?? TRANSPORT_DAILY_DEFAULTS.public;
  const transportDaily = lp.customDailyTransport != null ? lp.customDailyTransport : (madScale === 1 ? r2(rawTrans) : roundCurrency(rawTrans * madScale, mainCur));
  const healthDaily = lp.customDailyHealth != null ? lp.customDailyHealth : (madScale === 1 ? LIVING_STANDARD_DEFAULTS.healthDailyDefault : roundCurrency(LIVING_STANDARD_DEFAULTS.healthDailyDefault * madScale, mainCur));
  const dailyFloor = r2(foodDaily + transportDaily + healthDaily);
  const days = Math.max(1, Math.floor(+cycleDays || 30));
  const cycleFloor = r2(dailyFloor * days);
  const monthlyFloor = r2(dailyFloor * 30);
  return {
    profile: lp,
    foodDaily,
    transportDaily,
    healthDaily,
    dailyFloor,
    monthlyFloor,
    cycleFloor,
    equivAdults: r2(equivAdults),
    ramadanBoost: lp.ramadanBoost,
    isCustom: lp.customDailyFood != null || lp.customDailyTransport != null || lp.customDailyHealth != null,
  };
}

export function getAdaptiveHealthBase(L) {
  const lp = getLivingProfile(L);
  const base = { ...HEALTH_LIMITS };
  if (lp.housingType === "rent") {
    if (lp.cityTier === "major") {
      base.needsGood = 55;
      base.needsWarn = 65;
      base.commitGood = 55;
      base.commitWarn = 70;
    } else {
      base.needsGood = 52;
      base.needsWarn = 62;
      base.commitGood = 52;
      base.commitWarn = 67;
    }
  }
  if (lp.incomeStability === "irregular") {
    base.emergencyOkMonths = HEALTH_LIMITS.emergencyVolatileMonths;
  }
  return base;
}

export function getHealthLimits(L) {
  return { ...getAdaptiveHealthBase(L), ...((L && L.settings && L.settings.healthLimits) || {}) };
}

export function getPlanningIncome(L, month, now = todayStr()) {
  const lp = getLivingProfile(L);
  const actualIncome = monthIncome(L, month);
  const cur = monthOf(now);
  if (lp.incomeStability !== "irregular") {
    return {
      planningIncome: r2(actualIncome),
      actualIncome: r2(actualIncome),
      stability: "stable",
      closedSampleCount: 0,
      weakestMonths: [],
      isInitialEstimate: false,
      emergencyTargetMonths: ADVISOR_CONSTANTS.cvTargetMonthsStable,
    };
  }
  const candidates = [];
  for (let i = 1; i <= 6; i++) {
    const m = addMonths(month, -i);
    if (m >= cur) continue;
    const v = monthIncome(L, m);
    if (v > 0) candidates.push({ month: m, income: r2(v) });
  }
  if (candidates.length >= 3) {
    const weakest = [...candidates].sort((a, b) => a.income - b.income).slice(0, 3);
    const avgWeakest = r2(weakest.reduce((s, x) => s + x.income, 0) / weakest.length);
    return {
      planningIncome: avgWeakest,
      actualIncome: r2(actualIncome),
      stability: "irregular",
      closedSampleCount: candidates.length,
      weakestMonths: weakest,
      isInitialEstimate: false,
      emergencyTargetMonths: ADVISOR_CONSTANTS.cvTargetMonthsVolatile,
    };
  }
  const fallback = lp.weakestIncomeFallback > 0 ? lp.weakestIncomeFallback : actualIncome;
  return {
    planningIncome: r2(fallback),
    actualIncome: r2(actualIncome),
    stability: "irregular",
    closedSampleCount: candidates.length,
    weakestMonths: candidates,
    isInitialEstimate: true,
    emergencyTargetMonths: ADVISOR_CONSTANTS.cvTargetMonthsVolatile,
  };
}

/* ================================ centralized classification ================================ */
const accId = (L, t) => t.account || LEGACY_WALLET_TO_ACCOUNT[t.w] || DEFAULT_ACCOUNT_IDS.bank;
const accCur = (L, id) => (L.accById?.get(id) || {}).currency || L.main;
const isSavingsAcc = (L, id) => (L.accById?.get(id) || {}).type === "savings";

export function isReserveSpend(L, t) {
  if (!t || txType(t) !== "expense") return false;
  if (t.kind === "reserve_spend") return true;
  if (t.kind && t.kind !== "operating_expense" && t.kind !== "recurring") return false;
  return isSavingsAcc(L, accId(L, t));
}

export function classifyTx(L, t) {
  const ty = txType(t);
  const k = t.kind;
  if (ty === "income") {
    if (k === "debt_received" || k === "lent_repayment") return { kind: k, ...TX_KIND[k], isOperatingIncome: false };
    if (k === "reconciliation" || k === "migration_correction") return { kind: k, ...TX_KIND[k], isOperatingIncome: false };
    if (k === "writeoff_recovery") return { kind: k, ...TX_KIND.writeoff_recovery, isOperatingIncome: false };
    if (t.nonOperating || k === "income_extraordinary") return { kind: "income_extraordinary", ...TX_KIND.income_extraordinary, isOperatingIncome: false };
    return { kind: k === "auto_salary" ? "auto_salary" : "income_operating", ...TX_KIND.income_operating, isOperatingIncome: true };
  }
  if (ty === "transfer") {
    const fromSav = isSavingsAcc(L, accId(L, t));
    const toSav = isSavingsAcc(L, t.toAccount) || !!t.goalId || k === "goal_contribution" || k === "savings_transfer";
    if (!fromSav && toSav) return { kind: k === "goal_contribution" ? "goal_contribution" : "savings_transfer", ...TX_KIND.savings_transfer, isSavingsInflow: true };
    if (fromSav && !toSav) return { kind: "reserve_withdraw_transfer", ledger: "savings_out", inBudget: false, affectsNetWorth: false, isReserveOutflow: true };
    return { kind: "transfer", ...TX_KIND.transfer };
  }
  // expense
  if (k === "reconciliation" || k === "migration_correction") return { kind: k, ...TX_KIND[k] };
  if (k === "writeoff") return { kind: "writeoff", ...TX_KIND.writeoff };
  if (k === "lend") return { kind: "lend", ...TX_KIND.lend };
  if (k === "goal_contribution") return { kind: "goal_contribution", ...TX_KIND.goal_contribution };
  if (k === "debt_payment" || t.cat === SPECIAL_CATEGORIES.debt) return { kind: "debt_payment", ...TX_KIND.debt_payment };
  if (isReserveSpend(L, t)) return { kind: "reserve_spend", ...TX_KIND.reserve_spend, isReserveSpend: true };
  return { kind: k === "recurring" ? "recurring" : "operating_expense", ...TX_KIND.operating_expense, isOperatingExpense: true };
}

/** True only for real operating expenses that belong in budgets, pace, forecast, and category caps (C6). */
export function isBudgetTx(L, t) {
  return !!classifyTx(L, t).isOperatingExpense;
}

/* ================================ derived counters ================================ */
const CNT = {
  debts: { f: "paid", b: "paidBase", link: "debtId", match: (t) => t.kind !== "debt_received" && t.kind !== "debt_interest" },
  lent: { f: "paid", b: "paidBase", link: "lentId", match: (t) => t.kind === "lent_repayment" || t.kind === "writeoff_recovery" },
  goals: { f: "saved", b: "savedBase", link: "goalId", match: (t) => t.kind !== "migration_correction" && t.kind !== "reserve_spend" },
};

function appliedOf(L, t, kind, rec) {
  if (Number.isFinite(t.applied)) return +t.applied;
  if (kind === "debts" && Number.isFinite(t.principalApplied)) {
    const cur = accCur(L, accId(L, t));
    return r2(convert(L, +t.principalApplied, cur, rec.currency || L.main));
  }
  const v = txMain(L, t);
  return r2(kind === "debts" ? v * rateRel(L, L.main, rec.currency || L.main) : v);
}

export function deriveCounters(L, kind, records) {
  const c = CNT[kind], by = new Map();
  for (const t of L.tx) { const id = t[c.link]; if (id && c.match(t)) { if (!by.has(id)) by.set(id, []); by.get(id).push(t); } }
  return records.map((rec) => {
    if (!rec || typeof rec !== "object") return rec;
    const lin = by.get(rec.id) || [], sumLin = sum(lin, (t) => appliedOf(L, t, kind, rec));
    const base = Number.isFinite(rec[c.b]) ? rec[c.b] : r2((+rec[c.f] || 0) - sumLin);
    const totalPaid = Math.max(0, r2(base + sumLin));
    const target = Number.isFinite(rec.total) ? +rec.total : null;
    const overpaid = target != null ? Math.max(0, r2(totalPaid - target)) : 0;
    return {
      ...rec,
      [c.b]: base,
      [c.f]: totalPaid,
      ...(overpaid > 0.005 ? { overpayment: true, overpaid } : { overpayment: false, overpaid: 0 }),
    };
  });
}

/* ================================ ledger (pure) ================================ */
export function buildLedger({ tx = [], debts = [], lent = [], fixed = [], goals = [], wd = [], accounts = [], settings = {}, cfg = {}, envelopes = {}, custom = [], legacyIncome = 0, archive = [] } = {}) {
  const st = { cur: DEFAULT_MAIN_CURRENCY, split: [...DEFAULT_SPLIT], pd: 1, pay: 0, snow: false, lw: "cash", caps: {}, paySelfPct: ADVISOR_CONSTANTS.defaultPaySelfPct, ...settings };
  if (!st.cur) st.cur = DEFAULT_MAIN_CURRENCY;
  const c = { mode: BUDGET_MODES.split, rollover: true, rates: {}, incomeMigrated: false, seasonalEnabled: true, ...cfg };
  const rates = { ...Object.fromEntries(CURRENCIES.map((x) => [x.code, x.rate])), ...c.rates };
  const L = { tx, debts, lent, fixed, goals, wd, accounts, settings: st, cfg: c, rates, envelopes, custom, legacyIncome: +legacyIncome || 0, archive, main: st.cur };
  L.accById = new Map(accounts.map((a) => [a.id, a]));
  L.debts = deriveCounters(L, "debts", debts);
  L.lent = deriveCounters(L, "lent", lent);
  L.goals = deriveCounters(L, "goals", goals);

  const mainDec = currencyDecimals(L.main);
  const expMinor = {};
  const ix = {
    expense: {},
    income: {},
    incomeCount: {},
    nonOp: {},
    extraIncome: {},
    savTransfer: {},
    reserveSpend: {},
    reserveWithdrawTransfer: {},
    debtPrincipal: {},
    debtInterest: {},
    writeoff: {},
    writeoffRecovery: {},
    reconciliationNet: {},
    migrationNet: {},
    transferFxSpread: {},
    cashNet: {},
  };

  const addCatMinor = (m, cat, valMain) => {
    const bucket = (expMinor[m] ||= {});
    bucket[cat] = (bucket[cat] || 0) + toMinorInt(valMain, mainDec);
  };

  for (const t of tx) {
    if (!t.date) continue;
    const m = monthOf(t.date), v = txMain(L, t), ty = txType(t);
    const cl = classifyTx(L, t);

    if (ty === "expense") {
      if (cl.kind !== "writeoff") ix.cashNet[m] = (ix.cashNet[m] || 0) - v - toMain(L, +t.split || 0, accCur(L, accId(L, t)));
      if (cl.kind === "reconciliation") {
        ix.reconciliationNet[m] = (ix.reconciliationNet[m] || 0) - v;
      } else if (cl.kind === "migration_correction") {
        ix.migrationNet[m] = (ix.migrationNet[m] || 0) - v;
      } else if (cl.kind === "writeoff") {
        ix.writeoff[m] = (ix.writeoff[m] || 0) + v;
      } else if (cl.kind === "lend" || cl.kind === "goal_contribution") {
        // lend is a receivable asset; legacy unmigrated goal_contribution doesn't enter operating expense
      } else if (cl.kind === "reserve_spend") {
        ix.reserveSpend[m] = (ix.reserveSpend[m] || 0) + v;
      } else if (cl.kind === "debt_payment") {
        const cur = accCur(L, accId(L, t));
        const rate = t.rate > 0 ? t.rate : rateRel(L, cur, L.main);
        let interestMain = 0;
        let principalMain = 0;
        if (t.interestAmount != null) {
          interestMain = r2(Math.min(v, Math.max(0, (+t.interestAmount || 0) * rate)));
          principalMain = r2(Math.max(0, v - interestMain));
        } else if (t.principalApplied != null) {
          principalMain = r2(Math.min(v, Math.max(0, (+t.principalApplied || 0) * rate)));
          interestMain = r2(Math.max(0, v - principalMain));
        } else {
          principalMain = v;
        }
        ix.debtPrincipal[m] = (ix.debtPrincipal[m] || 0) + principalMain;
        ix.debtInterest[m] = (ix.debtInterest[m] || 0) + interestMain;
        if (interestMain > 0) addCatMinor(m, SPECIAL_CATEGORIES.debt, interestMain);
      } else {
        addCatMinor(m, t.cat || DEFAULT_CATEGORIES[0].key, v);
      }
    } else if (ty === "income") {
      ix.cashNet[m] = (ix.cashNet[m] || 0) + v;
      if (cl.kind === "reconciliation") {
        ix.reconciliationNet[m] = (ix.reconciliationNet[m] || 0) + v;
      } else if (cl.kind === "migration_correction") {
        ix.migrationNet[m] = (ix.migrationNet[m] || 0) + v;
      } else if (cl.kind === "writeoff_recovery") {
        ix.writeoffRecovery[m] = (ix.writeoffRecovery[m] || 0) + v;
      } else if (cl.kind === "income_extraordinary") {
        ix.extraIncome[m] = (ix.extraIncome[m] || 0) + v;
        ix.nonOp[m] = (ix.nonOp[m] || 0) + v;
      } else if (!cl.isOperatingIncome) {
        ix.nonOp[m] = (ix.nonOp[m] || 0) + v;
      } else {
        ix.income[m] = (ix.income[m] || 0) + v;
        ix.incomeCount[m] = (ix.incomeCount[m] || 0) + 1;
      }
    } else if (ty === "transfer") {
      const toM = t.toAmount != null ? toMain(L, +t.toAmount, accCur(L, t.toAccount)) : v;
      if (Math.abs(toM - v) > 1e-6) {
        const diffMain = toM - v;
        ix.cashNet[m] = (ix.cashNet[m] || 0) + diffMain;
        ix.transferFxSpread[m] = (ix.transferFxSpread[m] || 0) + diffMain;
      }
      if (cl.isSavingsInflow) ix.savTransfer[m] = (ix.savTransfer[m] || 0) + v;
      if (cl.isReserveOutflow) ix.reserveWithdrawTransfer[m] = (ix.reserveWithdrawTransfer[m] || 0) + v;
    }
  }

  // Convert minor-unit category buckets to currency decimals so Σ(byCat) === expense exactly (T14)
  for (const [m, cats] of Object.entries(expMinor)) {
    const outCats = {};
    for (const [cat, minor] of Object.entries(cats)) {
      outCats[cat] = r2(fromMinorInt(minor, mainDec), mainDec);
    }
    ix.expense[m] = outCats;
  }

  L.ix = ix;
  L.expMinor = expMinor;
  return L;
}

/* ---------- currency ---------- */
export const rateOf = (L, code) => (L.rates[code] > 0 ? L.rates[code] : 1);
export const rateRel = (L, from, to) => (from === to ? 1 : rateOf(L, from) / rateOf(L, to));
export const convert = (L, amount, from, to) => amount * rateRel(L, from, to);
export const toMain = (L, amount, cur) => amount * rateRel(L, cur || L.main, L.main);

export function txMain(L, t) {
  const cur = accCur(L, accId(L, t));
  return t.amount * (t.rate > 0 ? t.rate : rateRel(L, cur, L.main));
}

/* ---------- categories ---------- */
export function allCategories(L) {
  return [
    ...DEFAULT_CATEGORIES,
    ...(L.custom || []).map((c, i) => ({
      key: c.key, id: c.key, ar: c.ar, fr: c.fr, en: c.en,
      group: c.group || c.grp || "personal",
      color: c.color || CUSTOM_CATEGORY_PALETTE[i % CUSTOM_CATEGORY_PALETTE.length],
      icon: c.icon || "🏷️",
      ...(c.parentCat ? { parentCat: c.parentCat } : {}),
      custom: true,
    })),
  ];
}
export const groupOfCat = (L, key) => {
  const found = CATEGORY_BY_KEY[key] || (L.custom || []).find((c) => c.key === key);
  return (found && (found.group || found.grp)) || "personal";
};

/* ================================ balances & net worth ================================ */
export function balances(L, { asOf = todayStr() } = {}) {
  const b = {};
  for (const a of L.accounts) b[a.id] = +a.openingBalance || 0;
  const add = (id, v) => { b[id] = (b[id] || 0) + v; };
  for (const t of L.tx) {
    if (!t.date || t.date > asOf) continue;
    if (t.kind === "writeoff") continue; // Ch. 4 / T15: bad debt write-off reduces receivables, not bank cash
    const type = txType(t), id = accId(L, t);
    if (type === "expense") add(id, -(t.amount + (+t.split || 0)));
    else if (type === "income") add(id, t.amount);
    else if (type === "transfer" && t.toAccount) {
      add(id, -t.amount);
      add(t.toAccount, t.toAmount ?? t.amount * rateRel(L, accCur(L, id), accCur(L, t.toAccount)));
    }
  }
  for (const k of Object.keys(b)) b[k] = r2(b[k]);
  return b;
}

export function accountsView(L, opts) {
  const b = balances(L, opts);
  const views = L.accounts.map((a) => ({
    ...a,
    savingsKind: a.type === "savings" ? (a.savingsKind || "general") : undefined,
    balance: b[a.id] ?? 0,
    balanceMain: r2(toMain(L, b[a.id] ?? 0, a.currency)),
  }));
  for (const [id, bal] of Object.entries(b)) {
    if (!L.accById.has(id) && Math.abs(bal) > 0.0001) {
      views.push({ id, name: id, type: "bank", currency: L.main, openingBalance: 0, orphan: true, balance: bal, balanceMain: r2(bal) });
    }
  }
  return views;
}
export const totalBalanceMain = (L, opts) => r2(sum(accountsView(L, opts), (a) => a.balanceMain));

const recordDay = (rec) => {
  if (isDate(rec.date)) return rec.date;
  if (rec.createdAt > 0) return todayStr(new Date(rec.createdAt));
  return null;
};

/** Net worth = assets + money lent − debts − credit-card balances owed. Handles historical asOf accurately including write-offs & principal-only rollback. */
export function netWorth(L, { asOf = todayStr(), now = todayStr() } = {}) {
  let assets = 0, cardDebt = 0;
  for (const a of accountsView(L, { asOf })) {
    if (typeInfo(a.type).liability && a.balanceMain < 0) cardDebt += -a.balanceMain;
    else assets += a.balanceMain;
  }
  const activeDebtIds = new Set();
  const activeLentIds = new Set();
  let debts = 0, lent = 0;
  for (const d of L.debts) {
    const cd = recordDay(d);
    if (asOf < now && cd && cd > asOf) continue;
    activeDebtIds.add(d.id);
    debts += toMain(L, remainingOf(d), d.currency);
  }
  for (const l of L.lent) {
    const cd = recordDay(l);
    if (asOf < now && cd && cd > asOf) continue;
    activeLentIds.add(l.id);
    let rem = remainingOf(l);
    if (asOf < now && l.writtenOff > 0 && l.writtenOffDate && asOf < l.writtenOffDate) {
      rem += +l.writtenOff || 0;
    }
    lent += toMain(L, rem, l.currency);
  }
  if (asOf < now) {
    for (const t of L.tx) {
      if (!t.date || t.date <= asOf) continue;
      if (txType(t) === "expense" && (t.kind === "debt_payment" || t.cat === SPECIAL_CATEGORIES.debt)) {
        if (!t.debtId || activeDebtIds.has(t.debtId)) {
          const cur = accCur(L, accId(L, t));
          const rate = t.rate > 0 ? t.rate : rateRel(L, cur, L.main);
          const v = txMain(L, t);
          let principal = v;
          if (t.interestAmount != null) principal = Math.max(0, v - (+t.interestAmount || 0) * rate);
          else if (t.principalApplied != null) principal = Math.min(v, (+t.principalApplied || 0) * rate);
          debts += principal;
        }
      }
      if (t.kind === "lent_repayment" && (!t.lentId || activeLentIds.has(t.lentId))) lent += txMain(L, t);
      if (t.kind === "writeoff_recovery" && (!t.lentId || activeLentIds.has(t.lentId))) {
        const lr = L.lent.find((x) => x.id === t.lentId);
        if (!lr || !lr.writtenOffDate || asOf < lr.writtenOffDate) lent += txMain(L, t);
      }
      if (t.kind === "lend" && (!t.lentId || activeLentIds.has(t.lentId))) lent -= txMain(L, t);
    }
  }
  debts = Math.max(0, debts); lent = Math.max(0, lent);
  return { asOf, assets: r2(assets), lent: r2(lent), debts: r2(debts), cardDebt: r2(cardDebt), netWorth: r2(assets + lent - debts - cardDebt) };
}

/* ================================ month totals & budgets ================================ */
export function monthTotals(L, month) {
  const byCat = {}, byGroup = {};
  const mainDec = currencyDecimals(L.main);
  let expenseMinor = 0;
  for (const [cat, minor] of Object.entries((L.expMinor && L.expMinor[month]) || {})) {
    const v = r2(fromMinorInt(minor, mainDec), mainDec);
    byCat[cat] = v;
    expenseMinor += minor;
    const g = groupOfCat(L, cat);
    byGroup[g] = (byGroup[g] || 0) + minor;
  }
  for (const g of Object.keys(byGroup)) byGroup[g] = r2(fromMinorInt(byGroup[g], mainDec), mainDec);
  const expense = r2(fromMinorInt(expenseMinor, mainDec), mainDec);
  const income = L.ix.income[month] || 0;
  const savingsInflow = r2(L.ix.savTransfer[month] || 0);
  const reserveSpend = r2(L.ix.reserveSpend[month] || 0);
  const reserveWithdrawTransfer = r2(L.ix.reserveWithdrawTransfer[month] || 0);
  return {
    month,
    income: r2(income),
    incomeCount: L.ix.incomeCount[month] || 0,
    extraIncome: r2(L.ix.extraIncome[month] || 0),
    expense,
    net: r2(income - expense),
    byCat,
    byGroup,
    repayments: r2(L.ix.nonOp[month] || 0),
    savingsTransfers: savingsInflow,
    savingsInflow,
    reserveSpend,
    reserveWithdrawTransfer,
    netSavingsChange: r2(savingsInflow - reserveSpend - reserveWithdrawTransfer),
    debtPrincipal: r2(L.ix.debtPrincipal[month] || 0),
    debtInterest: r2(L.ix.debtInterest[month] || 0),
    writeoff: r2(L.ix.writeoff[month] || 0),
    writeoffRecovery: r2(L.ix.writeoffRecovery[month] || 0),
    reconciliationNet: r2(L.ix.reconciliationNet[month] || 0),
    migrationNet: r2(L.ix.migrationNet[month] || 0),
    transferFxSpread: r2((L.ix.transferFxSpread && L.ix.transferFxSpread[month]) || 0),
  };
}

export function monthIncome(L, month) {
  if (L.ix.incomeCount[month]) return r2(L.ix.income[month]);
  return !L.cfg.incomeMigrated && L.legacyIncome > 0 ? L.legacyIncome : 0;
}

export function smartSplit(L, month) {
  const inc = monthIncome(L, month), tot = monthTotals(L, month), split = L.settings.split;
  const groups = BUDGET_GROUPS.map((g, i) => {
    const budget = r2((inc * split[i]) / 100);
    const spent = r2((tot.byGroup[g.id] || 0) + (g.id === "debts_savings" ? (tot.savingsTransfers + tot.debtPrincipal) : 0));
    const ratio = budget > 0 ? spent / budget : null;
    return { id: g.id, legacy: g.legacy, color: g.color, pct: split[i], budget, spent, remaining: r2(budget - spent), ratio, status: ratio == null ? "none" : ratio > 1 ? "over" : ratio >= 0.8 ? "warn" : "ok" };
  });
  return { month, mode: BUDGET_MODES.split, income: inc, groups };
}

export function envelopeState(L, month) {
  const keys = Object.keys(L.envelopes).sort();
  let first = keys.length && keys[0] < month ? keys[0] : month;
  if (monthRange(first, month).length > LIMITS.maxEnvelopeMonths) first = addMonths(month, -(LIMITS.maxEnvelopeMonths - 1));
  const cats = new Set(allCategories(L).map((c) => c.key));
  for (const m of Object.values(L.envelopes)) for (const c of Object.keys(m)) cats.add(c);
  for (const m of monthRange(first, month)) for (const c of Object.keys(L.ix.expense[m] || {})) cats.add(c);
  const carry = {}, rollover = L.cfg.rollover !== false;
  let ready = 0, rows = [];
  for (const m of monthRange(first, month)) {
    const asg = L.envelopes[m] || {};
    const mReady = monthIncome(L, m) - sum(Object.values(asg), (x) => +x || 0);
    if (rollover) ready += mReady;
    else if (m === month) ready = mReady;
    const cur = [...cats].map((cat) => {
      const rolloverIn = rollover ? carry[cat] || 0 : 0, assigned = +asg[cat] || 0, spent = (L.ix.expense[m] || {})[cat] || 0;
      const available = rolloverIn + assigned - spent;
      carry[cat] = available;
      return { cat, group: groupOfCat(L, cat), rolloverIn: r2(rolloverIn), assigned: r2(assigned), spent: r2(spent), available: r2(available) };
    });
    if (m === month) rows = cur;
  }
  const totals = { rolloverIn: r2(sum(rows, (r) => r.rolloverIn)), assigned: r2(sum(rows, (r) => r.assigned)), spent: r2(sum(rows, (r) => r.spent)), available: r2(sum(rows, (r) => r.available)) };
  return { month, mode: BUDGET_MODES.envelope, rollover, readyToAssign: r2(ready), rows, totals };
}

export function categoryCapsStatus(L, month) {
  const caps = L.settings.caps || {}, tot = monthTotals(L, month);
  const out = [];
  for (const [cat, capVal] of Object.entries(caps)) {
    const cap = +capVal || 0;
    if (!(cap > 0)) continue;
    const spent = tot.byCat[cat] || 0;
    const ratio = spent / cap;
    out.push({
      cat,
      cap: r2(cap),
      spent: r2(spent),
      remaining: r2(cap - spent),
      pct: r2(ratio * 100),
      status: ratio > 1 ? "over" : ratio >= 0.8 ? "warn" : "ok",
    });
  }
  return out.sort((a, b) => b.pct - a.pct);
}

/* ================================ payday cycle helper ================================ */
export function getCycleRange(L, month, now = todayStr()) {
  const cur = monthOf(now), PD = Math.min(31, Math.max(1, +L.settings.pd || 1));
  if (PD > 1 && month === cur) {
    let start = clampDay(cur, PD), next;
    if (now >= start) next = clampDay(addMonths(cur, 1), PD);
    else { next = start; start = clampDay(addMonths(cur, -1), PD); }
    const endIncl = addDays(next, -1);
    const totalDays = Math.max(1, dayDiff(start, endIncl) + 1);
    const elapsedDays = Math.min(totalDays, Math.max(1, dayDiff(start, now) + 1));
    return { pd: PD, isCycle: true, start, next, endIncl, totalDays, elapsedDays };
  }
  const start = `${month}-01`, endIncl = endOfMonth(month), next = addDays(endIncl, 1);
  const dim = daysInMonth(month);
  const elapsedDays = month === cur ? Math.min(dim, Math.max(1, +now.slice(8, 10))) : (month < cur ? dim : 0);
  return { pd: PD, isCycle: false, start, next, endIncl, totalDays: dim, elapsedDays };
}

/* ================================ recurring bills ================================ */
const ruleAccount = (L, r) => r.account || LEGACY_WALLET_TO_ACCOUNT[r.w || "card"];
export function lastGenerated(r, now) {
  if (r.lastDue) return r.lastDue;
  if (r.last) return clampDay(r.last, r.day || 1);
  if (r.start) return addDays(r.start, -1);
  return (r.freq || "monthly") === "weekly" ? addDays(now, -1) : addDays(`${monthOf(now)}-01`, -1);
}
export function occurrences(rule, after, upTo, max = 400) {
  const out = [], freq = rule.freq || "monthly";
  const lo = rule.start && addDays(rule.start, -1) > after ? addDays(rule.start, -1) : after;
  const hi = rule.end && rule.end < upTo ? rule.end : upTo;
  if (lo >= hi) return out;
  if (freq === "weekly") {
    const wd = rule.weekday ?? (rule.start ? weekday(rule.start) : 1);
    let d = addDays(lo, 1); d = addDays(d, (wd - weekday(d) + 7) % 7);
    for (; d <= hi && out.length < max; d = addDays(d, 7)) out.push(d);
    return out;
  }
  const step = freq === "monthly" ? 1 : freq === "quarterly" ? 3 : 12;
  const anchor = rule.month ?? (rule.start ? +rule.start.slice(5, 7) : 1);
  const day = rule.day ?? (rule.start ? +rule.start.slice(8) : 1);
  for (let m = monthOf(lo); m <= monthOf(hi) && out.length < max; m = addMonths(m, 1)) {
    if ((((+m.slice(5, 7) - anchor) % step) + step) % step !== 0) continue;
    const d = clampDay(m, day);
    if (d > lo && d <= hi) out.push(d);
  }
  return out;
}
const ruleMain = (L, r) => toMain(L, r.amount, accCur(L, ruleAccount(L, r)));

/* ================================ unified debt engine (B6 / T18) ================================ */
const dateAfterMonths = (now, n) => clampDay(addMonths(monthOf(now), n), +now.slice(8, 10));

export function runDebtPayoffSimulation(L, {
  monthlyPayment = L.settings.pay,
  strategy,
  maxMonths = LIMITS.maxDebtMonths,
  now = todayStr(),
  withPoints = false,
  ignoreIncomeCapacity = false,
  planningIncomeOverride = null,
  fixedCutOverride = 0,
} = {}) {
  strategy = strategy || (L.settings.snow ? "snowball" : "listed");
  const ds = (L.debts || [])
    .map((d) => ({
      id: d.id,
      name: d.name,
      bal: toMain(L, remainingOf(d), d.currency),
      apr: Math.max(0, +d.apr || 0),
      min: Math.max(0, toMain(L, +d.minPay || 0, d.currency)),
      free: null,
    }))
    .filter((d) => d.bal > 0.005);

  const totalRemaining = r2(sum(ds, (d) => d.bal));
  const sumMin = r2(sum(ds, (d) => d.min));
  const budget = Math.max(0, +monthlyPayment || 0);
  // B6 / T18: Unified effective monthly pool P = max(budget, sumMin)
  let poolBudget = Math.max(budget, sumMin);
  const base = { strategy, monthlyPayment: r2(poolBudget), totalRemaining };

  if (!ds.length) {
    return { ...base, feasible: true, paidOff: true, months: 0, date: now, interestPaid: 0, totalInterest: 0, schedule: [], points: withPoints ? [] : undefined };
  }
  if (!(poolBudget > 0)) {
    return { ...base, feasible: false, paidOff: false, reason: "NO_PAYMENT", months: null, date: null, interestPaid: 0, totalInterest: null, schedule: [], points: withPoints ? [] : undefined };
  }

  let affordableMonthly = null;
  let cappedToAffordable = false;
  if (!ignoreIncomeCapacity) {
    const curMonth = monthOf(now);
    const planObj = getPlanningIncome(L, curMonth, now);
    const planningInc = planningIncomeOverride != null
      ? Math.max(0, +planningIncomeOverride || 0)
      : (planObj.planningIncome > 0 ? planObj.planningIncome : monthIncome(L, curMonth));
    if (planningInc > 0) {
      const rawFixed = r2(sum((L.fixed || []).filter((r) => !r.paused), (r) => {
        const v = ruleMain(L, r);
        if (r.freq === "weekly") return v * (52 / 12);
        if (r.freq === "quarterly") return v / 3;
        if (r.freq === "yearly") return v / 12;
        return v;
      }));
      const monthlyFixed = Math.max(0, r2(rawFixed - Math.max(0, +fixedCutOverride || 0)));
      const livingFloor = computeMinimumLivingStandard(L).monthlyFloor || 0;
      affordableMonthly = r2(Math.max(0, planningInc - monthlyFixed - livingFloor));
      if (sumMin > affordableMonthly + 0.01 || affordableMonthly <= 0.01) {
        return {
          ...base,
          feasible: false,
          paidOff: false,
          reason: "INSUFFICIENT_INCOME",
          months: null,
          date: null,
          interestPaid: 0,
          totalInterest: null,
          schedule: [],
          affordableMonthly,
          requiredMinimum: sumMin,
          shortfallMonthly: r2(Math.max(0, Math.max(sumMin, poolBudget) - affordableMonthly)),
          points: withPoints ? [] : undefined,
        };
      }
      if (poolBudget > affordableMonthly + 0.01) {
        poolBudget = affordableMonthly;
        base.monthlyPayment = r2(poolBudget);
        cappedToAffordable = true;
      }
    }
  }

  const start = ds.map((d) => ({ id: d.id, name: d.name, remaining: r2(d.bal) }));
  const order = () => {
    const a = ds.filter((d) => d.bal > 0.005);
    if (strategy === "snowball") a.sort((x, y) => x.bal - y.bal || y.apr - x.apr);
    else if (strategy === "avalanche") a.sort((x, y) => y.apr - x.apr || x.bal - y.bal);
    return a;
  };

  const points = withPoints ? [{ monthIndex: 0, date: now, remaining: totalRemaining, paidCum: 0, interestCum: 0, paidOff: [] }] : null;
  let m = 0, interest = 0, paidCum = 0, nonConverging = false;

  while (ds.some((d) => d.bal > 0.005) && m < maxMonths) {
    m++;
    let monthInterest = 0;
    for (const d of ds) {
      if (d.bal > 0.005) {
        const i = (d.bal * d.apr) / 1200;
        d.bal += i;
        interest += i;
        monthInterest += i;
      }
    }
    let left = poolBudget;
    for (const d of ds) {
      if (d.bal > 0.005 && d.min > 0) {
        const pay = Math.min(d.min, d.bal, left);
        d.bal -= pay;
        left -= pay;
        paidCum += pay;
      }
    }
    for (const d of order()) {
      if (left <= 0.005) break;
      const pay = Math.min(left, d.bal);
      d.bal -= pay;
      left -= pay;
      paidCum += pay;
    }
    const paidOff = [];
    for (const d of ds) {
      if (d.bal <= 0.005 && d.free == null) {
        d.bal = 0;
        d.free = m;
        paidOff.push(d.name);
      }
    }
    if (withPoints) {
      points.push({ monthIndex: m, date: dateAfterMonths(now, m), remaining: r2(sum(ds, (d) => d.bal)), paidCum: r2(paidCum), interestCum: r2(interest), paidOff });
    }
    if (m > 12 && monthInterest >= poolBudget * 0.999) {
      nonConverging = true;
      break;
    }
  }

  const feasible = !nonConverging && ds.every((d) => d.free != null);
  const schedule = ds.map((d, i) => ({ ...start[i], payoffMonth: d.free, payoffDate: d.free ? dateAfterMonths(now, d.free) : null }))
    .sort((a, b) => (a.payoffMonth ?? 1e9) - (b.payoffMonth ?? 1e9));

  return {
    ...base,
    ...(affordableMonthly != null ? { affordableMonthly, requiredMinimum: sumMin, cappedToAffordable } : {}),
    feasible,
    paidOff: feasible,
    months: feasible ? m : null,
    date: feasible ? dateAfterMonths(now, m) : null,
    interestPaid: r2(interest),
    totalInterest: feasible ? r2(interest) : (nonConverging ? r2(interest) : null),
    schedule,
    ...(points ? { points } : {}),
    ...(feasible ? {} : { reason: "NEVER_PAID_OFF" }),
  };
}

export function getDebtFreeDate(L, opts = {}) {
  return runDebtPayoffSimulation(L, { ...opts, withPoints: false });
}

export function debtPayoffTrajectory(L, opts = {}) {
  const sim = runDebtPayoffSimulation(L, { ...opts, withPoints: true });
  return sim.feasible ? sim : { ...sim, points: [] };
}

export function estimateMonthlyInterest(d) {
  const rem = remainingOf(d);
  const apr = Math.max(0, +d.apr || 0);
  if (!(rem > 0) || !(apr > 0)) return 0;
  return r2((rem * apr) / 1200);
}

export function dueAlerts(L, now = todayStr(), horizonDays = 3) {
  const out = [];
  for (const d of L.debts) {
    const rem = remainingOf(d);
    if (!(rem > 0) || !isDate(d.due)) continue;
    const diff = dayDiff(now, d.due);
    if (diff <= horizonDays) {
      out.push({
        id: d.id, name: d.name, due: d.due, remaining: r2(rem), currency: d.currency || L.main,
        daysDelta: diff, status: diff < 0 ? "overdue" : diff === 0 ? "today" : diff === 1 ? "tomorrow" : "soon",
      });
    }
  }
  return out.sort((a, b) => a.daysDelta - b.daysDelta);
}

/* ================================ analytics & search ================================ */
const BASIC_LIVING_CATS = new Set(["التقدية", "طرونسبور/مازوط", "صحة"]);

export function safeDailyBudget(L, month, now = todayStr()) {
  const cur = monthOf(now), dim = daysInMonth(month);
  const tot = monthTotals(L, month), inc = monthIncome(L, month);
  const cyc = getCycleRange(L, month, now);
  const planning = getPlanningIncome(L, month, now);
  const lp = getLivingProfile(L);

  const days = cyc.isCycle
    ? Math.max(1, dayDiff(now, cyc.next))
    : (month === cur ? dim - +now.slice(8) + 1 : month > cur ? dim : 0);

  const debtPrincipalOfTx = (t) => {
    const rate = t.rate > 0 ? t.rate : rateRel(L, accCur(L, accId(L, t)), L.main);
    const v = txMain(L, t);
    if (t.interestAmount != null) return Math.max(0, v - (+t.interestAmount || 0) * rate);
    if (t.principalApplied != null) return Math.min(v, (+t.principalApplied || 0) * rate);
    return v;
  };
  const debtInterestOfTx = (t) => {
    const rate = t.rate > 0 ? t.rate : rateRel(L, accCur(L, accId(L, t)), L.main);
    const v = txMain(L, t);
    if (t.interestAmount != null) return Math.min(v, Math.max(0, (+t.interestAmount || 0) * rate));
    if (t.principalApplied != null) return Math.max(0, v - (+t.principalApplied || 0) * rate);
    return 0;
  };

  const isBasicCat = (catKey) => {
    if (!catKey) return false;
    if (BASIC_LIVING_CATS.has(catKey)) return true;
    const cu = (L.custom || []).find((c) => c.key === catKey);
    return Boolean(cu && cu.parentCat && BASIC_LIVING_CATS.has(cu.parentCat));
  };

  const upTo = month === cur ? now : cyc.endIncl;
  const rawCycleInc = cyc.isCycle
    ? (() => {
        const cycleIncTxs = L.tx.filter((t) => classifyTx(L, t).isOperatingIncome && t.date && t.date >= cyc.start && t.date < cyc.next);
        return cycleIncTxs.length ? sum(cycleIncTxs, (t) => txMain(L, t)) : (monthIncome(L, monthOf(cyc.start)) || inc);
      })()
    : inc;

  const baseInc = lp.incomeStability === "irregular" && month >= cur && planning.planningIncome > 0
    ? planning.planningIncome
    : rawCycleInc;

  let cycleFixedSpent = 0;
  let cycleVarSpent = 0;
  let cycleBasicSpent = 0;
  const postedRecExact = new Set();
  const postedRecCount = new Map();

  for (const t of L.tx || []) {
    if (!t.date || t.date < cyc.start || t.date > cyc.endIncl) continue;
    if (isBudgetTx(L, t)) {
      const isRec = Boolean(t.fx || t.recurringId || classifyTx(L, t).kind === "recurring");
      if (t.recurringId) {
        postedRecExact.add(t.id);
        postedRecCount.set(t.recurringId, (postedRecCount.get(t.recurringId) || 0) + 1);
      }
      if (t.date <= upTo) {
        const v = txMain(L, t);
        if (isRec) cycleFixedSpent += v;
        else {
          cycleVarSpent += v;
          if (isBasicCat(t.cat)) cycleBasicSpent += v;
        }
      }
    }
  }
  cycleFixedSpent = r2(cycleFixedSpent);
  cycleVarSpent = r2(cycleVarSpent);
  cycleBasicSpent = r2(cycleBasicSpent);

  const cycleSav = r2(sum((L.tx || []).filter((t) => classifyTx(L, t).isSavingsInflow && t.date && t.date >= cyc.start && t.date <= upTo), (t) => txMain(L, t)));
  const cycleDebtTxs = (L.tx || []).filter((t) => classifyTx(L, t).kind === "debt_payment" && t.date && t.date >= cyc.start && t.date <= upTo);
  const cycleDebtPrincipal = r2(sum(cycleDebtTxs, debtPrincipalOfTx));
  const cycleDebtInterest = r2(sum(cycleDebtTxs, debtInterestOfTx));
  const cycleDebtPaid = r2(cycleDebtPrincipal + cycleDebtInterest);
  const spent = r2(cycleFixedSpent + cycleVarSpent + cycleDebtInterest);

  // Unpaid recurring bills remaining in the current/future cycle [cyc.start, cyc.endIncl]
  let unpaidFixedBills = 0;
  if (month >= cur) {
    const remRecCount = new Map(postedRecCount);
    for (const r of L.fixed || []) {
      if (r.paused) continue;
      const amt = ruleMain(L, r);
      if (!(amt > 0)) continue;
      const occ = occurrences(r, addDays(cyc.start, -1), cyc.endIncl, 60);
      let leftPaid = remRecCount.get(r.id) || 0;
      let unpaidOcc = 0;
      for (const d of occ) {
        if (postedRecExact.has(`rec-${r.id}-${d}`)) {
          if (leftPaid > 0) leftPaid--;
          continue;
        }
        if (leftPaid > 0) {
          leftPaid--;
          continue;
        }
        unpaidOcc++;
      }
      unpaidFixedBills = r2(unpaidFixedBills + unpaidOcc * amt);
    }
  }

  // Remaining unpaid cycle debt obligation
  let unpaidDebtCommit = 0;
  const activeDebts = (L.debts || []).filter((d) => remainingOf(d) > 0.005);
  if (month >= cur && activeDebts.length) {
    const minDebtSum = r2(sum(activeDebts, (d) => toMain(L, +d.minPay || 0, d.currency)));
    const expectedCycleDebt = r2(Math.max(+L.settings.pay || 0, minDebtSum));
    const totalDebtLeftMain = r2(sum(activeDebts, (d) => toMain(L, remainingOf(d), d.currency)));
    unpaidDebtCommit = r2(Math.min(Math.max(0, expectedCycleDebt - cycleDebtPaid), totalDebtLeftMain));
  }

  // Ch. 3 Step 6: Previous cycle deficit carried forward gradually across 3 cycles
  let priorDeficit = 0;
  if (cyc.isCycle) {
    const prevStart = clampDay(addMonths(monthOf(cyc.start), -1), cyc.pd);
    const prevInc = sum((L.tx || []).filter((t) => classifyTx(L, t).isOperatingIncome && t.date && t.date >= prevStart && t.date < cyc.start), (t) => txMain(L, t));
    if (prevInc > 0) {
      const prevBud = sum((L.tx || []).filter((t) => isBudgetTx(L, t) && t.date && t.date >= prevStart && t.date < cyc.start), (t) => txMain(L, t));
      const prevSav = sum((L.tx || []).filter((t) => classifyTx(L, t).isSavingsInflow && t.date && t.date >= prevStart && t.date < cyc.start), (t) => txMain(L, t));
      const prevDebtTxs = (L.tx || []).filter((t) => classifyTx(L, t).kind === "debt_payment" && t.date && t.date >= prevStart && t.date < cyc.start);
      const prevOut = prevBud + prevSav + sum(prevDebtTxs, (t) => debtPrincipalOfTx(t) + debtInterestOfTx(t));
      priorDeficit = Math.max(0, r2(prevOut - prevInc));
    }
  } else {
    const prevM = addMonths(month, -1);
    const prevInc = monthIncome(L, prevM);
    const prevTot = monthTotals(L, prevM);
    if (prevInc > 0) {
      priorDeficit = Math.max(0, r2((prevTot.expense + prevTot.savingsTransfers + prevTot.debtPrincipal) - prevInc));
    }
  }
  const priorDeficitShare = priorDeficit > 0 ? r2(priorDeficit / 3) : 0;
  const priorDeficitApplied = priorDeficitShare > 0
    ? (month === cur || cyc.isCycle ? r2(priorDeficitShare * (cyc.elapsedDays / cyc.totalDays)) : priorDeficitShare)
    : 0;

  // Living floor, cycle commitments reservation, and adequacy calculation
  const living = computeMinimumLivingStandard(L, { cycleDays: cyc.totalDays });
  const cycleFixedTotal = r2(cycleFixedSpent + unpaidFixedBills);
  const cycleDebtTotal = r2(cycleDebtPaid + unpaidDebtCommit);
  const cycleCommitmentsTotal = r2(cycleFixedTotal + cycleDebtTotal);

  const hasIncome = baseInc > 0;
  const afterCommitments = hasIncome ? r2(baseInc - cycleCommitmentsTotal - priorDeficitApplied) : 0;
  const freeSurplus = hasIncome ? r2(afterCommitments - living.cycleFloor) : 0;
  const isStructuralDeficit = hasIncome && afterCommitments < living.cycleFloor;
  const shortfallMonthly = isStructuralDeficit ? r2(living.cycleFloor - afterCommitments) : 0;

  const paySelfPct = Math.max(0, Math.min(50, +(L.settings?.paySelfPct ?? ADVISOR_CONSTANTS.defaultPaySelfPct)));
  const recommendedSavingsTarget = (hasIncome && !isStructuralDeficit && freeSurplus > 0)
    ? r2(Math.min(baseInc * (paySelfPct / 100), freeSurplus * LIVING_STANDARD_DEFAULTS.maxSurplusSaveShare))
    : 0;
  const remainingSavingsReserve = month >= cur ? r2(Math.max(0, recommendedSavingsTarget - cycleSav)) : 0;

  const adequacyNumerator = !hasIncome ? null : (isStructuralDeficit ? afterCommitments : r2(afterCommitments - recommendedSavingsTarget));
  const adequacyRatio = adequacyNumerator != null && living.cycleFloor > 0
    ? r2(Math.max(0, adequacyNumerator) / living.cycleFloor)
    : null;
  const adequacyBand = adequacyRatio == null
    ? "none"
    : adequacyRatio < ADEQUACY_BANDS.tightMin
      ? "deficit"
      : adequacyRatio < ADEQUACY_BANDS.moderateMin
        ? "tight"
        : adequacyRatio < ADEQUACY_BANDS.comfortableMin
          ? "moderate"
          : "comfortable";
  const adequacyStatus = adequacyBand === "none" ? "none" : adequacyBand === "deficit" ? "er" : adequacyBand === "tight" ? "wa" : "ok";

  let remaining;
  if (L.cfg.mode === BUDGET_MODES.envelope) {
    if (cyc.isCycle) {
      const sumEnv = (cm) => sum(Object.values(L.envelopes[cm] || {}), (v) => +v || 0);
      const cycleMonths = monthRange(monthOf(cyc.start), monthOf(cyc.endIncl));
      const curMonthAssigned = sumEnv(month);
      const firstAssigned = cycleMonths.map(sumEnv).find((v) => v > 0) || 0;
      const totalAssignedInCycle = curMonthAssigned > 0 ? curMonthAssigned : firstAssigned;
      const envPool = totalAssignedInCycle > 0 ? totalAssignedInCycle : baseInc;
      remaining = r2(envPool - cycleFixedSpent - cycleVarSpent - cycleDebtInterest - cycleSav - cycleDebtPrincipal - priorDeficitApplied);
    } else {
      remaining = r2(envelopeState(L, month).totals.available - tot.savingsTransfers - tot.debtPrincipal - priorDeficitApplied);
    }
  } else {
    remaining = r2(baseInc - cycleFixedTotal - cycleVarSpent - cycleDebtTotal - cycleSav - remainingSavingsReserve - priorDeficitApplied);
  }

  const perDay = days ? r2(Math.max(remaining, 0) / days) : null;
  const basicRemaining = r2(Math.max(0, living.cycleFloor - cycleBasicSpent));
  const basicPerDay = days && perDay != null && !isStructuralDeficit
    ? r2(Math.min(perDay, basicRemaining / days))
    : 0;
  const freePerDay = days && perDay != null && !isStructuralDeficit
    ? r2(Math.max(0, perDay - basicPerDay))
    : 0;

  return {
    month, days, spent, remaining: r2(remaining), perDay, basicPerDay, freePerDay,
    over: remaining < 0, cycleStart: cyc.start, cycleEnd: cyc.endIncl, cycleNext: cyc.next,
    cycleDays: cyc.totalDays, elapsedDays: cyc.elapsedDays,
    priorDeficit, priorDeficitShare, priorDeficitApplied,
    living, afterCommitments, freeSurplus,
    recommendedSavingsTarget, remainingSavingsReserve,
    unpaidFixedBills, unpaidDebtCommit, cycleCommitmentsTotal,
    isStructuralDeficit, shortfallMonthly,
    adequacyRatio, adequacyBand, adequacyStatus,
    income: r2(baseInc), actualCycleIncome: r2(rawCycleInc),
    planningIncome: planning.planningIncome, isInitialEstimate: planning.isInitialEstimate,
    incomeStability: planning.stability,
  };
}

export function forecast(L, month, now = todayStr()) {
  if (month !== monthOf(now)) return { applicable: false, month };
  const el = +now.slice(8), dim = daysInMonth(month), tot = monthTotals(L, month), inc = monthIncome(L, month);
  const hlLimits = getHealthLimits(L);
  const isEarlyCycle = el <= hlLimits.earlyCycleDays;
  const variable = sum(L.tx.filter((t) => isBudgetTx(L, t) && monthOf(t.date || "") === month && !t.fx && !t.recurringId && t.kind !== "debt_payment"), (t) => txMain(L, t));
  const avg = variable / Math.max(1, el);
  const pending = sum(L.fixed.filter((r) => !r.paused), (r) => occurrences(r, lastGenerated(r, now), endOfMonth(month)).length * ruleMain(L, r));
  const projected = tot.expense + avg * (dim - el) + pending;
  return {
    applicable: true,
    month,
    income: inc,
    spent: tot.expense,
    variableSpent: r2(variable),
    avgDaily: r2(avg),
    pendingBills: r2(pending),
    projected: r2(projected),
    diff: r2(inc - projected),
    isEarlyCycle,
    basis: isEarlyCycle ? "partial" : "projected",
    status: inc <= 0 ? "no_income" : inc - projected >= 0 ? "surplus" : "deficit",
  };
}

const delta = (cur, prev) => ({ cur: r2(cur), prev: r2(prev), diff: r2(cur - prev), pct: prev ? r2(((cur - prev) / Math.abs(prev)) * 100) : null });
export function compareMonths(L, month, prev = addMonths(month, -1), { asOfDay = null } = {}) {
  const a = monthTotals(L, month), b = monthTotals(L, prev);
  const cats = [...new Set([...Object.keys(a.byCat), ...Object.keys(b.byCat)])];
  let samePeriodPrev = b.expense;
  if (asOfDay != null) {
    const cap = p2(Math.min(31, Math.max(1, +asOfDay || 1)));
    samePeriodPrev = r2(sum(L.tx.filter((t) => isBudgetTx(L, t) && monthOf(t.date) === prev && String(t.date).slice(8, 10) <= cap), (t) => txMain(L, t)));
  }
  return {
    month, prev,
    income: delta(monthIncome(L, month), monthIncome(L, prev)),
    expense: delta(a.expense, b.expense),
    samePeriodExpense: delta(a.expense, samePeriodPrev),
    net: delta(a.net, b.net),
    byCat: cats.map((cat) => ({ cat, ...delta(a.byCat[cat] || 0, b.byCat[cat] || 0) })).sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)),
  };
}

export function monthlyStats(L, month, now = todayStr()) {
  const cur = monthOf(now), dim = daysInMonth(month);
  const el = month === cur ? +now.slice(8, 10) : month < cur ? dim : 0;
  const list = L.tx.filter((t) => isBudgetTx(L, t) && monthOf(t.date) === month);
  const total = sum(list, (t) => txMain(L, t));
  let biggest = null;
  const byWeekday = [0, 0, 0, 0, 0, 0, 0];
  for (const t of list) {
    const v = txMain(L, t);
    if (!biggest || v > biggest.mainAmount) biggest = { ...t, mainAmount: r2(v) };
    if (isDate(t.date)) byWeekday[weekday(t.date)] += v;
  }
  const maxWdVal = Math.max(...byWeekday);
  return {
    month, count: list.length, total: r2(total), biggest,
    topWeekday: maxWdVal > 0 ? byWeekday.indexOf(maxWdVal) : -1,
    topWeekdayAmount: r2(maxWdVal),
    dailyAvg: el > 0 ? r2(total / el) : 0,
  };
}

export function weeklyReport(L, asOf = todayStr()) {
  const from = addDays(asOf, -6);
  const txs = L.tx.filter((t) => t.date && t.date >= from && t.date <= asOf);
  let income = 0, expense = 0;
  const byCat = {}, byDay = {};
  for (let i = 0; i < 7; i++) byDay[addDays(from, i)] = 0;
  for (const t of txs) {
    const v = txMain(L, t), cl = classifyTx(L, t);
    if (cl.isOperatingExpense) { expense += v; byCat[t.cat] = (byCat[t.cat] || 0) + v; byDay[t.date] = (byDay[t.date] || 0) + v; }
    else if (cl.isOperatingIncome) income += v;
  }
  for (const k of Object.keys(byCat)) byCat[k] = r2(byCat[k]);
  for (const k of Object.keys(byDay)) byDay[k] = r2(byDay[k]);
  return { from, to: asOf, income: r2(income), expense: r2(expense), net: r2(income - expense), byCat, byDay, count: txs.length };
}

export function searchTransactions(L, { month, query, cat, account, type, fromDate, toDate } = {}) {
  const q = normalizeText(query || "").trim();
  const catNameMap = new Map(allCategories(L).map((c) => [c.key, `${c.key} ${c.ar || ""} ${c.fr || ""} ${c.en || ""}`]));
  return L.tx.filter((t) => {
    if (month && monthOf(t.date) !== month) return false;
    if (fromDate && (!t.date || t.date < fromDate)) return false;
    if (toDate && (!t.date || t.date > toDate)) return false;
    if (cat && t.cat !== cat) return false;
    if (type && txType(t) !== type) return false;
    if (account && accId(L, t) !== account && t.toAccount !== account) return false;
    if (q) {
      const hay = normalizeText(`${catNameMap.get(t.cat) || t.cat || ""} ${t.note || ""} ${t.amount} ${t.date}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function cashFlow(L, fromMonth, toMonth) {
  return monthRange(fromMonth, toMonth).map((m) => {
    const t = monthTotals(L, m);
    const opening = totalBalanceMain(L, { asOf: endOfMonth(addMonths(m, -1)) });
    const closing = totalBalanceMain(L, { asOf: endOfMonth(m) });
    const net = r2(t.income + t.repayments - t.expense);
    const cashNet = r2(L.ix.cashNet[m] || 0);
    const fxRevaluation = r2(closing - opening - cashNet);
    return {
      month: m,
      opening,
      inflow: t.income,
      extraIncome: t.extraIncome,
      repayments: t.repayments,
      outflow: t.expense,
      reserveSpend: t.reserveSpend,
      writeoff: t.writeoff,
      net,
      closing,
      fxRevaluation,
    };
  });
}

export function netWorthSeries(L, fromMonth, toMonth, now = todayStr()) {
  return monthRange(fromMonth, toMonth).map((m) => ({ month: m, ...netWorth(L, { asOf: endOfMonth(m) < now ? endOfMonth(m) : now, now }) }));
}

export const goalProgress = (g) => ({
  saved: +g.saved || 0,
  target: +g.target || 0,
  pct: g.target > 0 ? r2(Math.min(100, ((+g.saved || 0) / g.target) * 100)) : 0,
  remaining: r2(Math.max(0, (+g.target || 0) - (+g.saved || 0))),
});

export function annualSummary(L, year) {
  const y = String(year), mp = {};
  for (const a of (L.archive || [])) {
    if (String(a.month || "").startsWith(y + "-")) {
      const inc = +a.income || 0, spent = +a.spent || 0;
      mp[+a.month.slice(5, 7)] = { month: a.month, spent, income: inc, saved: Math.max(0, r2(inc - spent)), net: r2(inc - spent), archived: true };
    }
  }
  for (let i = 1; i <= 12; i++) {
    if (mp[i]) continue;
    const m = `${y}-${p2(i)}`;
    const t = monthTotals(L, m), inc = monthIncome(L, m);
    if (t.expense > 0 || t.incomeCount > 0) mp[i] = { month: m, spent: t.expense, income: inc, saved: Math.max(0, r2(inc - t.expense)), net: r2(inc - t.expense), archived: false };
  }
  return mp;
}

export function fixedVsFlexible(L, month, now = todayStr()) {
  const inc = monthIncome(L, month);
  let fixedSpent = 0, variableSpent = 0;
  for (const t of L.tx) {
    if (!isBudgetTx(L, t) || monthOf(t.date) !== month) continue;
    const v = txMain(L, t);
    if (t.fx || t.recurringId || t.kind === "recurring") fixedSpent += v;
    else variableSpent += v;
  }
  fixedSpent = r2(fixedSpent);
  variableSpent = r2(variableSpent);
  const totalSpent = r2(fixedSpent + variableSpent);
  const fc = month === monthOf(now) ? forecast(L, month, now) : null;
  const pendingFixed = fc && fc.applicable ? r2(fc.pendingBills || 0) : 0;
  const free = inc > 0 ? r2(Math.max(0, inc - totalSpent)) : 0;
  const denom = Math.max(inc, totalSpent, 1);
  return {
    month, income: r2(inc), fixedSpent, variableSpent, pendingFixed, totalSpent, free,
    fixedPct: r2((fixedSpent / denom) * 100),
    variablePct: r2((variableSpent / denom) * 100),
    freePct: r2((free / denom) * 100),
    overBy: inc > 0 && totalSpent > inc ? r2(totalSpent - inc) : 0,
  };
}

export function weekdaySpendingSeries(L, month) {
  const totals = [0, 0, 0, 0, 0, 0, 0];
  const counts = [0, 0, 0, 0, 0, 0, 0];
  let grandTotal = 0;
  for (const t of L.tx) {
    if (!isBudgetTx(L, t) || monthOf(t.date) !== month || !isDate(t.date)) continue;
    const v = txMain(L, t);
    const wd = weekday(t.date);
    totals[wd] += v;
    counts[wd] += 1;
    grandTotal += v;
  }
  const maxAmt = Math.max(0, ...totals);
  const days = Array.from({ length: 7 }, (_, monIdx) => {
    const jsDay = (monIdx + 1) % 7;
    const amount = r2(totals[jsDay]);
    return {
      monIdx, jsDay, amount, count: counts[jsDay],
      pctOfMax: maxAmt > 0 ? r2((amount / maxAmt) * 100) : 0,
      pctOfTotal: grandTotal > 0 ? r2((amount / grandTotal) * 100) : 0,
      isPeak: maxAmt > 0 && amount === r2(maxAmt),
    };
  });
  const peak = days.find((d) => d.isPeak) || null;
  return { month, total: r2(grandTotal), maxAmount: r2(maxAmt), peak, days };
}

export function monthlyPaceSeries(L, month, now = todayStr()) {
  const cur = monthOf(now), cyc = getCycleRange(L, month, now);
  let budget = monthIncome(L, month);
  if (cyc.isCycle) {
    const cycleIncTxs = L.tx.filter((t) => classifyTx(L, t).isOperatingIncome && t.date && t.date >= cyc.start && t.date < cyc.next);
    budget = cycleIncTxs.length ? r2(sum(cycleIncTxs, (t) => txMain(L, t))) : r2(monthIncome(L, monthOf(cyc.start)) || budget);
  }
  if (!(budget > 0) && L.cfg.mode === BUDGET_MODES.envelope) {
    const env = envelopeState(L, month);
    if (env.totals.assigned > 0) budget = r2(env.totals.assigned);
  }
  const { start, endIncl, totalDays } = cyc;
  const isCurrent = now >= start && now <= endIncl;
  const isFuture = now < start;
  const elapsedDays = isFuture ? 0 : isCurrent ? Math.min(totalDays, Math.max(1, dayDiff(start, now) + 1)) : totalDays;
  const dailyArr = new Array(totalDays).fill(0);
  let varSpentSoFar = 0;
  for (const t of L.tx) {
    if (!isBudgetTx(L, t) || !isDate(t.date) || t.date < start || t.date > endIncl) continue;
    const idx = dayDiff(start, t.date);
    if (idx >= 0 && idx < totalDays) {
      const v = txMain(L, t);
      dailyArr[idx] += v;
      if (isCurrent && t.date <= now && !t.fx && !t.recurringId) varSpentSoFar += v;
    }
  }
  const days = [];
  let cum = 0;
  for (let i = 0; i < totalDays; i++) {
    const d = addDays(start, i);
    const daily = r2(dailyArr[i]);
    cum = r2(cum + daily);
    const ideal = budget > 0 ? r2((budget * (i + 1)) / totalDays) : 0;
    days.push({ day: i + 1, date: d, daily, cum: i < elapsedDays ? cum : null, ideal });
  }
  const actualToDate = elapsedDays > 0 ? (days[elapsedDays - 1].cum ?? 0) : 0;
  let projectedEnd = null;
  if (isCurrent && elapsedDays > 0 && elapsedDays < totalDays) {
    const fc = forecast(L, month, now);
    if (!cyc.isCycle && fc.applicable) projectedEnd = fc.projected;
    else {
      const avgVar = varSpentSoFar / Math.max(1, elapsedDays);
      projectedEnd = r2(actualToDate + avgVar * (totalDays - elapsedDays));
    }
  }
  const idealAtElapsed = elapsedDays > 0 && budget > 0 ? (budget * elapsedDays) / totalDays : 0;
  const warnPct = getHealthLimits(L).paceWarnPct;
  const status = !(budget > 0) ? "none" : actualToDate > budget ? "over" : (elapsedDays > 0 && actualToDate > idealAtElapsed * (1 + warnPct / 100)) ? "warn" : "ok";
  return { month, start, end: endIncl, totalDays, elapsedDays, isCurrent, isFuture, budget: r2(budget), spentToDate: r2(actualToDate), projectedEnd, status, days };
}

export function financialHealthMetrics(L, month, now = todayStr()) {
  const limits = getHealthLimits(L);
  const inc = monthIncome(L, month), tot = monthTotals(L, month), spent = tot.expense;
  const cur = monthOf(now);
  const cyc = getCycleRange(L, month, now);
  const isCurrent = month === cur;
  const isEarlyCycle = isCurrent && cyc.elapsedDays <= limits.earlyCycleDays;
  const basis = isEarlyCycle ? "partial" : (month < cur ? "actual" : "projected");
  const planning = getPlanningIncome(L, month, now);
  const daily = safeDailyBudget(L, month, now);
  const ratioInc = inc > 0 ? inc : (month >= cur ? planning.planningIncome : 0);

  // Operating savings rate: reserve_spend is excluded from operating expense so using Emergency Fund doesn't turn savings negative (T8)
  const effectiveSaved = tot.savingsInflow + tot.debtPrincipal > 0 && spent <= inc
    ? Math.max(r2(inc - spent), r2(tot.savingsInflow + tot.debtPrincipal))
    : r2(inc - spent);
  const savingsRate = inc > 0 ? r2((effectiveSaved / inc) * 100) : null;
  const savingsStatus = savingsRate == null ? "none" : savingsRate >= limits.savingsGood ? "ok" : savingsRate >= limits.savingsWarn ? "wa" : "er";

  const accs = accountsView(L, { asOf: now });
  const cardDebt = r2(sum(accs.filter((a) => typeInfo(a.type).liability && a.balanceMain < 0), (a) => -a.balanceMain));
  const assetOverdraft = r2(sum(accs.filter((a) => !typeInfo(a.type).liability && a.balanceMain < 0), (a) => -a.balanceMain));

  // Ch. 5: Separate dedicated emergency savings vs unrestricted liquid cash vs earmarked goal/seasonal jars; deduct credit card liability & negative asset balances
  const emergencyAccs = accs.filter((a) => a.type === "savings" && a.savingsKind === "emergency" && a.balanceMain > 0);
  const unrestrictedCash = accs.filter((a) => {
    if (typeInfo(a.type).liability || a.balanceMain <= 0) return false;
    if (a.type === "savings" && (a.savingsKind === "goal" || a.savingsKind === "seasonal")) return false;
    return true;
  });
  const operatingCashPos = r2(sum(unrestrictedCash.filter((a) => !(a.type === "savings" && a.savingsKind === "emergency")), (a) => a.balanceMain));
  const unrestrictedPosSum = r2(sum(unrestrictedCash, (a) => a.balanceMain));
  const uncoveredOverdraft = r2(Math.max(0, assetOverdraft - operatingCashPos));
  const emergencyFundAssets = r2(Math.max(0, sum(emergencyAccs, (a) => a.balanceMain) - cardDebt - uncoveredOverdraft));
  const unrestrictedAssets = r2(Math.max(0, unrestrictedPosSum - cardDebt - assetOverdraft));
  const seasonalAssets = r2(sum(accs.filter((a) => a.type === "savings" && a.savingsKind === "seasonal" && a.balanceMain > 0), (a) => a.balanceMain));
  const goalAssets = r2(sum(accs.filter((a) => a.type === "savings" && a.savingsKind === "goal" && a.balanceMain > 0), (a) => a.balanceMain));

  // Use dedicated emergency savings fund if any exists; otherwise fall back to unrestricted non-goal/non-seasonal liquid assets (T9)
  const liquidAssets = emergencyAccs.length > 0 ? emergencyFundAssets : unrestrictedAssets;

  const monthlyFixed = r2(sum((L.fixed || []).filter((r) => !r.paused), (r) => {
    const v = ruleMain(L, r);
    if (r.freq === "weekly") return v * (52 / 12);
    if (r.freq === "quarterly") return v / 3;
    if (r.freq === "yearly") return v / 12;
    return v;
  }));

  const activeDebts = (L.debts || []).filter((d) => remainingOf(d) > 0.005);
  const minDebtSum = r2(sum(activeDebts, (d) => toMain(L, +d.minPay || 0, d.currency)));
  const monthlyDebt = activeDebts.length ? r2(Math.max(+L.settings.pay || 0, minDebtSum)) : 0;

  // Ch. 5 & C7 / T9: NEVER include current partial month in burnBaseline!
  // Compute essential monthly burn only (necessities + debt payments), excluding wants/entertainment.
  const baselineOffsets = month < cur ? [0, -1, -2] : [-1, -2, -3];
  const histMonths = baselineOffsets.map((d) => addMonths(month, d));
  const histEssentialExps = histMonths
    .map((m) => {
      const mt = monthTotals(L, m);
      return r2((mt.byGroup.necessities || 0) + mt.debtInterest + mt.debtPrincipal);
    })
    .filter((v) => v > 0);
  const histAllExps = histMonths.map((m) => monthTotals(L, m).expense).filter((v) => v > 0);
  const fallbackEssential = r2(monthlyFixed + minDebtSum + (daily.living ? daily.living.monthlyFloor : 0));
  const burnBaseline = histEssentialExps.length
    ? r2(sum(histEssentialExps, (x) => x) / histEssentialExps.length)
    : (fallbackEssential > 0 ? fallbackEssential : (histAllExps.length ? r2(sum(histAllExps, (x) => x) / histAllExps.length) : 0));
  const emergencyMonths = burnBaseline > 0 ? r2(liquidAssets / burnBaseline) : null;
  const emergencyStatus = emergencyMonths == null ? "none" : emergencyMonths >= limits.emergencyOkMonths ? "ok" : emergencyMonths >= limits.emergencyMinMonths ? "wa" : "er";

  const debtDtiRatio = ratioInc > 0 ? r2((monthlyDebt / ratioInc) * 100) : null;
  const debtDtiStatus = debtDtiRatio == null ? "none" : debtDtiRatio <= limits.debtDtiGood ? "ok" : debtDtiRatio <= limits.debtDtiWarn ? "wa" : "er";

  const commitmentTotal = r2(monthlyFixed + monthlyDebt);
  const commitmentRatio = ratioInc > 0 ? r2((commitmentTotal / ratioInc) * 100) : null;
  const commitmentStatus = commitmentRatio == null ? "none" : commitmentRatio <= limits.commitGood ? "ok" : commitmentRatio <= limits.commitWarn ? "wa" : "er";

  return {
    month, basis, isEarlyCycle, elapsedDays: cyc.elapsedDays,
    income: r2(inc), planningIncome: planning.planningIncome, isInitialEstimate: planning.isInitialEstimate,
    incomeStability: planning.stability, emergencyTargetMonths: planning.emergencyTargetMonths,
    extraIncome: tot.extraIncome, spent: r2(spent), reserveSpend: tot.reserveSpend,
    savingsRate, savingsStatus,
    liquidAssets, emergencyFundAssets, unrestrictedAssets, seasonalAssets, goalAssets,
    burnBaseline, emergencyMonths, emergencyStatus,
    monthlyFixed, monthlyDebt, debtDtiRatio, debtDtiStatus,
    commitmentTotal, commitmentRatio, commitmentStatus,
    living: daily.living,
    adequacyRatio: daily.adequacyRatio,
    adequacyBand: daily.adequacyBand,
    adequacyStatus: daily.adequacyStatus,
    isStructuralDeficit: daily.isStructuralDeficit,
    shortfallMonthly: daily.shortfallMonthly,
  };
}

/* ================================ Balance Equation & Audit (Ch. 1, 3, 6, Audit 4.7) ================================ */
export function verifyBalanceEquation(L, month, { now = todayStr() } = {}) {
  const prevEnd = endOfMonth(addMonths(month, -1));
  const curEnd = endOfMonth(month) < now ? endOfMonth(month) : now;
  const nwStart = netWorth(L, { asOf: prevEnd, now }).netWorth;
  const nwEnd = netWorth(L, { asOf: curEnd, now }).netWorth;
  const deltaNetWorth = r2(nwEnd - nwStart);

  const tot = monthTotals(L, month);
  const cf = cashFlow(L, month, month)[0];
  const netSavingsChange = tot.netSavingsChange;
  const debtPrincipalPaid = tot.debtPrincipal;
  const fundedDebtIds = new Set((L.tx || []).filter((t) => t.kind === "debt_received" && t.debtId).map((t) => t.debtId));
  let openingDebtAdded = 0;
  for (const d of L.debts || []) {
    const cd = recordDay(d);
    if (cd && cd > prevEnd && cd <= curEnd && !d.receivedInto && !fundedDebtIds.has(d.id)) {
      openingDebtAdded = r2(openingDebtAdded + toMain(L, Math.max(0, (+d.total || 0) - (+d.paidBase || 0)), d.currency));
    }
  }
  const transferFxSpread = tot.transferFxSpread || 0;
  const adjustments = r2((cf.fxRevaluation || 0) + transferFxSpread + tot.reconciliationNet + tot.migrationNet - tot.writeoff + tot.writeoffRecovery - openingDebtAdded);
  const unallocatedCashDelta = r2((tot.income + tot.extraIncome) - tot.expense - tot.savingsInflow + tot.reserveWithdrawTransfer - debtPrincipalPaid);
  const expected = r2(netSavingsChange + debtPrincipalPaid + adjustments + unallocatedCashDelta);
  const discrepancy = r2(deltaNetWorth - expected);

  return {
    month,
    nwStart,
    nwEnd,
    deltaNetWorth,
    netSavingsChange,
    debtPrincipalPaid,
    adjustments,
    openingDebtAdded,
    unallocatedCashDelta,
    fxRevaluation: cf.fxRevaluation,
    transferFxSpread,
    discrepancy,
    balanced: Math.abs(discrepancy) <= 0.05,
  };
}

export function auditLedger(L, { now = todayStr() } = {}) {
  const issues = [];
  // 1. Account balance invariant: sum(balances) === sum(opening) + sum(cash inflows - cash outflows)
  const b = balances(L, { asOf: endOfMonth(monthOf(now)) });
  const balSum = r2(Object.values(b).reduce((s, v) => s + v, 0));
  const openSum = r2(sum(L.accounts, (a) => +a.openingBalance || 0));
  let netFlow = 0;
  for (const t of L.tx) {
    if (!t.date || t.date > endOfMonth(monthOf(now)) || t.kind === "writeoff") continue;
    const ty = txType(t);
    if (ty === "income") netFlow += t.amount;
    else if (ty === "expense") netFlow -= (t.amount + (+t.split || 0));
    else if (ty === "transfer" && t.toAccount) {
      const toAmt = t.toAmount ?? t.amount * rateRel(L, accCur(L, accId(L, t)), accCur(L, t.toAccount));
      netFlow += (toAmt - t.amount);
    }
  }
  if (Math.abs(balSum - r2(openSum + netFlow)) > 0.1) {
    issues.push({ code: "ACCOUNT_BALANCE_INVARIANT", expected: r2(openSum + netFlow), actual: balSum });
  }

  // 2. Balance equation & Σ byCat = expense across active months
  const months = [...new Set(L.tx.map((t) => monthOf(t.date)).filter((m) => /^\d{4}-\d{2}$/.test(m)))].sort();
  for (const m of months.slice(-6)) {
    const tot = monthTotals(L, m);
    const catSum = r2(Object.values(tot.byCat).reduce((s, v) => s + v, 0));
    if (Math.abs(catSum - tot.expense) > 0.01) {
      issues.push({ code: "CAT_SUM_MISMATCH", month: m, catSum, expense: tot.expense });
    }
    const eq = verifyBalanceEquation(L, m, { now });
    if (!eq.balanced) {
      issues.push({ code: "BALANCE_EQUATION_MISMATCH", month: m, discrepancy: eq.discrepancy });
    }
  }

  // 3. Goals without dedicated savings accounts & untyped savings accounts
  for (const g of L.goals || []) {
    if (!g.account || !L.accById.has(g.account)) {
      issues.push({ code: "GOAL_MISSING_ACCOUNT", goalId: g.id, name: g.name });
    }
  }
  for (const a of L.accounts || []) {
    if (a.type === "savings" && !SAVINGS_KINDS.includes(a.savingsKind)) {
      issues.push({ code: "SAVINGS_UNTYPED", accountId: a.id, name: a.name });
    }
  }
  return { ok: issues.length === 0, checkedMonths: months.slice(-6), issues };
}

/* ================================ Goals & Seasonal Fund Planning (Ch. 3, 5, 8) ================================ */
export function getSeasonalPresets(L) {
  const custom = L?.settings?.seasonalItems;
  if (Array.isArray(custom) && custom.length) {
    return custom.map((it) => ({ ...it, annual: r2(+it.annual || 0), monthly: r2((+it.annual || 0) / 12) }));
  }
  const mainCur = (L && L.main) || DEFAULT_MAIN_CURRENCY;
  const madScale = L ? rateRel(L, DEFAULT_MAIN_CURRENCY, mainCur) : 1;
  return SEASONAL_PRESETS.map((it) => {
    const annual = madScale === 1 ? it.annual : roundCurrency(it.annual * madScale, mainCur);
    return { ...it, annual, monthly: r2(annual / 12) };
  });
}

export function seasonalMonthlyTotal(L) {
  if (L?.cfg?.seasonalEnabled === false) return 0;
  const items = getSeasonalPresets(L);
  return r2(sum(items, (x) => +x.annual || 0) / 12);
}

export function analyzeGoalsPlan(L, now = todayStr(), { monthlySavingsBudget } = {}) {
  const curM = monthOf(now);
  const daily = safeDailyBudget(L, curM, now);
  const hl = financialHealthMetrics(L, curM, now);
  const basePool = daily.isStructuralDeficit
    ? 0
    : (daily.income > 0 ? daily.recommendedSavingsTarget : 0);
  const availableBudget = monthlySavingsBudget != null
    ? Math.max(0, +monthlySavingsBudget)
    : Math.max(0, r2(basePool - (L.cfg?.seasonalEnabled === false ? 0 : Math.min(basePool * 0.4, seasonalMonthlyTotal(L) * 0.5))));

  const priRank = { high: 0, medium: 1, low: 2 };
  const goals = (L.goals || []).map((g) => {
    const p = goalProgress(g);
    const done = !!g.done || p.remaining <= 0.01;
    let monthsRemaining = null;
    if (isDate(g.targetDate) && !done) {
      const mDiff = (Number(g.targetDate.slice(0, 4)) - Number(curM.slice(0, 4))) * 12 + (Number(g.targetDate.slice(5, 7)) - Number(curM.slice(5, 7)));
      monthsRemaining = Math.max(1, mDiff);
    }
    const requiredMonthly = (!done && monthsRemaining) ? r2(p.remaining / monthsRemaining) : (!done ? r2(p.remaining / 6) : 0);
    const priority = GOAL_PRIORITIES.includes(g.priority) ? g.priority : "medium";
    return { ...g, ...p, done, priority, monthsRemaining, requiredMonthly };
  });

  // Priority waterfall allocation
  const active = goals.filter((g) => !g.done).sort((a, b) => priRank[a.priority] - priRank[b.priority] || (a.monthsRemaining ?? 999) - (b.monthsRemaining ?? 999));
  let pool = availableBudget;
  const planById = new Map();
  let higherPriorityDelayHint = null;

  for (const g of active) {
    const allocated = r2(Math.min(pool, g.requiredMonthly));
    pool = r2(Math.max(0, pool - allocated));
    const shortfall = r2(Math.max(0, g.requiredMonthly - allocated));
    const actualMonthsNeeded = allocated > 0 ? Math.ceil(g.remaining / allocated) : null;
    const delayMonths = (g.monthsRemaining && actualMonthsNeeded && actualMonthsNeeded > g.monthsRemaining)
      ? actualMonthsNeeded - g.monthsRemaining
      : 0;
    const status = g.done ? "done" : shortfall <= 1 ? "on_track" : "behind";
    const solutions = shortfall > 1 ? {
      increaseMonthlyBy: shortfall,
      delayByMonths: delayMonths > 0 ? delayMonths : (g.monthsRemaining ? Math.max(1, Math.ceil(g.remaining / Math.max(1, allocated || g.requiredMonthly * 0.6)) - g.monthsRemaining) : 2),
      reducedTarget: g.monthsRemaining ? r2(g.saved + allocated * g.monthsRemaining) : r2(g.target * 0.8),
    } : null;
    const delayedBy = (delayMonths > 0 || shortfall > 1) && higherPriorityDelayHint && higherPriorityDelayHint !== g.name
      ? higherPriorityDelayHint
      : null;
    planById.set(g.id, { allocatedMonthly: allocated, shortfall, delayMonths, status, solutions, delayedBy });
    if (allocated > 0 && (g.priority === "high" || !higherPriorityDelayHint)) higherPriorityDelayHint = g.name;
  }

  return goals.map((g) => ({ ...g, ...(planById.get(g.id) || { allocatedMonthly: 0, shortfall: 0, delayMonths: 0, status: g.done ? "done" : "on_track", solutions: null, delayedBy: null }) }));
}

export function computeSalaryDistributionPlan(L, salaryAmount, pct = +L.settings?.paySelfPct || ADVISOR_CONSTANTS.defaultPaySelfPct) {
  const sal = Math.max(0, r2(+salaryAmount || 0));
  const clampedPct = Math.max(5, Math.min(50, +pct || 15));
  const hl = financialHealthMetrics(L, monthOf(todayStr()), todayStr());
  const living = computeMinimumLivingStandard(L);
  const afterCommit = r2(sal - (hl.monthlyFixed || 0) - (hl.monthlyDebt || 0));
  const freeSurp = r2(afterCommit - living.monthlyFloor);
  if (sal > 0 && afterCommit < living.monthlyFloor) {
    return {
      salary: sal, pct: clampedPct, totalSave: 0, lines: [],
      isStructuralDeficit: true, shortfallMonthly: r2(living.monthlyFloor - afterCommit),
    };
  }
  const rawSave = r2((sal * clampedPct) / 100);
  const totalSave = freeSurp > 0 ? r2(Math.min(rawSave, freeSurp * LIVING_STANDARD_DEFAULTS.maxSurplusSaveShare)) : 0;
  const accs = L.accounts.filter((a) => !a.archived && a.type === "savings");
  const emgAcc = accs.find((a) => a.savingsKind === "emergency") || null;
  const seaAcc = accs.find((a) => a.savingsKind === "seasonal") || null;
  const activeGoals = (L.goals || []).filter((g) => !g.done && remainingOf({ total: g.target, paid: g.saved }) > 0.01);
  const topGoal = activeGoals[0] || null;

  const lines = [];
  let left = totalSave;
  if (seaAcc || L.cfg?.seasonalEnabled !== false) {
    const seaFallback = roundCurrency(400 * rateRel(L, DEFAULT_MAIN_CURRENCY, L.main), L.main);
    const seaAmt = r2(Math.min(left * 0.4, seasonalMonthlyTotal(L) || seaFallback));
    if (seaAmt > 0) { lines.push({ kind: "seasonal", accountId: seaAcc?.id || null, label: "صندوق المواسم", amount: seaAmt }); left = r2(left - seaAmt); }
  }
  if (emgAcc || !topGoal) {
    const emgShare = topGoal ? r2(left * 0.55) : left;
    if (emgShare > 0) { lines.push({ kind: "emergency", accountId: emgAcc?.id || null, label: "صندوق الطوارئ", amount: emgShare }); left = r2(left - emgShare); }
  }
  if (topGoal && left > 0) {
    lines.push({ kind: "goal", goalId: topGoal.id, accountId: topGoal.account || null, label: topGoal.name, amount: r2(left) });
  }
  return { salary: sal, pct: clampedPct, totalSave, lines, isStructuralDeficit: false, shortfallMonthly: 0 };
}

export function getCycleSurplusCandidate(L, month, now = todayStr()) {
  const cyc = getCycleRange(L, month, now);
  const daysLeft = dayDiff(now, cyc.endIncl);
  if (daysLeft > 3 || daysLeft < 0) return null;
  const d = safeDailyBudget(L, month, now);
  if (d.isStructuralDeficit) return null;
  const minSurplus = roundCurrency(ADVISOR_CONSTANTS.surplusPromptMin * rateRel(L, DEFAULT_MAIN_CURRENCY, L.main), L.main);
  if (!(d.remaining >= minSurplus)) return null;
  const targetGoal = (L.goals || []).find((g) => !g.done && g.saved < g.target) || null;
  const targetEmg = L.accounts.find((a) => !a.archived && a.type === "savings" && a.savingsKind === "emergency") || null;
  if (!targetGoal && !targetEmg) return null;
  return { remaining: d.remaining, targetGoal, targetEmg, daysLeft };
}

export function transactionsToCsv(L, rows = L.tx, { header = "Date,Type,Category,Amount,Account,Note", translateCat = (c) => c || "", accLabel = (a, fallbackId) => (a && a.name) || fallbackId } = {}) {
  const escCsv = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const sorted = [...rows].sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  const lines = [header, ...sorted.map((x) => [
    x.date || "",
    txType(x),
    escCsv(translateCat(x.cat || "")),
    x.amount,
    escCsv(accLabel(L.accById.get(accId(L, x)), accId(L, x))),
    escCsv(x.note || ""),
  ].join(","))];
  return "\uFEFF" + lines.join("\n");
}

export function overview(L, month, now = todayStr()) {
  const asOfDay = month === monthOf(now) ? +now.slice(8, 10) : null;
  return {
    month, mode: L.cfg.mode, main: L.main, accounts: accountsView(L, { asOf: now }), netWorth: netWorth(L, { asOf: now, now }),
    totals: monthTotals(L, month), income: monthIncome(L, month),
    budget: L.cfg.mode === BUDGET_MODES.envelope ? envelopeState(L, month) : smartSplit(L, month),
    caps: categoryCapsStatus(L, month),
    daily: safeDailyBudget(L, month, now), forecast: forecast(L, month, now), comparison: compareMonths(L, month, addMonths(month, -1), { asOfDay }),
    stats: monthlyStats(L, month, now), debtFree: getDebtFreeDate(L, { now }), dueAlerts: dueAlerts(L, now),
    goals: analyzeGoalsPlan(L, now),
  };
}

/* ================================ I/O: loading (normalized + legacy fallback) ================================ */
const defaultAccounts = (cur) => [
  { id: DEFAULT_ACCOUNT_IDS.cash, name: "Cash", type: "cash", currency: cur, openingBalance: 0, openingBalanceMinor: 0, color: "#0f766e", order: 0 },
  { id: DEFAULT_ACCOUNT_IDS.bank, name: "Bank", type: "bank", currency: cur, openingBalance: 0, openingBalanceMinor: 0, color: "#0ea5e9", order: 1 },
];

async function readNormalizedAccounts() {
  const rows = await readTable("accounts");
  if (rows.length) return rows.sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const legacyAcc = await kvGet("fin.accounts", null);
  if (legacyAcc && legacyAcc.length) {
    await writeBatch({ put: { accounts: legacyAcc } });
    return legacyAcc;
  }
  return [];
}

async function readNormalizedEnvelopes() {
  const rows = await readTable("envelopes");
  if (rows.length) {
    const map = {};
    for (const r of rows) {
      if (!r || !r.month || !r.cat) continue;
      (map[r.month] ||= {})[r.cat] = +r.assigned || 0;
    }
    return map;
  }
  return (await kvGet("fin.envelopes", {})) || {};
}

async function _ensureDefaults() {
  const accs = await readNormalizedAccounts();
  if (accs && accs.length) return accs;
  const settings = await kvGet("settings", {});
  const fresh = defaultAccounts((settings && settings.cur) || DEFAULT_MAIN_CURRENCY);
  await writeBatch({ put: { accounts: fresh } });
  return fresh;
}
export const ensureDefaults = () => withWriteLock(_ensureDefaults);

async function loadCore() {
  const accounts = await _ensureDefaults();
  const [settings, cfg, custom] = await Promise.all([kvGet("settings", {}), kvGet("fin.cfg", {}), kvGet("custom", [])]);
  return buildLedger({ accounts, settings, cfg, custom });
}

async function _loadLedger(ensureFn = _ensureDefaults) {
  const accounts = await ensureFn();
  const [tx, debts, lent, fixed, goals, wd, archive, settings, cfg, envelopes, custom, legacyIncome] = await Promise.all([
    readTable("expenses"), readTable("debts"), readTable("lent"), readTable("fixed"), readTable("goals"), readTable("withdrawals"),
    readArchive(),
    kvGet("settings", {}), kvGet("fin.cfg", {}), readNormalizedEnvelopes(), kvGet("custom", []), kvGet("income", 0),
  ]);
  return buildLedger({ tx, debts, lent, fixed, goals, wd, accounts, settings, cfg, envelopes, custom, legacyIncome, archive });
}
export const loadLedger = () => _loadLedger(ensureDefaults);
export const getOverview = async (month = monthOf(todayStr()), now = todayStr()) => overview(await loadLedger(), month, now);
const defaultSpendAccount = (L) => {
  const pref = LEGACY_WALLET_TO_ACCOUNT[L.settings.lw];
  return (L.accById.get(pref) && pref) || (L.accounts.find((a) => !a.archived) || {}).id;
};

/* ---------- helper: refresh archived month if touched (A6) ---------- */
async function syncArchiveIfClosed(months) {
  const arch = await readArchive();
  const closed = new Set(arch.map((a) => a.month));
  const touched = [...new Set(months.filter((m) => closed.has(m)))];
  for (const m of touched) await _closeMonth(m);
}

/* ================================ I/O: accounts ================================ */
async function _addAccount({ id, name, type = "bank", currency, openingBalance = 0, color, creditLimit, savingsKind } = {}) {
  const core = await loadCore();
  if (!name || !String(name).trim()) throw new FinanceError("BAD_NAME");
  if (!ACCOUNT_TYPES.some((a) => a.id === type)) throw new FinanceError("BAD_ACCOUNT_TYPE");
  const cur = currency || core.main;
  const dec = currencyDecimals(cur);
  const openMin = toMinorInt(+openingBalance || 0, dec);
  const accIdUse = (typeof id === "string" && id && !core.accById.has(id)) ? id : uid();
  const resolvedKind = type === "savings" ? (SAVINGS_KINDS.includes(savingsKind) ? savingsKind : "general") : undefined;
  const acc = {
    id: accIdUse,
    name: String(name).trim(),
    type,
    ...(resolvedKind ? { savingsKind: resolvedKind } : {}),
    currency: cur,
    openingBalance: fromMinorInt(openMin, dec),
    openingBalanceMinor: openMin,
    color: color || typeInfo(type).color,
    order: core.accounts.length,
    ...(creditLimit > 0 ? { creditLimit: roundCurrency(+creditLimit, cur), creditLimitMinor: toMinorInt(+creditLimit, dec) } : {}),
  };
  await writeBatch({ put: { accounts: [acc] } });
  return acc;
}
async function _updateAccount(id, patch) {
  const core = await loadCore(), acc = core.accById.get(id);
  if (!acc) throw new FinanceError("NO_ACCOUNT");
  if (patch.currency && patch.currency !== acc.currency && (await readTable("expenses")).some((t) => accId(core, t) === id || t.toAccount === id)) throw new FinanceError("CURRENCY_LOCKED");
  if (patch.type && !ACCOUNT_TYPES.some((a) => a.id === patch.type)) throw new FinanceError("BAD_ACCOUNT_TYPE");
  if (patch.savingsKind && !SAVINGS_KINDS.includes(patch.savingsKind)) throw new FinanceError("BAD_SAVINGS_KIND");
  const next = { ...acc, ...patch, id };
  if (patch.openingBalance != null) {
    const dec = currencyDecimals(next.currency || core.main);
    next.openingBalanceMinor = toMinorInt(+next.openingBalance || 0, dec);
    next.openingBalance = fromMinorInt(next.openingBalanceMinor, dec);
  }
  await writeBatch({ put: { accounts: [next] } });
  return next;
}
export const archiveAccount = (id, archived = true) => updateAccount(id, { archived });

/** C6 / T5: Reconcile by creating an explicit dated non-operating adjustment tx instead of mutating openingBalance. */
async function _reconcileAccount(id, actualBalance, { asOf = todayStr(), note = "تسوية رصيد" } = {}) {
  if (!isDate(asOf)) throw new FinanceError("BAD_DATE");
  const L = await _loadLedger(), acc = L.accById.get(id);
  if (!acc) throw new FinanceError("NO_ACCOUNT");
  const curBal = balances(L, { asOf })[id] ?? 0;
  const diff = roundCurrency(+actualBalance - curBal, acc.currency || L.main);
  if (Math.abs(diff) <= 0.0001) return null;
  const tx = normTx(L, {
    type: diff > 0 ? TX_TYPES.income : TX_TYPES.expense,
    nonOperating: true,
    amount: Math.abs(diff),
    cat: "reconcile",
    kind: "reconciliation",
    account: id,
    date: asOf,
    note,
  });
  await writeBatch({ put: { expenses: [tx] } });
  return tx;
}

/* ================================ I/O: transactions ================================ */
function normTx(L, t) {
  const type = t.type || TX_TYPES.expense;
  if (!Object.values(TX_TYPES).includes(type)) throw new FinanceError("BAD_TYPE");
  const amount = +t.amount;
  if (!Number.isFinite(amount) || amount <= 0) throw new FinanceError("BAD_AMOUNT");
  const date = t.date || todayStr();
  if (!isDate(date)) throw new FinanceError("BAD_DATE");
  const account = t.account || LEGACY_WALLET_TO_ACCOUNT[t.w] || defaultSpendAccount(L);
  if (!L.accById.has(account)) throw new FinanceError("NO_ACCOUNT");
  const cur = accCur(L, account);
  const dec = currencyDecimals(cur);
  const amtMin = toMinorInt(amount, dec);
  const out = { ...t, id: t.id || uid(), type, amount: fromMinorInt(amtMin, dec), amountMinor: amtMin, date, account };
  if (out.split != null && +out.split > 0) {
    const sMin = toMinorInt(+out.split, dec);
    out.splitMinor = sMin;
    out.split = fromMinorInt(sMin, dec);
  }
  if (out.interestAmount != null) out.interestMinor = toMinorInt(+out.interestAmount, dec);
  if (out.principalApplied != null) out.principalMinor = toMinorInt(+out.principalApplied, dec);
  if (type === "expense" || type === "income") {
    if (type === "expense" && !out.cat) out.cat = DEFAULT_CATEGORIES[0].key;
    if (cur !== L.main && !(out.rate > 0)) out.rate = rateRel(L, cur, L.main);
    if (type === "expense" && !out.kind && isSavingsAcc(L, account)) out.kind = "reserve_spend";
  } else {
    if (!out.toAccount || out.toAccount === account || !L.accById.has(out.toAccount)) throw new FinanceError("BAD_TRANSFER");
    const toCur = accCur(L, out.toAccount);
    const toDec = currencyDecimals(toCur);
    const rawTo = out.toAmount > 0 ? +out.toAmount : amount * rateRel(L, cur, toCur);
    const toMin = toMinorInt(rawTo, toDec);
    out.toAmountMinor = toMin;
    out.toAmount = fromMinorInt(toMin, toDec);
    if (cur !== L.main && !(out.rate > 0)) out.rate = rateRel(L, cur, L.main);
  }
  return out;
}

async function _addTransaction(t) {
  const n = normTx(await loadCore(), t);
  await writeBatch({ put: { expenses: [n] } });
  await syncArchiveIfClosed([monthOf(n.date)]);
  return n;
}
export const addIncome = (t) => addTransaction({ ...t, type: TX_TYPES.income });
export const addTransfer = ({ from, to, ...rest }) => addTransaction({ ...rest, type: TX_TYPES.transfer, account: from, toAccount: to });

async function _addTransactionWithReceipt(t, { receiptBytes, mime = "image/jpeg", owner = "local" } = {}) {
  const n = normTx(await loadCore(), t);
  if (receiptBytes) await attachReceipt(n, receiptBytes, { mime, owner });
  await writeBatch({ put: { expenses: [n] } });
  await syncArchiveIfClosed([monthOf(n.date)]);
  return n;
}

async function _importCsvBatch(rawRows) {
  if (!Array.isArray(rawRows) || !rawRows.length) return { count: 0 };
  const core = await loadCore();
  const normalized = rawRows.map((r, i) => {
    try { return normTx(core, r); }
    catch (e) { throw new FinanceError(e.code || "CSV_ROW_ERROR", { row: i + 1, cause: e }); }
  });
  await writeBatch({ put: { expenses: normalized } });
  await syncArchiveIfClosed(normalized.map((r) => monthOf(r.date)));
  return { count: normalized.length };
}

async function _splitExpense({ amount, cat, account, date = todayStr(), personName = "", note = "", opId, receiptBytes, mime = "image/jpeg", owner = "local" } = {}) {
  const L = await loadCore();
  const total = +amount;
  if (!Number.isFinite(total) || total <= 0) throw new FinanceError("BAD_AMOUNT");
  const acc = account || defaultSpendAccount(L), cur = accCur(L, acc);
  const my = roundCurrency(total / 2, cur), ot = roundCurrency(total - my, cur);
  const useOpId = opId || newOpId();
  const existing = (await readTable("expenses", { includeDeleted: true })).find((x) => x.id === opTxId(useOpId));
  if (existing) {
    const lent = (await readTable("lent")).find((l) => l.id === existing.splitLentId);
    return { tx: existing, lent, duplicate: true };
  }
  const nm = String(personName || "").trim() || "شخص آخر";
  const lentId = `lent-split-${useOpId}`;
  const lentRec = { id: lentId, name: nm, total: r2(toMain(L, ot, cur)), paid: 0, paidBase: 0, note: note || `${cat || ""} · ${total}`, due: "", date, createdAt: Date.now() };
  const tx = normTx(L, {
    id: opTxId(useOpId), type: "expense", amount: my, split: ot, splitLentId: lentId,
    cat: cat || DEFAULT_CATEGORIES[0].key, account: acc, date,
    note: note ? `${nm} · ${note}` : nm,
  });
  if (receiptBytes) await attachReceipt(tx, receiptBytes, { mime, owner });
  await writeBatch({ put: { expenses: [tx], lent: [lentRec] } });
  await syncArchiveIfClosed([monthOf(date)]);
  return { tx, lent: lentRec };
}

async function _updateTransaction(id, patch) {
  const core = await loadCore(), rows = await readTable("expenses"), old = rows.find((t) => t.id === id);
  if (!old) throw new FinanceError("NOT_FOUND");
  const isLinked = !!(old.debtId || old.lentId || old.goalId || old.splitLentId);
  if (isLinked) {
    if (patch.amount != null && +patch.amount !== old.amount) throw new FinanceError("LINKED_TX_AMOUNT");
    // Audit 4.4: disallow mutating type/kind/cat of linked records
    const safePatch = {};
    for (const k of ["date", "note", "account", "rate"]) {
      if (k in patch) safePatch[k] = patch[k];
    }
    patch = safePatch;
  }

  const merged = { ...old, ...patch, id };
  const accountChanged = patch.account != null && patch.account !== old.account;
  const toAccountChanged = patch.toAccount != null && patch.toAccount !== old.toAccount;

  // A5: Preserve historical FX rate/toAmount ratio when editing transfer amount unless currency changed or rate explicitly provided
  if (merged.type === "transfer" && patch.toAmount == null && !accountChanged && !toAccountChanged) {
    if (patch.amount != null && old.amount > 0 && old.toAmount > 0 && !patch.rate) {
      merged.toAmount = roundCurrency((+patch.amount) * (old.toAmount / old.amount), accCur(core, merged.toAccount));
    } else if (accountChanged || toAccountChanged) {
      delete merged.toAmount;
    }
  } else if (merged.type === "transfer" && patch.toAmount == null && (accountChanged || toAccountChanged)) {
    delete merged.toAmount;
  }

  if (accountChanged && patch.rate == null) delete merged.rate;
  const n = normTx(core, merged);

  const put = { expenses: [n] };
  if (accountChanged && (old.debtId || old.lentId || old.goalId)) {
    const [debts, lent, goals] = await Promise.all([readTable("debts"), readTable("lent"), readTable("goals")]);
    const oldCur = accCur(core, accId(core, old)), newCur = accCur(core, accId(core, n));
    if (oldCur !== newCur || patch.rate != null) {
      delete n.applied;
      const before = buildLedger({ tx: rows, debts, lent, goals, accounts: core.accounts, settings: core.settings, cfg: core.cfg });
      if (old.debtId) {
        const d = before.debts.find((x) => x.id === old.debtId);
        if (d) n.applied = r2(txMain(before, n) * rateRel(before, before.main, d.currency || before.main));
      } else if (old.lentId || old.goalId) {
        n.applied = r2(txMain(before, n));
      }
      const nextRows = rows.map((t) => (t.id === id ? n : t));
      const after = buildLedger({ tx: nextRows, debts: before.debts, lent: before.lent, goals: before.goals, accounts: core.accounts, settings: core.settings, cfg: core.cfg });
      if (old.debtId) { const d = after.debts.find((x) => x.id === old.debtId); if (d) put.debts = [d]; }
      if (old.lentId && old.kind === "lent_repayment") { const l = after.lent.find((x) => x.id === old.lentId); if (l) put.lent = [l]; }
      if (old.goalId) { const g = after.goals.find((x) => x.id === old.goalId); if (g) put.goals = [g]; }
    }
  }
  await writeBatch({ put });
  await syncArchiveIfClosed([monthOf(old.date), monthOf(n.date)]);
  return n;
}

async function _deleteTransaction(id) {
  const core = await loadCore(), rows = await readTable("expenses"), old = rows.find((t) => t.id === id);
  if (!old) return false;
  const [debts, lent, goals] = await Promise.all([readTable("debts"), readTable("lent"), readTable("goals")]);
  const mk = (tx, d, l, g) => buildLedger({ tx, debts: d, lent: l, goals: g, accounts: core.accounts, settings: core.settings, cfg: core.cfg });
  const full = mk(rows, debts, lent, goals);
  const after = mk(rows.filter((t) => t.id !== id), full.debts, full.lent, full.goals);
  const put = {}, remove = { expenses: [id], ...(old.receiptRef ? { receipts: [old.receiptRef] } : {}) };
  if (old.debtId) { const d = after.debts.find((x) => x.id === old.debtId); if (d) put.debts = [d]; }
  if (old.lentId && old.kind === "lent_repayment") { const d = after.lent.find((x) => x.id === old.lentId); if (d) put.lent = [d]; }
  if (old.lentId && old.kind === "lend") {
    const hasRepayments = rows.some((t) => t.id !== id && t.lentId === old.lentId);
    if (hasRepayments) throw new FinanceError("LENT_HAS_REPAYMENTS");
    remove.lent = [old.lentId];
  }
  if (old.splitLentId) {
    const hasRepayments = rows.some((t) => t.id !== id && t.lentId === old.splitLentId);
    if (hasRepayments) throw new FinanceError("LENT_HAS_REPAYMENTS");
    remove.lent = [...(remove.lent || []), old.splitLentId];
  }
  if (old.goalId) { const g = after.goals.find((x) => x.id === old.goalId); if (g) put.goals = [g]; }
  await writeBatch({ put, remove });
  await syncArchiveIfClosed([monthOf(old.date)]);
  return true;
}

/* ---------- variable income & carry-forward (C3, A8, T11) ---------- */
async function _ensureCarryForward({ toMonth = monthOf(todayStr()) } = {}) {
  // C3 / T11: includeDeleted: true so deleted occurrences are never regenerated even locally
  const rows = await readTable("expenses", { includeDeleted: true });
  const ids = new Set(rows.map((t) => t.id));
  const series = new Map();
  const byId = new Map(rows.map((t) => [t.id, t]));
  const st = await kvGet("settings", {});

  // Deleted carry-forward guard: track tombstoned or manually suppressed carry series IDs in KV too
  // (when sync is disabled, deleteTransaction hard-deletes rows, so record deleted `inc-<base>-<m>` IDs in KV `fin.deletedCarryIds`!).
  const delCarry = new Set((await kvGet("fin.deletedCarryIds", [])) || []);

  for (const t of rows) {
    if (t.deletedAt) continue;
    if (txType(t) !== "income" || !t.carry) continue;
    const base = t.carryOf || t.id, cur = series.get(base);
    if (!cur || t.date > cur.date) series.set(base, t);
  }
  const created = [];
  for (const [base, last] of series) {
    // Prevent duplicate with autoSalary if enabled
    if (st && st.autoSalary && last.kind === "auto_salary") continue;
    // A8: preserve original anchor day from base record (avoid feb-28 drift!)
    const orig = byId.get(base) || last;
    const anchorDay = orig.carryDay || +(orig.date || last.date).slice(8);
    for (let m = addMonths(monthOf(last.date), 1); m <= toMonth; m = addMonths(m, 1)) {
      const id = `inc-${base}-${m}`;
      if (ids.has(id) || delCarry.has(id)) continue;
      const date = clampDay(m, anchorDay);
      created.push({ ...last, id, carry: true, carryOf: base, carryDay: anchorDay, date });
    }
  }
  if (created.length) await writeBatch({ put: { expenses: created } });
  return created;
}

// Intercept deletes of carry-forward rows to record them in fin.deletedCarryIds when sync is off (ensuring T11 passes with or without sync tombstones)
const _origDeleteTransaction = _deleteTransaction;
async function _deleteTransactionTracked(id) {
  const ok = await _origDeleteTransaction(id);
  if (ok && (String(id).startsWith("inc-") || String(id).startsWith("sal-"))) {
    const prev = (await kvGet("fin.deletedCarryIds", [])) || [];
    if (!prev.includes(id)) {
      await writeBatch({ kv: { "fin.deletedCarryIds": [...prev.slice(-400), id] } });
    }
  }
  return ok;
}

async function _stopCarryForward(txId) {
  const rows = await readTable("expenses"), t = rows.find((x) => x.id === txId);
  if (!t) throw new FinanceError("NOT_FOUND");
  const base = t.carryOf || t.id, series = rows.filter((x) => x.carry && (x.id === base || x.carryOf === base)).map((x) => ({ ...x, carry: false }));
  await writeBatch({ put: { expenses: series } });
  return series.length;
}
async function _migrateLegacyIncome({ now = todayStr(), account } = {}) {
  const L = await _loadLedger();
  if (L.cfg.incomeMigrated || !(L.legacyIncome > 0)) return { created: 0 };
  const acc = account || DEFAULT_ACCOUNT_IDS.bank, cur = monthOf(now), arch = Object.fromEntries((await readArchive()).map((a) => [a.month, a.income]));
  const first = [...L.tx.map((t) => monthOf(t.date || cur)), ...Object.keys(arch), cur].sort()[0];
  const day = Math.min(31, Math.max(1, +L.settings.pd || 1)), put = [];
  for (const m of monthRange(first, cur)) {
    if (L.ix.incomeCount[m]) continue;
    const amount = m < cur && arch[m] != null ? +arch[m] : L.legacyIncome;
    if (amount > 0) put.push({ id: `inc-legacy-${m}`, type: "income", amount, date: clampDay(m, day), account: acc, note: "v11.1", carry: m === cur });
  }
  await writeBatch({ put: { expenses: put }, kv: { "fin.cfg": { ...L.cfg, incomeMigrated: true } } });
  return { created: put.length };
}
async function _importLegacyWithdrawals() {
  const L = await _loadLedger(), have = new Set(L.tx.map((t) => t.id));
  const put = L.wd.filter((w) => !have.has("wd-" + w.id)).map((w) => ({ id: "wd-" + w.id, type: "transfer", amount: +w.amount, date: w.date, account: DEFAULT_ACCOUNT_IDS.bank, toAccount: DEFAULT_ACCOUNT_IDS.cash, toAmount: +w.amount, note: "v11.1" }));
  if (put.length) await writeBatch({ put: { expenses: put } });
  return { created: put.length };
}

/* ================================ I/O: config, settings, archives & envelopes ================================ */
const writeCfg = async (patch) => { const c = await kvGet("fin.cfg", {}); await writeBatch({ kv: { "fin.cfg": { ...c, ...patch } } }); };
const _setBudgetMode = (mode) => { if (!Object.values(BUDGET_MODES).includes(mode)) throw new FinanceError("BAD_MODE"); return writeCfg({ mode }); };
const _setRollover = (on) => writeCfg({ rollover: !!on });
const _setSeasonalEnabled = (on) => writeCfg({ seasonalEnabled: !!on });
async function _setRates(partial) {
  const c = await kvGet("fin.cfg", {}), rates = { ...(c.rates || {}) };
  for (const [k, v] of Object.entries(partial)) { if (!(+v > 0)) throw new FinanceError("BAD_RATE", { code: k }); rates[k] = +v; }
  await writeBatch({ kv: { "fin.cfg": { ...c, rates, ratesUpdatedAt: Date.now() } } });
  return rates;
}

async function _assignEnvelope(month, cat, amount, { add = false } = {}) {
  const v = +amount;
  if (!Number.isFinite(v) || (!add && v < 0)) throw new FinanceError("BAD_AMOUNT");
  const id = envelopeRowId(month, cat);
  const existing = (await readTable("envelopes")).find((r) => r.id === id);
  const curVal = existing ? +existing.assigned || 0 : ((await kvGet("fin.envelopes", {}))[month] || {})[cat] || 0;
  const nextVal = r2((add ? curVal : 0) + v);
  await writeBatch({ put: { envelopes: [{ id, month, cat, assigned: nextVal }] } });
  return nextVal;
}

async function _assignEnvelopesBulk(month, entries) {
  if (!entries || typeof entries !== "object") return 0;
  const rows = [];
  for (const [cat, raw] of Object.entries(entries)) {
    const v = +raw;
    if (!cat || !Number.isFinite(v) || v < 0) throw new FinanceError("BAD_AMOUNT");
    rows.push({ id: envelopeRowId(month, cat), month, cat, assigned: r2(v) });
  }
  if (!rows.length) return 0;
  await writeBatch({ put: { envelopes: rows } });
  return rows.length;
}

async function _moveEnvelope(month, fromCat, toCat, amount) {
  const v = +amount;
  if (!(v > 0) || fromCat === toCat) throw new FinanceError("BAD_AMOUNT");
  const L = await _loadLedger(), from = envelopeState(L, month).rows.find((r) => r.cat === fromCat);
  if (!from || from.available + 1e-9 < v) throw new FinanceError("INSUFFICIENT_ENVELOPE", { available: from ? from.available : 0 });
  const m = L.envelopes[month] || {};
  const fromAmt = r2((+m[fromCat] || 0) - v), toAmt = r2((+m[toCat] || 0) + v);
  await writeBatch({
    put: {
      envelopes: [
        { id: envelopeRowId(month, fromCat), month, cat: fromCat, assigned: fromAmt },
        { id: envelopeRowId(month, toCat), month, cat: toCat, assigned: toAmt },
      ],
    },
  });
}

async function _updateSettings(patch) {
  const cur = await kvGet("settings", {});
  const next = { ...cur, ...patch };
  if (next.split) {
    const sp = next.split.map((n) => +n || 0);
    if (sp.length !== 3 || sp.some((x) => x < 0) || sp.reduce((a, b) => a + b, 0) !== 100) throw new FinanceError("BAD_SPLIT");
    next.split = sp;
  }
  if (next.pd != null) next.pd = Math.min(31, Math.max(1, Math.floor(+next.pd) || 1));
  if (next.autoSalary != null) next.autoSalary = !!next.autoSalary;
  if (next.autoSalaryAmt != null) next.autoSalaryAmt = Math.max(0, r2(+next.autoSalaryAmt || 0));
  if (next.paySelfPct != null) next.paySelfPct = Math.min(50, Math.max(0, r2(+next.paySelfPct || 0)));
  if (patch.livingProfile && typeof patch.livingProfile === "object") {
    const raw = { ...(cur.livingProfile || {}), ...patch.livingProfile };
    next.livingProfile = {
      ...LIVING_PROFILE_DEFAULTS,
      ...raw,
      adults: Math.max(1, Math.min(20, Math.floor(+raw.adults || LIVING_PROFILE_DEFAULTS.adults))),
      children: Math.max(0, Math.min(20, Math.floor(+raw.children ?? LIVING_PROFILE_DEFAULTS.children))),
      cityTier: CITY_TIERS.includes(raw.cityTier) ? raw.cityTier : LIVING_PROFILE_DEFAULTS.cityTier,
      housingType: HOUSING_TYPES.includes(raw.housingType) ? raw.housingType : LIVING_PROFILE_DEFAULTS.housingType,
      transportType: TRANSPORT_TYPES.includes(raw.transportType) ? raw.transportType : LIVING_PROFILE_DEFAULTS.transportType,
      incomeStability: INCOME_STABILITY_TYPES.includes(raw.incomeStability) ? raw.incomeStability : LIVING_PROFILE_DEFAULTS.incomeStability,
      weakestIncomeFallback: Math.max(0, r2(+raw.weakestIncomeFallback || 0)),
      ramadanBoost: !!raw.ramadanBoost,
      customDailyFood: raw.customDailyFood != null && raw.customDailyFood !== "" && +raw.customDailyFood >= 0 ? r2(+raw.customDailyFood) : null,
      customDailyTransport: raw.customDailyTransport != null && raw.customDailyTransport !== "" && +raw.customDailyTransport >= 0 ? r2(+raw.customDailyTransport) : null,
      customDailyHealth: raw.customDailyHealth != null && raw.customDailyHealth !== "" && +raw.customDailyHealth >= 0 ? r2(+raw.customDailyHealth) : null,
      configured: raw.configured !== undefined ? !!raw.configured : true,
    };
  }
  if (!next.cur) next.cur = DEFAULT_MAIN_CURRENCY;
  await writeBatch({ kv: { settings: next } });
  return next;
}

async function _setCategoryCap(cat, amount) {
  const v = +amount || 0;
  if (v < 0) throw new FinanceError("BAD_AMOUNT");
  const cur = await kvGet("settings", {});
  const caps = { ...(cur.caps || {}) };
  if (v > 0) caps[cat] = r2(v); else delete caps[cat];
  await writeBatch({ kv: { settings: { ...cur, caps } } });
  return caps;
}

async function _setLegacyIncome(amount) {
  const v = Math.max(0, +amount || 0);
  await writeBatch({ kv: { income: r2(v) } });
  return r2(v);
}

async function _syncSalaryToAccount({ amount, accountId, payday, date, note = "راتب شهري", now = todayStr() } = {}) {
  const L = await _loadLedger();
  const st = L.settings || {};
  const amt = r2(Math.max(0, +amount || 0));
  const curM = monthOf(now);
  const salId = `sal-${curM}`;
  const delCarry = new Set((await kvGet("fin.deletedCarryIds", [])) || []);
  delCarry.delete(salId);

  if (!(amt > 0)) {
    const existing = L.tx.find((t) => t.id === salId);
    if (existing) await _origDeleteTransaction(salId);
    await writeBatch({ kv: { income: 0, "fin.deletedCarryIds": [...delCarry] } });
    return { cleared: true, amount: 0 };
  }

  const candidateAcc = accountId || st.autoSalaryAcc || DEFAULT_ACCOUNT_IDS.bank;
  const targetAcc = (candidateAcc && L.accById.has(candidateAcc) && !L.accById.get(candidateAcc).archived)
    ? candidateAcc
    : (L.accById.has(DEFAULT_ACCOUNT_IDS.bank) && !L.accById.get(DEFAULT_ACCOUNT_IDS.bank).archived
      ? DEFAULT_ACCOUNT_IDS.bank
      : defaultSpendAccount(L));
  if (!targetAcc || !L.accById.has(targetAcc)) throw new FinanceError("NO_ACCOUNT");

  const pd = Math.min(31, Math.max(1, Math.floor(+(payday ?? st.pd) || 1)));
  const due = clampDay(curM, pd);
  const txDate = date && isDate(date) ? date : (due <= now ? due : now);
  const existing = L.tx.find((t) => t.id === salId);
  const tx = normTx(L, {
    ...(existing ? { id: existing.id } : { id: salId }),
    type: TX_TYPES.income,
    amount: amt,
    account: targetAcc,
    date: txDate,
    note: note || (existing && existing.note) || "راتب شهري",
    auto: true,
    kind: "auto_salary",
  });

  const nextSettings = st.autoSalary
    ? { ...st, autoSalaryAmt: amt, autoSalaryAcc: targetAcc, autoSalaryLast: curM }
    : null;

  await writeBatch({
    put: { expenses: [tx] },
    kv: {
      income: amt,
      "fin.deletedCarryIds": [...delCarry],
      ...(nextSettings ? { settings: nextSettings } : {}),
    },
  });
  await syncArchiveIfClosed([curM]);
  return { tx, account: targetAcc, amount: amt };
}

async function _addCustomCategory({ ar, fr, en, group = "personal", color, icon, parentCat } = {}) {
  const a = String(ar || "").trim(), f = String(fr || ar || "").trim();
  if (!a && !f) throw new FinanceError("BAD_NAME");
  const custom = (await kvGet("custom", [])) || [];
  const names = new Set();
  for (const c of DEFAULT_CATEGORIES) { names.add(c.key.toLowerCase()); names.add(c.id.toLowerCase()); }
  for (const c of custom) { if (c.ar) names.add(c.ar.toLowerCase()); if (c.fr) names.add(c.fr.toLowerCase()); }
  if ((a && names.has(a.toLowerCase())) || (f && names.has(f.toLowerCase()))) throw new FinanceError("DUPLICATE_CATEGORY");
  let resolvedGroup = group;
  if (parentCat) {
    const pDef = CATEGORY_BY_KEY[parentCat] || custom.find((x) => x.key === parentCat);
    if (pDef && (pDef.group || pDef.grp)) resolvedGroup = pDef.group || pDef.grp;
  }
  const row = {
    key: "c_" + uid(),
    ar: a || f,
    fr: f || a,
    ...(en ? { en: String(en).trim() } : {}),
    group: resolvedGroup,
    ...(parentCat ? { parentCat: String(parentCat) } : {}),
    ...(color ? { color } : {}),
    ...(icon ? { icon } : {}),
  };
  await writeBatch({ kv: { custom: [...custom, row] } });
  return row;
}

async function _deleteCustomCategory(key) {
  const custom = (await kvGet("custom", [])) || [];
  await writeBatch({ kv: { custom: custom.filter((c) => c.key !== key && c.parentCat !== key) } });
  return true;
}

async function _saveQuickButtons(list) {
  const clean = (Array.isArray(list) ? list : [])
    .filter((q) => q && (q.name || q.nk) && +q.amt > 0)
    .map((q) => ({ id: q.id || uid(), ...(q.name != null ? { name: String(q.name).trim() } : { nk: q.nk }), ...(q.ic ? { ic: q.ic } : {}), amt: r2(+q.amt), cat: q.cat || DEFAULT_CATEGORIES[0].key }));
  await writeBatch({ kv: { quick: clean } });
  return clean;
}

async function _closeMonth(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ""))) throw new FinanceError("BAD_MONTH");
  const L = await _loadLedger();
  const tot = monthTotals(L, month);
  const inc = monthIncome(L, month);
  const split = smartSplit(L, month);
  const gMap = Object.fromEntries(split.groups.map((g) => [g.legacy, g.spent]));
  const rec = {
    month,
    income: inc,
    spent: tot.expense,
    nec: gMap.nec || 0,
    sav: gMap.sav || 0,
    per: gMap.per || 0,
    cats: tot.byCat,
    closedAt: Date.now(),
  };
  await writeBatch({ put: { archives: [rec] } });
  return rec;
}

async function _deleteArchive(month) {
  await writeBatch({ remove: { archives: [month] } });
  return true;
}

/* ================================ I/O: debts, lent, goals ================================ */
/** C2 / T2: Supports old debt (opening balance) or new debt with `receivedInto` account + currency conversion. */
async function _addDebt({ name, total, paid = 0, due = "", apr = 0, minPay = 0, note = "", currency, date = todayStr(), receivedInto } = {}, opts = {}) {
  const L = await _loadLedger();
  if (!name || !(+total > 0)) throw new FinanceError("BAD_DEBT");
  const targetAcc = opts.receivedInto ?? receivedInto ?? null;
  if (targetAcc && !L.accById.has(targetAcc)) throw new FinanceError("NO_ACCOUNT");
  const dCur = currency || L.main;
  const dDec = currencyDecimals(dCur);
  const totVal = fromMinorInt(toMinorInt(+total, dDec), dDec);
  const paidVal = fromMinorInt(toMinorInt(+paid || 0, dDec), dDec);
  const minVal = fromMinorInt(toMinorInt(+minPay || 0, dDec), dDec);
  const d = {
    id: uid(),
    name: String(name).trim(),
    total: totVal,
    paid: paidVal,
    paidBase: paidVal,
    due,
    apr: Math.max(0, r2(+apr || 0)),
    minPay: Math.max(0, minVal),
    note,
    date: isDate(date) ? date : todayStr(),
    createdAt: Date.now(),
    ...(currency ? { currency } : {}),
    ...(targetAcc ? { receivedInto: targetAcc } : {}),
  };
  const put = { debts: [d] };
  if (targetAcc) {
    const destCur = accCur(L, targetAcc);
    const converted = convert(L, d.total, dCur, destCur);
    put.expenses = [normTx(L, {
      id: "dr-" + d.id,
      type: TX_TYPES.income,
      nonOperating: true,
      amount: converted,
      account: targetAcc,
      date: d.date,
      kind: "debt_received",
      debtId: d.id,
      applied: 0,
      note: note || d.name,
    })];
  }
  await writeBatch({ put });
  return d;
}

async function _updateDebt(id, patch) {
  const rows = await readTable("debts"), d = rows.find((x) => x.id === id);
  if (!d) throw new FinanceError("NOT_FOUND");
  const next = { ...d, ...patch, id };
  await writeBatch({ put: { debts: [next] } });
  return next;
}

/** Ch. 4 & T7: Supports principal + interest split (`interestAmount` or auto-estimated interest). */
async function _recordDebtPayment(debtId, amount, { account, date = todayStr(), note, interestAmount, opId } = {}) {
  const L = await _loadLedger(), d = L.debts.find((x) => x.id === debtId);
  if (!d) throw new FinanceError("NOT_FOUND");
  const useOpId = opId || newOpId(), txId = opTxId(useOpId);
  const allTx = await readTable("expenses", { includeDeleted: true });
  const dup = allTx.find((x) => x.id === txId);
  if (dup) {
    if (dup.deletedAt) throw new FinanceError("OPID_ALREADY_USED_DELETED");
    return { debt: d, tx: dup, settled: remainingOf(d) <= 0.005, duplicate: true };
  }
  const rem = remainingOf(d);
  const rawPay = +amount;
  if (!(rawPay > 0)) throw new FinanceError("BAD_AMOUNT");
  if (!(rem > 0)) throw new FinanceError("NOTHING_DUE");

  const debtCur = d.currency || L.main;
  const estIntr = interestAmount === undefined && (+d.apr || 0) > 0
    ? Math.min(rawPay, (rem * (+d.apr)) / 1200)
    : 0;
  const intr = Math.max(0, roundCurrency(interestAmount === undefined ? estIntr : +interestAmount, debtCur));
  const principal = Math.min(rem, Math.max(0, roundCurrency(rawPay - intr, debtCur)));
  const cashTotal = roundCurrency(principal + intr, debtCur);
  if (!(cashTotal > 0)) throw new FinanceError("NOTHING_DUE");

  const acc = account || defaultSpendAccount(L), cur = accCur(L, acc);
  const convPrincipal = roundCurrency(convert(L, principal, debtCur, cur), cur);
  const convInterest = roundCurrency(convert(L, intr, debtCur, cur), cur);
  const t = normTx(L, {
    id: txId,
    type: "expense",
    amount: convert(L, cashTotal, debtCur, cur),
    cat: SPECIAL_CATEGORIES.debt,
    account: acc,
    date,
    note: note || d.name,
    kind: "debt_payment",
    debtId,
    rate: rateRel(L, cur, L.main),
    applied: r2(principal),
    principalApplied: convPrincipal,
    interestAmount: convInterest,
  });
  d.paid = r2((+d.paid || 0) + principal);
  await writeBatch({ put: { debts: [d], expenses: [t] } });
  await syncArchiveIfClosed([monthOf(date)]);
  return { debt: d, tx: t, principalPaid: principal, interestPaid: intr, settled: remainingOf(d) <= 0.005 };
}

async function _lendMoney({ name, amount, account, date = todayStr(), due = "", note = "", opId } = {}) {
  const L = await _loadLedger();
  if (!name || !(+amount > 0)) throw new FinanceError("BAD_LENT");
  const useOpId = opId || newOpId(), txId = opTxId(useOpId);
  const allTx = await readTable("expenses", { includeDeleted: true });
  const dup = allTx.find((x) => x.id === txId);
  if (dup) {
    if (dup.deletedAt) throw new FinanceError("OPID_ALREADY_USED_DELETED");
    const rec = L.lent.find((x) => x.id === dup.lentId);
    return { lent: rec, tx: dup, duplicate: true };
  }
  const acc = account || defaultSpendAccount(L), cur = accCur(L, acc);
  const lentId = opId ? `lent-${useOpId}` : uid();
  const rec = { id: lentId, name: String(name).trim(), total: r2(toMain(L, +amount, cur)), paid: 0, paidBase: 0, writtenOff: 0, note, due, date, createdAt: Date.now() };
  const t = normTx(L, { id: txId, type: "expense", amount: +amount, cat: SPECIAL_CATEGORIES.lend, account: acc, date, note: rec.name, kind: "lend", lentId: rec.id });
  await writeBatch({ put: { lent: [rec], expenses: [t] } });
  await syncArchiveIfClosed([monthOf(date)]);
  return { lent: rec, tx: t };
}
async function _updateLent(id, patch) {
  const rows = await readTable("lent"), l = rows.find((x) => x.id === id);
  if (!l) throw new FinanceError("NOT_FOUND");
  const next = { ...l, ...patch, id };
  await writeBatch({ put: { lent: [next] } });
  return next;
}

async function _recordLentRepayment(lentId, amount, { account, date = todayStr(), opId } = {}) {
  const L = await _loadLedger(), d = L.lent.find((x) => x.id === lentId);
  if (!d) throw new FinanceError("NOT_FOUND");
  const useOpId = opId || newOpId(), txId = opTxId(useOpId);
  const allTx = await readTable("expenses", { includeDeleted: true });
  const dup = allTx.find((x) => x.id === txId);
  if (dup) {
    if (dup.deletedAt) throw new FinanceError("OPID_ALREADY_USED_DELETED");
    return { lent: d, tx: dup, duplicate: true };
  }
  const a = Math.min(+amount, remainingOf(d));
  if (!(a > 0)) throw new FinanceError("NOTHING_DUE");
  const acc = account || defaultSpendAccount(L), cur = accCur(L, acc);
  const t = normTx(L, { id: txId, type: "income", nonOperating: true, amount: convert(L, a, L.main, cur), account: acc, date, note: d.name, kind: "lent_repayment", lentId, rate: rateRel(L, cur, L.main), applied: r2(a) });
  d.paid = r2((+d.paid || 0) + a);
  await writeBatch({ put: { lent: [d], expenses: [t] } });
  return { lent: d, tx: t };
}

/** Ch. 4 & T15: Write off an uncollectible loan as bad debt loss on `date` without changing bank balance or budget expense. */
async function _writeOffLent(lentId, { date = todayStr(), note = "" } = {}) {
  if (!isDate(date)) throw new FinanceError("BAD_DATE");
  const L = await _loadLedger(), l = L.lent.find((x) => x.id === lentId);
  if (!l) throw new FinanceError("NOT_FOUND");
  const rem = remainingOf(l);
  if (!(rem > 0)) throw new FinanceError("NOTHING_DUE");
  const next = {
    ...l,
    writtenOff: r2((+l.writtenOff || 0) + rem),
    writtenOffDate: date,
    writtenOffAt: Date.now(),
  };
  const tx = normTx(L, {
    id: `wo-${lentId}-${date}-${uid().slice(-4)}`,
    type: TX_TYPES.expense,
    nonOperating: true,
    amount: convert(L, rem, l.currency || L.main, L.main),
    cat: SPECIAL_CATEGORIES.lend,
    kind: "writeoff",
    lentId,
    account: defaultSpendAccount(L),
    date,
    note: note || `شطب دين معدوم — ${l.name}`,
  });
  await writeBatch({ put: { lent: [next], expenses: [tx] } });
  return { lent: next, tx, writtenOff: rem };
}

async function _recoverWriteOff(lentId, amount, { account, date = todayStr(), opId } = {}) {
  if (!isDate(date)) throw new FinanceError("BAD_DATE");
  const L = await _loadLedger(), l = L.lent.find((x) => x.id === lentId);
  if (!l) throw new FinanceError("NOT_FOUND");
  const wo = Math.max(0, +l.writtenOff || 0);
  const recov = Math.min(wo, +amount || 0);
  if (!(recov > 0)) throw new FinanceError("NOTHING_DUE");
  const acc = account || defaultSpendAccount(L), cur = accCur(L, acc);
  const useOpId = opId || newOpId();
  const next = { ...l, writtenOff: r2(wo - recov), paid: r2((+l.paid || 0) + recov) };
  const tx = normTx(L, {
    id: opTxId(useOpId),
    type: TX_TYPES.income,
    nonOperating: true,
    kind: "writeoff_recovery",
    lentId,
    amount: convert(L, recov, l.currency || L.main, cur),
    account: acc,
    date,
    note: `استرداد دين مشطوب — ${l.name}`,
    applied: r2(recov),
  });
  await writeBatch({ put: { lent: [next], expenses: [tx] } });
  return { lent: next, tx };
}

async function _addGoal({ name, target, account, saved = 0, targetDate = "", priority = "medium" } = {}) {
  const core = await loadCore();
  if (!name || !(+target > 0)) throw new FinanceError("BAD_GOAL");
  if (account && !core.accById.has(account)) throw new FinanceError("NO_ACCOUNT");
  const cleanName = String(name).trim();
  const initSaved = Math.max(0, r2(+saved || 0));
  const extraPut = {};
  let resolvedAcc = account;
  // Ch. 5: Automatically create a dedicated `goal` savings account if none selected
  if (!resolvedAcc) {
    const dec = currencyDecimals(core.main);
    const openMin = toMinorInt(initSaved, dec);
    const acc = {
      id: uid(),
      name: cleanName,
      type: "savings",
      savingsKind: "goal",
      currency: core.main,
      openingBalance: fromMinorInt(openMin, dec),
      openingBalanceMinor: openMin,
      color: "#a855f7",
      order: core.accounts.length,
    };
    resolvedAcc = acc.id;
    extraPut.accounts = [acc];
  }
  const g = {
    id: uid(),
    name: cleanName,
    target: r2(+target),
    saved: initSaved,
    savedBase: initSaved,
    account: resolvedAcc,
    priority: GOAL_PRIORITIES.includes(priority) ? priority : "medium",
    ...(targetDate ? { targetDate } : {}),
  };
  await writeBatch({ put: { ...extraPut, goals: [g] } });
  return g;
}
async function _updateGoal(id, patch) {
  const rows = await readTable("goals"), g = rows.find((x) => x.id === id);
  if (!g) throw new FinanceError("NOT_FOUND");
  const next = { ...g, ...patch, id };
  await writeBatch({ put: { goals: [next] } });
  return next;
}

/** C1 / T1: Always create dedicated goal savings account if missing, reload ledger before normTx, and record transfer. */
async function _contributeToGoal(goalId, amount, { fromAccount, date = todayStr(), opId } = {}) {
  let L = await _loadLedger(), g = L.goals.find((x) => x.id === goalId);
  if (!g) throw new FinanceError("NOT_FOUND");
  const useOpId = opId || newOpId(), txId = opTxId(useOpId);
  const allTx = await readTable("expenses", { includeDeleted: true });
  const dup = allTx.find((x) => x.id === txId);
  if (dup) {
    if (dup.deletedAt) throw new FinanceError("OPID_ALREADY_USED_DELETED");
    return { goal: g, tx: dup, duplicate: true };
  }
  if (!g.account || !L.accById.has(g.account)) {
    const sav = await _addAccount({ name: g.name || "هدف", type: "savings", savingsKind: "goal", currency: L.main });
    g.account = sav.id;
    // C1: Reload ledger so L.accById contains the newly created savings account before normTx runs!
    L = await _loadLedger();
    g = L.goals.find((x) => x.id === goalId) || g;
    g.account = sav.id;
  }
  const pref = defaultSpendAccount(L);
  const from = fromAccount || (pref === g.account
    ? (L.accounts.find((a) => !a.archived && a.id !== g.account)?.id || pref)
    : pref);
  const t = normTx(L, {
    id: txId,
    type: TX_TYPES.transfer,
    amount: +amount,
    date,
    account: from,
    toAccount: g.account,
    note: g.name,
    cat: SPECIAL_CATEGORIES.savings,
    kind: "goal_contribution",
    goalId,
  });
  t.applied = r2(txMain(L, t));
  g.saved = r2((+g.saved || 0) + t.applied);
  await writeBatch({ put: { goals: [g], expenses: [t] } });
  return { goal: g, tx: t };
}

/** Ch. 8 / T16: Purchase funded from a dedicated goal (uses goal account as reserve_spend and marks goal done). */
async function _spendFromGoal(goalId, { amount, cat = "مقهى وترفيه", date = todayStr(), note = "", markDone = true, opId } = {}) {
  const L = await _loadLedger(), g = L.goals.find((x) => x.id === goalId);
  if (!g) throw new FinanceError("NOT_FOUND");
  const acc = (g.account && L.accById.has(g.account)) ? g.account : defaultSpendAccount(L);
  const val = +(amount ?? g.saved);
  if (!(val > 0)) throw new FinanceError("BAD_AMOUNT");
  const tx = normTx(L, {
    id: opTxId(opId || newOpId()),
    type: TX_TYPES.expense,
    amount: convert(L, val, L.main, accCur(L, acc)),
    account: acc,
    cat,
    date,
    kind: "reserve_spend",
    goalId,
    note: note || g.name,
  });
  const nextGoal = { ...g, done: !!markDone, completedAt: markDone ? Date.now() : g.completedAt };
  await writeBatch({ put: { expenses: [tx], goals: [nextGoal] } });
  return { goal: nextGoal, tx };
}

async function _reconcileCounters() {
  const L = await _loadLedger(), raw = { debts: await readTable("debts"), lent: await readTable("lent"), goals: await readTable("goals") };
  const put = {}, counts = {};
  for (const kind of Object.keys(CNT)) {
    const c = CNT[kind], byId = new Map(L[kind].map((d) => [d.id, d])), rows = [];
    for (const r of raw[kind]) { const d = byId.get(r.id); if (d && (r[c.b] !== d[c.b] || (+r[c.f] || 0) !== d[c.f])) rows.push({ ...r, [c.b]: d[c.b], [c.f]: d[c.f], overpayment: d.overpayment, overpaid: d.overpaid }); }
    if (rows.length) put[kind] = rows;
    counts[kind] = rows.length;
  }
  const stamp = [];
  for (const t of L.tx) {
    if (Number.isFinite(t.applied)) continue;
    for (const kind of Object.keys(CNT)) {
      const c = CNT[kind], id = t[c.link];
      if (!id || !c.match(t)) continue;
      const rec = L[kind].find((x) => x.id === id);
      if (rec) { stamp.push({ ...t, applied: appliedOf(L, t, kind, rec) }); break; }
    }
  }
  if (stamp.length) put.expenses = stamp;
  counts.stamped = stamp.length;
  if (Object.keys(put).length) await writeBatch({ put });
  return counts;
}

const REMOVABLE = { debt: "debts", lent: "lent", goal: "goals", recurring: "fixed" };
async function _removeRecord(kind, id) {
  if (!REMOVABLE[kind]) throw new FinanceError("BAD_KIND");
  await writeBatch({ remove: { [REMOVABLE[kind]]: [id] } });
}

/* ================================ I/O: recurring bills ================================ */
async function _saveRecurring(rule) {
  const L = await loadCore();
  const freq = rule.freq || "monthly", amount = +rule.amount, start = rule.start || todayStr();
  if (!RECURRENCE.includes(freq)) throw new FinanceError("BAD_FREQUENCY");
  if (!rule.name || !(amount > 0)) throw new FinanceError("BAD_RULE");
  if (!isDate(start)) throw new FinanceError("BAD_DATE");
  const account = rule.account || LEGACY_WALLET_TO_ACCOUNT[rule.w] || defaultSpendAccount(L);
  if (!L.accById.has(account)) throw new FinanceError("NO_ACCOUNT");
  const out = { ...rule, id: rule.id || uid(), name: String(rule.name).trim(), amount, freq, start, account, cat: rule.cat || DEFAULT_CATEGORIES[0].key };
  if (freq === "weekly") out.weekday = Math.min(6, Math.max(0, Math.floor(rule.weekday ?? weekday(start))));
  else {
    out.day = Math.min(31, Math.max(1, Math.floor(rule.day ?? +start.slice(8))));
    if (freq !== "monthly") out.month = Math.min(12, Math.max(1, Math.floor(rule.month ?? +start.slice(5, 7))));
  }
  await writeBatch({ put: { fixed: [out] } });
  return out;
}

async function _autoFixed({ now = todayStr(), maxCatchUp = LIMITS.maxCatchUp } = {}) {
  const L = await _loadLedger(), txs = [], rules = [], names = [];
  let skipped = 0;
  for (const r of L.fixed) {
    if (r.paused) continue;
    let occ = occurrences(r, lastGenerated(r, now), now);
    if (!occ.length) continue;
    skipped += Math.max(0, occ.length - maxCatchUp); occ = occ.slice(-maxCatchUp);
    for (const d of occ) txs.push(normTx(L, { id: `rec-${r.id}-${d}`, type: "expense", amount: r.amount, cat: r.cat, account: ruleAccount(L, r), date: d, note: r.name, fx: true, auto: true, kind: "recurring", recurringId: r.id, caughtUp: d < now }));
    rules.push({ ...r, lastDue: occ[occ.length - 1], last: monthOf(occ[occ.length - 1]) });
    names.push(r.name);
  }
  if (txs.length) await writeBatch({ put: { expenses: txs, fixed: rules } });
  return { created: txs, names, caughtUp: txs.filter((t) => t.caughtUp).length, skipped };
}

/** F1 / T20: Manual batch apply using deterministic ID rec-<id>-<date> & schedule-aligned lastDue. */
async function _applyRecurringBatch(ruleIds, { month = monthOf(todayStr()), now = todayStr() } = {}) {
  const L = await _loadLedger();
  const idSet = new Set(ruleIds || L.fixed.filter((r) => !r.paused).map((r) => r.id));
  const upTo = month === monthOf(now) ? now : endOfMonth(month);
  const existingIds = new Set(L.tx.map((t) => t.id));
  const txs = [], rules = [];

  for (const r of L.fixed) {
    if (!idSet.has(r.id) || r.paused) continue;
    let occ = occurrences(r, lastGenerated(r, upTo), upTo);
    if (!occ.length) {
      // Fallback for manual re-run on current month/schedule without breaking weekly weekday
      const fallbackDate = (r.freq === "weekly")
        ? addDays(upTo, -((weekday(upTo) - (r.weekday ?? 1) + 7) % 7))
        : clampDay(month, r.day || 1);
      occ = [fallbackDate];
    }
    for (const d of occ) {
      const txId = `rec-${r.id}-${d}`;
      if (existingIds.has(txId)) continue;
      txs.push(normTx(L, {
        id: txId,
        type: "expense",
        amount: r.amount,
        cat: r.cat,
        account: ruleAccount(L, r),
        date: d,
        note: r.name,
        fx: true,
        kind: "recurring",
        recurringId: r.id,
      }));
    }
    const nextLastDue = occ[occ.length - 1];
    rules.push({ ...r, lastDue: nextLastDue, last: month });
  }
  if (txs.length || rules.length) await writeBatch({ put: { expenses: txs, fixed: rules } });
  await syncArchiveIfClosed([month]);
  return { created: txs, appliedRules: rules.length };
}

async function _autoSalaryCatchup({ now = todayStr(), note = "راتب شهري", maxCatchUp = LIMITS.maxCatchUp, forceCurrentCycle = false, updateExistingCurrent = false } = {}) {
  const L = await _loadLedger();
  const st = L.settings || {};
  const amt = r2(+st.autoSalaryAmt || 0);
  if (!st.autoSalary || !(amt > 0)) return { created: [], updated: [], skipped: 0 };

  const targetAcc = (st.autoSalaryAcc && L.accById.has(st.autoSalaryAcc) && !L.accById.get(st.autoSalaryAcc).archived)
    ? st.autoSalaryAcc
    : (L.accById.has(DEFAULT_ACCOUNT_IDS.bank) && !L.accById.get(DEFAULT_ACCOUNT_IDS.bank).archived ? DEFAULT_ACCOUNT_IDS.bank : defaultSpendAccount(L));
  if (!targetAcc || !L.accById.has(targetAcc)) return { created: [], updated: [], skipped: 0 };

  const day = Math.min(31, Math.max(1, Math.floor(+st.pd || 1)));
  const curM = monthOf(now);
  let startM = st.autoSalaryLast ? addMonths(st.autoSalaryLast, 1) : curM;
  if (monthRange(startM, curM).length > maxCatchUp) startM = addMonths(curM, -(maxCatchUp - 1));
  const months = monthRange(startM, curM);
  if (forceCurrentCycle && !months.includes(curM)) months.push(curM);

  const allExpenses = await readTable("expenses", { includeDeleted: true });
  const byId = new Map(allExpenses.map((x) => [x.id, x]));
  const delCarry = new Set((await kvGet("fin.deletedCarryIds", [])) || []);
  let delChanged = false;
  if (forceCurrentCycle && delCarry.has(`sal-${curM}`)) {
    delCarry.delete(`sal-${curM}`);
    delChanged = true;
  }

  const created = [];
  const updated = [];
  let lastProcessed = st.autoSalaryLast || "";
  const firstRun = !st.autoSalaryLast;

  for (const m of months) {
    const dueDate = clampDay(m, day);
    const isCur = m === curM;
    if (dueDate > now && !(forceCurrentCycle && isCur)) break;
    const txDate = dueDate <= now ? dueDate : now;
    const id = `sal-${m}`;
    lastProcessed = m;
    const existing = byId.get(id);
    if (existing) {
      if (isCur && updateExistingCurrent && (!existing.deletedAt || forceCurrentCycle)) {
        const upTx = normTx(L, {
          id,
          type: TX_TYPES.income,
          amount: amt,
          account: targetAcc,
          date: txDate,
          note: note || existing.note || "راتب شهري",
          auto: true,
          kind: "auto_salary",
        });
        updated.push(upTx);
      }
      continue;
    }
    if (delCarry.has(id)) continue;
    if (firstRun && !forceCurrentCycle && (L.ix.incomeCount[m] || 0) > 0) continue;
    created.push(normTx(L, {
      id,
      type: TX_TYPES.income,
      amount: amt,
      account: targetAcc,
      date: txDate,
      note,
      auto: true,
      kind: "auto_salary",
    }));
  }

  const putRows = [...created, ...updated];
  const nextSettings = lastProcessed && lastProcessed !== st.autoSalaryLast
    ? { ...st, autoSalaryLast: lastProcessed }
    : null;
  if (putRows.length || nextSettings || delChanged) {
    await writeBatch({
      ...(putRows.length ? { put: { expenses: putRows } } : {}),
      ...((nextSettings || delChanged) ? {
        kv: {
          ...(nextSettings ? { settings: nextSettings } : {}),
          ...(delChanged ? { "fin.deletedCarryIds": [...delCarry] } : {}),
        },
      } : {}),
    });
    if (putRows.length) await syncArchiveIfClosed(months);
  }
  return { created, updated };
}

async function _resetAllLocalData() {
  const L = await _loadLedger();
  const envRows = await readTable("envelopes");
  const freshAccounts = defaultAccounts(L.main);
  const freshIds = new Set(freshAccounts.map((a) => a.id));
  const remove = {
    expenses: L.tx.map((x) => x.id),
    debts: L.debts.map((x) => x.id),
    lent: L.lent.map((x) => x.id),
    fixed: L.fixed.map((x) => x.id),
    goals: L.goals.map((x) => x.id),
    withdrawals: L.wd.map((x) => x.id),
    archives: (L.archive || []).map((x) => x.month),
    envelopes: envRows.map((x) => x.id),
    accounts: L.accounts.filter((a) => !freshIds.has(a.id)).map((a) => a.id),
    receipts: (await db.receipts.toArray()).filter((r) => !r.deletedAt).map((r) => r.id),
  };
  await writeBatch({
    remove,
    put: { accounts: freshAccounts },
    kv: {
      income: 0,
      custom: [],
      quick: DEFAULT_QUICK_BUTTONS.map((q) => ({ ...q })),
      "fin.cfg": { mode: BUDGET_MODES.split, rollover: true, rates: {}, incomeMigrated: false, seasonalEnabled: true },
      "fin.envelopes": {},
      "fin.deletedCarryIds": [],
      applied: {},
      settings: { cur: L.main, split: [...DEFAULT_SPLIT], pd: 1, pay: 0, snow: false, lw: "cash", caps: {}, paySelfPct: ADVISOR_CONSTANTS.defaultPaySelfPct },
    },
  });
  return true;
}

/* ================================ write serialisation ================================ */
const locked = (fn) => (...a) => withWriteLock(() => fn(...a));
export const addAccount = locked(_addAccount);
export const updateAccount = locked(_updateAccount);
export const reconcileAccount = locked(_reconcileAccount);
export const addTransaction = locked(_addTransaction);
export const addTransactionWithReceipt = locked(_addTransactionWithReceipt);
export const importCsvBatch = locked(_importCsvBatch);
export const splitExpense = locked(_splitExpense);
export const updateTransaction = locked(_updateTransaction);
export const deleteTransaction = locked(_deleteTransactionTracked);
export const ensureCarryForward = locked(_ensureCarryForward);
export const stopCarryForward = locked(_stopCarryForward);
export const migrateLegacyIncome = locked(_migrateLegacyIncome);
export const importLegacyWithdrawals = locked(_importLegacyWithdrawals);
export const assignEnvelope = locked(_assignEnvelope);
export const assignEnvelopesBulk = locked(_assignEnvelopesBulk);
export const moveEnvelope = locked(_moveEnvelope);
export const updateSettings = locked(_updateSettings);
export const setCategoryCap = locked(_setCategoryCap);
export const setLegacyIncome = locked(_setLegacyIncome);
export const syncSalaryToAccount = locked(_syncSalaryToAccount);
export const addCustomCategory = locked(_addCustomCategory);
export const deleteCustomCategory = locked(_deleteCustomCategory);
export const saveQuickButtons = locked(_saveQuickButtons);
export const closeMonth = locked(_closeMonth);
export const deleteArchive = locked(_deleteArchive);
export const addDebt = locked(_addDebt);
export const updateDebt = locked(_updateDebt);
export const recordDebtPayment = locked(_recordDebtPayment);
export const lendMoney = locked(_lendMoney);
export const updateLent = locked(_updateLent);
export const recordLentRepayment = locked(_recordLentRepayment);
export const writeOffLent = locked(_writeOffLent);
export const recoverWriteOff = locked(_recoverWriteOff);
export const addGoal = locked(_addGoal);
export const updateGoal = locked(_updateGoal);
export const contributeToGoal = locked(_contributeToGoal);
export const spendFromGoal = locked(_spendFromGoal);
export const removeRecord = locked(_removeRecord);
export const reconcileCounters = locked(_reconcileCounters);
export const saveRecurring = locked(_saveRecurring);
export const autoFixed = locked(_autoFixed);
export const applyRecurringBatch = locked(_applyRecurringBatch);
export const autoSalaryCatchup = locked(_autoSalaryCatchup);
export const setRates = locked(_setRates);
export const setBudgetMode = locked(_setBudgetMode);
export const setRollover = locked(_setRollover);
export const setSeasonalEnabled = locked(_setSeasonalEnabled);
export const resetAllLocalData = locked(_resetAllLocalData);
export { getReceiptDataUrl };
