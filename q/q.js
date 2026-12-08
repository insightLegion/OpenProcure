// Design Q "Hindi": the interface in Hindi; the tender data stays in English as the portals publish it (lang="en" on it).
// The URL holds the search with the API names. Laid out like a bahi khata: date, particulars, amount.
const KEYS = ["q", "status", "state", "source", "category", "min_value", "max_value", "published_from", "published_to", "org", "sort", "exact"];
const SIZE = 25;
let meta = null, page = 1, saidHindi = "";

// ---------- Hindi numbers and dates ----------
const MONTHS = ["जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर"];
const nf = (n) => Number(n).toLocaleString("en-IN");
// ₹ in Indian units, in Hindi: 4,20,00,000 -> "₹4.2 करोड़", 23,00,000 -> "₹23 लाख", 48,500 -> "₹48,500"
function hiRupees(n) {
  if (n == null || n === "") return "";
  const two = (x) => x.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (n >= 1e7) return `₹${two(n / 1e7)} करोड़`;
  if (n >= 1e5) return `₹${two(n / 1e5)} लाख`;
  return "₹" + nf(n);
}
// "2026-12-07T15:00:00" (Indian time) -> "7 दिसंबर 2026", with time: "7 दिसंबर 2026, 15:00 बजे"
const IST = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function parts(s) { const o = {}; for (const p of IST.formatToParts(ist(s))) o[p.type] = p.value; return o; }
function hiDate(s, time) {
  if (!s) return "";
  const p = parts(s);
  return `${+p.day} ${MONTHS[p.month - 1]} ${p.year}${time ? `, ${p.hour}:${p.minute} बजे` : ""}`;
}
function selftest() {
  const t = [[hiRupees(42000000), "₹4.2 करोड़"], [hiRupees(2300000), "₹23 लाख"], [hiRupees(48500), "₹48,500"], [hiRupees(100000), "₹1 लाख"],
    [hiRupees(null), ""], [hiDate("2026-12-07"), "7 दिसंबर 2026"], [hiDate("2026-02-01T15:00:00", true), "1 फ़रवरी 2026, 15:00 बजे"],
    [hiDate("2026-12-31T23:30:00+05:30"), "31 दिसंबर 2026"], [hindiWords("सड़क मरम्मत").q, "road repair"], [hindiWords("road").q, "road"]];
  let ok = 0;
  for (const [got, want] of t) { console.assert(got === want, `got ${got}, want ${want}`); if (got === want) ok++; }
  console.log(`q.js self-check: ${ok} of ${t.length} pass`);
}

// Common Hindi work words -> the English word the portals use. Small on purpose: the rest must be typed in English.
const WORDS = { "सड़क": "road", "सड़कें": "road", "सडक": "road", "पुल": "bridge", "पुलिया": "culvert", "भवन": "building", "इमारत": "building",
  "नाली": "drain", "नाला": "drain", "पानी": "water", "जल": "water", "पाइप": "pipe", "स्कूल": "school", "विद्यालय": "school",
  "अस्पताल": "hospital", "बिजली": "electrical", "सौर": "solar", "सोलर": "solar", "मरम्मत": "repair", "निर्माण": "construction",
  "सफ़ाई": "cleaning", "सफाई": "cleaning", "फ़र्नीचर": "furniture", "फर्नीचर": "furniture", "कंप्यूटर": "computer", "दवा": "medicine",
  "दवाई": "medicine", "वाहन": "vehicle", "तालाब": "pond", "नहर": "canal", "शौचालय": "toilet" };
function hindiWords(text) {
  const from = [];
  const q = text.normalize("NFC").replace(/[\p{Script=Devanagari}]+/gu, (w) => WORDS[w] ? (from.push(`“${w}” की जगह “${WORDS[w]}”`), WORDS[w]) : w).trim();
  return { q, from };
}

// ---------- words ----------
const CAT = { Works: "कार्य", Goods: "माल", Services: "सेवाएँ" };
const STATUS = { open: "खुली", awarded: "आवंटित", closed: "बंद", cancelled: "रद्द" };
const stateOf = (src) => meta?.sources.find((s) => s.source === src)?.state;

// ---------- URL ----------
function current() {
  const u = new URLSearchParams(location.search), p = new URLSearchParams();
  for (const k of KEYS) for (const v of u.getAll(k)) if (v) p.append(k, v);
  return p;
}
function set(change) {
  const p = current();
  for (const [k, v] of Object.entries(change)) { p.delete(k); if (v) p.set(k, v); }
  p.delete("exact");
  history.pushState(null, "", [...p].length ? `?${p}` : location.pathname);
  page = 1; run();
}

// ---------- rows ----------
function when(t) {
  const n = daysLeft(t), day = n != null ? t.closing : t.published;
  if (!day) return `<span class="when"><b>?</b><small>तिथि नहीं दी गई</small></span>`;
  const p = parts(day);
  const label = n == null ? "प्रकाशित" : n === 0 ? "आज अंतिम दिन" : n === 1 ? "कल अंतिम दिन" : `${n} दिन बाकी`;
  return `<span class="when${n != null ? " open" : ""}"><span class="sr">${n != null ? "अंतिम तिथि" : "प्रकाशन तिथि"}:</span><b>${+p.day}</b><small>${MONTHS[p.month - 1]} ${p.year}</small><i>${label}</i></span>`;
}
function status(t) {
  if (daysLeft(t) != null) return `<span class="st open">खुली</span>`;
  if (t.winner || t.award_value != null) return `<span class="st won">आवंटित</span>`;
  if (t.stage === "Cancelled") return `<span class="st">रद्द</span>`;
  return `<span class="st">${t.closing ? "बंद" : "स्थिति नहीं दी गई"}</span>`;
}
function row(t) {
  const won = t.award_value != null, v = won ? t.award_value : t.estimate, gem = t.source === "gem";
  const en = (x) => `<span lang="en">${esc(x)}</span>`;
  const facts = [["अनुमानित लागत", hiRupees(t.estimate)], ["धरोहर राशि (EMD)", hiRupees(t.emd)], [gem ? "सबसे कम बोली" : "आवंटित राशि", hiRupees(t.award_value)],
    ["आवंटन तिथि", hiDate(t.awarded_on)], ["बोली की अंतिम तिथि", hiDate(t.closing, true)], ["बोली खुलने की तिथि", hiDate(t.opening, true)],
    ["प्रकाशन तिथि", hiDate(t.published)], ["प्राप्त बोलियाँ", t.bids != null ? nf(t.bids) : ""],
    ["क्रेता", t.org && en(t.org)], ["विभाग", t.dept && en(t.dept)], ["स्थान", t.location && en(t.location)], ["श्रेणी", t.category && (CAT[t.category] || en(t.category))],
    ["पोर्टल", en(meta.sources.find((s) => s.source === t.source)?.label || t.source)], ["निविदा आईडी", en(t.tender_id)], ["संदर्भ संख्या", t.ref_no && en(t.ref_no)]]
    .filter(([, x]) => x !== "" && x != null);
  const link = /^https?:\/\//.test(t.url || "") ? `<a class="portal" href="${esc(t.url)}" target="_blank" rel="noopener">पोर्टल पर निविदा देखें</a>` : "";
  return `<li><details><summary>
    ${when(t)}
    <span class="what"><span class="t" lang="en">${esc(t.title || "Untitled tender")}</span>
      <span class="who"><span lang="en">${esc([t.org, stateOf(t.source)].filter(Boolean).join(", "))}</span></span></span>
    <span class="amt">${v != null ? `<b>${hiRupees(v)}</b><small>${won ? (gem ? "सबसे कम बोली" : "आवंटित राशि") : "अनुमानित लागत"}</small>` : `<small>राशि नहीं दी गई</small>`}${status(t)}</span>
  </summary><div class="body"><dl>${facts.map(([k, x]) => `<div><dt>${k}</dt><dd>${x}</dd></div>`).join("")}</dl>${link}</div></details></li>`;
}

// ---------- search ----------
async function run(append = false) {
  const p = current();
  document.body.classList.toggle("searched", [...p].length > 0);
  const on = ["status", "state", "category", "min_value"].filter((k) => p.get(k)).length;
  $("#fcount").textContent = on ? `(${on} चालू)` : "";
  $("#q").value = p.get("q") || "";
  for (const k of ["status", "state", "category", "min_value", "sort"]) $(`#${k}`).value = p.get(k) || (k === "sort" ? "newest" : "");
  for (const b of document.querySelectorAll("[data-set]"))
    b.setAttribute("aria-pressed", Object.entries(JSON.parse(b.dataset.set)).every(([k, v]) => (p.get(k) || (k === "sort" ? "newest" : "")) === (v || (k === "sort" ? "newest" : ""))) && !p.get("q"));
  const s = new URLSearchParams(p);
  s.set("page", page); s.set("size", SIZE);
  if (!append) {
    $("#count").textContent = "खोज जारी है";
    $("#list").innerHTML = Array.from({ length: 6 }, () => `<li class="skel" aria-hidden="true"><span></span><span></span><span></span></li>`).join("");
    $("#ledger").setAttribute("aria-busy", "true");
  }
  let d;
  try { d = await OP.search(s); }
  catch (e) {
    $("#ledger").removeAttribute("aria-busy");
    $("#count").textContent = "खोज नहीं हो सकी";
    $("#list").innerHTML = `<li class="empty"><p>सर्वर से उत्तर नहीं मिला।</p><p>इंटरनेट कनेक्शन जाँचें और फिर से खोजें। कम शब्दों से भी खोज कर सकते हैं।</p></li>`;
    $("#more").hidden = true;
    return;
  }
  $("#ledger").removeAttribute("aria-busy");
  $("#count").textContent = `${nf(d.total)}${d.capped ? "+" : ""} निविदाएँ`;
  if (!append) {
    const notes = [];
    if (saidHindi) notes.push(`${esc(saidHindi)} खोजा गया।`);
    if (d.fixed) {
      const u = new URLSearchParams(location.search); u.set("q", d.fixed.from); u.set("exact", "1"); u.delete("page");
      notes.push(`<span lang="en"><b>${esc(d.fixed.to)}</b></span> के परिणाम दिखाए जा रहे हैं। <a href="?${esc(u)}">केवल “<span lang="en">${esc(d.fixed.from)}</span>” खोजें</a>`);
    }
    $("#fix").innerHTML = notes.join(" ");
    $("#fix").hidden = !notes.length;
    saidHindi = "";
  }
  const html = d.rows.map(row).join("");
  if (append) $("#list").insertAdjacentHTML("beforeend", html);
  else $("#list").innerHTML = html || `<li class="empty"><p>कोई निविदा नहीं मिली।</p><p>कम शब्दों से खोजें, या ऊपर से कोई फ़िल्टर हटाएँ।</p></li>`;
  $("#more").hidden = page * d.size >= d.total || page >= 200;
}

$("#search").addEventListener("submit", (e) => {
  e.preventDefault();
  const { q, from } = hindiWords($("#q").value);
  saidHindi = from.join(", ");
  set({ q });
});
$("#filters").addEventListener("change", (e) => set({ [e.target.name]: e.target.value }));
$("#filters").addEventListener("submit", (e) => e.preventDefault());
$("#quick").addEventListener("click", (e) => {
  const b = e.target.closest("[data-set]");
  if (b) set({ q: "", category: "", state: "", min_value: "", ...JSON.parse(b.dataset.set) });
});
$("#more").onclick = () => { page++; run(true); };
addEventListener("popstate", () => { page = 1; run(); });

if (matchMedia("(max-width: 640px)").matches) $("#fwrap").open = false;   // phones: filters fold away, the results come first

OP.meta().then((m) => {
  meta = m;
  const states = [...new Set(m.sources.map((s) => s.state))].sort();
  $("#state").insertAdjacentHTML("beforeend", states.map((s) => `<option value="${esc(s)}" lang="en">${esc(s)}</option>`).join(""));
  $("#category").insertAdjacentHTML("beforeend", m.categories.map((c) => `<option value="${esc(c)}">${esc(CAT[c] || c)}</option>`).join(""));
  $("#sub").textContent = `केंद्र और राज्यों के ${nf(m.sources.length)} पोर्टलों की ${nf(m.tenders)} निविदाएँ, एक जगह।`;
  if (OP.static) {
    $("#sample").hidden = false;
    $("#sample").textContent = `यह सार्वजनिक झलक केवल ${nf(m.sample)} निविदाओं के नमूने में खोजती है। सभी निविदाएँ S1D Labs के सर्वर पर खोजी जा सकती हैं।`;
  }
  if (new URLSearchParams(location.search).get("selftest")) selftest();
  run();
}).catch(() => { $("#count").textContent = "निविदाओं का डेटा लोड नहीं हुआ। पेज फिर से खोलें।"; });
