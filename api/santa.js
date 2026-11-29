// Secret Santa API: one Vercel function that stores everything in Notion.
// Needs two environment variables in Vercel:
//   NOTION_TOKEN    your Notion integration's secret
//   NOTION_PAGE_ID  the Notion page (link or ID) that will hold the two databases
// Matches and private keys arrive here already encrypted in the browser, so this
// server and the Notion workspace only ever store scrambled text for them.

const crypto = require('crypto');

const NV = '2025-09-03';
const TITLES = { events: 'Secret Santa · Events', people: 'Secret Santa · People' };
const T = () => ({ rich_text: {} });
const SCHEMA = {
  events: {
    Name: { title: {} }, 'Event ID': T(),
    Status: { select: { options: [{ name: 'open' }, { name: 'locked' }, { name: 'drawn' }, { name: 'released' }, { name: 'done' }] } },
    Budget: T(), Date: { date: {} }, Message: T(),
    'Referee mode': { select: { options: [{ name: 'invite' }, { name: 'self' }] } },
    'Referee claimed': { checkbox: {} },
    'Org hash': T(), 'Ref code hash': T(), 'Ref auth hash': T(), 'Ref salt': T(), 'Ref pub': T(), 'Ref key': T(),
    Exclusions: T(), Draw: T(), 'Ref list': T(), Created: { created_time: {} }
  },
  people: {
    Name: { title: {} }, 'Event ID': T(), Wishlist: T(),
    Status: { select: { options: [{ name: 'joined' }, { name: 'removed' }] } },
    Revealed: { checkbox: {} },
    'Auth hash': T(), Salt: T(), Pub: T(), Key: T(), Match: T(), Joined: { created_time: {} }
  }
};

/* ---------- small helpers ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const err = (status, message) => Object.assign(new Error(message), { status });
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); };
const rid = (n, al = 'abcdefghijkmnpqrstuvwxyz23456789') => Array.from(crypto.randomBytes(n), x => al[x % 32]).join('');
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
const validDate = d => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? d : null);
const blob = (s, max = 4000) => { const v = String(s ?? ''); if (!v || v.length > max || !/^[A-Za-z0-9_.\-{}":,]+$/.test(v)) throw err(400, 'Some data was malformed. Reload the page and try again.'); return v; };
// The page ID is the last 32 hex characters of the link's final path segment (before ? or #).
const pageIdOf = s => { const seg = String(s || '').trim().split(/[?#]/)[0].split('/').pop().replace(/-/g, ''); const m = seg.match(/([0-9a-f]{32})$/i); return m ? m[1].toLowerCase() : null; };

const chunks = s => { const a = []; for (let i = 0; i < s.length; i += 1900) a.push({ type: 'text', text: { content: s.slice(i, i + 1900) } }); return a.slice(0, 25); };
const rt = s => ({ rich_text: chunks(String(s ?? '')) });
const title = s => ({ title: [{ type: 'text', text: { content: String(s).slice(0, 200) } }] });
const sel = s => ({ select: s ? { name: s } : null });
const cb = b => ({ checkbox: !!b });
const date = d => ({ date: d ? { start: d } : null });
const txt = p => (p?.rich_text || p?.title || []).map(t => t.plain_text ?? t.text?.content ?? '').join('');

/* ---------- Notion ---------- */
async function notion(method, path, body) {
  const token = process.env.NOTION_TOKEN;
  for (let attempt = 0; ; attempt++) {
    const r = await fetch('https://api.notion.com/v1/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Notion-Version': NV, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    if ((r.status === 429 || r.status >= 500) && attempt < 4) { await sleep((+r.headers.get('retry-after') || 1) * 1000 * (attempt + 1)); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 401) throw err(500, 'Notion rejected the token. Check NOTION_TOKEN in Vercel.');
      const step = method + ' ' + path.split('?')[0];
      if (r.status === 404 && j.code === 'object_not_found') throw Object.assign(err(500, "Notion can't see the page. In Notion, open the page, choose ••• → Connections, and add your integration."), { step, notion: j.message });
      throw Object.assign(err(502, 'Notion error: ' + (j.message || r.status)), { step, notion: j.message });
    }
    return j;
  }
}

let DS = null;
async function ensureDS() {
  if (DS) return DS;
  const pid = pageIdOf(process.env.NOTION_PAGE_ID);
  if (!process.env.NOTION_TOKEN || !pid) throw err(500, 'The server is not set up yet: add NOTION_TOKEN and NOTION_PAGE_ID in Vercel, then redeploy.');
  const found = {};
  let cursor = null;
  do {
    const j = await notion('GET', `blocks/${pid}/children?page_size=100${cursor ? '&start_cursor=' + cursor : ''}`);
    for (const b of j.results || []) if (b.type === 'child_database' && !b.in_trash && !b.archived) {
      for (const k of Object.keys(TITLES)) if (b.child_database?.title === TITLES[k] && !found[k]) found[k] = b.id;
    }
    cursor = j.has_more ? j.next_cursor : null;
  } while (cursor);
  const out = {};
  for (const k of Object.keys(TITLES)) {
    let dbId = found[k];
    if (!dbId) {
      const j = await notion('POST', 'databases', {
        parent: { type: 'page_id', page_id: pid },
        title: [{ type: 'text', text: { content: TITLES[k] } }],
        initial_data_source: { properties: SCHEMA[k] }
      });
      dbId = j.id;
      if (j.data_sources?.[0]?.id) { out[k] = j.data_sources[0].id; continue; }
    }
    const d = await notion('GET', 'databases/' + dbId);
    if (!d.data_sources?.[0]?.id) throw err(500, 'Could not open the ' + TITLES[k] + ' database in Notion.');
    out[k] = d.data_sources[0].id;
  }
  return (DS = out);
}

async function queryAll(ds, filter) {
  const rows = []; let cursor;
  do {
    const j = await notion('POST', `data_sources/${ds}/query`, { filter, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    rows.push(...(j.results || []));
    cursor = j.has_more ? j.next_cursor : null;
  } while (cursor);
  return rows;
}
const createRow = (ds, properties) => notion('POST', 'pages', { parent: { type: 'data_source_id', data_source_id: ds }, properties });
const updateRow = (id, properties) => notion('PATCH', 'pages/' + id, { properties });
async function trashRow(id) { try { await notion('PATCH', 'pages/' + id, { in_trash: true }); } catch { await notion('PATCH', 'pages/' + id, { archived: true }); } }

function parseEvent(pg) {
  const P = pg.properties; let excl = [], draw = null;
  try { excl = JSON.parse(txt(P.Exclusions) || '[]'); } catch {}
  try { draw = JSON.parse(txt(P.Draw) || 'null'); } catch {}
  return {
    pid: pg.id, eid: txt(P['Event ID']), name: txt(P.Name), budget: txt(P.Budget), date: P.Date?.date?.start || '',
    note: txt(P.Message), status: P.Status?.select?.name || 'open', refMode: P['Referee mode']?.select?.name || 'invite',
    refClaimed: !!P['Referee claimed']?.checkbox, orgHash: txt(P['Org hash']), refCodeHash: txt(P['Ref code hash']),
    refAuthHash: txt(P['Ref auth hash']), refSalt: txt(P['Ref salt']), refPub: txt(P['Ref pub']), refKey: txt(P['Ref key']),
    refList: txt(P['Ref list']), excl: Array.isArray(excl) ? excl : [], draw
  };
}
function parsePerson(pg) {
  const P = pg.properties;
  return { pid: pg.id, name: txt(P.Name), wish: txt(P.Wishlist), status: P.Status?.select?.name || 'joined', revealed: !!P.Revealed?.checkbox,
    authHash: txt(P['Auth hash']), salt: txt(P.Salt), pub: txt(P.Pub), key: txt(P.Key), match: txt(P.Match) };
}
const publicEvent = e => ({ id: e.eid, name: e.name, budget: e.budget, date: e.date, note: e.note, status: e.status, refMode: e.refMode, refClaimed: e.refClaimed, round: e.draw?.round || 0 });

async function getEvent(eid) {
  const ds = await ensureDS();
  if (!/^[a-z0-9]{6,20}$/.test(String(eid || ''))) throw err(404, 'That event link is incomplete.');
  const rows = await queryAll(ds.events, { property: 'Event ID', rich_text: { equals: eid } });
  if (!rows.length) throw err(404, "That event doesn't exist any more.");
  return parseEvent(rows[0]);
}
async function getPeople(eid) {
  const ds = await ensureDS();
  return (await queryAll(ds.people, { property: 'Event ID', rich_text: { equals: eid } })).map(parsePerson);
}
const joined = ps => ps.filter(p => p.status === 'joined');
const findByName = (ps, name) => ps.find(p => p.name.toLowerCase() === String(name || '').trim().toLowerCase());

async function orgAuth(b) { const e = await getEvent(b.eid); if (!same(sha(b.ot || ''), e.orgHash)) throw err(403, "This organiser link isn't valid for this event."); return e; }
async function refAuth(b) { const e = await getEvent(b.eid); if (!e.refClaimed || !same(sha(b.auth || ''), e.refAuthHash)) throw err(403, 'Wrong referee passphrase.'); return e; }
async function personAuth(b) {
  const e = await getEvent(b.eid), ps = await getPeople(e.eid), p = findByName(joined(ps), b.name);
  if (!p || !same(sha(b.auth || ''), p.authHash)) throw err(403, 'That name and passphrase don\'t match anyone in this event.');
  return { e, p, ps };
}
// A passphrase the organiser issued is stored with this prefix on its salt until the person picks their own.
const RESET = 'reset.';
const drawnOrLater = e => ['drawn', 'released', 'done'].includes(e.status);
// Matches stay viewable after the organiser marks the gift-giving as done.
const isOut = e => e.status === 'released' || e.status === 'done';
const pre = e => { if (!['open', 'locked'].includes(e.status)) throw err(409, 'The draw has already happened.'); };

/* ---------- actions ---------- */
const A = {
  async health() {
    const raw = String(process.env.NOTION_PAGE_ID || ''), pid = pageIdOf(raw);
    if (!process.env.NOTION_TOKEN) throw err(500, 'NOTION_TOKEN is missing in Vercel. Add it, then redeploy.');
    if (!pid) throw err(500, 'NOTION_PAGE_ID has no Notion page ID in it. Paste the page link from Notion (••• → Copy link), then redeploy.');
    let me;
    try { me = await notion('GET', 'users/me'); }
    catch (e) { throw err(500, 'Step 1 failed, the token: ' + e.message + (e.notion ? ' (Notion says: ' + e.notion + ')' : '')); }
    const conn = { connection: me.name || '?', workspace: me.bot?.workspace_name || '?', pageIdUsed: pid };
    try { await notion('GET', 'pages/' + pid); }
    catch (e) { const x = err(500, 'Step 2 failed: the connection “' + conn.connection + '” in workspace “' + conn.workspace + '” cannot open page ' + pid + '. Check that this ID matches your Secret Santa page link, that the page is in that workspace, and that this exact connection is added under ••• → Connections.' + (e.notion ? ' (Notion says: ' + e.notion + ')' : '')); x.detail = conn; throw x; }
    try { const ds = await ensureDS(); return { ok: true, ...conn, databases: Object.keys(ds) }; }
    catch (e) { const x = err(500, 'Step 3 failed while setting up the databases at ' + (e.step || '?') + ': ' + e.message + (e.notion ? ' (Notion says: ' + e.notion + ')' : '')); x.detail = conn; throw x; }
  },

  async create(b) {
    const ds = await ensureDS(), name = clean(b.name, 80);
    if (!name) throw err(400, 'Give the event a name.');
    const eid = rid(10), ot = rid(24), code = rid(10).toUpperCase();
    await createRow(ds.events, {
      Name: title(name), 'Event ID': rt(eid), Status: sel('open'), Budget: rt(clean(b.budget, 30)), Date: date(validDate(b.date)),
      Message: rt(clean(b.note, 400)), 'Referee mode': sel(b.refMode === 'self' ? 'self' : 'invite'), 'Referee claimed': cb(false),
      'Org hash': rt(sha(ot)), 'Ref code hash': rt(sha(eid + ':' + code)), Exclusions: rt('[]')
    });
    return { eid, ot, code };
  },

  async event(b) { const e = await getEvent(b.eid), ps = await getPeople(e.eid); return { event: publicEvent(e), people: joined(ps).map(p => p.name) }; },

  async salt(b) {
    const e = await getEvent(b.eid);
    if (b.role === 'ref') { if (!e.refClaimed) throw err(404, 'No referee has claimed this event yet.'); return { salt: e.refSalt }; }
    const p = findByName(joined(await getPeople(e.eid)), b.name);
    if (!p) throw err(404, 'No one by that name has joined this event. Check the spelling.');
    const reset = p.salt.startsWith(RESET);
    return { salt: reset ? p.salt.slice(RESET.length) : p.salt, name: p.name, reset };
  },

  // One passphrase for every role: the browser derives the same secret from it, and this finds
  // every role in the event that it unlocks (organiser, referee, participant).
  async whoami(b) {
    const e = await getEvent(b.eid), a = blob(b.auth, 200), h = sha(a), out = { org: false, ref: null, person: null };
    if (same(sha(sha(a + ':org')), e.orgHash)) out.org = true;
    if (e.refClaimed && same(h, e.refAuthHash)) out.ref = { key: e.refKey };
    const p = joined(await getPeople(e.eid)).find(q => same(h, q.authHash));
    if (p) out.person = { name: p.name, key: p.key, reset: p.salt.startsWith(RESET) };
    return out;
  },

  async join(b) {
    const ds = await ensureDS(), e = await getEvent(b.eid);
    if (e.status !== 'open') throw err(409, 'Sign-ups for this event are closed.');
    const name = clean(b.name, 40); if (!name) throw err(400, 'Enter your name.');
    const ps = await getPeople(e.eid);
    if (findByName(ps, name)) throw err(409, 'Someone called “' + name + '” is already in this event. Add an initial, or sign in if it\'s you.');
    const ah = sha(blob(b.auth, 200));
    if (joined(ps).some(q => same(ah, q.authHash))) throw err(409, 'That passphrase is already taken in this event. Tap “Show me another”.');
    await createRow(ds.people, {
      Name: title(name), 'Event ID': rt(e.eid), Wishlist: rt(clean(b.wish, 2400)), Status: sel('joined'), Revealed: cb(false),
      'Auth hash': rt(sha(blob(b.auth, 200))), Salt: rt(blob(b.salt, 100)), Pub: rt(blob(b.pub, 400)), Key: rt(blob(b.key, 2000))
    });
    return { ok: true, name };
  },

  async me(b) {
    const { e, p, ps } = await personAuth(b), rel = isOut(e);
    return { event: publicEvent(e), name: p.name, wish: p.wish, key: p.key, revealed: p.revealed, match: rel ? p.match : null, waiting: rel && !p.match, reset: p.salt.startsWith(RESET),
      wishes: rel ? Object.fromEntries(joined(ps).map(q => [q.name, q.wish])) : null };
  },
  async wish(b) { const { p } = await personAuth(b); await updateRow(p.pid, { Wishlist: rt(clean(b.wish, 2400)) }); return { ok: true }; },
  async leave(b) { const { e, p } = await personAuth(b); if (e.status !== 'open') throw err(409, 'Sign-ups are locked, so ask the organiser to remove you.'); await trashRow(p.pid); return { ok: true }; },
  // The signed-in person swaps to a new passphrase. Their key pair stays the same, so their match still opens.
  async repass(b) {
    const { p } = await personAuth(b);
    await updateRow(p.pid, { 'Auth hash': rt(sha(blob(b.newAuth, 200))), Salt: rt(blob(b.salt, 100)), Key: rt(blob(b.key, 2000)) });
    return { ok: true };
  },
  async revealed(b) { const { e, p } = await personAuth(b); if (isOut(e) && !p.revealed) await updateRow(p.pid, { Revealed: cb(true) }); return { ok: true }; },

  async org(b) {
    const e = await orgAuth(b), ps = await getPeople(e.eid);
    return { event: publicEvent(e), excl: e.excl, draw: e.draw, people: ps.map(p => ({ id: p.pid, name: p.name, status: p.status, wish: p.wish, revealed: p.revealed, reset: p.salt.startsWith(RESET) })) };
  },
  async orgSave(b) {
    const e = await orgAuth(b);
    const name = clean(b.name, 80); if (!name) throw err(400, 'The event needs a name.');
    await updateRow(e.pid, { Name: title(name), Budget: rt(clean(b.budget, 30)), Date: date(validDate(b.date)), Message: rt(clean(b.note, 400)) });
    return { ok: true };
  },
  async orgExcl(b) {
    const e = await orgAuth(b); pre(e);
    const names = new Set(joined(await getPeople(e.eid)).map(p => p.name));
    const list = (Array.isArray(b.excl) ? b.excl : []).slice(0, 60).filter(x => names.has(x?.a) && names.has(x?.b) && x.a !== x.b).map(x => ({ a: x.a, b: x.b }));
    await updateRow(e.pid, { Exclusions: rt(JSON.stringify(list)) });
    return { ok: true };
  },
  // Replace the organiser's secret, e.g. with one derived from an organiser passphrase.
  async orgSetPass(b) {
    const e = await orgAuth(b);
    await updateRow(e.pid, { 'Org hash': rt(sha(blob(b.newOt, 200))) });
    return { ok: true };
  },
  // Give someone a fresh passphrase (made in the organiser's browser). Their name and wishlist stay.
  // After the draw their old match can't be opened with the new key, so it is cleared and the
  // referee's browser re-sends it once they've chosen their own passphrase.
  async orgReset(b) {
    const e = await orgAuth(b);
    const p = joined(await getPeople(e.eid)).find(q => q.pid === b.id); if (!p) throw err(404, 'That person is no longer in the event.');
    await updateRow(p.pid, { 'Auth hash': rt(sha(blob(b.auth, 200))), Salt: rt(RESET + blob(b.salt, 100)), Pub: rt(blob(b.pub, 400)), Key: rt(blob(b.key, 2000)),
      ...(drawnOrLater(e) ? { Match: rt('') } : {}) });
    return { ok: true, resend: drawnOrLater(e) };
  },
  async orgRemove(b) {
    const e = await orgAuth(b); pre(e);
    const p = (await getPeople(e.eid)).find(q => q.pid === b.id); if (!p) throw err(404, 'That person is no longer in the event.');
    await updateRow(p.pid, { Status: sel('removed') });
    await updateRow(e.pid, { Exclusions: rt(JSON.stringify(e.excl.filter(x => x.a !== p.name && x.b !== p.name))) });
    return { ok: true };
  },
  async orgStatus(b) {
    const e = await orgAuth(b);
    if (b.to === 'locked') {
      if (e.status !== 'open') throw err(409, 'Sign-ups are already locked.');
      if (joined(await getPeople(e.eid)).length < 3) throw err(409, 'You need at least 3 people.');
      if (!e.refClaimed) throw err(409, 'Your referee needs to accept their invite first.');
    } else if (b.to === 'open') { if (e.status !== 'locked') throw err(409, 'Sign-ups can only reopen before the draw.'); }
    else if (b.to === 'done') { if (e.status !== 'released') throw err(409, 'You can mark it done once the matches are out.'); }
    else if (b.to === 'released') { if (e.status !== 'done') throw err(409, 'This exchange is not marked as done.'); }
    else throw err(400, 'Unknown change.');
    await updateRow(e.pid, { Status: sel(b.to) });
    return { ok: true };
  },
  async orgNewCode(b) {
    const e = await orgAuth(b); pre(e);
    const code = rid(10).toUpperCase();
    await updateRow(e.pid, { 'Ref code hash': rt(sha(e.eid + ':' + code)), 'Referee claimed': cb(false), 'Ref auth hash': rt(''), 'Ref salt': rt(''), 'Ref pub': rt(''), 'Ref key': rt(''),
      'Referee mode': sel(b.self ? 'self' : 'invite'), ...(e.status === 'locked' ? { Status: sel('open') } : {}) });
    return { code };
  },
  async orgDelete(b) {
    const e = await orgAuth(b);
    for (const p of await getPeople(e.eid)) await trashRow(p.pid);
    await trashRow(e.pid);
    return { ok: true };
  },

  async refClaim(b) {
    const e = await getEvent(b.eid); pre(e);
    if (e.refClaimed) throw err(409, 'Someone has already accepted the referee role for this event. If that wasn\'t you, tell the organiser.');
    if (!same(sha(e.eid + ':' + String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '')), e.refCodeHash)) throw err(403, 'This referee invite is no longer valid. Ask the organiser for a new one.');
    await updateRow(e.pid, { 'Referee claimed': cb(true), 'Ref auth hash': rt(sha(blob(b.auth, 200))), 'Ref salt': rt(blob(b.salt, 100)), 'Ref pub': rt(blob(b.pub, 400)), 'Ref key': rt(blob(b.key, 2000)) });
    return { ok: true };
  },
  async ref(b) {
    const e = await refAuth(b), ps = joined(await getPeople(e.eid));
    return { event: publicEvent(e), key: e.refKey, excl: e.excl, draw: e.draw, refList: e.refList || null,
      people: ps.map(p => ({ id: p.pid, name: p.name, pub: p.pub, wish: p.wish, revealed: p.revealed, hasMatch: !!p.match, reset: p.salt.startsWith(RESET) })) };
  },
  async refDraw(b) {
    const e = await refAuth(b);
    if (!['locked', 'drawn'].includes(e.status)) throw err(409, isOut(e) ? 'The matches are already released.' : 'Sign-ups need to be locked first.');
    const ps = joined(await getPeople(e.eid)), round = (e.draw?.round || 0) + 1;
    if (+b.round !== round) throw err(409, 'The draw changed while you were working. Reload and try again.');
    const seals = b.seals && typeof b.seals === 'object' ? b.seals : {};
    const ids = ps.map(p => p.pid);
    if (Object.keys(seals).length !== ids.length || !ids.every(id => typeof seals[id] === 'string')) throw err(409, 'Someone joined or left during the draw. Reload and run it again.');
    for (const id of ids) blob(seals[id], 1500);
    for (let i = 0; i < ps.length; i += 3) await Promise.all(ps.slice(i, i + 3).map(p => updateRow(p.pid, { Match: rt(seals[p.pid]), Revealed: cb(false) })));
    const c = b.checks || {}, checks = { gives: !!c.gives, gets: !!c.gets, noSelf: !!c.noSelf, excl: !!c.excl, keys: true };
    const at = Date.now(), log = [...(e.draw?.log || []), { round, at }].slice(-20);
    await updateRow(e.pid, { Draw: rt(JSON.stringify({ round, at, n: ids.length, checks, log })), 'Ref list': rt(blob(b.refList, 40000)), Status: sel('drawn') });
    return { ok: true, round };
  },
  // Re-send matches to people whose passphrase was reset after the draw (only fills empty matches).
  async refReseal(b) {
    const e = await refAuth(b);
    if (!drawnOrLater(e)) throw err(409, 'There is no draw yet.');
    const ps = joined(await getPeople(e.eid)), seals = b.seals && typeof b.seals === 'object' ? b.seals : {};
    let n = 0;
    for (const [id, s] of Object.entries(seals).slice(0, 200)) {
      const p = ps.find(q => q.pid === id);
      if (!p || p.match || p.salt.startsWith(RESET)) continue;
      await updateRow(p.pid, { Match: rt(blob(s, 1500)), Revealed: cb(false) }); n++;
    }
    return { ok: true, n };
  },
  async refRelease(b) {
    const e = await refAuth(b);
    if (e.status !== 'drawn') throw err(409, 'There is no draw waiting to be released.');
    if (!Object.values(e.draw?.checks || {}).every(Boolean)) throw err(409, 'A check failed. Re-draw before releasing.');
    await updateRow(e.pid, { Status: sel('released') });
    return { ok: true };
  }
};

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
  if (req.method === 'GET') b = { action: req.query?.action === 'health' ? 'health' : '' };
  else if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const fn = A[b?.action];
  if (!fn) return res.status(400).json({ error: 'Unknown action.' });
  try { res.status(200).json(await fn(b)); }
  catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong on the server: ' + e.message, ...(e.detail ? { detail: e.detail } : {}) }); }
};
module.exports._test = { A, reset: () => { DS = null; } };
