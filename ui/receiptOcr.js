// FlousPay v12.0 — ui/receiptOcr.js
// Privacy-first On-Device Receipt Scanner:
// 1. Zero-byte instant QR / TextDetector extraction (when supported by browser).
// 2. Lazy-loaded Tesseract.js WASM OCR with canvas grayscale/contrast enhancement (100% on-device; image never leaves the device).
// 3. Deterministic receipt text parser extracting total amount, date, merchant note, and suggested category.
import { DEFAULT_CATEGORIES } from "../constants.js";
import { isDate, todayStr, r2, normalizeText } from "../finance.js";
import { guessCategory, normalizeDigits } from "../voice.js";

const TESSERACT_CDN = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js";
let tesseractModPromise = null;

function parseReceiptDateCandidate(str) {
  const s = normalizeDigits(String(str || ""));
  const today = todayStr();
  const maxYear = Number(today.slice(0, 4)) + 1;

  const iso = s.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})(?=$|\D)/);
  if (iso) {
    const y = +iso[1], m = String(+iso[2]).padStart(2, "0"), d = String(+iso[3]).padStart(2, "0");
    const out = `${y}-${m}-${d}`;
    if (y >= 2000 && y <= maxYear && isDate(out)) return out;
  }

  const dmy = s.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?=$|\D)/);
  if (dmy) {
    const p1 = +dmy[1], p2 = +dmy[2];
    let y = +dmy[3];
    if (y < 100) y += 2000;
    if (y >= 2000 && y <= maxYear) {
      let day = p1, mon = p2;
      if (p2 > 12 && p1 <= 12) { day = p2; mon = p1; }
      const out = `${y}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (isDate(out)) return out;
    }
  }
  return null;
}

function extractAmountsFromLine(line) {
  const s = normalizeDigits(String(line || ""))
    .replace(/(\d)\s+(?=\d{3}\b)/g, "$1")
    .replace(/\u2212|\u2013/g, "-");
  const matches = [];
  // Prefer decimal amounts like 145.50 or 145,50, or amounts immediately paired with currency markers
  const re = /(?:^|[^\d])(\d{1,6}(?:[.,]\d{1,2}))(?:\s*(?:dh|dhs|mad|eur|usd|sar|aed|gbp|cny|€|\$|£|¥|د\.م|درهم))?|(?:^|[^\d])(\d{1,6})\s*(?:dh|dhs|mad|eur|usd|sar|aed|gbp|cny|€|\$|£|¥|د\.م|درهم)\b/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const raw = (m[1] || m[2] || "").replace(",", ".");
    const val = r2(Number(raw));
    if (Number.isFinite(val) && val > 0 && val < 500000) {
      matches.push({ val, hasDec: Boolean(m[1]), hasCur: /(?:dh|mad|eur|usd|sar|aed|gbp|cny|€|\$|£|¥|د\.م|درهم)/i.test(m[0]) });
    }
  }
  return matches;
}

const TOTAL_LINE_RE = /\b(total(?:\s*ttc|\s*a\s*payer|\s*net)?|net\s*a\s*payer|a\s*payer|montant(?:\s*ttc)?|ttc|grand\s*total|balance\s*due|amount\s*due|sum|somme|tot)\b|الإجمالي|المجموع|الصافي|المبلغ\s*المطلوب|المستحق/i;
const IGNORE_TOTAL_RE = /\b(tva|tax|vat|sous[- ]?total|subtotal|remise|discount|rendu|monnaie|change|cash\s*tendered|especes|recu|tel|fax|ice|rc|if|patente|siret|ticket|caisse|card|carte\s*\*)\b|ضريبة|الباقي|تخفيض/i;
const HEADER_SKIP_RE = /^(?:tel|tél|fax|ice|rc|if|cnss|patente|siret|tv[ae]|www\.|http|ticket|caisse|date|heure|time|merci|thank|bienvenue|welcome|client|serveur|adresse|bp\s|\d+[\s/-]+\d+)/i;

export function parseReceiptPayload(rawPayload, categories = DEFAULT_CATEGORIES, catLabel = (k) => k) {
  const txt = String(rawPayload || "").trim();
  if (!txt) return null;

  // 1. Try ZATCA-style TLV Base64 QR (Tag 1=Seller, 3=Timestamp, 4=Total)
  if (/^[A-Za-z0-9+/=]{16,}$/.test(txt) && !/\s/.test(txt)) {
    try {
      const bin = atob(txt);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dec = new TextDecoder("utf-8", { fatal: false });
      let pos = 0;
      const tags = {};
      while (pos + 2 <= bytes.length) {
        const tag = bytes[pos], len = bytes[pos + 1];
        pos += 2;
        if (pos + len > bytes.length) break;
        tags[tag] = dec.decode(bytes.slice(pos, pos + len));
        pos += len;
      }
      const amt = r2(Number(String(tags[4] || "").replace(",", ".")));
      if (amt > 0) {
        const date = parseReceiptDateCandidate(tags[3] || "");
        const merchant = String(tags[1] || "").trim().slice(0, 60);
        const catKey = merchant ? guessCategory(merchant, categories, catLabel) : null;
        return { amount: amt, date, merchant, catKey, confidence: "high", source: "qr" };
      }
    } catch { /* fall through */ }
  }

  // 2. Try JSON QR payload
  if (txt.startsWith("{") && txt.endsWith("}")) {
    try {
      const obj = JSON.parse(txt);
      const amt = r2(Number(obj.total ?? obj.amount ?? obj.montant ?? obj.ttc ?? 0));
      const date = parseReceiptDateCandidate(obj.date || obj.timestamp || "");
      const merchant = String(obj.merchant || obj.seller || obj.store || obj.name || "").trim().slice(0, 60);
      if (amt > 0 || date || merchant) {
        const catKey = merchant ? guessCategory(merchant, categories, catLabel) : null;
        return { amount: amt > 0 ? amt : null, date, merchant, catKey, confidence: amt > 0 ? "high" : "medium", source: "qr" };
      }
    } catch { /* fall through */ }
  }

  // 3. Try URL query parameters (?total=120.50&date=2026-12-01)
  if (/^https?:\/\//i.test(txt)) {
    try {
      const u = new URL(txt);
      const amt = r2(Number(u.searchParams.get("total") || u.searchParams.get("amount") || u.searchParams.get("montant") || u.searchParams.get("amt") || 0));
      const date = parseReceiptDateCandidate(u.searchParams.get("date") || "");
      if (amt > 0 || date) {
        return { amount: amt > 0 ? amt : null, date, merchant: u.hostname.replace(/^www\./, ""), catKey: null, confidence: amt > 0 ? "high" : "low", source: "qr" };
      }
    } catch { /* fall through */ }
  }

  return parseReceiptText(txt, categories, catLabel);
}

export function parseReceiptText(rawText, categories = DEFAULT_CATEGORIES, catLabel = (k) => k) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  if (!lines.length) {
    return { amount: null, date: null, merchant: "", catKey: null, confidence: "none", source: "ocr" };
  }

  let bestAmount = null;
  let confidence = "low";
  let foundDate = null;

  // Date search
  for (const line of lines) {
    if (!foundDate) {
      const d = parseReceiptDateCandidate(line);
      if (d) foundDate = d;
    }
  }

  // Pass 1: Total keyword lines (prefer last/bottom matching total line as receipts put grand total near bottom)
  const totalCandidates = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (TOTAL_LINE_RE.test(line) && !IGNORE_TOTAL_RE.test(line)) {
      let amts = extractAmountsFromLine(line);
      if (!amts.length && i + 1 < lines.length && !IGNORE_TOTAL_RE.test(lines[i + 1])) {
        amts = extractAmountsFromLine(lines[i + 1]);
      }
      for (const a of amts) {
        totalCandidates.push({ val: a.val, score: (a.hasCur ? 3 : 0) + (a.hasDec ? 2 : 0) + i * 0.01 });
      }
    }
  }
  if (totalCandidates.length) {
    totalCandidates.sort((a, b) => b.score - a.score || b.val - a.val);
    bestAmount = totalCandidates[0].val;
    confidence = "high";
  }

  // Pass 2: Currency-tagged decimal numbers outside ignored lines
  if (!(bestAmount > 0)) {
    const curCandidates = [];
    for (let i = 0; i < lines.length; i++) {
      if (IGNORE_TOTAL_RE.test(lines[i])) continue;
      for (const a of extractAmountsFromLine(lines[i])) {
        if (a.hasCur || (a.hasDec && i >= Math.floor(lines.length * 0.35))) {
          curCandidates.push({ val: a.val, score: (a.hasCur ? 5 : 1) + (i / lines.length) });
        }
      }
    }
    if (curCandidates.length) {
      curCandidates.sort((a, b) => b.score - a.score || b.val - a.val);
      bestAmount = curCandidates[0].val;
      confidence = "medium";
    }
  }

  // Pass 3: Largest reasonable decimal amount across receipt
  if (!(bestAmount > 0)) {
    const allDec = [];
    for (const line of lines) {
      if (IGNORE_TOTAL_RE.test(line)) continue;
      for (const a of extractAmountsFromLine(line)) {
        if (a.hasDec) allDec.push(a.val);
      }
    }
    if (allDec.length) {
      allDec.sort((a, b) => b - a);
      bestAmount = allDec[0];
      confidence = "low";
    }
  }

  // Merchant header guess: first clean non-numeric descriptive line in top 5 lines
  let merchant = "";
  for (const line of lines.slice(0, 6)) {
    const cleaned = line.replace(/^[*#=\-_.\s]+|[*#=\-_.\s]+$/g, "").trim();
    if (cleaned.length < 3 || cleaned.length > 48) continue;
    if (HEADER_SKIP_RE.test(cleaned)) continue;
    if (!/\p{L}/u.test(cleaned)) continue;
    const digitRatio = (cleaned.match(/\d/g) || []).length / cleaned.length;
    if (digitRatio > 0.35) continue;
    merchant = cleaned;
    break;
  }

  const fullText = lines.slice(0, 12).join(" ");
  const catKey = guessCategory(`${merchant} ${fullText}`, categories, catLabel) || null;

  return {
    amount: bestAmount > 0 ? bestAmount : null,
    date: foundDate,
    merchant,
    catKey,
    confidence,
    source: "ocr",
  };
}

export async function preprocessReceiptCanvas(blob) {
  if (typeof document === "undefined") return blob;
  const img = new Image();
  const url = URL.createObjectURL(blob);
  try {
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = () => rej(new Error("IMG_LOAD_ERR"));
      img.src = url;
    });
    const maxDim = 1400;
    const scale = Math.min(2, maxDim / Math.max(img.width || 1, img.height || 1));
    const w = Math.max(1, Math.round((img.width || 600) * (scale > 1 ? Math.min(scale, 1.5) : scale)));
    const h = Math.max(1, Math.round((img.height || 800) * (scale > 1 ? Math.min(scale, 1.5) : scale)));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return blob;
    ctx.drawImage(img, 0, 0, w, h);

    // Grayscale + high-contrast stretch for crisp thermal ink detection
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      // Boost contrast around mid-tone
      const stretched = Math.max(0, Math.min(255, Math.round((lum - 128) * 1.45 + 128)));
      d[i] = d[i + 1] = d[i + 2] = stretched;
    }
    ctx.putImageData(imgData, 0, 0);
    return await new Promise((res) => canvas.toBlob((out) => res(out || blob), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function tryNativeDetectors(blob, categories, catLabel) {
  if (typeof createImageBitmap !== "function") return null;
  let bmp = null;
  try {
    bmp = await createImageBitmap(blob);
    if (typeof window !== "undefined" && typeof window.BarcodeDetector === "function") {
      try {
        const bd = new window.BarcodeDetector({ formats: ["qr_code"] });
        const codes = await bd.detect(bmp);
        for (const c of codes || []) {
          const parsed = parseReceiptPayload(c.rawValue, categories, catLabel);
          if (parsed && (parsed.amount > 0 || parsed.date || parsed.merchant)) return parsed;
        }
      } catch { /* ignore unsupported barcode format */ }
    }
    if (typeof window !== "undefined" && typeof window.TextDetector === "function") {
      try {
        const td = new window.TextDetector();
        const blocks = await td.detect(bmp);
        const text = (blocks || []).map((b) => b.rawValue).filter(Boolean).join("\n");
        if (text.trim()) {
          const parsed = parseReceiptText(text, categories, catLabel);
          if (parsed.amount > 0 || parsed.date || parsed.merchant) return parsed;
        }
      } catch { /* ignore */ }
    }
  } catch {
    /* ignore */
  } finally {
    bmp?.close?.();
  }
  return null;
}

async function loadTesseract() {
  if (!tesseractModPromise) {
    tesseractModPromise = import(TESSERACT_CDN).catch((err) => {
      tesseractModPromise = null;
      throw err;
    });
  }
  return tesseractModPromise;
}

export async function scanReceiptImage(blob, { lang = "fr", categories = DEFAULT_CATEGORIES, catLabel = (k) => k, onProgress, allowRemoteEngine = true } = {}) {
  if (!blob) return null;

  // Step 1: Zero-network instant native QR / Text detector
  const nativeHit = await tryNativeDetectors(blob, categories, catLabel);
  if (nativeHit && nativeHit.amount > 0) return nativeHit;

  if (!allowRemoteEngine) {
    return nativeHit || null;
  }

  // Step 2: On-device Tesseract.js WASM OCR (image stays 100% in browser RAM)
  let Tess = null;
  try {
    Tess = await loadTesseract();
  } catch {
    if (nativeHit) return nativeHit;
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    const err = new Error(offline ? "OCR_OFFLINE" : "OCR_UNAVAILABLE");
    err.code = offline ? "OCR_OFFLINE" : "OCR_UNAVAILABLE";
    throw err;
  }

  const createWorker = Tess?.createWorker || Tess?.default?.createWorker;
  if (typeof createWorker !== "function") {
    const err = new Error("OCR_UNAVAILABLE");
    err.code = "OCR_UNAVAILABLE";
    throw err;
  }

  const prepped = await preprocessReceiptCanvas(blob).catch(() => blob);
  const ocrLangs = (lang === "ar" || lang === "ma") ? "eng+fra+ara" : lang === "es" ? "spa+eng" : "fra+eng";
  let worker = null;
  try {
    worker = await createWorker(ocrLangs, 1, {
      logger: (m) => {
        if (typeof onProgress === "function" && m?.status) {
          onProgress(m.progress ?? 0, m.status);
        }
      },
    });
    const res = await worker.recognize(prepped);
    const parsed = parseReceiptText(res?.data?.text || "", categories, catLabel);
    if ((!parsed.amount && nativeHit?.amount) || (!parsed.date && nativeHit?.date) || (!parsed.merchant && nativeHit?.merchant)) {
      return {
        amount: parsed.amount || nativeHit?.amount || null,
        date: parsed.date || nativeHit?.date || null,
        merchant: parsed.merchant || nativeHit?.merchant || "",
        catKey: parsed.catKey || nativeHit?.catKey || null,
        confidence: parsed.amount ? parsed.confidence : (nativeHit?.confidence || "low"),
        source: parsed.amount ? "ocr" : "qr",
      };
    }
    return parsed;
  } catch (err) {
    if (nativeHit) return nativeHit;
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    const out = new Error(offline ? "OCR_OFFLINE" : (err?.message || "OCR_FAILED"));
    out.code = offline ? "OCR_OFFLINE" : "OCR_FAILED";
    throw out;
  } finally {
    await worker?.terminate?.().catch(() => {});
  }
}
