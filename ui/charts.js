// FlousPay v12.0 — ui/charts.js
// Pure SVG charts & financial health visualizations using finance.js ledger analytics.
import {
  allCategories, groupOfCat, annualSummary, monthTotals, monthIncome,
  netWorthSeries, cashFlow, compareMonths, fixedVsFlexible,
  weekdaySpendingSeries, monthlyPaceSeries, financialHealthMetrics,
  debtPayoffTrajectory, addMonths, todayStr,
} from "../finance.js";
import { BUDGET_GROUPS } from "../constants.js";
import { t, catName, esc, fmt, fmtShort, weekdayName, weekdayShort } from "./i18n.js";

const chartCtx = new WeakMap();
let wealthMonths = 6;
let pieMode = "cat";

function shortMonthLbl(ym) {
  return String(ym || "").slice(5, 7) || ym;
}

function fmtAxis(n) {
  const v = +n || 0;
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}${t("unitM")}`;
  if (abs >= 10_000) return `${Math.round(v / 1_000)}${t("unitK")}`;
  return fmtShort(v);
}

function setCtx(container, ctx) {
  chartCtx.set(container, { ...(chartCtx.get(container) || {}), ...ctx });
}

/* ==================== 1. Financial Health Strip ==================== */
export function renderHealthStrip(container, L, month, now = todayStr()) {
  if (!container) return;
  const h = financialHealthMetrics(L, month, now);
  const savTxt = h.savingsRate == null ? "—" : `${h.savingsRate > 0 ? "+" : ""}${h.savingsRate.toFixed(0)}%`;
  const emgTxt = h.emergencyMonths == null ? "—" : `${h.emergencyMonths.toFixed(1)} ${t("hlMonths")}`;
  const comTxt = h.commitmentRatio == null ? "—" : `${h.commitmentRatio.toFixed(0)}%`;
  const adeqTxt = h.adequacyRatio == null ? "—" : `${h.adequacyRatio.toFixed(1)}×`;
  const adeqTitle = h.adequacyBand ? `${t("hlAdequacy")} — ${t("adeq" + h.adequacyBand.charAt(0).toUpperCase() + h.adequacyBand.slice(1))}` : t("hlAdequacy");
  const savCls = h.isEarlyCycle ? "partial" : h.savingsStatus;
  const earlyBadge = h.isEarlyCycle ? ` <span class="pill-badge">${esc(t("earlyCycleBadge"))}</span>` : "";

  container.innerHTML = `
    <div class="health-pill is-${esc(savCls)}" title="${esc(t("hlSavRate"))}">
      <span class="health-lbl">${esc(t("hlSavRate"))}${earlyBadge}</span>
      <b class="health-val nm">${esc(savTxt)}</b>
    </div>
    <div class="health-pill is-${esc(h.emergencyStatus)}" title="${esc(t("hlEmerg"))}">
      <span class="health-lbl">${esc(t("hlEmerg"))}</span>
      <b class="health-val nm">${esc(emgTxt)}</b>
    </div>
    <div class="health-pill is-${esc(h.commitmentStatus)}" title="${esc(t("hlCommit"))}">
      <span class="health-lbl">${esc(t("hlCommit"))}</span>
      <b class="health-val nm">${esc(comTxt)}</b>
    </div>
    <div class="health-pill is-${esc(h.adequacyStatus || "partial")}" title="${esc(adeqTitle)}">
      <span class="health-lbl">${esc(t("hlAdequacy"))}</span>
      <b class="health-val nm">${esc(adeqTxt)}</b>
    </div>
  `;
}

/* ==================== 2. Interactive Donut Chart ==================== */
export function renderPieChart(container, L, month, opts = {}) {
  if (!container) return;
  const { selectedCat = "", onSelectCategory = null } = opts;
  const tot = monthTotals(L, month);

  setCtx(container, { L, month, selectedCat, onSelectCategory, focusKey: "" });
  if (!container.dataset.pieWired && typeof container.addEventListener === "function") {
    container.dataset.pieWired = "1";
    container.addEventListener("click", (e) => {
      const ctx = chartCtx.get(container);
      if (!ctx) return;

      const modeBtn = e.target.closest("[data-piemode]");
      if (modeBtn) {
        pieMode = modeBtn.dataset.piemode === "group" ? "group" : "cat";
        renderPieChart(container, ctx.L, ctx.month, {
          selectedCat: ctx.selectedCat,
          onSelectCategory: ctx.onSelectCategory,
        });
        return;
      }

      const clrBtn = e.target.closest("[data-pieclear]");
      if (clrBtn) {
        if (typeof ctx.onSelectCategory === "function") ctx.onSelectCategory("");
        return;
      }

      const sliceEl = e.target.closest("[data-piekey]");
      if (!sliceEl) return;
      const key = sliceEl.dataset.piekey;
      if (pieMode === "cat" && key !== "__other__" && typeof ctx.onSelectCategory === "function") {
        ctx.onSelectCategory(ctx.selectedCat === key ? "" : key);
        return;
      }
      ctx.focusKey = ctx.focusKey === key ? "" : key;
      updatePieHighlight(container, ctx);
    });
  }

  const head = `
    <div class="chart-head">
      <h2>${esc(t("pieH"))}</h2>
      <div class="chart-seg" role="group">
        <button type="button" class="${pieMode === "cat" ? "on" : ""}" data-piemode="cat">${esc(t("anByCat"))}</button>
        <button type="button" class="${pieMode === "group" ? "on" : ""}" data-piemode="group">${esc(t("anByGrp"))}</button>
      </div>
    </div>
  `;

  if (!(tot.expense > 0)) {
    container.innerHTML = `${head}<span class="mu">${esc(t("noExp"))}</span>`;
    return;
  }

  let items = [];
  if (pieMode === "group") {
    const grpLabels = { necessities: "r1", debts_savings: "r2", personal: "r3" };
    items = BUDGET_GROUPS.map((g) => ({
      key: g.id,
      label: t(grpLabels[g.id] || "pe"),
      color: g.color,
      value: tot.byGroup[g.id] || 0,
    })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  } else {
    const cats = allCategories(L);
    const pal = Object.fromEntries(cats.map((c) => [c.key, c.color]));
    const raw = Object.entries(tot.byCat)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => ({ key: k, label: catName(k), color: pal[k] || "#64748b", value: v }))
      .sort((a, b) => b.value - a.value);

    const major = [];
    const minor = [];
    for (const it of raw) {
      if ((it.value / tot.expense) * 100 < 3) minor.push(it);
      else major.push(it);
    }
    if (minor.length >= 2) {
      const minorSum = minor.reduce((a, x) => a + x.value, 0);
      items = [...major, { key: "__other__", label: t("otherCat"), color: "#94a3b8", value: minorSum }];
    } else {
      items = raw;
    }
  }

  const activeKey = pieMode === "cat" && selectedCat && items.some((x) => x.key === selectedCat) ? selectedCat : "";
  const activeItem = items.find((x) => x.key === activeKey) || null;
  setCtx(container, { items, total: tot.expense, focusKey: activeKey });

  let off = 0;
  let circles = "";
  let lgRows = "";
  for (const it of items) {
    const pct = (it.value / tot.expense) * 100;
    const isSel = activeKey && it.key === activeKey;
    const isDim = activeKey && it.key !== activeKey;
    circles += `<circle class="pie-slice${isDim ? " is-dim" : ""}" data-piekey="${esc(it.key)}" cx="18" cy="18" r="15.9155" fill="none" stroke="${esc(it.color)}" stroke-width="${isSel ? 6.8 : 5.6}" stroke-dasharray="${pct} ${100 - pct}" stroke-dashoffset="${-off}"/>`;
    off += pct;
    lgRows += `
      <button type="button" class="lg-row${isSel ? " is-active" : ""}" data-piekey="${esc(it.key)}">
        <i style="background:${esc(it.color)}"></i>
        <span>${esc(it.label)}</span>
        <b class="nm">${esc(fmt(it.value))} · ${pct.toFixed(1)}%</b>
      </button>
    `;
  }

  const filterBar = pieMode === "cat" && selectedCat
    ? `<div class="chart-filter-bar"><span>${esc(t("filteringBy"))} <b>${esc(catName(selectedCat))}</b></span><button type="button" class="chart-filter-btn" data-pieclear="1">${esc(t("clearFilter"))}</button></div>`
    : "";

  const centerLbl = activeItem ? activeItem.label : t("sE");
  const centerAmt = fmt(activeItem ? activeItem.value : tot.expense);
  const centerPct = activeItem ? `${((activeItem.value / tot.expense) * 100).toFixed(1)}%` : "100%";

  container.innerHTML = `
    ${head}
    ${filterBar}
    <div class="pie">
      <div class="pie-ring-wrap">
        <svg viewBox="0 0 36 36" role="img" aria-label="${esc(t("pieH"))}">${circles}</svg>
        <div class="pie-center">
          <span class="pie-center-lbl" data-pie-clbl>${esc(centerLbl)}</span>
          <b class="pie-center-amt nm" data-pie-camt>${esc(centerAmt)}</b>
          <span class="pie-center-pct nm" data-pie-cpct>${esc(centerPct)}</span>
        </div>
      </div>
      <div class="lg">${lgRows}</div>
    </div>
    ${pieMode === "cat" && !selectedCat ? `<div class="mu" style="margin-top:8px;text-align:center">${esc(t("tapSliceHint"))}</div>` : ""}
  `;
}

function updatePieHighlight(container, ctx) {
  const { items = [], total = 0, focusKey = "" } = ctx;
  const item = items.find((x) => x.key === focusKey) || null;
  container.querySelectorAll(".pie-slice").forEach((el) => {
    const k = el.dataset.piekey;
    el.classList.toggle("is-dim", !!focusKey && k !== focusKey);
    el.setAttribute("stroke-width", focusKey && k === focusKey ? "6.8" : "5.6");
  });
  container.querySelectorAll(".lg-row").forEach((el) => {
    el.classList.toggle("is-active", !!focusKey && el.dataset.piekey === focusKey);
  });
  const cl = container.querySelector("[data-pie-clbl]");
  const ca = container.querySelector("[data-pie-camt]");
  const cp = container.querySelector("[data-pie-cpct]");
  if (cl) cl.textContent = item ? item.label : t("sE");
  if (ca) ca.textContent = fmt(item ? item.value : total);
  if (cp) cp.textContent = item && total > 0 ? `${((item.value / total) * 100).toFixed(1)}%` : "100%";
}

/* ==================== 3. Fixed vs Flexible Split Bar ==================== */
export function renderFixedFlexibleBar(container, L, month) {
  if (!container) return;
  const fx = fixedVsFlexible(L, month, todayStr());
  const head = `<div class="chart-head"><h3>${esc(t("fxFlexH"))}</h3></div>`;
  if (!(fx.totalSpent > 0) && !(fx.income > 0)) {
    container.innerHTML = `${head}<span class="mu">${esc(t("noExp"))}</span>`;
    return;
  }
  const denom = Math.max(fx.income, fx.totalSpent, 1);
  const fPct = (fx.fixedSpent / denom) * 100;
  const vPct = (fx.variableSpent / denom) * 100;
  const rPct = (fx.free / denom) * 100;

  container.innerHTML = `
    ${head}
    <div class="fix-bar" role="img" aria-label="${esc(t("fxFlexH"))}">
      ${fPct > 0 ? `<span style="width:${fPct.toFixed(1)}%;background:#0ea5e9"></span>` : ""}
      ${vPct > 0 ? `<span style="width:${vPct.toFixed(1)}%;background:#f97316"></span>` : ""}
      ${rPct > 0 ? `<span style="width:${rPct.toFixed(1)}%;background:#10b981"></span>` : ""}
    </div>
    <div class="lgd">
      <span><i style="background:#0ea5e9"></i>${esc(t("fxFixed"))}: <b class="nm">${esc(fmt(fx.fixedSpent))}</b></span>
      <span><i style="background:#f97316"></i>${esc(t("fxVar"))}: <b class="nm">${esc(fmt(fx.variableSpent))}</b></span>
      ${fx.income > 0 ? `<span><i style="background:#10b981"></i>${esc(t("fxFree"))}: <b class="nm">${esc(fmt(fx.free))}</b></span>` : ""}
    </div>
    ${fx.pendingFixed > 0 ? `<div class="mu" style="margin-top:5px">${esc(t("fxPending"))} <b class="nm">${esc(fmt(fx.pendingFixed))}</b></div>` : ""}
  `;
}

/* ==================== 4. Income Flow Sankey SVG ==================== */
export function renderSankeyChart(container, L, month) {
  if (!container) return;
  const tot = monthTotals(L, month);
  const inc = monthIncome(L, month);
  const cats = allCategories(L);
  const pal = Object.fromEntries(cats.map((c) => [c.key, c.color]));

  const groupLabels = { necessities: "nec", debts_savings: "sv", personal: "pe" };
  const gv = BUDGET_GROUPS.map((g) => {
    const catList = Object.entries(tot.byCat)
      .filter(([k, v]) => v > 0 && groupOfCat(L, k) === g.id)
      .map(([k, v]) => ({ k, label: catName(k), color: pal[k] || "#64748b", v }));
    if (g.id === "debts_savings" && tot.savingsTransfers > 0) {
      catList.push({ k: "__sav_tr__", label: t("skSavTr"), color: "#10b981", v: tot.savingsTransfers });
    }
    return {
      col: g.color,
      lb: t(groupLabels[g.id] || "pe"),
      v: catList.reduce((a, c) => a + c.v, 0),
      cats: catList.sort((a, b) => b.v - a.v),
    };
  }).filter((g) => g.v > 0);

  const rem = Math.max(inc - gv.reduce((a, g) => a + g.v, 0), 0);
  const mid = gv.concat(rem > 0 ? [{ col: "#10b981", lb: t("sR"), v: rem, cats: [] }] : []);
  const T = mid.reduce((a, g) => a + g.v, 0);

  const head = `<div class="chart-head"><h2>${esc(t("skH"))}</h2></div>`;
  if (!(T > 0) || !gv.length) {
    container.innerHTML = `${head}<span class="mu">${esc(t("skNo"))}</span>`;
    return;
  }

  const right = [];
  gv.forEach((g, gi) => g.cats.forEach((c) => right.push({ ...c, gi })));
  const G = 7, Hh = Math.max(220, right.length * 17 + 30), top = 14, n = Math.max(mid.length, right.length);
  const s1 = Math.max(0.001, (Hh - G * Math.max(0, n - 1)) / T);
  const X1 = 6, X2 = 136, X3 = 264, W = 10;

  let y = top;
  mid.forEach((g) => { g.y = y; g.h = Math.max(3, g.v * s1); y += g.h + G; });
  y = top;
  right.forEach((r) => { r.y = y; r.h = Math.max(3, r.v * s1); y += r.h + G; });

  const band = (xa, ya, xb, yb, h, c) => {
    const xm = (xa + xb) / 2;
    return `<path d="M${xa} ${ya}C${xm} ${ya},${xm} ${yb},${xb} ${yb}V${yb + h}C${xm} ${yb + h},${xm} ${ya + h},${xa} ${ya + h}Z" fill="${c}" opacity=".35"/>`;
  };

  let p = "", nd = "", tx = "", c1 = top;
  const leftScale = (T * s1) / Math.max(1, mid.reduce((a, g) => a + g.h, 0));
  const totalLeftH = mid.reduce((a, g) => a + g.h * leftScale, 0);
  mid.forEach((g) => {
    const lh = g.h * leftScale;
    p += band(X1 + W, c1, X2, g.y, Math.min(lh, g.h), g.col);
    c1 += lh;
  });
  const cu = mid.map((g) => g.y);
  right.forEach((r) => {
    p += band(X2 + W, cu[r.gi], X3, r.y, r.h, mid[r.gi].col);
    cu[r.gi] += r.h;
  });

  nd += `<rect x="${X1}" y="${top}" width="${W}" height="${Math.max(4, totalLeftH)}" rx="3" fill="#047857"/>`;
  tx += `<text x="${X1 + W + 5}" y="${top + 12}">${esc(t("sI"))} ${esc(fmtShort(inc))}</text>`;

  let ly = -9, H = top + Hh + 8;
  mid.forEach((g) => {
    nd += `<rect x="${X2}" y="${g.y}" width="${W}" height="${g.h}" rx="3" fill="${g.col}"/>`;
    ly = Math.max(g.y + g.h / 2 + 3, ly + 13);
    let lb = g.lb;
    if (lb.length > 12) lb = lb.slice(0, 11) + "…";
    tx += `<text x="${X2 + W + 5}" y="${ly}">${esc(lb)} ${esc(fmtShort(g.v))}</text>`;
  });
  H = Math.max(H, ly + 10);
  ly = -9;
  right.forEach((r) => {
    nd += `<rect x="${X3}" y="${r.y}" width="${W}" height="${r.h}" rx="3" fill="${r.color}"/>`;
    let nm = r.label;
    if (nm.length > 13) nm = nm.slice(0, 12) + "…";
    ly = Math.max(r.y + r.h / 2 + 3, ly + 13);
    tx += `<text x="${X3 + W + 5}" y="${ly}">${esc(nm)} ${esc(fmtShort(r.v))}</text>`;
  });
  H = Math.max(H, ly + 10);

  container.innerHTML = `${head}<div class="chart-box"><svg class="sk" viewBox="0 0 396 ${H}" style="width:100%;height:auto;direction:ltr" role="img" aria-label="${esc(t("skH"))}">${p}${nd}${tx}</svg></div>`;
}

/* ==================== 5. Category Changes vs Last Month ==================== */
export function renderCategoryDeltaChart(container, L, month) {
  if (!container) return;
  const now = todayStr();
  const cmp = compareMonths(L, month, addMonths(month, -1), {
    asOfDay: month === now.slice(0, 7) ? +now.slice(8, 10) : null,
  });
  const items = cmp.byCat.filter((c) => Math.abs(c.diff) > 0.01).slice(0, 5);
  const head = `<div class="chart-head"><h3>${esc(t("deltaH"))}</h3></div>`;
  if (!items.length) {
    container.innerHTML = `${head}<span class="mu">${esc(t("deltaNo"))}</span>`;
    return;
  }
  const maxAbs = Math.max(1, ...items.map((x) => Math.abs(x.diff)));
  container.innerHTML = `${head}<div class="delta-list">${items.map((x) => {
    const up = x.diff > 0;
    const col = up ? "var(--er)" : "var(--ok)";
    const sign = up ? "+" : "-";
    const pctTxt = x.pct != null ? ` (${up ? "+" : ""}${x.pct.toFixed(0)}%)` : "";
    const w = Math.max(6, (Math.abs(x.diff) / maxAbs) * 100);
    return `
      <div class="delta-item">
        <div class="delta-row">
          <span>${esc(catName(x.cat))}</span>
          <b class="nm" style="color:${col}">${sign}${esc(fmt(Math.abs(x.diff)))}${esc(pctTxt)}</b>
        </div>
        <div class="delta-track"><div class="delta-fill" style="width:${w.toFixed(1)}%;background:${col}"></div></div>
      </div>
    `;
  }).join("")}</div>`;
}

/* ==================== 6. Upgraded Yearly Combo Chart ==================== */
export function renderYearlyChart(container, L, month, opts = {}) {
  if (!container) return;
  const { onSelectMonth = null } = opts;
  const year = String(month || "").slice(0, 4);
  const mp = annualSummary(L, year);
  const ks = Object.keys(mp).map(Number).sort((a, b) => a - b);

  const activeMonNum = +String(month || "").slice(5, 7);
  const defaultFocus = mp[activeMonNum] ? activeMonNum : (ks.length ? ks[ks.length - 1] : 0);
  const prevCtx = chartCtx.get(container);
  let focusMon = prevCtx && prevCtx.year === year && mp[prevCtx.focusMon] ? prevCtx.focusMon : defaultFocus;
  setCtx(container, { L, month, year, mp, focusMon, onSelectMonth });

  if (!container.dataset.yrWired && typeof container.addEventListener === "function") {
    container.dataset.yrWired = "1";
    container.addEventListener("click", (e) => {
      const ctx = chartCtx.get(container);
      if (!ctx) return;
      const openBtn = e.target.closest("[data-yropen]");
      if (openBtn && typeof ctx.onSelectMonth === "function") {
        ctx.onSelectMonth(openBtn.dataset.yropen);
        return;
      }
      const hit = e.target.closest("[data-yrmon]");
      if (!hit) return;
      const mNum = +hit.dataset.yrmon;
      if (ctx.mp[mNum]) {
        ctx.focusMon = mNum;
        renderYearlyChart(container, ctx.L, ctx.month, { onSelectMonth: ctx.onSelectMonth });
      }
    });
  }

  const head = `<div class="chart-head"><h2>${esc(t("yrH"))} ${esc(year)}</h2></div>`;
  if (!ks.length) {
    container.innerHTML = `${head}<span class="mu">${esc(t("yrNo"))}</span>`;
    return;
  }

  const maxPos = Math.max(1, ...ks.map((k) => Math.max(mp[k].income, mp[k].spent, mp[k].net || 0)));
  const minNeg = Math.min(0, ...ks.map((k) => mp[k].net || 0));
  const span = Math.max(1, maxPos - minNeg);

  const padL = 42, padR = 8, padT = 14, padB = 22, W = 380, H = 172;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const yOf = (val) => padT + ((maxPos - val) / span) * plotH;
  const yZero = yOf(0);
  const slotW = plotW / 12;
  const bw = 9;

  let grid = `
    <line x1="${padL}" x2="${W - padR}" y1="${padT}" y2="${padT}" stroke="var(--br)" stroke-dasharray="2 3"/>
    <text x="${padL - 4}" y="${padT + 3}" text-anchor="end">${esc(fmtAxis(maxPos))}</text>
    <line x1="${padL}" x2="${W - padR}" y1="${yZero.toFixed(1)}" y2="${yZero.toFixed(1)}" stroke="var(--mu)" stroke-opacity="0.45"/>
    <text x="${padL - 4}" y="${(yZero + 3).toFixed(1)}" text-anchor="end">0</text>
  `;
  if (minNeg < 0) {
    const yBot = padT + plotH;
    grid += `<line x1="${padL}" x2="${W - padR}" y1="${yBot}" y2="${yBot}" stroke="var(--br)" stroke-dasharray="2 3"/>`;
    grid += `<text x="${padL - 4}" y="${yBot + 3}" text-anchor="end">${esc(fmtAxis(minNeg))}</text>`;
  }

  let bars = "", labels = "", incPts = [], dots = "";
  for (let i = 1; i <= 12; i++) {
    const xSlot = padL + (i - 1) * slotW;
    const cx = xSlot + slotW / 2;
    const d = mp[i];
    const isFocus = i === focusMon;

    if (isFocus) {
      bars += `<rect x="${(xSlot + 1).toFixed(1)}" y="${padT - 3}" width="${(slotW - 2).toFixed(1)}" height="${plotH + 6}" rx="5" fill="var(--pr)" fill-opacity="0.1"/>`;
    }
    if (d) {
      const yS = yOf(d.spent);
      const hS = Math.max(2, Math.abs(yZero - yS));
      bars += `<rect x="${(cx - bw - 0.5).toFixed(1)}" y="${Math.min(yS, yZero).toFixed(1)}" width="${bw}" height="${hS.toFixed(1)}" rx="2" fill="#f97316"/>`;

      const netVal = d.net ?? d.saved ?? 0;
      const yN = yOf(netVal);
      const hN = Math.max(2, Math.abs(yZero - yN));
      const nCol = netVal >= 0 ? "#10b981" : "#dc2626";
      bars += `<rect x="${(cx + 0.5).toFixed(1)}" y="${Math.min(yN, yZero).toFixed(1)}" width="${bw}" height="${hN.toFixed(1)}" rx="2" fill="${nCol}"/>`;

      if (d.income > 0) {
        const yI = yOf(d.income);
        incPts.push(`${cx.toFixed(1)},${yI.toFixed(1)}`);
        dots += `<circle cx="${cx.toFixed(1)}" cy="${yI.toFixed(1)}" r="${isFocus ? 3.5 : 2.3}" fill="#0ea5e9" stroke="var(--card)" stroke-width="1"/>`;
      }
      bars += `<rect class="chart-hit" data-yrmon="${i}" x="${xSlot.toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH + 16}" fill="transparent"/>`;
    }
    labels += `<text class="${isFocus ? "chart-lbl-strong" : ""}" x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle">${i}</text>`;
  }

  const lineSvg = incPts.length > 1
    ? `<polyline fill="none" stroke="#0ea5e9" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${incPts.join(" ")}"/>`
    : "";

  const fd = focusMon && mp[focusMon] ? mp[focusMon] : null;
  const tipHtml = fd
    ? `<div class="chart-tip">
        <div class="chart-tip-vals">
          <b>${esc(fd.month)}</b>
          <span>${esc(t("yrInc"))}: <b class="nm" style="color:#0ea5e9">${esc(fmtShort(fd.income))}</b></span>
          <span>${esc(t("yrS"))}: <b class="nm" style="color:#f97316">${esc(fmtShort(fd.spent))}</b></span>
          <span>${esc(t("yrNet"))}: <b class="nm" style="color:${(fd.net ?? 0) >= 0 ? "var(--ok)" : "var(--er)"}">${esc(fmtShort(fd.net ?? 0))}</b></span>
        </div>
        ${onSelectMonth && fd.month !== month ? `<button type="button" class="chart-filter-btn" data-yropen="${esc(fd.month)}">↗</button>` : ""}
      </div>`
    : "";

  container.innerHTML = `
    ${head}
    <div class="chart-box">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("yrH"))}">
        ${grid}${bars}${lineSvg}${dots}${labels}
      </svg>
    </div>
    ${tipHtml}
    <div class="lgd">
      <span><i style="background:#0ea5e9"></i>${esc(t("yrInc"))}</span>
      <span><i style="background:#f97316"></i>${esc(t("yrS"))}</span>
      <span><i style="background:#10b981"></i>${esc(t("yrV"))}</span>
      <span><i style="background:#dc2626"></i>${esc(t("yrDeficit"))}</span>
    </div>
    <div class="mu" style="margin-top:4px">${esc(t("yrTapHint"))}</div>
  `;
}

/* ==================== 7. Net Worth Trajectory & Cash Flow ==================== */
export function renderWealthCharts(nwEl, cfEl, L, month) {
  renderNetWorthChart(nwEl, L, month, cfEl);
  renderCashFlowChart(cfEl, L, month);
}

export function renderNetWorthChart(container, L, month, siblingCfEl = null) {
  if (!container) return;
  const now = todayStr();
  const fromM = addMonths(month, -(wealthMonths - 1));
  const series = netWorthSeries(L, fromM, month, now);
  const prevCtx = chartCtx.get(container);
  let focusIdx = prevCtx && prevCtx.month === month && prevCtx.len === series.length ? prevCtx.focusIdx : (series.length - 1);
  if (focusIdx < 0 || focusIdx >= series.length) focusIdx = series.length - 1;

  setCtx(container, { L, month, series, focusIdx, len: series.length, siblingCfEl });
  if (!container.dataset.nwWired && typeof container.addEventListener === "function") {
    container.dataset.nwWired = "1";
    container.addEventListener("click", (e) => {
      const ctx = chartCtx.get(container);
      if (!ctx) return;
      const rng = e.target.closest("[data-wrange]");
      if (rng) {
        wealthMonths = +rng.dataset.wrange === 12 ? 12 : 6;
        renderNetWorthChart(container, ctx.L, ctx.month, ctx.siblingCfEl);
        if (ctx.siblingCfEl) renderCashFlowChart(ctx.siblingCfEl, ctx.L, ctx.month);
        return;
      }
      const pt = e.target.closest("[data-nwidx]");
      if (!pt) return;
      ctx.focusIdx = +pt.dataset.nwidx;
      renderNetWorthChart(container, ctx.L, ctx.month, ctx.siblingCfEl);
    });
  }

  const head = `
    <div class="chart-head">
      <h3>${esc(t("nwSeriesH"))}</h3>
      <div class="chart-seg" role="group">
        <button type="button" class="${wealthMonths === 6 ? "on" : ""}" data-wrange="6">${esc(t("mths6"))}</button>
        <button type="button" class="${wealthMonths === 12 ? "on" : ""}" data-wrange="12">${esc(t("mths12"))}</button>
      </div>
    </div>
  `;

  if (!series.length || series.every((x) => Math.abs(x.netWorth) < 0.005 && Math.abs(x.assets) < 0.005 && Math.abs(x.debts) < 0.005)) {
    container.innerHTML = `${head}<span class="mu">${esc(t("nwNo"))}</span>`;
    return;
  }

  const vals = series.map((s) => s.netWorth);
  let minV = Math.min(...vals, 0), maxV = Math.max(...vals, 0);
  if (maxV - minV < 1) { maxV = minV + 100; }
  const padL = 42, padR = 14, padT = 14, padB = 22, W = 380, H = 160;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const xOf = (i) => padL + (series.length > 1 ? (i / (series.length - 1)) * plotW : plotW / 2);
  const yOf = (v) => padT + ((maxV - v) / (maxV - minV)) * plotH;
  const yZero = yOf(0);

  const pts = series.map((s, i) => [xOf(i), yOf(s.netWorth)]);
  const linePts = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaD = pts.length > 1
    ? `M${pts[0][0].toFixed(1)} ${yZero.toFixed(1)} L${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L")} L${pts[pts.length - 1][0].toFixed(1)} ${yZero.toFixed(1)} Z`
    : "";

  const labelStep = series.length > 7 ? 2 : 1;
  let dots = "", xLbls = "";
  series.forEach((s, i) => {
    const [x, y] = pts[i];
    const isF = i === focusIdx;
    dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${isF ? 4.5 : 2.8}" fill="${s.netWorth >= 0 ? "#047857" : "#dc2626"}" stroke="var(--card)" stroke-width="1.5"/>`;
    dots += `<circle class="chart-hit" data-nwidx="${i}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="12" fill="transparent"/>`;
    if (i % labelStep === 0 || i === series.length - 1) {
      xLbls += `<text class="${isF ? "chart-lbl-strong" : ""}" x="${x.toFixed(1)}" y="${H - 5}" text-anchor="middle">${esc(shortMonthLbl(s.month))}</text>`;
    }
  });

  const f = series[focusIdx];
  container.innerHTML = `
    ${head}
    <div class="chart-box">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("nwSeriesH"))}">
        <defs>
          <linearGradient id="fpNwGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#10b981" stop-opacity="0.34"/>
            <stop offset="100%" stop-color="#10b981" stop-opacity="0.02"/>
          </linearGradient>
        </defs>
        <line x1="${padL}" x2="${W - padR}" y1="${padT}" y2="${padT}" stroke="var(--br)" stroke-dasharray="2 3"/>
        <text x="${padL - 4}" y="${padT + 3}" text-anchor="end">${esc(fmtAxis(maxV))}</text>
        <line x1="${padL}" x2="${W - padR}" y1="${yZero.toFixed(1)}" y2="${yZero.toFixed(1)}" stroke="var(--mu)" stroke-opacity="0.45" stroke-dasharray="3 3"/>
        <text x="${padL - 4}" y="${(yZero + 3).toFixed(1)}" text-anchor="end">0</text>
        ${minV < 0 ? `<text x="${padL - 4}" y="${padT + plotH + 3}" text-anchor="end">${esc(fmtAxis(minV))}</text>` : ""}
        ${areaD ? `<path d="${areaD}" fill="url(#fpNwGrad)"/>` : ""}
        ${pts.length > 1 ? `<polyline fill="none" stroke="#047857" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="${linePts}"/>` : ""}
        ${dots}${xLbls}
      </svg>
    </div>
    ${f ? `
      <div class="chart-tip">
        <div class="chart-tip-vals">
          <b>${esc(f.month)}</b>
          <span>${esc(t("accNetWorth"))}: <b class="nm" style="color:${f.netWorth >= 0 ? "var(--ok)" : "var(--er)"}">${esc(fmt(f.netWorth))}</b></span>
          <span>${esc(t("accAssets"))}: <b class="nm">${esc(fmtShort(f.assets + f.lent))}</b></span>
          <span>${esc(t("accLiabilities"))}: <b class="nm">${esc(fmtShort(f.debts + f.cardDebt))}</b></span>
        </div>
      </div>` : ""}
  `;
}

export function renderCashFlowChart(container, L, month) {
  if (!container) return;
  const fromM = addMonths(month, -(wealthMonths - 1));
  const series = cashFlow(L, fromM, month);
  const head = `<div class="chart-head"><h3>${esc(t("cfH"))}</h3></div>`;
  const hasAny = series.some((s) => s.inflow > 0 || s.repayments > 0 || s.outflow > 0);
  if (!hasAny) {
    container.innerHTML = `${head}<span class="mu">${esc(t("nwNo"))}</span>`;
    return;
  }

  const maxV = Math.max(1, ...series.map((s) => Math.max(s.inflow + s.repayments, s.outflow)));
  const padL = 42, padR = 8, padT = 14, padB = 22, W = 380, H = 156;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const base = padT + plotH;
  const slotW = plotW / Math.max(1, series.length);
  const bw = Math.min(12, Math.max(4, slotW * 0.34));
  const labelStep = series.length > 7 ? 2 : 1;

  let bars = "", labels = "";
  series.forEach((s, i) => {
    const cx = padL + i * slotW + slotW / 2;
    const totIn = s.inflow + s.repayments;
    const hIn = (totIn / maxV) * plotH;
    const hOut = (s.outflow / maxV) * plotH;
    if (totIn > 0) bars += `<rect x="${(cx - bw - 0.8).toFixed(1)}" y="${(base - hIn).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, hIn).toFixed(1)}" rx="2" fill="#10b981"/>`;
    if (s.outflow > 0) bars += `<rect x="${(cx + 0.8).toFixed(1)}" y="${(base - hOut).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, hOut).toFixed(1)}" rx="2" fill="#f97316"/>`;
    if (i % labelStep === 0 || i === series.length - 1) {
      labels += `<text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle">${esc(shortMonthLbl(s.month))}</text>`;
    }
  });

  const last = series[series.length - 1];
  container.innerHTML = `
    ${head}
    <div class="chart-box">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("cfH"))}">
        <line x1="${padL}" x2="${W - padR}" y1="${padT}" y2="${padT}" stroke="var(--br)" stroke-dasharray="2 3"/>
        <text x="${padL - 4}" y="${padT + 3}" text-anchor="end">${esc(fmtAxis(maxV))}</text>
        <line x1="${padL}" x2="${W - padR}" y1="${base}" y2="${base}" stroke="var(--mu)" stroke-opacity="0.45"/>
        ${bars}${labels}
      </svg>
    </div>
    ${last ? `
      <div class="chart-tip">
        <div class="chart-tip-vals">
          <b>${esc(last.month)}</b>
          <span>${esc(t("cfIn"))}: <b class="nm" style="color:#10b981">${esc(fmtShort(last.inflow + last.repayments))}</b></span>
          <span>${esc(t("cfOut"))}: <b class="nm" style="color:#f97316">${esc(fmtShort(last.outflow))}</b></span>
          <span>${esc(t("yrNet"))}: <b class="nm" style="color:${last.net >= 0 ? "var(--ok)" : "var(--er)"}">${esc(fmtShort(last.net))}</b></span>
        </div>
      </div>` : ""}
    <div class="lgd">
      <span><i style="background:#10b981"></i>${esc(t("cfIn"))}</span>
      <span><i style="background:#f97316"></i>${esc(t("cfOut"))}</span>
    </div>
  `;
}

/* ==================== 8. Monthly Spending Pace (Burn-Up) ==================== */
export function renderPaceChart(container, L, month) {
  if (!container) return;
  const pace = monthlyPaceSeries(L, month, todayStr());
  const head = `<div class="chart-head"><h3>${esc(t("paceH"))}</h3></div>`;
  if (!(pace.budget > 0) && !(pace.spentToDate > 0)) {
    container.innerHTML = `${head}<span class="mu">${esc(t("paceNo"))}</span>`;
    return;
  }

  const maxV = Math.max(1, pace.budget, pace.spentToDate, pace.projectedEnd || 0);
  const padL = 42, padR = 12, padT = 14, padB = 22, W = 380, H = 160;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const base = padT + plotH;
  const xOf = (dayIdx1) => padL + ((dayIdx1 - 1) / Math.max(1, pace.totalDays - 1)) * plotW;
  const yOf = (val) => padT + ((maxV - val) / maxV) * plotH;

  const lineCol = pace.status === "over" ? "#dc2626" : pace.status === "warn" ? "#f59e0b" : "#10b981";
  const actualPts = pace.days.filter((d) => d.cum != null).map((d) => [xOf(d.day), yOf(d.cum)]);
  const idealEndY = pace.budget > 0 ? yOf(pace.budget) : base;

  const actualPoly = actualPts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaD = actualPts.length > 1
    ? `M${actualPts[0][0].toFixed(1)} ${base.toFixed(1)} L${actualPts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L")} L${actualPts[actualPts.length - 1][0].toFixed(1)} ${base.toFixed(1)} Z`
    : "";

  let projSvg = "";
  if (pace.projectedEnd != null && actualPts.length) {
    const [lx, ly] = actualPts[actualPts.length - 1];
    const ex = xOf(pace.totalDays);
    const ey = yOf(Math.min(maxV, Math.max(0, pace.projectedEnd)));
    projSvg = `<line x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="${lineCol}" stroke-width="1.8" stroke-dasharray="4 3"/>` +
      `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="3" fill="${lineCol}"/>`;
  }

  const ticks = [1, Math.round(pace.totalDays / 2), pace.totalDays];
  const tickLbls = ticks.map((d) => `<text x="${xOf(d).toFixed(1)}" y="${H - 5}" text-anchor="middle">${d}</text>`).join("");
  const lastActual = actualPts.length ? actualPts[actualPts.length - 1] : null;

  container.innerHTML = `
    ${head}
    <div class="chart-box">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("paceH"))}">
        <defs>
          <linearGradient id="fpPaceGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${lineCol}" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="${lineCol}" stop-opacity="0.02"/>
          </linearGradient>
        </defs>
        ${pace.budget > 0 ? `<line x1="${padL}" x2="${W - padR}" y1="${idealEndY.toFixed(1)}" y2="${idealEndY.toFixed(1)}" stroke="var(--wa)" stroke-opacity="0.55" stroke-dasharray="3 3"/>` : ""}
        <line x1="${padL}" x2="${W - padR}" y1="${base}" y2="${base}" stroke="var(--br)"/>
        <text x="${padL - 4}" y="${padT + 4}" text-anchor="end">${esc(fmtAxis(maxV))}</text>
        <text x="${padL - 4}" y="${base + 3}" text-anchor="end">0</text>
        ${pace.budget > 0 ? `<line x1="${padL}" y1="${base}" x2="${xOf(pace.totalDays).toFixed(1)}" y2="${idealEndY.toFixed(1)}" stroke="var(--mu)" stroke-width="1.6" stroke-dasharray="5 4"/>` : ""}
        ${areaD ? `<path d="${areaD}" fill="url(#fpPaceGrad)"/>` : ""}
        ${actualPts.length > 1 ? `<polyline fill="none" stroke="${lineCol}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${actualPoly}"/>` : ""}
        ${projSvg}
        ${lastActual ? `<circle cx="${lastActual[0].toFixed(1)}" cy="${lastActual[1].toFixed(1)}" r="4" fill="${lineCol}" stroke="var(--card)" stroke-width="1.5"/>` : ""}
        ${tickLbls}
      </svg>
    </div>
    <div class="chart-tip">
      <div class="chart-tip-vals">
        <span>${esc(t("paceActual"))}: <b class="nm" style="color:${lineCol}">${esc(fmt(pace.spentToDate))}</b></span>
        ${pace.projectedEnd != null ? `<span>${esc(t("paceProj"))}: <b class="nm">${esc(fmt(pace.projectedEnd))}</b></span>` : ""}
      </div>
    </div>
    <div class="lgd">
      <span><i style="background:${lineCol}"></i>${esc(t("paceActual"))}</span>
      ${pace.budget > 0 ? `<span><i style="background:var(--mu)"></i>${esc(t("paceIdeal"))}</span>` : ""}
    </div>
  `;
}

/* ==================== 9. Weekly Spending Habits ==================== */
export function renderWeekdayChart(container, L, month) {
  if (!container) return;
  const wk = weekdaySpendingSeries(L, month);
  const peakText = wk.peak ? `${t("wkPeak")} ${weekdayName(wk.peak.jsDay)}` : "";
  const head = `<div class="chart-head"><h3>${esc(t("wkH"))}</h3>${peakText ? `<span class="mu">${esc(peakText)}</span>` : ""}</div>`;
  if (!(wk.total > 0)) {
    container.innerHTML = `${head}<span class="mu">${esc(t("noExp"))}</span>`;
    return;
  }

  container.innerHTML = `
    ${head}
    <div class="wk-bars" role="img" aria-label="${esc(t("wkH"))}">
      ${wk.days.map((d) => `
        <div class="wk-col${d.isPeak ? " is-peak" : ""}">
          <span class="wk-amt nm">${d.amount > 0 ? esc(fmtShort(d.amount)) : "—"}</span>
          <div class="wk-track"><div class="wk-fill" style="height:${d.amount > 0 ? Math.max(8, d.pctOfMax).toFixed(0) : 0}%"></div></div>
          <span class="wk-lbl">${esc(weekdayShort(d.monIdx))}</span>
        </div>
      `).join("")}
    </div>
  `;
}

/* ==================== 10. Debt Payoff Curve SVG ==================== */
export function renderDebtPayoffCurve(container, L, now = todayStr()) {
  if (!container) return;
  const tr = debtPayoffTrajectory(L, { now });
  if (!tr.feasible || tr.points.length < 2) {
    container.innerHTML = "";
    return;
  }

  const ptsRaw = tr.points;
  const maxRem = Math.max(1, ptsRaw[0].remaining);
  const maxM = Math.max(1, ptsRaw[ptsRaw.length - 1].monthIndex);
  const padL = 42, padR = 12, padT = 12, padB = 20, W = 380, H = 136;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const base = padT + plotH;
  const xOf = (m) => padL + (m / maxM) * plotW;
  const yOf = (rem) => padT + ((maxRem - rem) / maxRem) * plotH;

  const coords = ptsRaw.map((p) => [xOf(p.monthIndex), yOf(p.remaining)]);
  const poly = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaD = `M${coords[0][0].toFixed(1)} ${base.toFixed(1)} L${coords.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L")} L${coords[coords.length - 1][0].toFixed(1)} ${base.toFixed(1)} Z`;

  const milestones = ptsRaw
    .filter((p) => p.paidOff.length > 0 && p.monthIndex > 0)
    .map((p) => `<circle cx="${xOf(p.monthIndex).toFixed(1)}" cy="${yOf(p.remaining).toFixed(1)}" r="3.4" fill="var(--gold)" stroke="var(--card)" stroke-width="1.3"><title>${esc(p.paidOff.join(", "))}</title></circle>`)
    .join("");

  const midM = Math.round(maxM / 2);
  container.innerHTML = `
    <div class="chart-head" style="margin-bottom:6px">
      <h3 style="font-size:0.84rem">📉 ${esc(t("dfCurveH"))}</h3>
      ${tr.interestPaid > 0 ? `<span class="mu nm">${esc(t("dfInterestEst"))} ${esc(fmt(tr.interestPaid))}</span>` : ""}
    </div>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("dfCurveH"))}">
      <defs>
        <linearGradient id="fpDebtGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#047857" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="#10b981" stop-opacity="0.03"/>
        </linearGradient>
      </defs>
      <line x1="${padL}" x2="${W - padR}" y1="${padT}" y2="${padT}" stroke="var(--br)" stroke-dasharray="2 3"/>
      <text x="${padL - 4}" y="${padT + 3}" text-anchor="end">${esc(fmtAxis(maxRem))}</text>
      <line x1="${padL}" x2="${W - padR}" y1="${base}" y2="${base}" stroke="var(--mu)" stroke-opacity="0.45"/>
      <text x="${padL - 4}" y="${base + 3}" text-anchor="end">0</text>
      <path d="${areaD}" fill="url(#fpDebtGrad)"/>
      <polyline fill="none" stroke="#047857" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="${poly}"/>
      ${milestones}
      <circle cx="${coords[coords.length - 1][0].toFixed(1)}" cy="${coords[coords.length - 1][1].toFixed(1)}" r="4" fill="#10b981" stroke="var(--card)" stroke-width="1.5"/>
      <text x="${padL}" y="${H - 4}" text-anchor="start">0</text>
      ${maxM >= 4 ? `<text x="${xOf(midM).toFixed(1)}" y="${H - 4}" text-anchor="middle">${midM} ${esc(t("hlMonths"))}</text>` : ""}
      <text x="${(W - padR)}" y="${H - 4}" text-anchor="end">${maxM} ${esc(t("hlMonths"))}</text>
    </svg>
  `;
}
