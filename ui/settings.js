// FlousPay v12.0 — ui/settings.js
// Dedicated 5-section Settings panels + Custom Split Organizer modal + Safe CSV Importer.
// Zero window.prompt(): all sensitive inputs use #dPrompt masked/text modal dialogs.
import {
  CURRENCIES, BUDGET_MODES, CAPS_EXCLUDED_CATEGORIES, DEFAULT_CATEGORIES, DEFAULT_ACCOUNT_IDS, HEALTH_LIMITS,
  ADVISOR_CONSTANTS, CITY_TIERS, HOUSING_TYPES, TRANSPORT_TYPES, INCOME_STABILITY_TYPES,
} from "../constants.js";
import {
  allCategories, accountsView, importCsvBatch, updateSettings, setCategoryCap, setBudgetMode,
  setRollover, assignEnvelopesBulk, autoSalaryCatchup, transactionsToCsv, resetAllLocalData,
  getHealthLimits, getLivingProfile, computeMinimumLivingStandard, auditLedger, loadLedger,
  monthIncome, todayStr, r2, isDate, normalizeText,
} from "../finance.js";
import { exportAll, importAll, createBackup, listBackups, listMigrationBackups, restoreBackup, kvGet, kvSet } from "../store.js";
import { isValidSecret, nd, verifyRecoveryKey } from "../crypto.js";
import {
  getSecurityPanelState, activateVaultLock, deactivateVaultLock, changeSecret,
  bioRegister, bioRemove, promptRecoverySetup, showLockScreen,
} from "../lock.js";
import {
  getAuthState, getSyncStatus, signIn, signOutUser, enableSync, joinDevice, disableSync,
  syncNow, startSync, confirmAccountSwitch, importLegacyV11, deleteCloudVault, getConflicts,
  SWITCH_ACCOUNT_CONFIRMATION, WIPE_CLOUD_CONFIRMATION,
} from "../sync.js";
import { t, catName, curLabel, esc, setLang, getLang, fmt, accName } from "./i18n.js";
import { guessCategory } from "../voice.js";
import { toast, downloadOrCopy } from "./modals.js";
import { renderRatesSettings, saveRatesFromInputs, fetchLiveRates } from "./accounts.js";
import { renderConflictsDialog, refreshConflictBadge } from "./conflicts.js";
import { downloadMonthlyReport, openReport } from "./report.js";

const $ = (id) => document.getElementById(id);

let customEditorOpen = false;
let envPanelOpen = false;
let csVals = [50, 25, 25];

function renderInlineCustomSplitUI(L) {
  const sum = csVals[0] + csVals[1] + csVals[2];
  [0, 1, 2].forEach((i) => {
    if ($(`csS${i}`)) $(`csS${i}`).value = csVals[i];
    const numEl = $(`csN${i}`);
    if (numEl && document.activeElement !== numEl) {
      numEl.value = csVals[i];
    }
    if ($(`csBar${i}`)) $(`csBar${i}`).style.width = `${Math.max(0, Math.min(100, csVals[i]))}%`;
  });
  if ($("budActiveSplitTxt")) $("budActiveSplitTxt").textContent = csVals.map((x) => `${x}%`).join(" / ");
  if ($("budCustomBadge")) $("budCustomBadge").textContent = csVals.join("/");
  if ($("csSum")) {
    $("csSum").textContent = `${sum}%`;
    $("csSum").style.color = sum === 100 ? "var(--ok)" : "var(--er)";
  }
  if ($("csSave")) $("csSave").disabled = sum !== 100;

  document.querySelectorAll("#csPresets [data-preset]").forEach((btn) => {
    const p = btn.dataset.preset.split(",").map(Number);
    btn.classList.toggle("on", p[0] === csVals[0] && p[1] === csVals[1] && p[2] === csVals[2]);
  });

  const liveBox = $("csLiveBox");
  if (liveBox && L) {
    const curMon = todayStr().slice(0, 7);
    const inc = monthIncome(L, curMon);
    if (!(inc > 0)) {
      liveBox.innerHTML = `<div class="mu">${esc(t("customSplitNoInc"))}</div>`;
    } else {
      const labels = [t("r1"), t("r2"), t("r3")];
      liveBox.innerHTML = labels.map((lbl, i) => `
        <div class="row" style="padding:4px 0">
          <span>${esc(lbl)} (${csVals[i]}%)</span>
          <b class="nm">${esc(fmt((inc * csVals[i]) / 100, L.main))}</b>
        </div>
      `).join("");
    }
  }
}

function syncBudgetSplitPanel(L) {
  const st = L.settings || {};
  const sp = (st.split && st.split.length === 3) ? st.split : [50, 20, 30];
  const isEnv = L.cfg?.mode === BUDGET_MODES.envelope;
  const isSmart60 = !isEnv && sp[0] === 50 && sp[1] === 20 && sp[2] === 30;
  const isCustomSplit = !isEnv && !isSmart60;
  const showCustom = customEditorOpen;
  const showEnv = isEnv && envPanelOpen && !showCustom;

  if ($("bModeSmart60")) $("bModeSmart60").classList.toggle("on", !showCustom && isSmart60);
  if ($("bModeCustomSplit")) $("bModeCustomSplit").classList.toggle("on", showCustom || isCustomSplit);
  if ($("bModeEnv")) $("bModeEnv").classList.toggle("on", !showCustom && isEnv);

  if ($("budSmartSummaryBox")) $("budSmartSummaryBox").hidden = showCustom || isEnv;
  if ($("budSmartSplitTxt")) $("budSmartSplitTxt").textContent = sp.map((x) => `${x}%`).join(" / ");
  [0, 1, 2].forEach((i) => {
    if ($(`budSmartBar${i}`)) $(`budSmartBar${i}`).style.width = `${Math.max(0, Math.min(100, sp[i]))}%`;
  });

  if ($("budCustomPanel")) $("budCustomPanel").hidden = !showCustom;
  if ($("budEnvOptionsBox")) $("budEnvOptionsBox").hidden = !showEnv;
  if ($("envRollover")) $("envRollover").checked = L.cfg?.rollover !== false;

  if (!customEditorOpen) {
    csVals = isCustomSplit
      ? sp.map((x) => Math.max(0, Math.min(100, Math.round(+x || 0))))
      : [50, 25, 25];
  }
  if ($("budCustomBadge")) {
    $("budCustomBadge").textContent = showCustom ? csVals.join("/") : (isCustomSplit ? sp.join("/") : "50/25/25");
  }
  if (showCustom) {
    renderInlineCustomSplitUI(L);
  }
}

function openModalPrompt({ title = "", message = "", masked = false, dir = "", placeholder = "" } = {}) {
  return new Promise((resolve) => {
    const dlg = $("dPrompt");
    const form = $("fPrompt");
    const inp = $("prIn");
    const cancelBtn = $("prX");
    if (!dlg || !form || !inp || !cancelBtn) {
      resolve(null);
      return;
    }

    if ($("prTitle")) $("prTitle").textContent = title;
    if ($("prMsg")) $("prMsg").textContent = message;
    inp.type = masked ? "password" : "text";
    inp.dir = dir || (masked ? "" : "auto");
    inp.placeholder = placeholder || "";
    inp.value = "";

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      form.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancel);
      dlg.removeEventListener("close", onClose);
      if (dlg.open) dlg.close();
      resolve(val);
    };
    const onSubmit = (e) => {
      e.preventDefault();
      finish(inp.value);
    };
    const onCancel = () => finish(null);
    const onClose = () => finish(null);

    form.addEventListener("submit", onSubmit);
    cancelBtn.addEventListener("click", onCancel);
    dlg.addEventListener("close", onClose);
    dlg.showModal();
    setTimeout(() => inp.focus(), 60);
  });
}

export async function renderSettingsTab(L) {
  const st = L.settings;
  const codes = CURRENCIES.map((c) => c.code);

  // Appearance & Language controls
  const ui = (await kvGet("ui", {})) || {};
  if ($("setLangSel")) $("setLangSel").value = getLang();
  const themeSel = $("setThemeSel");
  if (themeSel) {
    themeSel.innerHTML = [
      { v: "auto", k: "themeAuto" },
      { v: "light", k: "mThemeLight" },
      { v: "dark", k: "mThemeDark" },
    ].map((o) => `<option value="${o.v}">${esc(t(o.k))}</option>`).join("");
    themeSel.value = ui.theme || "auto";
  }
  const expSel = $("setExpModeSel");
  if (expSel) {
    expSel.innerHTML = [
      { v: "pro", k: "expModePro" },
      { v: "simple", k: "expModeSimple" },
    ].map((o) => `<option value="${o.v}">${esc(t(o.k))}</option>`).join("");
    expSel.value = ui.simpleMode ? "simple" : "pro";
    if ($("expModeHint")) {
      $("expModeHint").textContent = t(ui.simpleMode ? "expModeSimpleDesc" : "expModeProDesc");
    }
  }

  // Main currency selector
  if ($("sCur")) {
    $("sCur").innerHTML = codes.map((c) => `<option value="${c}">${c}</option>`).join("") + `<option value="custom">${esc(t("sCurO"))}</option>`;
    const known = codes.includes(st.cur);
    $("sCur").value = known ? st.cur : "custom";
    if ($("sCurX")) $("sCurX").value = known ? "" : st.cur;
  }

  // Exchange rates
  renderRatesSettings($("ratesBox"), L);

  // Unified 3-choice Budget Division (Smart 60/20/20 | Custom Split | Envelopes)
  syncBudgetSplitPanel(L);

  // Salary day + Auto-record monthly salary
  if ($("sPd")) {
    if (!$("sPd").options.length) {
      $("sPd").innerHTML = Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
    }
    $("sPd").value = String(st.pd || 1);
  }
  const autoSalAcc = $("autoSalAcc");
  const activeAccs = accountsView(L).filter((a) => !a.archived);
  if (autoSalAcc) {
    autoSalAcc.innerHTML = activeAccs.map((a) => `<option value="${esc(a.id)}">${esc(accName(a))} (${esc(a.currency)})</option>`).join("");
    const fallbackAcc = activeAccs.some((a) => a.id === DEFAULT_ACCOUNT_IDS.bank)
      ? DEFAULT_ACCOUNT_IDS.bank
      : (activeAccs[0]?.id || "");
    autoSalAcc.value = st.autoSalaryAcc && activeAccs.some((a) => a.id === st.autoSalaryAcc)
      ? st.autoSalaryAcc
      : fallbackAcc;
  }
  if ($("autoSalOn")) $("autoSalOn").checked = !!st.autoSalary;
  if ($("autoSalAmt") && document.activeElement !== $("autoSalAmt")) {
    $("autoSalAmt").value = st.autoSalaryAmt > 0 ? st.autoSalaryAmt : "";
  }
  if ($("autoSalBox")) $("autoSalBox").hidden = !st.autoSalary;

  if ($("paySelfPct") && document.activeElement !== $("paySelfPct")) {
    $("paySelfPct").value = String(st.paySelfPct ?? ADVISOR_CONSTANTS.defaultPaySelfPct);
  }

  // Living Profile & Minimum Living Standard
  const lpBox = $("livingProfileBox");
  if (lpBox) {
    const lp = getLivingProfile(L);
    const living = computeMinimumLivingStandard(L, { cycleDays: 30 });
    const cityOpts = [
      { v: "major", k: "lpCityMajor" },
      { v: "medium", k: "lpCityMedium" },
      { v: "small", k: "lpCitySmall" },
    ];
    const houseOpts = [
      { v: "rent", k: "lpHouseRent" },
      { v: "own", k: "lpHouseOwn" },
      { v: "family", k: "lpHouseFamily" },
    ];
    const transOpts = [
      { v: "public", k: "lpTransPublic" },
      { v: "car", k: "lpTransCar" },
      { v: "walk", k: "lpTransWalk" },
    ];
    const stabOpts = [
      { v: "stable", k: "lpStable" },
      { v: "irregular", k: "lpIrregular" },
    ];
    lpBox.innerHTML = `
      <div class="row" style="border:0;padding:0 0 4px">
        <div>
          <h3 style="margin:0">${esc(t("lpTitle"))}</h3>
          <div class="mu" style="font-size:.76rem">${esc(t("lpSub"))}</div>
        </div>
        ${living.isCustom ? `<button type="button" class="btn g" id="bResetLivingCustom" style="font-size:.74rem;padding:4px 8px">${esc(t("lpResetCustom"))}</button>` : ""}
      </div>
      <div class="living-grid">
        <div>
          <label for="lpCity">${esc(t("lpCity"))}</label>
          <select id="lpCity">${cityOpts.map((o) => `<option value="${o.v}"${lp.cityTier === o.v ? " selected" : ""}>${esc(t(o.k))}</option>`).join("")}</select>
        </div>
        <div>
          <label for="lpHouse">${esc(t("lpHousing"))}</label>
          <select id="lpHouse">${houseOpts.map((o) => `<option value="${o.v}"${lp.housingType === o.v ? " selected" : ""}>${esc(t(o.k))}</option>`).join("")}</select>
        </div>
        <div>
          <label for="lpTrans">${esc(t("lpTransport"))}</label>
          <select id="lpTrans">${transOpts.map((o) => `<option value="${o.v}"${lp.transportType === o.v ? " selected" : ""}>${esc(t(o.k))}</option>`).join("")}</select>
        </div>
        <div>
          <label for="lpStability">${esc(t("lpStability"))}</label>
          <select id="lpStability">${stabOpts.map((o) => `<option value="${o.v}"${lp.incomeStability === o.v ? " selected" : ""}>${esc(t(o.k))}</option>`).join("")}</select>
        </div>
        <div>
          <label for="lpAdults">${esc(t("lpAdults"))}</label>
          <input id="lpAdults" type="number" min="1" max="20" step="1" inputmode="numeric" value="${lp.adults}">
        </div>
        <div>
          <label for="lpChildren">${esc(t("lpChildren"))}</label>
          <input id="lpChildren" type="number" min="0" max="20" step="1" inputmode="numeric" value="${lp.children}">
        </div>
      </div>
      ${lp.incomeStability === "irregular" ? `
        <div style="margin-top:6px">
          <label for="lpWeakFallback">${esc(t("lpWeakFallback"))} (${esc(curLabel(L.main))})</label>
          <input id="lpWeakFallback" type="number" min="0" step="10" inputmode="decimal" value="${lp.weakestIncomeFallback > 0 ? lp.weakestIncomeFallback : ""}" placeholder="0">
        </div>
      ` : ""}
      <label class="sw" style="margin-top:8px"><input type="checkbox" id="lpRamadan"${lp.ramadanBoost ? " checked" : ""}> <span>${esc(t("lpRamadan"))}</span></label>
      <div class="living-grid" style="margin-top:6px">
        <div>
          <label for="lpCustFood">${esc(t("lpCustomFood"))}</label>
          <input id="lpCustFood" type="number" min="0" step="1" inputmode="decimal" value="${lp.customDailyFood != null ? lp.customDailyFood : ""}" placeholder="${esc(t("lpAutoHint"))} (${living.foodDaily})">
        </div>
        <div>
          <label for="lpCustTrans">${esc(t("lpCustomTrans"))}</label>
          <input id="lpCustTrans" type="number" min="0" step="1" inputmode="decimal" value="${lp.customDailyTransport != null ? lp.customDailyTransport : ""}" placeholder="${esc(t("lpAutoHint"))} (${living.transportDaily})">
        </div>
        <div>
          <label for="lpCustHealth">${esc(t("lpCustomHealth"))}</label>
          <input id="lpCustHealth" type="number" min="0" step="1" inputmode="decimal" value="${lp.customDailyHealth != null ? lp.customDailyHealth : ""}" placeholder="${esc(t("lpAutoHint"))} (${living.healthDaily})">
        </div>
      </div>
      <div class="living-preview-bar nm">
        <span>${esc(t("lpPreview"))}</span>
        <b>${esc(fmt(living.dailyFloor))}/${esc(t("days"))} · ${esc(fmt(living.monthlyFloor))}/${esc(t("month"))}</b>
      </div>
      <button type="button" class="btn g" id="bSaveLiving" style="width:100%;margin-top:8px">${esc(t("lpSaveBtn"))}</button>
    `;
  }

  // Unified Ch. 7 Editable Health Limits
  const hlBox = $("healthLimitsBox");
  if (hlBox) {
    const curHl = getHealthLimits(L);
    const fields = [
      { k: "needsGood", lbl: "hlNeedsGood" },
      { k: "needsWarn", lbl: "hlNeedsWarn" },
      { k: "wantsGood", lbl: "hlWantsGood" },
      { k: "wantsWarn", lbl: "hlWantsWarn" },
      { k: "savingsGood", lbl: "hlSavingsGood" },
      { k: "commitGood", lbl: "hlCommitGood" },
      { k: "commitWarn", lbl: "hlCommitWarn" },
      { k: "debtDtiGood", lbl: "hlDebtDtiGood" },
      { k: "debtDtiWarn", lbl: "hlDebtDtiWarn" },
      { k: "earlyCycleDays", lbl: "hlEarlyDays" },
    ];
    hlBox.innerHTML = `
      <div class="row" style="border:0;padding:0 0 6px">
        <h3 style="margin:0">${esc(t("healthLimitsH"))}</h3>
        <button type="button" class="btn g" id="bResetHealthLimits" style="font-size:.74rem;padding:4px 8px">${esc(t("healthLimitsReset"))}</button>
      </div>
      <div class="health-limits-grid">
        ${fields.map((f) => `
          <div class="row" style="padding:4px 0">
            <span class="mu">${esc(t(f.lbl))}</span>
            <input type="number" min="1" max="100" step="1" data-hlimit="${f.k}" value="${curHl[f.k]}" style="width:74px" inputmode="numeric">
          </div>
        `).join("")}
      </div>
    `;
  }

  // Category caps
  const capL = $("capL");
  if (capL) {
    const capCats = allCategories(L).filter((c) => !CAPS_EXCLUDED_CATEGORIES.includes(c.key));
    const caps = st.caps || {};
    capL.innerHTML = capCats.map((c) => `
      <div class="row">
        <span>${esc(catName(c.key))}</span>
        <span class="mi" style="margin:0">
          <input type="number" min="0" step="1" inputmode="decimal" data-cap="${esc(c.key)}" value="${caps[c.key] > 0 ? caps[c.key] : ""}" placeholder="0" style="width:100px">
          <span class="mu">${esc(curLabel(L.main))}</span>
        </span>
      </div>
    `).join("");
  }

  // Security & Cloud panels
  if ($("cldReportMon") && !$("cldReportMon").value) {
    $("cldReportMon").value = todayStr().slice(0, 7);
  }
  await renderSecurityPanel();
  await renderCloudPanel();
  await renderStorageStatus();
  await renderBackupsList();
}

async function renderSecurityPanel() {
  const sec = await getSecurityPanelState();
  if ($("pinS")) $("pinS").textContent = sec.lockedOn ? t("pinIs") : "";
  if ($("pCurW")) $("pCurW").hidden = !sec.lockedOn;
  if ($("pOn")) $("pOn").hidden = sec.lockedOn;
  if ($("pChg")) $("pChg").hidden = !sec.lockedOn;
  if ($("pOff")) $("pOff").hidden = !sec.lockedOn;
  if ($("recActions")) $("recActions").hidden = !sec.lockedOn;
  if ($("recVerifyBadge")) {
    $("recVerifyBadge").textContent = sec.recVerified ? t("recVerified") : (sec.recHas ? "⚠️" : "");
  }
  if ($("bioW")) $("bioW").hidden = !(sec.lockedOn && sec.bioSup);
  if ($("bioCk")) $("bioCk").checked = !!sec.bioSt.registered;
  const badge = $("bioModeBadge");
  if (badge) {
    if (sec.lockedOn && sec.bioSup && sec.bioSt?.registered) {
      badge.hidden = false;
      badge.textContent = sec.bioSt.mode === "prf" ? t("bioModePrf") : t("bioModeGate");
    } else {
      badge.hidden = true;
    }
  }
}

export async function renderCloudPanel() {
  const box = $("clB");
  if (!box) return;
  const [auth, sync, openConfs] = await Promise.all([
    getAuthState().catch(() => ({ user: null, status: "idle" })),
    getSyncStatus().catch(() => ({ syncEnabled: false })),
    getConflicts({ status: "open" }).catch(() => []),
  ]);

  const mismatch = !!(auth.user && auth.bound && auth.bound.uid !== auth.user.uid);

  let html = "";
  if (!auth.user) {
    html += `<button type="button" class="btn" data-cl="in" style="width:100%">${esc(t("cl_in"))}</button>`;
  } else {
    html += `
      <div class="row" style="border:0;padding:0 0 8px;justify-content:flex-start;gap:10px">
        <div style="min-width:0">
          <b>${esc(auth.user.displayName || "Google Account")}</b>
          <div class="mu" dir="ltr" style="word-break:break-all">${esc(auth.user.email || auth.user.uid)}</div>
        </div>
      </div>
    `;
    if (mismatch) {
      html += `
        <div class="al late">
          ${esc(t("cl_mismatch"))}
          <div class="mi"><button type="button" class="btn" data-cl="switch">${esc(t("cl_switchConfirm"))}</button></div>
        </div>
      `;
    } else if (!sync.syncEnabled) {
      html += `
        <div class="bar" style="margin:0 0 8px">
          <button type="button" class="btn" data-cl="enable">${esc(t("cl_enableSync"))}</button>
          <button type="button" class="btn g" data-cl="join">${esc(t("cl_joinDevice"))}</button>
        </div>
      `;
    } else {
      html += `
        <div class="bar" style="margin:0 0 8px">
          <button type="button" class="btn" data-cl="now">${esc(t("cl_now"))}</button>
          <button type="button" class="btn g" data-cl="disable">${esc(t("cl_disableSync"))}</button>
          <button type="button" class="btn g" id="bOpenConflicts" data-cl="conflicts">${esc(t("confH"))} (${openConfs.length})</button>
        </div>
      `;
    }
    html += `
      <div class="bar" style="margin:0">
        <button type="button" class="btn g" data-cl="legacy">${esc(t("cl_importLegacy"))}</button>
        <button type="button" class="btn g" data-cl="out">${esc(t("cl_out"))}</button>
        <button type="button" class="btn d" data-cl="wipe">${esc(t("cl_deleteVault"))}</button>
      </div>
    `;
  }
  box.innerHTML = html;
}

async function renderStorageStatus() {
  const box = $("storageStatusBox");
  if (!box) return;
  const [persisted, sync] = await Promise.all([
    typeof navigator !== "undefined" && navigator.storage?.persisted ? navigator.storage.persisted().catch(() => false) : false,
    getSyncStatus().catch(() => ({ syncEnabled: false })),
  ]);
  box.innerHTML = `
    <div class="storage-box">
      <div class="row" style="border:0;padding:0">
        <b>${esc(t("storH"))}</b>
        <span class="storage-pill">${esc(t(persisted ? "storPersistOk" : "storPersistStd"))}</span>
      </div>
      ${!sync.syncEnabled ? `<div class="mu" style="margin-top:4px;font-size:.78rem">${esc(t("storCloudOff"))}</div>` : ""}
    </div>
  `;
}

async function renderBackupsList() {
  const el = $("bkList");
  const [list, migList] = await Promise.all([listBackups(), listMigrationBackups().catch(() => [])]);
  const merged = [...list];
  for (const m of migList) {
    if (!merged.some((x) => x.id === m.id)) merged.push(m);
  }
  merged.sort((a, b) => (+b.createdAt || 0) - (+a.createdAt || 0));
  if ($("bkCountBadge")) $("bkCountBadge").textContent = String(merged.length);
  if (!el) return;
  el.innerHTML = merged.slice(0, 8).map((b) => `
    <div class="row">
      <div>
        <b>${esc(b.reason || b.kind)}</b>${String(b.kind || "").startsWith("migration") ? ` <span class="pill-badge">${esc(t("bkMigTag"))}</span>` : ""}
        <div class="mu">${esc(new Date(b.createdAt).toLocaleString())} · ${(b.bytes / 1024).toFixed(1)} KB</div>
      </div>
      ${b.kind !== "legacy" ? `<button type="button" class="btn g" data-bkid="${b.id}">${esc(t("bkRestore"))}</button>` : ""}
    </div>
  `).join("") || `<span class="mu">${esc(t("none"))}</span>`;
}

export function wireSettingsHandlers({ getLedger, getMonth, onRefresh, afterDataReset }) {
  // App language & theme inside Settings
  $("setLangSel")?.addEventListener("change", async (e) => {
    await setLang(e.target.value);
    await onRefresh();
  });
  $("setThemeSel")?.addEventListener("change", async (e) => {
    const val = e.target.value;
    const prev = (await kvGet("ui", {})) || {};
    const next = { ...prev };
    if (val === "auto") delete next.theme;
    else next.theme = val;
    await kvSet("ui", next);
    window.dispatchEvent(new CustomEvent("flouspay:ui-pref", { detail: next }));
  });
  $("setExpModeSel")?.addEventListener("change", async (e) => {
    const simple = e.target.value === "simple";
    const prev = (await kvGet("ui", {})) || {};
    const next = { ...prev, simpleMode: simple };
    await kvSet("ui", next);
    if ($("expModeHint")) {
      $("expModeHint").textContent = t(simple ? "expModeSimpleDesc" : "expModeProDesc");
    }
    window.dispatchEvent(new CustomEvent("flouspay:ui-pref", { detail: next }));
    toast(t(simple ? "expModeSimple" : "expModePro"));
  });

  $("sCur")?.addEventListener("change", async (e) => {
    if (e.target.value !== "custom") {
      await updateSettings({ cur: e.target.value });
      await onRefresh();
    } else $("sCurX")?.focus();
  });
  $("sCurX")?.addEventListener("change", async (e) => {
    const v = e.target.value.trim().slice(0, 6);
    if (!v) return;
    await updateSettings({ cur: v });
    await onRefresh();
  });

  $("ratesBox")?.addEventListener("click", async (e) => {
    const saveBtn = e.target.closest("#bSaveRates");
    if (saveBtn) {
      await saveRatesFromInputs(getLedger());
      await onRefresh();
      return;
    }
    const fetchBtn = e.target.closest("#bFetchRates");
    if (fetchBtn) {
      fetchBtn.disabled = true;
      try {
        await fetchLiveRates(getLedger());
        await onRefresh();
      } catch {
        toast(t("ratesLiveErr"));
      } finally {
        fetchBtn.disabled = false;
      }
    }
  });

  // Unified 3-choice Budget Division & Inline Custom Split Organizer
  const setCustomSplitIndex = (idx, rawVal, keepActiveInput = false) => {
    const val = Math.max(0, Math.min(100, Math.round(+rawVal || 0)));
    const autoBal = $("csAutoBal")?.checked !== false;
    csVals[idx] = val;
    if (autoBal) {
      const rem = 100 - val;
      const others = [0, 1, 2].filter((i) => i !== idx);
      const oSum = csVals[others[0]] + csVals[others[1]];
      if (oSum <= 0) {
        const first = Math.floor(rem / 2);
        csVals[others[0]] = first;
        csVals[others[1]] = rem - first;
      } else {
        const first = Math.round((csVals[others[0]] / oSum) * rem);
        csVals[others[0]] = Math.max(0, Math.min(rem, first));
        csVals[others[1]] = rem - csVals[others[0]];
      }
    }
    renderInlineCustomSplitUI(getLedger());
    if (!keepActiveInput && $(`csN${idx}`)) {
      $(`csN${idx}`).value = csVals[idx];
    }
  };

  const openInlineCustomSplit = () => {
    const L = getLedger();
    if (customEditorOpen) {
      customEditorOpen = false;
      syncBudgetSplitPanel(L);
      return;
    }
    const cur = (L?.settings?.split && L.settings.split.length === 3) ? L.settings.split : [50, 20, 30];
    const isEnv = L?.cfg?.mode === BUDGET_MODES.envelope;
    const isDefault = isEnv || (cur[0] === 50 && cur[1] === 20 && cur[2] === 30);
    csVals = isDefault ? [50, 25, 25] : cur.map((x) => Math.max(0, Math.min(100, Math.round(+x || 0))));
    envPanelOpen = false;
    customEditorOpen = true;
    syncBudgetSplitPanel(L);
    $("budCustomPanel")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  };

  $("bModeSmart60")?.addEventListener("click", async () => {
    customEditorOpen = false;
    envPanelOpen = false;
    await setBudgetMode(BUDGET_MODES.split);
    await updateSettings({ split: [50, 20, 30] });
    toast(t("budSmartSetOk"));
    await onRefresh();
  });

  $("bModeCustomSplit")?.addEventListener("click", openInlineCustomSplit);

  $("bModeEnv")?.addEventListener("click", async () => {
    const L = getLedger();
    customEditorOpen = false;
    if (L?.cfg?.mode !== BUDGET_MODES.envelope) {
      envPanelOpen = true;
      await setBudgetMode(BUDGET_MODES.envelope);
      toast(t("budEnvSetOk"));
      await onRefresh();
      $("budEnvOptionsBox")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      return;
    }
    envPanelOpen = !envPanelOpen;
    syncBudgetSplitPanel(L);
    if (envPanelOpen) {
      $("budEnvOptionsBox")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  });

  const closeBudEnvPanel = () => {
    envPanelOpen = false;
    syncBudgetSplitPanel(getLedger());
  };
  $("budEnvX")?.addEventListener("click", closeBudEnvPanel);
  $("budEnvDone")?.addEventListener("click", async () => {
    const btn = $("budEnvDone");
    const inputs = document.querySelectorAll("#ruleEnvHost input[data-envcat]");
    const entries = {};
    inputs.forEach((inp) => {
      const cat = inp.dataset.envcat;
      if (!cat) return;
      const val = +(inp.value || 0);
      const def = +(inp.defaultValue || 0);
      if (Number.isFinite(val) && val >= 0 && val !== def) {
        entries[cat] = val;
      }
    });
    if (Object.keys(entries).length) {
      if (btn) btn.disabled = true;
      try {
        const mon = typeof getMonth === "function" ? getMonth() : todayStr().slice(0, 7);
        await assignEnvelopesBulk(mon, entries);
        closeBudEnvPanel();
        toast("✅");
        await onRefresh();
      } catch (err) {
        alert(err?.message || t("errGeneric"));
      } finally {
        if (btn) btn.disabled = false;
      }
      return;
    }
    closeBudEnvPanel();
  });

  window.addEventListener("flouspay:settings-reset", () => {
    if (!customEditorOpen && !envPanelOpen) return;
    customEditorOpen = false;
    envPanelOpen = false;
    const L = getLedger();
    if (L) syncBudgetSplitPanel(L);
  });

  $("envRollover")?.addEventListener("change", async (e) => {
    await setRollover(e.target.checked);
    await onRefresh();
  });

  [0, 1, 2].forEach((i) => {
    $(`csS${i}`)?.addEventListener("input", (e) => setCustomSplitIndex(i, e.target.value, false));
    $(`csN${i}`)?.addEventListener("input", (e) => setCustomSplitIndex(i, e.target.value, true));
    $(`csN${i}`)?.addEventListener("change", (e) => {
      setCustomSplitIndex(i, e.target.value, false);
      if ($(`csN${i}`)) $(`csN${i}`).value = csVals[i];
    });
  });

  $("csPresets")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-preset]");
    if (!btn) return;
    const p = btn.dataset.preset.split(",").map(Number);
    if (p.length === 3 && p.reduce((a, b) => a + b, 0) === 100) {
      csVals = p;
      [0, 1, 2].forEach((i) => { if ($(`csN${i}`)) $(`csN${i}`).value = csVals[i]; });
      renderInlineCustomSplitUI(getLedger());
    }
  });

  $("csAutoBal")?.addEventListener("change", () => {
    renderInlineCustomSplitUI(getLedger());
  });

  const closeCustomSplitPanel = () => {
    customEditorOpen = false;
    syncBudgetSplitPanel(getLedger());
  };
  $("csCancel")?.addEventListener("click", closeCustomSplitPanel);
  $("csX")?.addEventListener("click", closeCustomSplitPanel);

  $("csSave")?.addEventListener("click", async () => {
    if (csVals.reduce((a, b) => a + b, 0) !== 100) { alert(t("spErr")); return; }
    const saved = [...csVals];
    customEditorOpen = false;
    envPanelOpen = false;
    await setBudgetMode(BUDGET_MODES.split);
    await updateSettings({ split: saved });
    toast(t("spOk"));
    await onRefresh();
  });

  $("sPd")?.addEventListener("change", async (e) => {
    await updateSettings({ pd: +e.target.value || 1 });
    await onRefresh();
  });

  $("autoSalOn")?.addEventListener("change", async (e) => {
    const on = e.target.checked;
    if ($("autoSalBox")) $("autoSalBox").hidden = !on;
    if (!on) {
      await updateSettings({ autoSalary: false });
      await onRefresh();
    } else if ($("autoSalAmt")) {
      if (!+$("autoSalAmt").value) {
        const L = getLedger();
        const mon = typeof getMonth === "function" ? getMonth() : todayStr().slice(0, 7);
        const curInc = L ? monthIncome(L, mon) : 0;
        if (curInc > 0) $("autoSalAmt").value = curInc;
      }
      $("autoSalAmt").focus();
    }
  });

  $("bSaveAutoSal")?.addEventListener("click", async () => {
    const on = !!$("autoSalOn")?.checked;
    const amt = Math.max(0, r2(+($("autoSalAmt")?.value || 0)));
    if (on && !(amt > 0)) {
      $("autoSalAmt")?.focus();
      return;
    }
    const acc = $("autoSalAcc")?.value || undefined;
    const btn = $("bSaveAutoSal");
    if (btn) btn.disabled = true;
    try {
      await updateSettings({ autoSalary: on, autoSalaryAmt: amt, ...(acc ? { autoSalaryAcc: acc } : {}) });
      if (on && amt > 0) {
        await autoSalaryCatchup({
          note: t("autoSalTxNote"),
          forceCurrentCycle: true,
          updateExistingCurrent: true,
        });
      }
      toast(t("autoSalSaved"));
      await onRefresh();
    } catch (err) {
      alert(err?.message || t("errGeneric"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("paySelfPct")?.addEventListener("change", async (e) => {
    const val = Math.min(50, Math.max(0, Math.round(+e.target.value || 0)));
    e.target.value = String(val);
    await updateSettings({ paySelfPct: val });
    toast("✅");
    await onRefresh();
  });

  const readLivingProfileInputs = (curLp) => {
    const cf = $("lpCustFood")?.value?.trim() ?? "";
    const ct = $("lpCustTrans")?.value?.trim() ?? "";
    const ch = $("lpCustHealth")?.value?.trim() ?? "";
    return {
      ...curLp,
      cityTier: $("lpCity")?.value || curLp.cityTier,
      housingType: $("lpHouse")?.value || curLp.housingType,
      transportType: $("lpTrans")?.value || curLp.transportType,
      incomeStability: $("lpStability")?.value || curLp.incomeStability,
      adults: Math.max(1, Math.min(20, Math.round(+($("lpAdults")?.value || curLp.adults)))),
      children: Math.max(0, Math.min(20, Math.round(+($("lpChildren")?.value ?? curLp.children)))),
      weakestIncomeFallback: $("lpWeakFallback") ? Math.max(0, r2(+($("lpWeakFallback").value || 0))) : (curLp.weakestIncomeFallback || 0),
      ramadanBoost: !!$("lpRamadan")?.checked,
      customDailyFood: cf === "" ? null : Math.max(0, r2(+cf || 0)),
      customDailyTransport: ct === "" ? null : Math.max(0, r2(+ct || 0)),
      customDailyHealth: ch === "" ? null : Math.max(0, r2(+ch || 0)),
      configured: true,
    };
  };

  $("livingProfileBox")?.addEventListener("change", async (e) => {
    const id = e.target?.id;
    if (!id) return;
    if (id === "lpStability" || id === "lpCity" || id === "lpHouse" || id === "lpTrans" || id === "lpRamadan") {
      const L = getLedger();
      const nextLp = readLivingProfileInputs(getLivingProfile(L));
      await updateSettings({ livingProfile: nextLp });
      await onRefresh();
    }
  });

  $("livingProfileBox")?.addEventListener("click", async (e) => {
    if (e.target.closest("#bResetLivingCustom")) {
      const L = getLedger();
      const curLp = getLivingProfile(L);
      await updateSettings({
        livingProfile: {
          ...curLp,
          customDailyFood: null,
          customDailyTransport: null,
          customDailyHealth: null,
          configured: true,
        },
      });
      toast(t("lpSaved"));
      await onRefresh();
      return;
    }
    if (e.target.closest("#bSaveLiving")) {
      const L = getLedger();
      const nextLp = readLivingProfileInputs(getLivingProfile(L));
      await updateSettings({ livingProfile: nextLp });
      toast(t("lpSaved"));
      await onRefresh();
    }
  });

  $("healthLimitsBox")?.addEventListener("change", async (e) => {
    const k = e.target?.dataset?.hlimit;
    if (!k) return;
    const val = Math.min(100, Math.max(1, Math.round(+e.target.value || HEALTH_LIMITS[k] || 1)));
    e.target.value = String(val);
    const cur = getLedger()?.settings?.healthLimits || {};
    await updateSettings({ healthLimits: { ...cur, [k]: val } });
    toast("✅");
    await onRefresh();
  });

  $("healthLimitsBox")?.addEventListener("click", async (e) => {
    if (!e.target.closest("#bResetHealthLimits")) return;
    await updateSettings({ healthLimits: null });
    toast("✅");
    await onRefresh();
  });

  const renderAuditResult = (L) => {
    const out = $("auditResultBox");
    if (!L) return { ok: true, issues: [] };
    const res = auditLedger(L, { now: todayStr() });
    if (out) {
      out.hidden = false;
      out.innerHTML = res.ok
        ? `<span style="color:var(--ok);font-weight:700">✅ ${esc(t("auditOk"))}</span>`
        : `<span style="color:var(--er);font-weight:700">⚠️ ${esc(t("auditFail").replace("#", String(res.issues.length)))}</span><div style="margin-top:4px">${res.issues.map((iss) => `<div>• ${esc(iss.code)}${iss.month ? ` (${esc(iss.month)})` : ""}${iss.name ? ` — ${esc(iss.name)}` : ""}</div>`).join("")}</div>`;
    }
    return res;
  };

  const runPostImportAudit = async () => {
    try {
      const latest = await loadLedger();
      const res = renderAuditResult(latest);
      if (res && !res.ok) {
        toast(t("importAuditWarn").replace("#", String(res.issues.length)));
      }
      return res;
    } catch {
      return null;
    }
  };

  $("bAuditLedger")?.addEventListener("click", () => {
    const out = $("auditResultBox");
    const L = getLedger();
    if (!out || !L) return;
    renderAuditResult(L);
  });

  $("capL")?.addEventListener("change", async (e) => {
    const cat = e.target.dataset.cap;
    if (!cat) return;
    await setCategoryCap(cat, Math.max(0, +e.target.value || 0));
    await onRefresh();
  });

  // Security & Lock actions
  $("pOn")?.addEventListener("click", async () => {
    const s1 = nd($("pN")?.value || "");
    const s2 = nd($("pC")?.value || "");
    if (!isValidSecret(s1)) { alert(t("pinBad")); return; }
    if (s1 !== s2) { alert(t("pinMis")); return; }
    const btn = $("pOn");
    if (btn) btn.disabled = true;
    try {
      await activateVaultLock(s1);
      ["pCur", "pN", "pC"].forEach((id) => { if ($(id)) $(id).value = ""; });
      toast(t("pinSet"));
      await promptRecoverySetup(s1);
      await renderSecurityPanel();
      await onRefresh();
    } catch (err) {
      alert(err?.code || err?.message || t("errGeneric"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("pChg")?.addEventListener("click", async () => {
    const oldS = nd($("pCur")?.value || "");
    const s1 = nd($("pN")?.value || "");
    const s2 = nd($("pC")?.value || "");
    if (!isValidSecret(s1)) { alert(t("pinBad")); return; }
    if (s1 !== s2) { alert(t("pinMis")); return; }
    const btn = $("pChg");
    if (btn) btn.disabled = true;
    try {
      await changeSecret(oldS, s1);
      ["pCur", "pN", "pC"].forEach((id) => { if ($(id)) $(id).value = ""; });
      toast(t("pinSet"));
      await renderSecurityPanel();
    } catch {
      alert(t("pinWrong"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("pOff")?.addEventListener("click", async () => {
    const cur = nd($("pCur")?.value || "");
    const btn = $("pOff");
    if (btn) btn.disabled = true;
    try {
      await deactivateVaultLock(cur);
      ["pCur", "pN", "pC"].forEach((id) => { if ($(id)) $(id).value = ""; });
      toast(t("pinGone"));
      await renderSecurityPanel();
      await onRefresh();
    } catch (err) {
      if (err?.code === "SYNC_ACTIVE") alert(t("syncActiveErr"));
      else alert(t("pinWrong"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("bLockNow")?.addEventListener("click", async () => {
    const { lockSession } = await import("../crypto.js");
    lockSession();
    await showLockScreen({ tryBio: false });
  });

  $("bGenRec")?.addEventListener("click", async () => {
    const cur = await openModalPrompt({ title: t("recNew"), message: t("pinCur"), masked: true });
    if (!cur) return;
    try {
      await promptRecoverySetup(cur);
      await renderSecurityPanel();
    } catch {
      alert(t("pinWrong"));
    }
  });

  $("bioCk")?.addEventListener("change", async (e) => {
    const chk = e.target;
    if (!chk.checked) {
      await bioRemove();
      toast(t("bioOff"));
      await renderSecurityPanel();
      return;
    }
    const cur = await openModalPrompt({ title: t("bioL"), message: t("pinCur"), masked: true });
    if (!cur) { chk.checked = false; return; }
    try {
      await bioRegister(cur, { allowGate: true });
      toast(t("bioOn"));
      await renderSecurityPanel();
    } catch (err) {
      chk.checked = false;
      alert(err?.code === "BAD_PIN" ? t("pinWrong") : t("bioErr"));
    }
  });

  // Cloud actions (zero window.prompt())
  $("clB")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-cl]");
    if (!btn) return;
    const act = btn.dataset.cl;
    btn.disabled = true;
    try {
      if (act === "in") await signIn();
      else if (act === "out") await signOutUser();
      else if (act === "now") { await syncNow({ full: true }); toast("✅"); }
      else if (act === "disable") { await disableSync(); toast("✅"); }
      else if (act === "conflicts") { await renderConflictsDialog(); $("dConf")?.showModal(); }
      else if (act === "enable") {
        const rk = await openModalPrompt({ title: t("cl_enableSync"), message: t("recVerifyPrompt"), masked: true, dir: "ltr" });
        if (!rk) return;
        await verifyRecoveryKey(rk);
        await enableSync({ recoveryKey: rk });
        await startSync().catch(() => {});
        toast("✅");
      } else if (act === "join") {
        const rk = await openModalPrompt({ title: t("cl_joinDevice"), message: t("recEnterHint"), masked: true, dir: "ltr" });
        if (!rk) return;
        const sec = await openModalPrompt({ title: t("cl_joinDevice"), message: t("pinNew"), masked: true });
        if (!sec) return;
        await joinDevice({ recoveryKey: rk, newSecret: sec });
        await startSync().catch(() => {});
        toast("✅");
      } else if (act === "switch") {
        const ack = await openModalPrompt({ title: t("cl_h"), message: t("cl_switchConfirm"), dir: "ltr" });
        if (ack !== SWITCH_ACCOUNT_CONFIRMATION) return;
        const rk = await openModalPrompt({ title: t("cl_h"), message: t("recEnterHint"), masked: true, dir: "ltr" });
        if (!rk) return;
        await confirmAccountSwitch({ acknowledge: ack, recoveryKey: rk });
        await startSync().catch(() => {});
        toast("✅");
      } else if (act === "legacy") {
        const rep = await importLegacyV11({ confirm: true });
        toast(t("legacyImported").replace("#", String(rep.imported?.expenses || 0)));
      } else if (act === "wipe") {
        const typed = await openModalPrompt({ title: t("cl_deleteVault"), message: t("cl_deleteVaultPrompt"), dir: "ltr" });
        if (typed !== WIPE_CLOUD_CONFIRMATION) return;
        await deleteCloudVault({ confirm: typed });
        toast("✅");
      }
      await renderCloudPanel();
      await refreshConflictBadge();
      await onRefresh();
    } catch (err) {
      const code = String(err?.code || "");
      const keyMap = {
        LOCK_REQUIRED: "syncErrLockReq",
        LOCKED: "syncErrLocked",
        RECOVERY_NOT_VERIFIED: "syncErrRecNotVer",
        NO_CLOUD_KEYRING: "syncErrNoKeyring",
        VAULT_MISMATCH: "syncErrVaultMis",
        ACCOUNT_MISMATCH: "syncErrAccMis",
        BAD_RECOVERY_KEY: "syncErrBadRec",
        "permission-denied": "syncErrPerm",
      };
      alert(keyMap[code] ? t(keyMap[code]) : (err?.message || code || t("syncErr")));
    } finally {
      btn.disabled = false;
    }
  });

  // Monthly report download & print from Cloud & Backup
  $("bCldReportDl")?.addEventListener("click", () => {
    const mon = $("cldReportMon")?.value || (typeof getMonth === "function" ? getMonth() : "") || todayStr().slice(0, 7);
    const ok = downloadMonthlyReport(getLedger(), mon);
    if (ok) toast(t("cldReportSaved"));
  });

  $("bCldReportPrint")?.addEventListener("click", () => {
    const mon = $("cldReportMon")?.value || (typeof getMonth === "function" ? getMonth() : "") || todayStr().slice(0, 7);
    openReport(getLedger(), mon);
  });

  // Data export / import / backup / reset
  $("bCsv")?.addEventListener("click", () => {
    const csv = transactionsToCsv(getLedger(), undefined, {
      header: t("csvH"),
      translateCat: catName,
      accLabel: (a, id) => accName(a) || id,
    });
    downloadOrCopy(`flouspay-expenses-${todayStr()}.csv`, csv, "text/csv");
  });

  $("bBak")?.addEventListener("click", async () => {
    const data = await exportAll();
    downloadOrCopy(`flouspay-backup-${todayStr()}.json`, JSON.stringify(data, null, 1), "application/json");
    const ui = (await kvGet("ui", {})) || {};
    await kvSet("ui", { ...ui, lastBak: todayStr() });
    await onRefresh();
  });

  $("bRes")?.addEventListener("click", () => $("fRes")?.click());
  $("fRes")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const txt = await file.text();
      const obj = JSON.parse(txt);
      if (!confirm(t("restQ"))) return;
      if (obj && obj.app === "FlousPay" && obj.data) {
        await importAll(obj);
      } else if (obj && Array.isArray(obj.exp) && Array.isArray(obj.debts)) {
        const legacyWrap = {
          app: "FlousPay",
          format: 1,
          data: {
            expenses: obj.exp || [],
            debts: obj.debts || [],
            lent: obj.lent || [],
            fixed: obj.fixed || [],
            goals: obj.goals || [],
            withdrawals: obj.wd || [],
            archive: obj.archive || [],
            kv: [
              { key: "income", value: obj.income || 0 },
              { key: "settings", value: obj.settings || {} },
              { key: "custom", value: obj.custom || [] },
              { key: "quick", value: obj.quick || [] },
              { key: "applied", value: obj.applied || {} },
            ],
          },
        };
        await importAll(legacyWrap);
      } else {
        throw new Error("bad");
      }
      toast("✅");
      await onRefresh();
      await runPostImportAudit();
    } catch {
      alert(t("bad"));
    }
  });

  $("bCreateBak")?.addEventListener("click", async () => {
    await createBackup("manual-user", "manual");
    toast("✅");
    await renderBackupsList();
  });

  $("bkList")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-bkid]");
    if (!btn) return;
    if (!confirm(t("restQ"))) return;
    await restoreBackup(+btn.dataset.bkid);
    toast("✅");
    await onRefresh();
  });

  $("bRst")?.addEventListener("click", async () => {
    if (!confirm(t("rstQ")) || !confirm(t("rstQ2"))) return;
    await resetAllLocalData();
    toast(t("rstD"));
    if (typeof afterDataReset === "function") await afterDataReset();
    else await onRefresh();
  });

  // Safe Multi-Bank CSV Statement Importer with Column Mapper & Auto-Categorization
  let csvTable = [];
  let csvHeaders = [];
  let csvRawRows = [];
  let csvSkippedCount = 0;
  let csvDetectedTypeIdx = -1;

  const decodeCsvBuffer = async (file) => {
    const buf = await file.arrayBuffer();
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch {
      try { return new TextDecoder("windows-1252").decode(buf); }
      catch { return new TextDecoder("utf-8").decode(buf); }
    }
  };

  const parseCsvRows = (text) => {
    const clean = String(text || "").replace(/^\uFEFF/, "");
    const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (!lines.length) return [];
    const h = lines[0];
    const sep = (h.split(";").length > h.split(",").length) ? ";" : (h.split("\t").length > h.split(",").length ? "\t" : ",");
    const splitLine = (line) => {
      const cells = [];
      let cur = "", inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
          else inQ = !inQ;
        } else if (ch === sep && !inQ) {
          cells.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      cells.push(cur.trim());
      return cells;
    };
    return lines.map(splitLine);
  };

  const parseCsvDate = (raw) => {
    const s = String(raw || "").trim();
    const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (iso) {
      const d = `${iso[1]}-${String(+iso[2]).padStart(2, "0")}-${String(+iso[3]).padStart(2, "0")}`;
      return isDate(d) ? d : null;
    }
    const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (compact) {
      const d = `${compact[1]}-${compact[2]}-${compact[3]}`;
      return isDate(d) ? d : null;
    }
    const m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) {
      let yr = +m[3];
      if (yr < 100) yr += 2000;
      const d = `${yr}-${String(+m[2]).padStart(2, "0")}-${String(+m[1]).padStart(2, "0")}`;
      return isDate(d) ? d : null;
    }
    return null;
  };

  const parseCsvNum = (raw) => {
    let s = String(raw ?? "").trim().replace(/\u2212|\u2013/g, "-");
    const isParenNeg = /^\(.*\)$/.test(s);
    s = s.replace(/[^\d.,-]/g, "");
    if (!s) return NaN;
    if (s.includes(",") && s.includes(".")) {
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replace(/\./g, "").replace(",", ".");
      else s = s.replace(/,/g, "");
    } else if (s.includes(",") && !s.includes(".")) {
      const parts = s.split(",");
      if (parts[1] && parts[1].length <= 2) s = s.replace(",", ".");
      else s = s.replace(/,/g, "");
    }
    const n = Number(s);
    if (!Number.isFinite(n)) return NaN;
    return isParenNeg ? -Math.abs(n) : n;
  };

  const syncCsvAmtModeUI = () => {
    const splitMode = $("csvAmtMode")?.value === "split";
    if ($("csvColAmtWrap")) $("csvColAmtWrap").hidden = splitMode;
    if ($("csvColDebitWrap")) $("csvColDebitWrap").hidden = !splitMode;
    if ($("csvColCreditWrap")) $("csvColCreditWrap").hidden = !splitMode;
  };

  const rebuildParsedCsvRows = () => {
    if (csvTable.length < 2) { csvRawRows = []; csvSkippedCount = 0; return; }
    const iDate = +($("csvColDate")?.value ?? 0);
    const splitMode = $("csvAmtMode")?.value === "split";
    const iAmt = +($("csvColAmt")?.value ?? -1);
    const iDebit = +($("csvColDebit")?.value ?? -1);
    const iCredit = +($("csvColCredit")?.value ?? -1);
    const iNote = +($("csvColNote")?.value ?? -1);
    const iCat = +($("csvColCat")?.value ?? -1);
    const iType = csvDetectedTypeIdx;

    const L = getLedger();
    const cats = allCategories(L);
    const matchCat = (raw) => {
      const norm = normalizeText(raw || "").trim();
      if (!norm) return null;
      const found = cats.find((c) =>
        normalizeText(c.key) === norm ||
        normalizeText(catName(c.key)) === norm ||
        normalizeText(c.ar || "") === norm ||
        normalizeText(c.fr || "") === norm ||
        normalizeText(c.en || "") === norm
      );
      return found ? found.key : null;
    };

    csvRawRows = [];
    csvSkippedCount = 0;
    for (let i = 1; i < csvTable.length && csvRawRows.length < 500; i++) {
      const row = csvTable[i];
      const date = parseCsvDate(row[iDate]);
      let rawAmount = (!splitMode && iAmt >= 0) ? parseCsvNum(row[iAmt]) : NaN;
      let explicitType = null;
      if (splitMode) {
        const deb = iDebit >= 0 ? Math.abs(parseCsvNum(row[iDebit]) || 0) : 0;
        const cred = iCredit >= 0 ? Math.abs(parseCsvNum(row[iCredit]) || 0) : 0;
        if (deb > 0) { rawAmount = deb; explicitType = "expense"; }
        else if (cred > 0) { rawAmount = cred; explicitType = "income"; }
      }
      if (!date || !Number.isFinite(rawAmount) || rawAmount === 0) {
        csvSkippedCount++;
        continue;
      }
      if (!splitMode && iType >= 0 && row[iType]) {
        const tv = normalizeText(row[iType]);
        if (/income|دخل|revenu|ingreso|收入|credit/.test(tv)) explicitType = "income";
        else if (/expense|مصروف|depense|gasto|支出|debit/.test(tv)) explicitType = "expense";
        else if (/transfer|تحويل|virement/.test(tv)) { csvSkippedCount++; continue; }
      }
      const note = (iNote >= 0 && iNote !== iDate && iNote !== iAmt)
        ? String(row[iNote] || "").trim().slice(0, 120)
        : "";
      csvRawRows.push({
        date,
        rawAmount,
        explicitType,
        catKey: iCat >= 0 ? matchCat(row[iCat]) : null,
        note,
      });
    }
  };

  const buildEffectiveCsvRows = () => {
    const L = getLedger();
    const cats = allCategories(L);
    const posAsExp = $("csvImpPosExp")?.checked !== false;
    const dedup = $("csvImpDedup")?.checked !== false;
    const autoCat = $("csvImpAutoCat")?.checked !== false;
    const defCat = $("csvImpCat")?.value || DEFAULT_CATEGORIES[0].key;
    const existingSet = new Set(
      (L.tx || []).map((x) => `${x.date}|${x.type || "expense"}|${r2(x.amount)}|${normalizeText(x.note || "")}`)
    );
    const out = [];
    let dupSkipped = 0;
    for (const r of csvRawRows) {
      let type = r.explicitType;
      let amount = r.rawAmount;
      if (!type) {
        if (amount < 0) { type = "expense"; amount = Math.abs(amount); }
        else { type = posAsExp ? "expense" : "income"; }
      }
      amount = r2(Math.abs(amount));
      if (!(amount > 0)) continue;
      let cat = undefined;
      if (type === "expense") {
        cat = r.catKey || (autoCat && r.note ? guessCategory(r.note, cats, catName) : null) || defCat;
      }
      const sig = `${r.date}|${type}|${amount}|${normalizeText(r.note || "")}`;
      if (dedup && existingSet.has(sig)) {
        dupSkipped++;
        continue;
      }
      out.push({ date: r.date, type, amount, cat, note: r.note || "" });
    }
    return { rows: out, dupSkipped };
  };

  const refreshCsvPreview = () => {
    syncCsvAmtModeUI();
    rebuildParsedCsvRows();
    const L = getLedger();
    const { rows, dupSkipped } = buildEffectiveCsvRows();
    const totalSkip = csvSkippedCount + dupSkipped;
    if ($("csvImpSummary")) $("csvImpSummary").textContent = t("csvImpSummary").replace("#", rows.length);
    if ($("csvImpSkip")) $("csvImpSkip").textContent = totalSkip > 0 ? t("csvImpSkip").replace("#", totalSkip) : "";
    if ($("csvImpOk")) {
      $("csvImpOk").textContent = t("csvImpOk").replace("#", rows.length);
      $("csvImpOk").disabled = rows.length === 0;
    }
    const prevWrap = $("csvImpPreviewWrap");
    if (prevWrap) {
      if (!rows.length) {
        prevWrap.innerHTML = `<div class="mu" style="padding:10px">${esc(t("csvImpEmpty"))}</div>`;
      } else {
        prevWrap.innerHTML = `
          <table class="csv-prev-tbl">
            <thead><tr><th>${esc(t("date"))}</th><th>${esc(t("txType"))}</th><th>${esc(t("amtS"))}</th><th>${esc(t("cat"))}</th><th>${esc(t("nt"))}</th></tr></thead>
            <tbody>
              ${rows.slice(0, 5).map((r) => `
                <tr>
                  <td>${esc(r.date)}</td>
                  <td>${esc(t(r.type === "income" ? "txIncome" : "txExpense"))}</td>
                  <td class="nm">${esc(fmt(r.amount, L.main))}</td>
                  <td>${r.cat ? esc(catName(r.cat)) : "—"}</td>
                  <td>${esc((r.note || "").slice(0, 28))}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        `;
      }
    }
  };

  $("bImportCsv")?.addEventListener("click", () => $("fCsvIn")?.click());
  $("fCsvIn")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const table = parseCsvRows(await decodeCsvBuffer(file));
      if (table.length < 2) { toast(t("csvImpEmpty")); return; }
      csvTable = table;
      csvHeaders = table[0].map((h, idx) => String(h || "").trim() || `#${idx + 1}`);
      const normHeaders = csvHeaders.map((h) => normalizeText(h));
      const findCol = (re) => normHeaders.findIndex((h) => re.test(h));
      let iDate = findCol(/date|تاريخ|fecha|datum|日期|jour|valeur/);
      csvDetectedTypeIdx = findCol(/^type$|نوع|tipo|类型/);
      const iCat = findCol(/cat|فئ|categor|类别/);
      let iAmt = findCol(/amount|montant|مبلغ|importe|val|金额|solde/);
      let iDebit = findCol(/debit|مدين|سحب|retrait|sortie/);
      let iCredit = findCol(/credit|دائن|ايداع|versement|entree/);
      let iNote = findCol(/note|desc|libel|memo|ملاحظ|remark|备注|operat|tiers|merchant|detail/);

      if (iDate < 0) iDate = 0;
      const splitDefault = (iDebit >= 0 || iCredit >= 0) && iAmt < 0;
      if (iAmt < 0) iAmt = Math.min(3, csvHeaders.length - 1);
      if (iDebit < 0) iDebit = Math.min(2, csvHeaders.length - 1);
      if (iCredit < 0) iCredit = Math.min(3, csvHeaders.length - 1);
      if (iNote < 0 && csvHeaders.length > 1) iNote = csvHeaders.length - 1;

      const colOpts = csvHeaders.map((h, idx) => `<option value="${idx}">${esc(h)}</option>`).join("");
      if ($("csvColDate")) { $("csvColDate").innerHTML = colOpts; $("csvColDate").value = String(iDate); }
      if ($("csvAmtMode")) {
        $("csvAmtMode").innerHTML = `<option value="single">${esc(t("csvAmtSingle"))}</option><option value="split">${esc(t("csvAmtSplit"))}</option>`;
        $("csvAmtMode").value = splitDefault ? "split" : "single";
      }
      if ($("csvColAmt")) { $("csvColAmt").innerHTML = colOpts; $("csvColAmt").value = String(iAmt); }
      if ($("csvColDebit")) { $("csvColDebit").innerHTML = colOpts; $("csvColDebit").value = String(iDebit); }
      if ($("csvColCredit")) { $("csvColCredit").innerHTML = colOpts; $("csvColCredit").value = String(iCredit); }
      if ($("csvColNote")) {
        $("csvColNote").innerHTML = `<option value="-1">—</option>` + colOpts;
        $("csvColNote").value = String(iNote);
      }
      if ($("csvColCat")) {
        $("csvColCat").innerHTML = `<option value="-1">${esc(t("csvColCatAuto"))}</option>` + colOpts;
        $("csvColCat").value = String(iCat >= 0 ? iCat : -1);
      }

      const L = getLedger();
      const cats = allCategories(L);
      const accSel = $("csvImpAcc");
      if (accSel) {
        const accs = accountsView(L).filter((a) => !a.archived);
        accSel.innerHTML = accs.map((a) => `<option value="${esc(a.id)}">${esc(accName(a))} (${esc(a.currency)})</option>`).join("");
      }
      const catSel = $("csvImpCat");
      if (catSel) {
        catSel.innerHTML = cats.map((c) => `<option value="${esc(c.key)}">${esc(catName(c.key))}</option>`).join("");
      }
      refreshCsvPreview();
      if (!csvRawRows.length) {
        // Still allow opening dialog so user can adjust columns manually if auto-guess missed!
        toast(t("csvImpEmpty"));
      }
      $("dCsvImport")?.showModal();
    } catch {
      toast(t("bad"));
    }
  });

  ["csvColDate", "csvAmtMode", "csvColAmt", "csvColDebit", "csvColCredit", "csvColNote", "csvColCat",
    "csvImpPosExp", "csvImpDedup", "csvImpCat", "csvImpAutoCat"].forEach((id) => {
    $(id)?.addEventListener("change", refreshCsvPreview);
  });
  $("csvImpX")?.addEventListener("click", () => $("dCsvImport")?.close());
  $("csvImpCancel")?.addEventListener("click", () => $("dCsvImport")?.close());

  $("fCsvImport")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const { rows } = buildEffectiveCsvRows();
    if (!rows.length) return;
    const btn = $("csvImpOk");
    if (btn) btn.disabled = true;
    try {
      await createBackup("pre-csv-import", "auto").catch(() => {});
      const account = $("csvImpAcc")?.value;
      const batch = rows.map((r) => ({
        type: r.type,
        amount: r.amount,
        cat: r.type === "expense" ? r.cat : undefined,
        account,
        date: r.date,
        note: r.note,
      }));
      const res = await importCsvBatch(batch);
      $("dCsvImport")?.close();
      toast(t("csvImpDone").replace("#", res.count));
      await onRefresh();
      await runPostImportAudit();
    } catch (err) {
      alert(err?.message || err?.code || t("importErr"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}
