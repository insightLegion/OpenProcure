// Account page of design A: sign in by an emailed link, alerts on saved searches, channels (API: app/alerts.py).
const H = { "X-Requested-With": "OpenProcure", "Content-Type": "application/json" };   // the API's CSRF check
const CHANNELS = { email: "Email", whatsapp: "WhatsApp", telegram: "Telegram" };
const FREQ = { instant: "At each update (about every 15 minutes)", daily: "Once a day", weekly: "Once a week" };
let me = null;

async function call(path, method = "GET", body) {
  const r = await fetch(OP.api(path), { method, headers: H, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(typeof d.detail === "string" ? d.detail : d.detail?.[0]?.msg || r.statusText), { status: r.status });
  return d;
}
function say(text, bad = false) {
  const n = $("#notice");
  n.textContent = text; n.hidden = !text; n.classList.toggle("bad", bad);
}
const show = (id) => { for (const s of ["unsub", "signin", "account"]) $(`#${s}`).hidden = s !== id; };
const options = (map, cur, ok = () => true) => Object.entries(map).map(([v, label]) =>
  `<option value="${v}"${v === cur ? " selected" : ""}${ok(v) ? "" : " disabled"}>${esc(label)}${ok(v) ? "" : " (add it below first)"}</option>`).join("");
const hasChannel = (c) => c === "email" || me.contacts.some((x) => x.channel === c);
// "q=road&status=open&state=Assam" -> "road · open · Assam"
const describe = (qs) => [...new URLSearchParams(qs)].filter(([k]) => k !== "sort")
  .map(([k, v]) => k === "min_value" ? `from ${rupees(+v)}` : k === "max_value" ? `to ${rupees(+v)}` : v).join(" · ") || "All tenders";

// ---- start: a sign-in link (#token=), an unsubscribe link (?unsubscribe=), or "Alert me" from the search (?new=) ----
async function start() {
  const u = new URLSearchParams(location.search), token = new URLSearchParams(location.hash.slice(1)).get("token");
  if (u.has("new")) localStorage.setItem("op-new-alert", JSON.stringify({ query: u.get("new"), name: u.get("name") || "My search" }));
  const unsub = u.get("unsubscribe");
  history.replaceState(null, "", location.pathname + (unsub ? `?unsubscribe=${encodeURIComponent(unsub)}` : ""));   // the token leaves the address bar
  if (unsub) {
    show("unsub");
    $("#unsub-go").onclick = async () => {
      try { const r = await call(`unsubscribe?t=${encodeURIComponent(unsub)}`, "POST"); say(`The alert “${r.name}” is stopped. You get no more messages from it.`); $("#unsub").hidden = true; }
      catch (e) { say(`The alert did not stop: ${e.message}.`, true); }
    };
    return;
  }
  if (token) {
    try { await call(`auth/verify?token=${encodeURIComponent(token)}`); }
    catch (e) { say(`${e.message[0].toUpperCase()}${e.message.slice(1)}.`, true); }
  }
  try { me = await call("me"); }
  catch (e) {
    if (e.status === 401) { show("signin"); return; }
    say(`The page could not read your account: ${e.message}.`, true); return;
  }
  show("account");
  await render();
}

async function render() {
  $("#email").textContent = me.email;
  $("#dry").hidden = !me.dry_run;
  const wa = me.contacts.find((c) => c.channel === "whatsapp"), tg = me.contacts.find((c) => c.channel === "telegram");
  $("#ch-email").textContent = me.email;
  $("#ch-whatsapp").innerHTML = wa
    ? `+${esc(wa.address)}, agreed on ${esc(fmtDate(wa.opted_in_at))}. <button type="button" class="linkbtn" data-remove="whatsapp">Remove</button>`
    : `<form id="wa-form" class="inline">
        <label class="field">Number with country code<input name="address" type="tel" required maxlength="30" placeholder="+91 98765 43210" autocomplete="tel"></label>
        <label class="agree"><input type="checkbox" name="opt_in" required> I agree to get tender alerts from OpenProcure on WhatsApp.</label>
        <button type="submit" class="btn">Add WhatsApp</button></form>`;
  $("#ch-telegram").innerHTML = tg
    ? `Connected. <button type="button" class="linkbtn" data-remove="telegram">Remove</button>`
    : me.telegram_link ? `<a href="${esc(me.telegram_link)}" target="_blank" rel="noopener">Open the bot in Telegram and press Start</a>. Then reload this page. The link works for one day.`
    : "Telegram alerts are not set up on this server yet.";
  const pending = JSON.parse(localStorage.getItem("op-new-alert") || "null");
  $("#new").hidden = !pending;
  if (pending) {
    const f = $("#new-form");
    f.alertname.value = pending.name; $("#new-query").textContent = `Search: ${describe(pending.query)}`;
    f.channel.innerHTML = options(CHANNELS, "email", hasChannel); f.frequency.innerHTML = options(FREQ, "daily");
  }
  const list = await call("alerts");
  $("#alerts").innerHTML = list.length ? list.map((a) => `<li class="card" data-id="${a.id}">
    <form class="alert-form">
      <label class="field">Name<input name="alertname" required maxlength="100" value="${esc(a.name)}"></label>
      <p class="query">Search: ${esc(describe(a.query))}. <a href="${esc(a.link)}">Open the search</a></p>
      <div class="pick">
        <label class="field">Send by <select name="channel">${options(CHANNELS, a.channel, (c) => c === a.channel || hasChannel(c))}</select></label>
        <label class="field">How often <select name="frequency">${options(FREQ, a.frequency)}</select></label>
        <label class="agree"><input type="checkbox" name="active"${a.active ? " checked" : ""}> On</label>
      </div>
      <p class="note">${a.last_sent_at ? `Last message ${esc(fmtDate(a.last_sent_at, true))}.` : "No message yet."}</p>
      <div class="actions">
        <button type="submit" class="btn solid">Save</button>
        <button type="button" class="btn" data-act="test">Show a sample</button>
        <button type="button" class="btn" data-act="delete">Delete</button>
      </div>
      <pre class="sample-msg" hidden></pre>
    </form></li>`).join("")
    : `<li class="empty">You have no alerts. <a href="./">Search for tenders</a>, then press “Alert me”.</li>`;
}

// ---- events -------------------------------------------------------------------------------------------------------
const act = (fn) => async (e) => { if (e.type === "submit") e.preventDefault(); try { await fn(e); } catch (err) { say(`${err.message[0].toUpperCase()}${err.message.slice(1)}.`, true); } };

$("#signin-form").addEventListener("submit", act(async (e) => {
  const r = await call("auth/request", "POST", { email: e.target.email.value });
  say("We sent a sign-in link. Look in your email. The link works for 15 minutes.");
  if (r.dev_link) $("#notice").insertAdjacentHTML("beforeend", ` Test server: <a href="${esc(r.dev_link)}">open the link</a>.`);
}));
$("#logout").addEventListener("click", act(async () => { await call("auth/logout", "POST"); me = null; show("signin"); say("You are signed out."); }));
$("#delete-me").addEventListener("click", act(async () => {
  if (!confirm("Delete your account, your alerts and your channels? You cannot undo this.")) return;
  await call("me", "DELETE"); me = null; show("signin"); say("Your account and all its data are deleted.");
}));
$("#new-form").addEventListener("submit", act(async (e) => {
  const f = e.target, pending = JSON.parse(localStorage.getItem("op-new-alert"));
  await call("alerts", "POST", { name: f.alertname.value, query: pending.query, channel: f.channel.value, frequency: f.frequency.value });
  localStorage.removeItem("op-new-alert");
  say(`The alert “${f.alertname.value}” is made.`);
  await render();
}));
$("#new-cancel").addEventListener("click", () => { localStorage.removeItem("op-new-alert"); $("#new").hidden = true; });
$("#alerts").addEventListener("submit", act(async (e) => {
  const f = e.target, id = f.closest("[data-id]").dataset.id;
  await call(`alerts/${id}`, "PATCH", { name: f.alertname.value, channel: f.channel.value, frequency: f.frequency.value, active: f.active.checked });
  say(`The alert “${f.alertname.value}” is saved.`);
}));
$("#alerts").addEventListener("click", act(async (e) => {
  const b = e.target.closest("[data-act]"); if (!b) return;
  const li = b.closest("[data-id]"), id = li.dataset.id;
  if (b.dataset.act === "delete") {
    if (!confirm("Delete this alert?")) return;
    await call(`alerts/${id}`, "DELETE"); say("The alert is deleted."); await render(); return;
  }
  const r = await call(`alerts/${id}/test`, "POST"), pre = li.querySelector(".sample-msg");
  pre.textContent = `A sample with the tenders of the last 7 days. Nothing was sent.\n\n${r.text}`;
  pre.hidden = false;
}));
$("#account").addEventListener("submit", act(async (e) => {
  if (e.target.id !== "wa-form") return;
  await call("me/contacts", "POST", { channel: "whatsapp", address: e.target.address.value, opt_in: e.target.opt_in.checked });
  me = await call("me"); say("WhatsApp is added."); await render();
}));
$("#account").addEventListener("click", act(async (e) => {
  const b = e.target.closest("[data-remove]"); if (!b) return;
  await call(`me/contacts/${b.dataset.remove}`, "DELETE");
  me = await call("me"); say(`${CHANNELS[b.dataset.remove]} is removed.`); await render();
}));

// the theme switch, as on the search page
function paintMode() {
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === document.documentElement.dataset.theme);
}
document.querySelector(".mode").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]"); if (!b) return;
  document.documentElement.dataset.theme = b.dataset.mode; localStorage.setItem("op-theme", b.dataset.mode); paintMode();
});
paintMode();
start();
