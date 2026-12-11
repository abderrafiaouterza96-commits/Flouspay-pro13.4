// FlousPay v13.0 — ui/report.js
// Printable & Downloadable Monthly Financial Report with Ch. 8 Three-Number Summary & Balance Equation Verification.
import {
  monthTotals, monthIncome, monthlyStats, smartSplit, envelopeState, verifyBalanceEquation,
  txMain, toMain, todayStr, monthOf, addMonths, isBudgetTx, compareMonths,
  financialHealthMetrics, categoryCapsStatus, analyzeGoalsPlan, r2,
} from "../finance.js";
import { BUDGET_MODES } from "../constants.js";
import { t, catName, esc, fmt, weekdayName, formatMonthYear, getLangMeta } from "./i18n.js";
import { downloadOrCopy } from "./modals.js";

const $ = (id) => document.getElementById(id);

export function buildReportHtml(L, month, { standalone = false } = {}) {
  const now = todayStr();
  const list = L.tx
    .filter((x) => isBudgetTx(L, x) && monthOf(x.date) === month)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const arch = L.archive.find((a) => a.month === month);
  const inc = arch ? +arch.income : monthIncome(L, month);
  const tot = monthTotals(L, month);
  const prevMonth = addMonths(month, -1);
  const prevInc = monthIncome(L, prevMonth);
  const prevTot = monthTotals(L, prevMonth);
  const balEq = verifyBalanceEquation(L, month, { now });
  const spent = tot.expense;
  const rem = r2(inc - spent);
  const p = inc > 0 ? (spent / inc) * 100 : 0;
  const st = monthlyStats(L, month, now);
  const isEnv = L.cfg?.mode === BUDGET_MODES.envelope;
  const sp = smartSplit(L, month);
  const env = isEnv ? envelopeState(L, month) : null;
  const rows = Object.keys(tot.byCat).sort((a, b) => tot.byCat[b] - tot.byCat[a]);
  const top = list.slice().sort((a, b) => txMain(L, b) - txMain(L, a)).slice(0, 5);
  const owed = L.debts.reduce((a, d) => a + toMain(L, Math.max((+d.total || 0) - (+d.paid || 0), 0), d.currency), 0);
  const lent = L.lent.reduce((a, d) => a + toMain(L, Math.max((+d.total || 0) - (+d.paid || 0) - (+d.writtenOff || 0), 0), d.currency), 0);
  const txAmtFmt = (x) => {
    const cur = (L.accById.get(x.account) || {}).currency || L.main;
    return cur === L.main ? fmt(x.amount, cur) : `${fmt(x.amount, cur)} (${fmt(r2(txMain(L, x)))})`;
  };
  const lbls = { necessities: "r1", debts_savings: "r2", personal: "r3" };
  const tr = (a, b) => `<tr><td>${a}</td><td>${b}</td></tr>`;

  const budgetHtml = isEnv && env
    ? `<h3>${esc(t("modeEnvTitle"))}</h3>
       <table>${env.rows
         .filter((r) => r.assigned > 0 || r.spent > 0 || r.rolloverIn !== 0)
         .map((r) => tr(esc(catName(r.cat)), `${esc(fmt(r.spent))} / ${esc(fmt(r2(r.assigned + r.rolloverIn)))} (${esc(t("envAvail"))}: ${esc(fmt(r.available))})`))
         .join("") || tr(esc(t("none")), "—")}</table>`
    : `<h3>${esc(t("rule"))} ${(L.settings.split || [50, 20, 30]).join("/")}</h3>
       <table>${sp.groups.map((g) => tr(`${esc(t(lbls[g.id]))} ${g.pct}%`, `${esc(fmt(g.spent))}${inc > 0 ? " / " + esc(fmt(g.budget)) : ""}`)).join("")}</table>`;

  const savedAndDebt = r2((tot.savingsInflow || 0) + (tot.debtPrincipal || 0));
  const savedAndDebtPct = inc > 0 ? r2((savedAndDebt / inc) * 100) : 0;
  const prevSavedAndDebt = r2((prevTot.savingsInflow || 0) + (prevTot.debtPrincipal || 0));
  const varCatsMap = new Map();
  for (const x of list) {
    if (x.fx || x.recurringId || x.kind === "recurring") continue;
    const k = x.cat || "أخرى";
    varCatsMap.set(k, r2((varCatsMap.get(k) || 0) + txMain(L, x)));
  }
  const top2Var = [...varCatsMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
  const cmp = compareMonths(L, month, prevMonth);
  const unusualCat = (cmp.byCat || []).find((c) => c.delta > 50 && c.pct != null && c.pct >= 25) || null;
  const varSummaryTxt = top2Var.length
    ? top2Var.map(([k, v]) => `${catName(k)} (${fmt(v)})`).join(" · ")
      + (unusualCat ? ` · ↑ ${catName(unusualCat.cat)} (+${Math.round(unusualCat.pct)}%)` : "")
    : "—";

  const hl = financialHealthMetrics(L, month, now);
  const overCap = categoryCapsStatus(L, month).find((c) => c.pct > 100) || null;
  const behindGoal = analyzeGoalsPlan(L, now).find((g) => g.status === "behind" && g.shortfall > 0) || null;
  const nextStepTxt = inc > 0 && spent > inc
    ? t("rpStepDeficit").replace("#", fmt(r2(spent - inc)))
    : (hl.emergencyMonths != null && hl.emergencyMonths < 3)
      ? t("rpStepEmerg").replace("#", hl.emergencyMonths.toFixed(1))
      : overCap
        ? t("rpStepCap").replace("#", catName(overCap.cat))
        : behindGoal
          ? t("rpStepGoal").replace("#", behindGoal.name).replace("$", fmt(behindGoal.shortfall))
          : rem > 0
            ? t("rpStepSurplus").replace("#", fmt(rem))
            : t("rpStepKeep");

  const logoHtml = standalone ? "" : `<img src="icon-192.png" width="44" height="44" alt="">`;

  return `
    <div class="rh">
      ${logoHtml}
      <div><div class="rt">FlousPay · ${esc(t("rpT"))}</div><div>${esc(formatMonthYear(month))}</div></div>
    </div>
    <div class="rk">
      <div><small>${esc(t("sI"))}</small><b>${esc(fmt(inc))}</b></div>
      <div><small>${esc(t("sE"))}</small><b>${esc(fmt(spent))}</b></div>
      <div><small>${esc(t("sR"))}</small><b style="color:${rem < 0 ? "#dc2626" : "#047857"}">${esc(fmt(rem))}</b></div>
      <div><small>${esc(t("use"))}</small><b>${p.toFixed(0)}%</b></div>
    </div>
    <h3>${esc(t("rpThreeNumsTitle"))}</h3>
    <table>
      ${tr(esc(t("rpThreeNum1")), `${esc(fmt(savedAndDebt))}${inc > 0 ? ` (${savedAndDebtPct.toFixed(0)}%)` : ""}${prevInc > 0 ? ` · ${esc(t("rpPrevLbl"))}: ${esc(fmt(prevSavedAndDebt))}` : ""}`)}
      ${tr(esc(t("rpThreeNum2")), `${esc(fmt(balEq.deltaNetWorth))} · ${balEq.balanced ? `✅ ${esc(t("rpBalEqOk"))}` : `⚠️ ${esc(fmt(balEq.discrepancy))}`}`)}
      ${tr(esc(t("rpThreeNum3")), esc(varSummaryTxt))}
      ${tr(`<b>${esc(t("rpStepTitle"))}</b>`, `<b>${esc(nextStepTxt)}</b>`)}
    </table>
    <h3>${esc(t("rpExecTitle"))}</h3>
    <table>
      ${tr(esc(t("rpNetWorthDelta")), esc(fmt(balEq.deltaNetWorth)))}
      ${tr(esc(t("rpNetSavChange")), esc(fmt(balEq.netSavingsChange)))}
      ${tr(esc(t("rpDebtPrinPaid")), esc(fmt(balEq.debtPrincipalPaid)))}
      ${tot.reserveSpend > 0 ? tr(esc(t("rpReserveSpend")), esc(fmt(tot.reserveSpend))) : ""}
      ${tot.writeoff > 0 ? tr(esc(t("rpWriteoff")), esc(fmt(tot.writeoff))) : ""}
      ${tr(esc(t("rpBalEqLbl")), balEq.balanced ? `✅ ${esc(t("rpBalEqOk"))}` : `⚠️ ${esc(fmt(balEq.discrepancy))}`)}
    </table>
    ${budgetHtml}
    <h3>${esc(t("rpCat"))}</h3>
    <table>${rows.length ? rows.map((k) => tr(esc(catName(k)), `${esc(fmt(tot.byCat[k]))} · ${spent > 0 ? ((tot.byCat[k] / spent) * 100).toFixed(1) : "0.0"}%`)).join("") : tr(esc(t("noExp")), "—")}</table>
    <h3>${esc(t("stH"))}</h3>
    <table>${st.count ? tr(esc(t("stBig")), `${esc(fmt(st.biggest.mainAmount))} · ${esc(catName(st.biggest.cat))}`) + tr(esc(t("stDay")), esc(weekdayName(st.topWeekday))) + tr(esc(t("stAvg")), esc(fmt(st.dailyAvg))) : tr(esc(t("noExp")), "—")}</table>
    <h3>${esc(t("rpTop"))}</h3>
    <table>${top.length ? top.map((x) => tr(`${esc(x.date)} · ${esc(catName(x.cat))}${x.note ? " · " + esc(x.note) : ""}`, esc(txAmtFmt(x)))).join("") : tr(esc(t("noExp")), "—")}</table>
    <h3>${esc(t("rpDebt"))}</h3>
    <table>${tr(esc(t("rpOwe")), esc(fmt(owed))) + tr(esc(t("rpLent")), esc(fmt(lent)))}</table>
    <h3>${esc(t("rpAll"))}</h3>
    <table>${list.length ? list.map((x) => tr(`${esc(x.date)} · ${esc(catName(x.cat))}${x.note ? " · " + esc(x.note) : ""}`, esc(txAmtFmt(x)))).join("") : tr(esc(t("noExp")), "—")}</table>
    <div class="rf">${esc(t("rpGen"))} ${esc(todayStr())} · FlousPay v13.0</div>
  `;
}

export function buildStandaloneReportDocument(L, month) {
  const meta = getLangMeta();
  const body = buildReportHtml(L, month, { standalone: true });
  return `<!DOCTYPE html>
<html lang="${esc(meta.code)}" dir="${esc(meta.dir)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>FlousPay · ${esc(t("rpT"))} · ${esc(month)}</title>
<style>
  @page { margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Tahoma, "Noto Naskh Arabic", Arial, sans-serif; background: #fff; color: #1b2a26; margin: 0; padding: 20px; line-height: 1.5; }
  .wrap { max-width: 780px; margin: 0 auto; }
  .rh { display: flex; align-items: center; justify-content: space-between; border-bottom: 3px solid #d4a017; padding-bottom: 10px; margin-bottom: 14px; }
  .rt { font-size: 1.35rem; font-weight: 800; color: #047857; }
  .rk { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 14px; }
  .rk div { border: 1px solid #cfd8d4; border-radius: 10px; padding: 8px; text-align: center; background: #f8faf9; }
  .rk small { display: block; color: #5b6b66; font-size: 0.78rem; }
  .rk b { font-size: 1rem; font-variant-numeric: tabular-nums; }
  h3 { margin: 16px 0 6px; color: #047857; border-bottom: 1px solid #cfd8d4; padding-bottom: 3px; font-size: 1rem; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  td { border-bottom: 1px solid #e5e7eb; padding: 5px 6px; text-align: start; font-size: 0.9rem; }
  td:last-child { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
  tr { break-inside: avoid; }
  .rf { margin-top: 20px; color: #6b7a75; font-size: 0.8rem; text-align: center; border-top: 1px dashed #cfd8d4; padding-top: 10px; }
  @media (max-width: 560px) { .rk { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
</head>
<body><div class="wrap">${body}</div></body>
</html>`;
}

export function downloadMonthlyReport(L, month) {
  const safeMonth = /^\d{4}-\d{2}$/.test(String(month || "")) ? month : todayStr().slice(0, 7);
  const doc = buildStandaloneReportDocument(L, safeMonth);
  return downloadOrCopy(`flouspay-report-${safeMonth}.html`, doc, "text/html");
}

export function openReport(L, month) {
  const rp = $("rp");
  if (!rp) return;
  rp.innerHTML = buildReportHtml(L, month);
  setTimeout(() => { try { window.print(); } catch { /* ignore */ } }, 200);
}
