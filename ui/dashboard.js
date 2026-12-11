// FlousPay v12.0 — ui/dashboard.js
// Redesigned mobile-first Budget dashboard: Hero Card + Daily Gauge, Accounts Carousel, Tabbed Analytics,
// Budget & Archive Dialog, Date-Grouped Swipe List, Bottom-Sheet Add/Edit (expense/income/transfer), and Safe Undo.
import { BUDGET_MODES, BUDGET_GROUPS, DEFAULT_CATEGORIES, CAPS_EXCLUDED_CATEGORIES, DEFAULT_ACCOUNT_IDS } from "../constants.js";
import {
  overview, netWorth, accountsView, envelopeState, addTransaction, addTransactionWithReceipt, splitExpense, updateTransaction,
  deleteTransaction, searchTransactions, assignEnvelope, moveEnvelope, closeMonth, deleteArchive, syncSalaryToAccount,
  addCustomCategory, deleteCustomCategory, allCategories, classifyTx, computeSalaryDistributionPlan, getCycleSurplusCandidate,
  contributeToGoal, addTransfer, addAccount, txMain, todayStr, addDays, monthOf, addMonths, newOpId, r2,
} from "../finance.js";
import { compressReceipt, getReceipt, getReceiptDataUrl, kvGet, kvSet } from "../store.js";
import { t, catName, esc, fmt, weekdayName, dayTxt, dailyTitle, isRtl, formatMonthYear, getLang, accName } from "./i18n.js";
import {
  renderHealthStrip, renderPieChart, renderFixedFlexibleBar, renderSankeyChart,
  renderCategoryDeltaChart, renderYearlyChart, renderWealthCharts,
  renderPaceChart, renderWeekdayChart,
} from "./charts.js";
import { toast, showImagePreview, fillCategorySelects } from "./modals.js";
import { renderAccountsStrip } from "./accounts.js";
import { openReport } from "./report.js";
import { getAdvisorAlertBadge } from "./tips.js";
import { scanReceiptImage } from "./receiptOcr.js";

const $ = (id) => document.getElementById(id);

export function handleTipAction(act) {
  if (!act) return;
  if (act === "modal:budget") {
    $("dBudget")?.showModal();
  } else if (act === "toast:snow") {
    toast(t("advDebtSnowApplied"));
  } else if (act === "toast:aval") {
    toast(t("advDebtAvalApplied"));
  } else if (act === "toast:envelope") {
    toast(t("advEnvelopeApplied"));
  } else if (act === "modal:add-income") {
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("flouspay:open-add-tx", { detail: { type: "income" } }));
    }
  } else if (act === "tab:lent") {
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("flouspay:open-lent"));
      window.dispatchEvent(new CustomEvent("flouspay:switch-tab", { detail: { tab: "d" } }));
    }
  } else if (act === "sweep:surplus") {
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("flouspay:sweep-surplus"));
    }
  } else if (act.startsWith("tab:")) {
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("flouspay:switch-tab", { detail: { tab: act.slice(4) } }));
    }
  } else if (act.startsWith("settings:")) {
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("flouspay:open-settings-sec", { detail: { section: act.slice(9) } }));
    }
  }
}

const GAUGE_R = 29;
const GAUGE_C = 2 * Math.PI * GAUGE_R;

function whenText(k) {
  return k < 0 ? t("dLate").replace("#", -k) : k === 0 ? t("dToday") : k === 1 ? t("dTom") : t("dIn").replace("#", k);
}

function dayGroupLabel(dateStr, today, yesterday) {
  if (dateStr === today) return `${t("today")} · ${dateStr}`;
  if (dateStr === yesterday) return `${t("yesterday")} · ${dateStr}`;
  return dateStr;
}

const collapsedEnvParents = new Set();
let chartCallbacks = { onSelectCategory: null, onSelectMonth: null };
let cachedLastAcc = "";
let cachedLastCat = "";

function renderCategoryPills(L, selectedKey) {
  const box = $("eCatGrid");
  if (!box) return;
  const cats = allCategories(L);
  const byKey = new Map(cats.map((c) => [c.key, c]));
  const ordered = [];
  for (const c of cats) {
    if (c.parentCat && byKey.has(c.parentCat)) continue;
    ordered.push(c);
    for (const ch of cats) {
      if (ch.parentCat === c.key) ordered.push(ch);
    }
  }
  const activeKey = selectedKey && cats.some((c) => c.key === selectedKey) ? selectedKey : ordered[0]?.key || "";
  box.innerHTML = ordered.map((c) => {
    const isSub = !!(c.parentCat && byKey.has(c.parentCat));
    return `
      <button type="button" class="cat-pill${c.key === activeKey ? " on" : ""}" data-catpill="${esc(c.key)}">
        <i style="background:${esc(c.color || "#64748b")}"></i>
        <span>${isSub ? "↳ " : ""}${esc(c.icon || "")} ${esc(catName(c.key))}</span>
      </button>
    `;
  }).join("");
  if ($("eC") && activeKey) $("eC").value = activeKey;
}

function updateSelectedAccountHint(L) {
  const hint = $("eAccBal");
  const sel = $("eW");
  if (!hint || !sel || !L) return;
  const view = accountsView(L, { asOf: todayStr() }).find((a) => a.id === sel.value);
  hint.textContent = view ? `${t("accSelBal")}${fmt(view.balance, view.currency)}` : "";
}

export function renderDashboard(L, month, { quickButtons = [] } = {}) {
  const ov = overview(L, month, todayStr());
  const nw = netWorth(L);
  const activeAccounts = L.accounts.filter((a) => !a.archived);

  // Due alerts + Envelope >=80% ceiling alerts
  if ($("al")) {
    let alHtml = ov.dueAlerts.map(
      (o) => `<div class="al${o.daysDelta < 0 ? " late" : ""}">⏰ <b>${esc(o.name)}</b> — ${esc(whenText(o.daysDelta))} · <span class="nm">${esc(fmt(o.remaining, o.currency))}</span></div>`
    ).join("");
    if (L.cfg.mode === BUDGET_MODES.envelope && month === monthOf(todayStr()) && Array.isArray(ov.budget?.rows)) {
      const topWarns = ov.budget.rows
        .map((r) => {
          const cap = r2(Math.max(0, r.rolloverIn) + r.assigned);
          if (!(cap > 0)) return null;
          const ratio = r.spent / cap;
          return ratio >= 0.8 ? { cat: r.cat, pct: Math.round(ratio * 100), over: ratio > 1 } : null;
        })
        .filter(Boolean)
        .sort((a, b) => b.pct - a.pct);
      if (topWarns.length) {
        const hasOver = topWarns.some((w) => w.over);
        const chips = topWarns.slice(0, 4).map((w) =>
          esc(t(w.over ? "envOverItem" : "envWarnItem").replace("#", catName(w.cat)).replace("$", w.pct))
        ).join(" · ");
        alHtml += `<div class="al${hasOver ? " late" : ""}">🔔 <b>${esc(t("envWarnTitle"))}:</b> ${chips}</div>`;
      }
    }
    const surplus = getCycleSurplusCandidate(L, month, todayStr());
    if (surplus) {
      const targetName = surplus.targetGoal ? surplus.targetGoal.name : (surplus.targetEmg ? accName(surplus.targetEmg) : t("savKind_emergency"));
      alHtml += `<div class="al ok">✨ <b>${esc(t("advSurplusT"))}</b> — ${esc(t("advSurplusB").replace("#", fmt(surplus.remaining)))} (${esc(targetName)}) <button type="button" class="btn g" data-sweep-surplus="1" style="margin-inline-start:8px;padding:4px 10px;font-size:.76rem">${esc(t("advSurplusAct"))}</button></div>`;
    }
    $("al").innerHTML = alHtml;
  }

  if ($("earlyCycleBadge")) {
    $("earlyCycleBadge").hidden = !ov.forecast?.isEarlyCycle;
  }

  // Optional 1-line Financial Advisor urgent banner ONLY when Crisis Mode is ON or urgent danger detected
  const advSlot = $("advUrgentSlot");
  if (advSlot) {
    const badge = getAdvisorAlertBadge(L, month, todayStr());
    if (badge.crisisActive || badge.severity === "er") {
      const msg = badge.crisisActive
        ? t("advBannerCrisis").replace("#", fmt(badge.survivalDaily))
        : t("advBannerUrgent");
      advSlot.innerHTML = `
        <div class="adv-urgent-banner${badge.crisisActive ? " is-crisis" : ""}">
          <span>${badge.crisisActive ? "🛡️" : "💡"} <b>${esc(msg)}</b></span>
          <button type="button" class="btn g" data-open-adv="1">${esc(t("advBannerOpen"))}</button>
        </div>
      `;
    } else {
      advSlot.innerHTML = "";
    }
  }

  // Hero Net Worth
  if ($("heroNw")) {
    $("heroNw").innerHTML = `<span class="hero-nw-lbl">${esc(t("accNetWorth"))}</span><b class="hero-nw-val nm">${esc(fmt(nw.netWorth))}</b>`;
  }

  const inc = ov.income, spent = ov.totals.expense, rem = r2(inc - spent);

  // Monthly income controls (inside Settings -> Budget next to payday)
  const hasVarIncome = ov.totals.incomeCount > 0 || !!L.cfg.incomeMigrated;
  const incInput = $("inc");
  const incAcc = $("incAcc");
  const saveIncBtn = $("bSaveInc");
  const budIncVal = $("budIncVal");
  const editSingleIncBtn = $("bEditSingleInc");
  if (incAcc) {
    const prevAcc = incAcc.value;
    const fallbackAcc = activeAccounts.some((a) => a.id === DEFAULT_ACCOUNT_IDS.bank)
      ? DEFAULT_ACCOUNT_IDS.bank
      : (activeAccounts[0]?.id || "");
    incAcc.innerHTML = activeAccounts.map((a) => `<option value="${esc(a.id)}">${esc(accName(a))} (${esc(a.currency)})</option>`).join("");
    incAcc.value = (prevAcc && activeAccounts.some((a) => a.id === prevAcc))
      ? prevAcc
      : (L.settings?.autoSalaryAcc && activeAccounts.some((a) => a.id === L.settings.autoSalaryAcc) ? L.settings.autoSalaryAcc : fallbackAcc);
    incAcc.hidden = hasVarIncome;
  }
  if (incInput) {
    incInput.hidden = hasVarIncome;
    if (document.activeElement !== incInput) incInput.value = L.legacyIncome || "";
  }
  if (saveIncBtn) saveIncBtn.hidden = hasVarIncome;
  if (budIncVal) {
    budIncVal.hidden = !hasVarIncome;
    budIncVal.textContent = hasVarIncome ? fmt(inc) : "";
  }
  if (editSingleIncBtn) {
    const monthIncs = L.tx.filter((x) => (x.type || "expense") === "income" && !x.nonOperating && monthOf(x.date) === month);
    editSingleIncBtn.hidden = monthIncs.length !== 1;
    editSingleIncBtn.dataset.txid = monthIncs.length === 1 ? monthIncs[0].id : "";
  }
  if ($("sI")) $("sI").textContent = fmt(inc);
  if ($("sE")) {
    $("sE").textContent = ov.totals.reserveSpend > 0
      ? `${fmt(spent)} (+${fmt(ov.totals.reserveSpend)} 🐖)`
      : fmt(spent);
  }
  if ($("sR")) {
    $("sR").textContent = fmt(rem);
    $("sR").style.color = rem < 0 ? "var(--er)" : "inherit";
  }

  // Spending ratio bar
  const p = inc > 0 ? (spent / inc) * 100 : spent > 0 ? 100 : 0;
  const col = p > 90 ? "var(--er)" : p >= 75 ? "var(--wa)" : "var(--ok)";
  if ($("pbar")) { $("pbar").style.width = `${Math.min(p, 100)}%`; $("pbar").style.background = col; }
  if ($("pct")) { $("pct").textContent = `${p.toFixed(0)}%`; $("pct").style.color = col; }
  if ($("pmsg")) $("pmsg").textContent = t(p > 90 ? "m3" : p >= 75 ? "m2" : "m1");

  // Safe daily budget SVG Gauge (with basic/free split or structural deficit alert)
  if ($("daily")) {
    const d = ov.daily;
    if (d.days && d.isStructuralDeficit) {
      $("daily").innerHTML = `
        <div class="living-deficit-box">
          <div class="living-deficit-hd">⚠️ ${esc(t("livingDeficitBadge"))}</div>
          <div class="mu" style="margin-top:3px">${esc(t("livingDeficitSub").replace("#", fmt(d.shortfallMonthly || 0)))}</div>
          <div class="mu nm" style="margin-top:4px">${esc(t("livingFloorTitle"))}: <b>${esc(fmt(d.living?.cycleFloor || 0))}</b></div>
        </div>
      `;
    } else if (d.days) {
      const remRatio = inc > 0 ? Math.max(0, Math.min(1, d.remaining / inc)) : (d.remaining > 0 ? 1 : 0);
      const offset = GAUGE_C * (1 - remRatio);
      const gCol = d.remaining > 0 ? "var(--ok)" : "var(--er)";
      const hasSplit = (d.basicPerDay ?? 0) > 0 || (d.freePerDay ?? 0) > 0;
      $("daily").innerHTML = `
        <div class="gauge-wrap">
          <svg class="gauge-svg" viewBox="0 0 72 72" aria-hidden="true">
            <circle class="gauge-bg" cx="36" cy="36" r="${GAUGE_R}"/>
            <circle class="gauge-arc" cx="36" cy="36" r="${GAUGE_R}" stroke="${gCol}" stroke-dasharray="${GAUGE_C.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>
          </svg>
          <div class="gauge-meta">
            <div class="mu">${esc(dailyTitle(d.days))}</div>
            <div class="gauge-val nm" style="color:${gCol}">${esc(fmt(d.perDay ?? 0))}</div>
            <div class="mu">${esc(t("left"))} <span class="nm">${esc(fmt(d.remaining))}</span> ÷ ${esc(dayTxt(d.days))}</div>
            ${hasSplit ? `<div class="daily-split nm">${esc(t("dailyBasicPart"))}: <b>${esc(fmt(d.basicPerDay ?? 0))}</b> · ${esc(t("dailyFreePart"))}: <b>${esc(fmt(d.freePerDay ?? 0))}</b></div>` : ""}
          </div>
        </div>
      `;
    } else {
      $("daily").innerHTML = `<div class="mu">${esc(t("dailyNo"))}</div>`;
    }
  }

  // Accounts horizontal carousel
  renderAccountsStrip($("wl"), L, month);

  // Move #rule slot cleanly: Envelopes live inside Settings -> Budget (#ruleEnvHost), Smart Split lives inside #dBudget (#ruleSplitHost)
  const ruleEl = $("rule");
  if (ruleEl) {
    const targetHost = L.cfg.mode === BUDGET_MODES.envelope ? $("ruleEnvHost") : $("ruleSplitHost");
    if (targetHost && ruleEl.parentElement !== targetHost) {
      targetHost.appendChild(ruleEl);
    }
    if (L.cfg.mode === BUDGET_MODES.envelope) {
      const env = ov.budget;
      const cats = allCategories(L);
      const catMap = new Map(cats.map((c) => [c.key, c]));
      const roots = [];
      const subsByParent = new Map();
      for (const r of env.rows) {
        const meta = catMap.get(r.cat);
        if (meta && meta.parentCat && catMap.has(meta.parentCat)) {
          if (!subsByParent.has(meta.parentCat)) subsByParent.set(meta.parentCat, []);
          subsByParent.get(meta.parentCat).push(r);
        } else {
          roots.push(r);
        }
      }

      const renderEnvHtml = roots.map((r) => {
        const meta = catMap.get(r.cat);
        const subs = subsByParent.get(r.cat) || [];
        const hasSubs = subs.length > 0;
        const isCollapsed = collapsedEnvParents.has(r.cat);
        const totSpent = r2(r.spent + subs.reduce((a, x) => a + x.spent, 0));
        const totAvail = r2(r.available + subs.reduce((a, x) => a + x.available, 0));

        if (!hasSubs) {
          return `
            <div class="env-group">
              <div class="env-row">
                <div>
                  <b>${esc(meta?.icon || "")} ${esc(catName(r.cat))}</b>
                  <div class="mu nm">${esc(t("use"))}: ${esc(fmt(r.spent))} · ${esc(t("envAvail"))}: <span style="color:${r.available < 0 ? "var(--er)" : "var(--ok)"}">${esc(fmt(r.available))}</span></div>
                </div>
                <input type="number" min="0" step="1" data-envcat="${esc(r.cat)}" value="${r.assigned || ""}" placeholder="0" aria-label="${esc(catName(r.cat))}">
                <div class="env-act">
                  <button type="button" class="btn g" data-envsave="${esc(r.cat)}">${esc(t("save"))}</button>
                  <button type="button" class="btn g env-sub-btn" data-add-subenv="${esc(r.cat)}" title="${esc(t("addSubWallet"))}" aria-label="${esc(t("addSubWallet"))}">+📂</button>
                </div>
              </div>
            </div>
          `;
        }

        return `
          <div class="env-group">
            <div class="env-group-hd">
              <button type="button" class="env-group-title" data-envtoggle="${esc(r.cat)}">
                <span>${isCollapsed ? "▸" : "▾"}</span>
                <div>
                  <b>${esc(meta?.icon || "")} ${esc(catName(r.cat))}</b>
                  <span class="pill-badge nm">${esc(t("subWalletCount").replace("#", subs.length))}</span>
                  <div class="mu nm">${esc(t("use"))}: ${esc(fmt(totSpent))} · ${esc(t("envAvail"))}: <span style="color:${totAvail < 0 ? "var(--er)" : "var(--ok)"}">${esc(fmt(totAvail))}</span></div>
                </div>
              </button>
              <button type="button" class="btn g env-sub-btn" data-add-subenv="${esc(r.cat)}">${esc(t("addSubWallet"))}</button>
            </div>
            ${isCollapsed ? "" : `
              <div class="sub-env-list">
                <div class="env-row">
                  <span class="mu">${esc(t("directAlloc"))} · <span class="nm" style="color:${r.available < 0 ? "var(--er)" : "var(--ok)"}">${esc(fmt(r.available))}</span></span>
                  <input type="number" min="0" step="1" data-envcat="${esc(r.cat)}" value="${r.assigned || ""}" placeholder="0" aria-label="${esc(catName(r.cat))}">
                  <button type="button" class="btn g" data-envsave="${esc(r.cat)}">${esc(t("save"))}</button>
                </div>
                ${subs.map((sr) => {
                  const sMeta = catMap.get(sr.cat);
                  return `
                    <div class="env-row is-sub">
                      <div>
                        <b>${esc(sMeta?.icon || "📂")} ${esc(catName(sr.cat))}</b>
                        <div class="mu nm">${esc(t("use"))}: ${esc(fmt(sr.spent))} · ${esc(t("envAvail"))}: <span style="color:${sr.available < 0 ? "var(--er)" : "var(--ok)"}">${esc(fmt(sr.available))}</span></div>
                      </div>
                      <input type="number" min="0" step="1" data-envcat="${esc(sr.cat)}" value="${sr.assigned || ""}" placeholder="0" aria-label="${esc(catName(sr.cat))}">
                      <div class="env-act">
                        <button type="button" class="btn g" data-envsave="${esc(sr.cat)}">${esc(t("save"))}</button>
                        <button type="button" class="btn d" data-del-subenv="${esc(sr.cat)}" aria-label="${esc(t("del"))}">✕</button>
                      </div>
                    </div>
                  `;
                }).join("")}
              </div>
            `}
          </div>
        `;
      }).join("");

      const envWarns = env.rows
        .map((r) => {
          const cap = r2(Math.max(0, r.rolloverIn) + r.assigned);
          if (!(cap > 0)) return null;
          const ratio = r.spent / cap;
          return ratio >= 0.8 ? { cat: r.cat, pct: Math.round(ratio * 100), over: ratio > 1 } : null;
        })
        .filter(Boolean)
        .sort((a, b) => b.pct - a.pct);

      const envWarnHtml = envWarns.length
        ? `<div class="env-warn-bar${envWarns.some((w) => w.over) ? " is-over" : ""}">
             <b>🔔 ${esc(t("envWarnTitle"))}</b>
             <div class="env-warn-chips">
               ${envWarns.slice(0, 6).map((w) => `<span class="env-warn-chip nm">${esc(t(w.over ? "envOverItem" : "envWarnItem").replace("#", catName(w.cat)).replace("$", w.pct))}</span>`).join("")}
             </div>
           </div>`
        : "";

      ruleEl.innerHTML = `
        <div class="row" style="border:0;padding:0 0 6px;flex-wrap:wrap">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <h2 style="margin:0">${esc(t("modeEnvTitle"))}</h2>
            <span class="pill-badge">${esc(formatMonthYear(month))}</span>
          </div>
          <b class="nm" style="color:${env.readyToAssign < 0 ? "var(--er)" : "var(--ok)"}">${esc(t("envReady"))}: ${esc(fmt(env.readyToAssign))}</b>
        </div>
        <div class="env-toolbar">
          <button type="button" class="btn g env-sub-btn" id="bAutoDistEnv"${env.readyToAssign > 0.009 ? "" : " disabled"}>${esc(t("envAutoDistBtn"))}</button>
          <button type="button" class="btn g env-sub-btn" id="bMoveEnvOpen">${esc(t("envMoveBtn"))}</button>
          <button type="button" class="btn g env-sub-btn" data-nc="eC">${esc(t("addMainWallet"))}</button>
        </div>
        ${envWarnHtml}
        ${renderEnvHtml}
      `;
    } else {
      const sp = ov.budget;
      const lbls = { necessities: "r1", debts_savings: "r2", personal: "r3" };
      ruleEl.innerHTML = `<h2>${esc(t("rule"))} ${(L.settings.split || [50, 20, 30]).join("/")}</h2>` + (sp.income > 0
        ? sp.groups.map((g) => {
          const q = (g.ratio || 0) * 100;
          const gCol = g.status === "over" ? "var(--er)" : g.status === "warn" ? "var(--wa)" : "var(--ok)";
          return `<div class="row" style="border:0;padding:0"><span>${esc(t(lbls[g.id]))} ${g.pct}%</span><b class="nm" style="color:${gCol}">${esc(fmt(g.spent))} / ${esc(fmt(g.budget))}</b></div>` +
            `<div class="pb"><i style="width:${Math.min(q, 100)}%;background:${gCol}"></i></div>` +
            (g.spent > g.budget ? `<div class="mu" style="color:var(--er);margin-top:-4px">${esc(t("over"))} ${esc(fmt(g.spent - g.budget))}</div>` : "");
        }).join("")
        : `<span class="mu">${esc(t("ruleNo"))}</span>`);
    }
  }

  // Category caps card (inside #dBudget)
  if ($("cp")) {
    $("cp").innerHTML = `<h2>${esc(t("capH"))}</h2>` + (!ov.caps.length
      ? `<span class="mu">${esc(t("capNo"))}</span>`
      : ov.caps.map((c) => {
        const cCol = c.status === "over" ? "var(--er)" : c.status === "warn" ? "var(--wa)" : "var(--ok)";
        return `<div class="row" style="border:0;padding:6px 0 0"><span>${esc(catName(c.cat))}</span><b class="nm" style="color:${cCol}">${esc(fmt(c.spent))} / ${esc(fmt(c.cap))}</b></div>` +
          `<div class="pb"><i style="width:${Math.min(c.pct, 100)}%;background:${cCol}"></i></div>` +
          (c.spent > c.cap ? `<div class="mu" style="color:var(--er);margin-top:-4px">${esc(t("over"))} ${esc(fmt(c.spent - c.cap))}</div>` : "");
      }).join(""));
  }

  // Quick add strip
  if ($("qb")) {
    $("qb").innerHTML = quickButtons.length
      ? quickButtons.map((q) => `<button type="button" class="btn g" data-qb="${esc(q.id)}">${esc((q.ic ? q.ic + " " : "") + (q.name != null ? q.name : t(q.nk)) + " " + q.amt)}</button>`).join("")
      : `<span class="mu">${esc(t("none"))}</span>`;
  }

  // Forecast, Month-over-Month, Monthly stats (inside Insights analytics pane)
  if ($("fc")) {
    const f = ov.forecast;
    let h = `<h3>${esc(t("fcH"))}</h3>`;
    if (!f.applicable) h += `<span class="mu">${esc(t("fcPast"))}</span>`;
    else if (!(f.income > 0)) h += `<span class="mu">${esc(t("fcNo"))}</span>`;
    else {
      const fCol = f.diff >= 0 ? "var(--ok)" : -f.diff <= f.income * 0.1 ? "var(--or)" : "var(--er)";
      h += `<div class="row" style="border:0;padding:0"><span>${esc(t("fcAvg"))}</span><b class="nm">${esc(fmt(f.avgDaily))}</b></div>` +
        `<div class="row" style="border:0;padding:0"><span>${esc(t("fcProj"))}</span><b class="nm">${esc(fmt(f.projected))}</b></div>` +
        `<div style="margin-top:8px;padding:10px;border-radius:12px;background:var(--bg);border:1px solid ${fCol};color:${fCol};font-weight:700">${esc(t(f.diff >= 0 ? "fcOk" : "fcBad"))} <span class="nm">${esc(fmt(Math.abs(f.diff)))}</span></div>` +
        `<div class="mu" style="margin-top:6px">${esc(t("fcNote"))}</div>`;
    }
    $("fc").innerHTML = h;
  }

  if ($("mm")) {
    const cmp = ov.comparison;
    const isCur = month === monthOf(todayStr());
    const base = isCur ? cmp.samePeriodExpense.prev : cmp.expense.prev;
    let h = `<h3>${esc(t("mmH"))}</h3>`;
    if (!(cmp.expense.prev > 0)) h += `<span class="mu">${esc(t("mmNone"))}</span>`;
    else {
      const diff = spent - base;
      const pc = base > 0 ? (Math.abs(diff) / base) * 100 : 0;
      const same = base > 0 ? pc < 2 : diff === 0;
      const txt = base > 0 ? `${pc.toFixed(0)}% (${fmt(Math.abs(diff))})` : fmt(Math.abs(diff));
      const mCol = same ? "var(--mu)" : diff < 0 ? "var(--ok)" : pc > 20 ? "var(--er)" : "var(--or)";
      h += `<div class="row" style="border:0;padding:0"><span>${esc(t("mmThis"))}</span><b class="nm">${esc(fmt(spent))}</b></div>` +
        `<div class="row" style="border:0;padding:0"><span>${esc(t(isCur ? "mmLast" : "mmFull"))}</span><b class="nm">${esc(fmt(base))}</b></div>` +
        (isCur ? `<div class="row" style="border:0;padding:0"><span>${esc(t("mmFull"))}</span><b class="nm">${esc(fmt(cmp.expense.prev))}</b></div>` : "") +
        `<div style="margin-top:8px;padding:10px;border-radius:12px;background:var(--bg);border:1px solid ${mCol};color:${mCol};font-weight:700">${esc(t(same ? "mmSame" : diff < 0 ? "mmLess" : "mmMore").replace("#", txt))}</div>`;
    }
    $("mm").innerHTML = h;
  }

  if ($("st")) {
    const st = ov.stats;
    $("st").innerHTML = `<h3>${esc(t("stH"))}</h3>` + (!st.count
      ? `<span class="mu">${esc(t("noExp"))}</span>`
      : `<div class="grid">
          <div class="stat"><small>${esc(t("stBig"))}</small><b class="nm">${esc(fmt(st.biggest.mainAmount))}</b><small>${esc(catName(st.biggest.cat))}</small></div>
          <div class="stat"><small>${esc(t("stDay"))}</small><b>${esc(weekdayName(st.topWeekday))}</b><small class="nm">${esc(fmt(st.topWeekdayAmount))}</small></div>
          <div class="stat"><small>${esc(t("stAvg"))}</small><b class="nm">${esc(fmt(st.dailyAvg))}</b></div>
        </div>`);
  }

  // Charts & Health Strip
  renderHealthStrip($("healthStrip"), L, month);
  renderYearlyChart($("yc"), L, month, { onSelectMonth: chartCallbacks.onSelectMonth });
  renderPieChart($("pie"), L, month, {
    selectedCat: $("qF")?.value || "",
    onSelectCategory: chartCallbacks.onSelectCategory,
  });
  renderFixedFlexibleBar($("fixFlex"), L, month);
  renderSankeyChart($("sk"), L, month);
  renderCategoryDeltaChart($("catDelta"), L, month);
  renderWealthCharts($("nwChart"), $("cfChart"), L, month);
  renderPaceChart($("paceChart"), L, month);
  renderWeekdayChart($("wkChart"), L, month);

  // Populate filters & modal selects
  const qf = $("qF");
  if (qf) {
    const prev = qf.value;
    const cats = allCategories(L);
    qf.innerHTML = `<option value="">${esc(t("fAll"))}</option>` + cats.map((c) => `<option value="${esc(c.key)}">${esc(catName(c.key))}</option>`).join("");
    if (prev && cats.some((c) => c.key === prev)) qf.value = prev;
  }

  const qAcc = $("qAcc");
  if (qAcc) {
    const prevAcc = qAcc.value;
    const allAccs = L.accounts || [];
    qAcc.innerHTML = `<option value="">${esc(t("fAllAcc"))}</option>` + allAccs.map((a) => `<option value="${esc(a.id)}">${esc(accName(a))} (${esc(a.currency)})</option>`).join("");
    if (prevAcc && allAccs.some((a) => a.id === prevAcc)) qAcc.value = prevAcc;
  }

  ["eW", "eEW", "eToW", "eEToW"].forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = activeAccounts.map((a) => `<option value="${esc(a.id)}">${esc(accName(a))} (${esc(a.currency)})</option>`).join("");
    if (prev && activeAccounts.some((a) => a.id === prev)) sel.value = prev;
  });

  fillCategorySelects(L, ["eC", "eEC"]);
  renderCategoryPills(L, $("eC")?.value);
  updateSelectedAccountHint(L);

  // Date-grouped transactions list
  const listEl = $("el");
  if (listEl) {
    const queryStr = ($("qS")?.value || "").trim();
    const catFilter = $("qF")?.value || "";
    const accFilter = $("qAcc")?.value || "";
    const matches = searchTransactions(L, { month, query: queryStr, cat: catFilter, account: accFilter });
    const monthHasAny = L.tx.some((x) => monthOf(x.date) === month);

    const isFiltered = Boolean(queryStr || catFilter || accFilter);
    const expSum = matches.filter((x) => (x.type || "expense") === "expense").reduce((s, x) => s + txMain(L, x), 0);
    const summaryTxt = matches.length
      ? `${t("txFound").replace("#", matches.length)}${isFiltered ? " · " + fmt(expSum) : ""}`
      : "";

    if ($("qMeta")) {
      $("qMeta").textContent = summaryTxt;
    }
    if ($("txLogSummary")) {
      $("txLogSummary").textContent = summaryTxt || "0";
    }
    if ($("txLogCard")) {
      $("txLogCard").classList.toggle("is-filtered", isFiltered);
    }
    const clearBtn = $("bClearTxFilter");
    if (clearBtn) {
      clearBtn.hidden = !isFiltered;
      clearBtn.title = t("clearFilter");
      clearBtn.setAttribute("aria-label", t("clearFilter"));
    }

    if (!matches.length) {
      listEl.innerHTML = `<span class="mu">${esc(t(monthHasAny ? "noMatch" : "none"))}</span>`;
    } else {
      const today = todayStr();
      const yesterday = addDays(today, -1);
      const groups = new Map();
      for (const x of matches) {
        const d = x.date || today;
        if (!groups.has(d)) groups.set(d, []);
        groups.get(d).push(x);
      }

      let html = "";
      for (const [dateKey, items] of groups) {
        const daySpent = items
          .filter((x) => (x.type || "expense") === "expense")
          .reduce((a, x) => a + txMain(L, x), 0);
        html += `<div class="day-group">`;
        html += `<div class="day-hdr"><span>${esc(dayGroupLabel(dateKey, today, yesterday))}</span>${daySpent > 0 ? `<span class="day-tot nm">-${esc(fmt(daySpent))}</span>` : ""}</div>`;
        for (const x of items) {
          const acc = L.accById.get(x.account);
          const toAcc = x.toAccount ? L.accById.get(x.toAccount) : null;
          const cur = (acc && acc.currency) || L.main;
          const cls = classifyTx(L, x);
          const badge = x.type === "income" ? "💰 " : x.type === "transfer" ? "🔁 " : "";
          const title = x.type === "income" ? t("txIncome") : x.type === "transfer" ? t("txTransfer") : catName(x.cat);
          const accText = x.type === "transfer" && toAcc
            ? `${acc ? accName(acc) : ""} → ${accName(toAcc)}`
            : (acc ? accName(acc) : "");
          const tagKey = cls.kind === "reserve_spend"
            ? "txTagReserve"
            : cls.kind === "migration_correction"
              ? "txTagMigration"
              : cls.kind === "writeoff"
                ? "txTagWriteoff"
                : x.nonOperating && x.type !== "transfer"
                  ? "txTagNonOp"
                  : "";
          const tagBadge = tagKey ? ` <span class="pill-badge">${esc(t(tagKey))}</span>` : "";
          const hasReceipt = !!(x.receiptRef || x.img);
          const amtColor = x.type === "income" ? "var(--ok)" : "inherit";
          const amtPrefix = x.type === "income" ? "+" : "";
          html += `
            <div class="sx">
              <div class="row" data-txid="${esc(x.id)}">
                <div>
                  <b>${badge}${esc(title)}${x.split ? " ✂️" : ""}${tagBadge}</b>
                  <div class="mu">${esc(accText)}${x.note ? (accText ? " · " : "") + esc(x.note) : ""}</div>
                </div>
                <div style="display:flex;align-items:center;gap:4px">
                  ${hasReceipt ? `<button type="button" class="btn g" data-im="${esc(x.id)}" aria-label="receipt" style="padding:3px 7px">🧾</button>` : ""}
                  <span class="nm" style="color:${amtColor}">${amtPrefix}${esc(fmt(x.amount, cur))}</span>
                  <button type="button" class="btn d e" data-ee="${esc(x.id)}" aria-label="edit">✏️</button>
                  <button type="button" class="btn d" data-xe="${esc(x.id)}" aria-label="delete">✕</button>
                </div>
              </div>
            </div>
          `;
        }
        html += `</div>`;
      }
      listEl.innerHTML = html;
    }
  }

  // Month archives (inside #dBudget)
  if ($("ar")) {
    $("ar").innerHTML = L.archive.length
      ? L.archive.slice().reverse().map((a) => `
          <div class="row">
            <div><b>${esc(a.month)}</b><div class="mu">${esc(t("nec"))} ${esc(fmt(a.nec))} · ${esc(t("sv"))} ${esc(fmt(a.sav))} · ${esc(t("pe"))} ${esc(fmt(a.per))}</div></div>
            <div style="text-align:end">
              <span class="nm">${esc(fmt(a.spent))}</span>
              <div class="mu">${esc(t("of"))} <span class="nm">${esc(fmt(a.income))}</span></div>
              <button type="button" class="btn d e" data-pdf="${esc(a.month)}" aria-label="pdf">📄</button>
              <button type="button" class="btn d" data-xa="${esc(a.month)}" aria-label="delete">✕</button>
            </div>
          </div>
        `).join("")
      : `<span class="mu">${esc(t("noArch"))}</span>`;
  }
}

export function wireDashboardHandlers({ getLedger, getMonth, setMonth, onRefresh }) {
  let receiptBytes = null;
  let receiptMime = "image/jpeg";
  let receiptPreviewUrl = null;

  chartCallbacks = {
    onSelectCategory: (catKey) => {
      if ($("qF")) $("qF").value = catKey || "";
      onRefresh();
      if (catKey && $("dTxLog") && !$("dTxLog").open) {
        $("dTxLog").showModal();
      }
    },
    onSelectMonth: (targetMonth) => {
      if (!targetMonth) return;
      setMonth(targetMonth);
      if ($("mon")) $("mon").value = targetMonth;
      onRefresh();
    },
  };

  $("mon")?.addEventListener("change", () => { setMonth($("mon").value); onRefresh(); });
  $("bMonPrev")?.addEventListener("click", () => {
    const next = addMonths(getMonth(), -1);
    setMonth(next);
    if ($("mon")) $("mon").value = next;
    onRefresh();
  });
  $("bMonNext")?.addEventListener("click", () => {
    const next = addMonths(getMonth(), 1);
    setMonth(next);
    if ($("mon")) $("mon").value = next;
    onRefresh();
  });

  let lastSavedSalarySig = "";
  const commitSettingsSalary = async () => {
    const amt = Math.max(0, +($("inc")?.value || 0));
    const accId = $("incAcc")?.value || undefined;
    const sig = `${amt}|${accId || ""}`;
    if (sig === lastSavedSalarySig) return;
    lastSavedSalarySig = sig;
    try {
      await syncSalaryToAccount({
        amount: amt,
        accountId: accId,
        payday: getLedger()?.settings?.pd,
        note: t("txIncome"),
      });
      toast("✅");
      await onRefresh();
    } catch (err) {
      lastSavedSalarySig = "";
      alert(err?.message || err?.code || t("errGeneric"));
    }
  };

  $("inc")?.addEventListener("change", (e) => {
    if (e.relatedTarget && (e.relatedTarget.id === "incAcc" || e.relatedTarget.id === "bSaveInc")) return;
    commitSettingsSalary();
  });
  $("inc")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitSettingsSalary();
    }
  });
  $("bSaveInc")?.addEventListener("click", () => {
    lastSavedSalarySig = "";
    commitSettingsSalary();
  });
  kvGet("ui", {}).then((ui) => {
    if (!ui) return;
    if (ui.lastAcc) cachedLastAcc = ui.lastAcc;
    if (ui.lastCat) cachedLastCat = ui.lastCat;
    if (ui.anTab && Array.from(document.querySelectorAll("#analyticsTabs button")).some((b) => b.dataset.an === ui.anTab)) {
      document.querySelectorAll("#analyticsTabs button").forEach((b) => b.classList.toggle("on", b.dataset.an === ui.anTab));
      document.querySelectorAll("#analyticsCard .an-pane").forEach((p) => p.classList.toggle("on", p.dataset.anPane === ui.anTab));
    }
  }).catch(() => {});

  $("qS")?.addEventListener("input", () => onRefresh());
  $("qF")?.addEventListener("change", () => onRefresh());
  $("qAcc")?.addEventListener("change", () => onRefresh());
  $("bClearTxFilter")?.addEventListener("click", () => {
    if ($("qS")) $("qS").value = "";
    if ($("qF")) $("qF").value = "";
    if ($("qAcc")) $("qAcc").value = "";
    onRefresh();
  });

  // Tabbed Analytics switcher (persisted in uiPrefs)
  $("analyticsTabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-an]");
    if (!btn) return;
    const key = btn.dataset.an;
    document.querySelectorAll("#analyticsTabs button").forEach((b) => b.classList.toggle("on", b.dataset.an === key));
    document.querySelectorAll("#analyticsCard .an-pane").forEach((p) => p.classList.toggle("on", p.dataset.anPane === key));
    kvGet("ui", {}).then((prev) => {
      const next = { ...(prev || {}), anTab: key };
      return kvSet("ui", next).then(() => {
        window.dispatchEvent(new CustomEvent("flouspay:ui-pref", { detail: next }));
      });
    }).catch(() => {});
  });

  // Budget & Archive modal (#dBudget) + Transactions Log sheet (#dTxLog)
  $("bOpenBudget")?.addEventListener("click", () => $("dBudget")?.showModal());
  $("dBudgetX")?.addEventListener("click", () => $("dBudget")?.close());
  $("bOpenTxLog")?.addEventListener("click", () => $("dTxLog")?.showModal());
  $("dTxLogX")?.addEventListener("click", () => $("dTxLog")?.close());
  window.addEventListener("flouspay:open-tx-log", (e) => {
    if ($("qAcc")) $("qAcc").value = e.detail?.account || "";
    onRefresh();
    if ($("dTxLog") && !$("dTxLog").open) $("dTxLog").showModal();
  });

  const ensureDistinctTransferTarget = (fromId = "eW", toId = "eToW") => {
    const fromSel = $(fromId);
    const toSel = $(toId);
    if (!fromSel || !toSel) return;
    if (toSel.value === fromSel.value || !toSel.value) {
      const other = Array.from(toSel.options).find((o) => o.value !== fromSel.value);
      if (other) toSel.value = other.value;
    }
  };

  // Add transaction dialog (#dAE)
  const syncTxDialogType = () => {
    const ty = $("eType")?.value || "expense";
    document.querySelectorAll("#eTypePills [data-txtype]").forEach((b) => b.classList.toggle("on", b.dataset.txtype === ty));
    if ($("eCatWrap")) $("eCatWrap").hidden = ty !== "expense";
    if ($("eToWrap")) $("eToWrap").hidden = ty !== "transfer";
    if ($("eCarryWrap")) $("eCarryWrap").hidden = ty !== "income";
    if ($("eExtraWrap")) $("eExtraWrap").hidden = ty !== "income";
    if ($("eSpWrap")) $("eSpWrap").hidden = ty !== "expense";
    const rcpWrap = $("eRb")?.closest(".w");
    if (rcpWrap) rcpWrap.hidden = ty !== "expense";
    if (ty === "transfer") ensureDistinctTransferTarget("eW", "eToW");
    updateSelectedAccountHint(getLedger());
  };

  $("eType")?.addEventListener("change", syncTxDialogType);
  $("eTypePills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-txtype]");
    if (!btn || !$("eType")) return;
    $("eType").value = btn.dataset.txtype;
    syncTxDialogType();
  });

  $("eCatGrid")?.addEventListener("click", (e) => {
    const pill = e.target.closest("[data-catpill]");
    if (!pill || !$("eC")) return;
    $("eC").value = pill.dataset.catpill;
    document.querySelectorAll("#eCatGrid .cat-pill").forEach((p) => p.classList.toggle("on", p === pill));
  });
  $("eC")?.addEventListener("change", () => renderCategoryPills(getLedger(), $("eC")?.value));

  $("eW")?.addEventListener("change", () => {
    if (($("eType")?.value || "expense") === "transfer") ensureDistinctTransferTarget("eW", "eToW");
    updateSelectedAccountHint(getLedger());
  });
  $("eSp")?.addEventListener("change", () => { if ($("eSpW")) $("eSpW").hidden = !$("eSp").checked; });

  // Simple Mode quick switch & Transaction Log CSV import shortcut
  $("bExitSimpleMode")?.addEventListener("click", async () => {
    const prev = (await kvGet("ui", {})) || {};
    const next = { ...prev, simpleMode: false };
    await kvSet("ui", next);
    window.dispatchEvent(new CustomEvent("flouspay:ui-pref", { detail: next }));
    toast(t("expModePro"));
  });
  $("bTxLogImportCsv")?.addEventListener("click", () => {
    $("dTxLog")?.close();
    $("fCsvIn")?.click();
  });

  const resetReceiptPreview = () => {
    receiptBytes = null;
    if (receiptPreviewUrl) {
      try { URL.revokeObjectURL(receiptPreviewUrl); } catch { /* ignore */ }
      receiptPreviewUrl = null;
    }
    if ($("eRp")) { $("eRp").hidden = true; $("eRp").src = ""; }
    if ($("eRx")) $("eRx").hidden = true;
    if ($("eRScan")) { $("eRScan").hidden = true; $("eRScan").disabled = false; }
    if ($("eROcrStatus")) { $("eROcrStatus").hidden = true; $("eROcrStatus").textContent = ""; $("eROcrStatus").classList.remove("is-err"); }
    if ($("eR")) $("eR").value = "";
  };

  const applyOcrResult = (res, { forceAmount = false } = {}) => {
    const statusEl = $("eROcrStatus");
    if (!res || (!res.amount && !res.date && !res.merchant && !res.catKey)) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.classList.add("is-err");
        statusEl.textContent = t("ocrNone");
      }
      return;
    }
    const L = getLedger();
    const parts = [];
    if (res.amount > 0 && (forceAmount || !$("eA")?.value)) {
      if ($("eA")) $("eA").value = String(res.amount);
      parts.push(fmt(res.amount, L?.main));
    }
    if (res.date && $("eD")) {
      $("eD").value = res.date;
      parts.push(res.date);
    }
    if (res.merchant && $("eNote") && !$("eNote").value.trim()) {
      $("eNote").value = res.merchant;
    }
    if (res.catKey && $("eC") && L && allCategories(L).some((c) => c.key === res.catKey)) {
      $("eC").value = res.catKey;
      renderCategoryPills(L, res.catKey);
      parts.push(catName(res.catKey));
    }
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.classList.remove("is-err");
      statusEl.textContent = parts.length
        ? `✨ ${t("ocrApplied")}: ${parts.join(" · ")}`
        : `✨ ${t("ocrFound")}`;
    }
  };

  const runReceiptOcr = async ({ silentOnOffline = false, forceAmount = false } = {}) => {
    if (!receiptBytes) return;
    const scanBtn = $("eRScan");
    const statusEl = $("eROcrStatus");
    const L = getLedger();
    const cats = L ? allCategories(L) : [];
    const blob = new Blob([receiptBytes], { type: receiptMime });
    if (scanBtn) scanBtn.disabled = true;
    if (statusEl && !silentOnOffline) {
      statusEl.hidden = false;
      statusEl.classList.remove("is-err");
      statusEl.textContent = `⏳ ${t("ocrScanning")}`;
    }
    try {
      const canRemote = typeof navigator === "undefined" || navigator.onLine !== false;
      const res = await scanReceiptImage(blob, {
        lang: getLang(),
        categories: cats,
        catLabel: catName,
        allowRemoteEngine: !silentOnOffline || canRemote,
        onProgress: (p) => {
          if (statusEl) {
            statusEl.hidden = false;
            statusEl.classList.remove("is-err");
            statusEl.textContent = `⏳ ${t("ocrScanning")} ${Math.round((p || 0) * 100)}%`;
          }
        },
      });
      if (res && (res.amount || res.date || res.merchant || res.catKey)) {
        applyOcrResult(res, { forceAmount });
      } else if (!silentOnOffline) {
        applyOcrResult(null);
      } else if (statusEl) {
        statusEl.hidden = true;
      }
    } catch (err) {
      if (!silentOnOffline) {
        const msg = err?.code === "OCR_OFFLINE" ? t("ocrOffline") : t("ocrNone");
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.classList.add("is-err");
          statusEl.textContent = msg;
        } else {
          toast(msg);
        }
      } else if (statusEl) {
        statusEl.hidden = true;
      }
    } finally {
      if (scanBtn) scanBtn.disabled = false;
    }
  };

  $("eRb")?.addEventListener("click", () => $("eR")?.click());
  $("eRx")?.addEventListener("click", resetReceiptPreview);
  $("eRScan")?.addEventListener("click", () => runReceiptOcr({ silentOnOffline: false, forceAmount: true }));
  $("eR")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    resetReceiptPreview();
    if (!file) return;
    try {
      receiptBytes = await compressReceipt(file);
      receiptMime = "image/jpeg";
      receiptPreviewUrl = URL.createObjectURL(new Blob([receiptBytes], { type: receiptMime }));
      if ($("eRp")) { $("eRp").src = receiptPreviewUrl; $("eRp").hidden = false; }
      if ($("eRx")) $("eRx").hidden = false;
      if ($("eRScan")) $("eRScan").hidden = false;
      if (!$("eA")?.value) {
        runReceiptOcr({ silentOnOffline: true, forceAmount: false }).catch(() => {});
      }
    } catch {
      toast(t("imgBad"));
    }
  });

  $("eAmtChips")?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-amt]");
    if (!chip || !$("eA")) return;
    $("eA").value = chip.dataset.amt;
    $("eA").focus();
  });

  const openAddDialog = (type = "expense") => {
    const L = getLedger();
    if ($("eD")) $("eD").value = todayStr();
    if ($("eType")) $("eType").value = type;
    if ($("eCarry")) $("eCarry").checked = false;
    if ($("eExtra")) $("eExtra").checked = false;
    const ew = $("eW");
    if (ew && cachedLastAcc && Array.from(ew.options).some((o) => o.value === cachedLastAcc)) {
      ew.value = cachedLastAcc;
    }
    const ec = $("eC");
    if (type === "expense" && ec && cachedLastCat && Array.from(ec.options).some((o) => o.value === cachedLastCat)) {
      ec.value = cachedLastCat;
    }
    renderCategoryPills(L, ec?.value);
    if (type === "transfer" && ew && $("eToW") && ew.value === $("eToW").value) {
      const other = Array.from($("eToW").options).find((o) => o.value !== ew.value);
      if (other) $("eToW").value = other.value;
    }
    syncTxDialogType();
    $("dAE")?.showModal();
    setTimeout(() => $("eA")?.focus(), 70);
  };

  $("bNew")?.addEventListener("click", () => openAddDialog("expense"));
  $("bNewIncome")?.addEventListener("click", () => openAddDialog("income"));
  $("bEditSingleInc")?.addEventListener("click", () => {
    const id = $("bEditSingleInc")?.dataset.txid;
    if (id) openEditTx(id);
  });
  window.addEventListener("flouspay:open-add-tx", (e) => openAddDialog(e.detail?.type || "expense"));
  $("aeX")?.addEventListener("click", () => $("dAE")?.close());

  $("fe")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const type = $("eType")?.value || "expense";
    const amount = +($("eA")?.value || 0);
    const date = $("eD")?.value || todayStr();
    const cat = $("eC")?.value || DEFAULT_CATEGORIES[0].key;
    const account = $("eW")?.value;
    const toAccount = $("eToW")?.value;
    const note = $("eNote")?.value.trim() || "";
    const submitBtn = $("aeSubmit");
    if (submitBtn) submitBtn.disabled = true;

    try {
      if (type === "expense" && $("eSp")?.checked) {
        await splitExpense({
          amount, cat, account, date,
          personName: $("eSpN")?.value.trim() || t("splWd"),
          note,
          opId: newOpId(),
          receiptBytes,
          mime: receiptMime,
        });
      } else if (receiptBytes && type === "expense") {
        await addTransactionWithReceipt({ type, amount, cat, account, date, note }, { receiptBytes, mime: receiptMime });
      } else if (type === "transfer") {
        await addTransaction({ type: "transfer", amount, account, toAccount, date, note: note || t("txTransfer") });
      } else {
        const isExtraInc = type === "income" && !!$("eExtra")?.checked;
        await addTransaction({
          type,
          amount,
          cat: type === "expense" ? cat : undefined,
          account,
          date,
          note,
          ...(type === "income" && !isExtraInc && $("eCarry")?.checked ? { carry: true } : {}),
          ...(isExtraInc ? { kind: "income_extraordinary", nonOperating: true } : {}),
        });
      }
      if (account) cachedLastAcc = account;
      if (type === "expense" && cat) cachedLastCat = cat;
      kvGet("ui", {}).then((prev) => {
        const next = {
          ...(prev || {}),
          ...(account ? { lastAcc: account } : {}),
          ...(type === "expense" && cat ? { lastCat: cat } : {}),
        };
        return kvSet("ui", next).then(() => {
          window.dispatchEvent(new CustomEvent("flouspay:ui-pref", { detail: next }));
        });
      }).catch(() => {});

      const wasSalaryInc = type === "income" && !$("eExtra")?.checked && amount >= 1000;
      const salPlan = wasSalaryInc ? computeSalaryDistributionPlan(getLedger(), amount) : null;

      if ($("eA")) $("eA").value = "";
      if ($("eNote")) $("eNote").value = "";
      if ($("eCarry")) $("eCarry").checked = false;
      if ($("eExtra")) $("eExtra").checked = false;
      if ($("eSp")) $("eSp").checked = false;
      if ($("eSpW")) $("eSpW").hidden = true;
      if ($("eSpN")) $("eSpN").value = "";
      resetReceiptPreview();
      $("dAE")?.close();
      await onRefresh();

      if (salPlan && salPlan.lines?.length) {
        toast(t("salDistPrompt").replace("#", fmt(salPlan.totalSave)).replace("$", String(salPlan.pct)), {
          actionLabel: t("salDistApply"),
          onAction: async () => {
            for (const ln of salPlan.lines) {
              if (ln.goalId) {
                await contributeToGoal(ln.goalId, ln.amount, { fromAccount: account, date, opId: newOpId() });
              } else {
                let targetAccId = ln.accountId;
                if (!targetAccId && (ln.kind === "seasonal" || ln.kind === "emergency")) {
                  const created = await addAccount({ name: ln.label, type: "savings", savingsKind: ln.kind });
                  targetAccId = created.id;
                }
                if (targetAccId && targetAccId !== account) {
                  await addTransfer({ from: account, to: targetAccId, amount: ln.amount, date, note: ln.label, opId: newOpId() });
                }
              }
            }
            toast("✅");
            await onRefresh();
          },
        });
      }
    } catch (err) {
      alert(err?.message || err?.code || t("errGeneric"));
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // Edit transaction dialog (#dEE) — supports expense, income, and transfer
  let editingTxId = null;
  let editingTxType = "expense";
  const openEditTx = (id) => {
    const L = getLedger();
    const tx = L.tx.find((x) => x.id === id);
    if (!tx) return;
    editingTxId = id;
    editingTxType = tx.type || "expense";
    fillCategorySelects(L, ["eEC"]);
    if ($("eEA")) $("eEA").value = tx.amount;
    if ($("eED")) $("eED").value = tx.date;
    if ($("eECatWrap")) $("eECatWrap").hidden = editingTxType !== "expense";
    if ($("eEC")) $("eEC").value = tx.cat || DEFAULT_CATEGORIES[0].key;
    if ($("eEW")) $("eEW").value = tx.account || "";
    if ($("eEToWrap")) $("eEToWrap").hidden = editingTxType !== "transfer";
    if ($("eEToW") && tx.toAccount) $("eEToW").value = tx.toAccount;
    if ($("eEN")) $("eEN").value = tx.note || "";
    $("dEE")?.showModal();
    setTimeout(() => $("eEA")?.focus(), 70);
  };
  $("eEX")?.addEventListener("click", () => $("dEE")?.close());
  $("eEW")?.addEventListener("change", () => {
    if (editingTxType === "transfer") ensureDistinctTransferTarget("eEW", "eEToW");
  });
  $("fEE")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!editingTxId) return;
    const btn = $("eeSubmit");
    if (btn) btn.disabled = true;
    try {
      const patch = {
        amount: +($("eEA")?.value || 0),
        date: $("eED")?.value || todayStr(),
        account: $("eEW")?.value || undefined,
        note: $("eEN")?.value.trim() || "",
      };
      if (editingTxType === "expense") patch.cat = $("eEC")?.value;
      if (editingTxType === "transfer") patch.toAccount = $("eEToW")?.value || undefined;
      await updateTransaction(editingTxId, patch);
      $("dEE")?.close();
      await onRefresh();
    } catch (err) {
      alert(err?.message || err?.code || t("errGeneric"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Safe delete + Undo (preserves receipt bytes & avoids desyncing linked debt/lent/goal/split records)
  async function performSafeDelete(old) {
    const hasLinked = !!(old.debtId || old.lentId || old.goalId || old.splitLentId);
    const savedReceipt = (!hasLinked && old.receiptRef) ? await getReceipt(old.receiptRef).catch(() => null) : null;
    await deleteTransaction(old.id);
    await onRefresh();
    if (hasLinked) {
      toast(t("swDel"));
      return;
    }
    toast(t("swDel"), {
      actionLabel: t("vUndo"),
      onAction: async () => {
        if (savedReceipt) {
          await addTransactionWithReceipt(old, { receiptBytes: savedReceipt.bytes, mime: savedReceipt.mime });
        } else {
          await addTransaction(old);
        }
        await onRefresh();
      },
    });
  }

  const performSurplusSweep = async () => {
    const L = getLedger();
    const s = getCycleSurplusCandidate(L, getMonth(), todayStr());
    if (!s) return;
    if (!confirm(t("advSurplusConfirm").replace("#", fmt(s.remaining)))) return;
    if (s.targetGoal) {
      await contributeToGoal(s.targetGoal.id, s.remaining, { date: todayStr(), opId: newOpId() });
    } else if (s.targetEmg) {
      const fromAcc = L.accounts.find((a) => !a.archived && a.id !== s.targetEmg.id && a.type !== "savings")?.id;
      if (fromAcc) {
        await addTransfer({ from: fromAcc, to: s.targetEmg.id, amount: s.remaining, date: todayStr(), note: t("advSurplusT"), opId: newOpId() });
      }
    }
    toast("✅");
    await onRefresh();
  };

  window.addEventListener("flouspay:sweep-surplus", () => {
    performSurplusSweep().catch((err) => alert(err?.message || t("errGeneric")));
  });

  // Delegated handlers on #s-b and #dBudget
  const handleSharedAction = async (e) => {
    if (e.target.closest("[data-open-adv]")) {
      handleTipAction("tab:adv");
      return true;
    }

    if (e.target.closest("[data-sweep-surplus]")) {
      await performSurplusSweep();
      return true;
    }

    const qbBtn = e.target.closest("[data-qb]");
    if (qbBtn) {
      const L = getLedger();
      const q = (L._quick || []).find((x) => x.id === qbBtn.dataset.qb);
      if (!q) return;
      await addTransaction({
        type: "expense",
        amount: q.amt,
        cat: q.cat,
        date: getMonth() === monthOf(todayStr()) ? todayStr() : `${getMonth()}-01`,
        note: q.name != null ? q.name : t(q.nk),
      });
      await onRefresh();
      return true;
    }

    const envBtn = e.target.closest("[data-envsave]");
    if (envBtn) {
      const cat = envBtn.dataset.envsave;
      const inp = envBtn.closest(".env-row")?.querySelector("input");
      await assignEnvelope(getMonth(), cat, +(inp?.value || 0));
      toast("✅");
      await onRefresh();
      return true;
    }

    const envTog = e.target.closest("[data-envtoggle]");
    if (envTog) {
      const key = envTog.dataset.envtoggle;
      if (collapsedEnvParents.has(key)) collapsedEnvParents.delete(key);
      else collapsedEnvParents.add(key);
      await onRefresh();
      return true;
    }

    const addSubBtn = e.target.closest("[data-add-subenv]");
    if (addSubBtn) {
      activeSubParentCat = addSubBtn.dataset.addSubenv;
      if ($("subEnvParentName")) $("subEnvParentName").textContent = catName(activeSubParentCat);
      if ($("subEnvName")) $("subEnvName").value = "";
      if ($("subEnvAlloc")) $("subEnvAlloc").value = "";
      $("dSubEnv")?.showModal();
      setTimeout(() => $("subEnvName")?.focus(), 80);
      return true;
    }

    const delSubBtn = e.target.closest("[data-del-subenv]");
    if (delSubBtn) {
      if (!confirm(t("subWalletDelQ"))) return true;
      await deleteCustomCategory(delSubBtn.dataset.delSubenv);
      toast(t("subWalletDelDone"));
      await onRefresh();
      return true;
    }

    const moveOpenBtn = e.target.closest("#bMoveEnvOpen");
    if (moveOpenBtn) {
      openMoveEnvModal();
      return true;
    }

    const autoDistBtn = e.target.closest("#bAutoDistEnv");
    if (autoDistBtn) {
      await handleAutoDistribute();
      return true;
    }

    const pdf = e.target.closest("[data-pdf]");
    if (pdf) { openReport(getLedger(), pdf.dataset.pdf); return true; }

    const xa = e.target.closest("[data-xa]");
    if (xa) {
      await deleteArchive(xa.dataset.xa);
      await onRefresh();
      return true;
    }
    return false;
  };

  let moveEnvAvailMap = new Map();
  const syncMoveToOptions = () => {
    const L = getLedger();
    const fromSel = $("moveEnvFrom");
    const toSel = $("moveEnvTo");
    const availEl = $("moveEnvAvail");
    const amtEl = $("moveEnvAmt");
    if (!fromSel || !toSel || !L) return;
    const fromCat = fromSel.value;
    const avail = moveEnvAvailMap.get(fromCat) ?? 0;
    if (availEl) availEl.textContent = `${t("envAvail")}: ${fmt(avail)}`;
    if (amtEl) amtEl.max = String(avail);

    const prevTo = toSel.value;
    const allCats = allCategories(L);
    const targets = allCats.filter((c) => c.key !== fromCat);
    toSel.innerHTML = targets.map((c) => `<option value="${esc(c.key)}">${esc(c.icon || "")} ${esc(catName(c.key))}</option>`).join("");
    if (prevTo && targets.some((c) => c.key === prevTo)) toSel.value = prevTo;
  };

  const openMoveEnvModal = () => {
    const L = getLedger();
    const env = envelopeState(L, getMonth());
    const fromRows = env.rows.filter((r) => r.available > 0.009);
    if (!fromRows.length) {
      toast(t("envNoFunds"));
      return;
    }
    moveEnvAvailMap = new Map(fromRows.map((r) => [r.cat, r.available]));
    const fromSel = $("moveEnvFrom");
    if (fromSel) {
      fromSel.innerHTML = fromRows.map((r) => `<option value="${esc(r.cat)}">${esc(catName(r.cat))} (${esc(fmt(r.available))})</option>`).join("");
    }
    if ($("moveEnvAmt")) $("moveEnvAmt").value = "";
    syncMoveToOptions();
    $("dMoveEnv")?.showModal();
    setTimeout(() => $("moveEnvAmt")?.focus(), 70);
  };

  $("moveEnvFrom")?.addEventListener("change", syncMoveToOptions);
  $("moveEnvX")?.addEventListener("click", () => $("dMoveEnv")?.close());
  $("moveEnvCancel")?.addEventListener("click", () => $("dMoveEnv")?.close());
  $("fMoveEnv")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fromCat = $("moveEnvFrom")?.value;
    const toCat = $("moveEnvTo")?.value;
    const amt = +($("moveEnvAmt")?.value || 0);
    if (!fromCat || !toCat || fromCat === toCat || !(amt > 0)) return;
    const btn = $("moveEnvSubmit");
    if (btn) btn.disabled = true;
    try {
      await moveEnvelope(getMonth(), fromCat, toCat, amt);
      $("dMoveEnv")?.close();
      toast(t("envMoveOk"));
      await onRefresh();
    } catch (err) {
      if (err?.code === "INSUFFICIENT_ENVELOPE") toast(t("envMoveErrLow"));
      else alert(err?.message || t("errGeneric"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  const handleAutoDistribute = async () => {
    const L = getLedger();
    const month = getMonth();
    const env = envelopeState(L, month);
    const pool = r2(env.readyToAssign);
    if (!(pool > 0.009)) {
      toast(t("envAutoDistNoSrc"));
      return;
    }

    const cats = allCategories(L);
    const validKeys = new Set(cats.map((c) => c.key));
    const prevEnv = L.envelopes?.[addMonths(month, -1)] || {};
    let entries = Object.entries(prevEnv).filter(([k, v]) => validKeys.has(k) && +v > 0).map(([k, v]) => [k, +v]);

    if (!entries.length) {
      const caps = L.settings?.caps || {};
      entries = Object.entries(caps).filter(([k, v]) => validKeys.has(k) && +v > 0).map(([k, v]) => [k, +v]);
    }

    if (!entries.length) {
      const sp = (L.settings?.split && L.settings.split.length === 3) ? L.settings.split : [50, 20, 30];
      const baseCats = cats.filter((c) => !c.parentCat && (!CAPS_EXCLUDED_CATEGORIES.includes(c.key) || c.key === "ادخار"));
      entries = [];
      BUDGET_GROUPS.forEach((g, idx) => {
        const gCats = baseCats.filter((c) => c.group === g.id);
        if (!gCats.length || !(sp[idx] > 0)) return;
        const perCat = sp[idx] / gCats.length;
        gCats.forEach((c) => entries.push([c.key, perCat]));
      });
    }

    const totalW = entries.reduce((s, [, w]) => s + w, 0);
    if (!(totalW > 0)) {
      toast(t("envAutoDistNoSrc"));
      return;
    }

    const plan = [];
    let allocatedSum = 0;
    entries.forEach(([cat, w], idx) => {
      const share = idx === entries.length - 1
        ? r2(pool - allocatedSum)
        : Math.floor(((pool * w) / totalW) * 100) / 100;
      if (share > 0) {
        allocatedSum = r2(allocatedSum + share);
        plan.push([cat, share]);
      }
    });

    if (!plan.length) {
      toast(t("envAutoDistNoSrc"));
      return;
    }

    for (const [cat, amt] of plan) {
      await assignEnvelope(month, cat, amt, { add: true });
    }
    await onRefresh();
    toast(t("envAutoDistDone").replace("#", plan.length), {
      actionLabel: t("vUndo"),
      onAction: async () => {
        for (const [cat, amt] of plan) {
          await assignEnvelope(month, cat, -amt, { add: true });
        }
        await onRefresh();
      },
    });
  };

  let activeSubParentCat = "";
  $("subEnvX")?.addEventListener("click", () => $("dSubEnv")?.close());
  $("subEnvCancel")?.addEventListener("click", () => $("dSubEnv")?.close());
  $("fSubEnv")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = ($("subEnvName")?.value || "").trim();
    if (!name || !activeSubParentCat) return;
    const alloc = Math.max(0, +($("subEnvAlloc")?.value || 0));
    try {
      const created = await addCustomCategory({
        ar: name,
        fr: name,
        en: name,
        parentCat: activeSubParentCat,
        icon: "📂",
      });
      if (alloc > 0) {
        await assignEnvelope(getMonth(), created.key, alloc);
      }
      collapsedEnvParents.delete(activeSubParentCat);
      $("dSubEnv")?.close();
      toast(t("subWalletAdded"));
      await onRefresh();
    } catch (err) {
      if (err?.code === "DUPLICATE_CATEGORY") alert(t("dup"));
      else alert(err?.message || t("errGeneric"));
    }
  });

  $("dBudget")?.addEventListener("click", async (e) => {
    await handleSharedAction(e);
  });

  $("ruleEnvHost")?.addEventListener("click", async (e) => {
    await handleSharedAction(e);
  });

  $("el")?.addEventListener("click", async (e) => {
    const ee = e.target.closest("[data-ee]");
    if (ee) { openEditTx(ee.dataset.ee); return; }

    const xe = e.target.closest("[data-xe]");
    if (xe) {
      const old = getLedger().tx.find((x) => x.id === xe.dataset.xe);
      if (!old) return;
      try {
        await performSafeDelete(old);
      } catch (err) {
        alert(err?.message || err?.code || t("errGeneric"));
      }
      return;
    }

    const im = e.target.closest("[data-im]");
    if (im) {
      const tx = getLedger().tx.find((x) => x.id === im.dataset.im);
      if (!tx) return;
      const url = await getReceiptDataUrl(tx);
      if (url) showImagePreview(url);
      else toast(t("imgBad"));
    }
  });

  $("s-b")?.addEventListener("click", async (e) => {
    await handleSharedAction(e);
  });

  $("bClose")?.addEventListener("click", async () => {
    const m = getMonth();
    if (!confirm(t("cq1") + m + t("cq2"))) return;
    await closeMonth(m);
    const nextM = addMonths(m, 1);
    setMonth(nextM);
    if ($("mon")) $("mon").value = nextM;
    $("dBudget")?.close();
    await onRefresh();
    if (typeof window !== "undefined" && window.scrollTo) window.scrollTo(0, 0);
    toast(t("closed"));
  });

  $("bPdf")?.addEventListener("click", () => {
    $("dBudget")?.close();
    openReport(getLedger(), getMonth());
  });

  // Swipe gestures on expense rows (pointer touch/pen)
  const el = $("el");
  if (el && !el.dataset.swipeWired) {
    el.dataset.swipeWired = "1";
    let sw = null;
    const resetSwipe = (r) => {
      r.style.transition = "transform .2s";
      r.style.transform = "";
      setTimeout(() => { if (r.parentNode) r.parentNode.className = "sx"; }, 200);
    };
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" || e.target.closest("button,img")) return;
      const r = e.target.closest(".sx>.row");
      if (r) sw = { r, x: e.clientX, y: e.clientY, dx: 0, id: e.pointerId, on: false };
    });
    el.addEventListener("pointermove", (e) => {
      if (!sw || e.pointerId !== sw.id) return;
      const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
      if (!sw.on) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { sw = null; return; }
        if (Math.abs(dx) < 10) return;
        sw.on = true;
        sw.r.style.transition = "none";
        try { sw.r.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }
      sw.dx = dx;
      sw.r.style.transform = `translateX(${dx}px)`;
      sw.r.parentNode.className = "sx " + (dx > 0 ? "r" : "l");
    });
    ["pointerup", "pointercancel"].forEach((ev) => {
      el.addEventListener(ev, async (e) => {
        if (!sw || e.pointerId !== sw.id) return;
        const { r, dx, on } = sw;
        sw = null;
        if (!on) return;
        resetSwipe(r);
        if (ev === "pointercancel") return;
        const id = r.dataset.txid;
        if (!id) return;
        const ltrSwap = isRtl() ? -dx : dx;
        if (ltrSwap > 90) openEditTx(id);
        else if (ltrSwap < -90) {
          const old = getLedger().tx.find((x) => x.id === id);
          if (!old) return;
          try { await performSafeDelete(old); } catch (err) { alert(err?.message || err?.code || t("errGeneric")); }
        }
      });
    });
  }
}
