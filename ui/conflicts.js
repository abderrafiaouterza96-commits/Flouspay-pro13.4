// FlousPay v12.0 — ui/conflicts.js
// Conflict Resolution Center UI exposing durable `db.conflicts` with side-by-side preview and user resolution choices.
import { getConflicts, resolveConflict, dismissConflict, syncNow } from "../sync.js";
import { t, esc } from "./i18n.js";
import { toast } from "./modals.js";

const $ = (id) => document.getElementById(id);

function summarize(coll, plain, sealed) {
  if ((sealed && sealed.deletedAt) || (!plain && sealed && sealed.deletedAt)) return "🗑️ Deleted";
  if (!plain) return sealed ? `🔒 Locked (${sealed.updatedAt || ""})` : "—";
  if (coll === "kv") return JSON.stringify(plain).slice(0, 140);
  const parts = [
    plain.name || plain.cat || plain.month || "",
    plain.amount != null ? plain.amount : plain.total != null ? `${plain.paid || 0}/${plain.total}` : plain.assigned != null ? plain.assigned : "",
    plain.date || "",
    plain.note || "",
  ].filter((x) => x !== "" && x != null);
  return parts.join(" · ") || JSON.stringify(plain).slice(0, 120);
}

export async function refreshConflictBadge() {
  const open = await getConflicts({ status: "open" }).catch(() => []);
  try {
    window.dispatchEvent(new CustomEvent("flouspay:conflicts", { detail: { count: open.length } }));
  } catch { /* ignore */ }
  return open.length;
}

export async function renderConflictsDialog() {
  const listEl = $("confList");
  if (!listEl) return;
  const open = await getConflicts({ status: "open" });
  if (!open.length) {
    listEl.innerHTML = `<div class="mu">${esc(t("confNone"))}</div>`;
    return;
  }
  listEl.innerHTML = open.map((c) => {
    const canKeepBoth = !!(c.local && c.remote && !c.local.deletedAt && !c.remote.deletedAt && c.coll !== "kv" && c.coll !== "archives");
    return `
      <div class="conf-card">
        <div class="row" style="border:0;padding:0">
          <b>${esc(c.coll)} · ${esc(c.id)}</b>
          <span class="mu">${esc(c.reason)}</span>
        </div>
        <div class="conf-cols">
          <div class="conf-box"><b>Local</b><div>${esc(summarize(c.coll, c.localPlain, c.local))}</div></div>
          <div class="conf-box"><b>Cloud</b><div>${esc(summarize(c.coll, c.remotePlain, c.remote))}</div></div>
        </div>
        <div class="bar" style="margin:0">
          <button type="button" class="btn g" data-cact="keep-local" data-cid="${c.cid}">${esc(t("confKeepLocal"))}</button>
          <button type="button" class="btn g" data-cact="keep-remote" data-cid="${c.cid}">${esc(t("confKeepRemote"))}</button>
          ${canKeepBoth ? `<button type="button" class="btn" data-cact="keep-both" data-cid="${c.cid}">${esc(t("confKeepBoth"))}</button>` : ""}
          <button type="button" class="btn d" data-cact="dismiss" data-cid="${c.cid}">${esc(t("confDismiss"))}</button>
        </div>
      </div>
    `;
  }).join("");
}

export function wireConflictsHandlers({ onRefresh }) {
  $("bOpenConflicts")?.addEventListener("click", async () => {
    await renderConflictsDialog();
    $("dConf")?.showModal();
  });
  $("bConfSyncNow")?.addEventListener("click", async () => {
    const btn = $("bConfSyncNow");
    if (btn) btn.disabled = true;
    try {
      await syncNow({ full: true });
      await renderConflictsDialog();
      await refreshConflictBadge();
      await onRefresh();
      toast("✅");
    } catch (err) {
      alert(err?.message || err?.code || t("syncErr"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $("confX")?.addEventListener("click", () => $("dConf")?.close());

  $("confList")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-cact]");
    if (!btn) return;
    const cid = +btn.dataset.cid;
    const act = btn.dataset.cact;
    btn.disabled = true;
    try {
      if (act === "dismiss") await dismissConflict(cid);
      else await resolveConflict(cid, act);
      toast("✅");
      await renderConflictsDialog();
      await refreshConflictBadge();
      await onRefresh();
    } catch (err) {
      alert(err?.message || err?.code || t("errGeneric"));
    } finally {
      btn.disabled = false;
    }
  });
}
