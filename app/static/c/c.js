// Design C: one command line ("road status:open state:assam min:50l"), a dense table, keys to move.
let meta = null, rows = [], sel = -1, page = 1, total = 0;

// "50l" -> 5000000, "2cr" -> 20000000, "75000" -> 75000
function amount(s) {
  const m = /^(\d+(?:\.\d+)?)(l|lakh|cr|crore)?$/i.exec(s); if (!m) return null;
  const u = (m[2] || "").toLowerCase();
  return Math.round(m[1] * (u.startsWith("c") ? 1e7 : u.startsWith("l") ? 1e5 : 1));
}
const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, "");
function parse(cmd) {
  const p = new URLSearchParams(), words = [];
  for (const tok of cmd.match(/\S+:"[^"]*"|\S+/g) || []) {
    const m = /^(status|state|cat|min|max|sort|buyer|winner):(.+)$/i.exec(tok);
    if (!m) { words.push(tok); continue; }
    const k = m[1].toLowerCase(), v = m[2].replace(/^"|"$/g, "");
    if (k === "state") { const st = [...new Set(meta.sources.map((s) => s.state))].find((s) => norm(s).startsWith(norm(v))); if (st) p.append("state", st); }
    else if (k === "cat") p.append("category", v[0].toUpperCase() + v.slice(1).toLowerCase());
    else if (k === "min" || k === "max") { const n = amount(v); if (n != null) p.set(`${k}_value`, n); }
    else if (k === "buyer") p.set("org", v);
    else p.set(k, v.toLowerCase());
  }
  if (words.length) p.set("q", words.join(" "));
  return p;
}

function line(t, i) {
  const d = daysLeft(t), won = t.winner || t.award_value != null;
  const tag = d != null ? `<span class="tag ${d < 3 ? "soon" : "open"}">${d === 0 ? "Closes today" : `${d} days left`}</span>`
    : won ? `<span class="tag won">Awarded</span>` : `<span class="tag">${t.stage === "Cancelled" ? "Cancelled" : "Closed"}</span>`;
  const st = meta.sources.find((s) => s.source === t.source);
  return `<tr style="--i:${i}" data-i="${i}" aria-selected="false">
    <td>${tag}</td>
    <td class="mono">${fmtDate(t.closing)}</td>
    <td><div class="tt">${esc(t.title || "Untitled tender")}</div><div class="by">${esc(t.org || "")}</div></td>
    <td class="by">${esc(st?.state || "")}<br><span class="mono">${esc(t.source === "gem" ? t.ref_no : t.tender_id)}</span></td>
    <td class="num">${rupees(t.estimate)}</td>
    <td class="num ${won ? "won-t" : ""}">${rupees(t.award_value)}</td>
    <td class="num">${t.bids ?? ""}</td>
    <td class="mono">${fmtDate(t.published)}</td></tr>`;
}

async function run() {
  const cmd = new URLSearchParams(location.search).get("cmd") || "";
  $("#q").value = cmd;
  for (const sel of document.querySelectorAll("[data-tok]")) {
    const v = tok(cmd, sel.dataset.tok).toLowerCase(), st = sel.dataset.tok === "state";
    sel.value = v ? ([...sel.options].find((o) => o.value && (st ? norm(o.value).startsWith(norm(v)) : o.value.toLowerCase() === v))?.value ?? "") : "";
    sel.classList.toggle("on", !!sel.value);
  }
  if (!rows.length) $("#rows").innerHTML = Array.from({ length: 8 }, () => `<tr class="skel">${"<td><div></div></td>".repeat(8)}</tr>`).join("");
  const p = parse(cmd); p.set("page", page); p.set("size", 50);
  if (new URLSearchParams(location.search).get("exact")) p.set("exact", "1");
  const sort = p.get("sort") || "newest";
  for (const b of document.querySelectorAll("[data-sort]")) b.setAttribute("aria-pressed", b.dataset.sort === sort);
  document.body.classList.add("loading");
  const t0 = performance.now();
  let data;
  try { data = await OP.search(p); } catch (e) {
    $("#rows").innerHTML = `<tr class="empty"><td colspan="8">The search did not run: ${esc(e.message)}</td></tr>`; return;
  } finally { document.body.classList.remove("loading"); }
  rows = data.rows; total = data.total; sel = -1;
  $("#fix").innerHTML = OP.fixNote(data, `?cmd=${encodeURIComponent(cmd)}&exact=1`); $("#fix").hidden = !data.fixed;
  $("#rows").innerHTML = rows.map(line).join("") || `<tr class="empty"><td colspan="8">No tenders match. Remove a filter.</td></tr>`;
  const from = (page - 1) * 50;
  $("#status").textContent = total ? `${from + 1}–${from + rows.length} of ${total.toLocaleString("en-IN")}${data.capped ? "+" : ""} in ${Math.round(performance.now() - t0)} ms` : "0 tenders";
  $("#prev").disabled = page <= 1; $("#next").disabled = from + rows.length >= total || page >= 200;
  $(".tablewrap").scrollTop = 0;
}
const tok = (cmd, k) => (new RegExp(`(?:^|\\s)${k}:("[^"]*"|\\S+)`, "i").exec(cmd) || [])[1]?.replace(/"/g, "") || "";
// A toolbar choice rewrites its filter word in the search line, so the line and the toolbar never disagree.
function setTok(k, v) {
  let c = $("#q").value.replace(new RegExp(`(?:^|\\s)${k}:("[^"]*"|\\S+)`, "gi"), " ").replace(/\s+/g, " ").trim();
  if (v) c += ` ${k}:${/\s/.test(v) ? `"${v}"` : v}`;
  go(c.trim());
}
function go(cmd) { page = 1; history.pushState(null, "", cmd ? `?cmd=${encodeURIComponent(cmd)}` : location.pathname); run(); }
function pick(i, open) {
  if (!rows.length) return;
  sel = Math.max(0, Math.min(rows.length - 1, i));
  for (const tr of $("#rows").children) tr.setAttribute("aria-selected", tr.dataset.i == sel);
  $(`#rows tr[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  if (open || !$("#panel").hidden) show(rows[sel]);
}
async function show(r) {
  const pn = $("#panel"); pn.hidden = false;
  pn.innerHTML = `<p class="mono">Reading ${esc(r.tender_id)}</p>`;
  const t = await OP.tender(r.source, r.tender_id);
  if (!t) { pn.innerHTML = "<p>This tender is not in the index any more.</p>"; return; }
  const facts = [["Buyer", t.org], ["Office", t.dept], ["Portal", meta.sources.find((s) => s.source === t.source)?.label],
    ["Tender ID", t.tender_id], ["Reference", t.ref_no], ["Category", [t.category, t.product].filter(Boolean).join(", ")],
    ["Location", t.location], ["Published", fmtDate(t.published, true)], ["Bids close", fmtDate(t.closing, true)],
    ["Estimate", rupees(t.estimate)], ["EMD", rupees(t.emd)], ["Bids", t.bids], ["Winner", t.winner],
    [t.source === "gem" ? "L1 offer" : "Award", rupees(t.award_value)], ["Contract date", fmtDate(t.awarded_on)],
    ...Object.entries(t.details || {})].filter(([, v]) => v !== "" && v != null);
  pn.innerHTML = `<button type="button" class="x" aria-label="Close">×</button>
    <h2 id="p-title">${esc(t.title || "Untitled tender")}</h2>
    <dl>${facts.map(([k, v]) => `<dt>${esc(k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()))}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    ${t.bids_list?.length ? `<h3>Bids</h3><table>${t.bids_list.map((b) => `<tr class="${/Accepted/.test(b.status) && /AOC/.test(b.status) ? "win" : ""}"><td>${esc(b.bidder)}</td><td>${esc(b.status)}</td><td>${b.stats ? `${b.stats.wins}/${b.stats.tenders} won` : ""}</td></tr>`).join("")}</table>` : ""}
    ${/^https?:\/\//.test(t.url || "") ? `<p><a href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal</a></p>` : ""}`;
}
function close() { $("#panel").hidden = true; $(`#rows tr[data-i="${sel}"]`)?.focus?.(); }

$("#cmd").addEventListener("submit", (e) => { e.preventDefault(); go($("#q").value.trim()); $("#q").blur(); });
$("#toolbar").addEventListener("change", (e) => { const sel = e.target.closest("[data-tok]"); if (sel) setTok(sel.dataset.tok, sel.value); });
$("#clear").onclick = () => go("");
document.querySelector("thead").addEventListener("click", (e) => {
  const b = e.target.closest("[data-sort]"); if (!b) return;
  setTok("sort", b.dataset.sort);
});
$("#rows").addEventListener("click", (e) => { const tr = e.target.closest("tr[data-i]"); if (tr) pick(+tr.dataset.i, true); });
$("#panel").addEventListener("click", (e) => { if (e.target.closest(".x")) close(); });
$("#prev").onclick = () => { page--; run(); };
$("#next").onclick = () => { page++; run(); };
addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") { if (e.key === "Escape") e.target.blur(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (/^(BUTTON|A|SELECT)$/.test(e.target.tagName) && (e.key === "Enter" || e.key === " ")) return;
  const k = { "/": () => $("#q").focus(), j: () => pick(sel + 1), k: () => pick(sel - 1), ArrowDown: () => pick(sel + 1), ArrowUp: () => pick(sel - 1),
    Enter: () => sel >= 0 && pick(sel, true), o: () => sel >= 0 && pick(sel, true), Escape: close,
    n: () => !$("#next").disabled && $("#next").click(), p: () => !$("#prev").disabled && $("#prev").click() }[e.key];
  if (k) { e.preventDefault(); k(); }
});
addEventListener("popstate", () => { page = 1; run(); });

OP.meta().then((m) => {
  meta = m;
  $("#st").insertAdjacentHTML("beforeend", [...new Set(m.sources.map((s) => s.state))].sort().map((s) => `<option>${esc(s)}</option>`).join(""));
  $("#clock").textContent = OP.static ? `sample of ${m.sample.toLocaleString("en-IN")}` : m.synced_at ? `synced ${ago(m.synced_at)}` : "";
  run();
});
