// FlousPay v13.0 — ui/accounts.js
// Horizontal account carousel with savings sub-types (emergency/seasonal/goal/general), net worth breakdown,
// quick transfer shortcut, modal reconciliation, and multi-currency rates.
import { ACCOUNT_TYPES, CURRENCIES, SAVINGS_KINDS } from "../constants.js";
import {
  accountsView, netWorth, addAccount, updateAccount, reconcileAccount, archiveAccount, setRates, r2, todayStr,
} from "../finance.js";
import { t, esc, fmt, accName } from "./i18n.js";
import { icon } from "./icons.js";
import { toast } from "./modals.js";

const $ = (id) => document.getElementById(id);

export function accountIcon(type) {
  return (ACCOUNT_TYPES.find((a) => a.id === type) || ACCOUNT_TYPES[0]).icon;
}

const SAV_KIND_BADGE = {
  emergency: "🛡️",
  seasonal: "🌙",
  goal: "🎯",
  general: "🐖",
};

function savKindLabel(kind) {
  if (!kind) return "";
  return `${SAV_KIND_BADGE[kind] || "🐖"} ${t("savKind_" + kind)}`;
}

export function renderAccountsStrip(container, L) {
  if (!container) return;
  const active = accountsView(L, { asOf: todayStr() }).filter((a) => !a.archived);
  const nw = netWorth(L);

  container.innerHTML = `
    <div class="row" style="border:0;padding:0 0 8px">
      <h2 style="margin:0">${esc(t("wH"))}</h2>
      ${active.length >= 2 ? `<button type="button" class="btn g" id="bQuickTransferSheet" style="display:inline-flex;align-items:center;gap:5px">${icon("transfer", "svg-ic", 15)}<span>${esc(t("quickTr"))}</span></button>` : ""}
    </div>
    <div class="acc-carousel">
      ${active.map((a) => `
        <div class="acc-card" data-accfilter="${esc(a.id)}" role="button" tabindex="0" style="border-inline-start-color:${esc(a.color || "#047857")}">
          <div class="row" style="border:0;padding:0">
            <span class="mu">${accountIcon(a.type)} ${esc(accName(a))}</span>
            <button type="button" class="btn d" data-reconcile="${esc(a.id)}" title="${esc(t("accReconcile"))}" aria-label="${esc(t("accReconcile"))}" style="padding:2px 4px;min-height:28px">${icon("scale", "svg-ic", 15)}</button>
          </div>
          <b class="nm" style="color:${a.balance < 0 ? "var(--er)" : "inherit"}">${esc(fmt(a.balance, a.currency))}</b>
          ${a.type === "savings" && a.savingsKind ? `<div class="mu" style="font-size:.7rem">${esc(savKindLabel(a.savingsKind))}</div>` : ""}
          ${a.currency !== L.main ? `<div class="mu nm">≈ ${esc(fmt(a.balanceMain, L.main))}</div>` : ""}
        </div>
      `).join("")}
      <button type="button" class="acc-card-add" id="bManageAccs">
        ${icon("plus", "svg-ic", 20)}
        <span>${esc(t("accAdd").replace(/^\+\s*/, ""))}</span>
      </button>
    </div>
    <div class="mu nm" style="font-size:.76rem">${esc(t("accAssets"))}: ${esc(fmt(nw.assets + nw.lent))} · ${esc(t("accLiabilities"))}: ${esc(fmt(nw.debts + nw.cardDebt))}</div>
  `;
}

export function wireAccountsHandlers({ getLedger, onRefresh }) {
  let reconcilingAccountId = null;

  $("wl")?.addEventListener("click", async (e) => {
    const recBtn = e.target.closest("[data-reconcile]");
    if (recBtn) {
      const id = recBtn.dataset.reconcile;
      const L = getLedger();
      const acc = L.accById.get(id);
      if (!acc) return;
      const cur = accountsView(L).find((a) => a.id === id)?.balance ?? 0;
      reconcilingAccountId = id;
      if ($("recAccTitle")) $("recAccTitle").textContent = `${t("accReconcile")} — ${accName(acc)} (${acc.currency})`;
      if ($("recBalIn")) $("recBalIn").value = String(cur);
      $("dReconcile")?.showModal();
      setTimeout(() => $("recBalIn")?.focus(), 80);
      return;
    }

    if (e.target.closest("#bQuickTransferSheet")) {
      window.dispatchEvent(new CustomEvent("flouspay:open-add-tx", { detail: { type: "transfer" } }));
      return;
    }

    if (e.target.closest("#bManageAccs")) {
      openAccountDialog(getLedger, onRefresh);
      return;
    }

    const accCard = e.target.closest("[data-accfilter]");
    if (accCard) {
      window.dispatchEvent(new CustomEvent("flouspay:open-tx-log", { detail: { account: accCard.dataset.accfilter } }));
    }
  });

  $("wl")?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest("[data-reconcile]")) return;
    const accCard = e.target.closest("[data-accfilter]");
    if (accCard) {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("flouspay:open-tx-log", { detail: { account: accCard.dataset.accfilter } }));
    }
  });

  $("recBalX")?.addEventListener("click", () => $("dReconcile")?.close());
  $("fReconcile")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!reconcilingAccountId) return;
    const val = Number($("recBalIn")?.value);
    if (!Number.isFinite(val)) return;
    const btn = e.target.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await reconcileAccount(reconcilingAccountId, val);
      $("dReconcile")?.close();
      toast("✅");
      await onRefresh();
    } catch (err) {
      alert(err?.message || t("errGeneric"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

function openAccountDialog(getLedger, onRefresh) {
  const d = $("dAcc");
  if (!d) return;
  const L = getLedger();
  const typeSel = $("accType");
  if (typeSel) {
    typeSel.innerHTML = ACCOUNT_TYPES.map(
      (a) => `<option value="${a.id}">${esc(t("acc_" + a.id))}</option>`
    ).join("");
  }
  const savKindSel = $("accSavKind");
  if (savKindSel) {
    savKindSel.innerHTML = SAVINGS_KINDS.map((k) => `<option value="${k}">${esc(savKindLabel(k))}</option>`).join("");
  }
  const syncSavKindVisibility = () => {
    if ($("accSavKindWrap")) $("accSavKindWrap").hidden = ($("accType")?.value || "bank") !== "savings";
  };
  syncSavKindVisibility();
  if (typeSel && !typeSel.dataset.savWired) {
    typeSel.dataset.savWired = "1";
    typeSel.addEventListener("change", syncSavKindVisibility);
  }

  const curSel = $("accCur");
  if (curSel) {
    const codes = [...new Set([L.main, ...CURRENCIES.map((c) => c.code)])];
    curSel.innerHTML = codes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
    curSel.value = L.main;
  }
  renderAccountListModal(L);
  d.showModal();

  const form = $("fAcc");
  if (form && !form.dataset.wired) {
    form.dataset.wired = "1";
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        const type = $("accType")?.value || "bank";
        await addAccount({
          name: $("accName")?.value.trim(),
          type,
          ...(type === "savings" ? { savingsKind: $("accSavKind")?.value || "general" } : {}),
          currency: $("accCur")?.value || "MAD",
          openingBalance: +($("accBal")?.value || 0),
        });
        form.reset();
        syncSavKindVisibility();
        await onRefresh();
        renderAccountListModal(getLedger());
      } catch (err) {
        alert(err?.message || t("errGeneric"));
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }
  [$("accClose"), $("accX")].forEach((btn) => {
    if (btn && !btn.dataset.wired) {
      btn.dataset.wired = "1";
      btn.addEventListener("click", () => d.close());
    }
  });
  const listEl = $("accList");
  if (listEl && !listEl.dataset.wired) {
    listEl.dataset.wired = "1";
    listEl.addEventListener("click", async (e) => {
      const kindBtn = e.target.closest("[data-setsavkind]");
      if (kindBtn) {
        await updateAccount(kindBtn.dataset.accid, { savingsKind: kindBtn.dataset.setsavkind });
        toast("✅");
        await onRefresh();
        renderAccountListModal(getLedger());
        return;
      }
      const arc = e.target.closest("[data-arcacc]");
      if (!arc) return;
      const id = arc.dataset.arcacc;
      const archived = arc.dataset.next === "1";
      await archiveAccount(id, archived);
      await onRefresh();
      renderAccountListModal(getLedger());
    });
  }
}

function renderAccountListModal(L) {
  const listEl = $("accList");
  if (!listEl) return;
  const views = accountsView(L);
  listEl.innerHTML = views.map((a) => `
    <div class="row" style="flex-wrap:wrap">
      <div>
        <b>${accountIcon(a.type)} ${esc(accName(a))}</b>
        ${a.type === "savings" ? `<span class="pill-badge">${esc(savKindLabel(a.savingsKind || "general"))}</span>` : ""}
        <div class="mu">${esc(a.currency)} · ${esc(fmt(a.balance, a.currency))}${a.archived ? ` (${esc(t("accArchivedBadge"))})` : ""}</div>
        ${a.type === "savings" && (!a.savingsKind || a.savingsKind === "general") ? `
          <div class="bar" style="margin:4px 0 0">
            <button type="button" class="btn g" data-accid="${esc(a.id)}" data-setsavkind="emergency" style="font-size:.72rem;padding:3px 7px">🛡️ ${esc(t("savKind_emergency"))}</button>
            <button type="button" class="btn g" data-accid="${esc(a.id)}" data-setsavkind="seasonal" style="font-size:.72rem;padding:3px 7px">🌙 ${esc(t("savKind_seasonal"))}</button>
          </div>
        ` : ""}
      </div>
      <button type="button" class="btn g" data-arcacc="${esc(a.id)}" data-next="${a.archived ? "0" : "1"}">${a.archived ? "↩️" : "🗄️"}</button>
    </div>
  `).join("");
}

export function renderRatesSettings(container, L) {
  if (!container) return;
  const foreign = CURRENCIES.filter((c) => c.code !== L.main);
  const updated = L.cfg?.ratesUpdatedAt
    ? `<div class="mu" style="margin-bottom:6px;font-size:.76rem">${esc(t("ratesUpdated"))} ${esc(new Date(L.cfg.ratesUpdatedAt).toLocaleString())}</div>`
    : "";
  container.innerHTML = `
    <div class="mu" style="margin-bottom:4px">${esc(t("ratesH"))} (${esc(L.main)})</div>
    ${updated}
    ${foreign.map((c) => {
      const rel = r2((L.rates[c.code] || c.rate) / (L.rates[L.main] || 1), 4);
      return `
        <div class="row">
          <span><b>${esc(c.code)}</b> (${esc(c.symbol)})</span>
          <input type="number" min="0.0001" step="0.0001" data-rate="${esc(c.code)}" value="${rel}" style="width:120px" dir="ltr">
        </div>
      `;
    }).join("")}
    <div class="bar" style="margin:8px 0 0">
      <button type="button" class="btn g" id="bSaveRates" style="flex:1">${esc(t("ratesSave"))}</button>
      <button type="button" class="btn" id="bFetchRates" style="flex:1">${esc(t("ratesLiveBtn"))}</button>
    </div>
  `;
}

export async function saveRatesFromInputs(L) {
  const mainBase = L.rates[L.main] || 1;
  const patch = {};
  document.querySelectorAll("[data-rate]").forEach((inp) => {
    const v = +inp.value;
    if (v > 0) patch[inp.dataset.rate] = v * mainBase;
  });
  await setRates(patch);
  toast("✅");
}

async function fetchJsonWithTimeout(url, ms = 5000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLiveRates(L) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error("OFFLINE");
  }
  let usdMap = null;
  try {
    const d1 = await fetchJsonWithTimeout("https://open.er-api.com/v6/latest/USD", 5000);
    if (d1 && d1.rates && typeof d1.rates === "object") usdMap = d1.rates;
  } catch {
    const d2 = await fetchJsonWithTimeout("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json", 5000);
    if (d2 && d2.usd && typeof d2.usd === "object") {
      usdMap = Object.fromEntries(Object.entries(d2.usd).map(([k, v]) => [k.toUpperCase(), v]));
    }
  }
  const mainCode = String(L.main || "MAD").toUpperCase();
  const mainPerUsd = +(usdMap && usdMap[mainCode]);
  if (!(mainPerUsd > 0)) throw new Error("UNSUPPORTED_MAIN");

  const mainBase = L.rates[L.main] || 1;
  const patch = {};
  let count = 0;
  for (const c of CURRENCIES) {
    if (c.code === mainCode) continue;
    const foreignPerUsd = +(usdMap && usdMap[c.code]);
    if (foreignPerUsd > 0) {
      const rel = r2(mainPerUsd / foreignPerUsd, 4);
      if (rel > 0) {
        patch[c.code] = rel * mainBase;
        const inp = document.querySelector(`[data-rate="${c.code}"]`);
        if (inp) inp.value = String(rel);
        count++;
      }
    }
  }
  if (!count) throw new Error("NO_RATES");
  await setRates(patch);
  toast(t("ratesLiveOk"));
}
