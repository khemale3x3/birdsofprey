let currentTab = 'today';
let companyDrill = false;      // true while viewing a single company's contacts
let _companies = [], _prospects = [], _campaigns = [];
let _signals = null;           // last /api/signals payload, for the cohort builder
let _desk = { items: [], i: 0 };

// ── Appearance ──
//
// Three states, not two: "auto" follows the OS and is the default, so the
// dashboard matches the rest of your machine until you deliberately override
// it. Stored per-browser; nothing is sent anywhere.

const THEMES = ['auto', 'light', 'dark'];

function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', mode);
  document.querySelectorAll('[data-theme-opt]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.themeOpt === mode)));
}

function setTheme(mode) {
  try { localStorage.setItem('ale-theme', mode); } catch { /* private mode */ }
  applyTheme(mode);
}

(function initTheme() {
  let saved = 'auto';
  try {
    // Carry the choice over from Harvey, Ale's old name.
    const legacy = localStorage.getItem('harvey-theme');
    if (legacy && !localStorage.getItem('ale-theme')) localStorage.setItem('ale-theme', legacy);
    if (legacy) localStorage.removeItem('harvey-theme');
    saved = localStorage.getItem('ale-theme') || 'auto';
  } catch { /* ignore */ }
  applyTheme(THEMES.includes(saved) ? saved : 'auto');
})();

// ── Utilities ──

function escHtml(s) {
  if (s === null || s === undefined || s === '') return '';
  return String(s).replace(/[&<>"']/g, ch => (
    {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]
  ));
}

// A value placed inside an onclick handler as a JS string: JSON-quote it,
// then escape for the attribute (escHtml alone is undone before the JS runs).
function jsq(v) {
  return escHtml(JSON.stringify(String(v ?? '')));
}

// The reason a failed action gave, or a fallback when it gave none.
function failMsg(data, fallback) {
  return (data && (data.message || data.error || data.detail)) || fallback;
}

// Lookup tables keyed by stored strings: "constructor" must not hit Object's.
function own(table, key) {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

// Links built from collected data (websites, profiles) open only as http(s):
// a javascript: URL from a scraped page must never run in the dashboard.
function safeHref(u) {
  const s = String(u || '').trim();
  return /^https?:\/\//i.test(s) ? escHtml(s) : '';
}

// ── One status vocabulary ──
//
// Ale's tables each carry their own words for state: a prospect is `new`,
// a campaign is `draft`, an email is `pending_review`, a signal is `proposed`.
// Five of those mean "waiting on you" and the old dashboard styled every one
// differently. Everything now resolves through this map, so a status reads the
// same way no matter which table it came out of.
//
// tone: waiting (needs a human) | active (in flight) | good | bad | idle
const STATUS = {
  // prospects
  new:            ['New', 'active'],
  contacted:      ['Contacted', 'active'],
  replied:        ['Replied', 'good'],
  accepted_offer: ['Said yes to your offer', 'good'],
  interested:     ['Interested', 'good'],
  meeting:        ['Meeting booked', 'note'],
  not_interested: ['Not interested', 'bad'],
  bounced:        ['Bounced', 'bad'],
  write_failed:   ["Couldn't write", 'bad'],
  no_tip:         ['Nothing to write about yet', 'idle'],
  queued:         ['Queued', 'active'],
  opted_out:      ['Opted out', 'bad'],
  // campaigns
  draft:          ['Draft', 'waiting'],
  active:         ['Active', 'good'],
  completed:      ['Completed', 'idle'],
  paused:         ['Paused', 'bad'],
  // conversations
  open:           ['Open', 'active'],
  closed:         ['Closed', 'idle'],
  closed_won:     ['Won', 'good'],
  closed_lost:    ['Lost', 'bad'],
  objection:      ['Objection', 'waiting'],
  question:       ['Question', 'active'],
  ooo:            ['Out of office', 'idle'],
  wrong_person:   ['Wrong person', 'waiting'],
  unsubscribe:    ['Unsubscribed', 'bad'],
  escalate:       ['Needs a human', 'bad'],
  needs_human:    ['Needs you', 'waiting'],
  // outbox
  pending_review: ['Waiting on you', 'waiting'],
  approved:       ['Approved', 'good'],
  sending:        ['Sending now', 'active'],
  scheduled:      ['Scheduled', 'active'],
  sent:           ['Sent', 'good'],
  awaiting_reply: ['Awaiting reply', 'active'],
  failed:         ['Failed', 'bad'],
  rejected:       ['Rejected', 'idle'],
  cancelled:      ['Cancelled', 'idle'],
  received:       ['Received', 'active'],
  processing:     ['Writing reply', 'active'],
  not_consented:  ['No reply consent', 'idle'],
  unknown:        ['Delivery uncertain', 'bad'],
  held:           ['Held', 'waiting'],
  // signals
  proposed:       ['Waiting on you', 'waiting'],
  confirmed:      ['Confirmed', 'good'],
  // email deliverability
  verified:       ['Verified', 'good'],
  risky:          ['Catch-all', 'waiting'],
  guess:          ['Unverified', 'idle'],
  invalid:        ['Invalid', 'bad'],
  // runs
  running:        ['Running', 'active'],
  stale:          ['Stale', 'bad'],
  stalled:        ['Stopped', 'bad'],
};

function statusMeta(status) {
  const key = String(status || '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const hit = own(STATUS, key);
  if (hit) return { label: hit[0], tone: hit[1] };
  const label = String(status || 'unknown').replace(/_/g, ' ');
  return { label: label.charAt(0).toUpperCase() + label.slice(1), tone: 'idle' };
}

function badge(status) {
  const m = statusMeta(status);
  return '<span class="badge t-' + m.tone + '">' + escHtml(m.label) + '</span>';
}

function formatDate(d) {
  if (!d) return '';
  try {
    let t = String(d).trim().replace(' ', 'T');
    if (/^\d{4}-\d\d-\d\dT/.test(t) && !/[zZ]$|[+-]\d\d:?\d\d$/.test(t)) t += 'Z';  // stored UTC
    const dt = new Date(t);
    if (isNaN(dt)) return escHtml(d);
    return dt.toLocaleString('en-US', {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  } catch { return escHtml(d); }
}

function formatCalendarDate(value, timezone) {
  if (!value) return '';
  try {
    let text = String(value).trim().replace(' ', 'T');
    if (/^\d{4}-\d\d-\d\dT/.test(text) && !/[zZ]$|[+-]\d\d:?\d\d$/.test(text)) text += 'Z';
    const date = new Date(text);
    if (isNaN(date)) return escHtml(value);
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC', month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
    }).format(date);
  } catch { return escHtml(value); }
}

// ── Small render helpers ──

// The sprite in index.html holds every icon; this just references one.
function icon(name, cls) {
  return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
}

function initials(first, last) {
  const a = String(first || '').trim(), b = String(last || '').trim();
  const ch = x => Array.from(x)[0] || '';  // whole characters, not UTF-16 halves
  const s = (ch(a) + ch(b)) || '?';
  return escHtml(s.toUpperCase());
}

// Stored times are UTC, often without a zone ("2026-10-21 03:07:57").
function parseTs(d) {
  let t = String(d || '').trim().replace(' ', 'T');
  if (t && !/[zZ]$|[+-]\d\d:?\d\d$/.test(t)) t += 'Z';
  return new Date(t);
}

// "3m ago", "5h ago", "Yesterday", then a date: recent things read faster.
function relTime(d) {
  if (!d) return '';
  const dt = parseTs(d);
  if (isNaN(dt)) return escHtml(d);
  const mins = Math.round((Date.now() - dt) / 60000);
  if (mins < -1 && mins > -60) return 'in ' + -mins + 'm';
  if (mins < -1 && mins > -60 * 24) return 'in ' + Math.round(-mins / 60) + 'h';
  if (mins >= -1 && mins < 1) return 'just now';
  if (mins >= 1 && mins < 60) return mins + 'm ago';
  if (mins >= 60 && mins < 60 * 24) return Math.round(mins / 60) + 'h ago';
  if (mins >= 60 * 24 && mins < 60 * 48) return 'Yesterday';
  const opts = {month: 'short', day: 'numeric'};
  if (dt.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return dt.toLocaleDateString('en-US', opts);
}

function dayLabel(d) {
  const dt = parseTs(d);
  if (isNaN(dt)) return '';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(dt); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today - that) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return dt.toLocaleDateString('en-US', {weekday: 'long', month: 'short', day: 'numeric'});
}

function timeOfDay(d) {
  const dt = parseTs(d);
  return isNaN(dt) ? '' : dt.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});
}

// Columns of a tiny bar chart; the last day is "today".
function sparkBars(values, title) {
  const vals = (values || []).map(v => Number(v) || 0);
  if (!vals.length) return '';
  const max = Math.max(...vals, 1);
  return '<span class="spark" role="img" aria-label="' + escHtml(title || 'trend') + '">' +
    vals.map((v, i) => '<i class="' + (v ? 'on' : '') + '" style="height:' +
      Math.max(2, Math.round(v / max * 28)) + 'px" title="' + v + '"></i>').join('') + '</span>';
}

// A segmented meter, 0-100.
function meterHtml(pct, segments) {
  const n = segments || 10;
  const v = Math.max(0, Math.min(100, Number(pct) || 0));
  const on = Math.round(v / 100 * n);
  return '<span class="meter-row"><span class="meter" role="meter" aria-valuemin="0" ' +
    'aria-valuemax="100" aria-valuenow="' + v + '">' +
    Array.from({length: n}, (_, i) => '<i class="' + (i < on ? 'on' : '') + '"></i>').join('') +
    '</span><span class="v">' + v + '</span></span>';
}

const SOURCE_LABELS = {
  company_website: 'Team page', known_company_backfill: 'Team page',
  scraped_mailto: 'Published address', hunter_domain_search: 'Hunter', linkedin_search: 'LinkedIn',
  job_board: 'Job board', web_search: 'Web search', company_inbox: 'Company inbox',
  osm: 'OpenStreetMap', dataforseo_listings: 'DataForSEO', dataforseo_serp: 'DataForSEO SERP', dataforseo_maps: 'DataForSEO Maps',
  serper: 'Serper', tinyfish: 'TinyFish', scavio_maps: 'Scavio Maps', scavio_search: 'Scavio Search',
};
function sourceLabel(s) {
  if (!s) return '';
  return escHtml(Object.prototype.hasOwnProperty.call(SOURCE_LABELS, s) ? SOURCE_LABELS[s]
    : String(s).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()));
}

const AGENT_ICONS = {scout: 'discover', writer: 'pen', sender: 'campaigns', handler: 'message',
                     analyst: 'usage', user: 'contacts', main: 'refresh'};
// One plain sentence per logged action, from the details each agent records.
function actionText(a) {
  const d = a.details || {};
  const who = escHtml(d.prospect_email || d.prospect || d.to || '');
  const camp = escHtml(d.campaign_name || d.campaign || '');
  const intent = d.intent ? ' · ' + escHtml(String(d.intent).replace(/_/g, ' ')) : '';
  const n = (v, one, many) => (Number(v) || 0) + ' ' + ((Number(v) || 0) === 1 ? one : many);
  switch (a.action_type) {
    case 'prospect': return 'Found ' + n(d.prospects_found, 'new contact', 'new contacts');
    case 'write_campaign': return 'Wrote “' + camp + '” for ' + n(d.prospect_count, 'contact', 'contacts');
    case 'write_failed': return 'Couldn’t write for some contacts' + (camp ? ' in “' + camp + '”' : '');
    case 'stage_campaign': return 'Queued ' + n(d.staged, 'email', 'emails') + ' from “' + camp + '”' +
      (d.mode ? ' · ' + escHtml(d.mode) : '');
    case 'send_campaign': return 'Sent “' + camp + '” to Instantly · ' + n(d.leads_added, 'lead', 'leads');
    case 'email_sent': return d.kind === 'reply' ? 'Sent a reply to ' + who
      : 'Sent email ' + escHtml(String(d.step || 1)) + ' to ' + who;
    case 'reply': return 'Answered ' + who + intent;
    case 'reply_queued': return 'Drafted a reply to ' + who + intent;
    case 'opt_out': return who + ' opted out' + (d.why ? ' · ' + escHtml(d.why) : '');
    case 'opt_out_undone': return 'You undid ' + (who || 'a contact') + '’s opt-out';
    case 'reply_after_opt_out': return who + ' wrote again after opting out · no reply sent';
    case 'escalation': return 'Flagged ' + who + ' for you' + (d.reason ? ' · ' + escHtml(d.reason) : '');
    case 'bounce': return 'Email to ' + who + ' bounced';
    case 'manual_send': return 'You marked a contact as emailed by hand';
    case 'manual_send_undone': return 'You undid a hand-sent mark';
    case 'outbox_edited': return 'You edited a draft';
    case 'conversation_status':
      return d.to === 'closed' ? 'You closed a conversation'
        : d.from === 'needs_human' ? 'You handed a conversation back to Ale' : 'You reopened a conversation';
  }
  const text = escHtml(String(a.action_type || '').replace(/_/g, ' '));
  return a.agent === 'main' ? 'Heartbeat: ' + text : text;
}

function emptyState(glyph, title, copy) {
  return '<div class="empty"><div class="glyph">' + glyph + '</div>' +
    '<div class="title">' + title + '</div>' +
    '<div class="copy">' + copy + '</div></div>';
}

function offlineState() {
  return emptyState('&#9888;', 'Dashboard can\'t reach the server',
    'The dashboard process may have stopped. Restart it with <b>ale dashboard</b> and refresh this page.');
}

function setPageLoadState(id, state, detail = '') {
  const page = document.getElementById(id);
  if (!page) return;
  let panel = Array.from(page.children).find(child =>
    child.classList.contains('page-load-state'));
  if (state === 'ready') {
    panel?.remove();
    page.removeAttribute('aria-busy');
    return;
  }
  if (!panel) {
    panel = document.createElement('div');
    panel.className = 'page-load-state';
    const heading = Array.from(page.children).find(child =>
      child.classList.contains('section-head'));
    if (heading) heading.insertAdjacentElement('afterend', panel);
    else page.insertBefore(panel, page.firstChild);
  }
  if (state === 'loading') {
    page.setAttribute('aria-busy', 'true');
    panel.className = 'page-load-state page-load-pending';
    panel.setAttribute('role', 'status');
    panel.innerHTML = '<span class="page-spinner" aria-hidden="true"></span>' +
      '<span>Loading this page…</span>';
    return;
  }
  page.removeAttribute('aria-busy');
  panel.className = 'page-load-state page-load-error';
  panel.setAttribute('role', 'alert');
  panel.innerHTML = '<div><b>Could not load this page</b>' +
    '<p>' + escHtml(detail || 'The dashboard request failed. Check the connection and retry.') + '</p>' +
    '<button class="btn btn-secondary btn-sm" type="button" onclick="retryCurrentPage()">Retry</button></div>';
}

function retryCurrentPage() {
  loadCurrentTab();
}

async function api(path, opts) {
  try {
    const r = await authFetch(path, opts);
    if (await lockIfRefused(r)) return null;
    if (!r.ok) {
      // An action the server refused says why ("a run is already going");
      // pass that body on so the toast can show it. Reads stay null.
      if (!opts || !opts.method || opts.method === 'GET') return null;
      const body = await r.json().catch(() => null);
      return body && typeof body === 'object' ? {success: false, ...body} : null;
    }
    return await r.json();
  } catch {
    return null;
  }
}

// ── Locked: no token, a wrong one, or the server can't load its own ──

let _locked = false;

async function lockIfRefused(r) {
  if (r.status !== 401 && r.status !== 503) {
    if (r.ok && _locked) hideLock();
    return false;
  }
  let why = '';
  if (r.status === 503) {
    try { why = ((await r.json()) || {}).message || ''; } catch { /* ignore */ }
  }
  showLock(r.status === 503
    ? 'The dashboard server can\'t use its token file, so it is refusing every request. ' + why
    : authToken()
      ? 'The saved token was not accepted (the dashboard may have a new one).'
      : 'This tab doesn\'t have the dashboard token yet.');
  return true;
}

function showLock(reason) {
  _locked = true;
  const el = document.getElementById('lock-screen');
  if (!el) return;
  document.getElementById('lock-reason').textContent = reason;
  el.style.display = 'flex';
  const dot = document.getElementById('header-dot');
  const text = document.getElementById('header-status-text');
  if (dot) dot.className = 'status-dot offline';
  if (text) text.textContent = 'Locked';
}

function hideLock() {
  _locked = false;
  const el = document.getElementById('lock-screen');
  if (el) el.style.display = 'none';
}

function unlockWithToken(event) {
  event.preventDefault();
  const input = document.getElementById('lock-token');
  const value = (input.value || '').trim();
  input.value = '';
  if (!setAuthToken(value)) {
    document.getElementById('lock-reason').textContent =
      'That doesn\'t look like a dashboard token. Copy it again from the link or data/dashboard-token.';
    return;
  }
  hideLock();
  loadCurrentTab();
  loadAleStatus();
}

// Downloads go through the same authorised fetch and are handed to the
// browser as a local blob, so no download URL ever carries the token.
async function downloadCsv(path, filename, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await authFetch(path);
    if (await lockIfRefused(r)) return;
    if (!r.ok) { showToast('Export failed.', 'error'); return; }
    const href = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  } catch {
    showToast('Export failed — is the dashboard still running?', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function showToast(msg, type) {
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

function toggleVisibility(inputId) {
  const el = document.getElementById(inputId);
  if (!el) return;
  el.type = el.type === 'password' ? 'text' : 'password';
  const button = el.parentElement?.querySelector(`button[onclick="toggleVisibility('${inputId}')"]`);
  if (button) {
    const visible = el.type === 'text';
    button.textContent = visible ? 'Hide' : 'Show';
    button.setAttribute('aria-pressed', String(visible));
  }
}

// ── Tabs ──

function showTab(id, btn) {
  const section = document.getElementById(id);
  if (!section || !section.classList.contains('section')) {
    showToast('That dashboard page is unavailable.', 'error');
    return;
  }
  currentTab = id;
  if (id === 'companies') companyDrill = false;
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
  section.classList.add('active');
  if (!btn) btn = navButtonForTab(id);
  if (btn) btn.classList.add('active');
  const url = new URL(window.location.href);
  if (id === 'today') url.searchParams.delete('tab');
  else url.searchParams.set('tab', id);
  const nextUrl = url.pathname + url.search + url.hash;
  if (nextUrl !== window.location.pathname + window.location.search + window.location.hash) {
    history.pushState({tab: id}, '', nextUrl);
  }
  loadCurrentTab();
}

function navButtonForTab(id) {
  return Array.from(document.querySelectorAll('nav button'))
    .find(item => (item.getAttribute('onclick') || '').includes("'" + id + "'"));
}

function tabFromLocation() {
  const id = new URLSearchParams(window.location.search).get('tab');
  return id && navButtonForTab(id) && document.getElementById(id)?.classList.contains('section')
    ? id : 'today';
}

window.addEventListener('popstate', () => {
  const id = tabFromLocation();
  currentTab = id;
  if (id === 'companies') companyDrill = false;
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
  document.getElementById(id)?.classList.add('active');
  navButtonForTab(id)?.classList.add('active');
  loadCurrentTab();
});

function goBrandHome(event) {
  event?.preventDefault();
  showTab('today', navButtonForTab('today'));
}

async function loadCurrentTab() {
  const pageId = currentTab;
  const pageLoaders = {
    activity: loadActivity,
    usage: loadUsage,
    controls: async () => {
      const results = await Promise.all([
        loadAleStatus(), loadLogs(), loadAutomationMode(),
      ]);
      return results.every(result => result !== false);
    },
    settings: async () => {
      const results = await Promise.all([
        loadSettings(), loadSendingModeCard(), loadCalendarSettings(),
      ]);
      return results.every(result => result !== false);
    },
    ai: loadAiPage,
    knowledge: loadKnowledge,
    studio: loadAssetStudio,
    help: async () => true,
  };
  const pageLoader = pageLoaders[pageId];
  if (pageLoader) {
    setPageLoadState(pageId, 'loading');
    try {
      const loaded = await pageLoader();
      if (currentTab === pageId) {
        setPageLoadState(pageId, loaded === false ? 'error' : 'ready');
      }
    } catch (error) {
      console.error('Dashboard page failed to load:', pageId, error);
      if (currentTab === pageId) setPageLoadState(pageId, 'error');
    }
    return;
  }
  switch (currentTab) {
    case 'today': loadLiveStatus(); loadRenameNotice(); loadToday(); loadTrend(); loadFunnel(); loadSetupStatus(); loadRuns(); loadTodayActivity(); break;
    case 'signals': loadSignals(); break;
    case 'discover': loadDiscoverProviders(); break;
    case 'companies': if (!companyDrill) loadCompanies(); break;
    case 'prospects': loadProspects(); break;
    case 'campaigns': loadCampaigns(); break;
    case 'outbox': loadOutbox(); break;
    case 'conversations': loadConversations(); break;
    case 'meetings': loadMeetings(); break;
    case 'inbound': loadInbound(); break;
    case 'inboxes': loadInboxes(); break;
    case 'company': loadCompany(); break;
  }
}

// ── Today: what needs a human ──

async function loadToday() {
  const data = await api('/api/today');
  const el = document.getElementById('today-queue');
  if (!data) { el.innerHTML = offlineState(); return; }
  if (data.error) {
    // A failed check must never read as "Nothing needs you".
    el.innerHTML = emptyState(icon('alert'), 'Couldn\'t check what needs you',
      'The dashboard hit an error reading Ale\'s data: ' + escHtml(data.error));
    return;
  }

  navCount('nav-today', (data.items || []).filter(i => i.tone !== 'good').length);
  navCount('nav-outbox', (data.stats || {}).outbox_pending || 0);
  navCount('nav-signals', (data.stats || {}).signals_proposed || 0);
  navCount('nav-conversations', (data.stats || {}).needs_human || 0);
  _todayStats = data.stats || {};
  renderFigures(_todayStats);

  const items = data.items || [];
  if (!items.length) {
    el.innerHTML = '<div class="queue-clear">' +
      '<div class="queue-icon">' + icon('check') + '</div><div>' +
      '<div class="qtitle">Nothing needs you</div>' +
      '<div class="qdetail">Ale has everything it needs. Anything that requires a ' +
      'decision — an email to approve, a signal to confirm — shows up here.</div>' +
      '</div></div>';
    return;
  }

  const glyph = {bad: 'alert', warn: 'flag', good: 'check'};
  el.innerHTML = '<div class="queue">' + items.map(it => {
    const tone = escHtml(it.tone || 'warn');
    return '<div class="queue-item ' + tone + '">' +
      '<div class="queue-icon">' + icon(glyph[it.tone] || 'flag') + '</div>' +
      '<div class="qtext">' +
        '<div class="qtitle">' + escHtml(it.title) + '</div>' +
        '<div class="qdetail">' + escHtml(it.detail) + '</div>' +
      '</div>' +
      '<button class="btn btn-secondary btn-sm" onclick="goTab(' + jsq(it.tab) + ')">' +
        escHtml(it.action) + icon('arrow') + '</button>' +
    '</div>';
  }).join('') + '</div>';
}

// ── Live status: the "what's happening?" answer, kept on screen ──

async function loadLiveStatus() {
  const el = document.getElementById('live-status');
  if (!el) return;
  const d = await api('/api/live-status');
  if (!d || !Array.isArray(d.steps)) {
    // Keep the last good numbers on screen, but never let them pass for live.
    const flag = el.querySelector('.live-flag');
    if (flag) flag.textContent = "Can't reach Ale right now — numbers below may be old.";
    else el.innerHTML = '<p class="muted live-flag">Can\'t reach Ale right now. ' +
      'Is the dashboard window still open?</p>';
    return;
  }
  const glyph = {done: icon('check'), running: '<span class="pulse"></span>', partial: '', waiting: ''};
  const fill = {done: 'var(--good)', running: 'var(--accent)', partial: 'var(--accent)', waiting: 'var(--line-strong)'};
  const rows = d.steps.map(s => {
    const st = Object.prototype.hasOwnProperty.call(glyph, s.state) ? s.state : 'waiting';
    const pct = s.total ? Math.min(100, Math.round(100 * s.done / s.total)) : 0;
    const bar = s.total
      ? '<div class="bar"><span style="width:' + pct + '%;background:' + fill[st] + '"></span></div>'
      : '';
    return '<div class="step">' +
      '<span class="step-icon ' + st + '">' + glyph[st] + '</span>' +
      '<span class="step-label">' + escHtml(s.label) + '</span>' +
      '<span class="step-detail">' + escHtml(s.detail) + '</span>' + bar +
    '</div>';
  }).join('');
  const jobName = r => r.stage === 'profile' ? 'Reading websites'
    : r.stage === 'discover' ? 'Searching for businesses (' + (r.provider || '') + ')'
    : String(r.stage || 'Job');
  const running = d.running || [];
  const runningHtml = running.length
    ? running.map(r => '<span class="live-now"><span class="pulse"></span>' + escHtml(jobName(r)) +
        ' · ' + r.elapsed_min + ' min' + (r.eta_text ? ' · ' + escHtml(r.eta_text) : '') + '</span>').join('')
    : '<span class="live-now">Nothing running right now</span>';
  const stoppedHtml = (d.stopped || []).length
    ? '<div class="banner bad" style="margin:8px 0 0">' + icon('alert') + '<p style="color:inherit">' +
      (d.stopped || []).map(r => escHtml(jobName(r))).join(', ') + ' stopped before finishing.</p></div>'
    : '';
  el.innerHTML =
    '<div class="live-head">' + runningHtml +
      '<span class="setup-pct">Cost so far $' + Number(d.cost_usd || 0).toFixed(2) + '</span></div>' +
    stoppedHtml +
    '<div class="steps">' + rows + '</div>' +
    (d.next ? '<div class="live-next">' + icon('arrow') + '<span><b>Next</b> · ' + escHtml(d.next) + '</span>' +
      (d.next_tab ? '<button class="btn btn-secondary btn-sm" onclick="goTab(' + jsq(d.next_tab) + ')">Go</button>' : '') +
      '</div>' : '') +
    '<div class="live-flag">Updated ' + new Date().toLocaleTimeString() + ' · refreshes every 10 seconds</div>';
}

// KPI cards. Totals come from /api/today; the 14-day bars from /api/trend.
function renderFigures(stats) {
  const el = document.getElementById('today-kpis');
  if (!el) return;
  const t = _trend || {};
  const sum = a => (a || []).reduce((x, y) => x + (Number(y) || 0), 0);
  const last7 = a => sum((a || []).slice(-7));
  const card = (label, value, spark, note) =>
    '<div class="kpi"><div class="kpi-label">' + label + '</div>' +
    '<div class="kpi-main"><span class="kpi-value' + (value ? '' : ' zero') + '">' + value + '</span>' + spark + '</div>' +
    '<span class="kpi-note">' + note + '</span></div>';

  // Instantly sends from its own servers, so the Outbox never sees them.
  const sent = stats.email_provider === 'instantly'
    ? card('Emails sent', '&mdash;', '', 'Instantly tracks sends')
    : card('Emails sent', sum(t.sent), sparkBars(t.sent, 'Emails sent per day, last 14 days'),
           'last 14 days · <b>' + (stats.outbox_approved || 0) + '</b> scheduled');
  const waiting = (stats.outbox_pending || 0) + (stats.needs_human || 0);
  const waitNote = [
    stats.outbox_pending ? stats.outbox_pending + ' to approve' : '',
    stats.needs_human ? stats.needs_human + ' handed to you' : '',
  ].filter(Boolean).join(' · ') || 'nothing to approve';
  const facts = document.getElementById('today-facts');
  if (facts) facts.innerHTML =
    '<span><b>' + (stats.companies || 0) + '</b> companies</span>' +
    '<span><b>' + (stats.unprofiled || 0) + '</b> sites not read yet</span>' +
    '<span><b>' + (stats.signals_confirmed || 0) + '</b> signals on</span>';

  el.innerHTML = '<div class="kpis">' +
    card('Contacts found', stats.prospects || 0, sparkBars(t.found, 'Contacts found per day, last 14 days'),
         '<b>+' + last7(t.found) + '</b> this week') +
    sent +
    card('Conversations', stats.open_conversations || 0, sparkBars(t.replies, 'New replies per day, last 14 days'),
         '<b>' + sum(t.replies) + '</b> new in 14 days') +
    card('Waiting on you', waiting, '', waitNote) +
  '</div>';
}

let _todayStats = {};
let _trend = null;

async function loadTrend() {
  const t = await api('/api/trend?days=14&tz=' + -new Date().getTimezoneOffset());
  if (t && Array.isArray(t.days)) { _trend = t; renderFigures(_todayStats); }
}

// Contacts by stage: one bar, one legend, from /api/stats.
async function loadFunnel() {
  const el = document.getElementById('today-figures');
  if (!el) return;
  const data = await api('/api/stats');
  if (!data) return;  // offline: keep the last numbers; Today's queue says so
  if (data.error) { el.innerHTML = '<p class="muted" style="font-size:13px">Couldn\'t read the pipeline.</p>'; return; }
  const total = (data.prospects || {}).total || 0;
  const pipe = data.pipeline || {};
  const stages = [
    ['To write', pipe.to_write || 0, 'c-accent-soft'],
    ['Contacted', pipe.contacted || 0, 'c-accent'],
    ['Replied', pipe.replied || 0, 'c-active'],
    ['Interested', pipe.interested || 0, 'c-good'],
    ['Ready to meet', pipe.ready_to_meet || 0, 'c-note'],
    ['Closed out', pipe.closed_out || 0, 'c-idle'],
  ];
  if (!total) {
    el.innerHTML = '<p class="muted" style="font-size:13px">No contacts yet. Scout adds them as it finds people.</p>';
    return;
  }
  el.innerHTML =
    '<div class="funnel-bar" role="img" aria-label="Contacts by stage">' +
      stages.filter(s => s[1] > 0).map(s =>
        '<span class="seg ' + s[2] + '" style="flex:' + s[1] + '" title="' + s[0] + ': ' + s[1] + '"></span>').join('') +
    '</div>' +
    '<div class="legend-rows">' + stages.map(s =>
      '<div class="legend-row"><span class="legend-key"><i class="' + s[2] + '"></i>' + s[0] + '</span>' +
      '<span class="legend-val">' + s[1] + '</span>' +
      '<span class="legend-pct">' + Math.round(100 * s[1] / total) + '%</span></div>'
    ).join('') + '</div>';
}

async function loadTodayActivity() {
  const el = document.getElementById('today-activity');
  if (!el) return;
  const data = await api('/api/activity');
  if (!Array.isArray(data)) return;  // offline: Today's queue says so
  // Heartbeats are noise here; the Activity tab keeps them.
  const shown = data.filter(a => a.agent !== 'main').slice(0, 8);
  if (!shown.length) {
    el.innerHTML = '<p class="muted" style="font-size:13px">' +
      'Nothing yet. Every action Ale takes shows up here.</p>';
    return;
  }
  el.innerHTML = '<div class="timeline">' + shown.map(a =>
    '<div class="tl-item">' +
      '<span class="tl-time">' + relTime(a.created_at) + '</span>' +
      '<span class="tl-icon">' + icon(own(AGENT_ICONS, a.agent) || 'activity') + '</span>' +
      '<span class="tl-text">' + actionText(a) + '</span>' +
      '<span class="tl-agent">' + escHtml(a.agent) + '</span>' +
    '</div>').join('') + '</div>';
}

function navCount(id, n) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = n > 0 ? n : '';
  el.className = 'nav-count' + (n > 0 ? ' on' : '');
}

// Jump to a tab from a link that isn't itself a nav button.
function goTab(id) {
  const btns = [...document.querySelectorAll('nav button')];
  const btn = btns.find(b => (b.getAttribute('onclick') || '').includes("'" + id + "'"));
  showTab(id, btn);
}

async function loadRuns() {
  const el = document.getElementById('today-runs');
  const block = document.getElementById('today-runs-block');
  if (!el) return;
  const runs = await api('/api/runs');
  if (!Array.isArray(runs) || !runs.length) {
    if (block) block.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  if (block) block.style.display = '';
  el.innerHTML = '<div class="runs">' + runs.slice(0, 5).map(r =>
    '<div class="run">' +
      '<span class="name">' + escHtml(r.stage) + '</span>' + badge(r.status) +
      '<span class="when">' + relTime(r.started_at) + '</span>' +
      '<span class="stats">' + (r.records || 0) + ' records · ' +
        (r.cost_usd ? '$' + Number(r.cost_usd).toFixed(4) : 'free') + '</span>' +
    '</div>').join('') + '</div>';
}

// ── Setup checklist (lives on Today, and disappears once it's done) ──

// Shown once after an upgrade from Harvey moved this install's files.
async function loadRenameNotice() {
  const el = document.getElementById('today-renamed');
  if (!el) return;
  const data = await api('/api/rename-notice');
  if (!data || !data.show) { el.innerHTML = ''; return; }
  el.innerHTML =
    '<div class="card rename-card">' +
      '<div><h3>Harvey is now Ale</h3>' +
        '<p class="muted">Same project, new name. Your settings, data and sign-in came with you. ' +
        'The <code>harvey</code> command still works for now; use <code>ale</code> from here on.</p></div>' +
      '<div class="rename-actions">' +
        '<a class="btn btn-ghost" href="https://github.com/ethanplusai/sellbird#upgrading-from-sellbird-and-harvey" target="_blank" rel="noopener">What changed</a>' +
        '<button class="btn btn-secondary" onclick="dismissRenameNotice()">Got it</button>' +
      '</div></div>';
}

async function dismissRenameNotice() {
  document.getElementById('today-renamed').innerHTML = '';
  await api('/api/rename-notice/dismiss', {method: 'POST'});
}

async function loadSetupStatus() {
  const el = document.getElementById('today-setup');
  if (!el) return;
  const data = await api('/api/setup-status');
  if (!data || !data.checks) { el.innerHTML = ''; return; }

  const pct = data.percent || 0;
  // Finished setup disappears completely rather than greeting you forever.
  if (pct === 100) { el.innerHTML = ''; return; }

  // The first unfinished required step is the one to do now.
  const next = data.checks.find(c => c.required && !c.done);
  const renderCheck = (c, optional) =>
    '<div class="check-item' + (c === next ? ' current' : '') + '">' +
      (c.done ? '<span class="check-icon done">' + icon('check') + '</span>'
              : '<span class="check-icon pending"></span>') +
      '<div class="check-info">' +
        '<div class="check-label ' + (c.done ? 'done' : '') + '">' + escHtml(c.label) +
          (optional ? '<span class="optional-tag">optional</span>' : '') + '</div>' +
        (!c.done ? '<div class="check-help">' + escHtml(c.help) + '</div>' : '') +
        (!c.done && c.id === 'warmup_service' ? warmupServiceActions(c) : '') +
        (!c.done ? setupCheckActions(c) : '') +
      '</div></div>';

  const required = data.checks.filter(c => c.required);
  const optional = data.checks.filter(c => !c.required);
  const done = required.filter(c => c.done).length;

  el.innerHTML =
    '<div class="card setup-card">' +
      '<div class="setup-head"><div><h3>Finish setting up Ale</h3>' +
        '<p class="muted">Ale starts finding prospects and sending once these are done.</p></div>' +
        '<span class="setup-pct">' + done + ' of ' + required.length + ' done</span></div>' +
      '<div class="bar thick" style="margin-bottom:8px"><span style="width:' + pct + '%;background:var(--accent)"></span></div>' +
      required.map(c => renderCheck(c, false)).join('') +
      (optional.length
        ? '<details style="margin-top:10px"><summary class="muted" ' +
          'style="font-size:12px">' + optional.length + ' optional</summary>' +
          '<div style="margin-top:6px">' +
          optional.map(c => renderCheck(c, true)).join('') + '</div></details>'
        : '') +
    '</div>';
}

function setupCheckActions(c) {
  const actions = {
    email_provider: ['Email provider', c.focus_id || 'email-provider'],
    verifier: ['Email verification', 'reoon-key'],
    config: ['Your company', null],
    product_trained: ['Company training', null],
    warmup_service: ['Sending settings', 'warmup-date'],
    linkedin: ['LinkedIn', 'linkedin-email'],
    cloudflare: ['Cloudflare', 'cf-account-id'],
  };
  const action = actions[c.id];
  if (!action) return '';
  const [label, field] = action;
  const tab = c.id === 'config' || c.id === 'product_trained' ? 'company'
    : c.id === 'warmup_service' || c.id === 'email_provider'
      || c.id === 'verifier' || c.id === 'linkedin' || c.id === 'cloudflare'
      ? 'settings' : 'settings';
  const fieldArg = field ? `, '${field}'` : '';
  return '<div class="setup-check-action">' +
    '<button type="button" class="btn btn-secondary btn-sm" ' +
    `onclick="openSetupSection('${tab}'${fieldArg})">Open ${escHtml(label)}</button></div>`;
}

function openSetupSection(tab, fieldId) {
  const btn = Array.from(document.querySelectorAll('nav button'))
    .find(b => (b.getAttribute('onclick') || '').includes(`'${tab}'`));
  showTab(tab, btn);
  if (fieldId) setTimeout(() => openSettingsAt(fieldId), 80);
}

// The warmup step: get TrulyInbox, paste its key, or say you use another service.
function warmupServiceActions(c) {
  return '<div class="btn-group warmup-actions">' +
      '<a class="btn btn-primary btn-sm" href="' + safeHref(c.link) + '" target="_blank" ' +
        'rel="noopener sponsored">Get TrulyInbox</a>' +
      '<input class="form-input" id="trulyinbox-key" type="password" autocomplete="off" ' +
        'placeholder="Paste your TrulyInbox API key" aria-label="TrulyInbox API key" ' +
        'onkeydown="if (event.key === \'Enter\') connectTrulyInbox()">' +
      '<button class="btn btn-secondary btn-sm" id="trulyinbox-go" onclick="connectTrulyInbox()">Connect</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="useOtherWarmup()">I use another service</button>' +
    '</div>';
}

async function connectTrulyInbox() {
  const input = document.getElementById('trulyinbox-key');
  const go = document.getElementById('trulyinbox-go');
  if (!input || !input.value.trim()) return;
  if (go) go.disabled = true;
  const data = await api('/api/trulyinbox/connect', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({key: input.value.trim()}),
  });
  if (go) go.disabled = false;
  if (data && data.success) {
    input.value = '';
    showToast(data.message || 'TrulyInbox connected', 'success');
    loadSetupStatus();
  } else {
    showToast((data && data.message) || 'Could not connect TrulyInbox', 'error');
  }
}

async function useOtherWarmup() {
  const data = await api('/api/trulyinbox/other', {method: 'POST'});
  if (data && data.success) loadSetupStatus();
}

// ── Signals: Ale proposes, you confirm ──

async function loadSignals() {
  const data = await api('/api/signals');
  const sumEl = document.getElementById('signals-summary');
  const grpEl = document.getElementById('signals-groups');
  if (!data || data.error) { grpEl.innerHTML = offlineState(); sumEl.innerHTML = ''; return; }
  _signals = data;

  const s = data.summary || {};
  navCount('nav-signals', s.proposed || 0);
  const parts = [['Confirmed', s.confirmed || 0, 'c-good'], ['Waiting on you', s.proposed || 0, 'c-wait'],
                 ['Turned off', s.rejected || 0, 'c-idle']];
  const all = parts.reduce((x, p) => x + p[1], 0) || 1;
  sumEl.innerHTML = '<div class="card sig-summary"><div class="funnel-bar">' +
    parts.filter(p => p[1]).map(p => '<span class="seg ' + p[2] + '" style="flex:' + p[1] + '"></span>').join('') +
    '</div><div class="funnel-legend">' + parts.map(p =>
      '<div class="legend-item"><span class="legend-key"><i class="' + p[2] + '"></i>' + p[0] + '</span>' +
      '<span class="legend-val">' + p[1] + '<small>' + Math.round(100 * p[1] / all) + '%</small></span></div>'
    ).join('') + '</div></div>';

  grpEl.innerHTML = (data.groups || []).map(g => {
    // Only the undecided ones: "Confirm all" must never re-enable a signal
    // you turned off (or "Skip all" turn off one you confirmed).
    const pending = escHtml(JSON.stringify(g.signals.filter(x => x.status === 'proposed').map(x => x.code)));
    const undecided = g.signals.filter(x => x.status === 'proposed').length;
    return '<div class="sig-group">' +
      '<div class="sig-group-head"><div>' +
        '<h3>' + escHtml(g.label) + '</h3><p>' + escHtml(g.blurb) + '</p>' +
      '</div>' +
      (undecided
        ? '<div style="display:flex;gap:6px;flex-shrink:0">' +
            '<button class="btn btn-primary btn-sm" onclick="setSignals(' + pending +
              ', \'confirmed\')">Confirm all ' + undecided + '</button>' +
            '<button class="btn btn-secondary btn-sm" onclick="setSignals(' + pending +
              ', \'rejected\')">Skip all ' + undecided + '</button>' +
          '</div>'
        : '') +
      '</div>' +
      '<div class="card flush">' + g.signals.map(sigRow).join('') + '</div>' +
    '</div>';
  }).join('');

  renderCohortBuilder();
}

function sigRow(sig) {
  const free = /free|included/i.test(sig.cost_note || '');
  const costCls = free ? 'free' : (/\$/.test(sig.cost_note || '') ? 'paid' : '');
  const seen = sig.companies
    ? '<span class="cost-chip">seen on ' + sig.companies +
      (sig.companies === 1 ? ' company' : ' companies') + ' so far</span>' : '';
  const floor = sig.confidence_floor > 0
    ? '<span class="cost-chip">only recorded above ' +
      Math.round(sig.confidence_floor * 100) + '% confidence</span>' : '';

  const decide = sig.status === 'confirmed'
    ? '<button class="btn btn-secondary btn-sm" onclick="setSignals([' + jsq(sig.code) +
        '],\'rejected\')">Turn off</button>'
    : sig.status === 'rejected'
      ? '<button class="btn btn-secondary btn-sm" onclick="setSignals([' + jsq(sig.code) +
          '],\'confirmed\')">Turn on</button>'
      : '<button class="btn btn-primary btn-sm" onclick="setSignals([' + jsq(sig.code) +
          '],\'confirmed\')">Confirm</button>' +
        '<button class="btn btn-secondary btn-sm" onclick="setSignals([' + jsq(sig.code) +
          '],\'rejected\')">Skip</button>';

  return '<div class="sig-row ' + (sig.status === 'rejected' ? 'rejected' : '') + '">' +
    '<div class="sig-main">' +
      '<div class="sig-label">' + escHtml(sig.label || sig.code) +
        '<span class="sig-code">' + escHtml(sig.code) + '</span></div>' +
      '<div class="sig-desc">' + escHtml(sig.description) + '</div>' +
      '<div class="sig-meta">' +
        '<span class="cost-chip ' + costCls + '">' + escHtml(sig.cost_note || 'cost unknown') + '</span>' +
        floor + seen + badge(sig.status) +
      '</div>' +
    '</div>' +
    '<div class="sig-decide">' + decide + '</div>' +
  '</div>';
}

async function setSignals(codes, status) {
  const data = await api('/api/signals/status', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({codes: codes, status: status}),
  });
  if (data && data.success) {
    showToast(
      status === 'confirmed'
        ? 'Confirmed ' + data.changed + ' signal' + (data.changed === 1 ? '' : 's') +
          ' — Ale will collect ' + (data.changed === 1 ? 'it' : 'them') + ' from now on.'
        : data.changed + ' signal' + (data.changed === 1 ? '' : 's') + ' turned off.',
      'success');
  } else {
    showToast(failMsg(data, 'Could not update that signal.'), 'error');
  }
  loadSignals();
}

// ── Discover: pick a source, price it, then run it ──

let _provider = null;
let _discoverPoll = null;
let _discoverEstimate = null;

function refreshDiscoveryCategorySummary() {
  const summary = document.getElementById('disc-category-summary');
  if (!summary) return;
  const selected = Array.from(document.querySelectorAll('#disc-categories input:checked'));
  if (selected.length === 0) {
    summary.textContent = 'Select at least one category';
  } else if (selected.length === 1) {
    summary.textContent = selected[0].parentElement.textContent.trim();
  } else {
    summary.textContent = selected.length + ' categories selected';
  }
}

function invalidateDiscoveryEstimate() {
  _discoverEstimate = null;
  const btn = document.getElementById('disc-run');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Estimate first';
  }
  const estimate = document.getElementById('discover-estimate');
  if (estimate) estimate.innerHTML = '';
}

async function loadDiscoverProviders() {
  const el = document.getElementById('discover-providers');
  const data = await api('/api/discover/providers');
  if (!data || !data.providers) { el.innerHTML = offlineState(); return; }

  _provider = _provider || data.selected || data.default;
  refreshDiscoveryCategorySummary();
  el.innerHTML = '<div class="prov-grid">' + data.providers.map(p => {
    const ready = p.configured
      ? '<span class="badge t-good">ready</span>'
      : '<span class="badge t-waiting">needs a key</span>';
    return '<div class="prov-card ' + (p.key === _provider ? 'selected' : '') +
      '" onclick="pickProvider(' + jsq(p.key) + ')">' +
      '<div class="prov-head"><h3>' + escHtml(p.label) + '</h3>' + ready + '</div>' +
      '<div class="blurb">' + escHtml(p.blurb) + '</div>' +
      '<div class="row"><span class="k">Cost</span><span class="v">' +
        escHtml(p.cost_note) + '</span></div>' +
      '<div class="row"><span class="k">Free</span><span class="v">' +
        escHtml(p.free_tier) + '</span></div>' +
      (p.needs_key
        ? '<div class="row"><span class="k">Setup</span><span class="v">' +
          escHtml(p.env_keys.join(', ')) + ' in .env &middot; ' +
          '<a href="' + safeHref(p.signup_url) + '" target="_blank" rel="noopener noreferrer">get a key</a>' +
          '</span></div>'
        : '') +
      (p.caveat ? '<div class="caveat">' + escHtml(p.caveat) + '</div>' : '') +
    '</div>';
  }).join('') + '</div>';

  const running = data.running;
  // Reading sites can't be stopped part-way; only a discovery run can.
  document.getElementById('disc-stop').style.display = running && data.running_kind !== 'profile' ? '' : 'none';
  renderProfileCard(data.unprofiled || 0, running);
  if (running && !_discoverPoll) {
    _discoverPoll = setInterval(loadDiscoverProviders, 4000);
  } else if (!running && _discoverPoll) {
    clearInterval(_discoverPoll);
    _discoverPoll = null;
    // A finished run leaves the button stuck on "Running…" otherwise.
    const btn = document.getElementById('disc-run');
    btn.disabled = true;
    btn.textContent = 'Estimate first';
    showToast(data.running_kind === 'profile' ? 'Finished reading websites.' : 'Discovery finished.', 'success');
  }
  renderDiscoverResult(data.last_report, running, data.progress);
}

function pickProvider(key) {
  _provider = key;
  _discoverEstimate = null;
  document.getElementById('disc-run').disabled = true;
  document.getElementById('disc-run').textContent = 'Estimate first';
  document.getElementById('discover-estimate').innerHTML = '';
  loadDiscoverProviders();
}

function discoverBody() {
  const raw = document.getElementById('disc-cities').value.trim();
  const categories = Array.from(document.querySelectorAll('#disc-categories input:checked'))
    .map(input => input.value);
  return {
    provider: _provider,
    // Semicolons or newlines, never commas: "Denver, CO" is one city.
    cities: raw ? raw.split(/[;\n]/).map(c => c.trim()).filter(Boolean) : [],
    depth: Number(document.getElementById('disc-depth').value),
    limit: Number(document.getElementById('disc-limit').value),
    max_spend: Number(document.getElementById('disc-cap').value),
    include_industries: categories.includes('industries'),
    presets: categories.filter(category => category !== 'industries'),
  };
}

async function estimateDiscovery() {
  const el = document.getElementById('discover-estimate');
  el.innerHTML = '<p class="muted" style="font-size:13px">Pricing it…</p>';
  const body = discoverBody();
  if (!body.include_industries && body.presets.length === 0) {
    el.innerHTML = '<div class="test-result error">Choose at least one search category.</div>';
    _discoverEstimate = null;
    document.getElementById('disc-run').disabled = true;
    return;
  }
  if (!Number.isFinite(body.max_spend) || body.max_spend < 0 ||
      !Number.isInteger(body.limit) || body.limit < 1 || body.limit > 1000) {
    el.innerHTML = '<div class="test-result error">Enter a spend cap of $0 or more and results per query from 1 to 1,000.</div>';
    _discoverEstimate = null;
    document.getElementById('disc-run').disabled = true;
    return;
  }
  const data = await api('/api/discover/estimate', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  if (!data || data.error) {
    el.innerHTML = '<div class="test-result error">' +
      escHtml((data && data.error) || 'Could not estimate.') + '</div>';
    _discoverEstimate = null;
    return;
  }

  const cap = body.max_spend;
  const total = data.total_cost;
  const over = total > cap;
  _discoverEstimate = {request: JSON.stringify(body), data};
  el.innerHTML = '<div class="estimate-box">' +
    '<div class="amount ' + (data.free ? 'free' : 'paid') + '">' +
      (data.free ? 'Free' : '$' + total.toFixed(4)) + '</div>' +
    '<div class="muted" style="font-size:13px;margin-top:2px">' +
      data.query_count + ' quer' + (data.query_count === 1 ? 'y' : 'ies') +
      ' · up to ' + data.estimated_results + ' result slots · spend cap $' + cap.toFixed(2) + '</div>' +
    '<div class="estimate-breakdown">' +
      '<div>Search provider <b>$' + data.search_provider_cost.toFixed(4) + '</b></div>' +
      '<div>Enrichment <b>$' + data.enrichment_cost.toFixed(4) + '</b></div>' +
      '<div>Email verification <b>$' + data.verification_cost.toFixed(4) + '</b></div>' +
      '<div>AI <b>$' + data.ai_cost.toFixed(4) + '</b></div>' +
      '<div>Total <b>$' + total.toFixed(4) + '</b></div>' +
      '<div>Budget remaining <b>$' + data.remaining_budget.toFixed(4) + '</b></div>' +
    '</div>' +
    '<p class="form-hint">Only discovery search is billed in this run. Website profiling uses no AI or paid enrichment; result slots are an upper bound, not a result guarantee.</p>' +
    (over ? '<div class="test-result error" style="margin-top:12px">' +
      'Over your cap. Raise the cap or narrow the search.</div>' : '') +
    '<div class="query-list">' +
      data.queries.slice(0, 40).map(escHtml).join('<br>') +
      (data.queries.length > 40 ? '<br>… and ' + (data.queries.length - 40) + ' more' : '') +
    '</div></div>';

  const btn = document.getElementById('disc-run');
  btn.disabled = over;
  btn.textContent = over ? 'Over cap'
    : (data.free ? 'Run — free' : 'Run — spend up to $' + total.toFixed(2));
}

async function runDiscovery() {
  const btn = document.getElementById('disc-run');
  const body = discoverBody();
  if (!_discoverEstimate || _discoverEstimate.request !== JSON.stringify(body)) {
    showToast('Estimate this exact search configuration before running it.', 'error');
    btn.disabled = true;
    btn.textContent = 'Estimate first';
    return;
  }
  const estimated = _discoverEstimate.data.total_cost;
  if (estimated > 0 && !window.confirm(
    'This search is estimated to cost $' + estimated.toFixed(4) +
    '. The run will stop at your $' + body.max_spend.toFixed(2) + ' cap. Continue?'
  )) return;
  body.confirm_paid = estimated > 0;
  btn.disabled = true;
  btn.textContent = 'Running…';
  const data = await api('/api/discover/run', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  if (data && data.success) {
    showToast('Discovery started — ' + data.queries + ' queries.', 'success');
  } else {
    showToast((data && data.message) || 'Could not start.', 'error');
    btn.disabled = false;
    _discoverEstimate = null;
    btn.textContent = 'Estimate first';
  }
  loadDiscoverProviders();
}

async function stopDiscovery() {
  const data = await api('/api/discover/stop', {method: 'POST'});
  showToast(data && data.success ? 'Stopping after the current query.'
                                 : failMsg(data, 'Could not stop.'), data && data.success ? 'success' : 'error');
  loadDiscoverProviders();
}

// Companies found but not looked at: reading their sites is free and
// model-free, and it is what makes an email specific.
function renderProfileCard(pending, running) {
  const el = document.getElementById('discover-profile');
  if (!el) return;
  if (!pending) { el.innerHTML = ''; return; }
  el.innerHTML = '<div class="subhead">Read websites</div><div class="card"><div class="queue-item good" style="padding:0;border:0;box-shadow:none">' +
    '<div class="qtext"><div class="qtitle">' + pending + ' compan' + (pending === 1 ? 'y' : 'ies') +
    ' not looked at yet</div><div class="qdetail">Free, no account needed. Ale reads each site for ' +
    'who their agency is, what they are missing, and whether they run ads. Up to 200 per run.</div></div>' +
    '<button class="btn btn-primary btn-sm" onclick="runProfile(this)"' + (running ? ' disabled' : '') + '>' +
    (running ? 'Busy…' : 'Read their sites') + '</button></div></div>';
}

async function runProfile(btn) {
  btn.disabled = true;
  btn.textContent = 'Starting…';
  const data = await api('/api/profile/run', {method: 'POST'});
  if (data && data.success) {
    showToast(data.pending ? 'Reading ' + Math.min(data.pending, 200) + ' websites.' : 'Every site is already read.', 'success');
    if (data.pending && !_discoverPoll) _discoverPoll = setInterval(loadDiscoverProviders, 4000);
  } else {
    showToast(failMsg(data, 'Could not start.'), 'error');
  }
  loadDiscoverProviders();
}

function renderDiscoverResult(report, running, progress) {
  const el = document.getElementById('discover-result');
  if (running) {
    const p = progress || {};
    el.innerHTML = '<div class="card"><h2>Running…</h2>' +
      '<p class="muted" style="font-size:13px">Query ' + (p.queries_ran || 0) +
      ' of ' + (p.queries || 0) + ' · ' + (p.found || 0) +
      ' results · actual spend $' + Number(p.actual_cost || 0).toFixed(4) +
      '</p><p class="muted" style="font-size:13px">Results land in Companies. Stop halts before the next query.</p></div>';
    return;
  }
  if (!report) { el.innerHTML = ''; return; }

  const stat = (label, value, tone) =>
    '<div class="stat-card"><div class="label">' + label + '</div>' +
    '<div class="value"' + (tone ? ' style="color:var(--' + tone + ')"' : '') + '>' +
    value + '</div></div>';

  if (report.profiled_companies !== undefined && report.new_companies === undefined) {
    el.innerHTML = '<div class="subhead">Last run</div><div class="stats-grid">' +
      stat('Websites read', report.profiled_companies || 0, 'accent') +
      stat('Facts recorded', report.profile_observations || 0) +
      stat('Cost', 'free') + '</div>' +
      (report.stopped ? '<div class="test-result error" style="margin-top:14px">Stopped early: ' + escHtml(report.stopped) + '</div>' : '');
    return;
  }
  el.innerHTML = '<div class="subhead">Last run</div>' +
    '<div class="stats-grid">' +
      stat('New companies', report.new_companies || 0, 'accent') +
      stat('Already known', report.known_companies || 0) +
      stat('Observations', report.observations || 0) +
      stat('Filtered as junk', report.junk || 0) +
      (report.profiled_companies ? stat('Websites read', report.profiled_companies) : '') +
      stat('Actual cost', report.actual_cost ? '$' + report.actual_cost.toFixed(4) : 'free') +
    '</div>' +
    (report.stopped ? '<div class="test-result error" style="margin-top:14px">' +
      'Stopped early: ' + escHtml(report.stopped) + '</div>' : '') +
    ((report.errors || []).length
      ? '<div class="card" style="margin-top:14px"><h2>Problems</h2>' +
        (report.errors || []).slice(0, 8).map(e =>
          '<div class="check-help">' + escHtml(e) + '</div>').join('') + '</div>'
      : '');
}

// ── Cohort builder: a prospect list is a query ──

let _cohort = { require: new Set(), exclude: new Set(), ranges: {} };
let _cohortOffset = 0;
let _cohortGeneration = 0;
const COHORT_PAGE = 50;

function renderCohortBuilder() {
  const el = document.getElementById('cohort-builder');
  if (!el || !_signals) return;

  const confirmed = (_signals.groups || [])
    .flatMap(g => g.signals)
    .filter(s => s.status === 'confirmed');

  if (!confirmed.length) {
    el.innerHTML = '<p class="muted" style="font-size:13px">' +
      'Confirm some signals above and they become the building blocks here.</p>';
    document.getElementById('cohort-result').innerHTML = '';
    return;
  }

  const col = (title, key, hint) =>
    '<div><div class="subhead" style="margin-top:0">' + title +
      ' <span class="muted" style="font-weight:400;text-transform:none;letter-spacing:0">' +
      hint + '</span></div><div class="cohort-grid">' +
    confirmed.map(s =>
      '<label class="cohort-pick"><input type="checkbox" ' +
        (_cohort[key].has(s.code) ? 'checked ' : '') +
        'onchange="toggleCohort(\'' + key + '\',' + jsq(s.code) + ',this.checked)">' +
        '<span>' + escHtml(s.label || s.code) + '</span>' +
        '<span class="n">' + (s.companies || 0) + '</span></label>'
    ).join('') + '</div></div>';

  // Numeric signals (ranks, ratings) take a range: "organic rank 11-30".
  const numeric = confirmed.filter(s => s.value_type === 'num');
  const bound = (code, side) => {
    const v = (_cohort.ranges[code] || {})[side];
    return '<input type="number" class="cohort-bound" placeholder="' + side + '" ' +
      'value="' + (v === undefined || v === null ? '' : escHtml(String(v))) + '" ' +
      'aria-label="' + escHtml(code) + ' ' + side + '" ' +
      'onchange="setCohortRange(' + jsq(code) + ',' + jsq(side) + ',this.value)">';
  };
  const rangeCol = numeric.length ?
    '<div style="height:18px"></div><div><div class="subhead" style="margin-top:0">In range ' +
      '<span class="muted" style="font-weight:400;text-transform:none;letter-spacing:0">' +
      '&mdash; e.g. organic rank 11 to 30; leave a side blank for no limit</span></div>' +
      '<div class="cohort-grid">' +
      numeric.map(s =>
        '<div class="cohort-pick cohort-range"><span>' + escHtml(s.label || s.code) + '</span>' +
          bound(s.code, 'min') + '<span class="muted">to</span>' + bound(s.code, 'max') + '</div>'
      ).join('') + '</div></div>' : '';

  el.innerHTML = col('Must have', 'require', '&mdash; every company in the cohort carries all of these') +
    '<div style="height:18px"></div>' +
    col('Must not have', 'exclude', '&mdash; disqualifiers') + rangeCol;
}

function setCohortRange(code, side, value) {
  const r = _cohort.ranges[code] || {min: null, max: null};
  r[side] = value === '' || isNaN(Number(value)) ? null : Number(value);
  if (r.min === null && r.max === null) delete _cohort.ranges[code];
  else _cohort.ranges[code] = r;
  _cohortOffset = 0;
  runCohort();
}

function toggleCohort(key, code, on) {
  if (on) _cohort[key].add(code); else _cohort[key].delete(code);
  // A company can't be both required and excluded on the same signal.
  const other = key === 'require' ? 'exclude' : 'require';
  if (on) _cohort[other].delete(code);
  _cohortOffset = 0;  // a new cohort starts on its first page
  runCohort();
  renderCohortBuilder();
}

async function runCohort() {
  const generation = ++_cohortGeneration;
  const offset = _cohortOffset;
  const el = document.getElementById('cohort-result');
  if (!el) return;
  const require = [..._cohort.require], exclude = [..._cohort.exclude];
  const ranges = _cohortRanges();
  if (!require.length && !ranges.length) { el.innerHTML = ''; return; }
  // Remove the prior export button as soon as its criteria become stale.
  el.innerHTML = '<p class="muted">Loading cohort…</p>';

  const data = await api('/api/cohort', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({require: require, exclude: exclude, ranges: ranges,
                          offset: offset, limit: COHORT_PAGE}),
  });
  if (generation !== _cohortGeneration) return;
  if (!data || data.error) {
    el.innerHTML = data ? '<div class="test-result error">' + escHtml(data.error) + '</div>' : '';
    return;
  }

  let html = '<div style="border-top:1px solid var(--border);margin-top:20px;padding-top:20px">' +
    '<div class="cohort-size">' + data.size + '</div>' +
    '<div class="muted" style="font-size:13px;margin-top:2px">compan' +
      (data.size === 1 ? 'y matches' : 'ies match') + ' this cohort right now</div>';

  if (data.companies && data.companies.length) {
    html += '<div class="table-card" style="margin-top:16px"><table><thead><tr>' +
      '<th>Company</th><th>Domain</th><th>Industry</th><th>Location</th>' +
      '</tr></thead><tbody>' +
      data.companies.map(c =>
        '<tr><td>' + escHtml(c.name) + '</td><td class="muted">' + escHtml(c.domain) + '</td>' +
        '<td class="muted">' + escHtml(c.industry) + '</td>' +
        '<td class="muted">' + escHtml(c.location) + '</td></tr>'
      ).join('') + '</tbody></table></div>';

    const first = data.offset + 1, last = data.offset + data.companies.length;
    const hasPrev = data.offset > 0, hasNext = last < data.size;
    html += '<div style="display:flex;align-items:center;gap:8px;margin-top:10px">' +
      '<span class="muted" style="font-size:12px">Showing ' + first + '&ndash;' + last +
        ' of ' + data.size + '</span>' +
      '<span style="flex:1"></span>' +
      '<button class="btn btn-secondary btn-sm" onclick="pageCohort(-1)"' +
        (hasPrev ? '' : ' disabled') + '>Prev</button>' +
      '<button class="btn btn-secondary btn-sm" onclick="pageCohort(1)"' +
        (hasNext ? '' : ' disabled') + '>Next</button>' +
      '<button class="btn btn-secondary btn-sm" onclick="exportCohort(this)">Export CSV</button>' +
      '</div>';
  } else if (data.size === 0) {
    html += '<p class="muted" style="font-size:13px;margin-top:12px">' +
      'No company carries all of those yet. Either loosen the cohort, or run ' +
      'prospecting to collect more.</p>';
  } else if (_cohortOffset > 0) {
    // The cohort shrank under us (a re-profile, a delete): back to page one.
    _cohortOffset = 0;
    return runCohort();
  }
  el.innerHTML = html + '</div>';
}

function _cohortRanges() {
  return Object.entries(_cohort.ranges || {})
    .filter(([, r]) => r.min !== null || r.max !== null)
    .map(([code, r]) => ({code: code, min: r.min, max: r.max}));
}

async function exportCohort(button) {
  const qs = new URLSearchParams({require: [..._cohort.require].join(','),
                                  exclude: [..._cohort.exclude].join(',')});
  // Ranges travel as "CODE:min:max", a blank side meaning no limit.
  const ranges = Object.entries(_cohort.ranges || {})
    .map(([code, r]) => code + ':' + (r.min ?? '') + ':' + (r.max ?? ''));
  if (ranges.length) qs.set('ranges', ranges.join(','));
  button.disabled = true;
  button.textContent = 'Exporting…';
  let url;
  let link;
  try {
    const response = await authFetch('/api/cohort.csv?' + qs);
    if (await lockIfRefused(response)) throw new Error('Dashboard authorization required');
    if (!response.ok) throw new Error('Export failed (HTTP ' + response.status + ')');
    url = URL.createObjectURL(await response.blob());
    link = document.createElement('a');
    link.href = url;
    link.download = 'cohort.csv';
    document.body.appendChild(link);
    link.click();
    button.textContent = 'Export CSV';
  } catch (error) {
    button.textContent = 'Export failed — retry';
  } finally {
    if (link) link.remove();
    // Give the browser time to start consuming the download before revoking.
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    button.disabled = false;
  }
}

function pageCohort(dir) {
  _cohortOffset = Math.max(0, _cohortOffset + dir * COHORT_PAGE);
  runCohort();
}

// ── Settings ──

async function loadSettings() {
  const data = await api('/api/settings');
  if (!data) return false;

  // Active provider indicator
  const prov = data.provider || 'instantly';
  const provEl = document.getElementById('active-provider');
  if (provEl) provEl.textContent = prov;

  // Secret fields never echo a value — show a "saved" placeholder instead.
  const savedPh = (id, isSet, base) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = '';
    el.type = 'password';
    el.placeholder = isSet ? 'Saved — enter new value to change' : base;
    const button = el.parentElement?.querySelector(`button[onclick="toggleVisibility('${id}')"]`);
    if (button) {
      button.textContent = 'Show';
      button.setAttribute('aria-pressed', 'false');
    }
  };
  const tag = (id, ok, okLabel) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = 'email-tag ' + (ok ? 'verified' : 'guess');
    el.textContent = ok ? okLabel : 'not set';
  };

  // Non-secret values repopulate
  document.getElementById('gmail-id').value = data.gmail_client_id || '';
  document.getElementById('smtp-host').value = data.smtp_host || '';
  document.getElementById('smtp-port').value = data.smtp_port || '';
  document.getElementById('smtp-user').value = data.smtp_username || '';
  document.getElementById('imap-host').value = data.imap_host || '';
  document.getElementById('imap-port').value = data.imap_port || '';
  document.getElementById('imap-user').value = data.imap_username || '';
  document.getElementById('m365-client').value = data.m365_client_id || '';
  document.getElementById('m365-tenant').value = data.m365_tenant_id || '';
  document.getElementById('linkedin-email').value = data.linkedin_email || '';
  document.getElementById('cf-account-id').value = data.cloudflare_account_id || '';

  savedPh('gmail-secret', data.gmail_client_secret_set, 'Enter client secret');
  savedPh('smtp-pass', data.smtp_password_set, 'Enter password / app password');
  savedPh('imap-pass', data.imap_password_set, 'Same as SMTP password');
  document.getElementById('imap-same-pass').checked = !data.imap_password_set;
  savedPh('instantly-key', data.instantly_api_key_set, 'Enter your Instantly API key');
  savedPh('reoon-key', data.reoon_api_key_set, '600 free/mo — reoon.com/email-verifier');
  savedPh('zerobounce-key', data.zerobounce_api_key_set, '100 free/mo — best for M365/Workspace catch-alls');
  savedPh('hunter-key', data.hunter_api_key_set, '50 free/mo + email-pattern lookup');
  savedPh('linkedin-password', data.linkedin_password_set, 'Enter password');
  savedPh('cf-api-token', data.cloudflare_api_token_set, 'Your Cloudflare API Token');
  savedPh('serper-key', data.serper_api_key_set, 'Enter Serper API key');
  savedPh('tinyfish-key', data.tinyfish_api_key_set, 'Enter TinyFish API key');
  savedPh('dataforseo-password', data.dataforseo_password_set, 'Enter DataForSEO password');
  savedPh('trulyinbox-key', data.trulyinbox_api_key_set, 'Enter TrulyInbox API key');
  savedPh('precleared-key', data.precleared_api_key_set, 'Enter Precleared API key');
  savedPh('brain-api-key', data.ale_api_key_set, 'Enter API key');
  setValue('dataforseo-login', data.dataforseo_login || '');
  setValue('trulyinbox-workspace', data.trulyinbox_workspace_id || '');
  setChecked('dataforseo-sandbox', !!data.dataforseo_sandbox_set);

  // Gmail auth status chip
  const g = document.getElementById('gmail-status');
  if (g) {
    const realId = /^\d+-[0-9a-z]+\.apps\.googleusercontent\.com$/.test((data.gmail_client_id || '').trim());
    if (data.gmail_client_id && !realId) { g.className = 'email-tag invalid'; g.textContent = 'client ID isn\'t real'; }
    else if (data.gmail_authorized) { g.className = 'email-tag verified'; g.textContent = 'authorized'; }
    else if (data.gmail_client_secret_set) { g.className = 'email-tag risky'; g.textContent = 'sign in on Inboxes'; }
    else { g.className = 'email-tag guess'; g.textContent = 'not set up'; }
  }
  const m = document.getElementById('m365-status');
  if (m) {
    const realM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test((data.m365_client_id || '').trim());
    if (data.m365_client_id && !realM) { m.className = 'email-tag invalid'; m.textContent = 'client ID isn\'t real'; }
    else if (data.m365_authorized) { m.className = 'email-tag verified'; m.textContent = 'authorized'; }
    else if (data.m365_client_id) { m.className = 'email-tag risky'; m.textContent = 'sign in on Inboxes'; }
    else { m.className = 'email-tag guess'; m.textContent = 'not set up'; }
  }
  tag('reoon-status', data.reoon_api_key_set, 'set');
  tag('zerobounce-status', data.zerobounce_api_key_set, 'set');
  tag('hunter-status', data.hunter_api_key_set, 'set');
  tag('smtp-status', Boolean(data.smtp_host && data.smtp_username && data.smtp_password_set), 'configured');
  tag('instantly-status', data.instantly_api_key_set, 'saved');
  return loadConfigSettings();
}

let _aleConfig = null;
let _aiApiPresets = [];
let _aiApiKeyStatus = {};

async function loadConfigSettings() {
  const data = await api('/api/settings/config');
  if (!data || !data.config) return false;
  _aleConfig = data.config;
  const email = _aleConfig.channels?.email || {};
  const usage = _aleConfig.usage || {};
  const quiet = usage.quiet_hours || {};
  const warmup = email.warmup || {};
  const window = email.send_window;
  setValue('email-provider', email.provider || 'instantly');
  setValue('email-daily', email.max_daily_sends ?? 50);
  setValue('email-inbox-cap', email.per_inbox_daily_cap ?? 30);
  setValue('email-write-score', email.min_write_score ?? 0);
  setValue('email-bounce-rate', email.max_bounce_rate ?? 0.05);
  setValue('heartbeat-minutes', usage.heartbeat_interval_minutes ?? 15);
  setValue('claude-percent', usage.max_daily_claude_percent ?? 80);
  setChecked('email-enabled', email.enabled !== false);
  setChecked('email-risky', !!email.send_to_risky);
  setChecked('email-followups', email.follow_ups !== false);
  setValue('quiet-start', quiet.start || '22:00');
  setValue('quiet-end', quiet.end || '07:00');
  setValue('quiet-timezone', quiet.timezone || 'UTC');
  setValue('warmup-date', warmup.start_date || '');
  setValue('warmup-days', warmup.min_days ?? 14);
  setValue('warmup-start-sends', warmup.start_sends ?? 5);
  setValue('warmup-increase', warmup.daily_increase ?? 3);
  setValue('warmup-dkim', warmup.dkim_selector || '');
  setChecked('send-window-enabled', !!window);
  setValue('send-window-start', window?.start || '08:00');
  setValue('send-window-end', window?.end || '17:00');
  setChecked('send-window-weekdays', window ? !!window.weekdays_only : true);
  setChecked('send-window-recipient-tz', window ? !!window.recipient_timezone : true);
  loadAdvancedConfigFields();
  return true;
}

function setValue(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value;
}
function setChecked(id, value) {
  const el = document.getElementById(id);
  if (el) el.checked = !!value;
}
function checkedValue(id) {
  const el = document.getElementById(id);
  return !!(el && el.checked);
}

async function saveBehaviorSettings() {
  if (!_aleConfig) await loadConfigSettings();
  if (!_aleConfig) return;
  const email = JSON.parse(JSON.stringify(_aleConfig.channels?.email || {}));
  const usage = JSON.parse(JSON.stringify(_aleConfig.usage || {}));
  email.provider = valueOf('email-provider');
  email.enabled = checkedValue('email-enabled');
  email.max_daily_sends = Number(valueOf('email-daily'));
  email.per_inbox_daily_cap = Number(valueOf('email-inbox-cap'));
  email.min_write_score = Number(valueOf('email-write-score'));
  email.max_bounce_rate = Number(valueOf('email-bounce-rate'));
  email.send_to_risky = checkedValue('email-risky');
  email.follow_ups = checkedValue('email-followups');
  email.warmup = {
    ...(email.warmup || {}),
    start_date: valueOf('warmup-date'),
    min_days: Number(valueOf('warmup-days')),
    start_sends: Number(valueOf('warmup-start-sends')),
    daily_increase: Number(valueOf('warmup-increase')),
    dkim_selector: valueOf('warmup-dkim').trim(),
  };
  if (checkedValue('send-window-enabled')) {
    email.send_window = {
      start: valueOf('send-window-start'),
      end: valueOf('send-window-end'),
      weekdays_only: checkedValue('send-window-weekdays'),
      recipient_timezone: checkedValue('send-window-recipient-tz'),
    };
  } else {
    email.send_window = null;
  }
  usage.heartbeat_interval_minutes = Number(valueOf('heartbeat-minutes'));
  usage.max_daily_claude_percent = Number(valueOf('claude-percent'));
  usage.quiet_hours = {
    ...(usage.quiet_hours || {}),
    start: valueOf('quiet-start'),
    end: valueOf('quiet-end'),
    timezone: valueOf('quiet-timezone').trim(),
  };
  await saveConfigSections({channels: {..._aleConfig.channels, email}, usage});
}

async function saveEmailProviderSelection() {
  if (!_aleConfig && !(await loadConfigSettings())) {
    showToast('Could not load email settings.', 'error');
    return;
  }
  const channels = JSON.parse(JSON.stringify(_aleConfig.channels || {}));
  channels.email = {
    ...(channels.email || {}),
    provider: valueOf('email-provider'),
  };
  if (!(await saveConfigSections({channels}))) return;
  await loadSetupStatus();
}

function loadAdvancedConfigFields() {
  if (!_aleConfig) return;
  const brain = _aleConfig.brain || {};
  setValue('brain-provider', brain.provider || 'claude');
  setValue('brain-model', brain.model || '');
  setValue('brain-effort', brain.reasoning_effort || '');
  setValue('brain-base-url', brain.base_url || 'https://api.openai.com/v1');
  setValue('brain-api-env', brain.api_key_env || 'ALE_API_KEY');
  const writer = _aleConfig.writer || {};
  setChecked('writer-humanizer', !!writer.humanizer);
  setChecked('writer-site-facts', writer.site_facts !== false);
  setChecked('writer-require-tip', !!writer.require_tip);
  setValue('writer-email-rules', writer.email_rules || '');

  const compliance = _aleConfig.compliance || {};
  setValue('compliance-postal', compliance.postal_address || '');
  setValue('compliance-opt-out', compliance.opt_out_line || '');
  setValue('compliance-do-not-contact', (compliance.do_not_contact || []).join('\n'));
  const precleared = compliance.precleared || {};
  setChecked('precleared-enabled', !!precleared.enabled);
  setValue('precleared-sender', precleared.sender_country || '');
  setValue('precleared-address-source', precleared.address_source || 'unknown');
  setValue('precleared-prospect-country', precleared.prospect_country || '');
  const signature = (_aleConfig.channels?.email || {}).signature || {};
  setValue('signature-logo', signature.logo || '');
  setValue('signature-width', signature.width ?? 120);
  setValue('signature-alt', signature.alt || '');
  setValue('signature-link', signature.link || '');
  setValue('signature-direction', signature.direction || 'auto');
  const handoff = _aleConfig.handoff || {};
  setValue('handoff-url', handoff.mcp_url || '');
  setValue('handoff-tool', handoff.tool || '');
  setValue('handoff-token-env', handoff.token_env || '');
}

async function saveBrainAndWriter() {
  if (!_aleConfig) return;
  const brain = JSON.parse(JSON.stringify(_aleConfig.brain || {}));
  brain.provider = valueOf('brain-provider');
  brain.model = valueOf('brain-model').trim();
  brain.reasoning_effort = valueOf('brain-effort');
  brain.base_url = valueOf('brain-base-url').trim();
  brain.api_key_env = valueOf('brain-api-env').trim();
  const writer = {
    ...( _aleConfig.writer || {}),
    humanizer: checkedValue('writer-humanizer'),
    site_facts: checkedValue('writer-site-facts'),
    require_tip: checkedValue('writer-require-tip'),
    email_rules: valueOf('writer-email-rules').trim(),
  };
  const env = {};
  const apiKey = document.getElementById('brain-api-key').value.trim();
  if (apiKey) {
    const acceptedKeyNames = new Set([
      'ALE_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY',
      'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
    ]);
    if (!acceptedKeyNames.has(brain.api_key_env) &&
        !/^ALE_AI_KEY_[A-Z0-9_]{1,48}$/.test(brain.api_key_env)) {
      showToast('Use a supported provider key name or ALE_AI_KEY_… for a custom API.', 'error');
      return;
    }
    env[brain.api_key_env] = apiKey;
  }
  if (Object.keys(env).length && !(await saveEnv(env, 'AI API key saved.'))) return;
  await saveConfigSections({brain, writer});
}

async function saveComplianceSettings() {
  if (!_aleConfig) return;
  const compliance = JSON.parse(JSON.stringify(_aleConfig.compliance || {}));
  compliance.postal_address = valueOf('compliance-postal').trim();
  compliance.opt_out_line = valueOf('compliance-opt-out').trim();
  compliance.do_not_contact = splitLines(valueOf('compliance-do-not-contact'));
  compliance.precleared = {
    ...(compliance.precleared || {}),
    enabled: checkedValue('precleared-enabled'),
    sender_country: valueOf('precleared-sender').trim(),
    address_source: valueOf('precleared-address-source'),
    prospect_country: valueOf('precleared-prospect-country').trim(),
  };
  const key = document.getElementById('precleared-key').value.trim();
  if (key) await saveEnv({PRECLEARED_API_KEY: key}, 'Precleared API key saved.');
  await saveConfigSections({compliance});
}

async function saveDiscoverySettings() {
  const payload = {
    SERPER_API_KEY: document.getElementById('serper-key').value.trim(),
    TINYFISH_API_KEY: document.getElementById('tinyfish-key').value.trim(),
    DATAFORSEO_LOGIN: document.getElementById('dataforseo-login').value.trim(),
    DATAFORSEO_PASSWORD: document.getElementById('dataforseo-password').value,
    DATAFORSEO_SANDBOX: document.getElementById('dataforseo-sandbox').checked ? '1' : '',
    TRULYINBOX_API_KEY: document.getElementById('trulyinbox-key').value.trim(),
    TRULYINBOX_WORKSPACE_ID: document.getElementById('trulyinbox-workspace').value.trim(),
  };
  const filtered = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== ''));
  if (!Object.keys(filtered).length) {
    showToast('Enter at least one integration value.', 'error');
    return;
  }
  if (await saveEnv(filtered, 'Integration settings saved.')) await loadSettings();
}

async function saveBrandAndHandoff() {
  if (!_aleConfig) return;
  const channels = JSON.parse(JSON.stringify(_aleConfig.channels || {}));
  channels.email = channels.email || {};
  channels.email.signature = {
    ...(channels.email.signature || {}),
    logo: valueOf('signature-logo').trim(),
    width: Number(valueOf('signature-width')),
    alt: valueOf('signature-alt').trim(),
    link: valueOf('signature-link').trim(),
    direction: valueOf('signature-direction'),
  };
  const handoff = JSON.parse(JSON.stringify(_aleConfig.handoff || {}));
  handoff.mcp_url = valueOf('handoff-url').trim();
  handoff.tool = valueOf('handoff-tool').trim();
  handoff.token_env = valueOf('handoff-token-env').trim();
  await saveConfigSections({channels, handoff});
}

async function loadAiProviders() {
  const data = await api('/api/ai/providers');
  const el = document.getElementById('ai-provider-list');
  if (!el) return false;
  if (!data || !data.providers) {
    el.innerHTML = offlineState();
    return false;
  }
  _aiApiPresets = data.api_presets || [];
  _aiApiKeyStatus = data.api_keys_configured || {};
  const keyStatus = document.getElementById('ai-key-status');
  if (keyStatus) {
    keyStatus.textContent = data.api_key_configured
      ? 'An API key is saved for the active provider. The key itself is never returned.'
      : 'No API key is saved for the active provider.';
  }
  el.innerHTML = '<div class="card">' + data.providers.map(provider =>
    '<div class="settings-row">' +
      '<div><h3>' + escHtml(provider.name) + '</h3>' +
        '<p class="desc">' + escHtml(provider.detail) + '</p></div>' +
      '<div class="fields">' +
        '<span class="email-tag ' + (provider.available ? 'verified' : 'guess') + '">' +
          (provider.available ? 'available' : 'not detected') + '</span>' +
        '<p class="form-hint">Auth: ' + escHtml(provider.auth) +
          (data.active_provider === provider.id ? ' · Active provider' : '') +
          (provider.dynamic_models ? ' · Dynamic catalog' : '') + '</p>' +
        '<div class="btn-group"><button class="btn btn-secondary btn-sm" ' +
          'onclick="testAiProvider(' + jsq(provider.id) + ')">Test connection</button></div>' +
      '</div></div>'
  ).join('') + '</div>';
  const options = document.getElementById('ai-api-options');
  if (options) {
    options.innerHTML = '<div class="ai-api-grid">' + _aiApiPresets.map(preset => {
      const active = data.active_provider === 'openai-compatible' &&
        data.active_api_preset === preset.id;
      const setupLink = safeHref(preset.setup_url);
      return '<div class="card ai-api-card">' +
        '<div class="ai-api-card-head"><h3>' + escHtml(preset.name) + '</h3>' +
          '<span class="tag">' + escHtml(preset.access_label || 'API provider') + '</span></div>' +
        '<p class="desc">' + escHtml(preset.detail) + '</p>' +
        '<div class="btn-group">' +
          '<button class="btn btn-secondary btn-sm" onclick="configureAiPreset(' +
            jsq(preset.id) + ')">Configure</button>' +
          (setupLink ? '<a class="btn btn-ghost btn-sm" href="' + setupLink +
            '" target="_blank" rel="noopener noreferrer">Get access</a>' : '') +
          (active ? '<span class="email-tag verified">active</span>' : '') +
        '</div></div>';
    }).join('') + '</div>';
  }
  return true;
}

async function testAiProvider(provider) {
  const data = await api('/api/ai/providers/' + encodeURIComponent(provider) + '/test', {method: 'POST'});
  showToast(data?.message || (data?.success ? 'Provider passed preflight.' : 'Provider test failed.'),
    data?.success ? 'success' : 'error');
  loadAiProviders();
}

async function loadAiPage() {
  const providersLoaded = await loadAiProviders();
  const data = await api('/api/settings/config');
  const configLoaded = !!data?.config;
  if (configLoaded) {
    _aleConfig = data.config;
    const brain = _aleConfig.brain || {};
    setValue('ai-config-provider', brain.provider || 'claude');
    setValue('ai-config-model', brain.model || '');
    setValue('ai-config-effort', brain.reasoning_effort || '');
    setValue('ai-config-base-url', brain.base_url || 'https://api.openai.com/v1');
    setValue('ai-config-key-env', brain.api_key_env ?? 'ALE_API_KEY');
    setValue('ai-config-api-preset', brain.api_preset || 'custom');
    setValue('ai-cost-class', brain.api_cost_class || 'unknown');
    setValue('ai-execution-mode', brain.ai_execution_mode || 'manual');
    setValue('ai-daily-limit', brain.api_daily_limit ?? 0);
    const paidConsent = document.getElementById('ai-paid-consent');
    if (paidConsent) paidConsent.checked = brain.paid_usage_consent === true;
  } else {
    showToast('Could not load AI configuration.', 'error');
  }
  applyAiVendorPreset(false);
  toggleAiProviderFields();
  const results = await Promise.all([loadAiModels(), loadAgentManager()]);
  return configLoaded && providersLoaded && results.every(result => result !== false);
}

function toggleAiProviderFields() {
  const provider = valueOf('ai-config-provider');
  const compatible = document.getElementById('ai-compatible-fields');
  const reasoning = document.getElementById('ai-reasoning-group');
  if (compatible) compatible.hidden = provider !== 'openai-compatible';
  if (reasoning) reasoning.hidden = provider !== 'codex';
}

function applyAiVendorPreset(updateValues = true) {
  const preset = _aiApiPresets.find(item => item.id === valueOf('ai-config-api-preset'));
  if (!preset) return;
  const detail = document.getElementById('ai-preset-detail');
  if (detail) detail.textContent = preset.detail;
  const keyStatus = document.getElementById('ai-preset-key-status');
  if (keyStatus) {
    keyStatus.textContent = preset.key_env
      ? (_aiApiKeyStatus[preset.id]
        ? 'A key is saved on this device. It is never displayed.'
        : 'No key saved for this provider yet.')
      : 'No API key is needed for the default local Ollama endpoint.';
  }
  if (updateValues) {
    setValue('ai-config-base-url', preset.base_url);
    setValue('ai-config-key-env', preset.key_env);
    setValue('ai-cost-class', preset.default_cost_class);
  }
}

function configureAiPreset(id) {
  const preset = _aiApiPresets.find(item => item.id === id);
  if (!preset) {
    showToast('That AI provider is not available.', 'error');
    return;
  }
  setValue('ai-config-provider', 'openai-compatible');
  setValue('ai-config-api-preset', preset.id);
  applyAiVendorPreset(true);
  setValue('ai-execution-mode',
    ['gemini', 'groq', 'openrouter', 'ollama'].includes(preset.id)
      ? 'free_first' : 'manual');
  const consent = document.getElementById('ai-paid-consent');
  if (consent) consent.checked = false;
  toggleAiProviderFields();
  const selector = document.getElementById('ai-config-api-preset');
  selector?.scrollIntoView({behavior: 'smooth', block: 'center'});
  selector?.focus();
}

async function saveAiConnection() {
  if (!_aleConfig) {
    const data = await api('/api/settings/config');
    if (!data?.config) {
      showToast('Could not load AI configuration.', 'error');
      return false;
    }
    _aleConfig = data.config;
  }
  const brain = JSON.parse(JSON.stringify(_aleConfig.brain || {}));
  const preset = _aiApiPresets.find(item => item.id === valueOf('ai-config-api-preset'));
  brain.base_url = valueOf('ai-config-base-url').trim();
  const key = valueOf('ai-config-api-key').trim();
  brain.api_key_env = valueOf('ai-config-key-env').trim() || (key ? 'ALE_API_KEY' : '');
  const acceptedKeyNames = new Set([
    'ALE_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY',
    'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
  ]);
  if (key && !acceptedKeyNames.has(brain.api_key_env) &&
      !/^ALE_AI_KEY_[A-Z0-9_]{1,48}$/.test(brain.api_key_env)) {
    showToast('Use a supported provider key name or ALE_AI_KEY_… for a custom API.', 'error');
    return false;
  }
  brain.api_preset = preset?.id || 'custom';
  brain.api_protocol = preset?.protocol || 'openai';
  brain.api_cost_class = valueOf('ai-cost-class') || 'unknown';
  brain.ai_execution_mode = valueOf('ai-execution-mode') || 'manual';
  brain.paid_usage_consent = document.getElementById('ai-paid-consent')?.checked === true;
  brain.api_daily_limit = Number(valueOf('ai-daily-limit')) || 0;
  if (!Number.isInteger(brain.api_daily_limit) || brain.api_daily_limit < 0 ||
      brain.api_daily_limit > 100000) {
    showToast('Daily API call limit must be from 0 to 100,000.', 'error');
    return false;
  }
  if (!(await saveConfigSections({brain}))) return false;
  _aleConfig.brain = brain;
  setValue('ai-config-key-env', brain.api_key_env);
  if (key) {
    if (!(await saveEnv({[brain.api_key_env]: key}, 'API key saved locally.'))) return false;
    const keyField = document.getElementById('ai-config-api-key');
    if (keyField) {
      keyField.value = '';
      keyField.type = 'password';
      const visibilityButton = keyField.parentElement?.querySelector(
        'button[onclick="toggleVisibility(\'ai-config-api-key\')"]'
      );
      if (visibilityButton) {
        visibilityButton.textContent = 'Show';
        visibilityButton.setAttribute('aria-pressed', 'false');
      }
    }
  }
  await loadAiProviders();
  return true;
}

async function saveAiProviderSettings() {
  if (!_aleConfig) {
    const data = await api('/api/settings/config');
    if (!data?.config) {
      showToast('Could not load AI configuration.', 'error');
      return;
    }
    _aleConfig = data.config;
  }
  const provider = valueOf('ai-config-provider');
  if (provider === 'openai-compatible' && !(await saveAiConnection())) return;
  if (provider === 'openai-compatible' && !valueOf('ai-config-model').trim()) {
    showToast('Refresh the model catalog and choose a model before activating this API provider.', 'error');
    return;
  }
  const brain = JSON.parse(JSON.stringify(_aleConfig.brain || {}));
  brain.provider = provider;
  brain.model = valueOf('ai-config-model').trim();
  brain.reasoning_effort = valueOf('ai-config-effort');
  if (provider === 'openai-compatible') {
    brain.base_url = valueOf('ai-config-base-url').trim();
    brain.api_key_env = valueOf('ai-config-key-env').trim();
  }
  if (!(await saveConfigSections({brain}))) return;
  await loadAiPage();
}

async function loadAiModels(saveConnection = false) {
  const provider = valueOf('ai-config-provider');
  const select = document.getElementById('ai-model-id');
  if (!select) return false;
  if (provider === 'claude') {
    select.innerHTML = '<option value="">Claude CLI chooses its default model</option>';
    return true;
  }
  if (provider === 'openai-compatible' && saveConnection &&
      !(await saveAiConnection())) return false;
  const data = await api('/api/ai/models?provider=' + encodeURIComponent(provider));
  if (!select) return;
  if (!data || !data.success) {
    select.innerHTML = '<option value="">Catalog unavailable</option>';
    showToast(data?.message || 'Could not read model catalog.', 'error');
    return false;
  }
  const models = data.models || [];
  select.innerHTML = models.length
    ? models.map(m => {
        const pricing = m.pricing
          ? ' · $' + Number(m.pricing.input_per_million_usd).toFixed(4) +
            '/$' + Number(m.pricing.output_per_million_usd).toFixed(4) + ' per 1M tokens'
          : '';
        return '<option value="' + escHtml(m.id) + '" data-cost-class="' +
          escHtml(m.cost_class || 'unknown') + '">' +
          escHtml(m.label || m.id) + ' · ' +
          escHtml((m.cost_class || 'unknown').toUpperCase()) +
          escHtml(pricing) + '</option>';
      }).join('')
    : '<option value="">No usable dynamic models</option>';
  const activeModel = (_aleConfig?.brain || {}).model || '';
  if (activeModel && models.some(model => model.id === activeModel)) {
    select.value = activeModel;
    updateSelectedAiModelTier();
  }
  if (models.length) showToast('Loaded ' + models.length + ' usable models.', 'success');
  return true;
}

function updateSelectedAiModelTier() {
  const selected = document.getElementById('ai-model-id')?.selectedOptions?.[0];
  if (selected?.dataset?.costClass) setValue('ai-cost-class', selected.dataset.costClass);
}

function useSelectedBrainModel() {
  const model = valueOf('ai-model-id');
  if (!model) {
    showToast('Select a model from the catalog first.', 'error');
    return;
  }
  setValue('ai-config-model', model);
  const selected = document.getElementById('ai-model-id')?.selectedOptions?.[0];
  if (selected?.dataset?.costClass) setValue('ai-cost-class', selected.dataset.costClass);
}

async function loadAgentManager() {
  const data = await api('/api/agents');
  const el = document.getElementById('agent-manager');
  if (!el) return false;
  if (!data || !data.agents) {
    el.innerHTML = offlineState();
    return false;
  }
  el.innerHTML = '<div class="card">' + data.agents.map(agent => {
    const id = agent.id;
    return '<details class="more-fields agent-policy">' +
      '<summary><b>' + escHtml(agent.id) + '</b> · ' + escHtml(agent.role) + '</summary>' +
      '<div class="settings-row" style="padding-top:12px">' +
        '<div><h3>' + escHtml(agent.role) + '</h3><p class="desc">Independent provider, model, execution, retry and instruction policy.</p></div>' +
        '<div class="fields">' +
          '<label class="check-line"><input type="checkbox" id="agent-enabled-' + id + '"' +
            (agent.enabled ? ' checked' : '') + '> Enabled</label>' +
          '<div class="form-row">' +
            '<div class="form-group"><label class="form-label" for="agent-provider-' + id + '">Provider</label>' +
              '<select class="form-input" id="agent-provider-' + id + '"><option value=""' +
              (agent.provider ? '' : ' selected') + '>Inherit default</option>' +
              '<option value="claude"' + (agent.provider === 'claude' ? ' selected' : '') + '>Claude</option>' +
              '<option value="codex"' + (agent.provider === 'codex' ? ' selected' : '') + '>Codex</option>' +
              '<option value="openai-compatible"' + (agent.provider === 'openai-compatible' ? ' selected' : '') + '>OpenAI-compatible</option></select></div>' +
            '<div class="form-group"><label class="form-label" for="agent-model-' + id + '">Model</label>' +
              '<input class="form-input" id="agent-model-' + id + '" value="' + escHtml(agent.model || '') + '" placeholder="Inherit default"></div>' +
          '</div>' +
          '<div class="form-row">' +
            '<div class="form-group"><label class="form-label" for="agent-temp-' + id + '">Temperature <span class="hint">API provider only</span></label>' +
              '<input class="form-input" id="agent-temp-' + id + '" type="number" min="0" max="2" step="0.1" value="' + (agent.temperature ?? '') + '"></div>' +
            '<div class="form-group"><label class="form-label" for="agent-max-' + id + '">Max tokens <span class="hint">API provider only</span></label>' +
              '<input class="form-input" id="agent-max-' + id + '" type="number" min="1" max="100000" value="' + agent.max_tokens + '"></div>' +
            '<div class="form-group"><label class="form-label" for="agent-timeout-' + id + '">Timeout sec</label>' +
              '<input class="form-input" id="agent-timeout-' + id + '" type="number" min="1" max="3600" value="' + agent.timeout_seconds + '"></div>' +
            '<div class="form-group"><label class="form-label" for="agent-retries-' + id + '">Retries</label>' +
              '<input class="form-input" id="agent-retries-' + id + '" type="number" min="0" max="10" value="' + agent.retries + '"></div>' +
          '</div>' +
          '<div class="form-group"><label class="form-label" for="agent-instructions-' + id + '">System instructions</label>' +
            '<textarea class="form-input" id="agent-instructions-' + id + '" rows="5">' +
            escHtml(agent.instructions || '') + '</textarea></div>' +
          '<div class="btn-group">' +
            '<button class="btn btn-primary btn-sm" onclick="saveAgentPolicy(' + jsq(id) + ')">Save agent</button>' +
            '<button class="btn btn-secondary btn-sm" onclick="testAgentPolicy(' + jsq(id) + ')">Test agent</button>' +
            '<button class="btn btn-secondary btn-sm" onclick="loadAgentHistory(' + jsq(id) + ')">Recent executions</button>' +
          '</div><div id="agent-history-' + id + '"></div>' +
        '</div></div>' +
      '</details>';
  }).join('') + '</div>';
  return true;
}

async function saveAgentPolicy(id) {
  const temp = valueOf('agent-temp-' + id).trim();
  const body = {
    enabled: checkedValue('agent-enabled-' + id),
    provider: valueOf('agent-provider-' + id),
    model: valueOf('agent-model-' + id).trim(),
    instructions: valueOf('agent-instructions-' + id).trim(),
    temperature: temp === '' ? null : Number(temp),
    max_tokens: Number(valueOf('agent-max-' + id)),
    timeout_seconds: Number(valueOf('agent-timeout-' + id)),
    retries: Number(valueOf('agent-retries-' + id)),
  };
  const data = await api('/api/agents/' + encodeURIComponent(id), {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  showToast(data?.message || (data?.success ? 'Agent saved.' : 'Agent settings failed.'),
    data?.success ? 'success' : 'error');
  if (data?.success) loadAgentManager();
}

async function testAgentPolicy(id) {
  if (!confirm('Run one short AI request for this agent? Your provider may charge for API usage.')) return;
  const data = await api('/api/agents/' + encodeURIComponent(id) + '/test', {method: 'POST'});
  showToast(data?.message || 'Agent test failed.', data?.success ? 'success' : 'error');
  loadAgentHistory(id);
}

async function loadAgentHistory(id) {
  const data = await api('/api/agents/' + encodeURIComponent(id) + '/history');
  const el = document.getElementById('agent-history-' + id);
  if (!el) return;
  if (!data?.success) {
    el.innerHTML = '<p class="form-hint">Could not load execution history.</p>';
    return;
  }
  const runs = data.runs || [];
  el.innerHTML = runs.length
    ? '<div class="card-list">' + runs.map(run =>
        '<div class="row-between"><div><b>' + escHtml(run.task || 'model call') + '</b>' +
        '<div class="desc">' + escHtml(run.provider || '') + ' · ' +
        escHtml(run.model || 'default model') + ' · ' + formatDate(run.created_at) + '</div></div>' +
        '<span class="email-tag ' + (run.is_error ? 'invalid' : 'verified') + '">' +
        (run.is_error ? 'failed' : 'complete') + '</span></div>'
      ).join('') + '</div>'
    : '<p class="form-hint">No executions recorded for this agent yet.</p>';
}

let _knowledgeSources = [];
let _knowledgePollTimer = null;

async function loadKnowledge() {
  if (_knowledgePollTimer) {
    clearTimeout(_knowledgePollTimer);
    _knowledgePollTimer = null;
  }
  const data = await api('/api/knowledge');
  if (!data || !data.success) {
    showToast('Could not load product knowledge.', 'error');
    return false;
  }
  setValue('knowledge-product', data.product_knowledge || '');
  setValue('knowledge-competitors', data.competitive_intel || '');
  const el = document.getElementById('knowledge-source-list');
  if (!el) return;
  const sources = _knowledgeSources = data.sources || [];
  if (!sources.length) {
    el.innerHTML = '<div class="card empty">No knowledge sources are registered yet.</div>';
    return true;
  }
  el.innerHTML = '<div class="card-list">' + sources.map(source =>
    '<div class="row-between" style="padding:10px 0;border-bottom:1px solid var(--line)">' +
      '<div><b>' + escHtml(source.name || source.location || source.kind) + '</b>' +
      '<div class="desc">' + escHtml(source.kind) +
        (source.location ? ' · ' + escHtml(source.location) : '') + '</div>' +
        (source.error ? '<div class="form-hint">' + escHtml(source.error) + '</div>' : '') + '</div>' +
      '<div class="btn-group">' + badge(source.status) +
        (source.kind === 'website' ? '' :
          '<button class="btn btn-secondary btn-sm" onclick="editKnowledgeSource(' + jsq(source.id) + ')">Edit</button>') +
        '<button class="btn btn-ghost btn-sm" onclick="deleteKnowledgeSource(' +
          jsq(source.id) + ')">Remove</button></div>' +
    '</div>'
  ).join('') + '</div>';
  if (sources.some(source => source.status === 'running') && currentTab === 'knowledge') {
    _knowledgePollTimer = setTimeout(() => {
      _knowledgePollTimer = null;
      if (currentTab === 'knowledge') loadKnowledge();
    }, 3000);
  }
  return true;
}

function editKnowledgeSource(id) {
  const source = _knowledgeSources.find(item => item.id === id);
  if (!source || source.kind === 'website') return;
  setValue('knowledge-source-id', source.id);
  setValue('knowledge-source-kind', source.kind);
  setValue('knowledge-source-name', source.name || '');
  setValue('knowledge-source-content', source.content || '');
  document.getElementById('knowledge-save-source').textContent = 'Save source';
  document.getElementById('knowledge-cancel-source').hidden = false;
  document.getElementById('knowledge-source-name').focus();
}

function clearKnowledgeSourceForm() {
  setValue('knowledge-source-id', '');
  setValue('knowledge-source-name', '');
  setValue('knowledge-source-content', '');
  document.getElementById('knowledge-save-source').textContent = 'Add source';
  document.getElementById('knowledge-cancel-source').hidden = true;
}

async function startKnowledgeTraining() {
  const url = valueOf('training-url').trim();
  if (!url) {
    showToast('Enter a public website URL.', 'error');
    return;
  }
  const data = await api('/api/knowledge/train', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({url, max_pages: Number(valueOf('training-pages') || 100)}),
  });
  showToast(data?.message || (data?.success ? 'Training started.' : 'Training could not start.'),
    data?.success ? 'success' : 'error');
  if (data?.success) loadKnowledge();
}

async function addKnowledgeSource() {
  const id = valueOf('knowledge-source-id');
  const body = {
    kind: valueOf('knowledge-source-kind'),
    name: valueOf('knowledge-source-name').trim(),
    content: valueOf('knowledge-source-content').trim(),
  };
  const data = await api(id ? '/api/knowledge/source/' + encodeURIComponent(id) : '/api/knowledge/source', {
    method: id ? 'PUT' : 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  showToast(data?.success ? (id ? 'Knowledge source updated.' : 'Knowledge source added.') :
    (data?.message || 'Could not save source'),
    data?.success ? 'success' : 'error');
  if (data?.success) {
    clearKnowledgeSourceForm();
    loadKnowledge();
  }
}

async function deleteKnowledgeSource(id) {
  if (!confirm('Remove this knowledge source from Ale?')) return;
  const data = await api('/api/knowledge/source/' + encodeURIComponent(id), {method: 'DELETE'});
  showToast(data?.message || (data?.success ? 'Source removed.' : 'Could not remove source.'),
    data?.success ? 'success' : 'error');
  if (data?.success) loadKnowledge();
}

async function saveKnowledgeFiles() {
  const data = await api('/api/knowledge/save', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      product_knowledge: valueOf('knowledge-product'),
      competitive_intel: valueOf('knowledge-competitors'),
    }),
  });
  showToast(data?.message || (data?.success ? 'Knowledge saved.' : 'Knowledge save failed.'),
    data?.success ? 'success' : 'error');
}

let _assetList = [];

async function loadAssetStudio() {
  const type = valueOf('studio-type');
  const data = await api('/api/assets?asset_type=' + encodeURIComponent(type));
  if (!data || !Array.isArray(data.assets)) {
    showToast('Could not load assets.', 'error');
    return false;
  }
  _assetList = data.assets.filter(asset => asset.type === type);
  const select = document.getElementById('studio-name');
  if (!select) return false;
  select.innerHTML = _assetList.length
    ? _assetList.map(asset => '<option value="' + escHtml(asset.name) + '">' +
        escHtml(asset.name) + '</option>').join('')
    : '<option value="">No assets found</option>';
  loadSelectedAsset();
  return true;
}

async function loadSelectedAsset() {
  const name = valueOf('studio-name');
  const asset = _assetList.find(item => item.name === name);
  if (!asset) {
    setValue('studio-content', '');
    return;
  }
  setValue('studio-content', asset.content || '');
  setChecked('studio-enabled', asset.enabled !== false);
  setValue('studio-priority', asset.priority || 0);
}

async function saveSelectedAsset() {
  const type = valueOf('studio-type');
  const name = valueOf('studio-name');
  if (!name) {
    showToast('Select an asset first.', 'error');
    return;
  }
  const data = await api('/api/assets', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      type, name, content: valueOf('studio-content'),
      enabled: checkedValue('studio-enabled'),
      priority: Number(valueOf('studio-priority') || 0),
    }),
  });
  showToast(data?.success ? 'Asset saved with a version backup.' : (data?.message || 'Asset save failed.'),
    data?.success ? 'success' : 'error');
  if (data?.success) loadAssetStudio();
}

async function loadAssetHistory() {
  const type = valueOf('studio-type');
  const name = valueOf('studio-name');
  if (!name) return;
  const data = await api('/api/assets/history?asset_type=' +
    encodeURIComponent(type) + '&name=' + encodeURIComponent(name));
  const el = document.getElementById('asset-history');
  if (!el) return;
  const history = data?.history || [];
  el.innerHTML = history.length
    ? '<div class="subhead">Version history</div><div class="card">' +
      history.map(row => '<div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--line)">' +
        '<div><b>Version ' + row.version + '</b><div class="desc">' + escHtml(formatDate(row.created_at)) + '</div></div>' +
        '<button class="btn btn-secondary btn-sm" onclick="rollbackSelectedAsset(' + row.version + ')">Restore</button>' +
      '</div>').join('') + '</div>'
    : '';
}

async function rollbackSelectedAsset(version) {
  const data = await api('/api/assets/rollback', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({type: valueOf('studio-type'), name: valueOf('studio-name'), version}),
  });
  showToast(data?.success ? 'Asset restored.' : (data?.message || 'Restore failed.'),
    data?.success ? 'success' : 'error');
  if (data?.success) {
    loadAssetStudio();
    loadAssetHistory();
  }
}

function valueOf(id) {
  const el = document.getElementById(id);
  return el ? el.value : '';
}

async function saveConfigSections(sections) {
  const data = await api('/api/settings/config', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(sections),
  });
  if (data && data.success) {
    showToast(data.message || 'Settings saved.', 'success');
    loadSettings();
    return true;
  } else {
    showToast((data && data.message) || 'Settings could not be saved.', 'error');
    return false;
  }
}

function toggleSettingsSection(bodyId, forceOpen) {
  const body = document.getElementById(bodyId);
  const toggle = document.querySelector(`[data-toggle-settings="${bodyId}"]`);
  if (!body || !toggle) return;
  const open = forceOpen ?? body.classList.contains('collapsed');
  body.classList.toggle('collapsed', !open);
  toggle.classList.toggle('on', open);
  toggle.setAttribute('aria-expanded', String(open));
}

let _settingsView = 'essential';

function filterSettingsSections() {
  const query = (document.getElementById('settings-search')?.value || '').trim().toLocaleLowerCase();
  let visible = 0;
  document.querySelectorAll('.settings-section').forEach(section => {
    const matches = !query || section.textContent.toLocaleLowerCase().includes(query);
    const allowedByView = Boolean(query) || _settingsView !== 'essential' ||
      section.dataset.settingsLevel !== 'advanced';
    const show = matches && allowedByView;
    section.classList.toggle('settings-hidden-view', !show);
    if (show) visible += 1;
  });
  const empty = document.getElementById('settings-no-results');
  if (empty) empty.hidden = !query || visible > 0;
}

function setSettingsView(view) {
  _settingsView = ['essential', 'advanced', 'all'].includes(view) ? view : 'essential';
  document.querySelectorAll('[data-settings-view]').forEach(pill => {
    pill.classList.toggle('on', pill.dataset.settingsView === _settingsView);
  });
  if (_settingsView === 'all') toggleAllSettings(true);
  if (_settingsView === 'essential') toggleAllSettings(false);
  filterSettingsSections();
  try { localStorage.setItem('ale-settings-view', _settingsView); } catch {}
}

function toggleAllSettings(open) {
  document.querySelectorAll('[data-toggle-settings]').forEach(toggle => {
    toggleSettingsSection(toggle.dataset.toggleSettings, open);
  });
}

async function loadCalendarSettings() {
  const data = await api('/api/calendar/status');
  if (!data || !data.settings) return false;
  const settings = data.settings;
  document.getElementById('calendar-provider').value = settings.provider || 'google';
  document.getElementById('calendar-timezone').value = settings.timezone || 'UTC';
  document.getElementById('calendar-length').value = Number(settings.meeting_minutes || 20);
  document.getElementById('calendar-start').value = settings.workday_start || '09:00';
  document.getElementById('calendar-end').value = settings.workday_end || '17:00';
  document.getElementById('calendar-enabled').checked = Boolean(settings.enabled);
  document.getElementById('calendar-auto-book').checked = Boolean(settings.auto_book_confirmed);
  const status = document.getElementById('calendar-status');
  if (!status) return false;
  status.className = 'form-hint';
  status.textContent = data.auth_running ? 'Calendar sign-in is in progress. Finish it in your browser…'
    : data.auth_failed ? 'Calendar sign-in did not finish. Check your OAuth app settings, then reconnect.'
      : data.connected ? 'Connected. Ale can check availability when enabled.'
        : data.credentials_ready ? 'OAuth credentials saved. Connect the calendar to continue.'
          : 'Save your provider’s OAuth client credentials above before connecting.';
  return true;
}

async function saveCalendarSettings() {
  const duration = Number(document.getElementById('calendar-length').value);
  const data = await api('/api/calendar/settings', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      provider: document.getElementById('calendar-provider').value,
      timezone: document.getElementById('calendar-timezone').value.trim(),
      meeting_minutes: duration,
      workday_start: document.getElementById('calendar-start').value,
      workday_end: document.getElementById('calendar-end').value,
      enabled: document.getElementById('calendar-enabled').checked,
      auto_book_confirmed: document.getElementById('calendar-auto-book').checked
    })
  });
  if (data && data.success) {
    showToast('Calendar settings saved.', 'success');
    loadCalendarSettings();
  } else showToast((data && data.message) || 'Calendar settings were not saved.', 'error');
}

async function connectCalendar() {
  const data = await api('/api/calendar/connect', {method: 'POST'});
  if (!data || !data.success) {
    showToast((data && data.message) || 'Could not start calendar sign-in.', 'error');
    return;
  }
  showToast('Finish calendar sign-in in the browser window.', 'info');
  for (let attempt = 0; attempt < 120; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const status = await api('/api/calendar/status');
    if (!status || !status.auth_running) {
      loadCalendarSettings();
      if (status && status.connected) showToast('Calendar connected.', 'success');
      else if (status && status.auth_failed) showToast('Calendar sign-in did not finish. Check OAuth settings.', 'error');
      return;
    }
  }
  loadCalendarSettings();
}

async function testCalendar() {
  const data = await api('/api/calendar/test', {method: 'POST'});
  if (data && data.success) showToast(data.message || 'Calendar connection is working.', 'success');
  else showToast((data && data.message) || 'Calendar check failed.', 'error');
}

function saveGmail() {
  const payload = {GMAIL_CLIENT_ID: document.getElementById('gmail-id').value.trim()};
  const sec = document.getElementById('gmail-secret').value;
  if (sec) payload.GMAIL_CLIENT_SECRET = sec;
  saveEnv(payload, 'Saved. Now sign in on the Inboxes tab.').then(loadSettings);
}

async function loadMeetings() {
  const container = document.getElementById('meetings-list');
  const data = await api('/api/calendar/meetings');
  if (!container) return;
  const meetings = (data && data.meetings) || [];
  if (!meetings.length) {
    container.innerHTML = '<div class="card empty">No meetings booked yet. Once calendar booking is enabled, Ale will only invite a prospect after their explicit confirmation.</div>';
    return;
  }
  container.innerHTML = '<div class="card"><div class="table-wrap"><table><thead><tr>' +
    '<th>When</th><th>Prospect</th><th>Company</th><th>Status</th><th>Calendar</th>' +
    '</tr></thead><tbody>' + meetings.map(meeting => {
      const name = meeting.attendee_name || meeting.attendee_email || 'Prospect';
      const url = safeHref(meeting.event_url);
      return '<tr><td>' + escHtml(formatCalendarDate(meeting.start_at, data.timezone)) + '</td>' +
        '<td>' + escHtml(name) + '<br><span class="muted">' + escHtml(meeting.attendee_email) + '</span></td>' +
        '<td>' + escHtml(meeting.company || '—') + '</td><td>' + badge(meeting.status) + '</td>' +
        '<td>' + (url ? '<a href="' + url + '" target="_blank" rel="noopener noreferrer">Open event</a>' : '—') +
        (meeting.online_meeting_url && safeHref(meeting.online_meeting_url)
          ? '<br><a href="' + safeHref(meeting.online_meeting_url) + '" target="_blank" rel="noopener noreferrer">Join</a>' : '') +
        '</td></tr>';
    }).join('') + '</tbody></table></div></div>';
}

function saveSmtp() {
  const payload = {
    SMTP_HOST: document.getElementById('smtp-host').value.trim(),
    SMTP_PORT: document.getElementById('smtp-port').value.trim(),
    SMTP_USERNAME: document.getElementById('smtp-user').value.trim(),
  };
  const pass = document.getElementById('smtp-pass').value;
  if (pass) payload.SMTP_PASSWORD = pass;
  // Blank IMAP fields fall back to the SMTP ones. A typed IMAP password wins;
  // otherwise the checkbox clears it back to the SMTP one, and an unticked
  // empty box keeps whatever IMAP password is saved.
  payload.IMAP_HOST = document.getElementById('imap-host').value.trim();
  payload.IMAP_PORT = document.getElementById('imap-port').value.trim();
  payload.IMAP_USERNAME = document.getElementById('imap-user').value.trim();
  const imapPass = document.getElementById('imap-pass').value;
  if (imapPass) payload.IMAP_PASSWORD = imapPass;
  else if (document.getElementById('imap-same-pass').checked) payload.IMAP_PASSWORD = '';
  saveEnv(payload, 'SMTP settings saved.').then(loadSettings);
}

function saveMicrosoft() {
  const client = document.getElementById('m365-client').value.trim();
  if (!client) { showToast('Paste the Application (client) ID first.', 'error'); return; }
  saveEnv({M365_CLIENT_ID: client, M365_TENANT_ID: document.getElementById('m365-tenant').value.trim()},
          'Saved. Now sign in on the Inboxes tab.').then(loadSettings);
}

function saveVerifiers() {
  const payload = {};
  const r = document.getElementById('reoon-key').value;
  const z = document.getElementById('zerobounce-key').value;
  const h = document.getElementById('hunter-key').value;
  if (r) payload.REOON_API_KEY = r;
  if (z) payload.ZEROBOUNCE_API_KEY = z;
  if (h) payload.HUNTER_API_KEY = h;
  if (!Object.keys(payload).length) { showToast('Enter at least one key first.', 'error'); return; }
  saveEnv(payload, 'Verification keys saved.').then(loadSettings);
}

async function saveEnv(payload, okMsg) {
  const active = document.activeElement;
  const saveButton = active?.tagName === 'BUTTON' ? active : null;
  const originalLabel = saveButton?.textContent;
  const wasDisabled = saveButton?.disabled;
  if (saveButton) {
    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';
  }
  try {
    const data = await api('/api/settings/env', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload)
    });
    if (data && data.success) {
      const fields = {
        INSTANTLY_API_KEY: ['instantly-key'],
        LINKEDIN_PASSWORD: ['linkedin-password'],
        CLOUDFLARE_API_TOKEN: ['cf-api-token'],
        GMAIL_CLIENT_SECRET: ['gmail-secret'],
        SMTP_PASSWORD: ['smtp-pass'],
        IMAP_PASSWORD: ['imap-pass'],
        REOON_API_KEY: ['reoon-key'],
        ZEROBOUNCE_API_KEY: ['zerobounce-key'],
        HUNTER_API_KEY: ['hunter-key'],
        SERPER_API_KEY: ['serper-key'],
        TINYFISH_API_KEY: ['tinyfish-key'],
        DATAFORSEO_PASSWORD: ['dataforseo-password'],
        TRULYINBOX_API_KEY: ['trulyinbox-key'],
        PRECLEARED_API_KEY: ['precleared-key'],
        ALE_API_KEY: ['brain-api-key', 'ai-config-api-key'],
      };
      for (const key of Object.keys(payload)) {
        const ids = fields[key] || (/^ALE_AI_KEY_[A-Z0-9_]{1,48}$/.test(key)
          ? ['brain-api-key', 'ai-config-api-key'] : []);
        for (const id of ids) {
          const input = document.getElementById(id);
          if (!input) continue;
          input.value = '';
          input.type = 'password';
          input.placeholder = 'Saved — enter a new value to replace';
          const visibilityButton = input.parentElement?.querySelector(`button[onclick="toggleVisibility('${id}')"]`);
          if (visibilityButton) {
            visibilityButton.textContent = 'Show';
            visibilityButton.setAttribute('aria-pressed', 'false');
          }
        }
      }
      showToast(okMsg, 'success');
    }
    else showToast((data && data.message) || 'Save failed — is the dashboard still running?', 'error');
    return !!(data && data.success);
  } finally {
    if (saveButton) {
      saveButton.disabled = wasDisabled;
      saveButton.textContent = originalLabel;
    }
  }
}

// Secrets are only sent when typed: an empty box means "keep the saved one".
function saveInstantly() {
  const key = document.getElementById('instantly-key').value.trim();
  if (!key) { showToast('Enter a new key first. The saved one is kept.', 'error'); return; }
  saveEnv({INSTANTLY_API_KEY: key}, 'Instantly API key saved.').then(loadSettings);
}

function saveLinkedIn() {
  const payload = {LINKEDIN_EMAIL: document.getElementById('linkedin-email').value.trim()};
  const pass = document.getElementById('linkedin-password').value;
  if (pass) payload.LINKEDIN_PASSWORD = pass;
  saveEnv(payload, 'LinkedIn credentials saved.').then(loadSettings);
}

function saveCloudflare() {
  const payload = {CLOUDFLARE_ACCOUNT_ID: document.getElementById('cf-account-id').value.trim()};
  const token = document.getElementById('cf-api-token').value.trim();
  if (token) payload.CLOUDFLARE_API_TOKEN = token;
  saveEnv(payload, 'Cloudflare credentials saved.').then(loadSettings);
}

async function testInstantly() {
  const key = document.getElementById('instantly-key').value.trim();
  const el = document.getElementById('instantly-test-result');
  el.innerHTML = '<div class="test-result pending">Testing&hellip;</div>';
  const data = await api('/api/settings/test-instantly', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({api_key: key})
  });
  if (!data) {
    el.innerHTML = '<div class="test-result error">Could not reach the dashboard server.</div>';
    return;
  }
  el.innerHTML = '<div class="test-result ' + (data.success ? 'success' : 'error') + '">' + escHtml(failMsg(data, '')) + '</div>';
}

// ── Controls ──

async function loadAleStatus() {
  const data = await api('/api/ale/status');
  const headerDot = document.getElementById('header-dot');
  const headerText = document.getElementById('header-status-text');

  if (_locked) return;  // the header already says "Locked"
  if (!data) {
    headerDot.className = 'status-dot offline';
    headerText.textContent = 'Offline';
    return false;
  }
  const running = !!data.running;

  headerDot.className = 'status-dot ' + (running ? 'running' : 'stopped');
  headerText.textContent = running ? 'Ale is running' : 'Ale is stopped';
  document.getElementById('control-dot').className = 'dot ' + (running ? 'running' : 'stopped');
  const label = document.getElementById('control-label');
  label.className = 'label ' + (running ? 'running' : 'stopped');
  label.textContent = running ? 'Running' : 'Stopped';

  const meta = document.getElementById('control-meta');
  if (running && data.pid) {
    let info = 'PID ' + escHtml(String(data.pid));
    if (data.started_at) info += ' &middot; started ' + formatDate(data.started_at);
    meta.innerHTML = info;
  } else {
    meta.innerHTML = 'Ale wakes every few minutes, does what needs doing, and sleeps.';
  }

  document.getElementById('btn-start').style.display = running ? 'none' : '';
  document.getElementById('btn-stop').style.display = running ? '' : 'none';
  const sendingPaused = !!data.sending_paused;
  const sendingStatus = document.getElementById('control-sending-status');
  if (sendingStatus) {
    sendingStatus.textContent = sendingPaused
      ? 'All email sending is paused. Approved messages remain queued.'
      : 'Email sending is active and subject to your approval and safety settings.';
  }
  const pauseButton = document.getElementById('btn-pause-sending');
  const resumeButton = document.getElementById('btn-resume-sending');
  if (pauseButton) pauseButton.style.display = sendingPaused ? 'none' : '';
  if (resumeButton) resumeButton.style.display = sendingPaused ? '' : 'none';
  return true;
}

async function startAle() {
  const btn = document.getElementById('btn-start');
  btn.disabled = true;
  const data = await api('/api/ale/start', {method: 'POST'});
  if (data && data.success) showToast('Ale started.', 'success');
  else showToast((data && data.message) || 'Failed to start.', 'error');
  btn.disabled = false;
  loadAleStatus();
}

async function stopAle() {
  const btn = document.getElementById('btn-stop');
  btn.disabled = true;
  const data = await api('/api/ale/stop', {method: 'POST'});
  if (data && data.success) showToast('Ale stopped.', 'success');
  else showToast((data && data.message) || 'Failed to stop.', 'error');
  btn.disabled = false;
  loadAleStatus();
}

async function loadLogs() {
  const data = await api('/api/ale/logs');
  const el = document.getElementById('log-viewer');
  if (!el || !data || !Array.isArray(data.lines)) return false;
  if (data && data.lines && data.lines.length) {
    const stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
    el.textContent = data.lines.join('\n');
    if (stick) el.scrollTop = el.scrollHeight;
  } else {
    el.textContent = 'No logs yet. Start Ale to see activity.';
  }
  return true;
}

async function loadAutomationMode() {
  const data = await api('/api/sending-mode');
  const el = document.getElementById('control-automation-mode');
  if (!el || !data || !data.mode) return false;
  el.textContent = data.mode === 'autopilot' ? 'Autopilot' : 'Approval required';
  return true;
}

// ── Pipeline data ──

// Calls today per subscription — each labelled with the provider it ran on.
function brainCallChips(data) {
  const chip = (label, n) => '<span class="chip">' + label + ' calls today <b>' + escHtml(String(n || 0)) + '</b></span>';
  const codex = data.codex_calls_today || 0;
  const api = data.openai_compatible_calls_today || 0;
  const st = data.brain_status || {};
  // A paused brain must not look healthy: say so, and why.
  const paused = st.status === 'paused'
    ? '<span class="chip" title="' + escHtml(st.reason || '') + '">' +
      escHtml(st.provider === 'codex' ? 'Codex' :
        st.provider === 'openai-compatible' ? 'API' : st.provider === 'claude' ? 'Claude' : 'Brain') +
      ' <b>paused</b>: ' +
      escHtml((st.reason || '').slice(0, 120)) + '</span>'
    : '';
  if (data.brain_provider === 'codex') {
    return paused + chip('Codex', codex) +
      (data.claude_calls_today ? chip('Claude', data.claude_calls_today) : '') +
      (api ? chip('API', api) : '');
  }
  if (data.brain_provider === 'openai-compatible') {
    return paused + chip('API', api) +
      (data.claude_calls_today ? chip('Claude', data.claude_calls_today) : '') +
      (codex ? chip('Codex', codex) : '');
  }
  return paused + chip('Claude', data.claude_calls_today) +
    (codex ? chip('Codex', codex) : '') + (api ? chip('API', api) : '');
}

function fmtTokens(n) {
  n = n || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}

function fmtRecordedCost(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? '$' + amount.toFixed(4) : 'Not reported';
}


function emailTag(p) {
  if (!p.email) return '';
  // Fall back to the legacy boolean for rows predating email_status.
  const status = p.email_status || (p.email_verified ? 'verified' : 'guess');
  if (!own(STATUS, status)) return '';
  const m = statusMeta(status);
  return ' <span class="mini t-' + m.tone + '" title="Email ' + escHtml(m.label.toLowerCase()) + '">' +
    escHtml(m.label) + '</span>';
}

// Quota gauges for the ACTIVE provider only: Claude's are the numbers
// `/usage` shows in Claude Code; Codex's are the ChatGPT plan's limits.
// When they can't be read, say so rather than hiding the card.
function quotaCardHtml(data) {
  const provider = data && data.quota_provider;
  if (!provider) return '';
  const title = provider === 'codex'
    ? 'Codex (ChatGPT plan) Quota'
    : provider === 'openai-compatible' ? 'API usage' : 'Claude Subscription Quota';
  let html = '<h2>' + escHtml(title) + '</h2>';
  if (!data.quota || !Object.keys(data.quota).length) {
    const why = provider === 'openai-compatible'
      ? 'Ale does not read API-provider quota or pricing. Check usage and billing with your provider.'
      : provider === 'codex'
      ? "Quota unavailable: Ale couldn't read your ChatGPT plan's limits (check codex login, the Codex CLI version, and network)."
      : "Quota unavailable: Ale couldn't read your Claude subscription's limits (check claude login and network).";
    return html + '<p class="muted">' + escHtml(why) +
      (provider === 'openai-compatible' ? '' : ' Until it can, budgets count Ale\'s own calls.') +
      '</p>';
  }
  const labels = {five_hour: '5-hour window', seven_day: 'Weekly', primary: 'Primary window',
                  secondary: 'Secondary window', limit_reached: 'Usage limit reached'};
  for (const [key, w] of Object.entries(data.quota)) {
    const pct = Math.min(100, Math.max(0, w.utilization || 0));
    const color = pct >= 80 ? 'yellow' : 'green';
    const resets = w.resets_at ? 'resets ' + formatDate(w.resets_at) : '';
    html += '<div class="progress-wrap">' +
      '<div class="progress-label">' +
        '<span class="text">' + escHtml(labels[key] || key) + (resets ? ' &middot; ' + escHtml(resets) : '') + '</span>' +
        '<span class="pct">' + pct.toFixed(0) + '%</span>' +
      '</div>' +
      '<div class="progress-bar"><div class="progress-fill ' + color + '" style="width:' + pct + '%"></div></div>' +
    '</div>';
  }
  return html;
}

async function loadUsage() {
  const data = await api('/api/usage');
  const statsEl = document.getElementById('usage-stats');
  if (!data || data.error) {
    if (statsEl) statsEl.innerHTML = offlineState();
    return false;
  }

  const quotaEl = document.getElementById('usage-quota');
  const qHtml = quotaCardHtml(data);
  quotaEl.innerHTML = qHtml;
  quotaEl.style.display = qHtml ? 'block' : 'none';

  // Show costs recorded by a provider without inventing token prices.
  const t = data.totals || {};
  const card = (label, p) => {
    p = p || {};
    return '<div class="stat-card"><div class="label">' + label + '</div>' +
      '<div class="value">' + (p.calls || 0) + '</div>' +
      '<div class="breakdown">' +
        '<span class="chip">calls</span>' +
        '<span class="chip">out <b>' + fmtTokens(p.output_tokens) + '</b></span>' +
        '<span class="chip">in <b>' + fmtTokens(p.input_tokens) + '</b></span>' +
        '<span class="chip">cached <b>' + fmtTokens(p.cache_read_tokens) + '</b></span>' +
        '<span class="chip">recorded cost <b>' + fmtRecordedCost(p.cost_usd) + '</b></span>' +
      '</div></div>';
  };
  statsEl.innerHTML = card('Today', t.today) + card('Last 7 Days', t.week) + card('Last 30 Days', t.month);

  // Daily columns — output tokens per day (the work done)
  const dailyEl = document.getElementById('usage-daily');
  const days = (data.by_day || []).slice(-30);
  if (days.length) {
    const maxOut = Math.max(...days.map(d => d.output_tokens || 0), 1);
    dailyEl.innerHTML = '<h2>Output tokens per day <span class="hint muted" style="font-weight:400">last ' +
      days.length + ' days · peak ' + fmtTokens(maxOut) + '</span></h2>' +
      '<div class="chart-cols" role="img" aria-label="Output tokens per day">' + days.map(d =>
        '<span class="col" title="' + escHtml(d.day || '') + ': ' + fmtTokens(d.output_tokens) + ' out, ' +
          (d.calls || 0) + ' calls"><i style="height:' + Math.max(2, (d.output_tokens || 0) / maxOut * 100) + '%"></i></span>'
      ).join('') + '</div>' +
      '<div class="chart-axis"><span>' + escHtml(days[0].day || '') + '</span><span>' +
        escHtml(days[days.length - 1].day || '') + '</span></div>';
    dailyEl.style.display = 'block';
  } else {
    dailyEl.style.display = 'none';
  }

  // Provider-reported costs are shown as recorded; unknown prices stay explicit.
  const tablesEl = document.getElementById('usage-tables');
  const table = (title, rows, keyName) => {
    if (!rows || !rows.length) return '';
    const max = Math.max(...rows.map(r => r.calls || 0), 1);
    let h = '<div class="card flush"><div class="card-head"><h3>' + title + '</h3></div><table><thead><tr>' +
      '<th>' + keyName + '</th><th>Calls</th><th class="num">Input</th><th class="num">Output</th><th class="num">Cache read</th><th class="num">Recorded cost (USD)</th>' +
      '</tr></thead><tbody>';
    for (const r of rows) {
      h += '<tr><td class="cell-main">' + escHtml(String(r[keyName.toLowerCase()] || '')) + '</td>' +
        '<td><span class="meter-row"><span class="bar" style="width:120px"><span style="width:' +
          (100 * (r.calls || 0) / max) + '%;background:var(--accent)"></span></span><span class="v">' + (r.calls || 0) + '</span></span></td>' +
        '<td class="num muted">' + fmtTokens(r.input_tokens) + '</td>' +
        '<td class="num">' + fmtTokens(r.output_tokens) + '</td>' +
        '<td class="num muted">' + fmtTokens(r.cache_read_tokens) + '</td>' +
        '<td class="num">' + fmtRecordedCost(r.cost_usd) + '</td></tr>';
    }
    return h + '</tbody></table></div>';
  };

  const anyRows = [data.by_provider, data.by_agent, data.by_task, data.by_model]
    .some(rows => Array.isArray(rows) && rows.length);
  if (!anyRows) {
    tablesEl.innerHTML = emptyState(icon('usage'), 'No usage recorded yet',
      'Once Ale starts making model calls (Claude or Codex), every one is logged here with exact calls and tokens by provider, agent and task.');
  } else {
    const providers = data.by_provider || [];
    tablesEl.innerHTML =
      table('By Provider (30 days)', providers, 'Provider') +
      table('By Agent (30 days)', data.by_agent, 'Agent') +
      table('By Task (30 days)', data.by_task, 'Task') +
      table('By Model (30 days)', data.by_model, 'Model');
  }
  return true;
}

// ── Outbox: a decisions desk, not a wall of drafts ──
//
// Approving mail is a queue of one-at-a-time judgements. Showing all of them
// stacked invites a single "approve all" reflex, which is exactly the review
// the approval ladder exists to prevent. One email fills the pane; the rest
// wait in the rail.

async function loadOutbox() {
  const [data, mode] = await Promise.all([api('/api/outbox'), api('/api/sending-mode')]);
  _sendingMode = mode && !mode.error ? mode : null;
  const banner = document.getElementById('outbox-banner');
  const desk = document.getElementById('outbox-desk');
  const list = document.getElementById('outbox-list');
  const actions = document.getElementById('outbox-actions');
  if (!data) { desk.innerHTML = offlineState(); list.innerHTML = ''; return; }
  if (data.error) {
    // Never let a failed read pass for "Nothing to review".
    desk.innerHTML = emptyState(icon('alert'), 'Couldn\'t read the Outbox', escHtml(data.error));
    list.innerHTML = '';
    return;
  }

  const pending = data.pending || [];
  _desk.items = pending;
  _desk.footer = data.footer || '';
  // Keep the desk on the draft being edited even if the list shifted.
  const editingAt = _desk.editing ? pending.findIndex(p => p.id === _desk.editing) : -1;
  if (editingAt >= 0) _desk.i = editingAt;
  else if (_desk.editing) {
    _desk.editing = null;
    _desk.unsaved = null;
  }
  if (_desk.i >= pending.length) _desk.i = Math.max(0, pending.length - 1);
  navCount('nav-outbox', pending.length);

  actions.innerHTML =
    (pending.length && !data.paused
      ? (pending.length > pending.filter(p => heldReason(p)).length
        ? '<button class="btn btn-primary btn-sm" onclick="outboxApproveAll()" ' +
          'title="Emails Ale held are left for you to approve one by one">Approve all ' +
          (pending.length - pending.filter(p => heldReason(p)).length) + '</button>' : '') : '') +
    (data.paused
      ? '<button class="btn btn-secondary btn-sm" onclick="sendingToggle(\'resume\')">' +
        'Resume sending</button>'
      : '<button class="btn btn-secondary btn-sm" onclick="sendingToggle(\'pause\')">' +
        'Pause all sending</button>');

  // The kill switch gets a banner only when it's actually on — a permanent
  // bar for a thing that isn't happening is just noise.
  banner.innerHTML = sendingModeBanner(_sendingMode) + (data.paused
    ? '<div class="banner bad">' + icon('alert') + '<div><b>Sending is paused</b>' +
        '<p>' + escHtml(data.paused) + '. Approved mail stays queued until you resume.</p></div></div>'
    : '');
  // Only once there is mail to warn about: a fresh install sends nothing.
  const anyMail = pending.length || (data.approved || []).length || (data.sent || []).length;
  if (data.compliance_notice && anyMail) {
    banner.innerHTML +=
      '<div class="banner wait">' + icon('alert') + '<div><b>Add your postal address</b>' +
        '<p>' + escHtml(data.compliance_notice) + '</p></div></div>';
  }

  desk.innerHTML = pending.length ? renderDesk(pending, _desk.i) :
    '<div class="card">' + emptyState(icon('check'), 'Nothing to review',
      _sendingMode && _sendingMode.mode === 'autopilot'
        ? 'Autopilot is on, so Ale sends on its own. Anything it holds for you shows up here.'
        : 'Every draft Ale writes lands here first. Approve one and it sends on schedule.') +
    '</div>';

  const table = (title, rows, cols) => {
    if (!rows || !rows.length) return '';
    let h = '<div class="subhead">' + title + ' <span class="hint">' + rows.length + '</span></div>' +
      '<div class="table-card"><table class="nowrap clip"><thead><tr>' +
      cols.map(c => '<th>' + c[0] + '</th>').join('') + '</tr></thead><tbody>';
    for (const r of rows) {
      h += '<tr>' + cols.map(c => '<td' + (c[2] ? ' class="muted"' : '') + '>' +
        (c[3] ? c[1](r) : escHtml(String(c[1](r) ?? ''))) + '</td>').join('') + '</tr>';
    }
    return h + '</tbody></table></div>';
  };

  list.innerHTML =
    table('Approved &amp; scheduled', data.approved, [
      ['To', r => r.to_email], ['Step', r => r.step], ['Subject', r => r.subject],
      ['Sends', r => r.status === 'sending' ? badge(r.status) : escHtml(formatDate(r.send_at)), true, true],
    ]) +
    table('Recently sent', data.sent, [
      ['To', r => r.to_email], ['Step', r => r.step], ['Subject', r => r.subject],
      ['Sent', r => formatDate(r.sent_at), true],
    ]) +
    table('Didn\'t send', data.failed, [
      ['To', r => r.to_email], ['Status', r => badge(r.status), false, true],
      ['Reason', r => r.error, true], ['Updated', r => formatDate(r.updated_at), true],
    ]);
}

const CONTACT_SOURCES = {
  known_company_backfill: 'team page on their site',
  company_website: 'team page on their site',
  scraped_mailto: 'address published on their site',
  linkedin_search: 'LinkedIn search',
  hunter_domain_search: 'Hunter domain search',
  job_board: 'job board',
  web_search: 'web search',
};

// What the draft is built on, so every claim can be checked against it.
function renderDeskContext(ctx) {
  if (!ctx) return '';
  const row = (k, v) => v ? '<div class="k">' + k + '</div><div class="v">' + v + '</div>' : '';
  const href = safeHref(ctx.website);
  const site = href
    ? '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' +
        escHtml(ctx.website.replace(/^https?:\/\//i, '')) + ' &#8599;</a>'
    : '';
  const who = [ctx.contact, ctx.contact_title].filter(Boolean).map(escHtml).join(' &middot; ');
  const email = [ctx.email_status, ctx.score ? 'score ' + ctx.score : '']
    .filter(Boolean).map(escHtml).join(' &middot; ');
  const signals = Object.entries(ctx.signals || {})
    .map(([k, v]) => escHtml(k) + ': <b>' + escHtml(v) + '</b>').join('<br>');
  return '<div class="desk-context">' +
    row('Company', escHtml(ctx.company)) +
    row('Website', site) +
    row('About', escHtml(ctx.description)) +
    row('Contact', who) +
    row('Found via', escHtml(Object.prototype.hasOwnProperty.call(CONTACT_SOURCES, ctx.contact_source)
      ? CONTACT_SOURCES[ctx.contact_source] : ctx.contact_source)) +
    row('Email', email) +
    row('Signals', signals) +
    row('Campaign', ctx.campaign ? escHtml(ctx.campaign) +
      ' <span class="muted">(how they were found, not a fact about them)</span>' : '') +
    row('Writer notes', escHtml(ctx.notes)) +
  '</div>';
}

// ── Approval or autopilot ──
// Approval (the default): every email waits in the Outbox for you.
// Autopilot (channels.email.require_approval: false): Ale sends on its
// own, and still holds what gate.autopilot_review flags. Turning autopilot
// on takes typing the word; turning it off is one click and works at once.
let _sendingMode = null, _autopilotArmed = false, _modeBusy = false;

function sendingModeBanner(m) {
  if (!m) return '';
  if (m.mode === 'autopilot') {
    return '<div class="banner wait mode-banner">' + icon('alert') + '<div><b>Autopilot is on</b>' +
      '<p>Ale sends email on its own. It holds anything that links to a site that isn’t yours or ' +
      'quotes its own instructions; those wait here' + (m.held ? ' (' + m.held + ' now)' : '') + '.</p></div>' +
      '<button class="btn btn-secondary btn-sm" onclick="setSendingMode(\'approval\')"' +
        (_modeBusy ? ' disabled' : '') + '>Turn off autopilot</button></div>';
  }
  const instantly = m.provider === 'instantly';
  return '<div class="banner mode-banner">' + icon('check') + '<div><b>Approval mode</b>' +
    '<p>' + (instantly
      ? 'Instantly can’t hold single emails, so campaigns aren’t sent to Instantly until you turn on autopilot.'
      : 'Every email Ale writes waits here until you approve it.') +
    ' <a href="#" onclick="goTab(\'settings\');return false">About autopilot</a></p></div></div>';
}

function sendingModeCard(m) {
  if (!m) return '<div class="card muted">Couldn’t read the sending mode.</div>';
  const auto = m.mode === 'autopilot';
  const instantly = m.provider === 'instantly';
  const domains = (m.your_domains || []).map(escHtml).join(', ') || 'none yet';
  let html = '<div class="card mode-card"><h3>Sending mode: ' + (auto ? 'Autopilot' : 'Approval') + '</h3>' +
    '<p><b>Approval</b> (the default): every email Ale writes, first emails, follow-ups and replies, ' +
      'waits in the Outbox until you approve it.' +
      (instantly ? ' On Instantly, which can’t hold single emails, that means campaigns aren’t deployed.' : '') + '</p>' +
    '<p><b>Autopilot</b>: Ale sends on its own, on schedule, within your daily limit and quiet hours. ' +
      'Opt-outs, bounces and Pause all sending work the same. It still holds an email for you when it links ' +
      'to, or gives an address at, a site that isn’t yours, or quotes Ale’s own instructions: text from ' +
      'websites and replies can try to steer what it writes. The first reply after you undo an opt-out waits too.</p>' +
    '<p class="muted">Counted as yours: ' + domains + (m.booking_page ? '; your booking page ' + escHtml(m.booking_page) : '') +
      '. Add others under <code>channels.email.link_domains</code> in <code>' + escHtml(m.file) + '</code>.</p>';
  if (auto) {
    html += '<div class="convo-actions"><span class="muted">Turning it off works at once: emails autopilot ' +
      'approved that haven’t gone out come back to the Outbox.' +
      (instantly ? ' Campaigns already on Instantly keep running until you pause them there.' : '') + '</span>' +
      '<button class="btn btn-primary btn-sm" onclick="setSendingMode(\'approval\')"' +
        (_modeBusy ? ' disabled' : '') + '>Turn off autopilot</button></div>';
  } else if (_autopilotArmed) {
    html += '<div class="convo-actions mode-confirm"><span class="muted">Approve a batch or two by hand first ' +
      'and read what Ale writes. Type <b>autopilot</b> to turn it on. It starts from Ale’s next cycle.</span>' +
      '<input class="form-input" id="autopilot-confirm" autocomplete="off" aria-label="Type autopilot to confirm" ' +
        'oninput="document.getElementById(\'autopilot-go\').disabled = this.value.trim().toLowerCase() !== \'autopilot\'" ' +
        'onkeydown="if (event.key === \'Enter\' && this.value.trim().toLowerCase() === \'autopilot\') setSendingMode(\'autopilot\')">' +
      '<button class="btn btn-primary btn-sm" id="autopilot-go" disabled onclick="setSendingMode(\'autopilot\')">Turn on autopilot</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="_autopilotArmed=false;renderSendingModeCard()">Cancel</button></div>';
  } else {
    html += '<div class="convo-actions"><button class="btn btn-secondary btn-sm" ' +
      'onclick="_autopilotArmed=true;renderSendingModeCard()">Turn on autopilot…</button></div>';
  }
  return html + '</div>';
}

function renderSendingModeCard() {
  const el = document.getElementById('sending-mode-card');
  if (el) el.innerHTML = sendingModeCard(_sendingMode);
  const input = document.getElementById('autopilot-confirm');
  if (input) input.focus();
}

async function loadSendingModeCard() {
  const m = await api('/api/sending-mode');
  _sendingMode = m && !m.error ? m : null;
  renderSendingModeCard();
  return !!_sendingMode;
}

async function setSendingMode(mode) {
  if (_modeBusy) return;
  const body = {mode};
  if (mode === 'autopilot') {
    const input = document.getElementById('autopilot-confirm');
    body.confirm = input ? input.value.trim().toLowerCase() : '';
  }
  _modeBusy = true;
  document.querySelectorAll('.mode-banner button, .mode-card button').forEach(b => { b.disabled = true; });
  try {
    const res = await api('/api/sending-mode', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    });
    if (res && res.success) {
      _autopilotArmed = false;
      showToast(mode === 'autopilot'
        ? 'Autopilot is on from Ale’s next cycle. Held emails still wait for you.'
        : 'Autopilot is off. Every email waits for you' +
          (res.requeued ? '; ' + res.requeued + ' queued by autopilot came back to the Outbox.' : '.') +
          (_sendingMode && _sendingMode.provider === 'instantly'
            ? ' Campaigns already on Instantly keep running: pause them in Instantly.' : ''), 'success');
    } else {
      showToast(failMsg(res, 'Couldn’t change the sending mode.'), 'error');
    }
  } finally {
    _modeBusy = false;
  }
  loadSendingModeCard();
  loadOutbox();
}

// Why autopilot sent this back for a human (sender: gate.autopilot_review).
const HELD_PREFIX = 'held for your review: ';   // state.HELD_FOR_REVIEW
function heldReason(item) {
  const e = String((item && item.error) || '');
  const why = e.startsWith(HELD_PREFIX) ? e.slice(HELD_PREFIX.length) : '';
  return why.charAt(0).toUpperCase() + why.slice(1);
}

function renderDesk(items, i) {
  const cur = items[i];
  const rail = items.map((it, n) => {
    const who = it.context && it.context.contact ? it.context.contact : it.to_email;
    const parts = String(who || '').split(/[\s@.]+/);
    return '<div class="desk-item ' + (n === i ? 'active' : '') + '" onclick="deskGo(' + n + ')">' +
      '<span class="avatar">' + initials(parts[0], parts[1]) + '</span>' +
      '<div class="di-text"><div class="to">' + escHtml(who) +
        (heldReason(it) ? ' <span class="tag t-bad" title="Ale held this instead of sending it">Held</span>' : '') +
        '</div>' +
      '<div class="sub">' + escHtml(it.subject || '(no subject)') + '</div></div>' +
    '</div>';
  }).join('');

  const editing = _desk.editing === cur.id;
  const unsaved = (editing && _desk.unsaved) || {subject: cur.subject || '', body: cur.body || ''};
  // A reply keeps its subject: Gmail threads by it.
  const fixedSubject = cur.kind === 'reply'
    ? ' readonly title="A reply keeps its subject so it stays in the thread"' : '';
  const draft = editing
    ? '<input id="desk-subject" class="desk-edit-subject" value="' + escHtml(unsaved.subject) + '"' +
        fixedSubject + ' oninput="deskKeep()">' +
      '<textarea id="desk-body" class="desk-edit-body" rows="14" oninput="deskKeep()">' +
        escHtml(unsaved.body) + '</textarea>'
    : '<div class="subject">' + escHtml(cur.subject || '(no subject)') + '</div>' +
      '<div class="body">' + escHtml(cur.body) + '</div>';
  // Cold email leaves with the footer underneath; show it as it will go out.
  // Not added again when the body already ends with it, as in the Sender.
  const added = cur.kind === 'sequence' && !(cur.body || '').trimEnd().endsWith(_desk.footer)
    ? _desk.footer : '';
  const footer = added
    ? '<div class="desk-footer" title="Added when it sends (compliance in ale.yaml)">' +
        escHtml(added) + '</div>' : '';
  const actions = editing
    ? '<button class="btn btn-primary" onclick="deskSave(' + jsq(cur.id) + ')">Save</button>' +
      '<button class="btn btn-secondary" onclick="deskEdit(null)">Cancel</button>'
    : '<button class="btn btn-primary" onclick="outboxAct(' + jsq(cur.id) + ',\'approve\')">' +
        'Approve <kbd>A</kbd></button>' +
      '<button class="btn btn-secondary" onclick="deskEdit(' + jsq(cur.id) + ')">' +
        'Edit <kbd>E</kbd></button>' +
      '<button class="btn btn-secondary" onclick="outboxAct(' + jsq(cur.id) + ',\'reject\')">' +
        'Reject <kbd>R</kbd></button>';

  return '<div class="desk">' +
    '<div class="desk-list">' + rail + '</div>' +
    '<div class="desk-pane">' +
      '<div class="to-line">To <b>' + escHtml(cur.to_email) + '</b>' +
        '<span class="tag">' + (cur.kind === 'reply' ? 'Reply' : 'Email ' + escHtml(String(cur.step))) + '</span>' +
        '<span class="muted">sends ' + formatDate(cur.send_at) + '</span></div>' +
      renderDeskContext(cur.context) +
      (heldReason(cur)
        ? '<div class="banner wait desk-held">' + icon('alert') + '<div><b>Ale held this instead of sending it</b>' +
          '<div>' + escHtml(heldReason(cur)) + '. Read it before approving: text from a website or an ' +
          'email can try to steer what Ale writes.</div></div></div>'
        : '') +
      draft + footer +
      '<div class="desk-actions">' + actions +
        '<span class="muted" style="font-size:12px;margin-left:auto">' +
          (i + 1) + ' of ' + items.length + '</span>' +
      '</div>' +
    '</div></div>';
}

function deskEdit(id) {
  _desk.editing = id;
  _desk.unsaved = null;
  document.getElementById('outbox-desk').innerHTML = renderDesk(_desk.items, _desk.i);
  if (id) document.getElementById('desk-body').focus();
}

// What's typed survives a re-render (switching tabs and back reloads the desk).
function deskKeep() {
  _desk.unsaved = {
    subject: document.getElementById('desk-subject').value,
    body: document.getElementById('desk-body').value,
  };
}

// While a draft is being edited, nothing else on the desk may act on the
// stored version of it: Save or Cancel first.
function deskBusy() {
  if (!_desk.editing) return false;
  showToast('Save or cancel your edit first.', 'error');
  return true;
}

async function deskSave(id) {
  const subject = document.getElementById('desk-subject').value.trim();
  const body = document.getElementById('desk-body').value.trim();
  if (!subject || !body) { showToast('Subject and body are both required.', 'error'); return; }
  let data = null;
  try {
    const r = await authFetch('/api/outbox/' + encodeURIComponent(id) + '/edit', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({subject: subject, body: body}),
    });
    if (await lockIfRefused(r)) return;
    data = await r.json();
  } catch {}
  if (data && data.success) {
    _desk.editing = null;
    _desk.unsaved = null;
    showToast('Saved. Still waiting for your approval.', 'success');
    loadOutbox();
  } else {
    showToast((data && data.message) || 'Save failed.', 'error');
  }
}

function deskGo(n) {
  if (n < 0 || n >= _desk.items.length || deskBusy()) return;
  _desk.i = n;
  document.getElementById('outbox-desk').innerHTML = renderDesk(_desk.items, n);
}

// Keyboard review. Ignored while typing into a field, so Settings still works.
document.addEventListener('keydown', e => {
  if (currentTab !== 'outbox' || e.metaKey || e.ctrlKey || e.altKey) return;
  // Mid-edit, A would approve the stored draft, not what's typed. Only
  // Escape (cancel) works until the edit is saved or cancelled.
  if (_desk.editing) {
    const typing = /^(input|textarea)$/i.test(e.target.tagName || '');
    if (e.key === 'Escape') { e.preventDefault(); deskEdit(null); }
    else if (!typing && 'jkare'.includes(e.key.toLowerCase())) { e.preventDefault(); deskBusy(); }
    return;
  }
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) return;
  const cur = _desk.items[_desk.i];
  const k = e.key.toLowerCase();
  if (k === 'j') { e.preventDefault(); deskGo(_desk.i + 1); }
  else if (k === 'k') { e.preventDefault(); deskGo(_desk.i - 1); }
  else if (k === 'a' && cur) { e.preventDefault(); outboxAct(cur.id, 'approve'); }
  else if (k === 'r' && cur) { e.preventDefault(); outboxAct(cur.id, 'reject'); }
  else if (k === 'e' && cur) { e.preventDefault(); deskEdit(cur.id); }
});

async function outboxAct(id, action) {
  if (deskBusy()) return;
  const data = await api('/api/outbox/' + encodeURIComponent(id) + '/' + action, {method: 'POST'});
  if (data && data.success) showToast(action === 'approve' ? 'Approved — will send on schedule.' : 'Rejected.', 'success');
  else showToast(failMsg(data, 'Action failed.'), 'error');
  loadOutbox();
}

async function outboxApproveAll() {
  if (deskBusy()) return;
  const data = await api('/api/outbox/approve-all', {method: 'POST'});
  if (data && data.success) showToast('Approved ' + data.approved + ' email(s).' + (data.held
    ? ' ' + data.held + ' Ale held ' + (data.held === 1 ? 'is' : 'are') + ' left for you to read and approve one by one.'
    : ''), 'success');
  else showToast(failMsg(data, 'Approve-all failed.'), 'error');
  loadOutbox();
}

async function sendingToggle(action) {
  const data = await api('/api/sending/' + action, {method: 'POST'});
  if (data && data.success) showToast(action === 'pause' ? 'Sending paused.' : 'Sending resumed.', 'success');
  else showToast(failMsg(data, action === 'pause' ? 'Could not pause sending.' : 'Could not resume sending.'), 'error');
  if (currentTab === 'controls') await loadCurrentTab();
  else if (currentTab === 'outbox') loadOutbox();
}

const COMPANIES_PER_PAGE = 50;
let _companiesPage = 0;

async function loadCompanies() {
  companyDrill = false;
  const el = document.getElementById('companies-list');
  const data = await api('/api/companies');
  if (!data) { el.innerHTML = offlineState(); return; }
  _companies = data;
  if (!data.length) {
    el.innerHTML = emptyState(icon('companies'), 'No companies yet',
      'Confirm your <b>Signals</b>, then find businesses on the <b>Discover</b> tab. ' +
      'OpenStreetMap is free and needs no account.');
    return;
  }
  renderCompaniesPage(_companiesPage);
}

function renderCompaniesPage(page) {
  const el = document.getElementById('companies-list');
  const data = _companies;
  const pages = Math.max(1, Math.ceil(data.length / COMPANIES_PER_PAGE));
  _companiesPage = Math.min(Math.max(0, page), pages - 1);
  const start = _companiesPage * COMPANIES_PER_PAGE;
  let html = '<div class="table-card"><table class="nowrap"><thead><tr><th>Company</th>' +
    '<th title="Company fit, 0-100: sector, decision maker, reachability, buying signal. Hover a score for why.">Fit</th>' +
    '<th title="Hover a status for why the company was or wasn\'t contacted">Status</th>' +
    '<th>Industry</th><th>Location</th><th class="num">Contacts</th><th>Added</th></tr></thead><tbody>';
  data.slice(start, start + COMPANIES_PER_PAGE).forEach((c, j) => {
    const i = start + j;
    const website = c.website || (c.domain ? 'https://' + c.domain : '');
    const domain = safeHref(website)
      ? '<a href="' + safeHref(website) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">' +
        escHtml(c.domain || website.replace(/^https?:\/\//i, '')) + '</a>'
      : escHtml(c.domain);
    html += '<tr class="clickable" onclick="showCompanyContacts(' + i + ')">' +
      '<td><div class="cell-stack"><span class="cell-main">' + escHtml(c.name) + '</span>' +
        '<span class="cell-sub">' + domain + '</span></div></td>' +
      '<td title="' + escHtml((c.fit_reasons || []).join(' · ')) + '">' +
        (typeof c.fit === 'number' ? meterHtml(c.fit) : '') + '</td>' +
      '<td title="' + escHtml(c.register_why || '') + '">' + escHtml(c.register_status || '') + '</td>' +
      '<td>' + (c.industry ? '<span class="tag">' + escHtml(c.industry) + '</span>' : '') + '</td>' +
      '<td>' + escHtml(c.location) + '</td>' +
      '<td class="num">' + (c.contact_count || 0) + '</td>' +
      '<td class="muted">' + relTime(c.created_at) + '</td></tr>';
  });
  const pager = pages > 1
    ? ' &nbsp; <button class="btn btn-ghost btn-sm" ' + (_companiesPage === 0 ? 'disabled ' : '') +
        'onclick="renderCompaniesPage(' + (_companiesPage - 1) + ')">&larr; Prev</button> ' +
      'Page ' + (_companiesPage + 1) + ' of ' + pages +
      ' <button class="btn btn-ghost btn-sm" ' + (_companiesPage >= pages - 1 ? 'disabled ' : '') +
        'onclick="renderCompaniesPage(' + (_companiesPage + 1) + ')">Next &rarr;</button>'
    : '';
  el.innerHTML = html + '</tbody></table></div>' +
    '<div class="table-foot">' + (start + 1) + '–' + Math.min(start + COMPANIES_PER_PAGE, data.length) +
    ' of ' + data.length + ' compan' + (data.length === 1 ? 'y' : 'ies') + pager + '</div>';
}

// Basic facts about one company, above its contacts: where it came from,
// why it fits, what's been done, and what Ale saw on its own site.
function companyInfoCard(company, profile) {
  const c = (profile && profile.company) || company;
  const reg = (profile && profile.register) || {};
  const obs = (profile && profile.observations) || [];
  const link = (url, text) => safeHref(url)
    ? '<a href="' + safeHref(url) + '" target="_blank" rel="noopener noreferrer">' + escHtml(text || url) + '</a>'
    : escHtml(text || url || '');
  const website = c.website || (c.domain ? 'https://' + c.domain : '');
  const row = (k, v) => v ? '<tr><td class="muted" style="width:170px;vertical-align:top">' + k +
    '</td><td style="white-space:normal">' + v + '</td></tr>' : '';
  const latest = {};
  for (const o of obs) {
    const key = o.signal_code + '|' + (o.value_text || o.value_num);
    if (!latest[key] && (o.value_text || o.value_num !== null)) latest[key] = o;
  }
  const by = code => Object.values(latest).filter(o => o.signal_code === code);
  const list = (items, max) => items.slice(0, max).map(o =>
    (o.evidence_url ? link(o.evidence_url, o.value_text || String(o.value_num)) : escHtml(o.value_text || String(o.value_num)))
  ).join('<br>');
  const people = by('DECISION_MAKER_TITLE').length ? by('DECISION_MAKER_TITLE') : by('CONTACT_FOUND');
  const form = by('CONTACT_FORM_URL')[0];
  const shown = new Set(['DECISION_MAKER_TITLE', 'CONTACT_FOUND', 'CONTACT_FORM_URL', 'HIRING_ROLE', 'FOUND_IN_SERP', 'TECH_STACK']);
  const other = Object.values(latest).filter(o => !shown.has(o.signal_code));
  let html = '<div class="card" style="margin-bottom:16px"><div class="card-head"><h3>' + escHtml(c.name || c.domain) + '</h3>' +
    '<span class="meta">' + (typeof company.fit === 'number' ? 'Fit ' + company.fit + ' / 100' : '') + '</span></div>' +
    '<table><tbody>' +
    row('Website', link(website, c.domain || website)) +
    row('Sector', escHtml(c.industry)) +
    row('Area', escHtml(c.location)) +
    row('Why selected', escHtml(reg.why_selected || (company.fit_reasons || []).join(' · '))) +
    row('Status', '<b>' + escHtml(reg.status || company.register_status || '') + '</b>' +
      (reg.why_not_contacted || company.register_why ? ' — ' + escHtml(reg.why_not_contacted || company.register_why) : '')) +
    row('People named on site', list(people, 8)) +
    row('Contact form', form ? link(form.value_text, form.value_text) : '') +
    row('Hiring', list(by('HIRING_ROLE'), 6)) +
    row('Tech on website', escHtml(by('TECH_STACK').map(o => o.value_text).slice(0, 1).join(''))) +
    row('Other signals', other.slice(0, 8).map(o => escHtml(o.label) + ': ' +
      escHtml(o.value_text || String(o.value_num))).join('<br>')) +
    row('Found via', c.source_url ? link(c.source_url, 'search result') + ' · ' + escHtml(c.source || '') : escHtml(c.source || '')) +
    row('First found', escHtml((c.created_at || '').slice(0, 10))) +
    '</tbody></table></div>';
  return html;
}

async function showCompanyContacts(index) {
  const company = _companies[index];
  if (!company) return;
  companyDrill = true;
  const el = document.getElementById('companies-list');
  const [data, profile] = await Promise.all([
    api('/api/companies/' + encodeURIComponent(company.id) + '/contacts'),
    api('/api/companies/' + encodeURIComponent(company.id) + '/profile'),
  ]);
  let html = '<button class="btn btn-ghost btn-sm" onclick="loadCompanies()" style="margin-bottom:12px">' +
    '&larr; All companies</button>' + companyInfoCard(company, profile) +
    '<div class="card flush"><div class="card-head"><h3>Contacts</h3>' +
    '<span class="meta">' + escHtml([company.industry, company.location].filter(Boolean).join(' · ')) + '</span></div>';
  if (!data || !data.length) {
    html += '<div class="empty"><div class="copy">No contacts found at this company yet.</div></div></div>';
  } else {
    html += '<table><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>LinkedIn</th><th>Status</th><th>Source</th></tr></thead><tbody>';
    for (const p of data) {
      const phoneIcon = p.phone_verified ? ' <span class="muted">&#10003;</span>' : '';
      html += '<tr><td><div class="cell-row"><span class="avatar">' + initials(p.first_name, p.last_name) + '</span>' +
          '<div class="cell-stack"><span class="cell-main">' + escHtml(p.first_name) + ' ' + escHtml(p.last_name) + '</span>' +
          '<span class="cell-sub">' + escHtml(p.title) + '</span></div></div></td>' +
        '<td>' + escHtml(p.email) + emailTag(p) + '</td>' +
        '<td>' + escHtml(p.phone) + phoneIcon + '</td>' +
        '<td>' + (safeHref(p.linkedin_url) ? '<a href="' + safeHref(p.linkedin_url) + '" target="_blank" rel="noopener noreferrer">Profile</a>' : '') + '</td>' +
        '<td>' + badge(p.status) + '</td><td class="muted">' + sourceLabel(p.source) + '</td></tr>';
    }
    html += '</tbody></table></div>';
  }
  el.innerHTML = html;
}

async function submitFeedback(entityType, entityId, promptText) {
  const comment = prompt(promptText || 'Add your feedback:');
  if (!comment) return;
  const data = await api('/api/feedback', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({entity_type: entityType, entity_id: entityId, comment: comment})
  });
  if (data && data.success) showToast(entityType === 'campaign'
    ? 'Saved. Ale follows it in the emails it writes from now on.'
    : 'Saved. Ale uses it if it writes this person\'s first email (Gmail, SMTP or Microsoft 365).', 'success');
  else showToast((data && data.message) || 'Could not save feedback.', 'error');
}

function fbProspect(i) {
  const p = _prospects[i];
  if (p) submitFeedback('contact', p.id, 'Anything Ale should know before writing to this person?');
}

function fbCampaign(i) {
  const c = _campaigns[i];
  if (c) submitFeedback('campaign', c.id, 'What should Ale do differently in the emails it writes next? (e.g. "shorter; don\'t mention reviews")');
}

// Search and status filter live outside the table, so the 15-second refresh
// re-renders rows without losing what you typed.
let _contactQuery = '', _contactFilter = 'all';
const CONTACT_FILTERS = [
  ['all', 'All', null],
  ['todo', 'To write', ['new', 'queued']],
  ['contacted', 'Contacted', ['contacted']],
  ['replied', 'Replied', ['replied', 'interested', 'meeting']],
  ['closed', 'Closed out', null],
];

async function loadProspects() {
  const el = document.getElementById('prospects-table');
  const data = await api('/api/prospects');
  if (!data) { el.innerHTML = offlineState(); return; }
  _prospects = data;
  if (!data.length) {
    el.innerHTML = emptyState(icon('contacts'), 'No contacts yet',
      'Ale hasn\'t found any prospects. Once it\'s running, the Scout agent searches the web for people matching your ideal customer profile in <b>ale.yaml</b>.');
    return;
  }
  if (!document.getElementById('contact-rows')) {
    el.innerHTML = '<div class="toolbar">' +
      '<label class="search">' + icon('discover') +
        '<input class="form-input" id="contact-search" type="search" placeholder="Search name, company, email" ' +
        'aria-label="Search contacts" oninput="_contactQuery=this.value;renderContacts()"></label>' +
      '<div class="segmented" id="contact-filters" role="group" aria-label="Filter by status"></div>' +
      '</div><div id="contact-rows"></div>';
    // A rebuild after an offline blip must show the search still applied.
    document.getElementById('contact-search').value = _contactQuery;
  }
  renderContacts();
}

function contactMatches(p, f) {
  const known = ['new', 'queued', 'contacted', 'replied', 'interested', 'meeting'];
  if (f === 'all') return true;
  if (f === 'closed') return !known.includes(p.status);
  const hit = CONTACT_FILTERS.find(x => x[0] === f);
  return !!(hit && hit[2] && hit[2].includes(p.status));
}

function setContactFilter(f) { _contactFilter = f; renderContacts(); }

function renderContacts() {
  const rowsEl = document.getElementById('contact-rows');
  const filtersEl = document.getElementById('contact-filters');
  if (!rowsEl) return;
  const q = _contactQuery.trim().toLowerCase();
  const found = p => !q || [p.first_name, p.last_name, p.company, p.email, p.title].join(' ').toLowerCase().includes(q);
  filtersEl.innerHTML = CONTACT_FILTERS.map(f =>
    '<button class="' + (f[0] === _contactFilter ? 'on' : '') + '" aria-pressed="' + (f[0] === _contactFilter) + '" onclick="setContactFilter(\'' + f[0] + '\')">' +
      f[1] + ' <span class="n">' + _prospects.filter(p => contactMatches(p, f[0]) && found(p)).length + '</span></button>'
  ).join('');

  const rows = _prospects.map((p, i) => [p, i]).filter(([p]) => contactMatches(p, _contactFilter) && found(p));
  if (!rows.length) {
    rowsEl.innerHTML = '<div class="table-card">' + emptyState(icon('discover'), 'No matches',
      'Nothing matches that search and filter.') + '</div>';
    return;
  }
  let html = '<div class="table-card"><table class="nowrap"><thead><tr><th>Name</th><th>Company</th><th>Email</th>' +
    '<th>Score</th><th>Status</th><th>Source</th><th>Added</th><th></th></tr></thead><tbody>';
  for (const [p, i] of rows) {
    html += '<tr><td><div class="cell-row"><span class="avatar">' + initials(p.first_name, p.last_name) + '</span>' +
        '<div class="cell-stack"><span class="cell-main">' + escHtml(p.first_name) + ' ' + escHtml(p.last_name) + '</span>' +
        '<span class="cell-sub">' + escHtml(p.title) + '</span></div></div></td>' +
      '<td>' + escHtml(p.company) + '</td>' +
      '<td><div class="cell-stack"><span>' + escHtml(p.email) + '</span>' +
        '<span class="cell-sub">' + [emailTag(p).trim(), p.phone ? escHtml(p.phone) +
          (p.phone_verified ? ' <span class="verified" title="Phone verified">&#10003;</span>' : '') : '']
          .filter(Boolean).join(' · ') + '</span>' +
        '</div></td>' +
      '<td>' + (p.score || p.score === 0 ? meterHtml(p.score) : '') + '</td>' +
      '<td>' + badge(p.status) + '</td>' +
      '<td class="muted">' + sourceLabel(p.source) + '</td>' +
      '<td class="muted" style="white-space:nowrap">' + relTime(p.created_at) + '</td>' +
      '<td><div class="cell-row">' + (p.status === 'opted_out' || p.opt_out_undone || _optOut.id === p.id
        ? '<button class="btn btn-ghost btn-sm" onclick="toggleOptOut(' + i + ')" ' +
          'aria-expanded="' + (_optOut.id === p.id) + '" title="What made Ale stop emailing them">' +
          (p.status === 'opted_out' ? 'Why?' : 'Opt-out history') + '</button>' : '') +
        '<button class="btn btn-ghost btn-sm row-action" onclick="fbProspect(' + i + ')" ' +
        'title="Leave feedback on this contact">Feedback</button></div></td></tr>';
    if (_optOut.id === p.id) html += '<tr class="detail-row"><td colspan="8">' + optOutPanel(p) + '</td></tr>';
  }
  rowsEl.innerHTML = html + '</tbody></table></div>' +
    '<div class="table-foot">' + rows.length + ' of ' + _prospects.length + ' contacts</div>';
}

// Why someone is opted out, and undoing it. Ale never moves anyone off
// "opted out" on its own, so a mistaken one (a bare "stop" that meant
// something else) needs you: see what triggered it, then undo it here.
let _optOut = {id: null, data: null, armed: false, busy: false};
const OPT_OUT_RULES = {
  phrase: 'Matched an opt-out phrase',
  no_thanks: 'Matched “no thanks”',
  only_words: 'Their reply was only an opt-out word',
  model: 'The model’s judgement (no phrase matched)',
};

async function toggleOptOut(i) {
  const p = _prospects[i];
  if (!p) return;
  if (_optOut.id === p.id) { _optOut = {id: null, data: null, armed: false, busy: false}; renderContacts(); return; }
  _optOut = {id: p.id, data: null, armed: false, busy: false};
  renderContacts();
  const data = await api('/api/prospects/' + encodeURIComponent(p.id) + '/opt-out');
  if (_optOut.id !== p.id) return;   // closed or switched meanwhile
  _optOut.data = data || {error: true};
  renderContacts();
}

function optOutPanel(p) {
  const d = _optOut.data;
  const name = escHtml([p.first_name, p.last_name].filter(Boolean).join(' ') || p.email);
  if (!d) return '<div class="optout-panel muted">Loading…</div>';
  if (d.error) return '<div class="optout-panel muted">Couldn’t load the opt-out record. Try again.</div>';
  let html = '<div class="optout-panel"><h4>' + (d.opted_out ? 'Why Ale stopped emailing ' : 'Opt-out history for ') +
    name + '</h4>';
  if (d.recorded) {
    html += '<p>' + escHtml(d.why) + '</p><div class="optout-meta">' +
      escHtml(own(OPT_OUT_RULES, d.rule) || d.rule || '') + (d.at ? ' · ' + relTime(d.at) : '') + '</div>';
  } else if (d.opted_out || (d.history || []).length) {
    html += '<p>They opted out before Ale kept a record of why.' +
      (d.message ? ' The last thing they wrote:' : ' There’s no reply from them on file.') + '</p>';
  }
  if (d.message) {
    html += '<div class="thread-msg received"><div class="sender">' + escHtml(p.first_name || 'They') +
      (d.at ? ' &middot; ' + relTime(d.at) : '') + '</div>' + escHtml(d.message) + '</div>';
  }
  const undone = (d.history || []).filter(h => h.action === 'opt_out_undone');
  if (undone.length) {
    html += '<div class="optout-meta">' + undone.map(h => 'You undid an opt-out ' + relTime(h.at)).join(' · ') + '</div>';
  }
  if (!d.opted_out) {
    html += '<div class="convo-actions"><span class="muted">Not opted out now (' +
      escHtml(statusMeta(d.status).label) + ').</span></div>';
  } else if (_optOut.armed) {
    html += '<div class="convo-actions"><span class="muted">Ale will treat them as having replied. Nothing is ' +
      'sent automatically, emails the opt-out cancelled stay cancelled, and Ale’s answer to their next ' +
      'reply waits for your approval, even on autopilot. Only undo it if they didn’t mean to opt out.</span>' +
      '<button class="btn btn-primary btn-sm" onclick="undoOptOut()"' + (_optOut.busy ? ' disabled' : '') +
        '>Confirm undo</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="_optOut.armed=false;renderContacts()">Cancel</button></div>';
  } else {
    html += '<div class="convo-actions"><button class="btn btn-secondary btn-sm" ' +
      'onclick="_optOut.armed=true;renderContacts()">Undo opt-out</button></div>';
  }
  return html + '</div>';
}

async function undoOptOut() {
  const id = _optOut.id;
  if (!id || _optOut.busy) return;
  _optOut.busy = true;
  renderContacts();
  const res = await api('/api/prospects/' + encodeURIComponent(id) + '/opt-out/undo', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({confirm: true}),
  });
  if (res && res.success) showToast('Opt-out undone. They’re marked as replied; Ale sends nothing on its own.', 'success');
  else showToast(failMsg(res, 'Could not undo the opt-out. Try again.'), 'error');
  if (_optOut.id !== id) return;
  _optOut.armed = false;
  _optOut.busy = false;
  _optOut.data = await api('/api/prospects/' + encodeURIComponent(id) + '/opt-out') || {error: true};
  loadProspects();
}

// From a conversation: the contact, with the opt-out record open.
async function showOptOut(prospectId, email) {
  goTab('prospects');
  _contactQuery = email || '';
  const search = document.getElementById('contact-search');
  if (search) search.value = _contactQuery;
  await loadProspects();
  const i = _prospects.findIndex(p => p.id === prospectId);
  if (i >= 0 && _optOut.id !== prospectId) toggleOptOut(i);
}

// Opens a filled-in compose window in whatever Gmail account the browser is
// logged into. Nothing is sent from here — the user reads it and presses Send.
// Same values as the Sender's _render, so a hand-sent email reads the same.
function fillMergeVars(text, r) {
  const inbox = r.source === 'company_inbox';
  const vals = {
    first_name: r.first_name || (inbox ? 'there' : ''), last_name: r.last_name || '',
    company: r.company || '', title: r.title || '',
    personalization: r.personalization_notes || '',
  };
  return String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => {
    k = k.toLowerCase();
    return Object.prototype.hasOwnProperty.call(vals, k) ? vals[k] : m;
  });
}

let _gmailBusy = false;  // one compose window per click, never two

async function openInGmail(ci, si, ri) {
  if (_gmailBusy) return;
  const c = _campaigns[ci];
  const step = c && (c.sequence || [])[si];
  const r = c && (c.recipients || [])[ri];
  if (!step || !r) return;
  // Cold email carries the postal address and opt-out line, sent by hand too.
  const filled = fillMergeVars(step.body, r).trimEnd();
  const body = filled + (c.footer && !filled.endsWith(c.footer) ? '\n\n' + c.footer : '');
  // authuser picks the Google account Ale sends as, not just whichever
  // one the browser happens to be signed into.
  const url = 'https://mail.google.com/mail/?view=cm&fs=1' +
    (c.send_as ? '&authuser=' + encodeURIComponent(c.send_as) : '') +
    '&to=' + encodeURIComponent(r.email) +
    '&su=' + encodeURIComponent(fillMergeVars(step.subject, r)) +
    '&body=' + encodeURIComponent(body);
  const left = /\{\{\s*\w+\s*\}\}/.test(fillMergeVars(step.subject, r) + fillMergeVars(step.body, r));
  // No 'noopener' feature string: with it window.open always returns null,
  // so a blocked pop-up could not be told apart from a successful one. The
  // tab opens blank right away (inside the click, so it isn't blocked) and
  // only gets the draft once the send is recorded.
  const w = window.open('', '_blank');
  if (!w) {
    showToast('Your browser blocked the Gmail tab. Allow pop-ups for this page and click again.', 'error');
    return;
  }
  w.opener = null;
  // Record the send BEFORE the user can press Send in Gmail, so Ale can
  // never email them as well — not even if they forget to tick the box.
  _gmailBusy = true;
  let claimed = r.sent_by_hand;
  try { if (!claimed) claimed = await markSent(ci, ri, true); } finally { _gmailBusy = false; }
  if (!claimed) { w.close(); return; }
  w.location.href = url;
  if (left) showToast('This draft still has a {{placeholder}} in it. Fix it in Gmail before sending.', 'error');
}

async function markSent(ci, ri, sent) {
  const r = (_campaigns[ci] && _campaigns[ci].recipients || [])[ri];
  if (!r) return;
  let res = null;
  try {
    const resp = await authFetch('/api/prospects/' + encodeURIComponent(r.id) + '/sent', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({sent}),
    });
    if (await lockIfRefused(resp)) return;
    res = await resp.json();
  } catch {}
  const ok = !!(res && res.success);
  if (!ok) showToast((res && res.message) || 'Could not save that. Try again.', 'error');
  else if (!sent && res.sent) showToast('They already replied, so this stays marked as sent.');
  else showToast(sent ? 'Marked as sent by you.' : 'Unmarked.', 'success');
  loadCampaigns();
  // True only when this call changed it: a status means they replied or
  // opted out, 'already' means another click or tab got there first.
  return ok && sent === !!res.sent && !res.status && !res.already;
}

// Where a campaign's people stand, as one stacked bar.
function campaignProgress(c) {
  const rs = c.recipients || [];
  if (!rs.length) return '';
  const count = st => rs.filter(r => st.includes(r.status)).length;
  const parts = [
    ['Contacted', count(['contacted']), 'c-accent'],
    ['Replied', count(['replied']), 'c-active'],
    ['Interested', count(['interested', 'meeting']), 'c-good'],
    ['Waiting', count(['new', 'queued']), 'c-accent-soft'],
  ];
  const closed = rs.length - parts.reduce((x, p) => x + p[1], 0);
  if (closed > 0) parts.push(['Closed out', closed, 'c-idle']);
  return '<div class="campaign-progress"><div class="bar" role="img" aria-label="Where this campaign\'s people stand">' +
    parts.filter(p => p[1]).map(p => '<span class="' + p[2] + '" style="width:' + (100 * p[1] / rs.length) +
      '%" title="' + p[0] + ': ' + p[1] + '"></span>').join('') + '</div>' +
    '<div class="campaign-legend">' + parts.filter(p => p[1]).map(p =>
      '<span><i class="' + p[2] + '"></i>' + p[0] + ' <b>' + p[1] + '</b></span>').join('') + '</div></div>';
}

async function loadCampaigns() {
  const el = document.getElementById('campaigns-list');
  const data = await api('/api/campaigns');
  if (!data) { el.innerHTML = offlineState(); return; }
  _campaigns = data;
  if (!data.length) {
    el.innerHTML = emptyState(icon('campaigns'), 'No campaigns yet',
      'The Writer agent hasn\'t drafted any sequences. It kicks in automatically once Ale has scored prospects to write for.');
    return;
  }
  let html = '';
  data.forEach((c, i) => {
    let stepsHtml = '';
    (c.sequence || []).forEach((step, s) => {
      const sendBtns = (c.recipients || []).map((r, ri) => {
        // Only offered when Ale can't send itself and this person can
        // still be emailed (the server decides: can_send_by_hand).
        if (r.sent_by_hand) {
          const tick = '<label style="display:inline-flex;align-items:center;gap:4px;font-size:13px;cursor:pointer">' +
            '<input type="checkbox" checked onchange="markSent(' + i + ',' + ri + ',this.checked)"> ' +
            '&#10003; Sent by you</label>';
          if (s === 0) return '<span class="rcpt-who">' + escHtml(r.email) + '</span>' + tick;
          // Follow-ups are the user's too: Ale never emails someone they emailed.
          return '<span class="rcpt-who">' + escHtml(r.email) + '</span>' +
            '<button class="btn btn-secondary btn-sm" onclick="openInGmail(' + i + ',' + s + ',' + ri + ')">' +
            'Open in Gmail</button>' +
            '<span class="muted" style="font-size:12px">Ale won\'t send follow-ups to people you emailed yourself.</span>';
        }
        if (s !== 0) return '';
        if (!r.can_send_by_hand) {
          // Ale sends here; this only records an email the user already sent.
          return r.can_mark_sent
            ? '<label class="muted" style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer">' +
              '<input type="checkbox" onchange="markSent(' + i + ',' + ri + ',this.checked)"> ' +
              'I already emailed ' + escHtml(r.email) + ' myself</label>'
            : '';
        }
        const risky = r.email_status === 'risky'
          ? ' <span class="mini t-waiting">Catch-all, may bounce</span>' : '';
        return '<span class="rcpt-who">' + escHtml(r.email) + risky + '</span>' +
          '<button class="btn btn-secondary btn-sm" onclick="openInGmail(' + i + ',' + s + ',' + ri + ')">' +
          'Open in Gmail</button>' +
          '<label><input type="checkbox" onchange="markSent(' + i + ',' + ri + ',this.checked)"> Mark as sent</label>'
      }).filter(Boolean).map(x => '<div class="rcpt">' + x + '</div>').join('');
      stepsHtml += '<div class="email-step"><span class="step-dot">' + escHtml(String(step.step || '?')) + '</span>' +
        '<div><div class="step-num">' + (s === 0 ? 'First email' : 'Follow-up') +
        (step.delay_days ? ' &middot; ' + escHtml(String(step.delay_days)) + ' days after the last' : '') + '</div>' +
        '<div class="subject">' + escHtml(step.subject) + '</div>' +
        '<div class="body">' + escHtml(step.body) + '</div>' +
        (sendBtns ? '<div class="step-actions">' + sendBtns + '</div>' : '') +
        '</div></div>';
    });
    const pc = (c.prospect_ids || []).length;
    html += '<div class="campaign-card"><div class="campaign-top">' +
      '<div class="campaign-title"><h3>' + escHtml(c.name || 'Untitled Campaign') + '</h3>' +
        '<button class="btn btn-ghost btn-sm" onclick="fbCampaign(' + i + ')">Feedback</button></div>' +
      '<div class="meta">' + badge(c.status) + '<span>' + pc + ' prospect' + (pc !== 1 ? 's' : '') + '</span>' +
        '<span>' + (c.sequence || []).length + ' emails</span><span>Created ' + relTime(c.created_at) + '</span></div>' +
      campaignProgress(c) + '</div>' +
      '<div class="sequence">' +
      (stepsHtml || '<p class="muted" style="font-size:13px;padding-top:16px">No email steps in this campaign.</p>') + '</div></div>';
  });
  el.innerHTML = html;
}

// The whole exchange in order: Ale's cold emails (from the Outbox), the
// replies, Ale's answers, and any answer still waiting for approval.
let _convos = [], _convoFilter = 'needs';
const STAGE_LABELS = {
  initial_outreach: 'Outreach', engaged: 'Engaged', qualifying: 'Qualifying', presenting: 'Presenting',
  negotiating: 'Negotiating', closing: 'Closing', closed_won: 'Won', closed_lost: 'Lost',
};
const CONVO_FILTERS = [
  ['needs', 'Needs you', c => !!c.draft || c.status === 'needs_human'],
  ['open', 'Open', c => c.status !== 'closed' && c.status !== 'awaiting_reply'],
  ['awaiting', 'Awaiting reply', c => c.status === 'awaiting_reply'],
  ['closed', 'Closed', c => c.status === 'closed'],
  ['all', 'All', () => true],
];

async function loadConversations() {
  const el = document.getElementById('conversations-list');
  const data = await api('/api/conversations?awaiting=1');
  if (!data) { el.innerHTML = offlineState(); return; }
  _convos = data;
  if (!data.length) {
    el.innerHTML = emptyState(icon('conversations'), 'No conversations yet',
      'No prospects have replied so far. When they do, the Handler agent classifies each reply and responds — every thread shows up here.');
    return;
  }
  // Open on "Needs you" only when something needs you.
  if (_convoFilter === 'needs' && !data.some(CONVO_FILTERS[0][2]))
    _convoFilter = data.some(CONVO_FILTERS[1][2]) ? 'open' : 'all';
  renderConversations();
}

function setConvoFilter(f) { _convoFilter = f; renderConversations(); }

function renderConversations() {
  const el = document.getElementById('conversations-list');
  const filter = CONVO_FILTERS.find(f => f[0] === _convoFilter) || CONVO_FILTERS[CONVO_FILTERS.length - 1];
  const bar = '<div class="toolbar"><div class="segmented" role="group" aria-label="Filter conversations">' +
    CONVO_FILTERS.map(f => '<button class="' + (f[0] === filter[0] ? 'on' : '') + '" aria-pressed="' + (f[0] === filter[0]) +
      '" onclick="setConvoFilter(\'' + f[0] + '\')">' + f[1] + ' <span class="n">' +
      _convos.filter(f[2]).length + '</span></button>').join('') + '</div></div>';
  // Handed-to-you first, then drafts waiting; otherwise newest first (as served).
  const rank = c => c.status === 'needs_human' ? 0 : c.draft ? 1 : 2;
  const shown = _convos.filter(filter[2]).map((c, i) => [c, i])
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
  if (!shown.length) {
    el.innerHTML = bar + '<div class="card">' + emptyState(icon('check'), 'Nothing here',
      'No conversation matches this filter.') + '</div>';
    return;
  }
  el.innerHTML = bar + shown.map(convoCard).join('');
}

function convoCard(c) {
  const items = (c.emails || []).map(e => ({ts: e.sent_at, email: e}))
    .concat((c.thread || []).map(m => ({ts: m.timestamp, msg: m})))
    .map(it => ({...it, key: +parseTs(it.ts)}))
    // An item with no time goes last instead of scrambling the order.
    .sort((a, b) => (isNaN(a.key) ? Infinity : a.key) - (isNaN(b.key) ? Infinity : b.key) || 0);
  const first = c.first_name || 'Them';
  const thread = items.map(it => {
    if (it.email) {
      return '<div class="thread-email"><div class="te-head">' + icon('campaigns') +
        '<b>Email ' + escHtml(String(it.email.step)) + '</b><span>' + escHtml(it.email.subject) + '</span>' +
        '<span class="te-when">' + relTime(it.email.sent_at) + '</span></div>' +
        '<div class="te-body">' + escHtml(it.email.body) + '</div></div>';
    }
    const m = it.msg, sent = m.sender !== 'prospect';  // 'harvey' (the old name) is ours too
    return '<div class="thread-msg ' + (sent ? 'sent' : 'received') + '"><div class="sender">' +
      (sent ? 'Ale' : escHtml(first)) + ' &middot; ' + relTime(m.timestamp) + '</div>' +
      escHtml(m.content) + '</div>';
  }).join('');
  const draft = c.draft
    ? '<div class="thread-draft"><div class="sender">' + icon('pen') + 'Ale drafted a reply · waiting for you</div>' +
      '<div class="td-body">' + escHtml(c.draft.body) + '</div>' +
      '<button class="btn btn-primary btn-sm" onclick="goTab(\'outbox\')">Review in Outbox' + icon('arrow') + '</button></div>'
    : '';
  const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || c.company || 'Unknown';
  const stage = own(STAGE_LABELS, c.stage) ? '<span class="tag">' + STAGE_LABELS[c.stage] + '</span>' : '';
  return '<div class="convo-card"><div class="convo-head">' +
    '<span class="avatar">' + initials(c.first_name, c.last_name) + '</span>' +
    '<div><h3>' + escHtml(name) + '</h3><div class="sub">' +
      escHtml([c.company, c.prospect_email].filter(Boolean).join(' · ')) + ' · ' + relTime(c.updated_at) + '</div></div>' +
    // An escalation's intent badge says the same as its status: show one.
    '<div class="tags">' + (c.intent && !(c.status === 'needs_human' && c.intent === 'escalate') ? badge(c.intent) : '') +
      stage + badge(c.status) + '</div></div>' +
    '<div class="thread">' + (thread || '<p class="muted" style="font-size:13px">No messages in this thread yet.</p>') +
    draft + '</div>' + convoActions(c) + '</div>';
}

// Ale answers new replies only on open conversations: an escalated one
// waits for you to reply yourself, then close it or hand it back.
function convoActions(c) {
  if (c.status === 'needs_human' && c.prospect_status === 'opted_out') {
    // A complaint or legal threat from someone who opted out: handing it
    // back wouldn't help, Ale never answers them.
    return '<div class="convo-actions"><span class="muted">' + icon('alert') +
      'Opted out, and Ale handed this to you. Reply from your inbox if you need to, then:</span>' +
      '<button class="btn btn-secondary btn-sm" onclick="setConvoStatus(' + jsq(c.id) + ',\'closed\')">Close</button>' +
      '<button class="btn btn-secondary btn-sm" onclick="showOptOut(' + jsq(c.prospect_id) + ',' + jsq(c.prospect_email) +
      ')">Why opted out?</button></div>';
  }
  if (c.status === 'needs_human') {
    return '<div class="convo-actions"><span class="muted">' + icon('alert') +
      'Ale handed this to you. Reply from your inbox, then:</span>' +
      '<button class="btn btn-secondary btn-sm" onclick="setConvoStatus(' + jsq(c.id) + ',\'open\')">Hand back to Ale</button>' +
      '<button class="btn btn-secondary btn-sm" onclick="setConvoStatus(' + jsq(c.id) + ',\'closed\')">Close</button></div>';
  }
  if (c.status === 'open') {
    return '<div class="convo-actions"><button class="btn btn-ghost btn-sm" onclick="setConvoStatus(' +
      jsq(c.id) + ',\'closed\')">Close conversation</button></div>';
  }
  if (c.status === 'closed' && c.prospect_status === 'opted_out') {
    // Reopening wouldn't help: Ale never answers someone who opted out.
    return '<div class="convo-actions"><span class="muted">' + icon('alert') + 'Opted out. Ale won’t write to them.</span>' +
      '<button class="btn btn-secondary btn-sm" onclick="showOptOut(' + jsq(c.prospect_id) + ',' + jsq(c.prospect_email) +
      ')">Why opted out?</button></div>';
  }
  if (c.status === 'closed') {
    return '<div class="convo-actions"><button class="btn btn-ghost btn-sm" onclick="setConvoStatus(' +
      jsq(c.id) + ',\'open\')">Reopen</button></div>';
  }
  return '';
}

async function setConvoStatus(id, status) {
  const data = await api('/api/conversations/' + encodeURIComponent(id) + '/status', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({status: status}),
  });
  if (data && data.success) showToast(status === 'open' ? 'Open again. Ale will answer the next reply.' : 'Closed. A new reply starts a new conversation.', 'success');
  else showToast(failMsg(data, 'Could not update that conversation.'), 'error');
  loadConversations();
  loadToday();
}

// ── Inboxes: the main mailbox and the extra ones you connected ──

const INBOX_STATE = {
  sending: ['Sending', 't-good'],
  paused: ['Paused', 't-waiting'],
  not_connected: ['Not connected', 't-bad'],
};
const INBOX_KINDS = {
  gmail: ['Gmail', 'Google Workspace or Gmail. Sign in with Google in your browser.'],
  microsoft: ['Microsoft 365', 'Outlook or Microsoft 365. Sign in with Microsoft in your browser.'],
  smtp: ['Other (SMTP)', 'Any other email host, with its SMTP server and password.'],
};
let _inboxes = null;
let _inboxPoll = null;

function inboxBadge(ib) {
  const [label, tone] = INBOX_STATE[ib.state] || [ib.state, 't-idle'];
  return '<span class="badge ' + tone + '">' + escHtml(label) + '</span>';
}

function inboxMeter(ib) {
  const cap = Math.max(1, Number(ib.cold_cap) || 0);
  const sent = Number(ib.cold_sent_today) || 0;
  const pct = Math.min(100, Math.round(sent / cap * 100));
  return '<div class="inbox-meter"><div class="line"><span>Cold emails today</span><span>' +
    sent + ' / ' + Number(ib.cold_cap) + '</span></div>' +
    '<div class="progress-bar"><div class="progress-fill ' + (pct >= 100 ? 'yellow' : 'green') +
    '" style="width:' + pct + '%"></div></div></div>';
}

function inboxDate(iso) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
  return isNaN(d) ? iso : d.toLocaleDateString(undefined, {month: 'short', day: 'numeric', year: 'numeric'});
}

async function loadInboxes() {
  const el = document.getElementById('inboxes-list');
  const actions = document.getElementById('inboxes-actions');
  const data = await api('/api/inboxes');
  if (!data) { el.innerHTML = offlineState(); return; }
  _inboxes = data;
  if (!data.native) {
    actions.innerHTML = '';
    el.innerHTML = emptyState(icon('inboxes'), 'Instantly sends for you',
      'Sending through several of your own inboxes works with Gmail, Microsoft 365 or SMTP. ' +
      'Set channels.email.provider in ale.yaml to one of those to use it.');
    return;
  }
  actions.innerHTML = '<button class="btn btn-primary" onclick="openAddInbox()">' + icon('plus') +
    'Add inbox</button>';

  let html = '';
  if (data.sending_paused) {
    html += '<div class="notice wait"><b>All sending is paused:</b> ' + escHtml(data.sending_paused) +
      '. Resume it on the Outbox tab.</div>';
  }
  const list = data.inboxes || [];
  const sending = list.filter(i => i.state === 'sending');
  const capToday = sending.reduce((n, i) => n + (Number(i.cold_cap) || 0), 0);
  const sentToday = list.reduce((n, i) => n + (Number(i.cold_sent_today) || 0), 0);
  const waiting = list.reduce((n, i) => n + (Number(i.first_emails_waiting) || 0), 0);
  html += '<div class="inbox-summary">' +
    '<span><b>' + list.length + '</b> ' + (list.length === 1 ? 'inbox' : 'inboxes') + ', <b>' + sending.length + '</b> sending</span>' +
    '<span><b>' + sentToday + '</b>' + (capToday ? ' of <b>' + Math.min(capToday, Number(data.max_daily_sends)) + '</b>' : '') + ' cold emails sent today</span>' +
    '<span><b>' + waiting + '</b> first emails waiting to go</span></div>';

  html += '<div class="inbox-list">';
  list.forEach((ib, i) => {
    const letter = (ib.address || '?').charAt(0).toUpperCase();
    const sub = [ib.name, ib.main ? 'Main mailbox' : (INBOX_KINDS[ib.provider === 'google' ? 'gmail' : ib.provider] || [ib.provider])[0]]
      .filter(Boolean).join(' · ');
    html += '<button class="inbox-row" onclick="openInbox(' + i + ')" aria-label="Open ' + escHtml(ib.address || 'main mailbox') + '">' +
      '<span class="inbox-avatar" aria-hidden="true">' + escHtml(letter) + '</span>' +
      '<span class="inbox-who"><div class="addr">' + escHtml(ib.address || '(main mailbox)') + '</div>' +
      '<div class="sub">' + escHtml(sub) + '</div></span>' +
      inboxBadge(ib) + inboxMeter(ib) +
      '<span class="inbox-waiting"><b>' + Number(ib.first_emails_waiting) + '</b>waiting</span>' +
      icon('chevron', 'chev') + '</button>';
  });
  html += '</div>';

  if (!data.several) {
    html += '<div class="card"><div class="card-title">Why add another inbox?</div><div class="inbox-help">' +
      '<div class="inset"><h4>Send more each day</h4><p>Each inbox sends up to ' + Number(data.per_inbox_daily_cap) +
      ' cold emails a day. Two inboxes, twice as many, all under your daily total of ' + Number(data.max_daily_sends) + '.</p></div>' +
      '<div class="inset"><h4>Protect your main address</h4><p>Send cold email from a second domain, so a bad week never touches your everyday mail.</p></div>' +
      '<div class="inset"><h4>Pick per campaign</h4><p>Choose which inboxes each campaign sends from. Replies always come back to the inbox that started the thread.</p></div>' +
      '</div><div class="btn-group"><button class="btn btn-secondary" onclick="openAddInbox()">' + icon('plus') + 'Add inbox</button></div></div>';
  }
  el.innerHTML = html;
}

function showInboundSecret(endpoint, key) {
  const el = document.getElementById('inbound-new-key');
  el.innerHTML = '<div class="notice wait"><b>Copy this webhook key now; Ale will not show it again.</b>' +
    '<p>Endpoint path: <code>' + escHtml(endpoint) + '</code></p>' +
    '<p>Header: <code>X-Ale-Webhook-Key</code></p>' +
    '<div class="with-btn"><input class="form-input" id="inbound-webhook-key" readonly value="' +
    escHtml(key) + '"><button class="btn btn-secondary" onclick="copyInboundKey()">Copy key</button></div></div>';
}

async function copyInboundKey() {
  const key = document.getElementById('inbound-webhook-key');
  if (!key) return;
  try {
    await navigator.clipboard.writeText(key.value);
    showToast('Webhook key copied', 'success');
  } catch {
    key.select();
    showToast('Select and copy the webhook key', 'error');
  }
}

async function createInboundForm() {
  const input = document.getElementById('inbound-form-name');
  const name = input.value.trim();
  if (!name) { showToast('Enter a form name', 'error'); return; }
  const data = await api('/api/inbound/forms', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name})
  });
  if (!data || !data.ok) {
    showToast(failMsg(data, 'Could not create the form connection'), 'error');
    return;
  }
  input.value = '';
  showInboundSecret(data.endpoint_path, data.webhook_key);
  showToast('Form connection created', 'success');
  loadInbound();
}

async function rotateInboundKey(id) {
  const data = await api('/api/inbound/forms/' + encodeURIComponent(id) + '/rotate-key', {
    method: 'POST'
  });
  if (!data || !data.ok) {
    showToast(failMsg(data, 'Could not rotate the webhook key'), 'error');
    return;
  }
  showInboundSecret('/api/inbound/hooks/' + id, data.webhook_key);
  showToast('Key rotated; update the external form provider', 'success');
}

async function setInboundFormEnabled(id, enabled) {
  const data = await api('/api/inbound/forms/' + encodeURIComponent(id) + '/enabled', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({enabled})
  });
  if (!data || !data.ok) {
    showToast(failMsg(data, 'Could not update the form'), 'error');
    return;
  }
  loadInbound();
}

async function retryInboundLead(id) {
  const data = await api('/api/inbound/leads/' + encodeURIComponent(id) + '/retry', {
    method: 'POST'
  });
  if (!data || !data.ok) {
    showToast(failMsg(data, 'Could not retry the reply'), 'error');
    return;
  }
  showToast('Reply retry started', 'success');
  loadInbound();
}

async function loadInbound() {
  const formsEl = document.getElementById('inbound-forms');
  const leadsEl = document.getElementById('inbound-leads');
  const [formsData, leadsData] = await Promise.all([
    api('/api/inbound/forms'), api('/api/inbound/leads')
  ]);
  if (!formsData || !leadsData) {
    formsEl.innerHTML = offlineState();
    leadsEl.innerHTML = '';
    return;
  }
  const forms = formsData.forms || [];
  const leads = leadsData.leads || [];
  const needsAttention = leads.filter(l => ['failed', 'held', 'unknown'].includes(l.status)).length;
  navCount('nav-inbound', needsAttention);

  if (!forms.length) {
    formsEl.innerHTML = emptyState(icon('inboxes'), 'No forms connected',
      'Create a connection above, then point your form provider at Ale\'s webhook path.');
  } else {
    formsEl.innerHTML = '<div class="card-list">' + forms.map(form =>
      '<div class="card"><div class="row-between"><div><b>' + escHtml(form.name) + '</b> ' +
      badge(form.enabled ? 'active' : 'paused') +
      '<div class="desc"><code>/api/inbound/hooks/' + escHtml(form.id) + '</code> · created ' +
      escHtml(formatDate(form.created_at)) + '</div></div><div class="btn-group">' +
      '<button class="btn btn-secondary btn-sm" onclick="rotateInboundKey(' + jsq(form.id) + ')">Rotate key</button>' +
      '<button class="btn btn-secondary btn-sm" onclick="setInboundFormEnabled(' +
      jsq(form.id) + ', ' + String(!form.enabled) + ')">' +
      (form.enabled ? 'Disable' : 'Enable') + '</button></div></div></div>'
    ).join('') + '</div>';
  }

  if (!leads.length) {
    leadsEl.innerHTML = emptyState(icon('inboxes'), 'No inbound leads yet',
      'New submissions appear here after the external provider calls your webhook.');
    return;
  }
  leadsEl.innerHTML = '<div class="card-list">' + leads.map(lead => {
    const retry = ['failed', 'held'].includes(lead.status)
      ? '<button class="btn btn-secondary btn-sm" onclick="retryInboundLead(' + jsq(lead.id) + ')">Retry reply</button>'
      : '';
    const reply = lead.reply_body
      ? '<details><summary>AI reply</summary><p><b>' + escHtml(lead.reply_subject) +
        '</b></p><pre>' + escHtml(lead.reply_body) + '</pre></details>'
      : '';
    return '<div class="card"><div class="row-between"><div><b>' +
      escHtml(lead.name || lead.email) + '</b> ' + badge(lead.status) +
      '<div class="desc">' + escHtml(lead.email) +
      (lead.company ? ' · ' + escHtml(lead.company) : '') +
      ' · ' + escHtml(formatDate(lead.created_at)) + '</div></div>' + retry + '</div>' +
      '<p class="inbound-message">' + escHtml(lead.message) + '</p>' +
      (lead.error ? '<div class="notice wait">' + escHtml(lead.error) + '</div>' : '') +
      reply + '</div>';
  }).join('') + '</div>';
}

// The dialog: one inbox's detail, or adding one.

function inboxDialog(html) {
  const d = document.getElementById('inbox-dialog');
  d.innerHTML = html;
  if (!d.open) d.showModal();
  return d;
}

function closeInboxDialog() {
  if (_inboxPoll) { clearInterval(_inboxPoll); _inboxPoll = null; }
  const d = document.getElementById('inbox-dialog');
  if (d.open) d.close();
}

function inboxDialogHead(title, sub, extra) {
  return '<div class="modal-head"><div><h3 id="inbox-dialog-title">' + title + '</h3>' +
    (sub ? '<div class="sub">' + sub + '</div>' : '') + '</div>' + (extra || '') +
    '<button class="btn btn-ghost btn-sm btn-icon" onclick="closeInboxDialog()" aria-label="Close">' + icon('close') + '</button></div>';
}

function openInbox(i) {
  const ib = (_inboxes && _inboxes.inboxes || [])[i];
  if (!ib) return;
  const campaigns = (_inboxes.campaigns || []);
  const pools = _inboxes.pools || {};
  const using = campaigns.filter(c => (pools[c.id] || []).includes(ib.id));
  const everyInbox = campaigns.filter(c => !pools[c.id]);
  let body = '';
  if (ib.state === 'not_connected') {
    body += '<div class="notice bad"><b>Not connected.</b> ' +
      escHtml(ib.connect_hint || 'Ale can\'t sign in to it from this computer. Check the connection to see why, or remove it and add it again.') + '</div>';
  }
  if (ib.paused_reason) {
    body += '<div class="notice wait"><b>Paused:</b> ' + escHtml(ib.paused_reason) + '</div>';
  }
  body += '<div class="modal-stats">' +
    '<div class="inset"><div class="k">Cold today</div><div class="v">' + Number(ib.cold_sent_today) + ' / ' + Number(ib.cold_cap) + '</div></div>' +
    '<div class="inset"><div class="k">First emails waiting</div><div class="v">' + Number(ib.first_emails_waiting) + '</div></div>' +
    '<div class="inset"><div class="k">Warming up since</div><div class="v">' + (ib.warmup_started_at ? escHtml(inboxDate(ib.warmup_started_at)) : '<span class="muted">Established</span>') + '</div></div>' +
    '</div>';
  body += '<div class="modal-section"><h4>Campaigns sending from it</h4>';
  if (!campaigns.length) body += '<p>No campaigns yet.</p>';
  else {
    const names = using.concat(everyInbox).map(c => escHtml(c.name || 'Untitled'));
    const shown = names.slice(0, 6).join(', ') + (names.length > 6 ? ', and ' + (names.length - 6) + ' more' : '');
    body += names.length ? '<p>' + shown + '</p>' : '<p>None. Every campaign has chosen other inboxes.</p>';
    if (everyInbox.length) body += '<p class="form-hint">Campaigns that haven\'t chosen inboxes send from all of them.</p>';
  }
  body += '</div>';

  if (ib.main) {
    const kind = ib.provider === 'gmail' || ib.provider === 'microsoft' ? ib.provider : '';
    if (ib.state === 'not_connected' && kind) {
      const can = (_inboxes.can_connect || {})[kind];
      body = '<div id="main-status"></div>' + (can
        ? '<div class="notice bad"><b>Not connected.</b> Sign in to the mailbox Ale sends from.</div>' +
          '<button class="btn btn-primary" id="main-go" onclick="connectMainMailbox(\'' + kind + '\')">Sign in with ' +
          (kind === 'gmail' ? 'Google' : 'Microsoft') + '</button><div style="height:16px"></div>'
        : connectSetupNotice(kind)) + body.replace(/<div class="notice bad"><b>Not connected.<\/b>[\s\S]*?<\/div>/, '');
    }
    body += '<div class="modal-section"><h4>Settings</h4><p>Your main mailbox comes from ale.yaml: ' +
      'its address is persona.email, its daily cap is channels.email.per_inbox_daily_cap, and pausing it pauses ' +
      'all sending, on the Outbox tab.</p></div>';
    inboxDialog(inboxDialogHead(escHtml(ib.address || 'Main mailbox'), inboxBadge(ib) + ' Main mailbox') +
      '<div class="modal-body">' + body + '</div>');
    return;
  }
  const id = jsq(ib.id);
  body += '<div class="modal-section"><h4>Daily cold-email cap</h4>' +
    '<div class="inline-edit"><input class="form-input" id="ib-cap" type="number" min="1" max="500" inputmode="numeric" placeholder="Default (' +
    Number(_inboxes.per_inbox_daily_cap) + ')" value="' + (ib.cap_is_yours ? Number(ib.cold_cap) : '') + '">' +
    '<button class="btn btn-secondary" onclick="saveInboxCap(' + id + ')">Save</button></div>' +
    '<div class="form-hint">Leave empty for the default. Warming inboxes start lower on their own.</div></div>';
  body += '<div class="modal-section"><h4>Sender name</h4>' +
    '<div class="inline-edit"><input class="form-input" id="ib-name" maxlength="100" placeholder="Your persona name" value="' + escHtml(ib.name || '') + '">' +
    '<button class="btn btn-secondary" onclick="saveInboxName(' + id + ')">Save</button></div>' +
    '<div class="form-hint">The name people see in From.</div></div>';
  body += '<div class="modal-section"><h4>Remove this inbox</h4><p>Ale stops sending from it, and threads it started end. Its sign-in stays in your keychain.</p>' +
    '<div class="inline-edit" style="margin-top:8px"><input class="form-input" id="ib-confirm" placeholder="Type ' + escHtml(ib.address) + ' to confirm">' +
    '<button class="btn btn-danger" onclick="removeInbox(' + id + ')">Remove</button></div></div>';

  const pauseBtn = ib.paused_reason
    ? '<button class="btn btn-primary" onclick="inboxAction(' + id + ',\'resume\')">Resume sending</button>'
    : '<button class="btn btn-secondary" onclick="inboxAction(' + id + ',\'pause\')"' + (ib.state === 'not_connected' ? ' disabled' : '') + '>Pause</button>';
  inboxDialog(inboxDialogHead(escHtml(ib.address), inboxBadge(ib) + ' ' + escHtml(ib.name || '')) +
    '<div class="modal-body">' + body + '</div>' +
    '<div class="modal-foot"><button class="btn btn-ghost" onclick="testInbox(' + id + ')">Check connection</button>' + pauseBtn + '</div>');
}

async function inboxPost(path, body, done, keepOpen) {
  const r = await api(path, {method: 'POST', headers: {'Content-Type': 'application/json'},
                             body: JSON.stringify(body || {})});
  if (r && r.success) {
    if (done) showToast(done, 'success');
    if (!keepOpen) closeInboxDialog();
    loadInboxes();
  } else showToast((r && r.message) || 'That didn\'t work.', 'error');
  return r;
}

function inboxAction(id, action) {
  inboxPost('/api/inboxes/' + encodeURIComponent(id) + '/' + action, {},
            action === 'pause' ? 'Inbox paused' : 'Inbox sends again');
}

function saveInboxCap(id) {
  const v = document.getElementById('ib-cap').value.trim();
  inboxPost('/api/inboxes/' + encodeURIComponent(id) + '/cap', {cap: v === '' ? null : Number(v)}, 'Cap saved');
}

function saveInboxName(id) {
  inboxPost('/api/inboxes/' + encodeURIComponent(id) + '/name',
            {name: document.getElementById('ib-name').value.trim()}, 'Name saved');
}

function removeInbox(id) {
  inboxPost('/api/inboxes/' + encodeURIComponent(id) + '/remove',
            {confirm: document.getElementById('ib-confirm').value.trim().toLowerCase()}, 'Inbox removed');
}

async function testInbox(id) {
  showToast('Checking the connection...', 'info');
  const r = await api('/api/inboxes/' + encodeURIComponent(id) + '/test', {method: 'POST'});
  if (r && r.success) showToast(r.detail || (r.ok ? 'Connected' : 'Not connected'), r.ok ? 'success' : 'error');
  else showToast((r && r.message) || 'Couldn\'t check it.', 'error');
}

// Adding an inbox

let _addKind = 'gmail';

function openAddInbox(kind) {
  if (kind) _addKind = kind;
  const can = (_inboxes && _inboxes.can_connect) || {};
  const picks = Object.keys(INBOX_KINDS).map(k =>
    '<button class="provider-pick' + (k === _addKind ? ' on' : '') + '" onclick="openAddInbox(\'' + k + '\')" aria-pressed="' + (k === _addKind) + '">' +
    '<b>' + INBOX_KINDS[k][0] + '</b><span>' + INBOX_KINDS[k][1] + '</span></button>').join('');
  let form = '<div class="form-group"><label class="form-label" for="add-address">Email address</label>' +
    '<input class="form-input" id="add-address" type="email" autocomplete="off" placeholder="you@yourdomain.com" oninput="updateAddCommand()"></div>' +
    '<div class="form-row"><div class="form-group"><label class="form-label" for="add-name">Sender name <span class="optional-tag">optional</span></label>' +
    '<input class="form-input" id="add-name" maxlength="100" placeholder="Your persona name"></div>' +
    '<div class="form-group"><label class="form-label" for="add-warmup">Warming up since <span class="optional-tag">optional</span></label>' +
    '<input class="form-input" id="add-warmup" type="date"></div></div>' +
    '<div class="form-hint" style="margin:-8px 0 16px">Leave the date empty if this inbox has been sending normally for a while.</div>';
  let note = '';
  if (_addKind === 'smtp') {
    form += '<div class="form-row"><div class="form-group"><label class="form-label" for="add-host">SMTP server</label>' +
      '<input class="form-input" id="add-host" placeholder="smtp.yourhost.com"></div>' +
      '<div class="form-group" style="max-width:110px"><label class="form-label" for="add-port">Port</label>' +
      '<input class="form-input" id="add-port" type="number" value="587"></div></div>' +
      '<div class="form-group"><label class="form-label" for="add-password">Password or app password</label>' +
      '<input class="form-input" id="add-password" type="password" autocomplete="new-password"></div>' +
      '<details class="more-fields"><summary>Username and IMAP (for reading replies)</summary>' +
      '<div class="form-group"><label class="form-label" for="add-user">Username</label><input class="form-input" id="add-user" placeholder="Same as the address"></div>' +
      '<div class="form-row"><div class="form-group"><label class="form-label" for="add-imap">IMAP server</label><input class="form-input" id="add-imap" placeholder="Same as the SMTP server"></div>' +
      '<div class="form-group" style="max-width:110px"><label class="form-label" for="add-imap-port">Port</label><input class="form-input" id="add-imap-port" type="number" value="993"></div></div></details>';
    note = '<p class="form-hint">The password goes straight to your system keychain. Ale never shows it again.</p>';
  } else if (!can[_addKind]) {
    note = connectSetupNotice(_addKind);
  } else {
    note = '<p class="form-hint">A ' + INBOX_KINDS[_addKind][0] + ' sign-in opens in the browser on the computer running Ale. Sign in as the address above.</p>';
  }
  note += '<div class="modal-section"><h4>Or from your terminal</h4><div class="cmd-copy"><code id="add-cmd"></code>' +
    '<button class="btn btn-secondary btn-sm" onclick="copyAddCommand()">Copy</button></div></div>';
  const disabled = _addKind !== 'smtp' && !can[_addKind];
  inboxDialog(inboxDialogHead('Add an inbox', 'Connect an inbox you already own. Ale sends from it and reads its replies.') +
    '<div class="modal-body"><div class="provider-picks">' + picks + '</div><div style="height:16px"></div>' +
    '<div id="add-status"></div>' + form + note + '</div>' +
    '<div class="modal-foot"><button class="btn btn-ghost" onclick="closeInboxDialog()">Cancel</button>' +
    '<button class="btn btn-primary" id="add-go" onclick="submitAddInbox()"' + (disabled ? ' disabled' : '') + '>' +
    (_addKind === 'smtp' ? 'Connect' : 'Sign in with ' + (_addKind === 'gmail' ? 'Google' : 'Microsoft')) + '</button></div>');
  updateAddCommand();
}

function updateAddCommand() {
  const el = document.getElementById('add-cmd');
  if (!el) return;
  const addr = (document.getElementById('add-address').value || '').trim() || 'you@yourdomain.com';
  el.textContent = 'ale inboxes connect ' + _addKind + ' --address ' + addr +
    (_addKind === 'smtp' ? ' --smtp-host smtp.yourhost.com' : '');
}

function copyAddCommand() {
  const text = document.getElementById('add-cmd').textContent;
  navigator.clipboard.writeText(text).then(() => showToast('Copied', 'success'),
    () => showToast('Couldn\'t copy. Select the command instead.', 'error'));
}

function addStatus(cls, html) {
  const el = document.getElementById('add-status');
  if (el) el.innerHTML = html ? '<div class="notice ' + cls + '">' + html + '</div>' : '';
}

// Where the browser sign-in's own app (Google OAuth client / Microsoft app
// registration) is set up, when it isn't yet or doesn't look real.
const CONNECT_SETUP = {
  gmail: {
    field: 'gmail-id',
    steps: [
      'In <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noopener noreferrer">Google Cloud Console</a>, pick or create a project and enable the Gmail API.',
      'Under <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer">Credentials</a>, create an OAuth client ID of type <b>Desktop app</b>.',
      'Paste that client\'s ID and secret in Settings, under Gmail, and save. Ale uses the loopback redirect <code>http://localhost:8765</code>; use the Desktop app client, not a Web application client.',
      'Come back here and sign in.',
    ],
  },
  microsoft: {
    field: 'm365-client',
    steps: [
      'In <a href="https://entra.microsoft.com" target="_blank" rel="noopener noreferrer">Entra</a>, go to App registrations and register an app for your organization only.',
      'Add the redirect URI <code>http://localhost:8766</code> as "Public client/native".',
      'Paste the Application (client) ID and tenant ID in Settings, under Microsoft 365, and save.',
      'Come back here and sign in.',
    ],
  },
};

function connectSetupNotice(kind) {
  const setup = CONNECT_SETUP[kind];
  const problem = ((_inboxes && _inboxes.connect_problems) || {})[kind] || '';
  return '<div class="notice info"><b>' + escHtml(problem) + '</b>' +
    '<ol class="setup-steps">' + setup.steps.map(t => '<li>' + t + '</li>').join('') + '</ol>' +
    '<button class="btn btn-secondary btn-sm" onclick="openSettingsAt(\'' + setup.field + '\')">Open Settings</button></div>';
}

function openSettingsAt(fieldId) {
  closeInboxDialog();
  const btn = Array.from(document.querySelectorAll('nav button'))
    .find(b => (b.getAttribute('onclick') || '').includes("'settings'"));
  showTab('settings', btn);
  setTimeout(() => {
    const el = document.getElementById(fieldId);
    if (!el) return;
    const sectionBody = el.closest('.settings-card');
    if (sectionBody) {
      sectionBody.classList.remove('collapsed');
      const toggle = document.querySelector(`[data-toggle-settings="${sectionBody.id}"]`);
      if (toggle) {
        toggle.classList.add('on');
        toggle.setAttribute('aria-expanded', 'true');
      }
      sectionBody.closest('.settings-section')?.classList.remove('settings-hidden-view');
    }
    el.scrollIntoView({behavior: 'smooth', block: 'center'});
    el.focus({preventScroll: true});
  }, 300);
}

async function connectMainMailbox(kind) {
  const go = document.getElementById('main-go');
  if (go) go.disabled = true;
  const status = document.getElementById('main-status');
  const say = (cls, html) => { if (status) status.innerHTML = '<div class="notice ' + cls + '">' + html + '</div>'; };
  say('info', 'Opening the sign-in...');
  const r = await api('/api/inboxes/main/connect', {method: 'POST'});
  if (!r || !r.success) {
    if (go) go.disabled = false;
    say('bad', escHtml((r && r.message) || 'That didn\'t work.'));
    return;
  }
  say('wait', 'A ' + (kind === 'gmail' ? 'Google' : 'Microsoft') + ' sign-in opened in your browser. ' +
    'Sign in as your sending address and allow access. This page updates when you\'re done.' +
    (kind === 'gmail' ? ' <button class="btn btn-ghost btn-sm" onclick="cancelInboxConnect()">Cancel sign-in</button>' : ''));
  if (_inboxPoll) clearInterval(_inboxPoll);
  _inboxPoll = setInterval(async () => {
    const s = await api('/api/inboxes/connect/status');
    if (!s || s.state === 'waiting' || s.state === 'cancelling') return;
    clearInterval(_inboxPoll); _inboxPoll = null;
    if (s.state === 'connected') {
      showToast('Main mailbox connected', 'success');
      closeInboxDialog(); loadInboxes();
    } else {
      if (go) go.disabled = false;
      say('bad', escHtml(s.message || 'The sign-in didn\'t finish.'));
    }
  }, 1500);
}

async function submitAddInbox() {
  const v = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
  const body = {address: v('add-address'), name: v('add-name'), warmup_started: v('add-warmup')};
  const go = document.getElementById('add-go');
  if (_addKind === 'smtp') {
    Object.assign(body, {smtp_host: v('add-host'), smtp_port: Number(v('add-port') || 587),
      password: document.getElementById('add-password').value, username: v('add-user'),
      imap_host: v('add-imap'), imap_port: Number(v('add-imap-port') || 993)});
  }
  go.disabled = true;
  addStatus('info', _addKind === 'smtp' ? 'Connecting and checking the sign-in...' : 'Opening the sign-in...');
  const r = await api('/api/inboxes/connect/' + _addKind, {method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (!r || !r.success) {
    go.disabled = false;
    addStatus('bad', escHtml((r && r.message) || 'That didn\'t work.'));
    return;
  }
  if (_addKind === 'smtp') {
    showToast('Connected ' + r.address, 'success');
    if (!r.test_ok) showToast('It\'s connected, but the check failed: ' + (r.test_detail || ''), 'error');
    closeInboxDialog(); loadInboxes();
    return;
  }
  addStatus('wait', 'A ' + (_addKind === 'gmail' ? 'Google' : 'Microsoft') + ' sign-in opened in your browser. ' +
    'Sign in as <b>' + escHtml(body.address.toLowerCase()) + '</b> and allow access. This page updates when you\'re done.' +
    (_addKind === 'gmail' ? ' <button class="btn btn-ghost btn-sm" onclick="cancelInboxConnect()">Cancel sign-in</button>' : ''));
  _inboxPoll = setInterval(async () => {
    const s = await api('/api/inboxes/connect/status');
    if (!s || s.state === 'waiting' || s.state === 'cancelling') return;
    clearInterval(_inboxPoll); _inboxPoll = null;
    if (s.state === 'connected') {
      showToast('Connected ' + s.address, 'success');
      if (s.message) showToast('It\'s connected, but the check failed: ' + s.message, 'error');
      closeInboxDialog(); loadInboxes();
    } else {
      go.disabled = false;
      addStatus('bad', escHtml(s.message || 'The sign-in didn\'t finish.'));
    }
  }, 1500);
}

async function cancelInboxConnect() {
  const data = await api('/api/inboxes/connect/cancel', {method: 'POST'});
  if (!data || !data.success) {
    showToast(failMsg(data, 'Could not cancel the Google sign-in.'), 'error');
    return;
  }
  showToast('Closing the Google sign-in…', 'success');
}

async function loadActivity() {
  const el = document.getElementById('activity-list');
  const data = await api('/api/activity');
  if (!el) return false;
  if (!data || !Array.isArray(data)) {
    el.innerHTML = offlineState();
    return false;
  }
  if (!data.length) {
    el.innerHTML = emptyState(icon('activity'), 'No activity yet',
      'Ale hasn\'t taken any actions. Every prospect found, email written, and reply handled will appear here the moment it happens.');
    return true;
  }
  let html = '<div class="card"><div class="timeline">';
  let day = '';
  for (const a of data) {
    const label = dayLabel(a.created_at);
    if (label !== day) { day = label; html += '<div class="tl-day">' + escHtml(label) + '</div>'; }
    html += '<div class="tl-item' + (a.agent === 'main' ? ' quiet' : '') + '"><span class="tl-time">' + timeOfDay(a.created_at) + '</span>' +
      '<span class="tl-icon">' + icon(own(AGENT_ICONS, a.agent) || 'activity') + '</span>' +
      '<span class="tl-text">' + actionText(a) + '</span>' +
      '<span class="tl-agent">' + escHtml(a.agent) + '</span></div>';
  }
  el.innerHTML = html + '</div></div>';
  return true;
}

// ── Init & live refresh ──

document.querySelectorAll('[data-toggle-settings]').forEach(toggle => {
  toggle.addEventListener('click', () => toggleSettingsSection(toggle.dataset.toggleSettings));
});
document.querySelectorAll('[data-settings-view]').forEach(pill => {
  pill.addEventListener('click', () => setSettingsView(pill.dataset.settingsView));
});
document.getElementById('settings-search')?.addEventListener('input', filterSettingsSections);
let savedSettingsView = 'essential';
try { savedSettingsView = localStorage.getItem('ale-settings-view') || 'essential'; } catch {}
setSettingsView(savedSettingsView);

loadRenameNotice();
const initialTab = tabFromLocation();
if (initialTab === 'today') {
  loadToday();
  loadTrend();
  loadFunnel();
  loadSetupStatus();
  loadRuns();
  loadTodayActivity();
  loadLiveStatus();
} else {
  currentTab = initialTab;
  document.querySelectorAll('.section').forEach(section => section.classList.remove('active'));
  document.querySelectorAll('nav button').forEach(button => button.classList.remove('active'));
  document.getElementById(initialTab)?.classList.add('active');
  navButtonForTab(initialTab)?.classList.add('active');
  loadCurrentTab();
}
loadAleStatus();

// Agent status: quick poll (not while locked: it would only be refused)
setInterval(() => { if (!_locked) loadAleStatus(); }, 8000);

// Live status panel: refreshed while the Today tab is open and visible.
setInterval(() => {
  if (!document.hidden && !_locked && currentTab === 'today') loadLiveStatus();
}, 10000);

// Nav counts stay live wherever you are, so "something needs me" is visible
// from any tab without polling that tab's contents.
setInterval(async () => {
  if (document.hidden || _locked || currentTab === 'today') return;
  const data = await api('/api/today');
  if (!data) return;
  navCount('nav-today', (data.items || []).filter(i => i.tone !== 'good').length);
  navCount('nav-outbox', (data.stats || {}).outbox_pending || 0);
}, 20000);

// Data tabs: auto-refresh live views without clobbering anything in progress.
// Outbox, settings and help are deliberately excluded — re-rendering the desk
// under someone mid-decision loses their place, and settings may be mid-edit.
setInterval(() => {
  if (document.hidden || _locked) return;
  switch (currentTab) {
    case 'today': loadToday(); loadTrend(); loadFunnel(); loadRuns(); loadTodayActivity(); break;
    case 'companies': if (!companyDrill) loadCompanies(); break;
    case 'prospects': loadProspects(); break;
    case 'campaigns': loadCampaigns(); break;
    case 'conversations': loadConversations(); break;
    case 'activity': loadActivity(); break;
    case 'inboxes': loadInboxes(); break;
    case 'inbound': loadInbound(); break;
    case 'usage': loadUsage(); break;
    case 'controls': loadLogs(); break;
  }
}, 15000);


// ── Your company (ale.offer): what Ale writes from, and the offer ──

let _company = null;
let _offerIdeas = [];

function ce(t) {
  const d = document.createElement('div');
  d.textContent = t == null ? '' : String(t);
  return d.innerHTML;
}

function lines(list) { return (list || []).join('\n'); }
function splitLines(text) { return String(text || '').split('\n').map(x => x.trim()).filter(Boolean); }

async function loadCompany() {
  const body = document.getElementById('company-body');
  const data = await api('/api/company');
  if (!data) { body.innerHTML = offlineState(); return; }
  if (data.error) { body.innerHTML = `<p class="desc">${ce(data.error)}</p>`; return; }
  _company = data;
  const o = data.offer || {}, p = data.product || {}, icp = data.icp || {}, s = data.persona || {};
  const products = data.products?.length ? data.products : [{id: 'default', ...p}];
  body.innerHTML = `
  <section class="card company-card" aria-labelledby="co-offer-h">
    <div class="company-card-head">
      <h3 id="co-offer-h">Your offer</h3>
      <span class="hint">What every first email ends by offering</span>
    </div>
    ${o.proposed ? `<div class="offer-proposed">
      <div><span class="tag accent">Your agent proposed</span></div>
      <p class="offer-proposed-text">${ce(o.proposed.entry)}</p>
      ${o.proposed.why ? `<p class="desc">${ce(o.proposed.why)}</p>` : ''}
      <div class="offer-actions">
        <button class="btn btn-primary btn-sm" onclick="useProposedOffer()">Use this offer</button>
        <button class="btn btn-secondary btn-sm" onclick="dismissProposedOffer()">Dismiss</button>
      </div>
    </div>` : ''}
    <p class="desc">Each first email names something Ale found about the prospect, says what it costs them, and offers this as the fix. Make it free, specific, and something you can deliver this week. ${o.entry ? '' : '<b>No offer yet</b>, so first emails end with a question instead. '}The easiest way to work it out is to ask your coding agent: <i>"Help me work out my Ale offer."</i></p>
    <div class="form-group"><label class="form-label" for="offer-entry">Offer</label>
      <textarea class="form-input" id="offer-entry" rows="2" maxlength="300" placeholder="e.g. a written plan for getting you onto page one of Google">${ce(o.entry || '')}</textarea></div>
    <div class="offer-actions">
      <button class="btn btn-primary btn-sm" onclick="saveOffer()">Save offer</button>
      <button class="btn btn-secondary btn-sm" id="offer-preview-btn" onclick="previewOffer()">Preview an email</button>
      <button class="btn btn-secondary btn-sm" id="offer-suggest-btn" onclick="suggestOffers()">Suggest ideas</button>
    </div>
    <div id="offer-preview" class="offer-preview" hidden></div>
    <div id="offer-ideas" class="offer-ideas"></div>
  </section>

  <section class="card company-card" aria-labelledby="co-product-h">
    <div class="company-card-head">
      <h3 id="co-product-h">What you sell</h3>
      <button class="btn btn-secondary btn-sm" type="button" onclick="addCompanyProduct()">+ Add product</button>
    </div>
    <p class="desc">Add details manually, or enter a public product website and fetch editable suggestions. Ale rotates evenly across products for new prospects; each prospect keeps the same product for follow-ups and replies.</p>
    <div id="co-products" class="company-products">${products.map((item, index) =>
      companyProductCard(item, index, products.length)).join('')}</div>
    <div class="offer-actions"><button class="btn btn-primary btn-sm" onclick="saveCompanyProducts()">Save products</button></div>
  </section>

  <section class="card company-card" aria-labelledby="co-icp-h">
    <div class="company-card-head"><h3 id="co-icp-h">Who you sell to</h3></div>
    <div class="company-grid">
      <div class="form-group"><label class="form-label" for="co-i-industries">Industries <span class="hint">one per line</span></label>
        <textarea class="form-input" id="co-i-industries" rows="4">${ce(lines(icp.industries))}</textarea></div>
      <div class="form-group"><label class="form-label" for="co-i-titles">Job titles <span class="hint">one per line</span></label>
        <textarea class="form-input" id="co-i-titles" rows="4">${ce(lines(icp.titles))}</textarea></div>
      <div class="form-group"><label class="form-label" for="co-i-size">Company size</label>
        <input class="form-input" id="co-i-size" value="${ce(icp.company_size)}"></div>
      <div class="form-group"><label class="form-label" for="co-i-geo">Where <span class="hint">one per line</span></label>
        <textarea class="form-input" id="co-i-geo" rows="2">${ce(lines(icp.geography))}</textarea></div>
    </div>
    <div class="offer-actions"><button class="btn btn-primary btn-sm" onclick="saveCompanySection('icp')">Save</button></div>
  </section>

  <section class="card company-card" aria-labelledby="co-sender-h">
    <div class="company-card-head"><h3 id="co-sender-h">Who it's from</h3>
      <span class="hint">${ce(s.company)}${s.email ? ' · ' + ce(s.email) : ''}</span></div>
    <div class="company-grid">
      <div class="form-group"><label class="form-label" for="co-s-name">Sender name <span class="hint">signed under every email</span></label>
        <input class="form-input" id="co-s-name" value="${ce(s.name)}"></div>
      <div class="form-group"><label class="form-label" for="co-s-role">Role</label>
        <input class="form-input" id="co-s-role" value="${ce(s.role)}"></div>
    </div>
    <div class="form-group"><label class="form-label" for="co-s-tone">Tone</label>
      <input class="form-input" id="co-s-tone" value="${ce(s.tone)}"></div>
    <div class="offer-actions"><button class="btn btn-primary btn-sm" onclick="saveCompanySection('persona')">Save</button></div>
  </section>

  ${data.knowledge || data.competitors ? `<section class="card company-card" aria-labelledby="co-learned-h">
    <div class="company-card-head"><h3 id="co-learned-h">What Ale learned from your site</h3>
      <span class="hint">From training. Retrain with <code>ale train &lt;url&gt;</code></span></div>
    ${data.knowledge ? `<details class="company-learned"><summary>Product knowledge</summary><pre>${ce(data.knowledge)}</pre></details>` : ''}
    ${data.competitors ? `<details class="company-learned"><summary>Competitors</summary><pre>${ce(data.competitors)}</pre></details>` : ''}
  </section>` : ''}`;
  _offerIdeas = (o.entry_ideas || []).map(x => ({offer: x}));
  renderOfferIdeas();
  const badge = document.getElementById('nav-company');
  if (badge) badge.textContent = o.proposed ? '1' : '';
}

function companyProductCard(product, index, total) {
  const id = product.id || `product-${index + 1}`;
  const objections = Object.entries(product.objection_responses || {});
  const fieldId = field => `co-product-${id}-${field}`;
  return `<article class="company-product" data-product-id="${ce(id)}">
    <div class="company-product-head">
      <h4>Product or service ${index + 1}</h4>
      <button class="btn btn-ghost btn-sm" type="button" onclick="removeCompanyProduct(${jsq(id)})"
        ${total <= 1 ? 'disabled title="Keep at least one product"' : ''}>Remove</button>
    </div>
    <label class="check-line"><input type="checkbox" data-product-field="enabled"
      ${product.enabled === false ? '' : 'checked'}> Use for new prospects</label>
    <div class="company-grid">
      <div class="form-group"><label class="form-label" for="${fieldId('name')}">Product or service</label>
        <input class="form-input" id="${fieldId('name')}" data-product-field="name" value="${ce(product.name || '')}" maxlength="2000"></div>
      <div class="form-group"><label class="form-label" for="${fieldId('pricing')}">Pricing</label>
        <input class="form-input" id="${fieldId('pricing')}" data-product-field="pricing" value="${ce(product.pricing || '')}" maxlength="2000"></div>
    </div>
    <div class="form-group"><label class="form-label" for="${fieldId('website')}">Brand or product website</label>
      <div class="product-fetch-row">
        <input class="form-input" id="${fieldId('website')}" data-product-field="website" value="${ce(product.website || '')}"
          type="url" placeholder="https://example.com">
        <button class="btn btn-secondary btn-sm" type="button" onclick="fetchCompanyProduct(${jsq(id)})">Fetch details</button>
      </div>
      <p class="form-hint" data-product-fetch-status>For focused suggestions, enter this product's public page rather than the homepage. Fetch fills this card only; review it before saving.</p>
    </div>
    <div class="form-group"><label class="form-label" for="${fieldId('description')}">What it is and who it's for</label>
      <textarea class="form-input" id="${fieldId('description')}" data-product-field="description" rows="4" maxlength="2000"
        placeholder="Describe what it does, who benefits, and the problem it solves.">${ce(product.description || '')}</textarea></div>
    <div class="form-group"><label class="form-label" for="${fieldId('offer_entry')}">First-email offer <span class="hint">optional; blank uses the company offer</span></label>
      <textarea class="form-input" id="${fieldId('offer_entry')}" data-product-field="offer_entry" rows="2" maxlength="300"
        placeholder="A free, specific thing you can deliver this week">${ce(product.offer_entry || '')}</textarea></div>
    <div class="form-group"><label class="form-label" for="${fieldId('key_benefits')}">Key benefits <span class="hint">one per line</span></label>
      <textarea class="form-input" id="${fieldId('key_benefits')}" data-product-field="key_benefits" rows="3"
        placeholder="A clear benefit&#10;Another benefit">${ce(lines(product.key_benefits))}</textarea></div>
    <div class="company-product-objections">
      <div class="company-product-head"><h5>Objections and answers</h5>
        <button class="btn btn-ghost btn-sm" type="button" onclick="addCompanyProductObjection(${jsq(id)})">+ Add an objection</button></div>
      <div class="company-objections" data-product-objections>
        ${(objections.length ? objections : [['', '']]).map(([k, v], i) =>
          companyProductObjectionRow(k, v)).join('')}
      </div>
    </div>
  </article>`;
}

let _companyObjectionSeq = 0;
function companyProductObjectionRow(trigger, answer) {
  const key = _companyObjectionSeq++;
  const triggerId = `co-objection-trigger-${key}`;
  const answerId = `co-objection-answer-${key}`;
  return `<div class="company-objection">
    <div class="form-group"><label class="form-label" for="${triggerId}">When they say</label>
      <input class="form-input co-ok" id="${triggerId}" value="${ce(trigger)}" maxlength="2000"></div>
    <div class="form-group"><label class="form-label" for="${answerId}">Answer with</label>
      <textarea class="form-input co-ov" id="${answerId}" rows="2" maxlength="2000">${ce(answer)}</textarea></div>
    <button class="btn btn-ghost btn-sm" type="button" aria-label="Remove objection"
      onclick="this.closest('.company-objection').remove()">Remove</button>
  </div>`;
}

function addCompanyProduct() {
  const box = document.getElementById('co-products');
  if (box.children.length >= 30) {
    showToast('Ale supports up to 30 product profiles.', 'error');
    return;
  }
  const id = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID().replace(/-/g, '')
    : `product-${Date.now()}-${box.children.length}`;
  box.insertAdjacentHTML('beforeend', companyProductCard({id}, box.children.length, box.children.length + 1));
  box.lastElementChild.scrollIntoView({block: 'nearest', behavior: 'smooth'});
}

function removeCompanyProduct(id) {
  const box = document.getElementById('co-products');
  if (box.children.length <= 1) {
    showToast('Keep at least one product or service.', 'error');
    return;
  }
  const card = [...box.children].find(item => item.dataset.productId === id);
  if (card) card.remove();
  [...box.children].forEach((item, index) => {
    const heading = item.querySelector('.company-product-head h4');
    if (heading) heading.textContent = `Product or service ${index + 1}`;
    const remove = item.querySelector('.company-product-head .btn');
    if (remove) remove.disabled = box.children.length <= 1;
  });
}

function addCompanyProductObjection(id) {
  const card = [...document.querySelectorAll('.company-product')]
    .find(item => item.dataset.productId === id);
  const box = card?.querySelector('[data-product-objections]');
  if (!box) return;
  box.insertAdjacentHTML('beforeend', companyProductObjectionRow('', ''));
}

async function fetchCompanyProduct(id) {
  const card = [...document.querySelectorAll('.company-product')]
    .find(item => item.dataset.productId === id);
  if (!card) return;
  const website = card.querySelector('[data-product-field="website"]').value.trim();
  const button = card.querySelector('.product-fetch-row button');
  const status = card.querySelector('[data-product-fetch-status]');
  if (!website) {
    showToast('Enter the public product website first.', 'error');
    return;
  }
  button.disabled = true;
  button.textContent = 'Fetching…';
  status.textContent = 'Reading the public website and preparing suggestions…';
  const result = await api('/api/company/product/fetch', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({url: website}),
  });
  button.disabled = false;
  button.textContent = 'Fetch details';
  if (!result?.success || !result.product) {
    status.textContent = failMsg(result, result
      ? 'Could not extract product details from this page.'
      : 'Could not reach the dashboard. Check that Ale is running and try again.');
    showToast(status.textContent, 'error');
    return;
  }
  const current = ['name', 'pricing', 'description', 'key_benefits'].some(field => {
    const input = card.querySelector(`[data-product-field="${field}"]`);
    return input?.value.trim();
  });
  if (current && !confirm('Use fetched suggestions to replace this product’s name, pricing, description, and benefits?')) {
    status.textContent = 'Suggestions were not applied. Your entries are unchanged.';
    return;
  }
  const product = result.product;
  for (const field of ['name', 'pricing', 'description']) {
    const input = card.querySelector(`[data-product-field="${field}"]`);
    if (input) input.value = product[field] || '';
  }
  const benefits = card.querySelector('[data-product-field="key_benefits"]');
  if (benefits) benefits.value = (product.key_benefits || []).join('\n');
  status.textContent = result.message || 'Fetched suggestions. Review them before saving.';
  showToast(result.message || 'Product details fetched. Review before saving.', 'success');
}

async function saveCompanyProducts() {
  const products = [...document.querySelectorAll('.company-product')].map(card => {
    const value = field => card.querySelector(`[data-product-field="${field}"]`)?.value || '';
    const objection_responses = {};
    card.querySelectorAll('.company-objection').forEach(row => {
      const trigger = row.querySelector('.co-ok')?.value.trim();
      const answer = row.querySelector('.co-ov')?.value.trim();
      if (trigger && answer) objection_responses[trigger] = answer;
    });
    return {
      id: card.dataset.productId,
      enabled: card.querySelector('[data-product-field="enabled"]')?.checked !== false,
      name: value('name'),
      website: value('website'),
      offer_entry: value('offer_entry'),
      pricing: value('pricing'),
      description: value('description'),
      key_benefits: splitLines(value('key_benefits')),
      objection_responses,
    };
  });
  const result = await api('/api/company', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({section: 'products', fields: {products}}),
  });
  if (result?.success) {
    showToast(result.message, 'success');
    loadCompany();
  } else showToast(result?.message || 'Could not save products.', 'error');
}

async function saveCompanySection(section) {
  const v = id => document.getElementById(id).value;
  let fields;
  if (section === 'icp') {
    fields = {industries: splitLines(v('co-i-industries')), titles: splitLines(v('co-i-titles')),
              company_size: v('co-i-size'), geography: splitLines(v('co-i-geo'))};
  } else if (section === 'persona') {
    fields = {name: v('co-s-name'), role: v('co-s-role'), tone: v('co-s-tone')};
  }
  const r = await api('/api/company', {method: 'POST', headers: {'Content-Type': 'application/json'},
                                       body: JSON.stringify({section, fields})});
  if (r && r.success) showToast(r.message, 'success');
  else showToast((r && r.message) || 'Couldn\'t save.', 'error');
}

function renderOfferIdeas() {
  const box = document.getElementById('offer-ideas');
  if (!box) return;
  if (!_offerIdeas.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<div class="form-label">Ideas to start from (click one to put it in the box, then make it yours)</div>' +
    _offerIdeas.map((idea, i) => `<button type="button" class="offer-idea" onclick="useOfferIdea(${i})">
      <span class="offer-idea-text">${ce(idea.offer)}</span>
      ${idea.finding ? `<span class="offer-idea-meta">Pairs with: ${ce(idea.finding)}</span>` : ''}
      ${idea.why ? `<span class="offer-idea-meta">${ce(idea.why)}</span>` : ''}
    </button>`).join('');
}

function useOfferIdea(i) {
  const el = document.getElementById('offer-entry');
  el.value = _offerIdeas[i].offer;
  el.focus();
}

async function suggestOffers() {
  const btn = document.getElementById('offer-suggest-btn');
  btn.disabled = true; btn.textContent = 'Thinking...';
  document.getElementById('offer-ideas').innerHTML =
    '<p class="desc">Ale is reading your product and coming up with offers that fit it...</p>';
  const r = await api('/api/offer/suggest', {method: 'POST'});
  btn.disabled = false; btn.textContent = 'Suggest ideas';
  if (!r || r.error || !r.ideas) { renderOfferIdeas(); showToast((r && r.error) || 'Ale couldn\'t come up with offers just now. Try again.', 'error'); return; }
  _offerIdeas = r.ideas;
  renderOfferIdeas();
}

async function previewOffer() {
  const entry = document.getElementById('offer-entry').value.trim();
  if (!entry) { showToast('Write an offer first.', 'error'); return; }
  const btn = document.getElementById('offer-preview-btn');
  const box = document.getElementById('offer-preview');
  btn.disabled = true; btn.textContent = 'Writing...';
  box.hidden = false;
  box.innerHTML = '<p class="desc">Writing a sample first email for one of your prospects. Nothing is saved or sent.</p>';
  box.scrollIntoView({block: 'nearest', behavior: 'smooth'});
  const r = await api('/api/offer/preview', {method: 'POST', headers: {'Content-Type': 'application/json'},
                                            body: JSON.stringify({entry})});
  btn.disabled = false; btn.textContent = 'Preview an email';
  if (!r || !r.ok) { box.innerHTML = `<p class="desc">${ce((r && r.message) || 'The preview failed. Try again.')}</p>`; return; }
  box.innerHTML = `<div class="form-label">Sample for ${ce(r.to)} (not saved, not sent)</div>
    <div class="offer-mail"><div class="offer-mail-subject">${ce(r.subject)}</div><pre>${ce(r.body)}</pre></div>`;
  box.scrollIntoView({block: 'nearest', behavior: 'smooth'});
}

async function saveOffer(entryOverride) {
  const entry = entryOverride != null ? entryOverride : document.getElementById('offer-entry').value.trim();
  const r = await api('/api/offer', {method: 'POST', headers: {'Content-Type': 'application/json'},
                                     body: JSON.stringify({entry})});
  if (r && r.success) { showToast(r.message, 'success'); loadCompany(); }
  else showToast((r && r.message) || 'Couldn\'t save the offer.', 'error');
}

async function useProposedOffer() {
  if (_company && _company.offer && _company.offer.proposed) await saveOffer(_company.offer.proposed.entry);
}

async function dismissProposedOffer() {
  await api('/api/offer/propose', {method: 'DELETE'});
  loadCompany();
}

(function wireInboxDialog() {
  const d = document.getElementById('inbox-dialog');
  if (!d) return;
  d.addEventListener('close', () => { if (_inboxPoll) { clearInterval(_inboxPoll); _inboxPoll = null; } });
  d.addEventListener('click', e => { if (e.target === d) closeInboxDialog(); });
})();
