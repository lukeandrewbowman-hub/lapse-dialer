/**
 * LAPSE DIALER — back end (Google Sheets) for the CTM auto-dialer page.
 *
 * The dialer page (index.html, hosted on GitHub Pages) runs the real CTM
 * softphone, logged in as whoever is using it. This script is its back end:
 *   • campaign sheets (any Google Sheet added by link) and their client lists
 *   • client details + every policy on the same phone number
 *   • Status / Tries / Outcome / Notes columns on each list
 *   • one central "Dial Log" (every dial, every agent) in this home sheet
 *   • CTM phone login for each agent (their own CTM user)
 *   • row claiming, so two agents never call the same client at once
 *
 * Setup: 📞 Dialer → Set CTM keys, then Test CTM connection, then Open dialer.
 */

const CFG = {
  API: 'https://api.calltrackingmetrics.com/api/v1',
  APP: 'https://app.calltrackingmetrics.com/api/v1',
  DEFAULT_TRIES: 3,
  ANSWERED_TALK_SECONDS: 20,   // talk time that counts as "answered"
  CLAIM_MINUTES: 20,
  STREAK_MINUTES: 15,        // dials more than this far apart start a new attempt count           // how long a client stays reserved for the agent calling them
  CALL_HOURS: { start: 8, end: 21 }
};

/** Outcomes the dialer offers. final = never redial this client. */
const OUTCOMES = {
  'Payment fixed':        { final: true, answered: true, move: true },        // moves the client to the Converted tab
  'Will pay':             { final: true, answered: true, promise: true },
  'Callback scheduled':   { final: true, answered: true, callback: true },   // asks for a date/time; comes back to the top when due
  'Not interested':       { final: true, answered: true },
  'Wrong number':         { final: true, answered: true },
  'Do not call':          { final: true, answered: true },
  'Left voicemail':       { final: false, answered: false },
  'No answer':            { final: false, answered: false },
  'Other':                { final: true, answered: true }
};

/** Older outcome names still found in sheets / the Dial Log. */
const OUTCOME_ALIASES = { 'Converted / payment fixed': 'Payment fixed', 'Payment made / saved': 'Payment fixed',
  'Will pay (promise)': 'Will pay', 'Not interested / cancel': 'Not interested' };
function oc_(name) { return OUTCOMES[name] || OUTCOMES[OUTCOME_ALIASES[name]] || null; }

/* ═════════ Menu ═════════ */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('📞 Dialer')
    .addItem('Open dialer', 'openDialer')
    .addSeparator()
    .addItem('Set CTM keys', 'setupKeys')
    .addItem('Test CTM connection', 'testConnection')
    .addItem('Set Claude AI key', 'setupAiKey')
    .addSeparator()
    .addItem('Set TLD keys', 'setupTld')
    .addItem('Test TLD connection', 'testTld')
    .addToUi();
}

const DIALER_PAGE = 'https://lukeandrewbowman-hub.github.io/lapse-dialer/';

/** Opens the dialer. The link carries the private key; share it only with your team. */
function openDialer() {
  const url = dialerLink_();
  const ui = SpreadsheetApp.getUi();
  if (!url) {
    ui.alert('Not deployed yet.\n\nIn Apps Script: Deploy → Manage deployments → pencil icon → Version: New version → Who has access: Anyone → Deploy.');
    return;
  }
  ui.showModalDialog(HtmlService.createHtmlOutput(
    `<div style="font-family:Arial;font-size:14px;text-align:center;padding-top:6px">
       <a href="${url}" target="_blank" style="display:inline-block;background:#0f766e;color:#fff;padding:13px 28px;border-radius:8px;text-decoration:none;font-size:16px"
          onclick="setTimeout(function(){google.script.host.close()},300)">Open the dialer</a>
       <p style="color:#5f6368;font-size:12.5px;margin:14px 0 6px">Team link (send to your agents):</p>
       <input value="${url}" readonly onclick="this.select()" style="width:100%;font-size:11px;padding:6px;border:1px solid #ccc;border-radius:6px">
     </div>`)
    .setWidth(460).setHeight(190), 'Lapse Dialer');
}

function dialerLink_() {
  const sp = PropertiesService.getScriptProperties();
  if (!sp.getProperty('DIALER_KEY')) sp.setProperty('DIALER_KEY', Utilities.getUuid().replace(/-/g, ''));
  const api = sp.getProperty('WEBAPP_URL') || ScriptApp.getService().getUrl();
  return api ? DIALER_PAGE + '#api=' + encodeURIComponent(api) + '&k=' + sp.getProperty('DIALER_KEY') : '';
}

/** JSON(P) API used by the dialer page. Every call must carry the private key. */
function doGet(e) {
  const q = (e && e.parameter) || {};
  const key = PropertiesService.getScriptProperties().getProperty('DIALER_KEY');
  const cb = /^[A-Za-z_$][\w$]*$/.test(q.cb || '') ? q.cb : null;
  let out;
  if (!key || q.k !== key) {
    out = { error: 'Not authorized. Open the dialer from the sheet: 📞 Dialer → Open dialer.' };
  } else {
    const API = {
      campaigns: dialer_campaigns, campaignEdit: dialer_campaignEdit, campaignDelete: dialer_campaignDelete, importRows: dialer_import, aiMap: dialer_aiMap, history: dialer_history, tld: dialer_tld, tldSummary: dialer_tldSummary,
      sheets: dialer_sheets, addSheet: dialer_addSheet, removeSheet: dialer_removeSheet,
      tabs: dialer_tabs, list: dialer_list, details: dialer_details,
      next: dialer_next, prev: dialer_prev, dialing: dialer_dialing, end: dialer_end,
      outcome: dialer_outcome, skip: dialer_skip, release: dialer_release, addClient: dialer_addClient,
      team: dialer_team, saveTeam: dialer_saveTeam, smsNumbers: dialer_smsNumbers, testText: dialer_testText,
      dashboard: dialer_dashboard, ctmDir: dialer_ctmDir,
      logResult: dialer_logResult, stats: dialer_stats, outcomes: dialer_outcomes,
      phoneAccess: phoneAccess
    };
    const f = API[q.fn];
    try { out = f ? { ok: f.apply(null, JSON.parse(q.args || '[]')) } : { error: 'Unknown request' }; }
    catch (err) { out = { error: String(err && err.message || err) }; }
  }
  const body = JSON.stringify(out);
  return cb
    ? ContentService.createTextOutput(cb + '(' + body + ');').setMimeType(ContentService.MimeType.JAVASCRIPT)
    : ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

/** Large requests (file imports) arrive as a POST with a JSON body: { k, fn, args }. */
function doPost(e) {
  let q = {};
  try { q = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) {}
  return doGet({ parameter: { fn: q.fn, k: q.k, args: JSON.stringify(q.args || []) } });
}

/* ═════════ Dial history ═════════ */

/** Dial Log entries for one phone: { phone: [ms, ms, …] } (oldest first), plus where each was dialed. */
function logIndex_() {
  const sh = logSheet_(), n = sh.getLastRow() - 1, idx = {};
  if (n < 1) return idx;
  sh.getRange(2, 1, n, 5).getValues().forEach(r => {
    const ph = phone_(r[3]); if (!ph) return;
    const t = r[0] instanceof Date ? r[0].getTime() : Date.parse(r[0]); if (!t) return;
    (idx[ph] = idx[ph] || []).push({ at: t, where: String(r[4] || ''), who: String(r[1] || '') });
  });
  return idx;
}

/**
 * How often a client has been called:
 *   dialer: every dial from this dialer (all campaigns) · here: from this campaign only
 *   ctm: every outbound call to them in CTM, including ones dialed by hand (null if CTM didn't answer)
 *   recent: last 10 dials with time and agent
 */
function dialer_history(phone, sid, tab) {
  const ph = phone_(phone); if (!ph) return null;
  const all = logIndex_()[ph] || [];
  let here = all.length;
  if (tab) { const s = ss_(sid).getName() + ' › ' + tab; here = all.filter(x => x.where === s).length; }
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const tz = Session.getScriptTimeZone();
  const names = JSON.parse(PropertiesService.getScriptProperties().getProperty('AGENTS') || '{}');
  const recent = all.slice(-10).reverse().map(x => ({
    when: Utilities.formatDate(new Date(x.at), tz, 'MMM d, h:mm a'),
    who: (names[x.who] || x.who.split('@')[0]).split(' ').map((w, i) => i ? w[0] + '.' : w).join(' ')
  }));
  let ctm = null;
  try {
    const acct = PropertiesService.getScriptProperties().getProperty('CTM_ACCOUNT_ID');
    const res = UrlFetchApp.fetch(`${CFG.API}/accounts/${acct}/calls.json?per_page=100&start_date=2015-01-01&filter=${ph}`, { headers: auth_(), muteHttpExceptions: true });
    if (res.getResponseCode() < 300) {
      const calls = (JSON.parse(res.getContentText()).calls || []).filter(c => matches_(c, ph));
      ctm = { total: calls.length, out: calls.filter(c => /out/i.test(String(c.direction || ''))).length };
    }
  } catch (e) {}
  return { dialer: all.length, here: here, today: all.filter(x => x.at >= dayStart.getTime()).length,
           last: all.length ? all[all.length - 1].at : null, recent: recent, ctm: ctm };
}

/* ═════════ Total Lead Domination (read-only lookup by phone) ═════════ */

function setupTld() {
  const ui = SpreadsheetApp.getUi(), sp = PropertiesService.getScriptProperties();
  const ask = (label, key, secret) => {
    const cur = sp.getProperty(key);
    const r = ui.prompt('TLD setup', label + (cur ? '\n(saved: ' + (secret ? '…' + cur.slice(-4) : cur) + ' — blank keeps it)' : ''), ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) throw new Error('Setup cancelled');
    const v = r.getResponseText().trim(); if (v) sp.setProperty(key, v);
  };
  try {
    ask('Your TLD web address, e.g. https://mkck.tldcrm.com', 'TLD_URL');
    ask('TLD API ID (TLD → Settings → API)', 'TLD_API_ID');
    ask('TLD API Key', 'TLD_API_KEY', true);
    let u = sp.getProperty('TLD_URL') || '';
    if (!/^https?:\/\//.test(u)) u = 'https://' + u;
    sp.setProperty('TLD_URL', u.replace(/\/+$/, '').replace(/^(https?:\/\/[^\/]+).*$/, '$1'));
    ui.alert('Saved. Now run 📞 Dialer → Test TLD connection.');
  } catch (e) { ui.alert(e.message); }
}

function tldConf_() {
  const sp = PropertiesService.getScriptProperties();
  const base = sp.getProperty('TLD_URL'), id = sp.getProperty('TLD_API_ID'), key = sp.getProperty('TLD_API_KEY');
  return base && id && key ? { base: base, id: id, key: key } : null;
}
function tldGet_(path, params) {
  const c = tldConf_();
  const q = Object.keys(params || {}).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
  const res = UrlFetchApp.fetch(c.base + '/api/egress/' + path + (q ? '?' + q : ''), { headers: { 'tld-api-id': c.id, 'tld-api-key': c.key }, muteHttpExceptions: true });
  const code = res.getResponseCode();
  if (code === 401 || code === 403) throw new Error('TLD refused the API key (' + code + ').');
  if (code >= 300) throw new Error('TLD answered ' + code + ' for ' + path + '.');
  const text = res.getContentText();
  tldLastShape_ = path + ' → ' + text.slice(0, 300).replace(/\s+/g, ' ');
  let j; try { j = JSON.parse(text); } catch (e) { throw new Error('TLD sent something that is not data for ' + path + ': ' + text.slice(0, 120)); }
  return rowsOf_(j);
}
/** TLD answers in a few shapes: a list, { response: list }, { response: { results: list or map } }, or one record. Always return a list. */
function rowsOf_(j) {
  const isRec = o => o && typeof o === 'object' && !Array.isArray(o);
  let r = isRec(j) && 'response' in j ? j.response : j;
  if (isRec(r) && 'results' in r) r = r.results;
  if (Array.isArray(r)) return r.filter(isRec);
  if (isRec(r)) {
    const vals = Object.values(r);
    if (vals.length && vals.every(isRec)) return vals;            // map of id → record
    if (Object.keys(r).some(k => /_id$|phone|name/i.test(k))) return [r];   // a single record
  }
  return [];
}
let tldLastShape_ = '';
const phonesIn_ = o => Object.keys(o).filter(k => /phone/i.test(k)).map(k => phone_(o[k])).filter(Boolean);
const pickKey_ = (o, re, not) => { const k = Object.keys(o).find(x => re.test(x) && !(not && not.test(x)) && o[x] !== null && o[x] !== ''); return k ? String(o[k]) : ''; };

/** Leads in TLD with this phone, newest first, plus their policies. Every result is checked against the phone. */
/* What TLD calls its columns, read once from its schema docs (cached 6 hours). Empty list if TLD doesn't say. */
function tldColumns_(ep) {
  const cache = CacheService.getScriptCache(), ck = 'tldcols2_' + ep, hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  const c = tldConf_(), names = {};
  const take = (o, d) => {
    if (d > 7 || Object.keys(names).length > 4000 || o == null) return;
    if (Array.isArray(o)) { o.forEach(x => take(x, d + 1)); return; }
    if (typeof o === 'string') { if (/^[a-z][a-z0-9_]{1,50}$/.test(o)) names[o] = 1; return; }
    if (typeof o === 'object') Object.keys(o).forEach(k => { if (/^[a-z][a-z0-9_]{1,50}$/.test(k)) names[k] = 1; take(o[k], d + 1); });
  };
  for (const path of [ep + '/docs', ep + '/columns', 'docs/' + ep]) {
    try {
      const res = UrlFetchApp.fetch(c.base + '/api/egress/' + path, { headers: { 'tld-api-id': c.id, 'tld-api-key': c.key }, muteHttpExceptions: true });
      if (res.getResponseCode() >= 300) continue;
      take(JSON.parse(res.getContentText()), 0);
      if (Object.keys(names).length > 5) break;
    } catch (e) {}
  }
  const out = Object.keys(names);
  try { cache.put(ck, JSON.stringify(out), 21600); } catch (e) {}
  return out;
}
const LEAD_WANT = /^(lead_id|first_name|last_name|phone|phone2|alt_phone|cell|email|address|address1|address_1|address2|address_2|street|city|state|zip|zipcode|zip_code|postal_code|county|dob|date_of_birth|birth_date|age|gender|notes?|comments?|date_created|date_modified|status_description|modifier_name)$/i;
const POLICY_WANT = /premium|face|coverage|benefit|amount|product|carrier|plan|date_sold|sold|effective|issue|status|duration|term|mode|frequency|draft|pay|rider|lead_first_name|lead_last_name|lead_id|policy_id|date_created|date_converted|vendor_name/i;
const POLICY_SKIP = /policy_number|commission|cost|cpa|vendor_id|user_id|agent_id|_hash|token/i;

/** Ask TLD for these columns; if it rejects the list, fall back to its defaults. */
function tldGetCols_(ep, params, want, skip) {
  const cols = tldColumns_(ep).filter(k => want.test(k) && !(skip && skip.test(k)));
  if (cols.length >= 3) {
    try { const rows = tldGet_(ep, Object.assign({}, params, { columns: cols.join(',') })); if (rows.length) return rows; } catch (e) { if (/refused/.test(e.message)) throw e; }
  }
  return tldGet_(ep, params);
}

function tldLookup_(ph) {
  let leads = [];
  for (const param of ['phone', 'search']) {
    try { leads = tldGetCols_('leads', { [param]: ph, limit: 50 }, LEAD_WANT).filter(l => phonesIn_(l).includes(ph)); } catch (e) { if (/refused/.test(e.message)) throw e; }
    if (leads.length) break;
  }
  leads.sort((a, b) => String(b.date_modified || b.date_created || '').localeCompare(String(a.date_modified || a.date_created || '')));
  const ids = leads.map(l => String(l.lead_id || l.id || '')).filter(Boolean);
  return { leads: leads, policies: ids.length ? tldPolicies_(leads).rows : [], notes: ids.length ? tldNotes_(leads).rows : [] };
}

/** The lead number a row belongs to, whatever TLD calls that column. */
const leadOf_ = p => { const k = Object.keys(p).find(x => /^(policy_|note_)?lead(_|\s)?id$/i.test(x)) || Object.keys(p).find(x => /lead.?id/i.test(x)); return k ? String(p[k]) : ''; };
const norm_ = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const firstWord_ = s => norm_(String(s || '').split(/[\s\/,]+/)[0]);

/**
 * Policies for these leads. TLD filters /policies by lead_id but its policy rows don't carry the lead_id,
 * so each row is double-checked by the client's name on the policy (lead_first_name / lead_last_name).
 */
function tldPolicies_(leads) {
  const tried = [], rows = [];
  leads.slice(0, 5).forEach(l => {
    const id = String(l.lead_id || l.id || ''); if (!id) return;
    let raw;
    try { raw = tldGetCols_('policies', { lead_id: id, limit: 50 }, POLICY_WANT, POLICY_SKIP); } catch (e) { tried.push('policies?lead_id=' + id + ' → ' + e.message); return; }
    const f = firstWord_(l.first_name), la = firstWord_(l.last_name);
    const ok = raw.filter(p => {
      const pid = leadOf_(p); if (pid) return pid === id;
      const pf = firstWord_(p.lead_first_name), pl = firstWord_(p.lead_last_name);
      return (f && pf && f === pf) || (la && pl && la === pl);
    });
    tried.push('policies?lead_id=' + id + ' → ' + raw.length + ' rows, ' + ok.length + ' match · columns: ' + (raw[0] ? Object.keys(raw[0]).join(', ') : '—'));
    ok.forEach(p => rows.push(p));
  });
  return { rows: rows, tried: tried };
}

/**
 * Notes for these leads. Tries TLD's likely notes tables. A table only counts if it really filters by lead:
 * either its rows carry the lead number, or asking for a lead that doesn't exist returns nothing.
 */
function tldNotes_(leads) {
  const tried = [], rows = [];
  const ids = leads.slice(0, 5).map(l => String(l.lead_id || l.id || '')).filter(Boolean);
  if (!ids.length) return { rows: rows, tried: tried };
  const sp = PropertiesService.getScriptProperties();
  const known = sp.getProperty('TLD_NOTES_EP');
  const eps = known ? [known] : ['notes', 'lead_notes', 'leads_notes', 'leadnotes', 'notes_leads', 'comments'];
  for (const ep of eps) {
    let raw;
    try { raw = tldGet_(ep, { lead_id: ids.join(','), limit: 200 }); } catch (e) { tried.push(ep + ' → ' + e.message.replace(/^TLD answered /, '')); continue; }
    let ok = raw.filter(n => leadOf_(n) && ids.includes(leadOf_(n)));
    if (!ok.length && raw.length && !raw.some(n => leadOf_(n))) {
      let bogus = []; try { bogus = tldGet_(ep, { lead_id: '1', limit: 5 }); } catch (e) {}
      if (!bogus.length) ok = raw;                                     // the filter works, rows just don't say which lead
    }
    tried.push(ep + ' → ' + raw.length + ' rows, ' + ok.length + ' for this client' + (raw[0] ? ' · columns: ' + Object.keys(raw[0]).join(', ') : ''));
    if (ok.length || raw.length) { if (!known) sp.setProperty('TLD_NOTES_EP', ep); ok.forEach(n => rows.push(n)); break; }
  }
  // Notes kept on the lead itself
  leads.slice(0, 5).forEach(l => Object.keys(l).filter(k => /^(notes?|comments?)$/i.test(k) && String(l[k] || '').trim()).forEach(k => rows.push({ note: l[k], date_created: l.date_modified || '' })));
  return { rows: rows, tried: tried };
}

const money_s_ = v => { const n = money_(v); return n ? '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }) : ''; };
const dateOnly_ = v => String(v || '').slice(0, 10).replace(/^0000.*/, '');

function dialer_tld(phone) {
  if (!tldConf_()) return { off: true };
  const ph = phone_(phone); if (!ph) return { client: null };
  const cache = CacheService.getScriptCache(), ck = 'tld3_' + ph, hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  let r;
  try { r = tldLookup_(ph); } catch (e) { return { error: e.message }; }
  const l = r.leads[0];
  if (!l) { const none = { client: null }; try { cache.put(ck, JSON.stringify(none), 120); } catch (e) {} return none; }
  const merged = {};                       // fill gaps from older leads with the same phone
  r.leads.slice().reverse().forEach(x => Object.keys(x).forEach(k => { if (x[k] !== null && x[k] !== '') merged[k] = x[k]; }));
  const g = (re, not) => pickKey_(merged, re, not);
  const client = {
    first: String(merged.first_name || ''), last: String(merged.last_name || ''),
    phone: fmt_(ph), email: g(/^e?mail$|email/i),
    address: [g(/^(address|address1|address_1|street)$/i), g(/^(address2|address_2)$/i)].filter(Boolean).join(', '),
    city: g(/^city$/i), state: g(/^state$/i), zip: g(/^(zip|zipcode|zip_code|postal_code)$/i), county: g(/^county$/i),
    dob: dateOnly_(g(/^(dob|date_of_birth|birth_date)$/i)), status: g(/status_desc/i), agent: g(/modifier_name|owner|assigned/i)
  };
  const SHOWN = /^(product|carrier|premium|date_sold|lead_first_name|lead_last_name|lead_state|lead_id|policy_id|vendor_name|date_created|date_posted|date_modified|policy_number)$/i;
  const policies = r.policies.slice(0, 12).map(p => {
    const extra = [];
    Object.keys(p).forEach(k => {
      if (SHOWN.test(k) || POLICY_SKIP.test(k) || /face|coverage|benefit/i.test(k) || p[k] === null || String(p[k]).trim() === '' || /^0000/.test(String(p[k]))) return;
      let v = String(p[k]); if (/date/i.test(k)) v = dateOnly_(v); else if (/amount|premium|fee/i.test(k)) v = money_s_(v) || v;
      extra.push([k.replace(/_/g, ' ').replace(/^date /, '').replace(/\b\w/g, c => c.toUpperCase()), v]);
    });
    return {
      product: String(p.product || pickKey_(p, /product|plan/i, /carrier|id$/i) || ''),
      carrier: String(p.carrier || pickKey_(p, /carrier/i, /id$/i) || ''),
      premium: money_s_(p.premium || pickKey_(p, /premium/i)),
      face: money_s_(pickKey_(p, /face|coverage.?amount|benefit.?amount|^coverage$|^benefit$|death.?benefit/i)),
      sold: dateOnly_(p.date_sold || pickKey_(p, /sold|effective|issue|converted/i)),
      extra: extra.slice(0, 6)
    };
  });
  const notes = r.notes.map(n => ({
    text: String(pickKey_(n, /^(note|notes|comment|comments|body|text|message|content|description)$/i) || pickKey_(n, /note|comment|body|text|message/i, /id$|date/i) || '').trim(),
    when: dateOnly_(pickKey_(n, /date_created|created|date|time/i)),
    who: pickKey_(n, /user_name|author|creator|agent_name|modifier_name|^user$|first_name/i)
  })).filter(n => n.text).sort((a, b) => b.when.localeCompare(a.when)).slice(0, 60);
  const out = { client: client, leads: r.leads.length, policies: policies, notes: notes, ai: !!PropertiesService.getScriptProperties().getProperty('ANTHROPIC_KEY') };
  try { cache.put(ck, JSON.stringify(out), 600); } catch (e) {}
  return out;
}

/** Short AI summary of the client's TLD notes and policies, for the agent about to talk to them. Cached per client for 6 hours. */
function dialer_tldSummary(phone) {
  const key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_KEY');
  if (!key) return { off: true };
  const d = dialer_tld(phone);
  if (!d || !d.client || (!d.notes.length && !d.policies.length)) return { bullets: [] };
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify([d.notes, d.policies]))).slice(0, 22);
  const cache = CacheService.getScriptCache(), ck = 'tldsum2_' + phone_(phone) + sig, hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  const notes = d.notes.slice(0, 40).map(n => '- [' + (n.when || '?') + (n.who ? ', ' + n.who : '') + '] ' + n.text.slice(0, 400)).join('\n').slice(0, 9000);
  const pols = d.policies.map(p => '- ' + [p.product, p.carrier, p.premium && p.premium + '/mo', p.face && 'face ' + p.face, p.sold && 'sold ' + p.sold].filter(Boolean).join(', ')).join('\n');
  const prompt = 'You help an insurance agent who is about to call a client whose policy may lapse for non-payment. ' +
    'Below are the client\'s CRM notes (newest first; some are messy or unrelated) and policies.\n\n' +
    'POLICIES:\n' + (pols || '(none)') + '\n\nNOTES:\n' + (notes || '(none)') + '\n\n' +
    'Write 2 to 4 short bullet points the agent needs before the call: what was sold and when, payment or billing history and problems, ' +
    'anything promised or requested (callbacks, preferred times, family, health, objections), and anything to avoid. ' +
    'Only state what the notes support. If the notes are mostly system or status entries, summarize the timeline instead (what was sold when, status changes, last contact). ' +
    'Always return at least one bullet. Plain text, each bullet under 25 words, no intro. ' +
    'Reply with only a JSON array of strings.';
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 500, messages: [{ role: 'user', content: prompt }] })
  });
  if (res.getResponseCode() >= 300) return { error: 'AI summary failed (' + res.getResponseCode() + ')' };
  const text = (JSON.parse(res.getContentText()).content || []).map(b => b.text || '').join('');
  let bullets = [];
  try { bullets = JSON.parse((text.match(/\[[\s\S]*\]/) || ['[]'])[0]).map(String).slice(0, 5); }
  catch (e) { bullets = text.split('\n').map(s => s.replace(/^[-•*\s]+/, '').trim()).filter(Boolean).slice(0, 5); }
  const out = { bullets: bullets, raw: bullets.length ? '' : text.slice(0, 300) };
  try { cache.put(ck, JSON.stringify(out), 21600); } catch (e) {}
  return out;
}

/** Menu: checks the key, that a phone search returns that phone, and what TLD has for policies and notes. */
function testTld() {
  const ui = SpreadsheetApp.getUi();
  if (!tldConf_()) { ui.alert('Run 📞 Dialer → Set TLD keys first.'); return; }
  const r = ui.prompt('Test TLD', 'Enter the phone number of a lead you know is in TLD:', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const ph = phone_(r.getResponseText());
  if (!ph) { ui.alert('That is not a 10-digit phone number.'); return; }
  try {
    PropertiesService.getScriptProperties().deleteProperty('TLD_NOTES_EP');
    CacheService.getScriptCache().removeAll(['tldcols2_leads', 'tldcols2_policies', 'tld3_' + ph]);
    const x = tldLookup_(ph);
    if (!x.leads.length) { ui.alert('Connected, but TLD returned no lead for that phone.\n\nWhat TLD sent (first part):\n' + tldLastShape_); return; }
    const pt = tldPolicies_(x.leads).tried, nt = tldNotes_(x.leads).tried;
    const lc = tldColumns_('leads'), pc = tldColumns_('policies');
    ui.alert('TLD connection works.\n\n' +
      'Client: ' + [x.leads[0].first_name, x.leads[0].last_name].join(' ').trim() + ' · ' + x.leads.length + ' lead(s) · ' + x.policies.length + ' policies · ' + x.notes.length + ' notes\n\n' +
      'Lead columns received: ' + Object.keys(x.leads[0]).join(', ') + '\n' +
      'Lead columns TLD lists: ' + (lc.length ? lc.filter(k => LEAD_WANT.test(k) || /addr|zip|county|mail|note/i.test(k)).join(', ') || '(none useful)' : '(TLD did not list them)') + '\n' +
      'Policy columns TLD lists: ' + (pc.length ? pc.filter(k => POLICY_WANT.test(k)).join(', ') : '(TLD did not list them)') + '\n\n' +
      'Policies:\n' + pt.join('\n') + '\n\nNotes:\n' + (nt.join('\n') || '—'));
  } catch (e) { ui.alert('TLD test failed: ' + e.message); }
}

/* ═════════ Smart import: AI column matching (optional) ═════════ */

function setupAiKey() {
  const ui = SpreadsheetApp.getUi(), sp = PropertiesService.getScriptProperties();
  const cur = sp.getProperty('ANTHROPIC_KEY');
  const r = ui.prompt('Claude AI key', 'Paste your Anthropic (Claude) API key from console.anthropic.com. It is stored privately in this script, never in the sheet. Used for TLD note summaries and smart file imports (Claude Haiku).' +
    (cur ? '\n(saved: …' + cur.slice(-4) + ' — blank keeps it, type OFF to remove)' : ''), ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const v = r.getResponseText().trim();
  if (/^off$/i.test(v)) { sp.deleteProperty('ANTHROPIC_KEY'); ui.alert('AI matching turned off.'); return; }
  if (v) sp.setProperty('ANTHROPIC_KEY', v);
  ui.alert('Saved. TLD notes will now be summarized, and file imports will use AI for columns the built-in rules can\'t place.');
}

/**
 * Ask Claude which column holds each field. fields = { key: description }, cols = [{ head, samples:[…] }].
 * Returns { map: { key: header or null } } or { off: true } when no key is set.
 */
function dialer_aiMap(fields, cols, fileName) {
  const key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_KEY');
  if (!key) return { off: true };
  const prompt = 'A life/health insurance agency exported a client list from a carrier portal (file: ' + String(fileName || '').slice(0, 80) + ').\n' +
    'Match each field to the ONE column that holds it, or null if no column does. Use the sample values, not just the header.\n\n' +
    'FIELDS:\n' + Object.keys(fields).map(k => '- ' + k + ': ' + fields[k]).join('\n') +
    '\n\nCOLUMNS (header → sample values):\n' + cols.slice(0, 80).map(c => '- ' + JSON.stringify(c.head) + ' → ' + JSON.stringify((c.samples || []).slice(0, 3))).join('\n') +
    '\n\nAlso give "carrier": the insurance company name if you can tell, else null.\n' +
    'Reply with only a JSON object like {"phone":"Cell Phone","paidTo":null,…,"carrier":"Aetna"} using the exact header text.';
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 1000, messages: [{ role: 'user', content: prompt }] })
  });
  if (res.getResponseCode() >= 300) return { error: 'AI matching failed (' + res.getResponseCode() + ')' };
  const text = (JSON.parse(res.getContentText()).content || []).map(b => b.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return { error: 'AI gave no answer' };
  let raw; try { raw = JSON.parse(m[0]); } catch (e) { return { error: 'AI answer was unreadable' }; }
  const heads = cols.map(c => c.head), map = {};
  Object.keys(fields).forEach(k => { map[k] = heads.indexOf(raw[k]) >= 0 ? raw[k] : null; });
  return { map: map, carrier: typeof raw.carrier === 'string' ? raw.carrier.slice(0, 40) : null };
}

/* ═════════ Campaign sheets ═════════ */

/** Every dialable tab across all linked sheets, as one flat list of campaigns. */
function dialer_campaigns() {
  const out = [], meta = campMeta_();
  dialer_sheets().forEach((s, i) => {
    let ss, tabs = [];
    try { ss = SpreadsheetApp.openById(s.id); tabs = dialer_tabs(s.id); } catch (e) { return; }
    const base = s.name.replace(/ \(home\)$/, '');
    tabs.forEach(t => {
      const m = meta[s.id + '|' + t] || {}, sh = ss.getSheetByName(t);
      out.push({ sid: s.id, tab: t, home: i === 0, name: i === 0 ? t : (tabs.length > 1 ? base + ' › ' + t : base),
                 group: m.group || '', archived: !!m.archived, rows: sh ? Math.max(0, sh.getLastRow() - 1) : 0, sheetTabs: ss.getSheets().length });
    });
  });
  return out;
}

/* Campaign folders / archive flags, keyed "sheetId|tab". */
function campMeta_() { return JSON.parse(PropertiesService.getScriptProperties().getProperty('CAMPAIGN_META') || '{}'); }
function saveCampMeta_(m) { PropertiesService.getScriptProperties().setProperty('CAMPAIGN_META', JSON.stringify(m)); }

/** Rename a campaign (its tab), move it to a folder, or archive / restore it. */
function dialer_campaignEdit(sid, tab, ch) {
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const meta = campMeta_(), key = sid + '|' + tab;
    let m = meta[key] || {}, newTab = tab;
    if (ch && ch.name != null && String(ch.name).trim() && String(ch.name).trim() !== tab) {
      const nm = String(ch.name).replace(/[\[\]*?\/\\:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
      const ss = SpreadsheetApp.openById(sid);
      if (/^(Dial Log|Converted|Do Not Call)$/i.test(nm)) throw new Error('That name is reserved.');
      if (ss.getSheetByName(nm)) throw new Error('A campaign named "' + nm + '" already exists in that sheet.');
      const sh = ss.getSheetByName(tab); if (!sh) throw new Error('Campaign not found.');
      sh.setName(nm); newTab = nm; delete meta[key];
    }
    if (ch && ch.group != null) m.group = String(ch.group).trim().slice(0, 40);
    if (ch && ch.archived != null) m.archived = !!ch.archived;
    if (!m.group) delete m.group; if (!m.archived) delete m.archived;
    if (Object.keys(m).length) meta[sid + '|' + newTab] = m; else delete meta[sid + '|' + newTab];
    saveCampMeta_(meta);
    return { sid: sid, tab: newTab };
  } finally { lock.releaseLock(); }
}

/** Delete a campaign for good: removes the tab. A linked sheet's only tab is unlinked instead (the file itself is never deleted). */
function dialer_campaignDelete(sid, tab) {
  const ss = SpreadsheetApp.openById(sid), sh = ss.getSheetByName(tab);
  const meta = campMeta_(); delete meta[sid + '|' + tab]; saveCampMeta_(meta);
  if (!sh) return { deleted: false };
  if (ss.getSheets().length <= 1) { dialer_removeSheet(sid); return { unlinked: true }; }
  ss.deleteSheet(sh);
  return { deleted: true };
}

/**
 * File import: the page reads the CSV/Excel file, matches its columns, and sends the cleaned rows here in chunks.
 * First chunk (no tab yet) creates a new tab in the home sheet named after the campaign.
 */
function dialer_import(name, heads, rows, tab, group) {
  const ss = SpreadsheetApp.getActive();
  let sh;
  if (!tab) {
    const base = String(name || 'Imported').replace(/[\[\]*?\/\\:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Imported';
    let n = base, i = 2;
    while (ss.getSheetByName(n)) n = base + ' (' + i++ + ')';
    sh = ss.insertSheet(n);
    sh.getRange(1, 1, 1, heads.length).setValues([heads]).setFontWeight('bold');
    sh.setFrozenRows(1);
    if (group) { const meta = campMeta_(); meta[ss.getId() + '|' + sh.getName()] = { group: String(group).slice(0, 40) }; saveCampMeta_(meta); }
  } else {
    sh = ss.getSheetByName(tab);
    if (!sh) throw new Error('The import tab disappeared. Try the upload again.');
  }
  if (rows && rows.length) {
    const w = heads.length;
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, w).setValues(rows.map(r => { const o = []; for (let j = 0; j < w; j++) o.push(r[j] == null ? '' : r[j]); return o; }));
  }
  return { tab: sh.getName(), sid: ss.getId(), rows: sh.getLastRow() - 1 };
}

function ss_(sid) { return sid ? SpreadsheetApp.openById(sid) : SpreadsheetApp.getActive(); }
function tab_(sid, tab) {
  const sh = ss_(sid).getSheetByName(tab);
  if (!sh) throw new Error(`Tab "${tab}" not found in that sheet.`);
  return sh;
}

function dialer_sheets() {
  const home = SpreadsheetApp.getActive();
  const list = JSON.parse(PropertiesService.getScriptProperties().getProperty('SHEETS') || '[]');
  return [{ id: home.getId(), name: home.getName() + ' (home)' }].concat(list.filter(x => x.id !== home.getId()));
}

function dialer_addSheet(link) {
  const m = String(link || '').match(/\/d\/([a-zA-Z0-9_-]{20,})/) || String(link || '').match(/^([a-zA-Z0-9_-]{20,})$/);
  if (!m) throw new Error('That does not look like a Google Sheets link.');
  let ss;
  try { ss = SpreadsheetApp.openById(m[1]); }
  catch (e) { throw new Error('Could not open that sheet. It must belong to (or be shared with) the Google account that owns the dialer.'); }
  const sp = PropertiesService.getScriptProperties();
  const list = JSON.parse(sp.getProperty('SHEETS') || '[]').filter(x => x.id !== ss.getId());
  list.push({ id: ss.getId(), name: ss.getName() });
  sp.setProperty('SHEETS', JSON.stringify(list));
  return { id: ss.getId(), name: ss.getName() };
}

function dialer_removeSheet(sid) {
  const sp = PropertiesService.getScriptProperties();
  sp.setProperty('SHEETS', JSON.stringify(JSON.parse(sp.getProperty('SHEETS') || '[]').filter(x => x.id !== sid)));
  return true;
}

function dialer_tabs(sid) {
  return ss_(sid).getSheets()
    .filter(sh => !/^(Dial Log|Converted|Do Not Call)$/i.test(sh.getName()) && sh.getLastRow() >= 2 && hasPhone_(sh))
    .map(sh => sh.getName());
}

function hasPhone_(sh) {
  const h = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  return h.some(x => /phone|cell|mobile|tel/i.test(String(x)) && !/fax|agent|producer/i.test(String(x)));
}

/** Client list for the queue, in dialing order (sheet order or most urgent first). */
function dialer_list(sid, tab, sort) {
  const sheet = tab_(sid, tab);
  const c = cols_(sheet);
  const idx = logIndex_(), day = new Date(); day.setHours(0, 0, 0, 0);
  return order_(sheet, c, sort).map(x => ({
    dials: x.phone && idx[x.phone] ? idx[x.phone].length : 0,
    today: x.phone && idx[x.phone] ? idx[x.phone].filter(y => y.at >= day.getTime()).length : 0,
    row: x.row, name: x.name, shown: x.phone ? fmt_(x.phone) : x.rawPhone, status: x.status, outcome: x.outcome,
    tries: x.tries, kinds: x.kinds, dnc: x.dnc, urgency: x.urgencyLabel, days: x.days, grace: x.grace,
    callback: x.callback ? x.callback.getTime() : null
  }));
}

/**
 * One entry per client (phone number), in dialing order.
 * sort = 'urgent' → oldest paid-to / grace / lapse date first (blank dates last).
 */
function order_(sheet, c, sort) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const width = sheet.getLastColumn();
  const heads = sheet.getRange(1, 1, 1, width).getValues()[0].map(x => String(x).trim());
  const pc = policyCols_(heads);
  const ic = infoCols_(heads);
  const grace = graceDays_();
  const dnc = dncSet_();
  const seen = {}, out = [];
  sheet.getRange(2, 1, last - 1, width).getValues().forEach((v, i) => {
    const ph = phone_(v[c.phone - 1]);
    const k = kindsIn_(pc.map(j => v[j]).join(' / '));
    const d = lapseOf_(v, ic);
    if (ph && seen[ph]) {
      k.forEach(x => { if (!seen[ph].kinds.includes(x)) seen[ph].kinds.push(x); });
      if (d && (seen[ph].urgency == null || d.getTime() < seen[ph].urgency)) { seen[ph].urgency = d.getTime(); seen[ph].days = daysUntil_(d); }
      return;
    }
    const cb = c.callback ? toDate_(v[c.callback - 1]) : null;
    const item = { row: i + 2, phone: ph, rawPhone: String(v[c.phone - 1] || ''), name: name_(v, c), kinds: k,
      status: String(v[c.status - 1] || ''), outcome: String(v[c.outcome - 1] || ''), tries: Number(v[c.tries - 1]) || 0,
      callback: cb, dnc: !!(ph && dnc[ph]), urgency: d ? d.getTime() : null, days: d ? daysUntil_(d) : null, grace: grace,
      urgencyLabel: d ? 'Lapses ' + md_(d) : '' };
    if (ph) seen[ph] = item;
    out.push(item);
  });
  if (sort === 'urgent') out.sort((a, b) => (a.urgency == null) - (b.urgency == null) || (a.urgency || 0) - (b.urgency || 0) || a.row - b.row);
  return out;
}

/** Which columns hold lapse / paid-to dates, premium, payment status, location, client-since. */
function infoCols_(heads) {
  const f = re => heads.findIndex(h => h && re.test(h));
  return {
    lapse: f(/lapse|grace.?end|cancel.?date|term(ination)?.?date/i),
    graceStart: f(/grace.?start/i),
    paid: f(/paid.?to|\bptd\b|paid.?thr/i),
    premium: f(/premium|monthly|modal.?prem|^amount$|bill.?amount/i),
    payStatus: f(/last.?pay(ment)?(?!.*date)|pay(ment)?.?status|draft.?status|declin|\bnsf\b/i),
    payDate: f(/last.?pay(ment)?.?date|declin.*date|draft.?date/i),
    city: f(/^city$/i), state: f(/^(state|st)$/i),
    since: f(/client.?since|member.?since|effective|issue.?date/i)
  };
}
function graceDays_() { return Math.max(1, Number(dialer_team().graceDays) || 31); }
/** Lapse date for a row: the lapse column, or paid-to date + grace period. */
function lapseOf_(v, ic) {
  if (ic.lapse >= 0) { const d = toDate_(v[ic.lapse]); if (d) return d; }
  if (ic.paid >= 0) { const p = toDate_(v[ic.paid]); if (p) return new Date(p.getTime() + graceDays_() * 864e5); }
  return null;
}
function daysUntil_(d) { const a = new Date(); a.setHours(0, 0, 0, 0); const b = new Date(d); b.setHours(0, 0, 0, 0); return Math.round((b - a) / 864e5); }
function money_(v) { const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n; }
function md_(d) { return Utilities.formatDate(d, Session.getScriptTimeZone(), 'MMM d'); }

function toDate_(v) {
  if (v instanceof Date && !isNaN(v)) return v;
  if (v === '' || v == null) return null;
  const d = new Date(v);
  return isNaN(d) ? null : d;
}

/* Policies, kept simple: every policy is Heart attack, Cancer or Dental. */
function policyCols_(heads) {
  return heads.map((h, i) => i).filter(i => /type|plan|product|coverage|categor|line of|lob/i.test(heads[i]) && !/call|status/i.test(heads[i]));
}
function kindsIn_(text) {
  const t = String(text || '');
  const out = [];
  if (/heart|stroke|\bHA\b|cardi/i.test(t)) out.push('Heart attack');
  if (/chas|cancer|\bCAN\b|onco/i.test(t)) out.push('Cancer');
  if (/dental|vision|hearing|\bDVH\b|\bDEN\b/i.test(t)) out.push('Dental');
  return out;
}

/**
 * Everything the agent needs on the call, in plain language:
 *   policies (one line per row: kind, lapse date, premium), countdown, last payment,
 *   where they live / client since, previous notes, talking points, other columns.
 */
function dialer_details(sid, tab, row) {
  const sheet = tab_(sid, tab);
  const c = cols_(sheet);
  const width = sheet.getLastColumn(), last = sheet.getLastRow();
  const heads = sheet.getRange(1, 1, 1, width).getValues()[0].map(x => String(x).trim());
  const raw = sheet.getRange(2, 1, last - 1, width).getValues();
  const disp = sheet.getRange(2, 1, last - 1, width).getDisplayValues();
  const i0 = row - 2;
  if (!raw[i0]) return null;
  const ph = phone_(raw[i0][c.phone - 1]);
  const pc = policyCols_(heads), ic = infoCols_(heads), grace = graceDays_();
  const idx = ph ? raw.map((v, i) => i).filter(i => phone_(raw[i][c.phone - 1]) === ph) : [i0];

  const kinds = [], policies = [];
  let soonest = null, start = null, total = 0, allPrem = true;
  idx.forEach(i => {
    const k = kindsIn_(pc.map(j => raw[i][j]).join(' / '));
    k.forEach(x => { if (!kinds.includes(x)) kinds.push(x); });
    const d = lapseOf_(raw[i], ic);
    const prem = ic.premium >= 0 ? money_(raw[i][ic.premium]) : 0;
    if (prem) total += prem; else allPrem = false;
    if (d && (!soonest || d < soonest)) {
      soonest = d;
      const gs = ic.graceStart >= 0 ? toDate_(raw[i][ic.graceStart]) : (ic.paid >= 0 ? toDate_(raw[i][ic.paid]) : null);
      start = gs || new Date(d.getTime() - grace * 864e5);
    }
    policies.push({ label: k.length ? k.join(' · ') : (pc.length ? String(disp[i][pc[0]] || 'Policy') : 'Policy'),
                    lapse: d ? md_(d) : '', lapsed: d ? daysUntil_(d) < 0 : false,
                    premium: prem ? '$' + prem.toFixed(2) + '/mo' : '' });
  });
  const me = raw[i0], md = disp[i0];

  let lastPayment = '';
  if (ic.payStatus >= 0 && String(md[ic.payStatus]).trim()) {
    lastPayment = String(md[ic.payStatus]).trim();
    const pd = ic.payDate >= 0 ? toDate_(me[ic.payDate]) : null;
    if (pd) lastPayment += ' · ' + md_(pd);
  }
  const where = [ic.city >= 0 ? md[ic.city] : '', ic.state >= 0 ? md[ic.state] : ''].filter(x => String(x).trim()).join(', ');
  const sd = ic.since >= 0 ? toDate_(me[ic.since]) : null;
  const since = sd ? 'Client since ' + sd.getFullYear() : '';

  // previous notes: lines written by the dialer look like "[12/2 2:00 PM luke] text"
  const notes = String(c.notes ? me[c.notes - 1] || '' : '').split('\n').map(x => x.trim()).filter(Boolean).map(line => {
    const m = line.match(/^\[([^\]]*?)\s+(\S+)\]\s*(.*)$/);
    if (!m) return { text: line, when: '', who: '' };
    const when = m[1].replace(/\s+\d{1,2}:\d{2}\s*[AP]M$/i, '');
    return { text: m[3], when: when, who: m[2].charAt(0).toUpperCase() + m[2].slice(1) };
  }).reverse().slice(0, 4);

  // talking points from the facts we have
  const points = [];
  const n = policies.length, days = soonest ? daysUntil_(soonest) : null;
  const subj = n > 1 ? (n === 2 ? 'Both policies' : 'All ' + n + ' policies') : 'The policy';
  if (days != null && days >= 0)
    points.push(`${subj} lapse${n > 1 ? '' : 's'} in ${days} day${days === 1 ? '' : 's'}.` + (allPrem && total ? ` One payment of $${total.toFixed(2)} keeps ${n > 1 ? 'them' : 'it'} active.` : ' One payment keeps it all active.'));
  if (days != null && days < 0) points.push(`${subj} lapsed ${-days} day${days === -1 ? '' : 's'} ago. Ask about reinstatement before anything else.`);
  if (/declin|fail|return|nsf|insufficient|reject/i.test(lastPayment))
    points.push(`Payment failed${ic.payDate >= 0 && toDate_(me[ic.payDate]) ? ' on ' + md_(toDate_(me[ic.payDate])) : ''}. Offer to update the card or switch to bank draft.`);

  const used = new Set([c.status, c.tries, c.outcome, c.notes, c.callback, c.phone, c.name, c.first, c.last].filter(Boolean).map(x => x - 1)
    .concat(pc, Object.values(ic).filter(x => x >= 0)));
  heads.forEach((h, i) => { if (/polic(y|ies).*(#|num|no\b|id)|^polic(y|ies)$|^cert|call.?status|disposition|attempt|last.?call|dial/i.test(h)) used.add(i); });
  const extras = heads.map((h, i) => [h, md[i], i]).filter(([h, v, i]) => h && String(v).trim() && !used.has(i)).map(([h, v]) => [h, v]);

  return {
    kinds: kinds, policies: policies, extras: extras, notes: notes, points: points,
    lapse: soonest ? { days: days, date: md_(soonest), start: start ? md_(start) : '', grace: grace,
                       passed: start ? Math.max(0, Math.min(grace, Math.round((Date.now() - start) / 864e5))) : 0,
                       label: n > 1 ? (n === 2 ? 'both policies lapse' : 'all policies lapse') : 'the policy lapses' } : null,
    lastPayment: lastPayment, where: where, since: since
  };
}

/** Add a client to a list from the dialer. kinds = ['Heart attack','Cancer','Dental'] */
function dialer_addClient(sid, tab, client) {
  const sheet = tab_(sid, tab);
  const c = cols_(sheet);
  const ph = phone_(client && client.phone);
  if (!ph) throw new Error('Enter a valid 10-digit phone number.');
  const name = String(client.name || '').trim() || 'Client';
  const width = sheet.getLastColumn();
  const heads = sheet.getRange(1, 1, 1, width).getValues()[0].map(x => String(x).trim());
  const row = new Array(width).fill('');
  row[c.phone - 1] = fmt_(ph);
  if (c.name) row[c.name - 1] = name;
  else { const parts = name.split(/\s+/); if (c.first) row[c.first - 1] = parts.shift(); if (c.last) row[c.last - 1] = parts.join(' '); }
  const pc = policyCols_(heads);
  if (pc.length && client.kinds && client.kinds.length) row[pc[0]] = client.kinds.join(' / ');
  if (client.notes) row[c.notes - 1] = String(client.notes);
  sheet.appendRow(row);
  return { row: sheet.getLastRow() };
}

/* ═════════ Setup ═════════ */

function setupKeys() {
  const ui = SpreadsheetApp.getUi();
  const sp = PropertiesService.getScriptProperties(), up = PropertiesService.getUserProperties();
  const ask = (props, label, key) => {
    const cur = props.getProperty(key);
    const shown = cur ? (/KEY|SECRET/.test(key) ? '…' + cur.slice(-4) : cur) : '';
    const r = ui.prompt('CTM setup', label + (cur ? `\n(saved: ${shown} — blank keeps it)` : ''), ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) throw new Error('Setup cancelled');
    if (r.getResponseText().trim()) props.setProperty(key, r.getResponseText().trim());
  };
  try {
    ask(sp, 'CTM API Access Key', 'CTM_ACCESS_KEY');
    ask(sp, 'CTM API Secret Key', 'CTM_SECRET_KEY');
    ask(up, 'YOUR email you log into CTM with (used for this test only — each agent enters their own in the dialer)', 'CTM_EMAIL');
    ask(up, 'Your first name (as in CTM)', 'CTM_FIRST');
    ask(up, 'Your last name (as in CTM)', 'CTM_LAST');
    ui.alert('Saved. Now run 📞 Dialer → Test CTM connection.');
  } catch (e) { ui.alert(e.message); }
}

function testConnection() {
  const ui = SpreadsheetApp.getUi();
  const sp = PropertiesService.getScriptProperties();
  const res = UrlFetchApp.fetch(CFG.API + '/accounts.json', { headers: auth_(), muteHttpExceptions: true });
  if (res.getResponseCode() >= 300) { ui.alert(`CTM rejected the keys (error ${res.getResponseCode()}).`); return; }
  const accounts = (JSON.parse(res.getContentText()).accounts) || [];
  if (accounts.length === 1) sp.setProperty('CTM_ACCOUNT_ID', String(accounts[0].id));
  else if (accounts.length > 1) {
    const r = ui.prompt('Which CTM account?', 'Type the account ID:\n\n' +
      accounts.map(a => `${a.id} — ${a.name}`).join('\n'), ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() === ui.Button.OK) sp.setProperty('CTM_ACCOUNT_ID', r.getResponseText().trim());
  }
  logSheet_();   // make sure the Dial Log exists and has all columns
  const pa = phoneAccess();
  ui.alert(pa.status === 'ok' && pa.token
    ? 'Connected ✅  The softphone can log in. Open the dialer.'
    : 'Keys work, but CTM would not start the softphone:\n\n' + (pa.message || JSON.stringify(pa).slice(0, 300)) +
      '\n\nCheck that the email you entered is a CTM user login (Set CTM keys).');
}

/**
 * Login token for the embedded CTM softphone.
 * agent = { email, first, last, session } from the dialer's Settings, so each
 * team member's phone logs in as their own CTM user.
 */
function phoneAccess(agent) {
  const sp = PropertiesService.getScriptProperties(), up = PropertiesService.getUserProperties();
  agent = agent || {};
  let sid = agent.session || up.getProperty('CTM_SESSION');
  if (!sid) { sid = Utilities.getUuid(); up.setProperty('CTM_SESSION', sid); }
  const me = {
    email: agent.email || up.getProperty('CTM_EMAIL') || Session.getActiveUser().getEmail(),
    first_name: agent.first || up.getProperty('CTM_FIRST') || '',
    last_name: agent.last || up.getProperty('CTM_LAST') || '',
    session_id: sid
  };
  if (!me.email) return { status: 'error', message: 'Enter your CTM login email in the dialer Settings.' };
  if (agent.email && (agent.first || agent.last)) {          // remember display names for the dashboard
    const names = JSON.parse(sp.getProperty('AGENTS') || '{}');
    names[agent.email] = [agent.first, agent.last].filter(Boolean).join(' ');
    sp.setProperty('AGENTS', JSON.stringify(names));
  }
  const acct = sp.getProperty('CTM_ACCOUNT_ID');
  if (!acct) return { status: 'error', message: 'The dialer owner must run 📞 Dialer → Test CTM connection first.' };
  const res = UrlFetchApp.fetch(`${CFG.APP}/accounts/${acct}/phone_access`, {
    method: 'post', contentType: 'application/json', headers: auth_(), muteHttpExceptions: true,
    payload: JSON.stringify(me)
  });
  let data = {};
  try { data = JSON.parse(res.getContentText()); } catch (e) { data = { status: 'error', message: res.getContentText().slice(0, 200) }; }
  if (res.getResponseCode() >= 300) data.status = 'error';
  return Object.assign(data, { sessionId: sid, email: me.email, first_name: me.first_name, last_name: me.last_name, session_id: sid });
}

/* ═════════ Dialing ═════════ */

function max_(m) { m = Number(m) || CFG.DEFAULT_TRIES; return Math.min(5, Math.max(1, m)); }
function who_(agent) { return (agent && agent.email) || Session.getActiveUser().getEmail() || 'agent'; }

function target_(sheet, c, row, v) {
  const phone = phone_(v[c.phone - 1]);
  const ss = sheet.getParent();
  return phone ? { sid: ss.getId(), list: ss.getName() + ' › ' + sheet.getName(),
    sheet: sheet.getName(), row: row, name: name_(v, c), phone: phone, shown: fmt_(phone),
    tryNo: (Number(v[c.tries - 1]) || 0) + 1 } : null;
}

function isDone_(x, max) {
  if (x.dnc) return true;
  if (x.callback) return x.callback.getTime() > Date.now();          // scheduled callback: wait until it's due
  if (/^(Answered|Done|Skipped|Bad number)/.test(x.status)) return true;
  if (x.outcome && oc_(x.outcome) && oc_(x.outcome).final) return true;
  if (x.outcome && !oc_(x.outcome)) return true;                    // any other outcome typed in by hand
  return x.tries >= max;
}

/* Claims: a client being called by one agent is skipped for everyone else. */
function claimKey_(sid, tab, phone) { return 'claim_' + Utilities.base64EncodeWebSafe(sid + '|' + tab + '|' + phone).slice(0, 200); }
function claimedByOther_(sid, tab, phone, me) {
  const v = CacheService.getScriptCache().get(claimKey_(sid, tab, phone));
  return v && v !== me ? v : null;
}
function claim_(sid, tab, phone, me) { CacheService.getScriptCache().put(claimKey_(sid, tab, phone), me, CFG.CLAIM_MINUTES * 60); }
function dialer_release(t) { if (t) CacheService.getScriptCache().remove(claimKey_(t.sid, t.sheet, t.phone)); return true; }

function asTarget_(sheet, x, rank) {
  const ss = sheet.getParent();
  // Attempts count back-to-back dials only: if the last dial was a while ago, this is attempt 1 again.
  let tries = x.callback ? 0 : x.tries;
  if (tries) { const h = logIndex_()[x.phone] || []; const last = h.length ? h[h.length - 1].at : 0; if (Date.now() - last > CFG.STREAK_MINUTES * 6e4) tries = 0; }
  return { sid: ss.getId(), list: ss.getName() + ' › ' + sheet.getName(), sheet: sheet.getName(), row: x.row, rank: rank,
           name: x.name, phone: x.phone, shown: fmt_(x.phone), tryNo: tries + 1, callback: !!x.callback };
}

/**
 * Next client to dial.
 * o = { start: row to begin at (Start button), afterPhone/afterRank: the client just called,
 *       max, sort }. Due callbacks always come first (except right after pressing Start).
 */
function dialer_next(sid, tab, o, agent) {
  o = o || {};
  const max = max_(o.max), me = who_(agent);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = tab_(sid, tab);
    const c = cols_(sheet);
    const list = order_(sheet, c, o.sort);
    const ok = x => x.phone && !claimedByOther_(sid, tab, x.phone, me);
    if (!o.start) {
      const due = list.filter(x => x.callback && x.callback.getTime() <= Date.now() && !x.dnc && ok(x))
                      .sort((a, b) => a.callback - b.callback)[0];
      if (due) { claim_(sid, tab, due.phone, me); return asTarget_(sheet, due, list.indexOf(due)); }
    }
    let i = 0;
    if (o.start) {
      i = list.findIndex(x => x.row === o.start);
      if (i < 0) i = 0;
      const x = list[i];
      if (x && x.phone) {
        const other = claimedByOther_(sid, tab, x.phone, me);
        if (other) return { busy: other, name: x.name };
        if (x.dnc) return { dnc: true, name: x.name };
        claim_(sid, tab, x.phone, me);
        const t = asTarget_(sheet, x, i);
        if (isDone_(x, max)) t.tryNo = 1;
        return t;
      }
    } else if (o.afterPhone || o.afterRank != null) {
      const j = o.afterPhone ? list.findIndex(x => x.phone === o.afterPhone) : -1;
      i = j >= 0 ? j + 1 : Math.max(0, Number(o.afterRank) || 0);   // client was moved out → same position
    }
    for (; i < list.length; i++) {
      const x = list[i];
      if (!x.phone) { if (!x.status) setStatusRow_(sheet, c, x.row, 'Bad number'); continue; }
      if (isDone_(x, max) || !ok(x)) continue;
      claim_(sid, tab, x.phone, me);
      return asTarget_(sheet, x, i);
    }
    return null;
  } finally { lock.releaseLock(); }
}

/** Previous client (Back button), in the same order as the queue. */
function dialer_prev(sid, tab, o, agent) {
  o = o || {};
  const me = who_(agent);
  const sheet = tab_(sid, tab);
  const c = cols_(sheet);
  const list = order_(sheet, c, o.sort);
  let i = o.beforePhone ? list.findIndex(x => x.phone === o.beforePhone) : -1;
  if (i < 0) i = Math.min(list.length, Number(o.beforeRank) || 0);
  for (i = i - 1; i >= 0; i--) {
    const x = list[i];
    if (!x.phone || x.dnc) continue;
    const other = claimedByOther_(sid, tab, x.phone, me);
    if (other) return { busy: other, name: x.name };
    claim_(sid, tab, x.phone, me);
    const t = asTarget_(sheet, x, i); t.tryNo = 1;
    return t;
  }
  return null;
}

function setStatusRow_(sheet, c, row, text) { sheet.getRange(row, c.status).setValue(text); }

/** About to dial: write Tries + Status on every row with this phone, log the dial. */
function dialer_dialing(t, agent) {
  const hour = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'H'));
  if (hour < CFG.CALL_HOURS.start || hour >= CFG.CALL_HOURS.end) return { ok: false, why: 'Outside calling hours (' + CFG.CALL_HOURS.start + ':00–' + CFG.CALL_HOURS.end + ':00).' };
  const vals = { tries: t.tryNo, status: `Dialing (try ${t.tryNo})…` };
  if (t.callback) vals.callback = '';                                  // the callback is happening now
  setByPhone_(t, vals);
  claim_(t.sid, t.sheet, t.phone, who_(agent));
  const log = logSheet_();
  log.appendRow([new Date(), who_(agent), t.name, t.shown, t.list || t.sheet, t.row, t.tryNo, 'Dialing…', '', '', '', '']);
  return { ok: true, logRow: log.getLastRow() };
}

/**
 * Call ended: read talk time from CTM's call log (fallback: time measured in the page).
 * askMode = 'every' | 'connected' (the agent's setting): when no outcome prompt will follow
 * a missed call, the missed-call text is sent from here.
 */
function dialer_end(t, at, measuredTalk, logRow, max, agent, askMode) {
  max = max_(max);
  let talk = null;
  const acct = PropertiesService.getScriptProperties().getProperty('CTM_ACCOUNT_ID');
  for (let i = 0; i < 3 && talk === null; i++) {
    if (i) Utilities.sleep(1200);
    try {
      const res = UrlFetchApp.fetch(`${CFG.API}/accounts/${acct}/calls.json?per_page=10`, { headers: auth_(), muteHttpExceptions: true });
      const calls = (JSON.parse(res.getContentText()).calls) || [];
      const call = calls.find(x => matches_(x, t.phone) && recent_(x, at));
      if (call && call.talk_time != null) talk = Number(call.talk_time) || 0;
    } catch (e) { /* fall back below */ }
  }
  if (talk === null) talk = measuredTalk || 0;
  const answered = talk >= CFG.ANSWERED_TALK_SECONDS;
  const lastTry = t.tryNo >= max;
  let text = answered ? `Answered (${talk}s)` : (lastTry ? `Done – no answer x${t.tryNo}` : `No answer (${t.tryNo}/${max})`);
  const willAsk = askMode === 'every' || answered || lastTry;
  if (!answered && !willAsk && missedText_(t, lastTry, agent)) text += ' · texted';
  setByPhone_(t, { status: text });
  if (logRow) logSheet_().getRange(logRow, 8, 1, 2).setValues([[text, talk]]);
  return { talk: talk, answered: answered, lastTry: lastTry, text: text,
           suggested: answered ? '' : 'No answer',
           action: answered || lastTry ? 'next' : 'redial', stats: dialer_stats(agent) };
}

/**
 * Save the outcome + notes the agent picked; decide redial vs next.
 * extra = { callbackAt: ISO time } for "Callback scheduled".
 */
function dialer_outcome(t, outcome, notes, logRow, max, agent, extra) {
  max = max_(max);
  extra = extra || {};
  const o = oc_(outcome) || { final: true, answered: true };
  const lastTry = t.tryNo >= max;
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'M/d h:mm a');
  const sheet = tab_(t.sid, t.sheet);
  const c = cols_(sheet);
  let noteText = String(sheet.getRange(t.row, c.notes).getValue() || '');
  if (notes && String(notes).trim()) noteText = (noteText ? noteText + '\n' : '') + `[${stamp} ${who_(agent).split('@')[0]}] ${String(notes).trim()}`;
  let status = o.final ? (o.answered ? 'Answered' : 'Done') + ' – ' + outcome
             : (lastTry ? `Done – ${outcome.toLowerCase()} x${t.tryNo}` : `${outcome} (${t.tryNo}/${max})`);
  const vals = { status: status, outcome: outcome, notes: noteText, callback: '' };

  if (o.callback) {
    const when = toDate_(extra.callbackAt);
    if (!when) throw new Error('Pick a callback date and time.');
    vals.callback = when; vals.tries = 0;
    status = vals.status = 'Callback ' + Utilities.formatDate(when, Session.getScriptTimeZone(), 'M/d h:mm a');
  }
  if (outcome === 'Do not call') addDnc_(t, agent);
  if (!o.answered && missedText_(t, lastTry, agent)) { status += ' · texted'; vals.status = status; }

  setByPhone_(t, vals);
  if (logRow) logSheet_().getRange(logRow, 8, 1, 4).setValues([[status, logSheet_().getRange(logRow, 9).getValue(), outcome, String(notes || '').trim()]]);
  const action = o.final || lastTry ? 'next' : 'redial';
  const moved = o.move ? moveToConverted_(t, agent) : { rows: [], premium: 0 };
  if (logRow && moved.premium) logSheet_().getRange(logRow, 12).setValue(Math.round(moved.premium * 100) / 100);
  if (action === 'next') dialer_release(t);
  return { text: status, action: action, removed: moved.rows, premium: moved.premium, stats: dialer_stats(agent) };
}

/** Move every row of this client to a "Converted" tab in the same sheet, then delete them from the list. */
function moveToConverted_(t, agent) {
  const sheet = tab_(t.sid, t.sheet);
  const ss = sheet.getParent();
  const c = cols_(sheet);
  const width = sheet.getLastColumn(), last = sheet.getLastRow();
  const heads = sheet.getRange(1, 1, 1, width).getValues()[0];
  let conv = ss.getSheetByName('Converted');
  if (!conv) {
    conv = ss.insertSheet('Converted');
    conv.getRange(1, 1, 1, width + 3).setValues([heads.concat(['Converted on', 'Agent', 'From list'])]).setFontWeight('bold');
    conv.setFrozenRows(1);
  }
  const vals = sheet.getRange(2, 1, last - 1, width).getValues();
  const ic = infoCols_(heads.map(x => String(x).trim()));
  const rows = [];
  let premium = 0;
  vals.forEach((v, i) => { if (phone_(v[c.phone - 1]) === t.phone) { rows.push(i + 2); if (ic.premium >= 0) premium += money_(v[ic.premium]); } });
  rows.forEach(r => conv.appendRow(vals[r - 2].concat([new Date(), who_(agent), sheet.getName()])));
  rows.slice().reverse().forEach(r => sheet.deleteRow(r));
  return { rows: rows, premium: premium };
}

function dialer_skip(t, agent) { setByPhone_(t, { status: 'Skipped' }); dialer_release(t); return true; }
function dialer_outcomes() {
  return Object.keys(OUTCOMES).map(k => ({ name: k, final: OUTCOMES[k].final, move: !!OUTCOMES[k].move, callback: !!OUTCOMES[k].callback }));
}

/* ═════════ Do Not Call (one list for every campaign) ═════════ */

function dncSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName('Do Not Call');
  if (!sh) {
    sh = ss.insertSheet('Do Not Call');
    sh.getRange(1, 1, 1, 5).setValues([['Phone', 'Name', 'Added', 'Agent', 'From list']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

/** Every phone on the Do Not Call tab (cached for a minute). Type numbers straight into the tab too. */
function dncSet_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('dnc_set');
  if (hit) return JSON.parse(hit);
  const sh = dncSheet_();
  const set = {};
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(r => { const p = phone_(r[0]); if (p) set[p] = 1; });
  try { cache.put('dnc_set', JSON.stringify(set), 60); } catch (e) { /* too big to cache: fine */ }
  return set;
}

function addDnc_(t, agent) {
  if (dncSet_()[t.phone]) return;
  dncSheet_().appendRow([fmt_(t.phone), t.name, new Date(), who_(agent), t.list || t.sheet]);
  CacheService.getScriptCache().remove('dnc_set');
}

/* ═════════ Missed-call text (CTM) ═════════ */

const TEAM_DEFAULTS = {
  graceDays: 31,           // used when a sheet has a paid-to date but no lapse date
  smsMode: 'off',          // off | last (after the final missed attempt) | every (after every missed call)
  smsFrom: '',             // a text-enabled CTM tracking number
  agency: '',
  smsTemplate: 'Hi {first}, this is {agent} with {agency}. We tried to reach you about your {policies} coverage. Please call us back at {callback}. Reply STOP to opt out.'
};

function dialer_team() {
  const t = JSON.parse(PropertiesService.getScriptProperties().getProperty('TEAM') || '{}');
  return Object.assign({}, TEAM_DEFAULTS, t);
}

function dialer_saveTeam(cfg) {
  const cur = dialer_team();
  ['smsMode', 'smsFrom', 'agency', 'smsTemplate', 'graceDays'].forEach(k => { if (cfg && k in cfg) cur[k] = String(cfg[k] || '').slice(0, 600); });
  cur.graceDays = Math.min(90, Math.max(1, Number(cur.graceDays) || 31));
  if (!/^(off|last|every)$/.test(cur.smsMode)) cur.smsMode = 'off';
  PropertiesService.getScriptProperties().setProperty('TEAM', JSON.stringify(cur));
  return cur;
}

/** For the softphone: the account's tracking numbers (to call from) and team members (to transfer to). Cached 10 min. */
function dialer_ctmDir(fresh) {
  const cache = CacheService.getScriptCache(), hit = !fresh && cache.get('ctmdir1');
  if (hit) return JSON.parse(hit);
  const acct = PropertiesService.getScriptProperties().getProperty('CTM_ACCOUNT_ID');
  const pages = (path, key) => {
    const out = [];
    for (let page = 1; page <= 10; page++) {
      const res = UrlFetchApp.fetch(`${CFG.API}/accounts/${acct}/${path}.json?per_page=100&page=${page}`, { headers: auth_(), muteHttpExceptions: true });
      if (res.getResponseCode() >= 300) break;
      const data = JSON.parse(res.getContentText());
      const rows = data[key] || [];
      rows.forEach(x => out.push(x));
      if (!rows.length || !(data.next_page || data.total_pages > page)) break;
    }
    return out;
  };
  const numbers = pages('numbers', 'numbers').filter(n => n.number && n.active !== false && n.status !== 'inactive')
    .map(n => ({ id: n.id, number: String(n.number), name: n.name || '' }));
  const agents = pages('users', 'users').filter(u => u.email && u.active !== false && u.status !== 'disabled')
    .map(u => ({ id: u.id, uid: u.uid || '', name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.name || u.email, email: u.email }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const out = { numbers: numbers, agents: agents };
  try { cache.put('ctmdir1', JSON.stringify(out), 600); } catch (e) {}
  return out;
}

/** Text-enabled tracking numbers in the CTM account. */
function dialer_smsNumbers() {
  const acct = PropertiesService.getScriptProperties().getProperty('CTM_ACCOUNT_ID');
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const res = UrlFetchApp.fetch(`${CFG.API}/accounts/${acct}/numbers.json?per_page=100&page=${page}`, { headers: auth_(), muteHttpExceptions: true });
    if (res.getResponseCode() >= 300) break;
    const data = JSON.parse(res.getContentText());
    (data.numbers || []).forEach(n => { if (n.sms_enabled) out.push({ number: n.number, name: n.name || '' }); });
    if (!data.next_page && !(data.total_pages > page)) break;
  }
  return out;
}

function sendText_(to, body) {
  const team = dialer_team();
  const acct = PropertiesService.getScriptProperties().getProperty('CTM_ACCOUNT_ID');
  if (!team.smsFrom) return { ok: false, why: 'No texting number chosen in Team settings.' };
  const res = UrlFetchApp.fetch(`${CFG.API}/accounts/${acct}/sms`, {
    method: 'post', contentType: 'application/json', headers: auth_(), muteHttpExceptions: true,
    // CTM reads `to` and `from`; the message field name isn't documented publicly, so send the usual ones.
    payload: JSON.stringify({ from: team.smsFrom, to: '+1' + to, msg: body, message: body, text: body, content: body })
  });
  const code = res.getResponseCode();
  return { ok: code < 300, code: code, why: code < 300 ? '' : res.getContentText().slice(0, 200) };
}

function fillTemplate_(t, agent) {
  const team = dialer_team();
  let kinds = [];
  try { const d = dialer_details(t.sid, t.sheet, t.row); kinds = (d && d.kinds) || []; } catch (e) {}
  const pol = kinds.length ? kinds.join(' and ').toLowerCase() : 'insurance';
  const first = String(t.name || '').split(/\s+/)[0] || 'there';
  const from = phone_(team.smsFrom);
  return team.smsTemplate
    .replace(/\{first\}/g, first.charAt(0).toUpperCase() + first.slice(1).toLowerCase())
    .replace(/\{agent\}/g, (agent && agent.first) || 'your agent')
    .replace(/\{agency\}/g, team.agency || 'our office')
    .replace(/\{policies\}/g, pol)
    .replace(/\{callback\}/g, from ? fmt_(from) : 'this number');
}

/** Send the missed-call text if the team setting says so. Returns true when sent. */
function missedText_(t, lastTry, agent) {
  const team = dialer_team();
  if (team.smsMode === 'off' || (team.smsMode === 'last' && !lastTry)) return false;
  if (dncSet_()[t.phone]) return false;
  const r = sendText_(t.phone, fillTemplate_(t, agent));
  return r.ok;
}

/** Settings → "Send test text" to the agent's own cell. */
function dialer_testText(to, agent) {
  const p = phone_(to);
  if (!p) throw new Error('Enter a 10-digit cell number to send the test to.');
  const sample = { name: (agent && agent.first) || 'Test', sid: null, sheet: null, row: 0 };
  const team = dialer_team();
  const body = team.smsTemplate.replace(/\{first\}/g, sample.name).replace(/\{agent\}/g, (agent && agent.first) || 'your agent')
    .replace(/\{agency\}/g, team.agency || 'our office').replace(/\{policies\}/g, 'cancer')
    .replace(/\{callback\}/g, phone_(team.smsFrom) ? fmt_(phone_(team.smsFrom)) : 'this number');
  return sendText_(p, body);
}

/* ═════════ Team dashboard (from the Dial Log) ═════════ */

/** range = 'today' | 'week' | 'month'. Today also returns yesterday for comparison. */
function dialer_dashboard(range) {
  const sh = logSheet_();
  const n = sh.getLastRow() - 1;
  const now = new Date(), day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let from = new Date(day0);
  if (range === 'week') from.setDate(from.getDate() - ((from.getDay() + 6) % 7));        // since Monday
  if (range === 'month') from.setDate(1);
  const yFrom = new Date(day0.getTime() - 864e5);
  const blank = () => ({ dials: 0, contacts: 0, converted: 0, promises: 0, callbacks: 0, texts: 0, talk: 0, premium: 0 });
  const agents = {}, lists = {}, total = blank(), prev = blank(), listsOf = {};
  const names = JSON.parse(PropertiesService.getScriptProperties().getProperty('AGENTS') || '{}');
  const add = (x, r) => {
    const o = oc_(String(r[9] || '')), res = String(r[7] || '');
    x.dials++;
    if (/^Answered/.test(res) || (o && o.answered)) x.contacts++;
    if (o && o.move) x.converted++;
    if (o && o.promise) x.promises++;
    if (o && o.callback) x.callbacks++;
    if (/texted/.test(res)) x.texts++;
    x.talk += Number(r[8]) || 0;
    x.premium += Number(r[11]) || 0;
  };
  if (n >= 1) sh.getRange(2, 1, n, 12).getValues().forEach(r => {
    if (!(r[0] instanceof Date)) return;
    if (range !== 'week' && range !== 'month' && r[0] >= yFrom && r[0] < day0) add(prev, r);
    if (r[0] < from) return;
    const an = names[r[1]] || String(r[1]).split('@')[0];
    const campaign = String(r[4]).split(' › ')[0];
    add(agents[an] = agents[an] || blank(), r);
    add(lists[campaign] = lists[campaign] || blank(), r);
    (listsOf[campaign] = listsOf[campaign] || {})[String(r[4])] = 1;
    add(total, r);
  });
  const rows = obj => Object.keys(obj).map(k => Object.assign({ name: k, lists: listsOf[k] ? Object.keys(listsOf[k]).length : 0 }, obj[k]))
    .sort((x, y) => y.converted - x.converted || y.contacts - x.contacts || y.dials - x.dials);
  return { range: range || 'today', total: total, prev: (range === 'week' || range === 'month') ? null : prev,
           agents: rows(agents), lists: rows(lists), agency: dialer_team().agency || '' };
}

/** Write status/tries/outcome/notes to every row of this client (same phone). */
function setByPhone_(t, vals) {
  const sheet = tab_(t.sid, t.sheet);
  const c = cols_(sheet);
  const last = sheet.getLastRow();
  const phones = sheet.getRange(2, c.phone, last - 1, 1).getValues();
  phones.forEach((p, i) => {
    if (phone_(p[0]) !== t.phone) return;
    const r = i + 2;
    if ('status' in vals) sheet.getRange(r, c.status).setValue(vals.status);
    if ('tries' in vals) sheet.getRange(r, c.tries).setValue(vals.tries);
    if ('outcome' in vals) sheet.getRange(r, c.outcome).setValue(vals.outcome);
    if ('notes' in vals) sheet.getRange(r, c.notes).setValue(vals.notes);
    if ('callback' in vals) sheet.getRange(r, c.callback).setValue(vals.callback);
  });
}

/* ═════════ Dial log / KPIs ═════════ */

const LOG_HEAD = ['Time', 'Agent', 'Client', 'Phone', 'Campaign › tab', 'Row', 'Try #', 'Result', 'Talk (sec)', 'Outcome', 'Notes', 'Premium saved'];

function logSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName('Dial Log');
  if (!sh) {
    sh = ss.insertSheet('Dial Log');
    sh.getRange('A:A').setNumberFormat('m/d/yyyy h:mm:ss am/pm');
    sh.setFrozenRows(1);
  }
  const head = sh.getRange(1, 1, 1, LOG_HEAD.length).getValues()[0];
  if (head.join('|') !== LOG_HEAD.join('|')) sh.getRange(1, 1, 1, LOG_HEAD.length).setValues([LOG_HEAD]).setFontWeight('bold');
  return sh;
}

function dialer_logResult(logRow, text, talk) {
  logSheet_().getRange(logRow, 8, 1, 2).setValues([[text, talk == null ? '' : talk]]);
  return true;
}

/** Today's dials / answered / talk time for this agent. */
function dialer_stats(agent) {
  const sh = logSheet_();
  const n = sh.getLastRow() - 1;
  const out = { dials: 0, answered: 0, talk: 0 };
  if (n < 1) return out;
  const me = who_(agent), today = new Date().toDateString();
  sh.getRange(2, 1, n, 11).getValues().forEach(r => {
    if (!(r[0] instanceof Date) || r[0].toDateString() !== today || r[1] !== me) return;
    out.dials++;
    const o = oc_(String(r[9]));
    if (/^Answered/.test(String(r[7])) || (o && o.answered)) out.answered++;
    out.talk += Number(r[8]) || 0;
  });
  return out;
}

/* ═════════ Helpers ═════════ */

function cols_(sheet) {
  const width = Math.max(sheet.getLastColumn(), 1);
  let h = sheet.getRange(1, 1, 1, width).getValues()[0].map(x => String(x).trim());
  let next = width + 1;
  ['Status', 'Tries', 'Outcome', 'Notes', 'Callback'].forEach(n => {
    if (!h.some(x => x.toLowerCase() === n.toLowerCase())) sheet.getRange(1, next++).setValue(n).setFontWeight('bold');
  });
  h = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(x => String(x).trim());
  const find = (re, not) => h.findIndex(x => x && re.test(x) && !(not && not.test(x))) + 1 || null;
  const c = {
    phone: find(/^(primary )?phone( number)?$/i) || find(/phone|cell|mobile|tel/i, /fax|agent|producer/i),
    name: find(/^(full )?name$/i) || find(/insured.*name|client.*name|member.*name|owner.*name|policyholder/i, /agent|producer/i),
    first: find(/first/i, /agent|producer/i),
    last: find(/last ?name|surname/i, /agent|producer/i),
    status: find(/^status$/i), tries: find(/^tries$/i),
    outcome: find(/^outcome$/i), notes: find(/^notes$/i), callback: find(/^callback$/i)
  };
  if (!c.phone) throw new Error('No phone column found. Put a header like "Phone" in row 1.');
  return c;
}

function name_(r, c) {
  if (c.name) return String(r[c.name - 1] || '').trim() || 'Client';
  return [c.first && r[c.first - 1], c.last && r[c.last - 1]].filter(Boolean).join(' ').trim() || 'Client';
}

function phone_(v) {
  let d = String(v == null ? '' : v).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return /^[2-9]\d{9}$/.test(d) ? d : null;
}

function fmt_(p) { return `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}`; }

function matches_(call, phone) {
  return Object.keys(call).some(k => /number|phone/i.test(k) &&
    (typeof call[k] === 'string' || typeof call[k] === 'number') && phone_(call[k]) === phone);
}

function recent_(call, at) {
  const t = call.unix_time ? Number(call.unix_time) * 1000 : Date.parse(call.called_at || '');
  return !t || isNaN(t) || t >= at - 60000;
}

function auth_() {
  const p = PropertiesService.getScriptProperties();
  return { Authorization: 'Basic ' + Utilities.base64Encode(p.getProperty('CTM_ACCESS_KEY') + ':' + p.getProperty('CTM_SECRET_KEY')) };
}
