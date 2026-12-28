'use strict';
/* Lead Board Web — standalone, no-Muse-account version of José's lead boards.
   Node built-ins only (node:http, node:sqlite, node:crypto). */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const PORT = process.env.PORT || CONFIG.port || 8790;
const DEFAULT_BASE_URL = CONFIG.baseUrl || `http://localhost:${PORT}`;

const db = new DatabaseSync(path.join(ROOT, 'leadboard.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS boards (slug TEXT PRIMARY KEY, name TEXT, tagline TEXT);
CREATE TABLE IF NOT EXISTS settings (
  board_slug TEXT PRIMARY KEY, admin_code TEXT, grab_window_minutes INTEGER DEFAULT 30,
  welcome_note TEXT DEFAULT '', general_invite_code TEXT, base_url TEXT DEFAULT '',
  rr_cursor INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT, board_slug TEXT, name TEXT,
  joined_at TEXT, invite_id INTEGER);
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT, board_slug TEXT, name TEXT, code TEXT UNIQUE,
  used_by INTEGER, created_at TEXT);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT, board_slug TEXT, name TEXT, summary TEXT,
  contact TEXT DEFAULT '', link TEXT DEFAULT '', profile_link TEXT DEFAULT '',
  area TEXT DEFAULT '', source TEXT DEFAULT '', post_date TEXT DEFAULT '',
  priority TEXT DEFAULT 'normal', placement TEXT DEFAULT 'staging',
  status TEXT DEFAULT 'new', followed_up INTEGER DEFAULT 0,
  claimed_by INTEGER, offered_to INTEGER, offer_expires_at INTEGER,
  created_at TEXT);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, author_name TEXT,
  text TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS groups_tbl (
  id INTEGER PRIMARY KEY AUTOINCREMENT, board_slug TEXT, name TEXT, area TEXT DEFAULT '',
  link TEXT DEFAULT '', note TEXT DEFAULT '', status TEXT DEFAULT 'not_joined');
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, board_slug TEXT, member_id INTEGER, is_admin INTEGER DEFAULT 0,
  created_at INTEGER);
CREATE TABLE IF NOT EXISTS grab_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, board_slug TEXT, status TEXT DEFAULT 'running',
  started_at TEXT, finished_at TEXT, status_line TEXT DEFAULT '', area TEXT DEFAULT '');
`);
try { db.exec('ALTER TABLE members ADD COLUMN blocked INTEGER DEFAULT 0'); } catch { /* already there */ }
try { db.exec('ALTER TABLE members ADD COLUMN paused INTEGER DEFAULT 0'); } catch { /* already there */ }
try { db.exec("ALTER TABLE leads ADD COLUMN type TEXT DEFAULT ''"); } catch { /* already there */ }
try { db.exec('ALTER TABLE grab_runs ADD COLUMN step INTEGER'); } catch { /* already there */ }
try { db.exec('ALTER TABLE grab_runs ADD COLUMN steps INTEGER'); } catch { /* already there */ }

const BOARDS = [
  { slug: 'sovy',    name: 'Sovy Realty Lead Board',        tagline: 'Rentals & home buyers · Texas' },
  { slug: 'ao1',     name: 'AO1 Roofing Lead Board',        tagline: 'Roofing · Houston area only' },
  { slug: 'jana',    name: 'Jana Lead Board',               tagline: 'Home warranty · Fidelity National Home Warranty · Houston East & South' },
  { slug: 'jessika', name: 'Jessika Lead Board',            tagline: 'Homes & realtors · Texas City / Lago Mar' },
  { slug: 'sabi',    name: 'Sabi Lead Board',               tagline: 'KB Home new construction · Jarrell' },
  { slug: 'elect',   name: 'Elect Home Care Texas Lead Board', tagline: 'In-home care · Pasadena / Houston' },
];

const STARTER_GROUPS = {
  sovy: [
    ['Odessa rental group', 'Odessa, Texas', 'Private group, not a member yet'],
    ['Midland rental group', 'Midland, Texas', 'Private group, not a member yet'],
    ['DFW Homes for Rent', 'DFW, Texas', ''],
    ['Casas de Renta San Antonio', 'San Antonio, Texas', ''],
    ['Temple Texas rentals', 'Temple, Texas', ''],
    ['Fort Hood housing', 'Fort Hood, Texas', ''],
  ],
  ao1: [
    ['Houston Homeowners', 'Houston, Texas', ''],
    ['Pasadena TX Community', 'Pasadena, Texas', ''],
    ['Baytown Neighbors', 'Baytown, Texas', ''],
    ['Pearland Community Board', 'Pearland, Texas', ''],
    ['Cypress TX Neighbors', 'Cypress, Texas', ''],
    ['The Woodlands Community', 'The Woodlands, Texas', ''],
  ],
  jana: [
    ['Pasadena TX Homeowners', 'Pasadena, Texas', ''],
    ['Baytown Community Board', 'Baytown, Texas', ''],
    ['Pearland Neighbors', 'Pearland, Texas', ''],
    ['League City Community', 'League City, Texas', ''],
    ['Deer Park / La Porte Neighbors', 'Deer Park, Texas', ''],
    ['Clear Lake Area Community', 'Clear Lake, Texas', ''],
  ],
  jessika: [
    ['Talk of Texas City', 'Texas City, Texas', ''],
    ['Lago Mar Living', 'Texas City, Texas', ''],
    ['La Marque Community', 'La Marque, Texas', ''],
    ['Dickinson Neighbors', 'Dickinson, Texas', ''],
    ['League City Community', 'League City, Texas', ''],
    ['Galveston County Community', 'Galveston County, Texas', ''],
  ],
  sabi: [
    ["What's Up Jarrell TX", 'Jarrell, Texas', ''],
    ['Georgetown TX Community', 'Georgetown, Texas', ''],
    ['Jarrell Community Board', 'Jarrell, Texas', ''],
    ['Leander Community Board', 'Leander, Texas', ''],
    ['North Austin Community', 'Austin, Texas', ''],
    ['Liberty Hill Neighbors', 'Liberty Hill, Texas', ''],
  ],
  elect: [
    ['Pasadena TX Seniors & Families', 'Pasadena, Texas', ''],
    ['Houston Caregivers Community', 'Houston, Texas', ''],
    ['Deer Park / La Porte Neighbors', 'Deer Park, Texas', ''],
    ['Clear Lake Seniors Community', 'Clear Lake, Texas', ''],
    ['Baytown Community Board', 'Baytown, Texas', ''],
    ['Pearland Families', 'Pearland, Texas', ''],
  ],
};

/* ---------------- lead text parser (shared by seed + bulk paste) ---------------- */
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function parseDatePrefix(s) {
  const m = s.match(/^(?:About\s+)?([A-Z][a-z]{2})[a-z]*\s+(\d{1,2})(?:,\s*(\d{4}))?\s*:\s*/i);
  if (!m) return { date: '', rest: s };
  const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
  if (mon === undefined) return { date: '', rest: s };
  const year = m[3] ? parseInt(m[3], 10) : 2026;
  const iso = `${year}-${String(mon + 1).padStart(2, '0')}-${String(parseInt(m[2], 10)).padStart(2, '0')}`;
  return { date: iso, rest: s.slice(m[0].length) };
}

function extractContact(text) {
  let contact = '';
  let clean = text;
  const phone = clean.match(/(\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4})/);
  if (phone) { contact = phone[1]; clean = clean.replace(phone[1], '').replace(/\s{2,}/g, ' ').trim(); }
  const email = clean.match(/[\w.+-]+@[\w-]+\.[\w.]+/);
  if (email) { contact = contact ? contact + ' · ' + email[0] : email[0]; clean = clean.replace(email[0], '').replace(/\s{2,}/g, ' ').trim(); }
  return { summary: clean, contact };
}

/* Display type for the card's corner badge, derived from the lead text:
   a buy with no rent/lease mention reads as a buyer, a new-home ask reads
   as new home, everything else on these boards is a renter. */
function deriveType(text) {
  const t = String(text || '');
  if (/\b(new home|new build|new construction)\b/i.test(t)) return 'new_home';
  const buy = /\b(buy|buying|buyer|purchase|investor)\b/i.test(t);
  const rent = /\b(rent|rental|renting|lease)\b/i.test(t);
  if (buy && !rent) return 'buying';
  return 'rental';
}

function parseBlock(block, defaultArea, defaultSource) {
  const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  let link = '', profile = '';
  const textLines = [];
  for (const line of lines) {
    if (/^Post:/i.test(line)) { link = line.replace(/^Post:\s*/i, '').trim(); continue; }
    if (/^Profile:/i.test(line)) { profile = line.replace(/^Profile:\s*/i, '').trim(); continue; }
    if (/^#{1,6}\s/.test(line) || /^Nothing/i.test(line) || /^None/i.test(line)) continue;
    textLines.push(line);
  }
  if (!link) {
    const url = block.match(/https?:\/\/[^\s)]+/);
    if (url) link = url[0];
  }
  let text = textLines.join(' ');
  if (!text) return null;
  const { date, rest } = parseDatePrefix(text);
  text = rest;
  let name = '', summary = text;
  const comma = text.indexOf(',');
  if (comma > 0 && comma < 60) { name = text.slice(0, comma).trim(); summary = text.slice(comma + 1).trim(); }
  const pri = /\b(asap|urgent|right away|needs it now|immediately)\b/i.test(summary) ? 'high' : 'normal';
  const ex = extractContact(summary);
  return {
    name: name || 'Unknown', summary: ex.summary, contact: ex.contact, link, profile_link: profile,
    area: defaultArea || '', source: defaultSource || '', post_date: date, priority: pri,
    type: deriveType(text),
  };
}

function parseLeadList(text, defaultArea, defaultSource) {
  const blocks = text.split(/\n\s*\n|\n-{3,}\n/).map(b => b.trim()).filter(Boolean);
  const out = [];
  for (const b of blocks) {
    if (/^#/.test(b) && !/\n/.test(b)) continue;
    const lead = parseBlock(b, defaultArea, defaultSource);
    if (lead) out.push(lead);
  }
  return out;
}

/* ---------------- seed ---------------- */
function seed() {
  const n = db.prepare('SELECT COUNT(*) c FROM boards').get().c;
  if (n > 0) return;
  db.exec('BEGIN');
  try { seedInner(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function seedInner() {
  const insBoard = db.prepare('INSERT INTO boards (slug,name,tagline) VALUES (?,?,?)');
  const insSet = db.prepare('INSERT INTO settings (board_slug,admin_code,grab_window_minutes,welcome_note,general_invite_code,base_url) VALUES (?,?,?,?,?,?)');
  const insGroup = db.prepare("INSERT INTO groups_tbl (board_slug,name,area,note,status) VALUES (?,?,?,?,'not_joined')");
  for (const b of BOARDS) {
    insBoard.run(b.slug, b.name, b.tagline);
    insSet.run(b.slug, CONFIG.adminCode, 30, '', genCode(6), DEFAULT_BASE_URL);
    for (const g of STARTER_GROUPS[b.slug] || []) insGroup.run(b.slug, g[0], g[1], g[2]);
  }
  // Sovy: the 108 real leads from the import files, into staging.
  const dir = path.join(ROOT, '..', 'lead-board-imports');
  const fileAreas = {
    'pecos-grok-scrape-2026-12-27.md': ['Pecos, Texas', 'Facebook group (Grok scrape)'],
    'texas-grab-west-texas.md': ['Pecos, Texas', 'Facebook group'],
    'texas-grab-central-texas.md': ['Central Texas', 'Facebook group'],
    'texas-grab-san-antonio.md': ['San Antonio, Texas', 'Facebook group'],
    'texas-grab-dfw.md': ['DFW, Texas', 'Facebook group'],
    'texas-grab-houston.md': ['Houston, Texas', 'Facebook group'],
    'texas-grab-marketplace.md': ['', 'Facebook Marketplace'],
    'texas-grab-looking-for-realtor.md': ['', 'Facebook group'],
  };
  const insLead = db.prepare(`INSERT INTO leads (board_slug,name,summary,contact,link,profile_link,area,source,post_date,priority,type,placement,created_at)
    VALUES ('sovy',?,?,?,?,?,?,?,?,?,?,'staging',?)`);
  let count = 0;
  for (const [file, [area, source]] of Object.entries(fileAreas)) {
    const fp = path.join(dir, file);
    if (!fs.existsSync(fp)) continue;
    const raw = fs.readFileSync(fp, 'utf8');
    // Region headings (## Pecos / West Texas) override the file default area.
    const sections = raw.split(/\n(?=#{1,6}\s)/);
    for (const sec of sections) {
      let secArea = area;
      const head = sec.match(/^#{1,6}\s+(.+)/);
      if (head && /:/.test(head[1]) === false && sec !== raw) {
        const h = head[1].replace(/:.*$/, '').trim();
        if (/Texas|Pecos|Houston|Antonio|DFW|Dallas|Fort Worth/i.test(h)) secArea = h.includes('Texas') || h.includes('Pecos') ? h : h + ', Texas';
      }
      const body = sec.replace(/^#{1,6}.*$/gm, '').replace(/^#.*$/gm, '');
      for (const lead of parseLeadList(body, secArea, source)) {
        insLead.run(lead.name, lead.summary, lead.contact, lead.link, lead.profile_link,
          lead.area, lead.source, lead.post_date, lead.priority, lead.type, new Date().toISOString());
        count++;
      }
    }
  }
  console.log(`Seeded Sovy staging with ${count} leads.`);
}

function genCode(len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
}

/* ---------------- helpers ---------------- */
const PAUSED_MSG = 'Your account is paused. Please call the administrator at 254-444-6935.';
function boardSettings(slug) { return db.prepare('SELECT * FROM settings WHERE board_slug=?').get(slug); }
function boardInfo(slug) { return db.prepare('SELECT * FROM boards WHERE slug=?').get(slug); }

function inviteLink(slug, code) {
  const s = boardSettings(slug);
  const base = (s.base_url || DEFAULT_BASE_URL).replace(/\/+$/, '');
  return `${base}/b/${slug}?code=${encodeURIComponent(code)}`;
}
function inviteMessage(slug, name, code) {
  const b = boardInfo(slug);
  return `Hi ${name}, José added you to the ${b.name}.\n${inviteLink(slug, code)}\nYour code: ${code}\nJust type your name to get in.`;
}

/* ---------------- live grab runs ----------------
   A grab run is opened by the Fresh grab / grab-start action, updated by the
   assistant while it sweeps (grab-progress), and closed by grab-finish.
   Leads that land in staging during the run window (created_at between the
   run's start and, once done, its finish) are the run's live feed. */
const GRAB_STALE_MS = 3 * 60 * 60 * 1000;
function runRow(slug, status) {
  if (status) return db.prepare('SELECT * FROM grab_runs WHERE board_slug=? AND status=? ORDER BY id DESC LIMIT 1').get(slug, status) || null;
  return db.prepare('SELECT * FROM grab_runs WHERE board_slug=? ORDER BY id DESC LIMIT 1').get(slug) || null;
}
function grabRunInfo(slug) {
  const run = runRow(slug, 'running') || runRow(slug);
  if (!run) return { run: null, stale: false, total: 0, byArea: [], feed: [] };
  const end = run.status === 'done' && run.finished_at ? run.finished_at : '9999-12-31T23:59:59.999Z';
  const rows = db.prepare('SELECT * FROM leads WHERE board_slug=? AND created_at>=? AND created_at<=? ORDER BY created_at DESC, id DESC LIMIT 100')
    .all(slug, run.started_at, end);
  const counts = {};
  for (const r of rows) { const a = r.area || 'Area not listed'; counts[a] = (counts[a] || 0) + 1; }
  const byArea = Object.keys(counts).sort().map(area => ({ area, count: counts[area] }));
  const viewer = { memberId: null, isAdmin: false };
  const step = run.step != null ? +run.step : null;
  const steps = run.steps != null ? +run.steps : null;
  const percent = (step != null && steps && steps > 0)
    ? Math.max(0, Math.min(100, Math.round(step / steps * 100))) : null;
  return {
    run: { id: run.id, status: run.status, started_at: run.started_at, finished_at: run.finished_at,
           status_line: run.status_line || '', area: run.area || '', step, steps, percent },
    stale: run.status === 'running' && (Date.now() - new Date(run.started_at).getTime() > GRAB_STALE_MS),
    total: rows.length, byArea,
    feed: rows.map(r => publicLead(r, viewer)),
  };
}
function startGrabRun(slug) {
  const now = new Date().toISOString();
  // A fresh grab closes out any run still marked running, then opens a new one.
  db.prepare("UPDATE grab_runs SET status='done', finished_at=? WHERE board_slug=? AND status='running'").run(now, slug);
  const info = db.prepare("INSERT INTO grab_runs (board_slug,status,started_at,status_line,area) VALUES (?,'running',?,'Waiting for the sweep to start','')").run(slug, now);
  return db.prepare('SELECT * FROM grab_runs WHERE id=?').get(info.lastInsertRowid);
}

function getSession(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/lb_session=([a-f0-9]{48})/);
  if (!m) return null;
  return db.prepare('SELECT * FROM sessions WHERE token=?').get(m[1]) || null;
}
function newSession(res, slug, memberId, isAdmin) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token,board_slug,member_id,is_admin,created_at) VALUES (?,?,?,?,?)')
    .run(token, slug, memberId, isAdmin ? 1 : 0, Date.now());
  res.setHeader('Set-Cookie', `lb_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
}
function clearSession(req, res) {
  const s = getSession(req);
  if (s) db.prepare('DELETE FROM sessions WHERE token=?').run(s.token);
  res.setHeader('Set-Cookie', 'lb_session=; Path=/; Max-Age=0');
}
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(body);
}
function readBody(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}
function expireOffers(slug) {
  db.prepare(`UPDATE leads SET offered_to=NULL, offer_expires_at=NULL
    WHERE board_slug=? AND placement='live' AND claimed_by IS NULL
    AND offer_expires_at IS NOT NULL AND offer_expires_at < ?`).run(slug, Date.now());
}
function offerNext(slug, leadId) {
  const members = db.prepare('SELECT id FROM members WHERE board_slug=? AND COALESCE(blocked,0)=0 AND COALESCE(paused,0)=0 ORDER BY joined_at, id').all(slug);
  if (!members.length) return;
  const s = boardSettings(slug);
  const idx = ((s.rr_cursor % members.length) + members.length) % members.length;
  const target = members[idx].id;
  db.prepare('UPDATE settings SET rr_cursor=? WHERE board_slug=?').run(s.rr_cursor + 1, slug);
  db.prepare('UPDATE leads SET offered_to=?, offer_expires_at=? WHERE id=?')
    .run(target, Date.now() + s.grab_window_minutes * 60000, leadId);
}
function publicLead(row, viewer) {
  const isClaimer = viewer.memberId && row.claimed_by === viewer.memberId;
  const out = {
    id: row.id, name: row.name, summary: row.summary, link: row.link, area: row.area,
    source: row.source, post_date: row.post_date, priority: row.priority,
    type: row.type || deriveType((row.name || '') + ' ' + (row.summary || '')),
    created_at: row.created_at,
    placement: row.placement, status: row.status, followed_up: !!row.followed_up,
    claimed_by: row.claimed_by, offered_to: row.offered_to, offer_expires_at: row.offer_expires_at,
  };
  if (viewer.isAdmin || isClaimer) { out.contact = row.contact; out.profile_link = row.profile_link; }
  return out;
}
function boardState(req, slug) {
  expireOffers(slug);
  const sess = getSession(req);
  const viewer = { memberId: null, isAdmin: false, name: '' };
  let notice = '';
  if (sess && sess.board_slug === slug) {
    viewer.isAdmin = !!sess.is_admin;
    if (sess.member_id) {
      const mem = db.prepare('SELECT * FROM members WHERE id=?').get(sess.member_id);
      if (mem && !mem.blocked && !mem.paused) { viewer.memberId = mem.id; viewer.name = mem.name; }
      else if (mem && mem.paused && !mem.blocked) notice = PAUSED_MSG; // session cut by a pause: show why
    }
  }
  const s = boardSettings(slug);
  const state = {
    board: boardInfo(slug), viewer, notice,
    welcome_note: s.welcome_note, grab_window_minutes: s.grab_window_minutes,
    leads: [], staging: [], members: [], groups: [], invites: [], settings: null, grab: null,
  };
  state.groups = db.prepare('SELECT * FROM groups_tbl WHERE board_slug=? ORDER BY id').all(slug);
  if (viewer.memberId || viewer.isAdmin) {
    const rows = db.prepare("SELECT * FROM leads WHERE board_slug=? AND placement='live' ORDER BY post_date DESC, id DESC").all(slug);
    state.leads = rows.map(r => publicLead(r, viewer));
    const mine = state.leads.filter(l => l.claimed_by === viewer.memberId).map(l => l.id);
    state.notes = {};
    for (const id of mine) state.notes[id] = db.prepare('SELECT * FROM notes WHERE lead_id=? ORDER BY id').all(id);
    if (viewer.isAdmin) for (const l of state.leads) if (!state.notes[l.id]) state.notes[l.id] = db.prepare('SELECT * FROM notes WHERE lead_id=? ORDER BY id').all(l.id);
  }
  if (viewer.isAdmin) {
    const rows = db.prepare("SELECT * FROM leads WHERE board_slug=? AND placement='staging' ORDER BY post_date DESC, id DESC").all(slug);
    state.staging = rows.map(r => publicLead(r, viewer));
    state.members = db.prepare('SELECT * FROM members WHERE board_slug=? ORDER BY joined_at, id').all(slug);
    state.invites = db.prepare('SELECT i.*, m.name AS used_by_name FROM invites i LEFT JOIN members m ON m.id=i.used_by WHERE i.board_slug=? ORDER BY i.id DESC').all(slug);
    state.settings = { admin_code: s.admin_code, grab_window_minutes: s.grab_window_minutes, welcome_note: s.welcome_note, general_invite_code: s.general_invite_code, base_url: s.base_url || DEFAULT_BASE_URL };
    state.grab = grabRunInfo(slug);
  }
  return state;
}

/* ---------------- API ---------------- */
async function api(req, res, slug, action) {
  const sess = getSession(req);
  const isAdmin = !!(sess && sess.board_slug === slug && sess.is_admin);
  let memberId = sess && sess.board_slug === slug ? sess.member_id : null;
  let memberPaused = false;
  if (memberId) {
    const mrow = db.prepare('SELECT blocked, paused FROM members WHERE id=?').get(memberId);
    if (!mrow || mrow.blocked || mrow.paused) { memberPaused = !!(mrow && mrow.paused && !mrow.blocked); memberId = null; } // blocked or paused members lose access at once
  }
  const body = req.method === 'POST' ? await readBody(req) : {};
  const needAdmin = () => { if (!isAdmin) { sendJson(res, 403, { error: 'Admin only' }); return true; } return false; };
  const needMember = () => { if (!memberId && !isAdmin) { sendJson(res, 403, { error: memberPaused ? PAUSED_MSG : 'Join first' }); return true; } return false; };

  switch (action) {
    case 'state': return sendJson(res, 200, boardState(req, slug));

    case 'join': {
      const name = String(body.name || '').trim();
      const code = String(body.code || '').trim().toUpperCase();
      if (!name) return sendJson(res, 400, { error: 'Type your name and your invite code.' });
      const s = boardSettings(slug);
      // Name-only sign-in: an existing member gets straight back into their
      // own account with just their name, no code needed. New names still
      // need a valid invite code (handled by the code path below).
      if (!code) {
        const existing = db.prepare('SELECT * FROM members WHERE board_slug=? AND lower(name)=lower(?)').get(slug, name);
        if (!existing) return sendJson(res, 403, { error: 'That code is not on the list. Check the code in your invite message.' });
        if (existing.blocked) return sendJson(res, 403, { error: 'This invite has been blocked. Talk to José if you think this is a mistake.' });
        if (existing.paused) return sendJson(res, 403, { error: PAUSED_MSG });
        newSession(res, slug, existing.id, false);
        return sendJson(res, 200, { ok: true, member: { id: existing.id, name: existing.name } });
      }
      let invite = db.prepare('SELECT * FROM invites WHERE board_slug=? AND code=?').get(slug, code);
      const isGeneral = code === (s.general_invite_code || '').toUpperCase();
      if (!invite && !isGeneral) return sendJson(res, 403, { error: 'That code is not on the list. Check the code in your invite message.' });
      let member = null;
      if (invite && invite.used_by) member = db.prepare('SELECT * FROM members WHERE id=?').get(invite.used_by);
      if (!member) member = db.prepare('SELECT * FROM members WHERE board_slug=? AND lower(name)=lower(?)').get(slug, name);
      if (member && member.blocked) return sendJson(res, 403, { error: 'This invite has been blocked. Talk to José if you think this is a mistake.' });
      if (member && member.paused) return sendJson(res, 403, { error: PAUSED_MSG });
      if (!member) {
        const info = db.prepare('INSERT INTO members (board_slug,name,joined_at,invite_id) VALUES (?,?,?,?)')
          .run(slug, name, new Date().toISOString(), invite ? invite.id : null);
        member = db.prepare('SELECT * FROM members WHERE id=?').get(info.lastInsertRowid);
        if (invite) db.prepare('UPDATE invites SET used_by=? WHERE id=?').run(member.id, invite.id);
      }
      newSession(res, slug, member.id, false);
      return sendJson(res, 200, { ok: true, member: { id: member.id, name: member.name } });
    }

    case 'admin-login': {
      const s = boardSettings(slug);
      if (String(body.code || '') !== s.admin_code) return sendJson(res, 403, { error: 'Wrong admin code.' });
      newSession(res, slug, null, true);
      return sendJson(res, 200, { ok: true });
    }

    case 'logout': clearSession(req, res); return sendJson(res, 200, { ok: true });

    case 'add-lead': {
      if (needAdmin()) return;
      const leads = parseLeadList(String(body.text || ''), body.area || '', body.source || '');
      if (!leads.length) return sendJson(res, 400, { error: 'Could not read that lead.' });
      const ins = db.prepare(`INSERT INTO leads (board_slug,name,summary,contact,link,profile_link,area,source,post_date,priority,type,placement,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'staging',?)`);
      for (const l of leads) ins.run(slug, l.name, l.summary, l.contact, l.link, l.profile_link, l.area, l.source, l.post_date, l.priority, l.type, new Date().toISOString());
      return sendJson(res, 200, { ok: true, added: leads.length });
    }

    case 'assign': {
      if (needAdmin()) return;
      const lead = db.prepare('SELECT * FROM leads WHERE id=? AND board_slug=?').get(body.id, slug);
      if (!lead) return sendJson(res, 404, { error: 'Lead not found' });
      db.prepare("UPDATE leads SET placement='live' WHERE id=?").run(lead.id);
      offerNext(slug, lead.id);
      return sendJson(res, 200, { ok: true });
    }

    case 'delete-lead': {
      if (needAdmin()) return;
      db.prepare('DELETE FROM leads WHERE id=? AND board_slug=?').run(body.id, slug);
      db.prepare('DELETE FROM notes WHERE lead_id=?').run(body.id);
      return sendJson(res, 200, { ok: true });
    }

    case 'clear-leads': {
      if (needAdmin()) return;
      db.prepare('DELETE FROM leads WHERE board_slug=?').run(slug);
      return sendJson(res, 200, { ok: true });
    }

    case 'claim': {
      if (needMember()) return;
      expireOffers(slug);
      const lead = db.prepare('SELECT * FROM leads WHERE id=? AND board_slug=?').get(body.id, slug);
      if (!lead || lead.placement !== 'live') return sendJson(res, 404, { error: 'Lead not found' });
      if (lead.claimed_by) return sendJson(res, 409, { error: 'Someone already grabbed this one.' });
      if (lead.offered_to && lead.offered_to !== memberId && !isAdmin) return sendJson(res, 409, { error: 'This one is being offered to someone else first. If they pass, it opens to everyone.' });
      if (isAdmin && !memberId) return sendJson(res, 400, { error: 'Admins do not claim leads.' });
      db.prepare('UPDATE leads SET claimed_by=?, offered_to=NULL, offer_expires_at=NULL WHERE id=?').run(memberId, lead.id);
      return sendJson(res, 200, { ok: true });
    }

    case 'set-status': {
      const lead = db.prepare('SELECT * FROM leads WHERE id=? AND board_slug=?').get(body.id, slug);
      if (!lead) return sendJson(res, 404, { error: 'Lead not found' });
      if (!isAdmin && lead.claimed_by !== memberId) return sendJson(res, 403, { error: 'Only the person who grabbed this lead can update it.' });
      if (!['new', 'contacted', 'working', 'closed'].includes(body.status)) return sendJson(res, 400, { error: 'Bad status' });
      db.prepare('UPDATE leads SET status=? WHERE id=?').run(body.status, lead.id);
      return sendJson(res, 200, { ok: true });
    }

    case 'set-followup': {
      const lead = db.prepare('SELECT * FROM leads WHERE id=? AND board_slug=?').get(body.id, slug);
      if (!lead) return sendJson(res, 404, { error: 'Lead not found' });
      if (!isAdmin && lead.claimed_by !== memberId) return sendJson(res, 403, { error: 'Only the person who grabbed this lead can update it.' });
      db.prepare('UPDATE leads SET followed_up=? WHERE id=?').run(body.followed_up ? 1 : 0, lead.id);
      return sendJson(res, 200, { ok: true });
    }

    case 'add-note': {
      const lead = db.prepare('SELECT * FROM leads WHERE id=? AND board_slug=?').get(body.id, slug);
      if (!lead) return sendJson(res, 404, { error: 'Lead not found' });
      if (!isAdmin && lead.claimed_by !== memberId) return sendJson(res, 403, { error: 'Only the person who grabbed this lead can add notes.' });
      const author = isAdmin ? 'José (admin)' : (db.prepare('SELECT name FROM members WHERE id=?').get(memberId) || {}).name || 'Member';
      db.prepare('INSERT INTO notes (lead_id,author_name,text,created_at) VALUES (?,?,?,?)')
        .run(lead.id, author, String(body.text || '').slice(0, 2000), new Date().toISOString());
      return sendJson(res, 200, { ok: true });
    }

    case 'create-invite': {
      if (needAdmin()) return;
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Type the person\u2019s name first.' });
      let code = genCode(6);
      while (db.prepare('SELECT 1 FROM invites WHERE code=?').get(code)) code = genCode(6);
      db.prepare('INSERT INTO invites (board_slug,name,code,created_at) VALUES (?,?,?,?)')
        .run(slug, name, code, new Date().toISOString());
      return sendJson(res, 200, { ok: true, code, link: inviteLink(slug, code), message: inviteMessage(slug, name, code) });
    }

    case 'block-member': {
      if (needAdmin()) return;
      db.prepare('UPDATE members SET blocked=1 WHERE id=? AND board_slug=?').run(body.id, slug);
      db.prepare('DELETE FROM sessions WHERE member_id=? AND board_slug=?').run(body.id, slug);
      return sendJson(res, 200, { ok: true });
    }

    case 'unblock-member': {
      if (needAdmin()) return;
      db.prepare('UPDATE members SET blocked=0 WHERE id=? AND board_slug=?').run(body.id, slug);
      return sendJson(res, 200, { ok: true });
    }

    case 'pause-member': {
      if (needAdmin()) return;
      // Freezes the account only: record, join date and claimed leads stay as they are.
      // The session row stays on file but is dead while paused: every request re-checks
      // the paused flag, and the member is shown the paused notice instead of the board.
      db.prepare('UPDATE members SET paused=1 WHERE id=? AND board_slug=?').run(body.id, slug);
      return sendJson(res, 200, { ok: true });
    }

    case 'unpause-member': {
      if (needAdmin()) return;
      db.prepare('UPDATE members SET paused=0 WHERE id=? AND board_slug=?').run(body.id, slug);
      return sendJson(res, 200, { ok: true });
    }

    case 'delete-member': {
      if (needAdmin()) return;
      const mem = db.prepare('SELECT * FROM members WHERE id=? AND board_slug=?').get(body.id, slug);
      if (!mem) return sendJson(res, 404, { error: 'Member not found' });
      // Claimed leads go back to the open pool; their notes and status stay with the lead.
      db.prepare('UPDATE leads SET claimed_by=NULL, offered_to=NULL, offer_expires_at=NULL WHERE claimed_by=? AND board_slug=?').run(mem.id, slug);
      db.prepare('UPDATE leads SET offered_to=NULL, offer_expires_at=NULL WHERE offered_to=? AND board_slug=?').run(mem.id, slug);
      db.prepare('DELETE FROM sessions WHERE member_id=? AND board_slug=?').run(mem.id, slug);
      // Their personal invite code dies with the account.
      db.prepare('DELETE FROM invites WHERE used_by=? AND board_slug=?').run(mem.id, slug);
      if (mem.invite_id) db.prepare('DELETE FROM invites WHERE id=? AND board_slug=?').run(mem.invite_id, slug);
      db.prepare('DELETE FROM members WHERE id=? AND board_slug=?').run(mem.id, slug);
      return sendJson(res, 200, { ok: true });
    }

    case 'add-group': {
      if (needAdmin()) return;
      db.prepare('INSERT INTO groups_tbl (board_slug,name,area,link,note) VALUES (?,?,?,?,?)')
        .run(slug, String(body.name || 'Group'), body.area || '', body.link || '', body.note || '');
      return sendJson(res, 200, { ok: true });
    }

    case 'set-group-status': {
      if (needAdmin()) return;
      if (!['joined', 'pending', 'not_joined'].includes(body.status)) return sendJson(res, 400, { error: 'Bad status' });
      db.prepare('UPDATE groups_tbl SET status=? WHERE id=? AND board_slug=?').run(body.status, body.id, slug);
      return sendJson(res, 200, { ok: true });
    }

    case 'delete-group': {
      if (needAdmin()) return;
      db.prepare('DELETE FROM groups_tbl WHERE id=? AND board_slug=?').run(body.id, slug);
      return sendJson(res, 200, { ok: true });
    }

    case 'save-settings': {
      if (needAdmin()) return;
      const s = boardSettings(slug);
      const win = Math.max(1, Math.min(1440, parseInt(body.grab_window_minutes, 10) || s.grab_window_minutes));
      const base = String(body.base_url || s.base_url || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL;
      db.prepare('UPDATE settings SET grab_window_minutes=?, welcome_note=?, base_url=? WHERE board_slug=?')
        .run(win, String(body.welcome_note || ''), base, slug);
      if (body.admin_code && String(body.admin_code).trim()) {
        db.prepare('UPDATE settings SET admin_code=? WHERE board_slug=?').run(String(body.admin_code).trim(), slug);
      }
      if (body.regen_general) {
        db.prepare('UPDATE settings SET general_invite_code=? WHERE board_slug=?').run(genCode(6), slug);
      }
      return sendJson(res, 200, { ok: true });
    }

    case 'grab-start': {
      if (needAdmin()) return;
      const run = startGrabRun(slug);
      return sendJson(res, 200, { ok: true, run });
    }

    case 'grab-progress': {
      if (needAdmin()) return;
      const run = runRow(slug, 'running');
      if (!run) return sendJson(res, 409, { error: 'No grab is running on this board.' });
      const area = body.area !== undefined ? String(body.area).slice(0, 120) : (run.area || '');
      const lineIn = body.status_line !== undefined ? body.status_line : body.line;
      const line = lineIn !== undefined ? String(lineIn).slice(0, 300) : (run.status_line || '');
      // Optional progress for the animated loading bar: step/steps, or percent
      // on its own (stored as step out of 100). Omitted fields keep prior values.
      let step = run.step != null ? +run.step : null;
      let steps = run.steps != null ? +run.steps : null;
      if (body.steps !== undefined && body.steps !== null && body.steps !== '') {
        const n = parseInt(body.steps, 10);
        if (!isNaN(n) && n > 0) steps = Math.min(10000, n);
      }
      if (body.step !== undefined && body.step !== null && body.step !== '') {
        const n = parseInt(body.step, 10);
        if (!isNaN(n)) step = Math.max(0, n);
      } else if (body.percent !== undefined && body.percent !== null && body.percent !== '') {
        const p = parseFloat(body.percent);
        if (!isNaN(p)) { steps = 100; step = Math.max(0, Math.min(100, Math.round(p))); }
      }
      if (step != null && steps != null && step > steps) step = steps;
      db.prepare('UPDATE grab_runs SET area=?, status_line=?, step=?, steps=? WHERE id=?').run(area, line, step, steps, run.id);
      return sendJson(res, 200, { ok: true });
    }

    case 'grab-finish': {
      if (needAdmin()) return;
      const run = runRow(slug, 'running');
      if (!run) return sendJson(res, 409, { error: 'No grab is running on this board.' });
      const line = body.status_line ? String(body.status_line).slice(0, 300) : (run.status_line || '');
      db.prepare("UPDATE grab_runs SET status='done', finished_at=?, status_line=? WHERE id=?")
        .run(new Date().toISOString(), line, run.id);
      return sendJson(res, 200, { ok: true });
    }

    case 'grab-state': {
      if (needAdmin()) return;
      return sendJson(res, 200, { ok: true, grab: grabRunInfo(slug) });
    }

    default: return sendJson(res, 404, { error: 'Unknown action' });
  }
}

/* ---------------- front end ---------------- */
const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lead Board</title>
<style>
  * { box-sizing: border-box; }
  body { margin:0; font-family: Georgia, 'Times New Roman', serif; background:#f7f1e5; color:#3a2e22; }
  .wrap { max-width: 760px; margin: 0 auto; padding: 16px 14px 60px; }
  header.top { text-align:center; padding: 22px 10px 6px; }
  header.top h1 { font-size: 30px; margin: 0 0 4px; color:#7a3f16; letter-spacing:.5px; }
  header.top .tag { font-style: italic; color:#8a6d4f; margin:0; }
  .card { background:#fffdf8; border:1px solid #e7d9c3; border-radius:20px; padding:16px; margin:14px 0;
          box-shadow: 0 3px 10px rgba(122,63,22,.08); }
  .card h3 { margin: 0 0 6px; font-size: 19px; color:#5d3410; }
  .muted { color:#8a6d4f; font-size: 14px; }
  .loc { display:inline-block; background:#f3e3c2; color:#7a3f16; border-radius:999px; padding:2px 10px;
         font-size:13px; font-weight:bold; margin-bottom:6px; }
  .pri { display:inline-block; background:#b3402a; color:#fff; border-radius:999px; padding:2px 9px; font-size:12px; margin-left:6px; }
  a.postlink { display:block; text-align:center; background:#7a3f16; color:#fff; text-decoration:none;
               padding:12px; border-radius:14px; margin-top:12px; font-size:16px; }
  .cardtop { display:flex; justify-content:space-between; align-items:flex-start; gap:10px; }
  .cardtop h3 { margin:0; flex:1; }
  .typebadge { background:#eef0dd; color:#5d3410; border-radius:8px; padding:3px 9px; font-size:12px;
               font-weight:bold; letter-spacing:.6px; text-transform:uppercase; white-space:nowrap; margin-top:2px; }
  .meta { margin:2px 0 8px; }
  a.btn-view { display:block; text-align:center; background:#ece7dd; color:#b3402a; text-decoration:none;
               padding:12px; border-radius:14px; margin-top:10px; font-size:16px; font-weight:bold; }
  .btn-wait { background:#efe3cd; color:#7a3f16; border-radius:12px; padding:12px; text-align:center;
              margin-top:10px; font-size:15px; }
  button { font-family: inherit; cursor:pointer; border:none; border-radius:12px; padding:10px 16px; font-size:15px; }
  .btn-main { background:#7a3f16; color:#fff; width:100%; padding:13px; font-size:17px; }
  .btn-grab { background:#b3402a; color:#fff; width:100%; padding:13px; font-size:17px; margin-top:10px; }
  .btn-soft { background:#f3e3c2; color:#7a3f16; }
  .btn-danger { background:#b3402a; color:#fff; }
  .btn-small { padding:6px 11px; font-size:13px; border-radius:9px; }
  input, textarea, select { font-family: inherit; width:100%; padding:11px; border:1px solid #d9c6a5;
    border-radius:12px; font-size:16px; background:#fff; margin:5px 0 10px; }
  label { font-size:14px; color:#5d3410; font-weight:bold; }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  .tabs { display:flex; gap:6px; flex-wrap:wrap; margin:14px 0 4px; }
  .tabs button { background:#efe3cd; color:#7a3f16; }
  .tabs button.on { background:#7a3f16; color:#fff; }
  .err { background:#fbe3dc; color:#8c2f1c; border-radius:12px; padding:10px 12px; margin:10px 0; display:none; }
  .okmsg { background:#e2f0e4; color:#256b3c; border-radius:12px; padding:10px 12px; margin:10px 0; display:none; }
  .count { font-weight:bold; color:#b3402a; }
  .bar { height:8px; background:#efe3cd; border-radius:99px; overflow:hidden; margin-top:8px; }
  .bar > div { height:100%; background:#d9903f; }
  .sect { margin: 22px 0 4px; font-size:21px; color:#7a3f16; border-bottom:2px solid #e7d9c3; padding-bottom:4px; }
  .blocked { opacity:.65; border-color:#b3402a !important; }
  .blockedtag { background:#b3402a; color:#fff; border-radius:999px; padding:2px 9px; font-size:12px; font-weight:bold; }
  .paused { opacity:.65; border-color:#d9903f !important; }
  .pausedtag { background:#d9903f; color:#fff; border-radius:999px; padding:2px 9px; font-size:12px; font-weight:bold; }
  .grabbanner { border-radius:16px; padding:18px 16px; margin:14px 0; text-align:center; }
  .grabbanner.run { background:#e2f0e4; border:1px solid #9dc7a5; color:#256b3c; }
  .grabbanner.done { background:#efe3cd; border:1px solid #e7d9c3; color:#7a3f16; }
  .grabbanner.idle { background:#fffdf8; border:1px dashed #d9c6a5; color:#8a6d4f; }
  .grabbanner .big { font-size:24px; font-weight:bold; letter-spacing:1px; }
  .pulse { display:inline-block; width:12px; height:12px; border-radius:50%; background:#2e9e4f; margin-right:9px;
           vertical-align:middle; animation:pl 1.2s ease-in-out infinite; }
  @keyframes pl { 0%,100% { opacity:1; transform:scale(1); } 50% { opacity:.35; transform:scale(.75); } }
  .grabbar { height:16px; background:rgba(37,107,60,.16); border-radius:99px; overflow:hidden; margin:14px auto 2px; max-width:520px; }
  .grabbar .fill { height:100%; background:#2e9e4f; border-radius:99px; transition:width .8s ease; position:relative; overflow:hidden; }
  .grabbar .fill::after, #grabstrip .fill::after { content:''; position:absolute; inset:0;
    background:repeating-linear-gradient(45deg, rgba(255,255,255,.30) 0 12px, rgba(255,255,255,0) 12px 24px);
    background-size:34px 100%; animation:grabstripes 1s linear infinite; }
  @keyframes grabstripes { from { background-position:0 0; } to { background-position:34px 0; } }
  .grabbar.indet .fill { width:38% !important; animation:grabindet 1.4s ease-in-out infinite; }
  @keyframes grabindet { 0% { margin-left:-38%; } 100% { margin-left:100%; } }
  .grabbar.donebar { background:#e7d9c3; }
  .grabbar.donebar .fill { transition:none; }
  .grabbar.donebar .fill::after { animation:none; background:none; }
  .grabpct { font-size:14px; margin:6px 0 0; }
  #grabstrip { position:fixed; top:0; left:0; right:0; height:7px; z-index:60; background:rgba(37,107,60,.16); display:none; }
  #grabstrip .fill { height:100%; background:#2e9e4f; transition:width .8s ease; position:relative; overflow:hidden; }
  #grabstrip.indet .fill { width:38% !important; animation:grabindet 1.4s ease-in-out infinite; }
  .chip { display:inline-block; background:#f3e3c2; color:#7a3f16; border-radius:999px; padding:3px 11px;
          font-size:13px; font-weight:bold; margin:2px 3px 2px 0; }
  .feeditem { display:flex; gap:8px; align-items:baseline; flex-wrap:wrap; padding:9px 2px; border-bottom:1px dashed #e7d9c3; font-size:15px; }
  .feeditem:last-child { border-bottom:none; }
  .feeditem .tm { margin-left:auto; color:#8a6d4f; font-size:13px; white-space:nowrap; }
  .note { border-top:1px dashed #e7d9c3; padding:7px 0 2px; font-size:14px; }
  .check { font-size:15px; }
  .hidden { display:none; }
  .center { text-align:center; }
  code.code { font-size:22px; letter-spacing:2px; background:#f3e3c2; padding:4px 12px; border-radius:10px; }
</style></head>
<body><div class="wrap" id="app"><p class="center muted">Loading the board…</p></div>
<script>
const slug = location.pathname.split('/')[2];
const qs = new URLSearchParams(location.search);
let S = null;
let grabPollOn = false;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(action, body) {
  const r = await fetch('/api/b/' + slug + '/' + action, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}
async function load() {
  const r = await fetch('/api/b/' + slug + '/state', { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' });
  S = await r.json();
  render();
}
function fmtDate(d) { return d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' }) : ''; }
function fmtAdded(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month:'short', day:'numeric' }) + ' · ' +
         d.toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit' });
}
const TYPE_LABELS = { rental: 'RENTAL', buying: 'BUYING', new_home: 'NEW HOME' };
function typeLabel(l) { return l.type ? (TYPE_LABELS[l.type] || String(l.type).toUpperCase().replace(/_/g, ' ')) : ''; }
function metaLine(l) {
  let m = '';
  if (l.post_date) m = 'Posted ' + fmtDate(l.post_date) + (l.source ? ' on ' + esc(l.source) : '');
  if (l.created_at) m += (m ? ' · ' : '') + 'Added ' + fmtAdded(l.created_at);
  return m;
}
function cardHead(l) {
  const tl = typeLabel(l);
  let h = '<div class="cardtop"><h3>' + esc(l.name) + '</h3>' + (tl ? '<span class="typebadge">' + esc(tl) + '</span>' : '') + '</div>';
  h += '<span class="loc">📍 ' + esc(l.area || 'Area not listed') + '</span>';
  if (l.priority === 'high') h += '<span class="pri">Priority</span>';
  const m = metaLine(l);
  if (m) h += '<p class="muted meta">' + m + '</p>';
  h += '<p>' + esc(l.summary) + '</p>';
  return h;
}
function memberName(id) { const m = (S.members || []).find(x => x.id === id); return m ? m.name : ''; }

function render() {
  const app = $('app');
  if (!S.viewer.memberId && !S.viewer.isAdmin) { app.innerHTML = loginHtml(); wireLogin(); return; }
  app.innerHTML = boardHtml();
  wireBoard();
}
function loginHtml() {
  const prefill = esc(qs.get('code') || '');
  return '<header class="top"><h1>' + esc(S.board.name) + '</h1><p class="tag">' + esc(S.board.tagline) + '</p></header>' +
  (S.notice ? '<div class="card" style="border-color:#b3402a;background:#fbe3dc"><p style="margin:0;font-weight:bold;color:#8c2f1c">' + esc(S.notice) + '</p></div>' : '') +
  (S.welcome_note ? '<div class="card"><p>' + esc(S.welcome_note) + '</p></div>' : '') +
  '<div class="card"><h3>Join the board</h3>' +
  '<p class="muted">New here? Type your name and the invite code from your invite message.</p>' +
  '<p class="muted">Already have an account? Just type your name and tap Sign in, no code needed.</p>' +
  '<div class="err" id="err"></div>' +
  '<label>Your name</label><input id="jname" autocomplete="name" placeholder="Your name">' +
  '<label>Invite code (new members)</label><input id="jcode" value="' + prefill + '" placeholder="Invite code" style="text-transform:uppercase">' +
  '<button class="btn-main" id="joinbtn">Sign in</button>' +
  '<p class="center muted" style="margin-top:14px">Running this board? <a href="#" id="adminlink">Back office sign in</a></p>' +
  '<div id="adminbox" class="hidden"><label>Admin code</label><input id="acode" type="password" placeholder="Admin code">' +
  '<button class="btn-soft" id="adminbtn" style="width:100%">Open back office</button></div></div>';
}
function wireLogin() {
  $('joinbtn').onclick = async () => {
    try { await api('join', { name: $('jname').value, code: $('jcode').value }); await load(); }
    catch (e) { const er = $('err'); er.textContent = e.message; er.style.display = 'block'; }
  };
  $('adminlink').onclick = e => { e.preventDefault(); $('adminbox').classList.toggle('hidden'); };
  $('adminbtn').onclick = async () => {
    try { await api('admin-login', { code: $('acode').value }); await load(); }
    catch (e) { const er = $('err'); er.textContent = e.message; er.style.display = 'block'; }
  };
}
function leadCard(l, mine) {
  let h = '<div class="card">' + cardHead(l);
  if (l.contact) h += '<p><strong>Contact:</strong> ' + esc(l.contact) + '</p>';
  if (!l.claimed_by && !mine) {
    if (l.offered_to && S.viewer.memberId && l.offered_to !== S.viewer.memberId) {
      h += '<div class="btn-wait">Offered to ' + esc(memberName(l.offered_to) || 'another member') + ' first · <span class="count" data-exp="' + l.offer_expires_at + '"></span></div>';
    } else if (l.offered_to === S.viewer.memberId && l.offer_expires_at) {
      h += '<p style="margin-bottom:0"><strong>Your turn first.</strong> <span class="count" data-exp="' + l.offer_expires_at + '"></span></p><div class="bar"><div data-bar="' + l.offer_expires_at + '"></div></div>';
    }
    if (!S.viewer.isAdmin) h += '<button class="btn-grab" data-grab="' + l.id + '">Grab this lead</button>';
  }
  if (l.claimed_by) {
    h += '<p class="muted">Grabbed by ' + (mine ? 'you' : esc(memberName(l.claimed_by) || 'a member')) + '</p>';
  }
  if (l.link) h += '<a class="btn-view" href="' + esc(l.link) + '" target="_blank" rel="noopener">🔗 View the lead</a>';
  h += '</div>';
  return h;
}
function myLeadCard(l) {
  let h = leadCard(l, true);
  h = h.slice(0, -6);
  h += '<div class="row" style="margin-top:10px"><label class="check"><input type="checkbox" data-fu="' + l.id + '"' + (l.followed_up ? ' checked' : '') + ' style="width:auto"> Followed up</label>' +
    '<span class="muted">' + (l.followed_up ? '✓ followed up' : 'Not followed up yet') + '</span></div>' +
    '<label>Status</label><select data-status="' + l.id + '">' +
    ['new','contacted','working','closed'].map(s => '<option value="' + s + '"' + (l.status === s ? ' selected' : '') + '>' + s[0].toUpperCase() + s.slice(1) + '</option>').join('') + '</select>';
  const notes = (S.notes && S.notes[l.id]) || [];
  for (const n of notes) h += '<div class="note"><strong>' + esc(n.author_name) + ':</strong> ' + esc(n.text) + '<br><span class="muted">' + new Date(n.created_at).toLocaleString() + '</span></div>';
  h += '<div class="row"><input id="note-' + l.id + '" placeholder="Add a follow-up note"><button class="btn-soft btn-small" data-note="' + l.id + '">Add note</button></div>';
  if (S.viewer.isAdmin) h += '<div class="row" style="margin-top:8px"><button class="btn-danger btn-small" data-del="' + l.id + '">Delete lead</button></div>';
  h += '</div>';
  return h;
}
function boardHtml() {
  const v = S.viewer;
  let h = (v.isAdmin ? grabStripHtml() : '') + '<header class="top"><h1>' + esc(S.board.name) + '</h1><p class="tag">' + esc(S.board.tagline) + '</p>' +
    '<p class="muted">' + (v.isAdmin ? 'Back office · José' : 'Signed in as ' + esc(v.name)) +
    ' · <a href="#" id="logout">Sign out</a></p></header>';
  if (v.isAdmin) {
    h += '<div class="tabs" id="tabs">' +
      [['board','Board'],['staging','Staging'],['livegrab','Live Grab'],['invites','Invites'],['members','Members'],['groups','Groups'],['settings','Settings']]
        .map(([t, label]) => '<button data-tab="' + t + '"' + (t === 'board' ? ' class="on"' : '') + '>' + label + (t === 'staging' && S.staging.length ? ' (' + S.staging.length + ')' : '') + '</button>').join('') + '</div>' +
      '<div id="tabbody"></div>';
  }
  h += '<div id="boardbody">' + frontHtml() + '</div>';
  return h;
}
function frontHtml() {
  let h = '';
  const mine = S.leads.filter(l => l.claimed_by === S.viewer.memberId);
  if (S.viewer.memberId) {
    h += '<h2 class="sect">Your leads (' + mine.length + ')</h2>';
    h += mine.length ? mine.map(myLeadCard).join('') : '<p class="muted">Nothing grabbed yet. Grab a lead below and it lands here.</p>';
  }
  if (S.viewer.isAdmin) {
    const all = S.leads.filter(l => l.claimed_by);
    h += '<h2 class="sect">Grabbed leads (' + all.length + ')</h2>' + (all.length ? all.map(l => myLeadCard(l)).join('') : '<p class="muted">None grabbed yet.</p>');
  }
  const open = S.leads.filter(l => !l.claimed_by);
  h += '<h2 class="sect">Pick a lead (' + open.length + ')</h2>';
  const byArea = {};
  for (const l of open) { const a = l.area || 'Area not listed'; (byArea[a] = byArea[a] || []).push(l); }
  const areas = Object.keys(byArea).sort((a, b) => (a === 'Area not listed') - (b === 'Area not listed') || a.localeCompare(b));
  if (!open.length) h += '<p class="muted">No leads waiting right now. Check back soon.</p>';
  for (const a of areas) {
    h += '<h3 style="color:#7a3f16;margin:16px 0 2px">📍 ' + esc(a) + ' (' + byArea[a].length + ')</h3>' + byArea[a].map(l => leadCard(l, false)).join('');
  }
  return h;
}
function fmtDuration(ms) {
  if (ms == null || isNaN(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + ' sec';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' min ' + (s % 60) + ' sec';
  return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
}
function grabPct(run) {
  if (!run || run.step == null || !run.steps) return null;
  return Math.max(0, Math.min(100, Math.round(run.step / run.steps * 100)));
}
function grabBarHtml(run, isDone) {
  if (isDone) return '<div class="grabbar donebar"><div class="fill" style="width:100%"></div></div>';
  const pct = grabPct(run);
  if (pct != null) {
    return '<div class="grabbar"><div class="fill" style="width:' + pct + '%"></div></div>' +
      '<p class="grabpct">Step ' + run.step + ' of ' + run.steps + ' · ' + pct + '%</p>';
  }
  return '<div class="grabbar indet"><div class="fill"></div></div>';
}
function grabStripHtml() {
  const run = S.grab && S.grab.run;
  if (!run || run.status !== 'running') return '<div id="grabstrip"></div>';
  const pct = grabPct(run);
  if (pct != null) return '<div id="grabstrip" style="display:block"><div class="fill" style="width:' + pct + '%"></div></div>';
  return '<div id="grabstrip" class="indet" style="display:block"><div class="fill"></div></div>';
}
function paintGrabStrip() {
  const el = $('grabstrip');
  if (!el) return;
  const run = S && S.grab && S.grab.run;
  if (!run || run.status !== 'running') { el.style.display = 'none'; return; }
  el.style.display = 'block';
  let fill = el.firstElementChild;
  if (!fill) { fill = document.createElement('div'); fill.className = 'fill'; el.appendChild(fill); }
  const pct = grabPct(run);
  if (pct != null) { el.classList.remove('indet'); fill.style.width = pct + '%'; }
  else { fill.style.width = ''; el.classList.add('indet'); }
}
function liveGrabHtml() {
  const g = S.grab || { run: null, stale: false, total: 0, byArea: [], feed: [] };
  const run = g.run;
  let h = '';
  if (run && run.status === 'running') {
    h += '<div class="grabbanner run"><div class="big"><span class="pulse"></span>GRAB RUNNING</div>' +
      '<p style="margin:6px 0 0">Started ' + new Date(run.started_at).toLocaleString() + ' · <span data-elapsed="' + esc(run.started_at) + '">0:00</span> in</p>' +
      (g.stale ? '<p style="margin:8px 0 0;font-weight:bold">⚠ This run has been open over 3 hours with no finish — it may be stale.</p>' : '') +
      '<p style="margin:8px 0 0;font-size:17px"><strong>' + esc(run.status_line || 'Sweeping…') + '</strong>' +
      (run.area ? '<br>Now sweeping: <strong>' + esc(run.area) + '</strong>' : '') + '</p>' + grabBarHtml(run, false) + '</div>';
    h += '<div class="card center"><p class="muted" style="margin:0 0 8px">Starting a fresh grab closes this run first.</p>' +
      '<div class="row" style="justify-content:center"><button class="btn-soft" id="grabfinish">Finish this grab</button>' +
      '<button class="btn-main" style="width:auto" id="grabstart">Start a fresh grab</button></div></div>';
  } else if (run && run.status === 'done') {
    const dur = fmtDuration(new Date(run.finished_at) - new Date(run.started_at));
    h += '<div class="grabbanner done"><div class="big">LAST GRAB DONE ✓</div>' +
      '<p style="margin:6px 0 0">Ran ' + new Date(run.started_at).toLocaleString() + (dur ? ' · took ' + dur : '') + '</p>' +
      '<p style="margin:6px 0 0;font-size:17px"><strong>' + g.total + ' lead' + (g.total === 1 ? '' : 's') + ' landed</strong></p>' + grabBarHtml(run, true) + '</div>' +
      '<div class="card center"><button class="btn-main" id="grabstart" style="width:auto;padding:13px 26px">Start a fresh grab</button>' +
      '<p class="muted" style="margin:8px 0 0">Flips this board to RUNNING, and new leads stream in here live as the sweep lands them.</p></div>';
  } else {
    h += '<div class="grabbanner idle"><div class="big">NO GRAB RUNNING</div><p style="margin:6px 0 0">No grab has run on this board yet.</p></div>' +
      '<div class="card center"><button class="btn-main" id="grabstart" style="width:auto;padding:13px 26px">Start a fresh grab</button>' +
      '<p class="muted" style="margin:8px 0 0">Flips this board to RUNNING, and new leads stream in here live as the sweep lands them.</p></div>';
  }
  if (run) {
    h += '<h2 class="sect">' + (run.status === 'running' ? 'Landed so far' : 'Landed in that run') + ' (' + g.total + ')</h2>';
    if (g.byArea.length) h += '<p>' + g.byArea.map(x => '<span class="chip">📍 ' + esc(x.area) + ' · ' + x.count + '</span>').join('') + '</p>';
    if (g.feed.length) {
      h += '<div class="card" style="padding:6px 16px">';
      for (const l of g.feed) {
        h += '<div class="feeditem"><strong>' + esc(l.name) + '</strong>' +
          '<span class="loc" style="margin:0">📍 ' + esc(l.area || 'Area not listed') + '</span>' +
          (l.source ? '<span class="muted">' + esc(l.source) + '</span>' : '') +
          '<span class="tm">' + esc(fmtAdded(l.created_at)) + '</span></div>';
      }
      h += '</div>';
    } else {
      h += '<p class="muted">Nothing has landed ' + (run.status === 'running' ? 'yet — this page refreshes itself while you watch.' : 'in that run.') + '</p>';
    }
  }
  return h;
}
function tabHtml(tab) {
  if (tab === 'livegrab') return liveGrabHtml();
  if (tab === 'staging') {
    let h = '<div class="card"><h3>Add leads</h3><div class="err" id="aerr"></div><div class="okmsg" id="aok"></div>' +
      '<label>Paste one lead, or a whole list</label><textarea id="bulk" rows="6" placeholder="Dec 27: Jane Doe, looking for a 2 bed house in Pecos&#10;Post: https://www.facebook.com/..."></textarea>' +
      '<label>Area (for anything the paste does not say)</label><input id="barea" placeholder="e.g. Pecos, Texas">' +
      '<button class="btn-main" id="addbtn">Add to staging</button></div>';
    h += '<h2 class="sect">Staging (' + S.staging.length + ')</h2><p class="muted">These are not live yet. Hit Assign to push a lead onto the board and start its round robin.</p>';
    for (const l of S.staging) {
      h += '<div class="card">' + cardHead(l) +
        (l.contact ? '<p><strong>Contact:</strong> ' + esc(l.contact) + '</p>' : '') +
        '<div class="row"><button class="btn-grab" style="width:auto;margin-top:0" data-assign="' + l.id + '">Assign</button>' +
        '<button class="btn-danger btn-small" data-del="' + l.id + '">Delete</button></div>' +
        (l.link ? '<a class="btn-view" href="' + esc(l.link) + '" target="_blank" rel="noopener">🔗 View the lead</a>' : '') + '</div>';
    }
    if (S.staging.length) h += '<div class="card center"><button class="btn-danger" id="clearbtn">Clear all leads on this board</button></div>';
    return h;
  }
  if (tab === 'invites') {
    let h = '<div class="card"><h3>Invite a person</h3><div class="err" id="ierr"></div>' +
      '<label>Their name</label><input id="invname" placeholder="Person\u2019s name">' +
      '<button class="btn-main" id="invbtn">Generate their invite</button><div id="invout"></div></div>';
    h += '<div class="card"><h3>Board invite code</h3><p class="muted">Anyone with this code can join with any name. Per-person codes above are better, you can see exactly who joined.</p>' +
      '<p class="center"><code class="code">' + esc(S.settings.general_invite_code) + '</code></p></div>';
    h += '<h2 class="sect">Invites sent</h2>';
    for (const i of S.invites) {
      h += '<div class="card"><strong>' + esc(i.name) + '</strong> · code <code>' + esc(i.code) + '</code><br><span class="muted">' +
        (i.used_by ? 'Joined' + (i.used_by_name ? ' as ' + esc(i.used_by_name) : '') : 'Not joined yet') + ' · made ' + new Date(i.created_at).toLocaleDateString() + '</span></div>';
    }
    if (!S.invites.length) h += '<p class="muted">No per-person invites yet.</p>';
    return h;
  }
  if (tab === 'members') {
    let h = '<h2 class="sect">Members (' + S.members.length + ')</h2>';
    for (const m of S.members) {
      h += '<div class="card' + (m.blocked ? ' blocked' : '') + (m.paused ? ' paused' : '') + '"><strong>' + esc(m.name) + '</strong>' +
        (m.blocked ? ' <span class="blockedtag">BLOCKED</span>' : '') +
        (m.paused ? ' <span class="pausedtag">PAUSED</span>' : '') +
        '<br><span class="muted">Joined ' + new Date(m.joined_at).toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' }) + '</span>' +
        '<div class="row" style="margin-top:8px">' +
        (m.paused ? '<button class="btn-soft btn-small" data-unpause="' + m.id + '">Unpause</button>'
                  : '<button class="btn-soft btn-small" data-pause="' + m.id + '">Pause</button>') +
        (m.blocked ? '<button class="btn-soft btn-small" data-unblock="' + m.id + '">Unblock</button>'
                   : '<button class="btn-danger btn-small" data-block="' + m.id + '">Block</button>') +
        '<button class="btn-danger btn-small" data-del-member="' + m.id + '">Delete</button>' + '</div></div>';
    }
    if (!S.members.length) h += '<p class="muted">Nobody has joined yet.</p>';
    return h;
  }
  if (tab === 'groups') {
    let h = '<div class="card"><h3>Add a group</h3><label>Group name</label><input id="gname"><label>Area</label><input id="garea">' +
      '<label>Link</label><input id="glink"><button class="btn-main" id="gadd">Add group</button></div><h2 class="sect">Groups</h2>';
    for (const g of S.groups) {
      h += '<div class="card"><strong>' + esc(g.name) + '</strong> <span class="muted">' + esc(g.area) + '</span><br><span class="muted">' + esc(g.note || '') + '</span>' +
        '<div class="row" style="margin-top:8px">' +
        ['joined','pending','not_joined'].map(st => '<button class="btn-small ' + (g.status === st ? 'btn-main' : 'btn-soft') + '" data-gstatus="' + g.id + ':' + st + '">' + st.replace('_', ' ') + '</button>').join('') +
        '<button class="btn-danger btn-small" data-gdel="' + g.id + '">Remove</button></div></div>';
    }
    return h;
  }
  if (tab === 'settings') {
    const st = S.settings;
    return '<div class="card"><h3>Settings</h3><div class="okmsg" id="sok"></div>' +
      '<label>Board web link base URL (used in invite links)</label><input id="sbase" value="' + esc(st.base_url) + '">' +
      '<label>Grab window (minutes a lead is offered to one person first)</label><input id="swin" type="number" value="' + st.grab_window_minutes + '">' +
      '<label>Welcome note (shown on the join page)</label><textarea id="swel" rows="3">' + esc(st.welcome_note) + '</textarea>' +
      '<label>New admin code (leave blank to keep the current one)</label><input id="sadmin" placeholder="Current code stays unless you type a new one">' +
      '<label class="check"><input type="checkbox" id="sregen" style="width:auto"> Make a new board invite code</label>' +
      '<button class="btn-main" id="ssave" style="margin-top:10px">Save settings</button></div>';
  }
  return '';
}
function wireBoard() {
  $('logout').onclick = async e => { e.preventDefault(); await api('logout'); location.href = '/b/' + slug; };
  document.querySelectorAll('[data-grab]').forEach(b => b.onclick = async () => { try { await api('claim', { id: +b.dataset.grab }); await load(); } catch (e) { alert(e.message); } });
  document.querySelectorAll('[data-fu]').forEach(c => c.onchange = async () => { await api('set-followup', { id: +c.dataset.fu, followed_up: c.checked }); await load(); });
  document.querySelectorAll('[data-status]').forEach(sel => sel.onchange = async () => { await api('set-status', { id: +sel.dataset.status, status: sel.value }); await load(); });
  document.querySelectorAll('[data-note]').forEach(b => b.onclick = async () => { const inp = $('note-' + b.dataset.note); if (inp.value.trim()) { await api('add-note', { id: +b.dataset.note, text: inp.value }); await load(); } });
  // One shared 3-second poller for the back office: keeps the top loading
  // strip moving on every tab and refreshes the Live Grab tab while it is open.
  if (S.viewer.isAdmin && !grabPollOn) {
    grabPollOn = true;
    setInterval(async () => {
      try {
        const r = await api('grab-state');
        S.grab = r.grab;
        paintGrabStrip();
        const onBtn = document.querySelector('#tabs button.on');
        if (onBtn && onBtn.dataset.tab === 'livegrab' && $('tabbody')) { $('tabbody').innerHTML = tabHtml('livegrab'); wireTab('livegrab'); }
      } catch (e) { /* keep watching */ }
    }, 3000);
  }
  const tabs = $('tabs');
  if (tabs) {
    const show = t => {
      document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === t));
      $('tabbody').innerHTML = t === 'board' ? '' : tabHtml(t);
      $('boardbody').style.display = t === 'board' ? '' : 'none';
      wireTab(t);
    };
    tabs.querySelectorAll('button').forEach(b => b.onclick = () => show(b.dataset.tab));
  }
}
function wireTab(t) {
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  if (t === 'livegrab') {
    on('grabstart', async () => { try { await api('grab-start'); await load(); reTab('livegrab'); } catch (e) { alert(e.message); } });
    on('grabfinish', async () => { try { await api('grab-finish'); await load(); reTab('livegrab'); } catch (e) { alert(e.message); } });
  }
  if (t === 'staging') {
    on('addbtn', async () => {
      try { const r = await api('add-lead', { text: $('bulk').value, area: $('barea').value });
        const ok = $('aok'); ok.textContent = 'Added ' + r.added + ' lead(s) to staging.'; ok.style.display = 'block'; await load(); reTab('staging');
      } catch (e) { const er = $('aerr'); er.textContent = e.message; er.style.display = 'block'; }
    });
    document.querySelectorAll('[data-assign]').forEach(b => b.onclick = async () => { await api('assign', { id: +b.dataset.assign }); await load(); reTab('staging'); });
    on('clearbtn', async () => { if (confirm('Delete ALL leads on this board, live and staging?')) { await api('clear-leads'); await load(); reTab('staging'); } });
  }
  if (t === 'invites') {
    on('invbtn', async () => {
      try { const r = await api('create-invite', { name: $('invname').value });
        $('invout').innerHTML = '<p style="margin-top:12px">Code for ' + esc($('invname').value) + ': <code class="code">' + esc(r.code) + '</code></p>' +
          '<label>Copy-ready invite message</label><textarea id="invmsg" rows="4">' + esc(r.message) + '</textarea>' +
          '<button class="btn-soft" id="invcopy" style="width:100%">Copy the invite message</button>';
        $('invcopy').onclick = () => { $('invmsg').select(); navigator.clipboard && navigator.clipboard.writeText($('invmsg').value); document.execCommand && document.execCommand('copy'); $('invcopy').textContent = 'Copied'; };
      } catch (e) { const er = $('ierr'); er.textContent = e.message; er.style.display = 'block'; }
    });
  }
  if (t === 'members') {
    document.querySelectorAll('[data-block]').forEach(b => b.onclick = async () => { if (confirm('Block this person? Their code stops working and they see no leads.')) { await api('block-member', { id: +b.dataset.block }); await load(); reTab('members'); } });
    document.querySelectorAll('[data-unblock]').forEach(b => b.onclick = async () => { await api('unblock-member', { id: +b.dataset.unblock }); await load(); reTab('members'); });
    document.querySelectorAll('[data-pause]').forEach(b => b.onclick = async () => { await api('pause-member', { id: +b.dataset.pause }); await load(); reTab('members'); });
    document.querySelectorAll('[data-unpause]').forEach(b => b.onclick = async () => { await api('unpause-member', { id: +b.dataset.unpause }); await load(); reTab('members'); });
    document.querySelectorAll('[data-del-member]').forEach(b => b.onclick = async () => {
      if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again to confirm delete'; setTimeout(() => { b.dataset.armed = ''; b.textContent = 'Delete'; }, 3500); return; }
      await api('delete-member', { id: +b.dataset.delMember }); await load(); reTab('members');
    });
  }
  if (t === 'groups') {
    on('gadd', async () => { await api('add-group', { name: $('gname').value, area: $('garea').value, link: $('glink').value }); await load(); reTab('groups'); });
    document.querySelectorAll('[data-gstatus]').forEach(b => b.onclick = async () => { const [id, st] = b.dataset.gstatus.split(':'); await api('set-group-status', { id: +id, status: st }); await load(); reTab('groups'); });
    document.querySelectorAll('[data-gdel]').forEach(b => b.onclick = async () => { await api('delete-group', { id: +b.dataset.gdel }); await load(); reTab('groups'); });
  }
  if (t === 'settings') {
    on('ssave', async () => {
      await api('save-settings', { base_url: $('sbase').value, grab_window_minutes: +$('swin').value, welcome_note: $('swel').value, admin_code: $('sadmin').value, regen_general: $('sregen').checked });
      const ok = $('sok'); ok.textContent = 'Saved.'; ok.style.display = 'block'; await load(); reTab('settings');
    });
  }
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (confirm('Delete this lead?')) { await api('delete-lead', { id: +b.dataset.del }); await load(); } });
}
function reTab(t) { const btn = document.querySelector('#tabs button[data-tab="' + t + '"]'); if (btn) btn.click(); }
setInterval(() => {
  const now = Date.now();
  document.querySelectorAll('[data-elapsed]').forEach(el => {
    const s = Math.max(0, Math.floor((now - new Date(el.dataset.elapsed).getTime()) / 1000));
    const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    el.textContent = (hh ? hh + ':' + String(mm).padStart(2, '0') : String(mm)) + ':' + String(ss).padStart(2, '0');
  });
  document.querySelectorAll('[data-exp]').forEach(el => {
    const left = Math.max(0, Math.round((+el.dataset.exp - now) / 1000));
    el.textContent = left > 0 ? Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') + ' left' : 'open to everyone now';
  });
  document.querySelectorAll('[data-bar]').forEach(el => {
    const exp = +el.dataset.bar; const total = (S ? S.grab_window_minutes : 30) * 60000;
    el.style.width = Math.max(0, Math.min(100, (exp - now) / total * 100)) + '%';
  });
}, 1000);
load();
</script></body></html>`;

const INDEX = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lead Boards</title><style>body{font-family:Georgia,serif;background:#f7f1e5;color:#3a2e22;margin:0}
.wrap{max-width:640px;margin:0 auto;padding:30px 16px}h1{color:#7a3f16;text-align:center}
a.b{display:block;background:#fffdf8;border:1px solid #e7d9c3;border-radius:18px;padding:18px;margin:12px 0;color:#5d3410;text-decoration:none;font-size:19px;box-shadow:0 3px 10px rgba(122,63,22,.08)}
a.b span{display:block;font-size:14px;color:#8a6d4f;font-style:italic;margin-top:3px}</style></head>
<body><div class="wrap"><h1>Lead Boards</h1>` +
  BOARDS.map(b => `<a class="b" href="/b/${b.slug}">${b.name}<span>${b.tagline}</span></a>`).join('') +
  `</div></body></html>`;

/* ---------------- one-time area backfill ----------------
   The live board's first 108 leads were pasted in before areas were tracked,
   so their area column is blank even though every lead came from a known
   import file. This map (post link -> area, built from
   ~/workspace/lead-board-imports/) fills a lead's area ONLY when it is blank;
   a lead that already has an area is never touched, so re-running this on
   every start is a no-op once the blanks are filled. The one import entry
   with no post link (YuryLiam Santana) is matched by name, which is unique
   across all the import files. */
const AREA_BACKFILL_BY_LINK = {
  "https://www.facebook.com/groups/636170923432795/posts/2933429737040224": "Pecos, Texas",
  "https://www.facebook.com/groups/1494881414160552/posts/4611671072481555": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/29736189422707011": "Pecos, Texas",
  "https://www.facebook.com/groups/873295040292902/posts/1713514622937602": "Pecos, Texas",
  "https://www.facebook.com/groups/1494881414160552/posts/4602738753374787": "Pecos, Texas",
  "https://www.facebook.com/groups/1494881414160552/posts/4598582690457060": "Pecos, Texas",
  "https://www.facebook.com/groups/1494881414160552/posts/4597160923932570": "Pecos, Texas",
  "https://www.facebook.com/groups/636170923432795/posts/2916585362057995": "Pecos, Texas",
  "https://www.facebook.com/groups/1494881414160552/posts/4586559014992761": "Pecos, Texas",
  "https://www.facebook.com/groups/1494881414160552/posts/4583304238651572": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/29464831696509453": "Pecos, Texas",
  "https://www.facebook.com/groups/1494881414160552/posts/4543828259265837": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/29172363999089559": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/29119618617697431": "Pecos, Texas",
  "https://www.facebook.com/groups/873295040292902/posts/1702019847420413": "Pecos, Texas",
  "https://www.facebook.com/groups/873295040292902/posts/1694868178135580": "Pecos, Texas",
  "https://www.facebook.com/groups/636170923432795/posts/2881667728883092": "Pecos, Texas",
  "https://www.facebook.com/groups/636170923432795/posts/2872187063164492": "Pecos, Texas",
  "https://www.facebook.com/groups/873295040292902/posts/1663989071223491": "Pecos, Texas",
  "https://www.facebook.com/groups/873295040292902/posts/1662140131408385": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/28629399576719340": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/28619703284355636": "Pecos, Texas",
  "https://www.facebook.com/groups/1494881414160552/posts/4452491848399479": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/28068809459445024": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/27908032532189385": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/27721265614199412": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/27718841157775191": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/26882216344771014": "Pecos, Texas",
  "https://www.facebook.com/groups/1321717527914247/posts/26539038305755488": "Pecos, Texas",
  "https://www.facebook.com/groups/207011816167097/posts/3326968700838044": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2204841507080740": "Central Texas",
  "https://www.facebook.com/groups/207011816167097/posts/3323113247890256": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2200253844206173": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2199674940930730": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2197856357779255": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2198265907738300": "Central Texas",
  "https://www.facebook.com/groups/1419376402314252/posts/2256237331961484": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2189805921917632": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2189153265316231": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2187795572118667": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2186756335555924": "Central Texas",
  "https://www.facebook.com/groups/1419376402314252/posts/2245167126401838": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2180448772853347": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2179158246315733": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2178962129668678": "Central Texas",
  "https://www.facebook.com/groups/1419376402314252/posts/2237928320459052": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2178205719744319": "Central Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2177987956432762": "Central Texas",
  "https://www.facebook.com/groups/207011816167097/posts/3295295294005385": "Central Texas",
  "https://www.facebook.com/groups/207011816167097/posts/3271853649682883": "Central Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2306667299898429": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2306609236570902": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2305321913366301": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2305320076699818": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2303196420245517": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2301382420426917": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2300174093881083": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2299216400643519": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2295257791039380": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2293866061178553": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2293786987853127": "San Antonio, Texas",
  "https://facebook.com/groups/198682237623510/permalink/2429580797866965": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2292818337949992": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2290888971476262": "San Antonio, Texas",
  "https://facebook.com/groups/198682237623510/permalink/2426448481513530": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2289272921637867": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2287202835178209": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2286634421901717": "San Antonio, Texas",
  "https://facebook.com/groups/forrentbyownersa/permalink/2287305058501320": "San Antonio, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1908751910127165": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1905925553743134": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1906080407060982": "DFW, Texas",
  "https://www.facebook.com/groups/1186432242685450/posts/1845658820096119": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1897306544605035": "DFW, Texas",
  "https://www.facebook.com/groups/1186432242685450/posts/1838461487482519": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1891525715183118": "DFW, Texas",
  "https://www.facebook.com/groups/1186432242685450/posts/1835210181140983": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1890123878656635": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1884747802527576": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1884735405862149": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1872211133781243": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1870105417325148": "DFW, Texas",
  "https://www.facebook.com/groups/1490920631910297/posts/1866274531041570": "DFW, Texas",
  "https://www.facebook.com/groups/2694424370930838/posts/2858783797828227": "DFW, Texas",
  "https://www.facebook.com/groups/1186432242685450/posts/1804840994177902": "DFW, Texas",
  "https://www.facebook.com/groups/2694424370930838/posts/2848445335528740": "DFW, Texas",
  "https://www.facebook.com/groups/348454897752268/permalink/1229241639673585": "Houston, Texas",
  "https://www.facebook.com/groups/936031746439847/permalink/29954193310863638": "Houston, Texas",
  "https://www.facebook.com/groups/936031746439847/permalink/29944361448513491": "Houston, Texas",
  "https://www.facebook.com/groups/houstonhomerent/permalink/4511516762495735": "Houston, Texas",
  "https://www.facebook.com/groups/houstonhomerent/permalink/4510263782621033": "Houston, Texas",
  "https://www.facebook.com/groups/houstonhomerent/permalink/4508729419441136": "Houston, Texas",
  "https://www.facebook.com/groups/houstonhomerent/permalink/4508710022776409": "Houston, Texas",
  "https://www.facebook.com/groups/houstonhomerent/permalink/4508687189445359": "Houston, Texas",
  "https://www.facebook.com/groups/houstonhomerent/permalink/4505777329736345": "Houston, Texas",
  "https://www.facebook.com/groups/936031746439847/permalink/29814665914816379": "Houston, Texas",
  "https://www.facebook.com/groups/houstonhomerent/permalink/4479815688999176": "Houston, Texas",
  "https://www.facebook.com/groups/936031746439847/permalink/29635834102699562": "Houston, Texas",
  "https://www.facebook.com/groups/936031746439847/permalink/29600636342886005": "Houston, Texas",
  "https://www.facebook.com/groups/858840193510682/permalink/1217186404342724": "Houston, Texas",
  "https://www.facebook.com/groups/936031746439847/permalink/29411302058486102": "Houston, Texas",
  "https://www.facebook.com/marketplace/item/1452301423532206": "Pecos, Texas",
  "https://www.facebook.com/marketplace/item/3968761723262294": "San Antonio, Texas",
  "https://www.facebook.com/marketplace/item/1584249893026209": "Houston, Texas",
  "https://www.facebook.com/groups/936031746439847/posts/29752536277696010": "Houston, Texas",
  "https://www.facebook.com/groups/596413767923530/posts/2096255107939381": "Central Texas",
  "https://www.facebook.com/groups/873295040292902/posts/1053716948917376": "Pecos, Texas",
};
const AREA_BACKFILL_BY_NAME = {
  "yuryliam santana": "Pecos, Texas",
};
function backfillAreas() {
  const rows = db.prepare("SELECT id, name, link FROM leads WHERE area IS NULL OR TRIM(area) = ''").all();
  if (!rows.length) return;
  const upd = db.prepare('UPDATE leads SET area = ? WHERE id = ?');
  let byLink = 0, byName = 0, unmatched = 0;
  for (const r of rows) {
    const key = String(r.link || '').trim().replace(/\/+$/, '');
    let area = key ? AREA_BACKFILL_BY_LINK[key] : '';
    if (area) byLink++;
    else {
      area = AREA_BACKFILL_BY_NAME[String(r.name || '').trim().toLowerCase()] || '';
      if (area) byName++;
    }
    if (area) upd.run(area, r.id); else unmatched++;
  }
  if (byLink + byName > 0) {
    console.log('Area backfill: set area on ' + (byLink + byName) + ' lead(s) (' + byLink + ' by link, ' + byName + ' by name, ' + unmatched + ' unmatched).');
  }
}

/* ---------------- server ---------------- */
seed();
backfillAreas();
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(INDEX); }
    if (parts[0] === 'b' && parts[1] && boardInfo(parts[1])) {
      res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(PAGE);
    }
    if (parts[0] === 'api' && parts[1] === 'b' && parts[2] && parts[3] && boardInfo(parts[2])) {
      return await api(req, res, parts[2], parts[3]);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: 'Server error' });
  }
});
server.listen(PORT, () => console.log(`Lead Board Web listening on http://localhost:${PORT}`));
