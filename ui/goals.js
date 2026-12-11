// FlousPay v13.0 — ui/goals.js
// Savings goals with priority waterfall plan, target dates, shortfall solver hints, reserve_spend action,
// and Moroccan Seasonal Reserve Fund presets & management.
import {
  addGoal, contributeToGoal, spendFromGoal, removeRecord, goalProgress,
  analyzeGoalsPlan, getSeasonalPresets, seasonalMonthlyTotal, setSeasonalEnabled,
  updateSettings, newOpId, todayStr, r2,
} from "../finance.js";
import { t, esc, fmt, accName } from "./i18n.js";
import { celebrate, toast } from "./modals.js";

const $ = (id) => document.getElementById(id);
const RING_R = 21;
const RING_C = 2 * Math.PI * RING_R;

function progressRing(pct, color) {
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = RING_C * (1 - clamped / 100);
  return `
    <svg class="ring-svg" viewBox="0 0 52 52" aria-hidden="true">
      <circle class="ring-bg" cx="26" cy="26" r="${RING_R}"/>
      <circle class="ring-arc" cx="26" cy="26" r="${RING_R}" stroke="${color}" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>
    </svg>
  `;
}

function renderSeasonalPanel(L) {
  const host = $("seasonalPanel");
  if (!host) return;
  const enabled = L.cfg?.seasonalEnabled !== false;
  const items = getSeasonalPresets(L);
  const monthly = seasonalMonthlyTotal(L);

  host.innerHTML = `
    <div class="card">
      <div class="row" style="border:0;padding:0">
        <div>
          <b>🌙 ${esc(t("seasonalTitle"))}</b>
          <div class="mu nm">${enabled ? `${esc(t("seasonalMonthlyLbl"))}: ${esc(fmt(monthly))}/${esc(t("month"))}` : esc(t("seasonalOff"))}</div>
        </div>
        <label class="sw" style="margin:0"><input type="checkbox" id="seasonalToggle"${enabled ? " checked" : ""}></label>
      </div>
      ${enabled ? `
        <div style="margin-top:8px">
          ${items.map((it, idx) => `
            <div class="row" style="padding:5px 0">
              <span>${esc(it.icon || "📅")} ${esc(it.name || (it.nameKey ? t(it.nameKey) : it.id))}</span>
              <span class="nm mu">${esc(fmt(it.annual))}/${esc(t("yearLbl"))} (${esc(fmt(it.monthly))}/${esc(t("month"))})
                <button type="button" class="ic" data-delsea="${idx}" aria-label="${esc(t("del"))}" style="min-width:26px;min-height:26px;font-size:.78rem">✕</button>
              </span>
            </div>
          `).join("")}
        </div>
        <div class="mi" style="margin-top:8px">
          <input id="seaNewName" placeholder="${esc(t("seaNamePh"))}" style="flex:1">
          <input id="seaNewAnnual" type="number" min="1" step="1" inputmode="decimal" placeholder="${esc(t("seaAnnualPh"))}" style="width:96px">
          <button type="button" class="btn g" id="bAddSea">${esc(t("add"))}</button>
        </div>
      ` : ""}
    </div>
  `;
}

export function renderGoalsTab(L) {
  const savAccs = L.accounts.filter((a) => !a.archived && a.type === "savings");
  if ($("gAcc")) {
    const prev = $("gAcc").value;
    $("gAcc").innerHTML = `<option value="">${esc(t("gAutoAccOpt"))}</option>` + savAccs.map((a) => `<option value="${esc(a.id)}">${esc(accName(a))} (${esc(a.currency)})</option>`).join("");
    if (prev && savAccs.some((a) => a.id === prev)) $("gAcc").value = prev;
  }

  renderSeasonalPanel(L);

  const gl = $("gl");
  if (!gl) return;
  const planned = analyzeGoalsPlan(L, todayStr());
  const prioLbl = { high: "prioHigh", medium: "prioMed", low: "prioLow" };

  gl.innerHTML = planned.length ? planned.map((g) => {
    const p = goalProgress(g);
    const linked = g.account ? L.accById.get(g.account) : null;
    const ringCol = p.pct >= 100 || g.done ? "var(--ok)" : g.status === "behind" ? "var(--wa)" : "var(--pr)";
    const statusTxt = g.done ? t("goalDoneTag") : g.status === "behind" ? t("goalBehindTag") : t("goalOnTrackTag");
    const statusCol = g.done || g.status === "on_track" ? "var(--ok)" : "var(--or)";

    let planHint = "";
    if (!g.done && g.solutions) {
      planHint = `<div class="mu nm" style="margin-top:4px;color:var(--or)">⚠️ ${esc(
        t("goalSolutionsLine")
          .replace("#", fmt(g.solutions.increaseMonthlyBy))
          .replace("$", String(g.solutions.delayByMonths))
          .replace("@", fmt(g.solutions.reducedTarget))
      )}</div>`;
    } else if (!g.done && g.allocatedMonthly > 0) {
      planHint = `<div class="mu nm" style="margin-top:4px">${esc(t("goalReqMonthly"))}: ${esc(fmt(g.allocatedMonthly))}/${esc(t("month"))}${g.targetDate ? ` · ${esc(g.targetDate)}` : ""}</div>`;
    }
    if (!g.done && g.delayedBy && g.delayMonths > 0) {
      planHint += `<div class="mu nm" style="margin-top:3px;color:var(--wa)">⏳ ${esc(
        t("goalDelayedByLine")
          .replace("#", String(g.delayMonths))
          .replace("$", g.delayedBy)
      )}</div>`;
    }

    return `
      <div class="card">
        <div class="ring-row">
          ${progressRing(p.pct, ringCol)}
          <div style="flex:1;min-width:0">
            <div class="row" style="border:0;padding:0">
              <b>${esc(g.name)} <span class="pill-badge">${esc(t(prioLbl[g.priority] || "prioMed"))}</span>${linked ? ` <span class="mu">(${esc(accName(linked))})</span>` : ""}</b>
              <button type="button" class="btn d" data-xg="${esc(g.id)}">${esc(t("del"))}</button>
            </div>
            <div class="row" style="border:0;padding:2px 0 0">
              <span class="nm">${esc(fmt(p.saved))} / ${esc(fmt(p.target))}</span>
              <span class="nm" style="color:${statusCol};font-weight:700;font-size:.78rem">${esc(statusTxt)} · ${p.pct.toFixed(0)}%</span>
            </div>
          </div>
        </div>
        ${planHint}
        ${!g.done ? `
          <div class="mi">
            <input type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="${esc(t("amtPh"))}" id="g${esc(g.id)}">
            <button type="button" class="btn" data-dep="${esc(g.id)}">${esc(t("dep"))}</button>
            ${p.saved > 0 ? `<button type="button" class="btn g" data-spendgoal="${esc(g.id)}" title="${esc(t("goalSpendBtn"))}">${esc(t("goalSpendBtn"))}</button>` : ""}
          </div>
        ` : `<div class="mu" style="margin-top:6px;color:var(--ok)">✅ ${esc(t("goalDoneTag"))}</div>`}
      </div>
    `;
  }).join("") : `
    <div class="card empty-card">
      <p>${esc(t("noG"))}</p>
      <button type="button" class="btn g" data-focus-goal="1">${esc(t("emptyGoalCta"))}</button>
    </div>
  `;
}

export function wireGoalsHandlers({ getLedger, onRefresh }) {
  $("fg")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("gN")?.value.trim() || "";
    const target = +($("gT")?.value || 0);
    const saved = +($("gS")?.value || 0);
    const priority = $("gPrio")?.value || "medium";
    const targetDate = $("gDate")?.value || "";
    const account = $("gAcc")?.value || undefined;
    if (!name || !(target > 0)) return;
    const btn = e.target.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await addGoal({ name, target, saved, priority, targetDate, account });
      e.target.reset();
      await onRefresh();
    } catch (err) {
      alert(err?.message || err?.code || t("errGeneric"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("s-g")?.addEventListener("change", async (e) => {
    if (e.target && e.target.id === "seasonalToggle") {
      await setSeasonalEnabled(!!e.target.checked);
      toast("✅");
      await onRefresh();
    }
  });

  $("s-g")?.addEventListener("click", async (e) => {
    if (e.target.closest("[data-focus-goal]")) {
      $("gN")?.focus();
      return;
    }

    if (e.target.closest("#bAddSea")) {
      const L = getLedger();
      const name = ($("seaNewName")?.value || "").trim();
      const annual = r2(+($("seaNewAnnual")?.value || 0));
      if (!name || !(annual > 0)) return;
      const list = getSeasonalPresets(L).map(({ id, name: nm, nameKey, icon, annual: an }) => ({
        id,
        ...(nm ? { name: nm } : {}),
        ...(nameKey ? { nameKey } : {}),
        icon: icon || "📅",
        annual: an,
      }));
      list.push({ id: `sea_${Date.now()}`, name, icon: "📅", annual });
      await updateSettings({ seasonalItems: list });
      await onRefresh();
      return;
    }

    const delSea = e.target.closest("[data-delsea]");
    if (delSea) {
      const idx = +delSea.dataset.delsea;
      const list = getSeasonalPresets(getLedger()).map(({ id, name: nm, nameKey, icon, annual }) => ({
        id,
        ...(nm ? { name: nm } : {}),
        ...(nameKey ? { nameKey } : {}),
        icon: icon || "📅",
        annual,
      }));
      list.splice(idx, 1);
      await updateSettings({ seasonalItems: list });
      await onRefresh();
      return;
    }

    const xg = e.target.closest("[data-xg]");
    if (xg) {
      if (!confirm(t("delG"))) return;
      await removeRecord("goal", xg.dataset.xg);
      await onRefresh();
      return;
    }

    const spendBtn = e.target.closest("[data-spendgoal]");
    if (spendBtn) {
      if (!confirm(t("goalSpendQ"))) return;
      spendBtn.disabled = true;
      try {
        await spendFromGoal(spendBtn.dataset.spendgoal, { opId: newOpId() });
        toast("✅");
        await onRefresh();
      } catch (err) {
        alert(err?.message || err?.code || t("errGeneric"));
      } finally {
        spendBtn.disabled = false;
      }
      return;
    }

    const dep = e.target.closest("[data-dep]");
    if (dep) {
      const id = dep.dataset.dep;
      const inp = $("g" + id);
      const v = +(inp?.value || 0);
      if (!(v > 0)) { inp?.focus(); toast(t("enter")); return; }
      dep.disabled = true;
      try {
        const res = await contributeToGoal(id, v, { date: todayStr(), opId: newOpId() });
        const p = goalProgress(res.goal);
        if (p.pct >= 100) celebrate("🎉 " + res.goal.name);
        else toast("✅");
        await onRefresh();
      } catch (err) {
        alert(err?.message || err?.code || t("errGeneric"));
      } finally {
        dep.disabled = false;
      }
    }
  });
}
