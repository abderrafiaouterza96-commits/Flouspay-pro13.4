// FlousPay v13.0 — constants.js
// Static configuration shared by every module. No logic, no imports.
export const APP_VERSION = "13.0.0";
export const DATA_SCHEMA_VERSION = 4;
export const DEFAULT_MAIN_CURRENCY = "MAD";

/* ---------------- currencies ----------------
 * `rate` = value of ONE unit of the currency expressed in MAD (MAD = 1).
 * Rough starting values (consistent with SAR/AED dollar pegs), NOT live quotes:
 * the user can override them in the app (finance.js -> setRates) and each transaction freezes its own rate. */
export const CURRENCIES = Object.freeze([
  { code: "MAD", symbol: "DH", ar: "درهم", decimals: 2, rate: 1 },
  { code: "EUR", symbol: "€", ar: "يورو", decimals: 2, rate: 10.8 },
  { code: "USD", symbol: "$", ar: "دولار", decimals: 2, rate: 9.4 },
  { code: "SAR", symbol: "ر.س", ar: "ريال سعودي", decimals: 2, rate: 2.5 },
  { code: "AED", symbol: "د.إ", ar: "درهم إماراتي", decimals: 2, rate: 2.56 },
  { code: "GBP", symbol: "£", ar: "جنيه إسترليني", decimals: 2, rate: 12.5 },
  { code: "CNY", symbol: "¥", ar: "يوان", decimals: 2, rate: 1.3 },
]);
export const CURRENCY_BY_CODE = Object.freeze(Object.fromEntries(CURRENCIES.map((c) => [c.code, c])));

/* ---------------- accounts, savings kinds & transactions ---------------- */
// liability: a negative balance means money owed (counted in net worth as a liability, not as an asset).
export const ACCOUNT_TYPES = Object.freeze([
  { id: "bank", icon: "🏦", liability: false, color: "#0ea5e9" },
  { id: "cash", icon: "💵", liability: false, color: "#0f766e" },
  { id: "virtual", icon: "📱", liability: false, color: "#14b8a6" },
  { id: "credit_card", icon: "💳", liability: true, color: "#ef4444" },
  { id: "savings", icon: "🐖", liability: false, color: "#a855f7" },
]);
export const ACCOUNT_TYPE_IDS = Object.freeze(ACCOUNT_TYPES.map((a) => a.id));

// Ch. 5 / 10: Every savings account has an explicit purpose so emergency runway never mixes with goals/seasonal jars.
export const SAVINGS_KINDS = Object.freeze(["emergency", "seasonal", "goal", "general"]);
export const GOAL_PRIORITIES = Object.freeze(["high", "medium", "low"]);

export const TX_TYPES = Object.freeze({ expense: "expense", income: "income", transfer: "transfer" });
export const RECURRENCE = Object.freeze(["weekly", "monthly", "quarterly", "yearly"]);
export const BUDGET_MODES = Object.freeze({ split: "split", envelope: "envelope" });

// Centralized transaction classification matrix (Chapter 2 + Audit 4.1)
export const TX_KIND = Object.freeze({
  income_operating:     Object.freeze({ ledger: "income",          inBudget: true,  affectsNetWorth: true  }),
  auto_salary:          Object.freeze({ ledger: "income",          inBudget: true,  affectsNetWorth: true  }),
  income_extraordinary: Object.freeze({ ledger: "income_extra",    inBudget: false, affectsNetWorth: true  }),
  operating_expense:    Object.freeze({ ledger: "expense",         inBudget: true,  affectsNetWorth: true  }),
  recurring:            Object.freeze({ ledger: "expense",         inBudget: true,  affectsNetWorth: true  }),
  transfer:             Object.freeze({ ledger: "transfer",        inBudget: false, affectsNetWorth: false }),
  savings_transfer:     Object.freeze({ ledger: "savings",         inBudget: false, affectsNetWorth: false }),
  goal_contribution:    Object.freeze({ ledger: "savings",         inBudget: false, affectsNetWorth: false }),
  debt_received:        Object.freeze({ ledger: "financing",       inBudget: false, affectsNetWorth: false }),
  debt_payment:         Object.freeze({ ledger: "financing",       inBudget: true,  affectsNetWorth: false }),
  debt_interest:        Object.freeze({ ledger: "expense",         inBudget: true,  affectsNetWorth: true  }),
  lend:                 Object.freeze({ ledger: "asset",           inBudget: false, affectsNetWorth: false }),
  lent_repayment:       Object.freeze({ ledger: "asset",           inBudget: false, affectsNetWorth: false }),
  writeoff:             Object.freeze({ ledger: "loss",            inBudget: false, affectsNetWorth: true  }),
  writeoff_recovery:    Object.freeze({ ledger: "recovery",        inBudget: false, affectsNetWorth: true  }),
  reserve_spend:        Object.freeze({ ledger: "reserve_expense", inBudget: false, affectsNetWorth: true  }),
  reconciliation:       Object.freeze({ ledger: "adjust",          inBudget: false, affectsNetWorth: true  }),
  migration_correction: Object.freeze({ ledger: "adjust",          inBudget: false, affectsNetWorth: true  }),
});

// Accounts created automatically; they also receive v11.1 data (wallet "cash" -> acc_cash, "card" -> acc_bank).
export const DEFAULT_ACCOUNT_IDS = Object.freeze({ cash: "acc_cash", bank: "acc_bank" });
export const LEGACY_WALLET_TO_ACCOUNT = Object.freeze({ cash: "acc_cash", card: "acc_bank" });

/* ---------------- budget groups & categories ---------------- */
// `legacy` = the v11.1 short code (nec / sav / per); `pct` = unified Ch. 7 50/20/30 share.
export const BUDGET_GROUPS = Object.freeze([
  { id: "necessities", legacy: "nec", pct: 50, color: "#0ea5e9", icon: "🏠" },
  { id: "debts_savings", legacy: "sav", pct: 20, color: "#a855f7", icon: "🐖" },
  { id: "personal", legacy: "per", pct: 30, color: "#f59e0b", icon: "🎉" },
]);
export const DEFAULT_SPLIT = Object.freeze([50, 20, 30]);

// `key` is the v11.1 Arabic key — it stays the stored value so existing data keeps matching.
// `id` is a stable slug for locales.json (e.g. "cat.food"). Order = v11.1 order.
export const DEFAULT_CATEGORIES = Object.freeze([
  { key: "التقدية", id: "food", group: "necessities", color: "#0f766e", icon: "🛒" },
  { key: "الكراء", id: "rent", group: "necessities", color: "#6366f1", icon: "🏠" },
  { key: "السلف", id: "loans", group: "debts_savings", color: "#a855f7", icon: "🤝" },
  { key: "فواتير وتعبئة", id: "bills_topup", group: "necessities", color: "#f59e0b", icon: "🧾" },
  { key: "طرونسبور/مازوط", id: "transport_fuel", group: "necessities", color: "#0ea5e9", icon: "🚕" },
  { key: "صحة", id: "health", group: "necessities", color: "#ef4444", icon: "💊" },
  { key: "مناسبات", id: "events", group: "personal", color: "#ec4899", icon: "🎁" },
  { key: "مقهى وترفيه", id: "cafe_fun", group: "personal", color: "#8b5cf6", icon: "☕" },
  { key: "تسديد ديون", id: "debt_payment", group: "debts_savings", color: "#64748b", icon: "💸" },
  { key: "ادخار", id: "saving", group: "debts_savings", color: "#10b981", icon: "🐖" },
  { key: "الكراء/السلف", id: "rent_loans", group: "necessities", color: "#818cf8", icon: "🏘️" },
  { key: "إعانة عائلية", id: "family_support", group: "necessities", color: "#0d9488", icon: "🤲" },
]);
export const CATEGORY_BY_KEY = Object.freeze(Object.fromEntries(DEFAULT_CATEGORIES.map((c) => [c.key, c])));
export const SPECIAL_CATEGORIES = Object.freeze({ debt: "تسديد ديون", savings: "ادخار", lend: "السلف" });
export const CAPS_EXCLUDED_CATEGORIES = Object.freeze(["الكراء/السلف", "ادخار"]);

export const DEFAULT_QUICK_BUTTONS = Object.freeze([
  Object.freeze({ id: "q1", nk: "n1", ic: "☕", amt: 12, cat: "مقهى وترفيه" }),
  Object.freeze({ id: "q2", nk: "n2", ic: "🚕", amt: 15, cat: "طرونسبور/مازوط" }),
  Object.freeze({ id: "q3", nk: "n3", ic: "📱", amt: 20, cat: "فواتير وتعبئة" }),
]);

/* ---------------- Moroccan Seasonal Fund defaults (Ch. 5 & 11) ---------------- */
// Sum = 4800 MAD / yr = 400 MAD / mo; user can edit or delete items freely.
export const SEASONAL_PRESETS = Object.freeze([
  Object.freeze({ id: "eid_adha", annual: 2500, nameKey: "seaEidAdha", icon: "🐑" }),
  Object.freeze({ id: "school", annual: 1000, nameKey: "seaSchool", icon: "🎒" }),
  Object.freeze({ id: "eid_fitr", annual: 600, nameKey: "seaEidFitr", icon: "🌙" }),
  Object.freeze({ id: "car_tax", annual: 700, nameKey: "seaCarTax", icon: "🚗" }),
]);

/* ---------------- Unified Financial Health Thresholds (Ch. 7, editable in Settings) ---------------- */
export const HEALTH_LIMITS = Object.freeze({
  savingsGood: 20,
  savingsWarn: 10,
  needsGood: 50,
  needsWarn: 60,
  wantsGood: 30,
  wantsWarn: 40,
  debtDtiGood: 20,
  debtDtiWarn: 36,
  debtDtiCrisis: 43,
  commitGood: 50,
  commitWarn: 65,
  emergencyMinMonths: 1,
  emergencyOkMonths: 3,
  emergencyVolatileMonths: 6,
  paceWarnPct: 15,
  earlyCycleDays: 7,
});

/* ---------------- Documented Advisor Constants (Ch. 3, 5, 7, 9 & Audit 4.6) ---------------- */
export const ADVISOR_CONSTANTS = Object.freeze({
  defaultPaySelfPct: 15,
  essentialBurnFloorRatio: 0.72,
  volatilityModerateCv: 0.12,
  volatilityVolatileCv: 0.30,
  cvTargetMonthsStable: 3,
  cvTargetMonthsModerate: 4.5,
  cvTargetMonthsVolatile: 6,
  maxAdvisorMessages: 3,
  surplusPromptMin: 20,
  extraIncomeSaveShare: 0.70,
  extraIncomeFunShare: 0.30,
  raiseSaveShare: 0.50,
  raiseLifestyleShare: 0.50,
  largePurchaseIncomeShare: 0.35,
  dueBillHorizonDays: 7,
  anomalyMinZScore: 1.5,
  creepMinGrowthPct: 15,
});

/* ---------------- Living Profile & Minimum Living Standard Constants ---------------- */
export const CITY_TIERS = Object.freeze(["major", "medium", "small"]);
export const HOUSING_TYPES = Object.freeze(["rent", "own", "family"]);
export const TRANSPORT_TYPES = Object.freeze(["public", "car", "walk"]);
export const INCOME_STABILITY_TYPES = Object.freeze(["stable", "irregular"]);

export const CITY_COST_FACTORS = Object.freeze({
  major: 1.0,   // Default baseline: 50 MAD/day single adult food floor (Casablanca/Rabat/Tanger/Marrakech)
  medium: 0.9,  // 45 MAD/day
  small: 0.8,   // 40 MAD/day
});

export const TRANSPORT_DAILY_DEFAULTS = Object.freeze({
  public: 10, // 300 MAD/mo public transit
  car: 30,    // 900 MAD/mo fuel/maintenance
  walk: 0,    // Remote/walking
});

export const LIVING_STANDARD_DEFAULTS = Object.freeze({
  foodAdultBaseDaily: 50,
  extraAdultWeight: 0.75,
  childWeight: 0.5,
  healthDailyDefault: 5, // 150 MAD/mo basic pharmacy/hygiene
  ramadanFoodMultiplier: 1.2,
  maxSurplusSaveShare: 0.5, // Never suggest saving > 50% of surplus above bills + living floor
});

export const LIVING_PROFILE_DEFAULTS = Object.freeze({
  adults: 1,
  children: 0,
  cityTier: "major",
  housingType: "rent",
  transportType: "public",
  incomeStability: "stable",
  weakestIncomeFallback: 0,
  ramadanBoost: false,
  customDailyFood: null,
  customDailyTransport: null,
  customDailyHealth: null,
  configured: false,
});

export const ADEQUACY_BANDS = Object.freeze({
  tightMin: 1.0,
  moderateMin: 1.3,
  comfortableMin: 2.0,
});

/* ---------------- colour palettes ---------------- */
export const CUSTOM_CATEGORY_PALETTE = Object.freeze(["#14b8a6", "#f97316", "#84cc16", "#06b6d4", "#d946ef", "#a16207", "#e11d48", "#4f46e5"]);
export const CHART_PALETTE = Object.freeze(["#0f766e", "#6366f1", "#a855f7", "#f59e0b", "#0ea5e9", "#ef4444", "#ec4899", "#8b5cf6", "#64748b", "#10b981", "#818cf8", "#14b8a6", "#f97316", "#84cc16", "#06b6d4"]);
export const ACCOUNT_COLORS = Object.freeze(["#0ea5e9", "#0f766e", "#ef4444", "#a855f7", "#f59e0b", "#10b981", "#6366f1", "#ec4899"]);
export const BRAND = Object.freeze({ primary: "#047857", primaryDark: "#065f46", gold: "#d4a017", background: "#f4f6f5", ok: "#16a34a", warn: "#eab308", danger: "#dc2626" });

/* ---------------- limits ---------------- */
export const LIMITS = Object.freeze({ maxCatchUp: 12, maxDebtMonths: 1200, maxEnvelopeMonths: 120, rollbackToleranceDays: 1 });
