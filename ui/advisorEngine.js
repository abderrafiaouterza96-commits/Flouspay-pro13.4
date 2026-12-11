// FlousPay v13.0 — ui/advisorEngine.js
// Pure offline scientific predictive financial engine:
// * Income Volatility (Coefficient of Variation -> Adaptive 3-6 month Emergency Buffer)
// * Unified Banking Ratios (Ch. 7 HEALTH_LIMITS + dynamic category groups from constants/ledger)
// * Statistical Spending Anomalies (Same-period Z-score vs trailing months + Structural Creep)
// * Micro-Leak / "Latte Factor" Detector (recurring small discretionary drains, annualized)
// * 30-Day Daily Cash-Flow Horizon Projection (weekday weights + scheduled bills + individual debt due days + non-duplicate salary)
// * Unified Debt Payoff Optimizer (delegates directly to finance.js runDebtPayoffSimulation)
// * Explainable Purchase & Installment Decision Simulator (Goal funding, remaining Wants, Ch. 7 50%/65% limits)
import {
  txMain, accountsView, financialHealthMetrics, monthTotals, monthIncome,
  occurrences, addMonths, addDays, todayStr, monthOf, r2, toMain,
  classifyTx, isBudgetTx, groupOfCat, getHealthLimits, daysInMonth as ledgerDaysInMonth,
  runDebtPayoffSimulation, seasonalMonthlyTotal, getLivingProfile, getPlanningIncome,
  dayDiff, estimateMonthlyInterest, analyzeGoalsPlan, rateRel,
} from "../finance.js";
import {
  ACCOUNT_TYPES, SPECIAL_CATEGORIES, HEALTH_LIMITS, ADVISOR_CONSTANTS, ADEQUACY_BANDS, DEFAULT_MAIN_CURRENCY,
} from "../constants.js";

const isLiabilityAccount = (type) => Boolean(ACCOUNT_TYPES.find((a) => a.id === type)?.liability);
const madAmt = (L, v) => r2(v * (L ? rateRel(L, DEFAULT_MAIN_CURRENCY, L.main || DEFAULT_MAIN_CURRENCY) : 1));
const debtRemaining = (d) => Math.max(0, (+d.total || 0) - (+d.paid || 0));

function dayOfWeek(dateStr) {
  const [y, m, d] = String(dateStr || "").split("-").map(Number);
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1)).getUTCDay();
}

function billMainAmount(L, r) {
  const acc = L.accById?.get(r.account);
  return r2(toMain(L, +r.amount || 0, acc?.currency || L.main));
}
function billMonthlyMain(L, r) {
  const v = billMainAmount(L, r);
  if (r.freq === "weekly") return r2(v * (52 / 12));
  if (r.freq === "quarterly") return r2(v / 3);
  if (r.freq === "yearly") return r2(v / 12);
  return r2(v);
}

function sampleStats(arr) {
  if (!arr.length) return { n: 0, mean: 0, median: 0, std: 0 };
  const n = arr.length;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = arr.reduce((s, x) => s + x, 0) / n;
  const variance = n > 1 ? arr.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1) : 0;
  return { n, mean: r2(mean), median: r2(median), std: r2(Math.sqrt(variance)) };
}

/**
 * 1. Coefficient of Variation (CV = sigma / mu) across trailing completed/active months.
 * Determines adaptive emergency reserve target (3 months stable -> 6 months volatile).
 */
export function computeIncomeVolatility(L, month, burnBaseline, { now = todayStr(), isEarlyCycle = false } = {}) {
  const lp = getLivingProfile(L);
  const planning = getPlanningIncome(L, month, now);
  const startOffset = isEarlyCycle ? -6 : -5;
  const endOffset = isEarlyCycle ? -1 : 0;
  const series = [];
  for (let i = startOffset; i <= endOffset; i++) {
    const m = addMonths(month, i);
    if (m > monthOf(now) && monthOf(now) === month) continue;
    const inc = monthIncome(L, m);
    if (inc > 0) series.push({ month: m, income: r2(inc) });
  }
  const vals = series.map((x) => x.income);
  const isUserIrregular = lp.incomeStability === "irregular";
  if (vals.length < 3) {
    const targetMonths = isUserIrregular ? ADVISOR_CONSTANTS.cvTargetMonthsVolatile : ADVISOR_CONSTANTS.cvTargetMonthsStable;
    return {
      monthsSampled: vals.length,
      meanIncome: vals.length ? sampleStats(vals).mean : 0,
      cvPct: null,
      stabilityClass: isUserIrregular ? "volatile" : "insufficient",
      isInitialEstimate: planning.isInitialEstimate,
      targetMonths,
      targetAmount: burnBaseline > 0 ? r2(burnBaseline * targetMonths) : 0,
    };
  }
  const st = sampleStats(vals);
  const cv = st.mean > 0 ? st.std / st.mean : 0;
  const cvPct = Math.round(cv * 100);
  let stabilityClass = "stable";
  let targetMonths = ADVISOR_CONSTANTS.cvTargetMonthsStable;
  if (isUserIrregular || cv >= ADVISOR_CONSTANTS.volatilityVolatileCv) {
    stabilityClass = "volatile";
    targetMonths = ADVISOR_CONSTANTS.cvTargetMonthsVolatile;
  } else if (cv >= ADVISOR_CONSTANTS.volatilityModerateCv) {
    stabilityClass = "moderate";
    targetMonths = ADVISOR_CONSTANTS.cvTargetMonthsModerate;
  }
  return {
    monthsSampled: vals.length,
    meanIncome: st.mean,
    cvPct,
    stabilityClass,
    isInitialEstimate: planning.isInitialEstimate,
    targetMonths,
    targetAmount: burnBaseline > 0 ? r2(burnBaseline * targetMonths) : 0,
  };
}

/**
 * 2. Unified Ch. 7 Banking DTI & Dynamic 50/30/20 Needs / Wants / Savings Structure (Audit B1 & B2).
 */
export function computeRatiosAndStructure(L, month, hl) {
  const limits = getHealthLimits(L);
  const tot = monthTotals(L, month);
  const inc = hl.income || 0;
  const debtDtiPct = inc > 0 ? r2((hl.monthlyDebt / inc) * 100) : null;
  let dtiBand = "none";
  if (debtDtiPct != null) {
    dtiBand = debtDtiPct <= limits.debtDtiGood
      ? "ok"
      : debtDtiPct <= limits.debtDtiWarn
        ? "info"
        : debtDtiPct < limits.debtDtiCrisis
          ? "wa"
          : "er";
  }

  let needs = 0;
  let wants = 0;
  let debtPrincipalPaid = tot.debtPrincipal || 0;
  let debtInterestPaid = tot.debtInterest || 0;

  for (const t of L.tx || []) {
    if (monthOf(t.date) !== month) continue;
    const cl = classifyTx(L, t);
    // B1: Never classify income, reserve_spend, lend, writeoff, reconciliation, migration_correction, or debt_received as budget Needs/Wants
    if (!cl.inBudget || cl.ledger !== "expense") continue;
    if (cl.kind === "debt_payment" || cl.kind === "debt_interest") continue;

    const v = txMain(L, t);
    const grp = groupOfCat(L, t.cat);
    if (t.cat === SPECIAL_CATEGORIES.debt || grp === "debts_savings") {
      // Legacy unsplit debt category expenses contribute to debt service tracking
      debtPrincipalPaid = r2(debtPrincipalPaid + v);
    } else if (grp === "necessities") {
      needs += v;
    } else if (grp === "personal") {
      wants += v;
    } else if (t.fx || t.recurringId || cl.kind === "recurring") {
      needs += v;
    } else {
      wants += v;
    }
  }
  needs = r2(needs + debtInterestPaid);
  wants = r2(wants);
  const explicitSavingsAndDebt = r2(Math.max(0, tot.savingsInflow + debtPrincipalPaid));
  const netSavedOrDebt = inc > 0
    ? r2(Math.max(explicitSavingsAndDebt, Math.max(0, inc - (needs + wants))))
    : explicitSavingsAndDebt;

  const commitStatus = hl.commitmentRatio == null
    ? "none"
    : hl.commitmentRatio <= limits.commitGood
      ? "ok"
      : hl.commitmentRatio <= limits.commitWarn
        ? "wa"
        : "er";

  const wantsTargetPct = limits.wantsGood;
  const remainingWants = inc > 0 ? r2(Math.max(0, inc * (wantsTargetPct / 100) - wants)) : 0;

  if (!(inc > 0)) {
    return {
      applicable: false,
      basis: hl.basis,
      isEarlyCycle: hl.isEarlyCycle,
      debtDtiPct,
      dtiBand,
      commitRatioPct: hl.commitmentRatio,
      commitStatus,
      needs, wants, savings: netSavedOrDebt,
      needsPct: 0, wantsPct: 0, savingsPct: 0,
      needsStatus: "none", wantsStatus: "none", savingsStatus: "none",
      remainingWants: 0,
      wantsExcessMonthly: 0,
      weeklyTrimTarget: 0,
    };
  }

  const needsPct = r2((needs / inc) * 100);
  const wantsPct = r2((wants / inc) * 100);
  const savingsPct = r2((netSavedOrDebt / inc) * 100);
  const wantsExcessMonthly = r2(Math.max(0, wants - inc * (limits.wantsGood / 100)));
  const weeklyTrimTarget = r2(wantsExcessMonthly / 4.33);

  const needsStatus = hl.isEarlyCycle ? "partial" : (needsPct <= limits.needsGood ? "ok" : needsPct <= limits.needsWarn ? "wa" : "er");
  const wantsStatus = hl.isEarlyCycle ? "partial" : (wantsPct <= limits.wantsGood ? "ok" : wantsPct <= limits.wantsWarn ? "wa" : "er");
  const savingsStatus = hl.isEarlyCycle ? "partial" : (savingsPct >= limits.savingsGood ? "ok" : savingsPct >= limits.savingsWarn ? "wa" : "er");

  return {
    applicable: true,
    basis: hl.basis,
    isEarlyCycle: hl.isEarlyCycle,
    debtDtiPct,
    dtiBand,
    commitRatioPct: hl.commitmentRatio,
    commitStatus,
    needs, wants, savings: netSavedOrDebt,
    needsPct, wantsPct, savingsPct,
    needsStatus, wantsStatus, savingsStatus,
    remainingWants,
    wantsExcessMonthly,
    weeklyTrimTarget,
  };
}

/**
 * 3. Statistical Z-score Anomaly + 3-Month Structural Creep Detector (Audit B7).
 * Compares partial current months using the exact same elapsed day-of-month prefix across prior months.
 */
export function detectAnomaliesAndCreep(L, month, now = todayStr()) {
  const cur = monthOf(now);
  const isCurrent = month === cur;
  const dayCap = isCurrent ? String(now).slice(8, 10) : "31";

  const byCatSamePeriod = new Map();
  const byCatFull = new Map();
  const curCatTxs = new Map();
  const minMonth = addMonths(month, -5);

  for (const t of L.tx || []) {
    if (!isBudgetTx(L, t) || !t.date) continue;
    const m = monthOf(t.date);
    if (m < minMonth || m > month) continue;
    const cat = t.cat || "أخرى";
    const v = txMain(L, t);
    const dayStr = String(t.date).slice(8, 10);

    if (!byCatFull.has(cat)) byCatFull.set(cat, new Map());
    const mpFull = byCatFull.get(cat);
    mpFull.set(m, r2((mpFull.get(m) || 0) + v));

    if (!isCurrent || dayStr <= dayCap) {
      if (!byCatSamePeriod.has(cat)) byCatSamePeriod.set(cat, new Map());
      const mpSame = byCatSamePeriod.get(cat);
      mpSame.set(m, r2((mpSame.get(m) || 0) + v));
    }

    if (m === month && (!isCurrent || dayStr <= dayCap)) {
      if (!curCatTxs.has(cat)) curCatTxs.set(cat, []);
      curCatTxs.get(cat).push(v);
    }
  }

  const inc = monthIncome(L, month);
  const minSignificantDelta = Math.max(madAmt(L, 50), inc * 0.03);
  const priorMonths = [-5, -4, -3, -2, -1].map((d) => addMonths(month, d));
  const anomalies = [];
  const creeps = [];

  for (const [cat, mp] of byCatSamePeriod.entries()) {
    const curVal = mp.get(month) || 0;
    const histVals = priorMonths.map((m) => mp.get(m) || 0).filter((v) => v > 0);

    // Structural creep over completed/same-period sequence m-2 -> m-1 -> cur >= +15%
    const v2 = mp.get(addMonths(month, -2)) || 0;
    const v1 = mp.get(addMonths(month, -1)) || 0;
    const minFactor = 1 + ADVISOR_CONSTANTS.creepMinGrowthPct / 100;
    if (v2 > madAmt(L, 20) && v1 > v2 && curVal > v1 && curVal >= v2 * minFactor && (curVal - v2) >= minSignificantDelta) {
      creeps.push({
        cat,
        startVal: v2,
        curVal,
        growthPct: Math.round(((curVal - v2) / v2) * 100),
        deltaMonthly: r2(curVal - v2),
        basis: isCurrent ? "same_period" : "full_month",
      });
    }

    if (histVals.length < 2 || !(curVal > 0)) continue;
    const st = sampleStats(histVals);
    const scale = Math.max(st.std, st.mean * 0.2, madAmt(L, 25));
    const zScore = r2((curVal - st.mean) / scale);
    const delta = r2(curVal - st.mean);

    if (zScore >= ADVISOR_CONSTANTS.anomalyMinZScore && delta >= minSignificantDelta) {
      const txs = curCatTxs.get(cat) || [];
      const maxSingle = txs.length ? Math.max(...txs) : 0;
      const singleShare = delta > 0 ? maxSingle / delta : 0;
      anomalies.push({
        cat,
        curVal,
        baselineMean: st.mean,
        baselineMedian: st.median,
        zScore,
        delta,
        pctAboveMean: st.mean > 0 ? Math.round(((curVal - st.mean) / st.mean) * 100) : 100,
        kind: singleShare >= 0.65 && txs.length >= 2 ? "one_off" : "habit_shift",
        basis: isCurrent ? "same_period" : "full_month",
      });
    }
  }

  anomalies.sort((a, b) => b.zScore - a.zScore || b.delta - a.delta);
  creeps.sort((a, b) => b.deltaMonthly - a.deltaMonthly);
  return { anomalies: anomalies.slice(0, 3), creeps: creeps.slice(0, 2) };
}

/**
 * 4. "Latte Factor" Micro-Leak Detector over trailing 30 days (Audit B1).
 */
export function detectMicroLeaks(L, month, now = todayStr()) {
  const fromDate = addDays(now, -29);
  const inc = monthIncome(L, month);
  const smallCeiling = Math.max(madAmt(L, 120), r2((inc > 0 ? inc : madAmt(L, 4000)) * 0.04));
  const groups = new Map();

  for (const t of L.tx || []) {
    if (!isBudgetTx(L, t) || !t.date || t.date < fromDate || t.date > now) continue;
    const cl = classifyTx(L, t);
    if (t.fx || t.recurringId || cl.kind === "recurring" || cl.kind === "debt_payment") continue;
    const v = txMain(L, t);
    if (!(v > 0) || v > smallCeiling) continue;

    const rawNote = String(t.note || "").trim().toLowerCase()
      .replace(/[\d.,]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const token = rawNote.split(" ").filter((w) => w.length >= 3).slice(0, 2).join(" ");
    const key = token ? `note:${token}` : `cat:${t.cat || "أخرى"}`;
    const label = token ? token : (t.cat || "أخرى");
    const isNoteGroup = Boolean(token);

    const catGroup = groupOfCat(L, t.cat);
    const isDiscretionary = catGroup === "personal" || t.cat === "أخرى";
    if (!isNoteGroup && !isDiscretionary) continue;

    if (!groups.has(key)) groups.set(key, { key, label, isCategory: !isNoteGroup, cat: t.cat, count: 0, total: 0 });
    const g = groups.get(key);
    g.count += 1;
    g.total = r2(g.total + v);
  }

  const minYearly = Math.max(madAmt(L, 600), r2((inc > 0 ? inc : madAmt(L, 3000)) * 0.4));
  const leaks = [];
  for (const g of groups.values()) {
    const annual = r2(g.total * 12);
    if (g.count >= 4 && annual >= minYearly) {
      leaks.push({
        label: g.label,
        isCategory: g.isCategory,
        cat: g.cat,
        count30d: g.count,
        avgTicket: r2(g.total / g.count),
        monthlyCost: g.total,
        annualCost: annual,
        annualSaved30Pct: r2(annual * 0.3),
      });
    }
  }
  leaks.sort((a, b) => b.annualCost - a.annualCost);
  return leaks.slice(0, 3);
}

/**
 * 5. 30-Day Daily Cash-Flow Horizon Projection (Audit B5 & C4).
 * Uses only unrestricted operating accounts, actual debt due dates (day 1..31), and non-duplicate salary inflow.
 */
export function projectCashFlow30d(L, month, now = todayStr()) {
  const accs = accountsView(L, { asOf: now });
  const operatingAccs = accs.filter((a) => {
    if (a.archived || isLiabilityAccount(a.type) || !(a.balanceMain > 0)) return false;
    // Exclude earmarked goal / seasonal / emergency reserves from day-to-day free operating cash
    if (a.type === "savings" && (a.savingsKind === "goal" || a.savingsKind === "seasonal" || a.savingsKind === "emergency")) {
      return false;
    }
    return true;
  });
  const operatingPos = r2(operatingAccs.reduce((s, a) => s + a.balanceMain, 0));
  const operatingOverdraft = r2(accs.filter((a) => !a.archived && !isLiabilityAccount(a.type) && a.balanceMain < 0).reduce((s, a) => s + (-a.balanceMain), 0));
  const startCash = r2(operatingPos - operatingOverdraft);

  // Trailing 45-day non-recurring variable burn per weekday
  const histStart = addDays(now, -44);
  const wdSum = [0, 0, 0, 0, 0, 0, 0];
  let totalVar = 0;
  let earliestTx = now;

  for (const t of L.tx || []) {
    if (!isBudgetTx(L, t) || !t.date || t.date < histStart || t.date > now) continue;
    const cl = classifyTx(L, t);
    if (t.fx || t.recurringId || cl.kind === "recurring" || cl.kind === "debt_payment") continue;
    const v = txMain(L, t);
    wdSum[dayOfWeek(t.date)] += v;
    totalVar += v;
    if (t.date < earliestTx) earliestTx = t.date;
  }

  const msDiff = Math.max(1, Math.round((new Date(now) - new Date(earliestTx)) / 864e5) + 1);
  const sampleDays = Math.min(45, Math.max(7, msDiff));
  const avgDailyVar = totalVar / sampleDays;

  const wdWeights = wdSum.map((s) => {
    if (!(totalVar > 0)) return 1;
    const share = (s / totalVar) * 7;
    return 0.5 + 0.5 * share;
  });

  const endDate = addDays(now, 30);
  const dailyOutflow = new Map();
  let upcomingBills30 = 0;
  let upcomingBills14 = 0;
  const day14 = addDays(now, 14);

  for (const r of L.fixed || []) {
    if (r.paused) continue;
    const amt = billMainAmount(L, r);
    if (!(amt > 0)) continue;
    const occ = occurrences(r, now, endDate, 40);
    for (const d of occ) {
      if (d <= now) continue;
      dailyOutflow.set(d, r2((dailyOutflow.get(d) || 0) + amt));
      upcomingBills30 = r2(upcomingBills30 + amt);
      if (d <= day14) upcomingBills14 = r2(upcomingBills14 + amt);
    }
  }

  // C4: Schedule each active debt on its own `d.due` day (fallback to pd, clamped to month length 1..31)
  const activeDebts = (L.debts || []).filter((d) => debtRemaining(d) > 0.01);
  const totalMinDebt = activeDebts.reduce((s, d) => s + toMain(L, +d.minPay || 0, d.currency), 0);
  const fallbackDueDay = Math.min(31, Math.max(1, +(L.settings?.pd || 28)));

  for (const debt of activeDebts) {
    const minMain = toMain(L, +debt.minPay || 0, debt.currency);
    if (!(minMain > 0)) continue;
    const dueDay = /^\d{4}-\d{2}-\d{2}$/.test(String(debt.due || ""))
      ? Math.min(31, Math.max(1, +String(debt.due).slice(8, 10)))
      : fallbackDueDay;
    for (let i = 1; i <= 30; i++) {
      const d = addDays(now, i);
      const targetDay = Math.min(ledgerDaysInMonth(monthOf(d)), dueDay);
      if (+d.slice(8, 10) === targetDay) {
        dailyOutflow.set(d, r2((dailyOutflow.get(d) || 0) + minMain));
      }
    }
  }
  const extraDebtBudget = Math.max(0, (+L.settings?.pay || 0) - totalMinDebt);
  if (extraDebtBudget > 0 && activeDebts.length) {
    for (let i = 1; i <= 30; i++) {
      const d = addDays(now, i);
      const targetDay = Math.min(ledgerDaysInMonth(monthOf(d)), fallbackDueDay);
      if (+d.slice(8, 10) === targetDay) {
        dailyOutflow.set(d, r2((dailyOutflow.get(d) || 0) + extraDebtBudget));
      }
    }
  }

  // C4: Expected salary inflow without duplicate counting between settings.autoSalary & carry income txs
  const carryIncomeMonthly = r2(
    (L.tx || [])
      .filter((t) => t.carry && classifyTx(L, t).isOperatingIncome && monthOf(t.date) === monthOf(now))
      .reduce((s, t) => s + txMain(L, t), 0)
  );
  const autoSalaryAmt = L.settings?.autoSalary
    ? (+L.settings?.autoSalaryAmt || +L.settings?.salary || 0)
    : (+L.settings?.salary || 0);
  const expectedSalary = carryIncomeMonthly > 0 ? carryIncomeMonthly : autoSalaryAmt;

  const payday = Math.min(31, Math.max(1, +(L.settings?.pd || 1)));
  const dailyInflow = new Map();
  if (expectedSalary > 0) {
    for (let i = 1; i <= 30; i++) {
      const d = addDays(now, i);
      const m = monthOf(d);
      const targetDay = Math.min(ledgerDaysInMonth(m), payday);
      if (+d.slice(8, 10) === targetDay) {
        const alreadyRecordedForMonth = (L.tx || []).some(
          (t) => classifyTx(L, t).isOperatingIncome && monthOf(t.date) === m && t.date <= now && txMain(L, t) >= expectedSalary * 0.5
        );
        if (!alreadyRecordedForMonth) {
          dailyInflow.set(d, r2((dailyInflow.get(d) || 0) + expectedSalary));
        }
      }
    }
  }

  let bal = startCash;
  let lowestBalance = startCash;
  let lowestDate = now;
  let firstDeficitDate = startCash < 0 ? now : null;
  let daysUntilDeficit = startCash < 0 ? 0 : null;

  for (let i = 1; i <= 30; i++) {
    const d = addDays(now, i);
    const w = wdWeights[dayOfWeek(d)] || 1;
    const incToday = dailyInflow.get(d) || 0;
    const fixToday = dailyOutflow.get(d) || 0;
    const varToday = avgDailyVar * w;
    bal = r2(bal + incToday - fixToday - varToday);
    if (bal < lowestBalance) {
      lowestBalance = bal;
      lowestDate = d;
    }
    if (firstDeficitDate == null && bal < 0) {
      firstDeficitDate = d;
      daysUntilDeficit = i;
    }
  }

  return {
    startCash,
    avgDailyVar: r2(avgDailyVar),
    upcomingBills14,
    upcomingBills30,
    seasonalMonthly: seasonalMonthlyTotal(L),
    projectedDay30Balance: bal,
    lowestBalance,
    lowestDate,
    firstDeficitDate,
    daysUntilDeficit,
  };
}

/**
 * 6. Unified Mathematical Debt Optimizer (Audit B6 / T18).
 * Delegates directly to runDebtPayoffSimulation in finance.js so UI and KPI stay identical.
 */
export function simulateDebtInterest(L, { monthlyPayment, strategy = "snowball", maxMonths, ignoreIncomeCapacity = true } = {}) {
  const sim = runDebtPayoffSimulation(L, {
    monthlyPayment,
    strategy,
    maxMonths,
    withPoints: false,
    ignoreIncomeCapacity,
  });
  return {
    months: sim.months,
    totalInterest: sim.totalInterest,
    paidOff: sim.paidOff,
    feasible: sim.feasible,
    schedule: sim.schedule,
  };
}

export function analyzeDebtMath(L, monthlyPayment) {
  const activeDebts = (L.debts || []).filter((d) => debtRemaining(d) > 0.01);
  if (!activeDebts.length) return null;
  const snow = simulateDebtInterest(L, { monthlyPayment, strategy: "snowball" });
  const aval = simulateDebtInterest(L, { monthlyPayment, strategy: "avalanche" });
  const interestSaved = snow.totalInterest != null && aval.totalInterest != null
    ? r2(Math.max(0, snow.totalInterest - aval.totalInterest))
    : 0;
  const recommended = interestSaved >= madAmt(L, 50) ? "avalanche" : "snowball";
  return {
    snowballMonths: snow.months,
    snowballInterest: snow.totalInterest,
    avalancheMonths: aval.months,
    avalancheInterest: aval.totalInterest,
    interestSaved,
    recommended,
  };
}

/**
 * 7. Explainable Opportunity-Cost Purchase / Installment Decision Simulator (Ch. 8, Audit B2, T16, T17).
 */
export function evaluatePurchaseDecision({ amount, months = 1, apr = 0, goalId = null, rep = {}, L, hl = {}, sci, daily = null, now = todayStr() }) {
  const val = r2(Math.max(0, +amount || 0));
  const instMonths = Math.max(1, Math.min(60, Math.round(+months || 1)));
  const annualApr = Math.max(0, +apr || 0);
  if (!(val > 0)) return null;

  const limits = L ? getHealthLimits(L) : HEALTH_LIMITS;
  const inc = rep.income || hl.income || hl.planningIncome || 0;

  // Ch. 8 / T16: Dedicated goal savings fund pays directly without touching operating Wants budget
  const fundedGoal = goalId && L?.goals
    ? L.goals.find((g) => g.id === goalId && (+g.saved || 0) >= val - 0.01)
    : null;
  if (fundedGoal) {
    return {
      amount: val,
      months: 1,
      apr: 0,
      monthlyOutlay: val,
      totalInstallmentCost: val,
      interestPct: 0,
      immediateCash: 0,
      interestCost: 0,
      postLiquid: r2(rep.liquidAssets ?? hl.liquidAssets ?? 0),
      runwayLostDays: 0,
      postRunwayDays: rep.runwayDays ?? null,
      newCommitRatio: hl.commitmentRatio ?? null,
      goalDelayMonths: 0,
      fundedFromGoal: fundedGoal,
      touchesWantsBudget: false,
      fitsRemainingWants: false,
      verdict: "safe",
      reasons: ["funded_from_goal"],
      waitPlan: null,
      safeTargetMonth: null,
      safeWeeklySave: 0,
    };
  }

  let monthlyOutlay = val;
  let interestCost = 0;
  if (instMonths > 1) {
    if (annualApr === 0) {
      monthlyOutlay = r2(val / instMonths);
      interestCost = 0;
    } else {
      const mRate = annualApr / 100 / 12;
      monthlyOutlay = r2((val * mRate) / (1 - Math.pow(1 + mRate, -instMonths)));
      interestCost = r2(Math.max(0, monthlyOutlay * instMonths - val));
    }
  }

  const totalInstallmentCost = instMonths > 1 ? r2(monthlyOutlay * instMonths) : val;
  const interestPct = val > 0 && interestCost > 0 ? r2((interestCost / val) * 100) : 0;

  const immediateCash = instMonths === 1 ? val : monthlyOutlay;
  const liquidAssets = rep.liquidAssets ?? hl.liquidAssets ?? 0;
  const dailyBurn = hl.burnBaseline > 0 ? hl.burnBaseline / 30 : Math.max(1, sci?.cashFlow?.avgDailyVar || madAmt(L, 100));

  const postLiquid = r2(Math.max(0, liquidAssets - immediateCash));
  const runwayLostDays = dailyBurn > 0 ? Math.max(0, Math.round(Math.min(liquidAssets, immediateCash) / dailyBurn)) : 0;
  const baseRunway = rep.runwayDays != null
    ? rep.runwayDays
    : (hl.emergencyMonths != null ? Math.round(hl.emergencyMonths * 30) : null);
  const postRunwayDays = baseRunway != null ? Math.max(0, baseRunway - runwayLostDays) : null;

  const curCommit = hl.commitmentTotal || 0;
  const newCommitTotal = instMonths > 1 ? r2(curCommit + monthlyOutlay) : curCommit;
  const newCommitRatio = inc > 0 ? r2((newCommitTotal / inc) * 100) : null;

  const wantsTarget = inc > 0 ? r2(inc * (limits.wantsGood / 100)) : 0;
  const currentWants = sci?.ratios?.wants ?? 0;
  const remainingWants = r2(Math.max(0, wantsTarget - currentWants));
  const fitsRemainingWants = inc > 0 && annualApr === 0 && (instMonths === 1 ? val <= remainingWants : (val <= remainingWants && monthlyOutlay <= remainingWants && (newCommitRatio == null || newCommitRatio <= limits.commitGood)));

  const monthlySurplus = inc > 0 ? Math.max(0, inc - (rep.spent || 0)) : 0;
  const avgGoalContrib = inc > 0 ? Math.max(inc * 0.1, monthlySurplus) : 0;
  const goalDelayMonths = avgGoalContrib > 0 ? r2(val / avgGoalContrib) : null;

  const reasons = [];
  let verdict = "safe"; // "safe" | "caution" | "defer"

  const isStructDef = Boolean(daily?.isStructuralDeficit || rep.daily?.isStructuralDeficit || sci?.hl?.isStructuralDeficit || hl?.isStructuralDeficit);
  if (isStructDef) {
    verdict = "defer";
    reasons.push("living_deficit");
  }
  if (rep.crisisActive) {
    verdict = "defer";
    reasons.push("crisis_active");
  }
  if (immediateCash > liquidAssets) {
    verdict = "defer";
    reasons.push("exceeds_cash");
  } else if (postRunwayDays != null && postRunwayDays < 30) {
    verdict = "defer";
    reasons.push("runway_below_30");
  } else if (sci?.cashFlow && (sci.cashFlow.firstDeficitDate || (sci.cashFlow.lowestBalance - immediateCash) < 0)) {
    verdict = verdict === "defer" ? "defer" : "caution";
    reasons.push("cash_crunch_30d");
  }

  // Ch. 8: Installment purchase requiring an interest-bearing loan (apr > 0) -> defer ("لا تشترِ الآن: يحتاج قرضاً بفائدة")
  if (instMonths > 1 && annualApr > 0) {
    verdict = "defer";
    reasons.push("interest_loan");
  }

  // Unified Ch. 7 limits: 50% caution, 65% defer (B2 / T17)
  if (instMonths > 1 && newCommitRatio != null && newCommitRatio > limits.commitWarn) {
    verdict = "defer";
    reasons.push("commit_over_limit");
  } else if (instMonths > 1 && newCommitRatio != null && newCommitRatio > limits.commitGood) {
    if (verdict === "safe") verdict = "caution";
    reasons.push("commit_above_50");
  }

  // Ch. 8: Cash exceeds remaining Wants -> Wait & Save 1..4 months from Wants ONLY if household is not in structural deficit / crisis
  let waitPlan = null;
  if (instMonths === 1 && inc > 0 && !fitsRemainingWants && wantsTarget > 0 && !isStructDef && !rep.crisisActive && hl.adequacyBand !== "deficit") {
    if (val <= wantsTarget * 4) {
      const saveRatePool = Math.max(remainingWants >= madAmt(L, 100) ? remainingWants : wantsTarget * 0.35, val / 4);
      const waitMonths = Math.min(4, Math.max(1, Math.ceil(val / saveRatePool)));
      waitPlan = { months: waitMonths, monthlySave: r2(val / waitMonths) };
      if (verdict === "safe") {
        verdict = "caution";
        reasons.push("save_wait_1_4m");
      }
    }
  }

  if (
    verdict === "safe"
    && !fitsRemainingWants
    && (runwayLostDays >= 15 || (inc > 0 && immediateCash > inc * ADVISOR_CONSTANTS.largePurchaseIncomeShare))
  ) {
    verdict = "caution";
    reasons.push("large_share");
  }

  if (!reasons.length) reasons.push(fitsRemainingWants ? "within_wants_budget" : "within_limits");

  const adeqBand = hl.adequacyBand;
  const safeWeeklySave = (isStructDef || rep.crisisActive || adeqBand === "deficit") ? 0 : r2(val / 12);

  return {
    amount: val,
    months: instMonths,
    apr: annualApr,
    monthlyOutlay,
    totalInstallmentCost,
    interestPct,
    immediateCash,
    interestCost,
    postLiquid,
    runwayLostDays,
    postRunwayDays,
    newCommitRatio,
    goalDelayMonths,
    fundedFromGoal: null,
    touchesWantsBudget: true,
    fitsRemainingWants,
    remainingWants,
    adequacyBand: adeqBand,
    verdict,
    reasons,
    waitPlan,
    safeTargetMonth: waitPlan ? addMonths(monthOf(now), waitPlan.months) : null,
    safeWeeklySave,
  };
}

/**
 * 8. Side-by-Side Purchase Funding Comparison Matrix (Cash vs 0% vs Interest).
 */
export function evaluatePurchaseComparison({ amount, months = 1, apr = 0, goalId = null, rep = {}, L, hl = {}, sci, daily = null, now = todayStr() }) {
  const val = r2(Math.max(0, +amount || 0));
  if (!(val > 0)) return [];
  const instM = +months > 1 ? Math.round(+months) : 6;
  const cmpApr = (+apr || 0) > 0 ? +apr : 12;
  const cash = evaluatePurchaseDecision({ amount: val, months: 1, apr: 0, goalId, rep, L, hl, sci, daily, now });
  const zero = evaluatePurchaseDecision({ amount: val, months: instM, apr: 0, goalId: null, rep, L, hl, sci, daily, now });
  const withApr = evaluatePurchaseDecision({ amount: val, months: instM, apr: cmpApr, goalId: null, rep, L, hl, sci, daily, now });
  return [
    { key: "cash", isCustomApr: false, ...cash },
    { key: "zero", isCustomApr: false, ...zero },
    { key: "apr", isCustomApr: (+apr || 0) > 0, ...withApr },
  ];
}

/**
 * 9. Silent Reserve Drain Analyzer over trailing 3 months.
 */
export function analyzeReserveDrain(L, month, now = todayStr()) {
  const months = [month, addMonths(month, -1), addMonths(month, -2)];
  let totalInflow3m = 0;
  let totalOutflow3m = 0;
  let monthsDrained = 0;
  let currentMonthDrain = 0;
  let curIn = 0;
  let curOut = 0;
  for (let i = 0; i < months.length; i++) {
    const m = months[i];
    const mt = monthTotals(L, m);
    const inflow = r2(mt.savingsInflow || 0);
    const outflow = r2((mt.reserveSpend || 0) + (mt.reserveWithdrawTransfer || 0));
    totalInflow3m = r2(totalInflow3m + inflow);
    totalOutflow3m = r2(totalOutflow3m + outflow);
    if (outflow > inflow + Math.max(0.05, madAmt(L, 1))) monthsDrained++;
    if (i === 0) {
      curIn = inflow;
      curOut = outflow;
      currentMonthDrain = r2(Math.max(0, outflow - inflow));
    }
  }
  const netDrain3m = r2(Math.max(0, totalOutflow3m - totalInflow3m));
  const isDraining = netDrain3m > 0 && (monthsDrained >= 2 || (currentMonthDrain > 0 && curOut >= Math.max(madAmt(L, 200), curIn * 1.5)));
  const avgMonthlyDrain = monthsDrained > 0 ? r2(netDrain3m / Math.max(1, monthsDrained)) : 0;
  return {
    totalInflow3m,
    totalOutflow3m,
    netDrain3m,
    monthsDrained,
    currentMonthDrain,
    avgMonthlyDrain,
    isDraining,
  };
}

/**
 * 10. Seasonal Readiness Analyzer (acc_sea vs seasonalMonthlyTotal).
 */
export function analyzeSeasonalReadiness(L, month, hl, now = todayStr()) {
  const enabled = L.cfg?.seasonalEnabled !== false;
  const monthlyRequired = seasonalMonthlyTotal(L);
  const seasonalBalance = r2(hl?.seasonalAssets ?? accountsView(L, { asOf: now })
    .filter((a) => !a.archived && a.type === "savings" && a.savingsKind === "seasonal" && a.balanceMain > 0)
    .reduce((s, a) => s + a.balanceMain, 0));
  if (!enabled || !(monthlyRequired > 0)) {
    return { enabled, monthlyRequired: 0, seasonalBalance, targetBuffer: 0, coverageMonths: null, behindGap: 0, pctOfTarget: 100, status: "disabled" };
  }
  const targetBuffer = r2(monthlyRequired * 6);
  const coverageMonths = r2(seasonalBalance / monthlyRequired);
  const behindGap = r2(Math.max(0, monthlyRequired * 3 - seasonalBalance));
  const pctOfTarget = targetBuffer > 0 ? Math.min(100, Math.round((seasonalBalance / targetBuffer) * 100)) : 100;
  const hasActivity = (hl?.income || 0) > 0 || seasonalBalance > 0 || (L.tx || []).length > 0;
  let status = "on_track";
  if (!hasActivity) status = "disabled";
  else if (coverageMonths < 1) status = "critical";
  else if (coverageMonths < 2.5) status = "behind";
  else if (coverageMonths >= 4.5) status = "ready";
  return {
    enabled,
    monthlyRequired,
    seasonalBalance,
    targetBuffer,
    coverageMonths,
    behindGap,
    pctOfTarget,
    status,
  };
}

/**
 * 11. Credit Card Liability, Interest-Trap & Fixed-Commitment Lock-in Analyzer.
 */
export function analyzeCreditAndDebtStructure(L, month, hl, debtMath, now = todayStr()) {
  const accs = accountsView(L, { asOf: now });
  const creditCards = accs.filter((a) => !a.archived && isLiabilityAccount(a.type) && a.balanceMain < -0.01);
  const creditCardDebt = r2(creditCards.reduce((s, a) => s + Math.abs(a.balanceMain), 0));

  const activeDebts = (L.debts || [])
    .map((d) => ({
      ...d,
      remMain: r2(toMain(L, debtRemaining(d), d.currency)),
      minPayMain: r2(toMain(L, +d.minPay || 0, d.currency)),
      monthlyInterestMain: r2(toMain(L, estimateMonthlyInterest(d), d.currency)),
    }))
    .filter((d) => d.remMain > 0.01);

  const curPay = +L.settings?.pay || 0;
  const totalMonthlyInterestMain = r2(activeDebts.reduce((s, d) => s + d.monthlyInterestMain, 0));
  const trappedDebts = activeDebts.filter((d) => {
    if (!(d.monthlyInterestMain > madAmt(L, 0.5))) return false;
    if (d.minPayMain > 0 && d.monthlyInterestMain >= d.minPayMain * 0.9) return true;
    return false;
  });
  const poolInterestTrap = activeDebts.length > 0 && curPay > 0 && totalMonthlyInterestMain >= curPay * 0.95;
  const topTrappedDebt = trappedDebts[0] || (poolInterestTrap ? [...activeDebts].sort((a, b) => b.monthlyInterestMain - a.monthlyInterestMain)[0] : null);

  const activeBills = (L.fixed || [])
    .filter((r) => !r.paused)
    .map((r) => ({ id: r.id, name: r.name, monthly: billMonthlyMain(L, r), isOptional: !!r.optional }))
    .filter((b) => b.monthly > 0);
  const pauseableBills = activeBills.filter((b) => b.isOptional).sort((a, b) => b.monthly - a.monthly);
  const activeBillsMonthly = r2(activeBills.reduce((s, b) => s + b.monthly, 0));
  const fixedBurdenTotal = r2(activeBillsMonthly + (hl?.monthlyDebt || 0));
  const inc = hl?.income || hl?.planningIncome || 0;
  const fixedBurdenPct = inc > 0 ? r2((fixedBurdenTotal / inc) * 100) : null;
  const isLockedIn = fixedBurdenPct != null && fixedBurdenPct >= 65;
  const canSwitchToAvalanche = Boolean(L.settings?.snow && debtMath?.recommended === "avalanche" && debtMath.interestSaved >= madAmt(L, 50));

  return {
    creditCards,
    creditCardDebt,
    hasCreditCardTrap: creditCardDebt > 0,
    activeDebtsCount: activeDebts.length,
    totalMonthlyInterestMain,
    hasInterestTrap: trappedDebts.length > 0 || poolInterestTrap,
    trappedDebts,
    topTrappedDebt,
    canSwitchToAvalanche,
    fixedBurdenTotal,
    fixedBurdenPct,
    isLockedIn,
    topPauseableBill: pauseableBills[0] || null,
  };
}

/**
 * 12. Goals Competition & Stale Receivables Aging Analyzer.
 */
export function analyzeGoalsAndLentHealth(L, liquidAssets, now = todayStr()) {
  const goalsPlan = analyzeGoalsPlan(L, now);
  const behindGoals = goalsPlan.filter((g) => !g.done && g.status === "behind" && g.shortfall > 0);
  const hasGoalConflict = behindGoals.length >= 2;
  const topPriorityGoal = behindGoals[0] || null;

  const lentActive = (L.lent || [])
    .map((l) => {
      const remMain = r2(toMain(L, Math.max(0, (+l.total || 0) - (+l.paid || 0) - (+l.writtenOff || 0)), l.currency));
      const isOverdue = Boolean(l.due && /^\d{4}-\d{2}-\d{2}$/.test(String(l.due)) && String(l.due) < now);
      const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(String(l.date || "")) ? String(l.date) : null;
      const ageDays = baseDate ? Math.max(0, dayDiff(baseDate, now)) : 0;
      const isStale = remMain > 0.01 && (isOverdue || ageDays >= 45);
      return { ...l, remMain, isOverdue, ageDays, isStale };
    })
    .filter((l) => l.remMain > 0.01);

  const staleItems = lentActive.filter((l) => l.isStale);
  const staleTotal = r2(staleItems.reduce((s, x) => s + x.remMain, 0));
  const totalLentOpen = r2(lentActive.reduce((s, x) => s + x.remMain, 0));
  const staleShareOfLiquid = liquidAssets > 0 ? Math.min(100, Math.round((staleTotal / liquidAssets) * 100)) : (staleTotal > 0 ? 100 : 0);

  return {
    goalsPlan,
    behindGoals,
    hasGoalConflict,
    topPriorityGoal,
    lentActiveCount: lentActive.length,
    totalLentOpen,
    staleItems,
    staleCount: staleItems.length,
    staleTotal,
    staleShareOfLiquid,
  };
}

/**
 * 13. Live Non-Mutating "What-If" Scenario Simulator.
 */
export function simulateWhatIfPlan(rep, L, month, { incomeDelta = 0, fixedCut = 0, extraDebtPay = 0 } = {}, now = todayStr()) {
  if (!rep || !L) return null;
  const hl = rep.sci?.hl || financialHealthMetrics(L, month, now);
  const limits = getHealthLimits(L);
  const baseInc = rep.income || hl.planningIncome || 0;
  const incD = Math.max(-baseInc, +incomeDelta || 0);
  const cutD = Math.max(0, +fixedCut || 0);
  const debtD = Math.max(0, +extraDebtPay || 0);

  const newInc = r2(baseInc + incD);
  const newSpent = r2(Math.max(0, (rep.spent || 0) - cutD));
  const newBurn = r2(Math.max(1, (hl.burnBaseline || 0) - cutD));
  const newLiquid = Math.max(0, rep.liquidAssets || 0);

  const newEmergMonths = hl.burnBaseline > 0 || cutD > 0 ? r2(newLiquid / newBurn) : hl.emergencyMonths;
  const targetEmgMonths = rep.sci?.volatility?.targetMonths || limits.emergencyOkMonths;
  const newRunwayDays = newEmergMonths != null ? Math.max(0, Math.round(newEmergMonths * 30)) : rep.runwayDays;

  const newSavingsRate = newInc > 0 ? r2(((newInc - newSpent - debtD) / newInc) * 100) : hl.savingsRate;
  const baseCommit = hl.commitmentTotal || 0;
  const newCommitTotal = Math.max(0, baseCommit - cutD + debtD);
  const newCommitRatio = newInc > 0 ? r2((newCommitTotal / newInc) * 100) : hl.commitmentRatio;

  const floorAmt = hl.living?.monthlyFloor || hl.living?.cycleFloor || 0;
  const newAfterCommit = r2(newInc - Math.max(0, (hl.monthlyFixed || 0) - cutD) - ((hl.monthlyDebt || 0) + debtD));
  const projectedAdequacy = floorAmt > 0
    ? r2(Math.max(0, newAfterCommit) / floorAmt)
    : hl.adequacyRatio;
  const newIsStructuralDeficit = newInc > 0 && floorAmt > 0 && newAfterCommit < floorAmt;
  const effSavRate = newIsStructuralDeficit && newInc > 0
    ? Math.min(newSavingsRate ?? 0, r2(((newAfterCommit - floorAmt) / newInc) * 100))
    : newSavingsRate;

  let projectedScore = rep.score;
  if (newInc > 0 || newSpent > 0 || newLiquid > 0) {
    let pts = 0;
    if (effSavRate != null) pts += Math.max(0, Math.min(35, Math.round(((effSavRate + 10) / 35) * 35)));
    else pts += 15;
    if (newEmergMonths != null) pts += Math.max(0, Math.min(30, Math.round((newEmergMonths / targetEmgMonths) * 30)));
    else pts += 10;
    if (newCommitRatio != null) pts += Math.max(0, Math.min(20, Math.round(((80 - newCommitRatio) / 50) * 20)));
    else pts += 15;
    const hasDeficit = (newInc > 0 && (newSpent + debtD) > newInc) || newIsStructuralDeficit;
    pts += hasDeficit ? 0 : 15;
    projectedScore = Math.max(0, Math.min(100, pts));
    if (newIsStructuralDeficit) projectedScore = Math.min(projectedScore, 44);
  }

  let baseDebtMonths = null;
  let projectedDebtMonths = null;
  let monthsSaved = 0;
  const activeDebts = (L.debts || []).filter((d) => debtRemaining(d) > 0.01);
  if (activeDebts.length) {
    const strategy = L.settings?.snow ? "snowball" : "avalanche";
    const basePay = +L.settings?.pay || (hl.monthlyDebt > 0 ? hl.monthlyDebt : Math.max(madAmt(L, 100), r2((baseInc || madAmt(L, 3000)) * 0.15)));
    const simBase = runDebtPayoffSimulation(L, { monthlyPayment: basePay, strategy, now });
    const simNew = runDebtPayoffSimulation(L, { monthlyPayment: basePay + debtD + Math.max(0, Math.round((incD + cutD) * 0.3)), strategy, now, planningIncomeOverride: newInc, fixedCutOverride: cutD });
    baseDebtMonths = simBase.months;
    projectedDebtMonths = simNew.months;
    if (baseDebtMonths != null && projectedDebtMonths != null && baseDebtMonths > projectedDebtMonths) {
      monthsSaved = baseDebtMonths - projectedDebtMonths;
    }
  }

  return {
    baseScore: rep.score,
    projectedScore,
    scoreDelta: rep.score != null && projectedScore != null ? projectedScore - rep.score : 0,
    baseRunwayDays: rep.runwayDays,
    projectedRunwayDays: newRunwayDays,
    runwayDelta: rep.runwayDays != null && newRunwayDays != null ? newRunwayDays - rep.runwayDays : 0,
    baseAdequacy: hl.adequacyRatio,
    projectedAdequacy,
    baseDebtMonths,
    projectedDebtMonths,
    monthsSaved,
    netMonthlyImpact: r2(incD + cutD - debtD),
  };
}

/**
 * Orchestrates all scientific analyses for a ledger & month.
 */
export function computeScientificAdvisory(L, month, now = todayStr()) {
  const hl = financialHealthMetrics(L, month, now);
  const volatility = computeIncomeVolatility(L, month, hl.burnBaseline, { now, isEarlyCycle: hl.isEarlyCycle });
  const ratios = computeRatiosAndStructure(L, month, hl);
  const { anomalies, creeps } = detectAnomaliesAndCreep(L, month, now);
  const leaks = detectMicroLeaks(L, month, now);
  const cashFlow = projectCashFlow30d(L, month, now);
  const curDebtPay = +L.settings?.pay || (hl.monthlyDebt > 0 ? hl.monthlyDebt : Math.max(madAmt(L, 100), r2((hl.income || hl.planningIncome || madAmt(L, 3000)) * 0.15)));
  const debtMath = analyzeDebtMath(L, curDebtPay);
  const adaptiveCoveragePct = volatility.targetAmount > 0
    ? Math.min(100, Math.round((hl.liquidAssets / volatility.targetAmount) * 100))
    : null;
  const reserveDrain = analyzeReserveDrain(L, month, now);
  const seasonal = analyzeSeasonalReadiness(L, month, hl, now);
  const creditAndDebt = analyzeCreditAndDebtStructure(L, month, hl, debtMath, now);
  const goalsAndLent = analyzeGoalsAndLentHealth(L, hl.liquidAssets, now);

  return {
    hl,
    volatility,
    adaptiveCoveragePct,
    ratios,
    anomalies,
    creeps,
    leaks,
    cashFlow,
    debtMath,
    reserveDrain,
    seasonal,
    creditAndDebt,
    goalsAndLent,
    living: hl.living,
    adequacyRatio: hl.adequacyRatio,
    adequacyBand: hl.adequacyBand,
    isStructuralDeficit: hl.isStructuralDeficit,
    shortfallMonthly: hl.shortfallMonthly,
  };
}
