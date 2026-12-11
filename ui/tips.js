// FlousPay v13.0 — ui/tips.js
// Scientific Rule-Based Financial Advisor & Diagnostic Hub Engine (Upgraded v13.1):
// * Top 3 priority verdicts in Summary + uncapped All Diagnostics & Domain Tabs (Liquidity, Debts, Habits, Lab)
// * Precision verdicts: Credit Card Trap, Negative-Amortization Interest Trap, Avalanche Switch, Silent Reserve Drain,
//   Fixed Burden Lock-in, Seasonal Readiness, Envelope Mode Switch, Goal Conflict, & Stale Receivables
// * Side-by-Side Purchase Matrix (Cash vs 0% vs Interest + Safe Month) & Live Non-Mutating "What-If" Lab
import {
  overview, categoryCapsStatus, envelopeState, weekdaySpendingSeries, goalProgress,
  getDebtFreeDate, accountsView, monthIncome, toMain, addMonths, addDays, todayStr, r2, rateRel,
  updateSettings, setBudgetMode, saveRecurring, groupOfCat, getHealthLimits, analyzeGoalsPlan,
  getCycleSurplusCandidate, dueAlerts, estimateMonthlyInterest, occurrences, spendFromGoal, newOpId,
} from "../finance.js";
import { ACCOUNT_TYPES, BUDGET_MODES, ADVISOR_CONSTANTS, ADEQUACY_BANDS, DEFAULT_MAIN_CURRENCY } from "../constants.js";
import { kvGet, kvSet } from "../store.js";
import { t, catName, esc, fmt, weekdayName, dayTxt, accName, pluralCount } from "./i18n.js";
import {
  computeScientificAdvisory, evaluatePurchaseDecision, evaluatePurchaseComparison, simulateWhatIfPlan,
} from "./advisorEngine.js";

const isLiabilityAccount = (type) => Boolean(ACCOUNT_TYPES.find((a) => a.id === type)?.liability);
const madAmt = (L, v) => r2(v * (L ? rateRel(L, DEFAULT_MAIN_CURRENCY, L.main || DEFAULT_MAIN_CURRENCY) : 1));
const DISMISS_WINDOW_MS = 14 * 864e5;
let sessionDismissedTips = {};
let persistedDismissLoaded = false;

function billMonthlyMain(L, r) {
  const cur = (L.accById?.get(r.account) || {}).currency || L.main;
  const v = toMain(L, +r.amount || 0, cur);
  if (r.freq === "weekly") return r2(v * (52 / 12));
  if (r.freq === "quarterly") return r2(v / 3);
  if (r.freq === "yearly") return r2(v / 12);
  return r2(v);
}

function isTipDismissed(tipId, level, dismissedMap = sessionDismissedTips) {
  const rec = dismissedMap && dismissedMap[tipId];
  if (!rec) return false;
  if (Date.now() - (+rec.at || 0) > DISMISS_WINDOW_MS) return false;
  if (level === "er" && rec.level !== "er") return false;
  return true;
}

export function analyzeFinancialTips(L, month, now = todayStr(), { dismissedTips = sessionDismissedTips } = {}) {
  if (!L) {
    return {
      score: null, status: "none", tips: [], urgentTips: [], allTips: [], hiddenTipsCount: 0,
      growthTips: [], allGrowthTips: [], celebrations: [], scenarios: [],
      crisisActive: false, crisisSuggested: false, alertSeverity: null,
      liquidAssets: 0, runwayDays: null, runwayMonths: null, survivalDaily: 0,
      recoverableTotal: 0, lentItems: [], billsAudit: { items: [], pauseableMonthly: 0, extraRunwayDays: 0 },
      debtRescue: null, roadmap: { step1Done: false, step2Done: false, step3Done: false, currentStep: 1 },
      domainStatus: { liquidity: "ok", debts: "ok", habits: "ok", seasonal: "ok" },
      diagnostics: null,
      income: 0, spent: 0, topFlexCat: null, bestLiquidAcc: null, sci: null, daily: null,
      isEarlyCycle: false, basis: "actual", surplus: null,
    };
  }

  const limits = getHealthLimits(L);
  const ov = overview(L, month, now);
  const sci = computeScientificAdvisory(L, month, now);
  const hl = sci.hl;
  const inc = ov.income;
  const spent = ov.totals.expense;
  const isEarlyCycle = !!hl.isEarlyCycle;
  const isStructuralDef = !!ov.daily?.isStructuralDeficit;

  const candidates = [];
  const celebrations = [];
  const scenarios = [];

  const accs = accountsView(L, { asOf: now });
  const bestLiquidAcc = accs
    .filter((a) => !a.archived && !isLiabilityAccount(a.type) && a.balanceMain > 0 && a.savingsKind !== "goal" && a.savingsKind !== "seasonal")
    .sort((a, b) => b.balanceMain - a.balanceMain)[0] || null;
  const negAcc = accs.find((a) => !a.archived && !isLiabilityAccount(a.type) && a.balanceMain < -0.01) || null;
  const hasNegativeCash = Boolean(negAcc);
  const liquidAssets = hl.liquidAssets;

  const bills = (L.fixed || []).map((r) => {
    const monthly = billMonthlyMain(L, r);
    const isOptional = Boolean(r.optional || groupOfCat(L, r.cat) === "personal");
    return { ...r, monthly, isOptional };
  });
  const activeBills = bills.filter((b) => !b.paused);
  const pauseableBills = activeBills.filter((b) => b.isOptional);
  const essentialBillsMonthly = r2(activeBills.filter((b) => !b.isOptional).reduce((s, b) => s + b.monthly, 0));
  const pauseableMonthly = r2(pauseableBills.reduce((s, b) => s + b.monthly, 0));

  const essentialBaseline = hl.burnBaseline > 0
    ? hl.burnBaseline
    : r2(essentialBillsMonthly + hl.monthlyDebt);
  const runwayMonths = essentialBaseline > 0 && liquidAssets > 0 ? r2(liquidAssets / essentialBaseline) : null;
  const runwayDays = runwayMonths != null ? Math.max(0, Math.round(runwayMonths * 30)) : null;

  let extraRunwayDays = 0;
  if (pauseableMonthly > 0 && hl.burnBaseline > 0 && liquidAssets > 0) {
    const curDays = (liquidAssets / hl.burnBaseline) * 30;
    const reducedBurn = Math.max(hl.burnBaseline * 0.35, hl.burnBaseline - pauseableMonthly);
    const newDays = (liquidAssets / reducedBurn) * 30;
    extraRunwayDays = Math.max(1, Math.round(newDays - curDays));
  }

  const prevIncs = [monthIncome(L, addMonths(month, -1)), monthIncome(L, addMonths(month, -2))].filter((v) => v > 0);
  const avgPrevInc = prevIncs.length ? prevIncs.reduce((a, b) => a + b, 0) / prevIncs.length : 0;
  const incomeDropPct = !isEarlyCycle && avgPrevInc > 0 && inc > 0 && inc < avgPrevInc * 0.7
    ? Math.round(((avgPrevInc - inc) / avgPrevInc) * 100)
    : 0;
  const incomeRaiseAmt = avgPrevInc > 0 && inc >= avgPrevInc * 1.15 ? r2(inc - avgPrevInc) : 0;

  const byCatEntries = Object.entries(ov.totals.byCat || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const topCatTxt = byCatEntries[0] ? catName(byCatEntries[0][0]) : "—";
  const topFlexEntry = byCatEntries.find(([k]) => groupOfCat(L, k) === "personal") || byCatEntries[0] || null;
  const topFlexCat = topFlexEntry ? { key: topFlexEntry[0], name: catName(topFlexEntry[0]), spent: topFlexEntry[1] } : null;

  // Priority 1: Basic living floor NOT guaranteed (structural deficit)
  if (isStructuralDef) {
    const planInc = ov.daily?.income || hl.planningIncome || inc;
    const topFix = [...activeBills].sort((a, b) => b.monthly - a.monthly)[0];
    const topPct = planInc > 0 && topFix ? Math.round((topFix.monthly / planInc) * 100) : 0;
    const floorAmt = ov.daily?.living?.cycleFloor || hl.living?.cycleFloor || 0;
    const defBody = topFix && topPct >= 25
      ? t("tipLivingDefTopB").replace("#", fmt(ov.daily.shortfallMonthly)).replace("$", fmt(floorAmt))
      : t("tipLivingDefB").replace("#", fmt(ov.daily.shortfallMonthly)).replace("$", fmt(floorAmt));
    candidates.push({
      id: "living_deficit",
      domain: "liquidity",
      priority: 1,
      level: "er",
      icon: "🛑",
      title: t("tipLivingDefT"),
      body: defBody,
      actionLabel: t("tipActFixed"),
      actionType: "tab:x",
      ...(!ov.daily?.living?.isCustom ? {
        secondaryActionLabel: t("tipCalibrateLiving"),
        secondaryActionType: "settings:detBud:livingProfileBox",
      } : {}),
    });
  }

  // Priority 2: Negative specific account / 30d cash crunch
  if (hasNegativeCash && !sci.cashFlow.firstDeficitDate) {
    candidates.push({
      id: "cash_crunch_30d",
      domain: "liquidity",
      priority: 2,
      level: "er",
      icon: "⚠️",
      title: t("sciNegAccT"),
      body: t("sciNegAccB")
        .replace("#", accName(negAcc))
        .replace("$", fmt(Math.abs(negAcc.balanceMain))),
      actionLabel: t("advActAccounts"),
      actionType: "tab:b",
    });
  } else if (hasNegativeCash || (sci.cashFlow.firstDeficitDate && (inc > 0 || spent > 0 || sci.cashFlow.upcomingBills30 > 0))) {
    const daysLeft = sci.cashFlow.daysUntilDeficit ?? 0;
    const deficitDate = sci.cashFlow.firstDeficitDate || now;
    const deficitAmt = sci.cashFlow.firstDeficitDate
      ? Math.abs(sci.cashFlow.lowestBalance)
      : Math.abs(negAcc.balanceMain);
    candidates.push({
      id: "cash_crunch_30d",
      domain: "liquidity",
      priority: 2,
      level: hasNegativeCash || daysLeft <= 14 ? "er" : "wa",
      icon: "⏳",
      title: t("sciCash30T"),
      body: t("sciCashCrunch")
        .replace("#", deficitDate)
        .replace("$", fmt(deficitAmt)),
    });
  }

  // Priority 3: Bills or debt installments due within 7 days exceeding operating cash
  const horizonEnd = addDays(now, ADVISOR_CONSTANTS.dueBillHorizonDays);
  const dueDebtsAll = dueAlerts(L, now, ADVISOR_CONSTANTS.dueBillHorizonDays);
  const overdueDebts = dueDebtsAll.filter((d) => d.daysDelta < 0);
  const upcomingDue7 = [];
  for (const d of dueDebtsAll) {
    if (d.daysDelta < 0 || d.daysDelta > ADVISOR_CONSTANTS.dueBillHorizonDays) continue;
    const rawDebt = (L.debts || []).find((x) => x.id === d.id);
    const dueAmt = rawDebt && (+rawDebt.minPay || 0) > 0
      ? r2(toMain(L, +rawDebt.minPay, rawDebt.currency))
      : r2(toMain(L, d.remaining, d.currency));
    if (dueAmt > 0) {
      upcomingDue7.push({ kind: "debt", id: d.id, name: d.name, due: d.due, amt: dueAmt, daysDelta: d.daysDelta });
    }
  }
  for (const r of L.fixed || []) {
    if (r.paused) continue;
    const acc = L.accById?.get(r.account);
    const amt = r2(toMain(L, +r.amount || 0, acc?.currency || L.main));
    if (!(amt > 0)) continue;
    const occ = occurrences(r, addDays(now, -1), horizonEnd, 10);
    for (const dt of occ) {
      if (dt < now || dt > horizonEnd) continue;
      const daysDelta = Math.max(0, Math.round((new Date(dt) - new Date(now)) / 864e5));
      upcomingDue7.push({ kind: "bill", id: r.id, name: r.name, due: dt, amt, daysDelta });
    }
  }
  upcomingDue7.sort((a, b) => a.daysDelta - b.daysDelta || b.amt - a.amt);
  const totalDue7 = r2(upcomingDue7.reduce((s, x) => s + x.amt, 0));
  if (upcomingDue7.length && sci.cashFlow.startCash < totalDue7) {
    const top7 = upcomingDue7[0];
    const gap = r2(Math.max(0, totalDue7 - sci.cashFlow.startCash));
    candidates.push({
      id: top7.kind === "debt" ? `debt_due_7d_${top7.id}` : "bills_due_7d",
      domain: top7.kind === "debt" ? "debts" : "liquidity",
      priority: 3,
      level: top7.daysDelta <= 2 ? "er" : "wa",
      icon: "⏰",
      title: top7.name,
      body: t("sciCashDueGap")
        .replace("#", fmt(top7.amt))
        .replace("$", String(top7.daysDelta))
        .replace("@", fmt(sci.cashFlow.startCash))
        .replace("¤", fmt(gap)),
      actionLabel: t(top7.kind === "debt" ? "tipActDebts" : "tipActFixed"),
      actionType: top7.kind === "debt" ? "tab:d" : "tab:x",
    });
  }

  // NEW Verdict: Credit Card Liability Trap
  if (sci.creditAndDebt?.hasCreditCardTrap) {
    candidates.push({
      id: "credit_card_trap",
      domain: "debts",
      priority: 3,
      level: "er",
      icon: "💳",
      title: t("advCreditCardT"),
      body: t("advCreditCardB").replace("#", fmt(sci.creditAndDebt.creditCardDebt)),
      actionLabel: t("advActAccounts"),
      actionType: "tab:b",
    });
  }

  // NEW Verdict: Negative Amortization / Debt Interest Trap
  if (sci.creditAndDebt?.hasInterestTrap && sci.creditAndDebt.topTrappedDebt) {
    const td = sci.creditAndDebt.topTrappedDebt;
    candidates.push({
      id: "debt_interest_trap",
      domain: "debts",
      priority: 3,
      level: "er",
      icon: "🔥",
      title: t("advInterestTrapT"),
      body: t("advInterestTrapB")
        .replace("#", td.name)
        .replace("$", fmt(td.monthlyInterestMain, L.main)),
      actionLabel: t("tipActDebts"),
      actionType: "tab:d",
    });
  }

  // Priority 4: Overdue debts / high-APR debt / Debt Strategy Mismatch / Debt Plan
  if (overdueDebts.length) {
    const topOver = overdueDebts[0];
    candidates.push({
      id: `debt_overdue_${topOver.id}`,
      domain: "debts",
      priority: 4,
      level: "er",
      icon: "⏰",
      title: topOver.name,
      body: `${topOver.due} · ${fmt(topOver.remaining, topOver.currency)}`,
      actionLabel: t("tipActDebts"),
      actionType: "tab:d",
    });
  }

  const activeDebts = (L.debts || [])
    .map((d) => ({
      ...d,
      remMain: r2(toMain(L, Math.max(0, (+d.total || 0) - (+d.paid || 0)), d.currency)),
      monthlyInterest: estimateMonthlyInterest(d),
    }))
    .filter((d) => d.remMain > 0.01);

  let debtRescue = null;
  if (activeDebts.length) {
    const totalDebt = r2(activeDebts.reduce((s, d) => s + d.remMain, 0));
    const curPay = +L.settings?.pay || 0;
    const estPay = curPay > 0 ? curPay : Math.max(madAmt(L, 100), r2((inc > 0 ? inc * (ADVISOR_CONSTANTS.defaultPaySelfPct / 100) : totalDebt / 12)));
    const snowPlan = getDebtFreeDate(L, { monthlyPayment: estPay, strategy: "snowball", now });
    const avalPlan = getDebtFreeDate(L, { monthlyPayment: estPay, strategy: "avalanche", now });
    const boostAmt = Math.max(madAmt(L, 100), r2(pauseableMonthly > 0 ? pauseableMonthly : estPay * 0.2));
    const boostPlan = getDebtFreeDate(L, { monthlyPayment: estPay + boostAmt, strategy: "snowball", now });
    const snowFirst = [...activeDebts].sort((a, b) => a.remMain - b.remMain)[0];
    const avalFirst = [...activeDebts].sort((a, b) => (+b.apr || 0) - (+a.apr || 0) || a.remMain - b.remMain)[0];
    debtRescue = {
      count: activeDebts.length,
      totalDebt,
      curPay,
      snowEnabled: !!L.settings?.snow,
      snowFirst,
      avalFirst,
      hasAprDiff: activeDebts.some((d) => (+d.apr || 0) > 0),
      snowMonths: snowPlan.months,
      avalMonths: avalPlan.months,
      boostAmt,
      boostMonths: boostPlan.months,
      monthsSaved: snowPlan.months && boostPlan.months && snowPlan.months > boostPlan.months ? snowPlan.months - boostPlan.months : 0,
      math: sci.debtMath,
    };

    const highApr = activeDebts.find((d) => (+d.apr || 0) >= 12);
    if (highApr) {
      candidates.push({
        id: "high_apr_debt",
        domain: "debts",
        priority: 4,
        level: (+highApr.apr || 0) >= 20 ? "er" : "wa",
        icon: "💳",
        title: highApr.name,
        body: `${t("dAprLbl")}: ${highApr.apr}% · ${fmt(highApr.monthlyInterest, highApr.currency)}/${t("month")}`,
        actionLabel: t("tipActDebts"),
        actionType: "tab:d",
      });
    } else if (!(curPay > 0)) {
      candidates.push({
        id: "debt_plan",
        domain: "debts",
        priority: 7,
        level: "info",
        icon: "💳",
        title: t("tipDebtPlanT"),
        body: t("tipDebtPlanB").replace("#", fmt(totalDebt)),
        actionLabel: t("tipActDebts"),
        actionType: "tab:d",
      });
    }

    // NEW Verdict: Snowball vs Avalanche Strategy Mismatch with 1-click switch
    if (sci.creditAndDebt?.canSwitchToAvalanche && sci.debtMath) {
      candidates.push({
        id: "debt_strategy_mismatch",
        domain: "debts",
        priority: 4,
        level: "wa",
        icon: "🧭",
        title: t("advAvalMatchT"),
        body: t("advAvalMatchB").replace("#", fmt(sci.debtMath.interestSaved)),
        actionLabel: t("advDebtApplyAval").replace("#", fmt(sci.debtMath.interestSaved)),
        actionType: "action:avalanche",
      });
    }
  } else if ((L.debts || []).some((d) => (+d.paid || 0) > 0)) {
    celebrations.push({ id: "cel_debt_free", icon: "🏆", title: t("dfDone") });
  }

  // Priority 5: Critical Emergency Fund & Silent Reserve Drain
  const targetEmgMonths = sci.volatility.targetMonths || limits.emergencyOkMonths;
  const isTightAdequacy = hl.adequacyRatio != null && hl.adequacyRatio >= ADEQUACY_BANDS.tightMin && hl.adequacyRatio < ADEQUACY_BANDS.comfortableMin;
  if (hl.emergencyMonths != null && hl.burnBaseline > 0) {
    if (hl.emergencyMonths < limits.emergencyMinMonths) {
      const firstMonthAmt = fmt(r2(hl.burnBaseline));
      const fullTargetAmt = fmt(r2(hl.burnBaseline * targetEmgMonths));
      candidates.push({
        id: "emerg_critical",
        domain: "liquidity",
        priority: 5,
        level: "er",
        icon: "🛡️",
        title: t("tipEmgLowT"),
        body: isTightAdequacy
          ? t("tipEmgTightB").replace("#", firstMonthAmt).replace("$", fmt(liquidAssets))
          : t("tipEmgLowB").replace("#", hl.emergencyMonths.toFixed(1)).replace("@", String(targetEmgMonths)).replace("$", fullTargetAmt),
        actionLabel: t("tipActGoals"),
        actionType: "tab:g",
      });
    } else if (hl.emergencyMonths < targetEmgMonths) {
      candidates.push({
        id: "emerg_low",
        domain: "liquidity",
        priority: 7,
        level: "wa",
        icon: "🛡️",
        title: t("tipEmgLowT"),
        body: t("tipEmgLowB").replace("#", hl.emergencyMonths.toFixed(1)).replace("@", String(targetEmgMonths)).replace("$", fmt(r2(hl.burnBaseline * targetEmgMonths))),
        actionLabel: t("tipActGoals"),
        actionType: "tab:g",
      });
    } else {
      celebrations.push({
        id: "cel_emerg_ok",
        icon: "🛡️",
        title: t("tipEmgOkT"),
        body: t("tipEmgOkB").replace("#", hl.emergencyMonths.toFixed(1)),
      });
    }
  }

  // NEW Verdict: Silent Reserve Drain
  if (sci.reserveDrain?.isDraining && !isStructuralDef) {
    candidates.push({
      id: "reserve_drain",
      domain: "liquidity",
      priority: 5,
      level: "wa",
      icon: "💧",
      title: t("advReserveDrainT"),
      body: t("advReserveDrainB")
        .replace("#", fmt(sci.reserveDrain.netDrain3m))
        .replace("$", fmt(sci.reserveDrain.avgMonthlyDrain)),
      actionLabel: t("tipActGoals"),
      actionType: "tab:g",
    });
  }

  // NEW Verdict: Fixed Burden Lock-in (when fixed + debts >= 65% and optional bills exist)
  if (sci.creditAndDebt?.isLockedIn && sci.creditAndDebt.topPauseableBill && !isStructuralDef) {
    candidates.push({
      id: "fixed_lock_in",
      domain: "debts",
      priority: 5,
      level: "wa",
      icon: "🔒",
      title: t("advFixedLockT"),
      body: t("advFixedLockB")
        .replace("#", String(Math.round(sci.creditAndDebt.fixedBurdenPct)))
        .replace("$", sci.creditAndDebt.topPauseableBill.name)
        .replace("@", String(extraRunwayDays || 1)),
      actionLabel: t("tipActFixed"),
      actionType: "tab:x",
    });
  }

  // Priority 2/6: No income or income drop (>= 30%)
  const hasCycleIncome = (ov.daily?.actualCycleIncome > 0) || (ov.daily?.income > 0);
  const hasConfiguredSalary = Boolean((L.settings?.autoSalary && +L.settings?.autoSalaryAmt > 0) || (+L.settings?.salary > 0));
  if (!(inc > 0) && !hasCycleIncome && !hasConfiguredSalary && !isEarlyCycle && !(hl.planningIncome > 0)) {
    candidates.push({
      id: "no_income",
      domain: "liquidity",
      priority: 6,
      level: "wa",
      icon: "💵",
      title: t("tipNoIncT"),
      body: t("tipNoIncB"),
      actionLabel: t("tipNoIncAct"),
      actionType: "settings:detBud",
    });
  } else if (incomeDropPct >= 30) {
    candidates.push({
      id: "income_drop",
      domain: "liquidity",
      priority: 2,
      level: "er",
      icon: "📉",
      title: t("advIncomeDropT"),
      body: t("advIncomeDropB").replace("#", String(incomeDropPct)),
    });
  }

  // Savings Rate & Pace
  if (inc > 0 && !isEarlyCycle && !isStructuralDef) {
    if (hl.savingsRate < 0) {
      candidates.push({
        id: "deficit",
        domain: "habits",
        priority: 6,
        level: "er",
        icon: "🚨",
        title: t("tipDeficitT"),
        body: t("tipDeficitB").replace("#", fmt(spent - inc)).replace("$", topCatTxt),
        actionLabel: t("tipActBudget"),
        actionType: "modal:budget",
      });
    } else if (hl.savingsRate < limits.savingsWarn) {
      candidates.push({
        id: "low_savings",
        domain: "habits",
        priority: 7,
        level: "wa",
        icon: "⚖️",
        title: t("tipLowSavT"),
        body: t("tipLowSavB").replace("#", hl.savingsRate.toFixed(0)).replace("$", topCatTxt),
      });
    } else if (hl.savingsRate >= limits.savingsGood) {
      celebrations.push({
        id: "cel_good_sav",
        icon: "🌟",
        title: t("tipGoodSavT"),
        body: t("tipGoodSavB").replace("#", hl.savingsRate.toFixed(0)).replace("$", fmt(inc - spent)),
      });
    }
  }

  if (!isEarlyCycle && !isStructuralDef && ov.forecast?.applicable && ov.forecast.income > 0 && ov.forecast.diff < -1) {
    const safeDay = ov.daily?.perDay != null ? fmt(ov.daily.perDay) : fmt(0);
    candidates.push({
      id: "pace_over",
      domain: "habits",
      priority: 6,
      level: "er",
      icon: "⏱️",
      title: t("tipPaceOverT"),
      body: t("tipPaceOverB").replace("#", fmt(Math.abs(ov.forecast.diff))).replace("$", safeDay),
    });
  }

  const overHits = [];
  if (L.cfg?.mode === BUDGET_MODES.envelope) {
    const env = envelopeState(L, month);
    for (const r of env.rows || []) {
      const cap = r2(Math.max(0, r.rolloverIn) + r.assigned);
      if (cap > 0) {
        const pct = Math.round((r.spent / cap) * 100);
        if (pct >= 85) overHits.push({ cat: r.cat, pct });
      }
    }
    overHits.sort((a, b) => b.pct - a.pct);
  } else {
    for (const c of categoryCapsStatus(L, month)) {
      if (c.pct >= 85) overHits.push({ cat: c.cat, pct: Math.round(c.pct) });
    }
  }
  if (overHits.length) {
    const topHit = overHits[0];
    candidates.push({
      id: "cap_warn",
      domain: "habits",
      priority: 6,
      level: topHit.pct > 100 ? "er" : "wa",
      icon: "🔔",
      title: t("tipCapWarnT"),
      body: t("tipCapWarnB").replace("#", catName(topHit.cat)).replace("$", String(topHit.pct)),
      actionLabel: t("tipActBudget"),
      actionType: L.cfg?.mode === BUDGET_MODES.envelope ? "settings:detBud" : "modal:budget",
    });
  }

  // NEW Verdict: Envelope Mode Recommendation when split mode leaks or repeatedly hits caps
  if (L.cfg?.mode !== BUDGET_MODES.envelope && (overHits.length >= 2 || (overHits.length >= 1 && sci.leaks.length >= 1))) {
    const hitNames = overHits.slice(0, 2).map((h) => catName(h.cat)).join(t("listSep")) || topCatTxt;
    candidates.push({
      id: "switch_envelope",
      domain: "habits",
      priority: 6,
      level: "info",
      icon: "✉️",
      title: t("advEnvelopeSwitchT"),
      body: t("advEnvelopeSwitchB").replace("#", hitNames),
      actionLabel: t("advEnvelopeApplyBtn"),
      actionType: "action:envelope",
    });
  }

  if (hl.commitmentRatio != null && hl.commitmentRatio > limits.commitGood && !isStructuralDef) {
    const isDanger = hl.commitmentRatio > limits.commitWarn;
    candidates.push({
      id: isDanger ? "debt_spiral" : "commit_high",
      domain: "debts",
      priority: isDanger ? 4 : 6,
      level: isDanger ? "er" : "wa",
      icon: "📌",
      title: t(isDanger ? "advDebtSpiralT" : "tipCommitHighT"),
      body: t(isDanger ? "advDebtSpiralB" : "tipCommitHighB").replace("#", Math.round(hl.commitmentRatio).toString()),
      actionLabel: t("tipActFixed"),
      actionType: "tab:x",
    });
  }

  if (sci.anomalies.length) {
    const topAnom = sci.anomalies[0];
    const msgKey = topAnom.kind === "one_off" ? "sciAnomOneOff" : "sciAnomHabit";
    candidates.push({
      id: `anom_${topAnom.cat}`,
      domain: "habits",
      priority: 6,
      level: topAnom.zScore >= 2.2 ? "er" : "wa",
      icon: "🔬",
      title: t("sciAnomT").replace("#", catName(topAnom.cat)),
      body: t(msgKey).replace("$", String(topAnom.pctAboveMean)).replace("@", topAnom.zScore.toFixed(1)),
    });
  }

  // NEW Verdict: Seasonal Fund Readiness
  if ((sci.seasonal?.status === "critical" || sci.seasonal?.status === "behind") && !isStructuralDef) {
    candidates.push({
      id: "seasonal_behind",
      domain: "liquidity",
      priority: 6,
      level: sci.seasonal.status === "critical" ? "wa" : "info",
      icon: "🐑",
      title: t("advSeasonalBehindT"),
      body: t("advSeasonalBehindB")
        .replace("#", fmt(sci.seasonal.seasonalBalance))
        .replace("$", String(sci.seasonal.coverageMonths))
        .replace("@", fmt(sci.seasonal.monthlyRequired)),
      actionLabel: t("tipActGoals"),
      actionType: "tab:g",
    });
  } else if (sci.seasonal?.status === "ready") {
    celebrations.push({
      id: "cel_seasonal_ok",
      icon: "🐑",
      title: t("advSeasonalOkT"),
      body: t("advSeasonalOkB").replace("#", String(sci.seasonal.coverageMonths)),
    });
  }

  // Quick Cash Receivables & Stale Receivables Aging
  const lentItems = (L.lent || [])
    .map((l) => ({
      ...l,
      remMain: r2(toMain(L, Math.max(0, (+l.total || 0) - (+l.paid || 0) - (+l.writtenOff || 0)), l.currency)),
    }))
    .filter((l) => l.remMain > 0.01)
    .sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999") || b.remMain - a.remMain);
  const recoverableTotal = r2(lentItems.reduce((s, x) => s + x.remMain, 0));
  if (recoverableTotal > 0 && ((inc > 0 && spent > inc) || (runwayDays != null && runwayDays < 45))) {
    candidates.push({
      id: "lent_recover",
      domain: "debts",
      priority: 6,
      level: "wa",
      icon: "🤝",
      title: t("advLentCardT"),
      body: t("advLentCardB").replace("#", fmt(recoverableTotal)).replace("$", pluralCount(lentItems.length, "item")),
      actionLabel: t("advLentAct"),
      actionType: "tab:lent",
    });
  }
  if (sci.goalsAndLent?.staleCount > 0) {
    candidates.push({
      id: "lent_stale",
      domain: "debts",
      priority: 6,
      level: "wa",
      icon: "⌛",
      title: t("advLentStaleT"),
      body: t("advLentStaleB")
        .replace("#", pluralCount(sci.goalsAndLent.staleCount, "loan"))
        .replace("$", fmt(sci.goalsAndLent.staleTotal))
        .replace("@", String(sci.goalsAndLent.staleShareOfLiquid)),
      actionLabel: t("advLentAct"),
      actionType: "tab:lent",
    });
  }

  // Priority 7: Goal delays & Goal Conflict
  const goalsPlan = sci.goalsAndLent?.goalsPlan || analyzeGoalsPlan(L, now);
  const delayedGoal = goalsPlan.find((g) => g.status === "behind" && g.shortfall > 0);
  if (delayedGoal && !isStructuralDef) {
    candidates.push({
      id: `goal_delay_${delayedGoal.id}`,
      domain: "liquidity",
      priority: 7,
      level: "info",
      icon: "🎯",
      title: delayedGoal.name,
      body: t("goalShortfallHint").replace("#", fmt(delayedGoal.shortfall)),
      actionLabel: t("tipActGoals"),
      actionType: "tab:g",
    });
  }
  if (sci.goalsAndLent?.hasGoalConflict && sci.goalsAndLent.topPriorityGoal && !isStructuralDef) {
    candidates.push({
      id: "goal_conflict",
      domain: "liquidity",
      priority: 7,
      level: "info",
      icon: "🔀",
      title: t("advGoalConflictT"),
      body: t("advGoalConflictB")
        .replace("#", String(sci.goalsAndLent.behindGoals.length))
        .replace("$", sci.goalsAndLent.topPriorityGoal.name),
      actionLabel: t("tipActGoals"),
      actionType: "tab:g",
    });
  }

  // Priority 8: End-of-cycle unallocated surplus sweep
  const surplus = !isStructuralDef ? getCycleSurplusCandidate(L, month, now) : null;
  if (surplus) {
    candidates.push({
      id: "cycle_surplus",
      domain: "liquidity",
      priority: 8,
      level: "info",
      icon: "✨",
      title: t("advSurplusT"),
      body: t("advSurplusB").replace("#", fmt(surplus.remaining)),
      actionLabel: t("advSurplusAct"),
      actionType: "sweep:surplus",
    });
  }

  // Ch. 9 Contextual Scenarios
  if (ov.totals.reserveSpend > 0) {
    const monthlyRebuild = r2(Math.max(madAmt(L, 100), ov.totals.reserveSpend / 5));
    scenarios.push({
      id: "scen_rebuild",
      icon: "🛡️",
      title: t("scenRebuildT"),
      body: t("scenRebuildB").replace("#", fmt(ov.totals.reserveSpend)).replace("$", fmt(monthlyRebuild)),
    });
  }
  if (incomeDropPct >= 30 || L.settings?.crisisMode) {
    const freezeRank = { low: 0, medium: 1, high: 2 };
    const freezeList = goalsPlan
      .filter((g) => !g.done)
      .sort((a, b) => (freezeRank[a.priority] ?? 1) - (freezeRank[b.priority] ?? 1));
    const freezeNames = freezeList.slice(0, 2).map((g) => g.name).join(t("listSep"));
    scenarios.push({
      id: "scen_drop",
      icon: "🚨",
      title: t("scenDropT"),
      body: t("scenDropB").replace("#", freezeNames || "—"),
    });
  }
  if (incomeRaiseAmt > 0) {
    const saveAdd = r2(incomeRaiseAmt * ADVISOR_CONSTANTS.raiseSaveShare);
    const funAdd = r2(incomeRaiseAmt * ADVISOR_CONSTANTS.raiseLifestyleShare);
    scenarios.push({
      id: "scen_raise",
      icon: "📈",
      title: t("scenRaiseT"),
      body: t("scenRaiseB").replace("#", fmt(incomeRaiseAmt)).replace("$", fmt(saveAdd)).replace("@", fmt(funAdd)),
    });
  }
  if (ov.totals.extraIncome > 0) {
    const saveShare = r2(ov.totals.extraIncome * ADVISOR_CONSTANTS.extraIncomeSaveShare);
    const funShare = r2(ov.totals.extraIncome * ADVISOR_CONSTANTS.extraIncomeFunShare);
    scenarios.push({
      id: "scen_extra",
      icon: "🎁",
      title: t("scenExtraT"),
      body: t("scenExtraB").replace("#", fmt(ov.totals.extraIncome)).replace("$", fmt(saveShare)).replace("@", fmt(funShare)),
    });
  }

  // Filter dismissed tips & sort; keep top 3 in `tips` for Level 2 summary + expose uncapped `allTips`
  const levelRank = { er: 0, wa: 1, info: 2, ok: 3 };
  const visible = candidates
    .filter((c) => !isTipDismissed(c.id, c.level, dismissedTips))
    .sort((a, b) => (a.priority - b.priority) || ((levelRank[a.level] ?? 9) - (levelRank[b.level] ?? 9)));
  const tips = visible.slice(0, ADVISOR_CONSTANTS.maxAdvisorMessages);
  const hiddenTipsCount = Math.max(0, visible.length - tips.length);

  const growthTips = [];
  for (const cr of sci.creeps) {
    growthTips.push({
      id: `creep_${cr.cat}`, level: "wa", icon: "🪜",
      title: t("sciCreepT").replace("#", catName(cr.cat)),
      body: t("sciCreepB").replace("$", String(cr.growthPct)).replace("¤", fmt(cr.deltaMonthly)),
    });
  }
  for (const lk of sci.leaks.slice(0, 3)) {
    const lbl = lk.isCategory ? catName(lk.cat) : lk.label;
    growthTips.push({
      id: `leak_${lk.label}`, level: "info", icon: "☕",
      title: t("sciLeakT").replace("#", lbl),
      body: t("sciLeakB").replace("$", String(lk.count30d)).replace("#", fmt(lk.monthlyCost)).replace("@", fmt(lk.annualCost)).replace("¤", fmt(lk.annualSaved30Pct)),
    });
  }
  const wk = weekdaySpendingSeries(L, month);
  if (wk.peak && wk.peak.pctOfTotal >= 28 && wk.total > 0) {
    growthTips.push({
      id: "peak_day", level: "info", icon: "📅",
      title: t("tipPeakDayT"),
      body: t("tipPeakDayB").replace("#", weekdayName(wk.peak.jsDay)).replace("$", Math.round(wk.peak.pctOfTotal).toString()),
    });
  }

  const activeGoals = (L.goals || []).map((g) => ({ ...g, ...goalProgress(g) })).filter((g) => !g.done);
  if (activeGoals.some((g) => g.pct >= 75 && g.remaining > 0)) {
    const nearGoal = activeGoals.find((g) => g.pct >= 75 && g.remaining > 0);
    celebrations.push({
      id: `cel_goal_${nearGoal.id}`,
      icon: "🎯",
      title: t("tipGoalNearT"),
      body: t("tipGoalNearB").replace("#", nearGoal.name).replace("$", Math.round(nearGoal.pct).toString()).replace("@", fmt(nearGoal.remaining)),
    });
  }

  const crisisActive = !!L.settings?.crisisMode;
  const crisisSuggested = (!isEarlyCycle && inc > 0 && spent > inc) || incomeDropPct >= 30
    || (hl.commitmentRatio != null && hl.commitmentRatio > limits.commitWarn)
    || (runwayDays != null && runwayDays < 30);
  const remDays = Math.max(1, ov.daily?.days || 30);
  const pendingEss = ov.forecast?.applicable ? Math.min(essentialBillsMonthly, ov.forecast.pendingBills || 0) : 0;
  const survivalPool = inc > 0
    ? Math.max(0, (inc - spent) - pendingEss)
    : Math.max(0, liquidAssets * (remDays / Math.max(30, runwayDays || 30)) - pendingEss);
  const survivalDaily = r2(survivalPool / remDays);

  const step1Done = (inc > 0 || spent > 0) && !(inc > 0 && spent > inc) && incomeDropPct < 30 && (runwayDays == null || runwayDays >= 14);
  const step2Done = step1Done && (hl.commitmentRatio == null || hl.commitmentRatio <= limits.commitGood) && (activeDebts.length === 0 || (+L.settings?.pay || 0) > 0);
  const step3Done = step2Done && (hl.emergencyMonths == null || hl.emergencyMonths >= targetEmgMonths) && (L.goals || []).length > 0;
  const currentStep = !step1Done ? 1 : !step2Done ? 2 : 3;

  let score = null;
  if (inc > 0 || spent > 0 || liquidAssets > 0) {
    let pts = 0;
    const effSavRate = hl.isStructuralDeficit && hl.planningIncome > 0 && hl.shortfallMonthly > 0
      ? Math.min(hl.savingsRate ?? 0, r2((-hl.shortfallMonthly / hl.planningIncome) * 100))
      : hl.savingsRate;
    if (effSavRate != null) pts += Math.max(0, Math.min(35, Math.round(((effSavRate + 10) / 35) * 35)));
    else if (inc === 0 && spent === 0) pts += 15;
    if (hl.emergencyMonths != null) pts += Math.max(0, Math.min(30, Math.round((hl.emergencyMonths / targetEmgMonths) * 30)));
    else pts += 10;
    if (hl.commitmentRatio != null) pts += Math.max(0, Math.min(20, Math.round(((80 - hl.commitmentRatio) / 50) * 20)));
    else pts += 15;
    const hasOver = overHits.some((h) => h.pct > 100);
    const hasDeficit = (inc > 0 && spent > inc) || !!hl.isStructuralDeficit;
    pts += hasDeficit ? 0 : hasOver ? 7 : 15;
    score = Math.max(0, Math.min(100, pts));
    if (hl.isStructuralDeficit) score = Math.min(score, 44);
  }

  const domainLevel = (dom) => {
    const list = visible.filter((c) => c.domain === dom);
    if (list.some((c) => c.level === "er")) return "er";
    if (list.some((c) => c.level === "wa")) return "wa";
    if (dom === "habits" && (sci.creeps.length > 0 || sci.anomalies.length > 0)) return "wa";
    return "ok";
  };
  const domainStatus = {
    liquidity: domainLevel("liquidity"),
    debts: domainLevel("debts"),
    habits: domainLevel("habits"),
    seasonal: sci.seasonal?.status === "critical"
      ? "er"
      : sci.seasonal?.status === "behind"
        ? "wa"
        : "ok",
  };

  const status = score == null ? "none" : score >= 75 ? "ok" : score >= 45 ? "wa" : "er";
  const hasEr = visible.some((x) => x.level === "er");
  const hasWa = visible.some((x) => x.level === "wa");
  const alertSeverity = hasEr ? "er" : (hasWa || crisisActive || crisisSuggested) ? "wa" : null;

  return {
    score, status, tips, urgentTips: tips, allTips: visible, hiddenTipsCount,
    growthTips: growthTips.slice(0, 3), allGrowthTips: growthTips,
    celebrations, scenarios,
    crisisActive, crisisSuggested, alertSeverity,
    liquidAssets, runwayDays, runwayMonths, survivalDaily,
    recoverableTotal, lentItems,
    billsAudit: { items: bills, pauseableMonthly, extraRunwayDays },
    debtRescue,
    roadmap: { step1Done, step2Done, step3Done, currentStep },
    domainStatus,
    diagnostics: {
      reserveDrain: sci.reserveDrain,
      seasonal: sci.seasonal,
      creditAndDebt: sci.creditAndDebt,
      goalsAndLent: sci.goalsAndLent,
      overHits,
    },
    income: inc, spent, topFlexCat, bestLiquidAcc, sci, daily: ov.daily,
    isEarlyCycle, basis: hl.basis, surplus,
  };
}

export function getAdvisorAlertBadge(L, month, now = todayStr()) {
  const rep = analyzeFinancialTips(L, month, now);
  return {
    severity: rep.alertSeverity,
    crisisActive: rep.crisisActive,
    crisisSuggested: rep.crisisSuggested,
    survivalDaily: rep.survivalDaily,
    isEarlyCycle: rep.isEarlyCycle,
    topTip: rep.tips[0] || null,
  };
}

export function simulateShockPlan(arg1, arg2 = {}, arg3, arg4) {
  if (typeof arg2 === "string" && /^\d{4}-\d{2}$/.test(arg2)) {
    const L = arg1;
    const month = arg2;
    const mode = typeof arg3 === "string" ? arg3 : (arg3?.mode || "delay10");
    const now = typeof arg4 === "string" ? arg4 : todayStr();
    const rep = analyzeFinancialTips(L, month, now);
    if (mode === "delay10") {
      const avail = r2(Math.max(0, rep.sci?.cashFlow?.startCash ?? rep.liquidAssets ?? 0));
      const essMonthly = rep.sci?.hl?.burnBaseline || 0;
      const essDailyCap = essMonthly > 0 ? r2(essMonthly / 30) : r2(avail / 10);
      const safeDailyEssentials = r2(Math.max(0, Math.min(avail / 10, essDailyCap > 0 ? essDailyCap : avail / 10)));
      const need10 = r2(safeDailyEssentials * 10);
      const body = t("advShockDelayBody")
        .replace("#", fmt(safeDailyEssentials))
        .replace("$", fmt(avail));
      return { mode, avail, need10, safeDailyEssentials, essDailyCap, ok: avail >= need10, body };
    }
    const msg = simulateShockPlan(rep, typeof arg3 === "object" ? arg3 : { mode, value: mode === "income" ? 30 : 1000 });
    return { mode, body: msg };
  }

  const rep = arg1;
  const { mode = "expense", value = 0 } = arg2 || {};
  const val = Math.max(0, +value || 0);
  if (!(val > 0) && mode !== "delay10") return "";

  if (mode === "delay10") {
    const avail = r2(Math.max(0, rep.sci?.cashFlow?.startCash ?? rep.liquidAssets ?? 0));
    const essMonthly = rep.sci?.hl?.burnBaseline || 0;
    const essDailyCap = essMonthly > 0 ? r2(essMonthly / 30) : r2(avail / 10);
    const safeDailyEssentials = r2(Math.max(0, Math.min(avail / 10, essDailyCap > 0 ? essDailyCap : avail / 10)));
    return t("advShockDelayBody")
      .replace("#", fmt(safeDailyEssentials))
      .replace("$", fmt(avail));
  }

  if (mode === "income") {
    const pct = Math.min(95, Math.max(1, val));
    const inc = rep.income || 0;
    const dropAmt = r2((inc * pct) / 100);
    const newCeil = r2(Math.max(0, inc - dropAmt));
    return t("advShockIncRes")
      .replace("#", String(Math.round(pct)))
      .replace("$", fmt(dropAmt))
      .replace("@", fmt(newCeil));
  }

  const bestAccLabel = rep.bestLiquidAcc ? accName(rep.bestLiquidAcc) : t("tx");
  const catLbl = rep.topFlexCat ? rep.topFlexCat.name : t("pe");
  if (rep.liquidAssets >= val) {
    const dailyCut = r2(val / 30);
    return t("advShockSafe")
      .replace("#", bestAccLabel)
      .replace("$", catLbl)
      .replace("@", fmt(dailyCut));
  }
  const gap = r2(val - rep.liquidAssets);
  const monthlyCut = r2(gap / 2);
  return t("advShockGap")
    .replace("#", fmt(gap))
    .replace("$", fmt(monthlyCut));
}

function renderPurchaseDecisionHtml(rep, L, buyState) {
  const amt = +buyState.amount || 0;
  if (!(amt > 0) || !rep.sci) return "";
  const dec = evaluatePurchaseDecision({
    amount: amt,
    months: buyState.months,
    apr: buyState.apr || 0,
    goalId: buyState.goalId || null,
    rep,
    L,
    hl: rep.sci.hl,
    sci: rep.sci,
    daily: rep.daily,
  });
  if (!dec) return "";

  const verdictKey = dec.verdict === "safe" ? "sciBuySafe" : dec.verdict === "caution" ? "sciBuyCaution" : "sciBuyDefer";
  const verdictIcon = dec.verdict === "safe" ? "✅" : dec.verdict === "caution" ? "⚠️" : "🛑";
  const delayTxt = dec.goalDelayMonths != null ? String(dec.goalDelayMonths) : "—";

  const planHtml = dec.verdict !== "safe" && dec.adequacyBand !== "deficit" && (dec.waitPlan || dec.safeWeeklySave > 0)
    ? (dec.waitPlan
      ? `<div class="sci-alt nm">💡 ${esc(t("sciBuyWaitPlan").replace("#", fmt(dec.waitPlan.monthlySave)).replace("$", String(dec.waitPlan.months)))}${dec.safeTargetMonth ? ` · <b>${esc(t("sciBuySafeDate").replace("#", dec.safeTargetMonth))}</b>` : ""}</div>`
      : `<div class="sci-alt nm">💡 ${esc(t("sciBuyPlan").replace("#", fmt(dec.safeWeeklySave)))}</div>`)
    : "";

  const cmpRows = !dec.fundedFromGoal
    ? evaluatePurchaseComparison({
        amount: amt,
        months: buyState.months,
        apr: buyState.apr || 0,
        goalId: buyState.goalId || null,
        rep,
        L,
        hl: rep.sci.hl,
        sci: rep.sci,
        daily: rep.daily,
      })
    : [];

  const cmpHtml = cmpRows.length ? `
    <div class="sci-cmp-wrap">
      <b style="font-size:.77rem">${esc(t("sciBuyCompareT"))}</b>
      <div class="sci-cmp-grid">
        ${cmpRows.map((c) => {
          const title = c.key === "cash"
            ? t("sciBuyOptCash")
            : c.key === "zero"
              ? t("sciBuyOptZero").replace("#", String(c.months))
              : t("sciBuyOptApr").replace("$", String(c.apr)).replace("#", String(c.months));
          const vBadgeKey = c.verdict === "safe" ? "sciBuyVerdictSafe" : c.verdict === "caution" ? "sciBuyVerdictCaution" : "sciBuyVerdictDefer";
          const vIc = c.verdict === "safe" ? "✅" : c.verdict === "caution" ? "⚠️" : "🛑";
          return `
            <div class="sci-cmp-col is-${esc(c.verdict)}">
              <b>${esc(title)}</b>
              <span class="nm">${esc(fmt(c.monthlyOutlay))}${c.months > 1 ? `/${esc(t("month"))}` : ""}</span>
              <span class="mu nm">${esc(fmt(c.totalInstallmentCost))}</span>
              <span class="mu nm">${c.postRunwayDays != null ? esc(t("advRunwayDays").replace("#", String(c.postRunwayDays))) : "—"}</span>
              <span>${vIc} ${esc(t(vBadgeKey))}</span>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  ` : "";

  return `
    <div class="sci-verdict is-${esc(dec.verdict)}">
      <b>${verdictIcon} ${esc(t(verdictKey))}</b>
      ${dec.fundedFromGoal ? `
        <div class="nm" style="color:var(--ok);margin-top:4px">🎯 ${esc(t("sciBuyGoalOk").replace("#", dec.fundedFromGoal.name))}</div>
        <button type="button" class="btn" data-spend-from-goal="${esc(dec.fundedFromGoal.id)}" data-spend-amt="${dec.amount}" style="margin-top:6px">${esc(t("sciBuyGoalConfirm"))}</button>
      ` : `
        <div class="nm">${esc(
          t("sciBuyImpact")
            .replace("$", String(dec.runwayLostDays))
            .replace("#", fmt(dec.postLiquid))
            .replace("@", delayTxt)
        )}</div>
      `}
      ${dec.months > 1 ? `
        <div class="mu nm">${esc(t("sciBuyTotalInst").replace("#", fmt(dec.totalInstallmentCost)).replace("$", String(dec.months)).replace("@", fmt(dec.monthlyOutlay)))}</div>
        <div class="mu nm">${esc(t("sciBuyDtiNew").replace("#", String(dec.newCommitRatio ?? "—")))}${dec.interestCost > 0 ? ` · ${esc(t("sciBuyInterest").replace("#", fmt(dec.interestCost)))} (${dec.interestPct}%)` : ` · 0%`}</div>
      ` : ""}
      <ul class="sci-why-list">
        ${dec.reasons.map((r) => `<li>${esc(t("sciBuyWhy_" + r) !== "sciBuyWhy_" + r ? t("sciBuyWhy_" + r) : r)}</li>`).join("")}
      </ul>
      ${planHtml}
      ${cmpHtml}
    </div>
  `;
}

function renderWhatIfOutHtml(rep, L, month, whatIfState) {
  const res = simulateWhatIfPlan(rep, L, month, whatIfState);
  if (!res) return "";
  const scoreCol = (res.projectedScore ?? 0) >= 75 ? "var(--ok)" : (res.projectedScore ?? 0) >= 45 ? "var(--or)" : "var(--er)";
  const deltaStr = res.scoreDelta > 0 ? ` (+${res.scoreDelta})` : res.scoreDelta < 0 ? ` (${res.scoreDelta})` : "";
  const runDeltaStr = res.runwayDelta > 0 ? ` (+${res.runwayDelta})` : res.runwayDelta < 0 ? ` (${res.runwayDelta})` : "";
  const debtTxt = res.projectedDebtMonths != null
    ? `${t("advWhatIfMonths").replace("#", String(res.projectedDebtMonths))}${res.monthsSaved > 0 ? ` (-${res.monthsSaved})` : ""}`
    : "—";
  return `
    <div class="adv-whatif-kpis">
      <div class="adv-whatif-kpi">
        <small>${esc(t("advWhatIfScore"))}</small>
        <b class="nm" style="color:${scoreCol}">${res.projectedScore ?? "—"}/100${esc(deltaStr)}</b>
      </div>
      <div class="adv-whatif-kpi">
        <small>${esc(t("advWhatIfRunway"))}</small>
        <b class="nm">${res.projectedRunwayDays != null ? esc(t("advRunwayDays").replace("#", String(res.projectedRunwayDays)) + runDeltaStr) : "—"}</b>
      </div>
      <div class="adv-whatif-kpi">
        <small>${esc(t("advWhatIfAdeq"))}</small>
        <b class="nm">${res.projectedAdequacy != null ? `${res.projectedAdequacy.toFixed(1)}x` : "—"}</b>
      </div>
      <div class="adv-whatif-kpi">
        <small>${esc(t("advWhatIfDebtFree"))}</small>
        <b class="nm">${esc(debtTxt)}</b>
      </div>
    </div>
  `;
}

function renderTipCardHtml(tip) {
  return `
    <div class="tip-card is-${esc(tip.level)}">
      <div class="tip-ic" aria-hidden="true">${tip.icon}</div>
      <div class="tip-body">
        <div class="row" style="border:0;padding:0;align-items:flex-start;gap:6px">
          <b>${esc(tip.title)}</b>
          <button type="button" class="ic" data-dismiss-tip="${esc(tip.id)}" data-dismiss-lvl="${esc(tip.level)}" title="${esc(t("closeB"))}" aria-label="${esc(t("closeB"))}" style="min-width:28px;min-height:28px;font-size:.82rem">✕</button>
        </div>
        <p class="mu">${esc(tip.body)}</p>
        ${(tip.actionLabel || tip.secondaryActionLabel) ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">
          ${tip.actionLabel ? `<button type="button" class="btn g tip-act" style="margin-top:0" data-tipact="${esc(tip.actionType)}">${esc(tip.actionLabel)}</button>` : ""}
          ${tip.secondaryActionLabel ? `<button type="button" class="btn g tip-act" style="margin-top:0" data-tipact="${esc(tip.secondaryActionType)}">${esc(tip.secondaryActionLabel)}</button>` : ""}
        </div>` : ""}
      </div>
    </div>
  `;
}

let advTab = "overview";
let shockState = { mode: "expense", value: "" };
let buyState = { amount: "", months: 1, apr: "", goalId: "" };
let whatIfState = { incomeDelta: 0, fixedCut: 0, extraDebtPay: 0 };

export function renderFinancialAdvisor(container, L, month, { onAction, onRefresh } = {}) {
  if (!container) return;

  if (!persistedDismissLoaded && typeof kvGet === "function") {
    persistedDismissLoaded = true;
    kvGet("ui", {}).then((ui) => {
      if (ui && ui.dismissedTips && typeof ui.dismissedTips === "object") {
        sessionDismissedTips = { ...ui.dismissedTips, ...sessionDismissedTips };
        renderFinancialAdvisor(container, L, month, { onAction, onRefresh });
      }
    }).catch(() => {});
  }

  const rep = analyzeFinancialTips(L, month, todayStr());

  const refreshBuyOutput = () => {
    const out = container.querySelector("#advBuyOut");
    if (!out) return;
    const html = renderPurchaseDecisionHtml(analyzeFinancialTips(L, month, todayStr()), L, buyState);
    out.hidden = !html;
    out.innerHTML = html;
  };

  const refreshWhatIfOutput = () => {
    const out = container.querySelector("#advWhatIfOut");
    if (!out) return;
    out.innerHTML = renderWhatIfOutHtml(analyzeFinancialTips(L, month, todayStr()), L, month, whatIfState);
  };

  if (typeof container.addEventListener === "function" && !container.dataset.advWired) {
    container.dataset.advWired = "1";
    container.addEventListener("click", async (e) => {
      const tabBtn = e.target.closest("[data-adv-tab]");
      if (tabBtn) {
        advTab = tabBtn.dataset.advTab || "overview";
        renderFinancialAdvisor(container, L, month, { onAction, onRefresh });
        return;
      }

      const dism = e.target.closest("[data-dismiss-tip]");
      if (dism) {
        const id = dism.dataset.dismissTip;
        const prev = sessionDismissedTips[id];
        sessionDismissedTips[id] = {
          at: Date.now(),
          level: dism.dataset.dismissLvl || "info",
          count: (+prev?.count || 0) + 1,
        };
        if (typeof kvGet === "function" && typeof kvSet === "function") {
          kvGet("ui", {}).then((ui) => kvSet("ui", {
            ...(ui || {}),
            dismissedTips: { ...((ui || {}).dismissedTips || {}), ...sessionDismissedTips },
          })).catch(() => {});
        }
        renderFinancialAdvisor(container, L, month, { onAction, onRefresh });
        return;
      }

      const spendGoalBtn = e.target.closest("[data-spend-from-goal]");
      if (spendGoalBtn) {
        const gId = spendGoalBtn.dataset.spendFromGoal;
        const gAmt = +spendGoalBtn.dataset.spendAmt || undefined;
        spendGoalBtn.disabled = true;
        try {
          await spendFromGoal(gId, { amount: gAmt, opId: newOpId() });
          buyState = { amount: "", months: 1, apr: "", goalId: "" };
          if (typeof onRefresh === "function") await onRefresh();
        } finally {
          spendGoalBtn.disabled = false;
        }
        return;
      }

      const actBtn = e.target.closest("[data-tipact]");
      if (actBtn) {
        const act = actBtn.dataset.tipact;
        if (act === "action:avalanche") {
          await updateSettings({ snow: false });
          if (typeof onAction === "function") onAction("toast:aval");
          if (typeof onRefresh === "function") await onRefresh();
          return;
        }
        if (act === "action:envelope") {
          await setBudgetMode(BUDGET_MODES.envelope);
          if (typeof onAction === "function") onAction("toast:envelope");
          if (typeof onRefresh === "function") await onRefresh();
          return;
        }
        if (typeof onAction === "function") onAction(act);
        return;
      }

      const buyTermBtn = e.target.closest("[data-buyterm]");
      if (buyTermBtn) {
        buyState.months = Math.max(1, +buyTermBtn.dataset.buyterm || 1);
        container.querySelectorAll("[data-buyterm]").forEach((b) => {
          b.classList.toggle("on", +b.dataset.buyterm === buyState.months);
        });
        const aprWrap = container.querySelector("#advBuyAprWrap");
        if (aprWrap) aprWrap.hidden = buyState.months <= 1;
        refreshBuyOutput();
        return;
      }

      const modeBtn = e.target.closest("[data-shockmode]");
      if (modeBtn) {
        shockState.mode = modeBtn.dataset.shockmode;
        shockState.value = shockState.mode === "income" ? "30" : shockState.mode === "delay10" ? "10" : "1000";
        renderFinancialAdvisor(container, L, month, { onAction, onRefresh });
        return;
      }

      const chipBtn = e.target.closest("[data-shockchip]");
      if (chipBtn) {
        shockState.value = chipBtn.dataset.shockchip;
        const inp = container.querySelector("#advShockIn");
        if (inp) inp.value = shockState.value;
        const out = container.querySelector("#advShockOut");
        if (out) {
          const msg = simulateShockPlan(analyzeFinancialTips(L, month, todayStr()), shockState);
          out.hidden = !msg;
          out.textContent = msg;
        }
        return;
      }

      const wiChip = e.target.closest("[data-whatif-preset]");
      if (wiChip) {
        const [k, v] = String(wiChip.dataset.whatifPreset || "").split(":");
        if (k === "inc") whatIfState.incomeDelta = +v || 0;
        if (k === "cut") whatIfState.fixedCut = +v || 0;
        if (k === "debt") whatIfState.extraDebtPay = +v || 0;
        const iEl = container.querySelector("#advWhatIfInc");
        const cEl = container.querySelector("#advWhatIfCut");
        const dEl = container.querySelector("#advWhatIfDebt");
        if (iEl) iEl.value = whatIfState.incomeDelta ? String(whatIfState.incomeDelta) : "";
        if (cEl) cEl.value = whatIfState.fixedCut ? String(whatIfState.fixedCut) : "";
        if (dEl) dEl.value = whatIfState.extraDebtPay ? String(whatIfState.extraDebtPay) : "";
        refreshWhatIfOutput();
        return;
      }

      const snowBtn = e.target.closest("[data-adv-snow]");
      if (snowBtn) {
        await updateSettings({ snow: true });
        if (typeof onAction === "function") onAction("toast:snow");
        if (typeof onRefresh === "function") await onRefresh();
        return;
      }

      const avalBtn = e.target.closest("[data-adv-aval]");
      if (avalBtn) {
        await updateSettings({ snow: false });
        if (typeof onAction === "function") onAction("toast:aval");
        if (typeof onRefresh === "function") await onRefresh();
        return;
      }

      const envBtn = e.target.closest("[data-adv-envelope]");
      if (envBtn) {
        await setBudgetMode(BUDGET_MODES.envelope);
        if (typeof onAction === "function") onAction("toast:envelope");
        if (typeof onRefresh === "function") await onRefresh();
        return;
      }

      const billBtn = e.target.closest("[data-adv-pause]");
      if (billBtn) {
        const id = billBtn.dataset.advPause;
        const rule = (L.fixed || []).find((x) => x.id === id);
        if (rule) {
          await saveRecurring({ ...rule, paused: !rule.paused });
          if (typeof onRefresh === "function") await onRefresh();
        }
      }
    });

    container.addEventListener("change", async (e) => {
      if (e.target && e.target.id === "advCrisisSwitch") {
        await updateSettings({ crisisMode: !!e.target.checked });
        if (typeof onRefresh === "function") await onRefresh();
      } else if (e.target && e.target.id === "advBuyGoal") {
        buyState.goalId = e.target.value || "";
        refreshBuyOutput();
      }
    });

    container.addEventListener("input", (e) => {
      if (e.target && e.target.id === "advBuyIn") {
        buyState.amount = e.target.value;
        refreshBuyOutput();
      } else if (e.target && e.target.id === "advBuyApr") {
        buyState.apr = e.target.value;
        refreshBuyOutput();
      } else if (e.target && e.target.id === "advShockIn") {
        shockState.value = e.target.value;
        const out = container.querySelector("#advShockOut");
        if (out) {
          const msg = simulateShockPlan(analyzeFinancialTips(L, month, todayStr()), shockState);
          out.hidden = !msg;
          out.textContent = msg;
        }
      } else if (e.target && e.target.id === "advWhatIfInc") {
        whatIfState.incomeDelta = Math.max(0, +e.target.value || 0);
        refreshWhatIfOutput();
      } else if (e.target && e.target.id === "advWhatIfCut") {
        whatIfState.fixedCut = Math.max(0, +e.target.value || 0);
        refreshWhatIfOutput();
      } else if (e.target && e.target.id === "advWhatIfDebt") {
        whatIfState.extraDebtPay = Math.max(0, +e.target.value || 0);
        refreshWhatIfOutput();
      }
    });
  }

  const runwayTxt = rep.runwayDays != null
    ? `${t("advRunwayDays").replace("#", String(rep.runwayDays))} ${t("advRunwayMths").replace("#", String(rep.runwayMonths))}`
    : t("advRunwayZero");
  const runwayColor = rep.runwayDays == null ? "var(--mu)" : rep.runwayDays >= 90 ? "var(--ok)" : rep.runwayDays >= 30 ? "var(--or)" : "var(--er)";

  const cf = rep.sci?.cashFlow;
  const vol = rep.sci?.volatility;
  const volKey = vol?.stabilityClass === "volatile"
    ? "sciVolHigh"
    : vol?.stabilityClass === "moderate"
      ? "sciVolMod"
      : vol?.stabilityClass === "stable"
        ? "sciVolStable"
        : "sciVolFew";
  const volLine = vol ? t(volKey).replace("#", String(vol.cvPct ?? 0)) : "";
  const cfLine = cf
    ? (cf.firstDeficitDate
      ? t("sciCashCrunch").replace("#", cf.firstDeficitDate).replace("$", fmt(Math.abs(cf.lowestBalance)))
      : t("sciCashSafe").replace("#", fmt(cf.lowestBalance)).replace("$", cf.lowestDate))
    : "";

  const hl = rep.sci?.hl;
  const adeqBand = hl?.adequacyBand || "none";
  const adeqKey = adeqBand === "deficit" ? "adeqDeficit" : adeqBand === "tight" ? "adeqTight" : adeqBand === "moderate" ? "adeqModerate" : adeqBand === "comfortable" ? "adeqComfortable" : "none";
  const adeqCol = adeqBand === "deficit" ? "var(--er)" : adeqBand === "tight" ? "var(--or)" : adeqBand === "moderate" || adeqBand === "comfortable" ? "var(--ok)" : "var(--mu)";
  const adeqTxt = hl?.adequacyRatio != null ? `${hl.adequacyRatio.toFixed(1)}x · ${t(adeqKey)}` : "—";
  const livingFloorTxt = hl?.living ? `${fmt(hl.living.monthlyFloor)} (${fmt(hl.living.dailyFloor)}/${t("days")})` : "—";

  // Level 1 Hero Card
  const lvl1Html = `
    <div class="adv-sec">
      <div class="adv-sec-tag">${esc(t("advLvl1"))}${rep.isEarlyCycle ? ` · <span class="pill-badge">${esc(t("earlyCycleBadge"))}</span>` : ""}${hl?.isInitialEstimate ? ` · <span class="pill-badge">${esc(t("estInitialBadge"))}</span>` : ""}</div>
      <div class="card adv-hero is-${esc(rep.status)}">
        <div class="tips-hd">
          <h2 style="margin:0">${esc(t("advTitle"))}</h2>
          ${rep.score != null ? `<span class="tips-score is-${esc(rep.status)} nm">${esc(t("tipsScoreLbl"))}: <b>${rep.score}/100</b></span>` : ""}
        </div>
        ${rep.daily?.isStructuralDeficit ? `
          <div class="living-deficit-box">
            <b>🛑 ${esc(t("livingDeficitBadge"))}</b>
            <div class="nm">${esc(t("livingDeficitSub").replace("#", fmt(rep.daily.shortfallMonthly)))}</div>
          </div>
        ` : ""}
        <div class="adv-kpis">
          <div class="adv-kpi">
            <small>${esc(t("advRunwayLbl"))}</small>
            <b class="nm" style="color:${runwayColor}">${esc(runwayTxt)}</b>
          </div>
          <div class="adv-kpi">
            <small>${esc(t("advLiquidLbl"))}</small>
            <b class="nm">${esc(fmt(rep.liquidAssets))}</b>
          </div>
          <div class="adv-kpi">
            <small>${esc(t("hlAdequacy"))}</small>
            <b class="nm" style="color:${adeqCol}">${esc(adeqTxt)}</b>
          </div>
          <div class="adv-kpi">
            <small>${esc(t("livingFloorTitle"))}</small>
            <b class="nm">${esc(livingFloorTxt)}</b>
          </div>
        </div>
        ${cf ? `
          <div class="sci-band ${cf.firstDeficitDate ? "is-warn" : ""}">
            <div><b>📅 ${esc(t("sciCash30T"))}</b> · <span class="nm">${esc(cfLine)}</span></div>
            ${cf.upcomingBills14 > 0 ? `<div class="mu nm">${esc(t("sciBills14").replace("#", fmt(cf.upcomingBills14)))}</div>` : ""}
            <div class="mu nm">📊 ${esc(volLine)}</div>
          </div>
        ` : ""}
        <div class="adv-crisis-box${rep.crisisActive ? " is-on" : ""}">
          <label class="sw" for="advCrisisSwitch">
            <input type="checkbox" id="advCrisisSwitch"${rep.crisisActive ? " checked" : ""}>
            <b>${esc(t("advCrisisToggle"))}</b>
          </label>
          <div class="mu">${esc(t(rep.crisisSuggested && !rep.crisisActive ? "advCrisisSuggest" : "advCrisisDesc"))}</div>
          ${(rep.crisisActive || rep.crisisSuggested) ? `
            <div class="adv-survival-pill">
              <span>🛡️ ${esc(t("advSurvivalDay"))}</span>
              <b class="nm" style="color:var(--pr)">${esc(fmt(rep.survivalDaily))}</b>
            </div>
          ` : ""}
        </div>
      </div>
    </div>
  `;

  // Hub Tabs Bar
  const tabsDef = [
    { id: "overview", label: t("advTabOverview"), count: null },
    { id: "all", label: t("advTabAll"), count: rep.allTips.length },
    { id: "liquidity", label: t("advTabLiquidity"), count: rep.allTips.filter((x) => x.domain === "liquidity").length },
    { id: "debts", label: t("advTabDebts"), count: rep.allTips.filter((x) => x.domain === "debts").length },
    { id: "habits", label: t("advTabHabits"), count: rep.allTips.filter((x) => x.domain === "habits").length },
    { id: "lab", label: t("advTabLab"), count: null },
  ];
  const hubTabsHtml = `
    <div class="adv-hub-tabs" role="tablist">
      ${tabsDef.map((tb) => `
        <button type="button" class="adv-hub-tab${advTab === tb.id ? " on" : ""}" data-adv-tab="${esc(tb.id)}" role="tab" aria-selected="${advTab === tb.id}">
          <span>${esc(tb.label)}</span>
          ${tb.count != null && tb.count > 0 ? `<span class="adv-hub-cnt nm">${tb.count}</span>` : ""}
        </button>
      `).join("")}
    </div>
  `;

  // Status label helper
  const stIcon = (s) => (s === "er" ? "🔴" : s === "wa" ? "🟡" : "🟢");
  const stLbl = (s) => t(s === "er" ? "advStatusCrit" : s === "wa" ? "advStatusWarn" : "advStatusOk");
  const domainStripHtml = `
    <div class="adv-domain-strip">
      <button type="button" class="adv-domain-pill is-${esc(rep.domainStatus.liquidity)}" data-adv-tab="liquidity">
        <span>🛡️ ${esc(t("advDomainLiq"))}</span>
        <b>${stIcon(rep.domainStatus.liquidity)} ${esc(stLbl(rep.domainStatus.liquidity))}</b>
      </button>
      <button type="button" class="adv-domain-pill is-${esc(rep.domainStatus.debts)}" data-adv-tab="debts">
        <span>💳 ${esc(t("advDomainDebt"))}</span>
        <b>${stIcon(rep.domainStatus.debts)} ${esc(stLbl(rep.domainStatus.debts))}</b>
      </button>
      <button type="button" class="adv-domain-pill is-${esc(rep.domainStatus.habits)}" data-adv-tab="habits">
        <span>📊 ${esc(t("advDomainHabits"))}</span>
        <b>${stIcon(rep.domainStatus.habits)} ${esc(stLbl(rep.domainStatus.habits))}</b>
      </button>
      <button type="button" class="adv-domain-pill is-${esc(rep.domainStatus.seasonal)}" data-adv-tab="liquidity">
        <span>🐑 ${esc(t("advDomainSea"))}</span>
        <b>${stIcon(rep.domainStatus.seasonal)} ${esc(stLbl(rep.domainStatus.seasonal))}</b>
      </button>
    </div>
  `;

  // Shared Reusable Cards
  const scenAndCelHtml = (rep.celebrations.length || rep.scenarios.length) ? `
    <div class="adv-sec">
      <div class="card">
        <div class="tips-list">
          ${rep.celebrations.map((c) => renderTipCardHtml({ ...c, level: "ok" })).join("")}
          ${rep.scenarios.map((s) => renderTipCardHtml({ ...s, level: "info" })).join("")}
        </div>
      </div>
    </div>
  ` : "";

  const lvl2Html = `
    <div class="adv-sec">
      <div class="adv-sec-tag">${esc(t("advLvl2"))} (${rep.tips.length}/${ADVISOR_CONSTANTS.maxAdvisorMessages})</div>
      <div class="card">
        ${rep.tips.length
          ? `<div class="tips-list">${rep.tips.map(renderTipCardHtml).join("")}</div>`
          : `<div class="mu">${esc(t("advNoUrgent"))}</div>`}
        ${rep.hiddenTipsCount > 0 ? `
          <div class="adv-hidden-more">
            <span>🔎 ${esc(t("advHiddenBanner").replace("#", String(rep.hiddenTipsCount)))}</span>
            <button type="button" class="btn g" style="padding:5px 10px;min-height:32px;font-size:.75rem" data-adv-tab="all">${esc(t("advShowAllBtn").replace("#", String(rep.allTips.length)))}</button>
          </div>
        ` : ""}
      </div>
    </div>
  `;

  const ratios = rep.sci?.ratios;
  const dtiClass = ratios?.dtiBand || "none";
  const dtiTextKey = ratios?.dtiBand === "er" ? "sciDtiCrit" : ratios?.dtiBand === "wa" ? "sciDtiWarn" : "sciDtiSafe";
  const structCardHtml = ratios?.applicable ? `
    <div class="card" style="margin-top:10px">
      <h3 style="margin-top:0">⚖️ ${esc(t("sciStructT"))}${ratios.isEarlyCycle ? ` <span class="pill-badge">${esc(t("earlyCycleBadge"))}</span>` : ""}</h3>
      <div class="sci-bar" aria-hidden="true">
        <span class="sci-seg-needs" style="width:${Math.min(100, ratios.needsPct)}%"></span>
        <span class="sci-seg-wants" style="width:${Math.min(100, ratios.wantsPct)}%"></span>
        <span class="sci-seg-save" style="width:${Math.min(100, ratios.savingsPct)}%"></span>
      </div>
      <div class="sci-legend nm">
        <span><i class="dot needs"></i>${esc(t("sciNeeds"))}: <b>${Math.round(ratios.needsPct)}%</b></span>
        <span><i class="dot wants"></i>${esc(t("sciWants"))}: <b>${Math.round(ratios.wantsPct)}%</b></span>
        <span><i class="dot save"></i>${esc(t("sciSaveDebt"))}: <b>${Math.round(ratios.savingsPct)}%</b></span>
      </div>
      ${ratios.debtDtiPct != null ? `
        <div class="sci-dti-row is-${esc(dtiClass)} nm">
          <span>${esc(t("sciDtiLbl"))}: <b>${ratios.debtDtiPct}%</b></span>
          <small>${esc(t(dtiTextKey))}</small>
        </div>
      ` : ""}
      ${ratios.weeklyTrimTarget > 1 ? `<div class="mu nm" style="margin-top:6px;font-size:.79rem">${esc(t("sciTrimWhy").replace("#", fmt(ratios.weeklyTrimTarget)))}</div>` : ""}
    </div>
  ` : "";

  const activeGoalsList = (L.goals || []).filter((g) => !g.done && (+g.saved || 0) > 0);
  const buyHtml = renderPurchaseDecisionHtml(rep, L, buyState);
  const buyCardHtml = `
    <div class="card">
      <h3 style="margin-top:0">🛒 ${esc(t("sciBuyT"))}</h3>
      <div class="mu" style="margin-bottom:8px">${esc(t("sciBuySub"))}</div>
      <input id="advBuyIn" type="number" min="1" step="1" inputmode="decimal"
        placeholder="${esc(t("sciBuyAmtPh"))}" value="${esc(buyState.amount)}">
      ${activeGoalsList.length ? `
        <select id="advBuyGoal" style="margin-top:6px">
          <option value="">${esc(t("sciBuyNoGoal"))}</option>
          ${activeGoalsList.map((g) => `<option value="${esc(g.id)}"${buyState.goalId === g.id ? " selected" : ""}>🎯 ${esc(g.name)} (${esc(fmt(g.saved || 0))})</option>`).join("")}
        </select>
      ` : ""}
      <div class="adv-chips" style="margin-top:8px">
        <button type="button" class="${buyState.months === 1 ? "on" : ""}" data-buyterm="1">${esc(t("sciBuyCash"))}</button>
        ${[3, 6, 12].map((m) => `<button type="button" class="${buyState.months === m ? "on" : ""}" data-buyterm="${m}">${esc(t("sciBuyInst").replace("#", String(m)))}</button>`).join("")}
      </div>
      <div id="advBuyAprWrap" style="margin-top:6px"${buyState.months <= 1 ? " hidden" : ""}>
        <input id="advBuyApr" type="number" min="0" max="100" step="0.5" inputmode="decimal" placeholder="${esc(t("sciBuyAprPh"))}" value="${esc(buyState.apr)}">
      </div>
      <div id="advBuyOut"${buyHtml ? "" : " hidden"}>${buyHtml}</div>
    </div>
  `;

  const shockMsg = simulateShockPlan(rep, shockState);
  const shockChips = shockState.mode === "income" ? ["20", "30", "50", "100"] : shockState.mode === "delay10" ? ["10"] : ["500", "1500", "3000", "5000"];
  const shockCardHtml = `
    <div class="card" style="margin-top:10px">
      <h3 style="margin-top:0">🧮 ${esc(t("advShockT"))}</h3>
      <div class="mu" style="margin-bottom:6px">${esc(t("advShockSub"))}</div>
      <div class="adv-chips">
        <button type="button" class="${shockState.mode === "expense" ? "on" : ""}" data-shockmode="expense">${esc(t("advShockExp"))}</button>
        <button type="button" class="${shockState.mode === "income" ? "on" : ""}" data-shockmode="income">${esc(t("advShockInc"))}</button>
        <button type="button" class="${shockState.mode === "delay10" ? "on" : ""}" data-shockmode="delay10">${esc(t("advShockDelay10"))}</button>
      </div>
      <div class="adv-shock-grid">
        <input id="advShockIn" type="number" min="1" step="1" inputmode="decimal"
          placeholder="${esc(t(shockState.mode === "income" ? "advShockPctPh" : "advShockAmtPh"))}"
          value="${esc(shockState.value)}"${shockState.mode === "delay10" ? " hidden" : ""}>
        <div class="adv-chips" style="margin:0">
          ${shockChips.map((v) => `<button type="button" data-shockchip="${v}">${shockState.mode === "income" ? `-${v}%` : shockState.mode === "delay10" ? dayTxt(Number(v)) : v}</button>`).join("")}
        </div>
      </div>
      <div class="adv-shock-out" id="advShockOut"${shockMsg ? "" : " hidden"}>${esc(shockMsg)}</div>
    </div>
  `;

  const whatIfCardHtml = `
    <div class="card" style="margin-top:10px">
      <h3 style="margin-top:0">🎛️ ${esc(t("advWhatIfT"))}</h3>
      <div class="mu" style="margin-bottom:8px">${esc(t("advWhatIfSub"))}</div>
      <div class="adv-whatif-grid">
        <div class="adv-whatif-field">
          <label for="advWhatIfInc">${esc(t("advWhatIfIncLbl"))}</label>
          <input id="advWhatIfInc" type="number" min="0" step="100" inputmode="decimal" placeholder="0" value="${whatIfState.incomeDelta ? esc(whatIfState.incomeDelta) : ""}">
          <div class="adv-chips" style="margin:5px 0 0">
            <button type="button" data-whatif-preset="inc:500">+500</button>
            <button type="button" data-whatif-preset="inc:1500">+1500</button>
          </div>
        </div>
        <div class="adv-whatif-field">
          <label for="advWhatIfCut">${esc(t("advWhatIfCutLbl"))}</label>
          <input id="advWhatIfCut" type="number" min="0" step="50" inputmode="decimal" placeholder="0" value="${whatIfState.fixedCut ? esc(whatIfState.fixedCut) : ""}">
          <div class="adv-chips" style="margin:5px 0 0">
            <button type="button" data-whatif-preset="cut:200">-200</button>
            <button type="button" data-whatif-preset="cut:500">-500</button>
          </div>
        </div>
        <div class="adv-whatif-field">
          <label for="advWhatIfDebt">${esc(t("advWhatIfDebtLbl"))}</label>
          <input id="advWhatIfDebt" type="number" min="0" step="50" inputmode="decimal" placeholder="0" value="${whatIfState.extraDebtPay ? esc(whatIfState.extraDebtPay) : ""}">
          <div class="adv-chips" style="margin:5px 0 0">
            <button type="button" data-whatif-preset="debt:300">+300</button>
            <button type="button" data-whatif-preset="debt:600">+600</button>
          </div>
        </div>
      </div>
      <div id="advWhatIfOut">${renderWhatIfOutHtml(rep, L, month, whatIfState)}</div>
    </div>
  `;

  const debtMath = rep.debtRescue?.math;
  const canAvalSwitch = rep.debtRescue && rep.debtRescue.snowEnabled && debtMath?.recommended === "avalanche" && debtMath.interestSaved >= madAmt(L, 50);
  const debtHtml = rep.debtRescue ? `
    <div class="card" style="margin-top:10px">
      <h3 style="margin-top:0">💳 ${esc(t("advDebtRescueT"))}</h3>
      <p class="mu" style="margin:0 0 6px">${esc(
        t("advDebtBestSnow")
          .replace("#", rep.debtRescue.snowFirst.name)
          .replace("$", String(rep.debtRescue.snowMonths ?? "—"))
      )}</p>
      ${rep.debtRescue.hasAprDiff && rep.debtRescue.avalFirst.id !== rep.debtRescue.snowFirst.id ? `
        <p class="mu" style="margin:0 0 6px">${esc(t("advDebtBestAval").replace("#", rep.debtRescue.avalFirst.name))}</p>
      ` : ""}
      ${debtMath && debtMath.interestSaved > 0 ? `
        <p style="margin:0 0 6px;font-size:.81rem;color:var(--pr);font-weight:700">${esc(
          t(debtMath.recommended === "avalanche" ? "sciDebtSave" : "sciDebtSnowMatch")
            .replace("#", fmt(debtMath.interestSaved))
        )}</p>
      ` : ""}
      ${rep.debtRescue.monthsSaved > 0 ? `
        <p style="margin:0 0 8px;font-size:.82rem;color:var(--ok);font-weight:700">${esc(
          t("advDebtBoost")
            .replace("#", fmt(rep.debtRescue.boostAmt))
            .replace("$", String(rep.debtRescue.boostMonths))
        )}</p>
      ` : ""}
      <div class="bar" style="margin:0;flex-wrap:wrap;gap:6px">
        ${!rep.debtRescue.snowEnabled ? `<button type="button" class="btn" data-adv-snow="1">${esc(t("advDebtApplySnow"))}</button>` : ""}
        ${canAvalSwitch ? `<button type="button" class="btn" data-adv-aval="1">${esc(t("advDebtApplyAval").replace("#", fmt(debtMath.interestSaved)))}</button>` : ""}
        <button type="button" class="btn g" data-tipact="tab:d">${esc(t("tipActDebts"))}</button>
      </div>
    </div>
  ` : "";

  const makeBillsHtml = (limit = 6) => {
    const billsRows = limit ? rep.billsAudit.items.slice(0, limit) : rep.billsAudit.items;
    return `
      <div class="card" style="margin-top:10px">
        <h3 style="margin-top:0">🧾 ${esc(t("advBillsT"))}</h3>
        <div class="mu" style="margin-bottom:8px">${esc(t("advBillsSub"))}</div>
        ${rep.billsAudit.pauseableMonthly > 0 ? `
          <div class="al" style="margin-bottom:8px">💡 ${esc(
            t("advBillsSave")
              .replace("#", fmt(rep.billsAudit.pauseableMonthly))
              .replace("$", String(rep.billsAudit.extraRunwayDays))
          )}</div>
        ` : ""}
        ${billsRows.length ? billsRows.map((b) => `
          <div class="adv-bill-row" style="${b.paused ? "opacity:.6" : ""}">
            <div style="min-width:0">
              <b>${esc(b.name)}</b> <span class="pill-badge">${esc(t(b.isOptional ? "advBillsOpt" : "advBillsEss"))}</span>
              <div class="mu nm">${esc(fmt(b.monthly))} / ${esc(t("month"))}</div>
            </div>
            <button type="button" class="btn ${b.paused ? "" : "g"}" data-adv-pause="${esc(b.id)}">${esc(t(b.paused ? "advBillsResume" : "advBillsPause"))}</button>
          </div>
        `).join("") : `<div class="mu">${esc(t("advBillsNone"))}</div>`}
      </div>
    `;
  };

  const rm = rep.roadmap;
  const steps = [
    { n: 1, done: rm.step1Done, cur: rm.currentStep === 1 && !rm.step1Done, title: t("advStep1T"), body: t("advStep1B") },
    { n: 2, done: rm.step2Done, cur: rm.currentStep === 2 && !rm.step2Done, title: t("advStep2T"), body: t("advStep2B") },
    { n: 3, done: rm.step3Done, cur: rm.currentStep === 3 && !rm.step3Done, title: t("advStep3T"), body: t("advStep3B") },
  ];
  const lvl4Html = `
    <div class="adv-sec">
      <div class="adv-sec-tag">${esc(t("advLvl4"))}</div>
      <div class="card">
        <div class="adv-roadmap">
          ${steps.map((s) => `
            <div class="adv-step${s.done ? " is-done" : s.cur ? " is-cur" : ""}">
              <span class="adv-step-num">${s.done ? "✓" : s.n}</span>
              <div>
                <b style="display:block;font-size:.88rem">${esc(s.title)}</b>
                <span class="mu" style="font-size:.79rem">${esc(s.body)}</span>
              </div>
            </div>
          `).join("")}
        </div>
      </div>
    </div>
  `;

  const lvl5Html = rep.growthTips.length ? `
    <div class="adv-sec">
      <div class="adv-sec-tag">${esc(t("advLvl5"))}</div>
      <div class="card">
        <div class="tips-list">${rep.growthTips.map(renderTipCardHtml).join("")}</div>
      </div>
    </div>
  ` : "";

  let bodyHtml = "";
  if (advTab === "all") {
    bodyHtml = `
      ${scenAndCelHtml}
      <div class="adv-sec">
        <div class="adv-sec-tag">${esc(t("advTabAll"))} (${rep.allTips.length})</div>
        <div class="card">
          ${rep.allTips.length
            ? `<div class="tips-list">${rep.allTips.map(renderTipCardHtml).join("")}</div>`
            : `<div class="mu">${esc(t("advAllClean"))}</div>`}
        </div>
      </div>
      ${rep.allGrowthTips.length ? `
        <div class="adv-sec">
          <div class="adv-sec-tag">${esc(t("advLvl5"))} (${rep.allGrowthTips.length})</div>
          <div class="card">
            <div class="tips-list">${rep.allGrowthTips.map(renderTipCardHtml).join("")}</div>
          </div>
        </div>
      ` : ""}
    `;
  } else if (advTab === "liquidity") {
    const liqTips = rep.allTips.filter((x) => x.domain === "liquidity");
    const emgPct = rep.sci?.adaptiveCoveragePct ?? 0;
    const sea = rep.diagnostics?.seasonal;
    const drain = rep.diagnostics?.reserveDrain;
    const emgCls = emgPct >= 100 ? "ok" : emgPct >= 40 ? "wa" : "er";
    const seaCls = sea?.status === "ready" || sea?.status === "on_track" ? "ok" : sea?.status === "behind" ? "wa" : "er";
    bodyHtml = `
      <div class="adv-sec">
        <div class="card">
          <h3 style="margin-top:0">🛡️ ${esc(t("advEmgTargetProgress"))}</h3>
          <div class="mu nm">${esc(fmt(rep.liquidAssets))} / ${esc(fmt(rep.sci?.volatility?.targetAmount || 0))} (${emgPct}%)</div>
          <div class="adv-gauge-track"><span class="adv-gauge-fill is-${emgCls}" style="width:${emgPct}%"></span></div>
          ${sea && sea.status !== "disabled" ? `
            <h3 style="margin-top:12px">🐑 ${esc(t("advSeasonalGaugeT"))}</h3>
            <div class="mu nm">${esc(fmt(sea.seasonalBalance))} / ${esc(fmt(sea.targetBuffer))} (${sea.pctOfTarget}%) · ${esc(fmt(sea.monthlyRequired))}/${esc(t("month"))}</div>
            <div class="adv-gauge-track"><span class="adv-gauge-fill is-${seaCls}" style="width:${sea.pctOfTarget}%"></span></div>
          ` : ""}
          <div class="sci-band${drain?.isDraining ? " is-warn" : ""}" style="margin-top:10px">
            <b>💧 ${esc(t("advReserveDrainT"))}</b>
            <div class="mu nm">${drain?.isDraining
              ? esc(t("advReserveDrainB").replace("#", fmt(drain.netDrain3m)).replace("$", fmt(drain.avgMonthlyDrain)))
              : esc(t("advReserveDrainNone"))}</div>
          </div>
        </div>
      </div>
      <div class="adv-sec">
        <div class="card">
          ${liqTips.length ? `<div class="tips-list">${liqTips.map(renderTipCardHtml).join("")}</div>` : `<div class="mu">${esc(t("advAllClean"))}</div>`}
        </div>
      </div>
    `;
  } else if (advTab === "debts") {
    const debtTips = rep.allTips.filter((x) => x.domain === "debts");
    const cd = rep.diagnostics?.creditAndDebt;
    const burdenPct = cd?.fixedBurdenPct != null ? Math.min(100, Math.round(cd.fixedBurdenPct)) : 0;
    const burdenCls = burdenPct >= 65 ? "er" : burdenPct >= 50 ? "wa" : "ok";
    bodyHtml = `
      <div class="adv-sec">
        ${cd && cd.fixedBurdenPct != null ? `
          <div class="card">
            <h3 style="margin-top:0">🔒 ${esc(t("advFixedLockT"))}</h3>
            <div class="mu nm">${esc(fmt(cd.fixedBurdenTotal))} (${Math.round(cd.fixedBurdenPct)}%)</div>
            <div class="adv-gauge-track"><span class="adv-gauge-fill is-${burdenCls}" style="width:${burdenPct}%"></span></div>
          </div>
        ` : ""}
        ${debtHtml}
        ${makeBillsHtml(0)}
      </div>
      <div class="adv-sec">
        <div class="card">
          ${debtTips.length ? `<div class="tips-list">${debtTips.map(renderTipCardHtml).join("")}</div>` : `<div class="mu">${esc(t("advAllClean"))}</div>`}
        </div>
      </div>
    `;
  } else if (advTab === "habits") {
    const habitTips = rep.allTips.filter((x) => x.domain === "habits");
    const canSwitchEnv = L.cfg?.mode !== BUDGET_MODES.envelope;
    bodyHtml = `
      <div class="adv-sec">
        ${structCardHtml}
        ${canSwitchEnv ? `
          <div class="card" style="margin-top:10px">
            <h3 style="margin-top:0">✉️ ${esc(t("advEnvelopeSwitchT"))}</h3>
            <div class="mu" style="margin-bottom:8px">${esc(t("advEnvelopeSwitchB").replace("#", (rep.diagnostics?.overHits || []).slice(0, 2).map((h) => catName(h.cat)).join(t("listSep")) || "—"))}</div>
            <button type="button" class="btn" data-adv-envelope="1">${esc(t("advEnvelopeApplyBtn"))}</button>
          </div>
        ` : ""}
      </div>
      <div class="adv-sec">
        <div class="card">
          ${habitTips.length ? `<div class="tips-list">${habitTips.map(renderTipCardHtml).join("")}</div>` : `<div class="mu">${esc(t("advNoUrgent"))}</div>`}
        </div>
      </div>
      ${rep.allGrowthTips.length ? `
        <div class="adv-sec">
          <div class="adv-sec-tag">${esc(t("advLvl5"))} (${rep.allGrowthTips.length})</div>
          <div class="card"><div class="tips-list">${rep.allGrowthTips.map(renderTipCardHtml).join("")}</div></div>
        </div>
      ` : ""}
    `;
  } else if (advTab === "lab") {
    bodyHtml = `
      <div class="adv-sec">
        ${buyCardHtml}
        ${whatIfCardHtml}
        ${shockCardHtml}
      </div>
    `;
  } else {
    bodyHtml = `
      ${domainStripHtml}
      ${scenAndCelHtml}
      ${lvl2Html}
      <div class="adv-sec">
        <div class="adv-sec-tag">${esc(t("advLvl3"))}</div>
        ${buyCardHtml}
        ${whatIfCardHtml}
        ${structCardHtml}
        ${shockCardHtml}
        ${debtHtml}
        ${makeBillsHtml(6)}
      </div>
      ${lvl4Html}
      ${lvl5Html}
    `;
  }

  container.innerHTML = `${lvl1Html}${hubTabsHtml}${bodyHtml}`;
}

export function renderFinancialTips(container, L, month, opts) {
  return renderFinancialAdvisor(container, L, month, opts);
}
