// FlousPay v13.0 — ui/onboarding.js
// Enriched 6-step first-run Financial Setup Wizard (Language, Currency + Opening Balances,
// Monthly Income + Payday/Auto-Salary, Living Profile, Budget Mode, and Initial Savings Goal + Seasonal Reserve).
import { CURRENCIES, BUDGET_MODES, DEFAULT_ACCOUNT_IDS, LIVING_PROFILE_DEFAULTS } from "../constants.js";
import {
  updateSettings, updateAccount, setBudgetMode, addIncome, addGoal, setSeasonalEnabled,
  computeMinimumLivingStandard, loadLedger, todayStr, r2, monthOf,
} from "../finance.js";
import { kvGet, kvSet } from "../store.js";
import { SUPPORTED_LANGS, getLang, setLang, t, curLabel, fmt, esc } from "./i18n.js";

const $ = (id) => document.getElementById(id);

export async function maybeRunOnboarding({ L, onComplete }) {
  const ui = (await kvGet("ui", {})) || {};
  const hasData = L.tx.length || L.debts.length || L.lent.length || L.goals.length || L.fixed.length || L.legacyIncome > 0;
  if (ui.ob || hasData) {
    if (!ui.ob && hasData) await kvSet("ui", { ...ui, ob: 1 });
    return false;
  }

  const ob = $("ob");
  if (!ob) return false;
  let step = 0;
  const TOTAL_STEPS = 6;

  let chosenCur = L.main || "MAD";
  let bankBalStr = "";
  let cashBalStr = "";
  let incomeStr = L.legacyIncome > 0 ? String(L.legacyIncome) : "";
  let chosenPayday = +(L.settings?.pd || 1);
  let autoSalaryEnabled = true;
  let livingProfile = { ...LIVING_PROFILE_DEFAULTS, ...(L.settings?.livingProfile || {}) };
  let chosenChoice = L.cfg?.mode === BUDGET_MODES.envelope ? "envelope" : "smart60";
  let obCustomSplit = [50, 25, 25];
  let chosenExpMode = ui.simpleMode ? "simple" : "pro";
  let goalPresetKey = "";
  let goalNameStr = "";
  let goalTargetStr = "";
  let goalDateStr = "";
  let seasonalFundEnabled = true;

  const persistVisibleStepInputs = () => {
    if (step === 1) {
      if ($("obCur")) chosenCur = $("obCur").value || chosenCur;
      if ($("obBankBal")) bankBalStr = $("obBankBal").value;
      if ($("obCashBal")) cashBalStr = $("obCashBal").value;
    } else if (step === 2) {
      if ($("obInc")) incomeStr = $("obInc").value;
      if ($("obPd")) chosenPayday = Math.min(31, Math.max(1, +$("obPd").value || 1));
      if ($("obAutoSal")) autoSalaryEnabled = !!$("obAutoSal").checked;
    } else if (step === 3) {
      if ($("obLpCity")) livingProfile.cityTier = $("obLpCity").value || livingProfile.cityTier;
      if ($("obLpHouse")) livingProfile.housingType = $("obLpHouse").value || livingProfile.housingType;
      if ($("obLpTrans")) livingProfile.transportType = $("obLpTrans").value || livingProfile.transportType;
      if ($("obLpStab")) livingProfile.incomeStability = $("obLpStab").value || livingProfile.incomeStability;
      if ($("obLpAdults")) livingProfile.adults = Math.max(1, Math.min(20, Math.round(+$("obLpAdults").value || 1)));
      if ($("obLpChildren")) livingProfile.children = Math.max(0, Math.min(20, Math.round(+$("obLpChildren").value || 0)));
      if ($("obLpRamadan")) livingProfile.ramadanBoost = !!$("obLpRamadan").checked;
    } else if (step === 5) {
      if ($("obGoalName")) goalNameStr = $("obGoalName").value;
      if ($("obGoalTarget")) goalTargetStr = $("obGoalTarget").value;
      if ($("obGoalDate")) goalDateStr = $("obGoalDate").value;
      if ($("obSeasonal")) seasonalFundEnabled = !!$("obSeasonal").checked;
    }
  };

  const draw = () => {
    let title = "";
    let body = "";

    if (step === 0) {
      title = `${esc(t("obT"))}<br>${esc(t("obQ0"))}`;
      const cur = getLang();
      body = `<div class="lb">${SUPPORTED_LANGS.map((l) => `<button type="button" data-olg="${l.code}" class="${l.code === cur ? "on" : ""}">${esc(l.name)}</button>`).join("")}</div>`;
    } else if (step === 1) {
      title = esc(t("obQ1"));
      body = `
        <select id="obCur">${CURRENCIES.map((c) => `<option value="${c.code}"${c.code === chosenCur ? " selected" : ""}>${c.code} (${esc(c.symbol)})</option>`).join("")}</select>
        <div class="ob-card">
          <div class="ob-grid">
            <div>
              <label for="obBankBal">${esc(t("obBankBal"))}</label>
              <input id="obBankBal" type="number" step="0.01" inputmode="decimal" placeholder="0" value="${esc(bankBalStr)}">
            </div>
            <div>
              <label for="obCashBal">${esc(t("obCashBal"))}</label>
              <input id="obCashBal" type="number" step="0.01" inputmode="decimal" placeholder="0" value="${esc(cashBalStr)}">
            </div>
          </div>
          <div class="mu">${esc(t("obBalHint"))}</div>
        </div>
      `;
    } else if (step === 2) {
      title = esc(t("obQ3"));
      const dayOpts = Array.from({ length: 31 }, (_, i) => i + 1)
        .map((d) => `<option value="${d}"${d === chosenPayday ? " selected" : ""}>${d}</option>`)
        .join("");
      body = `
        <div class="ob-card">
          <div>
            <label for="obInc">${esc(t("sMonInc"))} (${esc(curLabel(chosenCur))})</label>
            <input id="obInc" type="number" min="0" step="1" inputmode="decimal" placeholder="0" value="${esc(incomeStr)}">
          </div>
          <div>
            <label for="obPd">${esc(t("obPayday"))}</label>
            <select id="obPd">${dayOpts}</select>
          </div>
          <label class="sw" style="margin:2px 0 0"><input type="checkbox" id="obAutoSal"${autoSalaryEnabled ? " checked" : ""}> <span>${esc(t("obAutoSal"))}</span></label>
        </div>
      `;
    } else if (step === 3) {
      title = esc(t("obLivingQ"));
      const lpPrev = computeMinimumLivingStandard({ settings: { livingProfile } }, { cycleDays: 30 });
      body = `
        <div class="mu" style="margin-top:-6px">${esc(t("obLivingSub"))}</div>
        <div class="ob-card">
          <div>
            <label for="obLpCity">${esc(t("lpCity"))}</label>
            <select id="obLpCity">
              <option value="major"${livingProfile.cityTier === "major" ? " selected" : ""}>${esc(t("lpCityMajor"))}</option>
              <option value="medium"${livingProfile.cityTier === "medium" ? " selected" : ""}>${esc(t("lpCityMedium"))}</option>
              <option value="small"${livingProfile.cityTier === "small" ? " selected" : ""}>${esc(t("lpCitySmall"))}</option>
            </select>
          </div>
          <div class="ob-grid">
            <div>
              <label for="obLpHouse">${esc(t("lpHousing"))}</label>
              <select id="obLpHouse">
                <option value="rent"${livingProfile.housingType === "rent" ? " selected" : ""}>${esc(t("lpHouseRent"))}</option>
                <option value="own"${livingProfile.housingType === "own" ? " selected" : ""}>${esc(t("lpHouseOwn"))}</option>
                <option value="family"${livingProfile.housingType === "family" ? " selected" : ""}>${esc(t("lpHouseFamily"))}</option>
              </select>
            </div>
            <div>
              <label for="obLpTrans">${esc(t("lpTransport"))}</label>
              <select id="obLpTrans">
                <option value="public"${livingProfile.transportType === "public" ? " selected" : ""}>${esc(t("lpTransPublic"))}</option>
                <option value="car"${livingProfile.transportType === "car" ? " selected" : ""}>${esc(t("lpTransCar"))}</option>
                <option value="walk"${livingProfile.transportType === "walk" ? " selected" : ""}>${esc(t("lpTransWalk"))}</option>
              </select>
            </div>
          </div>
          <div class="ob-grid">
            <div>
              <label for="obLpAdults">${esc(t("lpAdults"))}</label>
              <input id="obLpAdults" type="number" min="1" max="20" step="1" inputmode="numeric" value="${livingProfile.adults}">
            </div>
            <div>
              <label for="obLpChildren">${esc(t("lpChildren"))}</label>
              <input id="obLpChildren" type="number" min="0" max="20" step="1" inputmode="numeric" value="${livingProfile.children}">
            </div>
          </div>
          <div>
            <label for="obLpStab">${esc(t("lpStability"))}</label>
            <select id="obLpStab">
              <option value="stable"${livingProfile.incomeStability === "stable" ? " selected" : ""}>${esc(t("lpStable"))}</option>
              <option value="irregular"${livingProfile.incomeStability === "irregular" ? " selected" : ""}>${esc(t("lpIrregular"))}</option>
            </select>
          </div>
          <label class="sw" style="margin:2px 0 0"><input type="checkbox" id="obLpRamadan"${livingProfile.ramadanBoost ? " checked" : ""}> <span>${esc(t("lpRamadan"))}</span></label>
          <div class="living-preview-bar nm" id="obLpPreview">
            <span>${esc(t("lpPreview"))}</span>
            <b>${esc(fmt(lpPrev.dailyFloor, chosenCur))}/${esc(t("days"))} · ${esc(fmt(lpPrev.monthlyFloor, chosenCur))}</b>
          </div>
        </div>
      `;
    } else if (step === 4) {
      title = esc(t("obModeQ"));
      const spSum = obCustomSplit[0] + obCustomSplit[1] + obCustomSplit[2];
      const incVal = +incomeStr || 0;
      const previewSp = chosenChoice === "custom" ? obCustomSplit : [50, 20, 30];
      body = `
        <div class="ob-choices">
          <button type="button" class="ob-choice${chosenChoice === "smart60" ? " on" : ""}" data-obmode="smart60">
            <b>${esc(t("modeSmart60Title"))}</b>
            <span>${esc(t("modeSmart60Desc"))}</span>
          </button>
          <button type="button" class="ob-choice${chosenChoice === "custom" ? " on" : ""}" data-obmode="custom">
            <b>${esc(t("modeCustomTitle"))} (${obCustomSplit.join("/")})</b>
            <span>${esc(t("modeCustomDesc"))}</span>
          </button>
          <button type="button" class="ob-choice${chosenChoice === "envelope" ? " on" : ""}" data-obmode="envelope">
            <b>${esc(t("modeEnvTitle"))}</b>
            <span>${esc(t("modeEnvDesc"))}</span>
          </button>
        </div>
        ${chosenChoice === "custom" ? `
          <div class="split-presets" style="justify-content:center;width:min(100%,340px);margin:4px auto 6px">
            <button type="button" data-obpreset="50,25,25" class="${obCustomSplit[0] === 50 && obCustomSplit[1] === 25 && obCustomSplit[2] === 25 ? "on" : ""}">50/25/25</button>
            <button type="button" data-obpreset="50,30,20" class="${obCustomSplit[0] === 50 && obCustomSplit[1] === 30 && obCustomSplit[2] === 20 ? "on" : ""}">50/30/20</button>
            <button type="button" data-obpreset="50,35,15" class="${obCustomSplit[0] === 50 && obCustomSplit[1] === 35 && obCustomSplit[2] === 15 ? "on" : ""}">50/35/15</button>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;width:min(100%,340px);margin:4px auto">
            <label style="font-size:.76rem">${esc(t("r1"))}<input id="obSp0" type="number" min="0" max="100" value="${obCustomSplit[0]}" style="width:100%;margin-top:2px"></label>
            <label style="font-size:.76rem">${esc(t("r2"))}<input id="obSp1" type="number" min="0" max="100" value="${obCustomSplit[1]}" style="width:100%;margin-top:2px"></label>
            <label style="font-size:.76rem">${esc(t("r3"))}<input id="obSp2" type="number" min="0" max="100" value="${obCustomSplit[2]}" style="width:100%;margin-top:2px"></label>
          </div>
          <div class="mu" id="obSpTot" style="color:${spSum === 100 ? "var(--ok)" : "var(--er)"}">${esc(t("total"))}: ${spSum}%</div>
        ` : ""}
        ${incVal > 0 && chosenChoice !== "envelope" ? `
          <div class="ob-split-prev" id="obSplitPrev">
            <div class="row" style="padding:2px 0"><span>${esc(t("r1"))} (${previewSp[0]}%)</span><b class="nm">${esc(fmt((incVal * previewSp[0]) / 100, chosenCur))}</b></div>
            <div class="row" style="padding:2px 0"><span>${esc(t("r2"))} (${previewSp[1]}%)</span><b class="nm">${esc(fmt((incVal * previewSp[1]) / 100, chosenCur))}</b></div>
            <div class="row" style="padding:2px 0"><span>${esc(t("r3"))} (${previewSp[2]}%)</span><b class="nm">${esc(fmt((incVal * previewSp[2]) / 100, chosenCur))}</b></div>
          </div>
        ` : ""}
        <div class="ob-card" style="margin-top:4px">
          <div style="font-size:.82rem;font-weight:700">${esc(t("expModeLbl"))}</div>
          <div class="seg2" style="margin:0">
            <button type="button" data-obexp="pro" class="${chosenExpMode === "pro" ? "on" : ""}">${esc(t("expModePro"))}</button>
            <button type="button" data-obexp="simple" class="${chosenExpMode === "simple" ? "on" : ""}">${esc(t("expModeSimple"))}</button>
          </div>
          <div class="mu">${esc(t(chosenExpMode === "simple" ? "expModeSimpleDesc" : "expModeProDesc"))}</div>
        </div>
        <div class="mu">${esc(t("obTip"))}</div>
      `;
    } else {
      title = esc(t("obGoalQ"));
      const presets = [
        { k: "obGoalEmg", ic: "🛡️" },
        { k: "obGoalTravel", ic: "✈️" },
        { k: "obGoalBuy", ic: "🛍️" },
        { k: "obGoalProj", ic: "🚀" },
      ];
      body = `
        <div class="mu" style="margin-top:-6px">${esc(t("obGoalSub"))}</div>
        <div class="ob-goal-chips">
          ${presets.map((p) => `<button type="button" data-obgoal="${p.k}" class="${goalPresetKey === p.k ? "on" : ""}">${p.ic} ${esc(t(p.k))}</button>`).join("")}
        </div>
        <div class="ob-card">
          <div>
            <label for="obGoalName">${esc(t("gN"))}</label>
            <input id="obGoalName" placeholder="${esc(t("gPh"))}" value="${esc(goalNameStr)}">
          </div>
          <div class="ob-grid">
            <div>
              <label for="obGoalTarget">${esc(t("gT"))} (${esc(curLabel(chosenCur))})</label>
              <input id="obGoalTarget" type="number" min="1" step="1" inputmode="decimal" placeholder="0" value="${esc(goalTargetStr)}">
            </div>
            <div>
              <label for="obGoalDate">${esc(t("obGoalDate"))}</label>
              <input id="obGoalDate" type="date" value="${esc(goalDateStr)}">
            </div>
          </div>
          <label class="sw" style="margin:4px 0 0"><input type="checkbox" id="obSeasonal"${seasonalFundEnabled ? " checked" : ""}> <span>${esc(t("obSeasonalToggle"))}</span></label>
        </div>
      `;
    }

    ob.innerHTML = `
      <img src="icon-192.png" width="64" height="64" alt="" style="border-radius:16px">
      <h2>${title}</h2>
      ${body}
      <div class="dots">${Array.from({ length: TOTAL_STEPS }, (_, i) => `<i class="${i <= step ? "on" : ""}"></i>`).join("")}</div>
      <div class="mi">
        ${step > 0 ? `<button type="button" class="btn g" data-obback="1">${esc(t("mBack"))}</button>` : ""}
        <button type="button" class="btn" data-onx="1">${esc(t(step === TOTAL_STEPS - 1 ? "obS" : "obN"))}</button>
        <button type="button" class="btn g" data-osk="1">${esc(t("obK"))}</button>
      </div>
    `;
    ob.hidden = false;
  };

  const finish = async () => {
    const prevUi = (await kvGet("ui", {})) || {};
    const nextUi = { ...prevUi, ob: 1, simpleMode: chosenExpMode === "simple" };
    await kvSet("ui", nextUi);
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("flouspay:ui-pref", { detail: nextUi }));
    }
    ob.hidden = true;
    await onComplete();
  };

  const commitAllAndFinish = async () => {
    await updateSettings({
      cur: chosenCur,
      pd: chosenPayday,
      livingProfile: { ...livingProfile, configured: true },
    });

    // Opening balances (if user entered bank or cash starting balances)
    const bankBal = bankBalStr.trim() !== "" ? +bankBalStr : NaN;
    const cashBal = cashBalStr.trim() !== "" ? +cashBalStr : NaN;
    if (Number.isFinite(bankBal) && bankBal !== 0) {
      await updateAccount(DEFAULT_ACCOUNT_IDS.bank, { openingBalance: r2(bankBal) }).catch(() => {});
    }
    if (Number.isFinite(cashBal) && cashBal !== 0) {
      await updateAccount(DEFAULT_ACCOUNT_IDS.cash, { openingBalance: r2(cashBal) }).catch(() => {});
    }

    // Budget mode + split
    if (chosenChoice === "envelope") {
      await setBudgetMode(BUDGET_MODES.envelope);
    } else if (chosenChoice === "custom") {
      await setBudgetMode(BUDGET_MODES.split);
      await updateSettings({ split: [...obCustomSplit] });
    } else {
      await setBudgetMode(BUDGET_MODES.split);
      await updateSettings({ split: [50, 20, 30] });
    }

    // Monthly income + optional auto-salary
    const inc = r2(+incomeStr || 0);
    if (inc > 0) {
      const curL = await loadLedger();
      const targetAcc = curL.accounts.find((a) => a.id === DEFAULT_ACCOUNT_IDS.bank && !a.archived)
        || curL.accounts.find((a) => !a.archived);
      const today = todayStr();
      const curM = monthOf(today);
      if (autoSalaryEnabled) {
        await updateSettings({
          autoSalary: true,
          autoSalaryAmt: inc,
          ...(targetAcc?.id ? { autoSalaryAcc: targetAcc.id } : {}),
          autoSalaryLast: curM,
        });
        await addIncome({
          id: `sal-${curM}`,
          amount: inc,
          account: targetAcc?.id,
          date: today,
          note: t("autoSalTxNote"),
          auto: true,
          kind: "auto_salary",
        });
      } else {
        await addIncome({
          amount: inc,
          account: targetAcc?.id,
          date: today,
          note: t("txIncome"),
          carry: true,
        });
      }
    }

    // Optional initial savings goal
    const gName = goalNameStr.trim();
    const gTarget = r2(+goalTargetStr || 0);
    if (gName && gTarget > 0) {
      await addGoal({
        name: gName,
        target: gTarget,
        ...(goalDateStr ? { targetDate: goalDateStr } : {}),
      });
    }

    await setSeasonalEnabled(seasonalFundEnabled).catch(() => {});

    await finish();
  };

  const refreshObLivingPreview = () => {
    persistVisibleStepInputs();
    const prevEl = $("obLpPreview");
    if (!prevEl) return;
    const lpPrev = computeMinimumLivingStandard({ settings: { livingProfile } }, { cycleDays: 30 });
    prevEl.innerHTML = `<span>${esc(t("lpPreview"))}</span><b>${esc(fmt(lpPrev.dailyFloor, chosenCur))}/${esc(t("days"))} · ${esc(fmt(lpPrev.monthlyFloor, chosenCur))}</b>`;
  };

  ob.onchange = (e) => {
    if (e.target && /^obLp/.test(e.target.id)) refreshObLivingPreview();
  };

  ob.oninput = (e) => {
    if (e.target && /^obLp(Adults|Children)$/.test(e.target.id)) {
      refreshObLivingPreview();
      return;
    }
    if (e.target && /^obSp[012]$/.test(e.target.id)) {
      obCustomSplit = [0, 1, 2].map((i) => Math.max(0, Math.min(100, Math.round(+($(`obSp${i}`)?.value || 0)))));
      const s = obCustomSplit[0] + obCustomSplit[1] + obCustomSplit[2];
      if ($("obSpTot")) {
        $("obSpTot").textContent = `${t("total")}: ${s}%`;
        $("obSpTot").style.color = s === 100 ? "var(--ok)" : "var(--er)";
      }
      ob.querySelectorAll("[data-obpreset]").forEach((btn) => {
        const p = btn.dataset.obpreset.split(",").map(Number);
        btn.classList.toggle("on", p[0] === obCustomSplit[0] && p[1] === obCustomSplit[1] && p[2] === obCustomSplit[2]);
      });
      const incVal = +incomeStr || 0;
      const prevEl = $("obSplitPrev");
      if (prevEl && incVal > 0) {
        prevEl.innerHTML = [t("r1"), t("r2"), t("r3")].map((lbl, idx) =>
          `<div class="row" style="padding:2px 0"><span>${esc(lbl)} (${obCustomSplit[idx]}%)</span><b class="nm">${esc(fmt((incVal * obCustomSplit[idx]) / 100, chosenCur))}</b></div>`
        ).join("");
      }
    }
  };

  ob.onclick = async (e) => {
    const olg = e.target.closest("[data-olg]");
    if (olg) {
      await setLang(olg.dataset.olg);
      draw();
      return;
    }
    const modeBtn = e.target.closest("[data-obmode]");
    if (modeBtn) {
      chosenChoice = modeBtn.dataset.obmode || "smart60";
      draw();
      return;
    }
    const expBtn = e.target.closest("[data-obexp]");
    if (expBtn) {
      chosenExpMode = expBtn.dataset.obexp === "simple" ? "simple" : "pro";
      draw();
      return;
    }
    const presetBtn = e.target.closest("[data-obpreset]");
    if (presetBtn) {
      const p = presetBtn.dataset.obpreset.split(",").map(Number);
      if (p.length === 3 && p.reduce((a, b) => a + b, 0) === 100) {
        obCustomSplit = p;
        draw();
      }
      return;
    }
    const goalBtn = e.target.closest("[data-obgoal]");
    if (goalBtn) {
      persistVisibleStepInputs();
      goalPresetKey = goalBtn.dataset.obgoal;
      goalNameStr = t(goalPresetKey);
      draw();
      setTimeout(() => $("obGoalTarget")?.focus(), 40);
      return;
    }
    if (e.target.closest("[data-obback]")) {
      persistVisibleStepInputs();
      if (step > 0) step--;
      draw();
      return;
    }
    if (e.target.closest("[data-onx]")) {
      persistVisibleStepInputs();
      if (step === 1) {
        await updateSettings({ cur: chosenCur });
      }
      if (step === 4 && chosenChoice === "custom") {
        if (obCustomSplit.reduce((a, b) => a + b, 0) !== 100) {
          alert(t("spErr"));
          return;
        }
      }
      if (step === TOTAL_STEPS - 1) {
        await commitAllAndFinish();
        return;
      }
      step++;
      draw();
      return;
    }
    if (e.target.closest("[data-osk]")) {
      await finish();
    }
  };

  draw();
  return true;
}
