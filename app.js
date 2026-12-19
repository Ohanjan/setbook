(() => {
  'use strict';

  // ---------- helpers ----------
  const KEY = 'setbook.v1';
  const LB = 2.2046226218;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/e?s$/, '');
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const r2 = (n) => Math.round(n * 100) / 100;
  const fmt = (n) => String(r2(n));
  const parseNum = (s) => parseFloat(String(s).replace(',', '.').trim());
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const fmtDate = (iso, long) => {
    const d = new Date(iso + 'T00:00:00');
    const opts = { weekday: 'short', day: 'numeric', month: 'short' };
    if (long || d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(LOC(), opts);
  };
  // Dates follow the app's language (i18n/i18n.js); in English they keep the browser's own format
  const LOC = () => (window.SETBOOK_I18N && window.SETBOOK_I18N.lang === 'cs' ? 'cs-CZ' : undefined);
  const e1rm = (w, r) => (r <= 0 ? 0 : r === 1 ? w : w * (1 + r / 30));

  const ICON = {
    back: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12 4l-6 6 6 6"/></svg>',
    x: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg>',
    plus: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>',
    right: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 4l6 6-6 6"/></svg>',
    scan: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 7V4h3M14 4h3v3M17 13v3h-3M6 16H3v-3M6 7v6M9 7v6M12 7v6M15 7v6"/></svg>',
  };

  // ---------- account state ----------
  // Signed out, data lives under KEY. Signed in, each account has its own copy under KEY + '.u<id>',
  // which also holds the outbox of changes waiting to reach the server.
  const WHO = 'setbook.who';
  const TERMS_VERSION = '2026-12-19'; // privacy.html and terms.html; sent at sign-up and stored as the consent record
  // Accounts live on Supabase. The publishable key is meant to be public: the database's row-level security
  // decides what each signed-in user can read and change (see supabase/schema.sql).
  const SB_URL = 'https://atqevtcnlqlmzwsjirqo.supabase.co';
  const SB_KEY = 'sb_publishable_DwginlgweBydWOW0R6Bd4w_Bxiot7fH';
  const AUTH = 'setbook.auth';
  // Where links in Setbook's emails send people back to: this page, with no #route.
  // Supabase only honours it if it is on the project's Redirect URLs list (Authentication > URL Configuration).
  const SITE_URL = location.origin + location.pathname;
  const withRedirect = (path) => `${path}${path.includes('?') ? '&' : '?'}redirect_to=${encodeURIComponent(SITE_URL)}`;
  const acct = {
    api: true,         // accounts are available (the Supabase project is configured)
    user: null,        // { id, username, displayName, share, gym, ... }
    offline: false,
    syncing: false,
    lastSync: 0,
    error: '',
  };
  try { acct.user = JSON.parse(localStorage.getItem(WHO)) || null; } catch (e) { acct.user = null; }
  const storeKey = () => (acct.user ? `${KEY}.u${acct.user.id}` : KEY);

  // ---------- storage ----------
  function load(key = storeKey()) {
    try {
      const d = JSON.parse(localStorage.getItem(key));
      if (d && d.v === 1) return { unit: 'kg', sessions: [], custom: [], prefs: {}, outbox: [], rev: 0, ...d };
    } catch (e) { /* fall through */ }
    return { v: 1, unit: 'kg', sessions: [], custom: [], prefs: {}, outbox: [], rev: 0 };
  }
  let db = load();
  function save() {
    try { localStorage.setItem(storeKey(), JSON.stringify(db)); return true; }
    catch (e) { toast('Could not save. Browser storage is full or blocked.'); return false; }
  }

  // Queue a change for the server. k: 's' session, 'c' custom exercise, 'p' exercise settings, 'u' unit.
  // d is the item, or null to delete it. A newer change to the same item replaces the queued one.
  function queue(k, id, d) {
    if (!acct.user) return;
    db.outbox = db.outbox.filter((o) => !(o.k === k && o.id === id));
    db.outbox.push({ k, id, d: d ?? null, mt: Date.now() });
    scheduleSync();
  }
  const sessionOut = (s) => ({ ex: s.ex, exName: s.exName || '', date: s.date, sets: s.sets, rir: s.rir ?? null, note: s.note || '', t: s.t || Date.now() });
  const customOut = (c) => ({ name: c.name, group: c.group, equip: c.equip, kind: c.kind, ...(c.rate ? { rate: c.rate } : {}), ...(c.sec ? { sec: c.sec } : {}), ...(c.mm ? { mm: c.mm } : {}) });
  const toU = (kg) => (db.unit === 'kg' ? kg : kg * LB);
  const fromU = (v) => (db.unit === 'kg' ? v : v / LB);
  // Display rounding: kg to 0.01, lb to the nearest 0.5 (so 60 kg shows as 132.5 lb, not 132.28)
  const nice = (v) => (db.unit === 'kg' ? r2(v) : Math.round(v * 2) / 2);

  // ---------- exercise index ----------
  const GROUPS = ['Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps', 'Forearms', 'Quads', 'Hamstrings', 'Glutes', 'Calves', 'Core', 'Full body', 'Cardio'];
  const EQUIP = ['Barbell', 'Dumbbell', 'Cable', 'Machine', 'Smith machine', 'Kettlebell', 'Band', 'Bodyweight', 'Other'];
  const SOURCES = [
    ['all', 'All'], ['classic', 'Classic'], ['research', 'Research-backed'],
    ['trending', 'Trending'], ['library', 'Open library'], ['custom', 'Mine'],
  ];
  const KIND = { c: 'Compound', i: 'Isolation', b: 'Bodyweight' };
  const LOWER = new Set(['Quads', 'Hamstrings', 'Glutes', 'Full body']);

  let EX = [];
  let BY_ID = new Map();
  function buildIndex() {
    const seen = new Set();
    EX = [];
    for (const c of window.CURATED || []) {
      seen.add(norm(c.n));
      EX.push({ id: 'c-' + slug(c.n), name: c.n, group: c.m, sec: c.s || '', equip: c.e, kind: c.k, src: c.src, cue: c.cue || '', why: c.why || '' });
    }
    for (const u of db.custom) {
      seen.add(norm(u.name));
      EX.push({ ...u, src: 'custom', cue: '', why: '' });
    }
    for (const w of window.LIBRARY || []) {
      if (seen.has(norm(w.n))) continue;
      seen.add(norm(w.n));
      EX.push({ id: w.id, name: w.n, group: w.m, sec: w.s || '', equip: w.e, kind: w.k, src: 'library', cue: '', why: '' });
    }
    // Sessions logged against an exercise that no longer exists keep a placeholder so history is never lost
    for (const s of db.sessions) {
      if (!EX.some((e) => e.id === s.ex)) EX.push({ id: s.ex, name: s.exName || 'Removed exercise', group: 'Other', sec: '', equip: 'Other', kind: 'c', src: 'custom', cue: '', why: '', orphan: true });
    }
    for (const e of EX) {
      e.hay = `${e.name} ${e.group} ${e.sec} ${e.equip}`.toLowerCase();
      const cs = window.SETBOOK_I18N ? window.SETBOOK_I18N.hay(e) : '';
      if (cs) e.hay += ' ' + cs; // Czech muscle and equipment names find the exercise too
    }
    BY_ID = new Map(EX.map((e) => [e.id, e]));
  }

  // ---------- per-exercise settings ----------
  function defaultInc(ex) {
    const lower = LOWER.has(ex.group);
    const kg = { Barbell: lower ? 5 : 2.5, Dumbbell: 2, Cable: 2.5, Machine: 5, 'Smith machine': 2.5, Kettlebell: 4, Band: 2.5, Bodyweight: 2.5, Other: 2.5 };
    const lb = { Barbell: lower ? 10 : 5, Dumbbell: 5, Cable: 5, Machine: 10, 'Smith machine': 5, Kettlebell: 10, Band: 5, Bodyweight: 5, Other: 5 };
    return (db.unit === 'kg' ? kg : lb)[ex.equip] ?? (db.unit === 'kg' ? 2.5 : 5);
  }
  function defaultRange(ex) {
    return ex.kind === 'c' ? [6, 10] : ex.kind === 'b' ? [8, 15] : [10, 15];
  }
  function prefs(ex) {
    const p = db.prefs[ex.id] || {};
    const [lo, hi] = defaultRange(ex);
    return {
      lo: p.lo ?? lo,
      hi: p.hi ?? hi,
      inc: p.inc != null && p.incUnit === db.unit ? p.inc : defaultInc(ex),
    };
  }

  // ---------- sessions ----------
  const sessionsFor = (id) => db.sessions.filter((s) => s.ex === id).sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t);
  const bestE1 = (s) => Math.max(0, ...s.sets.map((x) => e1rm(x.w, x.r)));
  const topWeight = (s) => Math.max(...s.sets.map((x) => x.w));

  function setsSummary(sets) {
    // "60 × 10, 10, 9; 50 × 12"
    const parts = [];
    for (const s of sets) {
      const w = nice(toU(s.w));
      const last = parts[parts.length - 1];
      if (last && last.w === w) last.reps.push(s.r);
      else parts.push({ w, reps: [s.r] });
    }
    return parts.map((p) => (p.w === 0 ? `BW × ${p.reps.join(', ')}` : `${fmt(p.w)} × ${p.reps.join(', ')}`)).join('; ');
  }

  // ---------- progression ----------
  // Double progression: stay at a weight until every top set reaches the top of the rep range, then add one step.
  function suggest(ex, hist) {
    if (!hist.length) return null;
    const { lo, hi, inc } = prefs(ex);
    const u = db.unit;
    const last = hist[0];
    const sets = last.sets.map((s) => ({ w: nice(toU(s.w)), r: s.r }));
    const W = Math.max(...sets.map((s) => s.w));
    const top = sets.filter((s) => Math.abs(s.w - W) < 0.01);
    const n = top.length;
    const easy = last.rir != null && last.rir >= 3;
    const plural = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;

    if (W === 0) {
      if (top.every((s) => s.r >= hi)) {
        return { w: inc, reps: top.map(() => lo), dir: 'up', text: `Every set reached ${hi} reps. Add ${fmt(inc)} ${u} (a belt, vest or dumbbell) and start again from ${lo}, or move to a harder variation.` };
      }
      return { w: 0, reps: top.map((s) => Math.min(hi, s.r + (easy ? 2 : 1))), dir: 'reps', text: `Beat last time by ${easy ? 'two reps' : 'one rep'} per set. Once every set reaches ${hi}, add weight.` };
    }

    if (top.every((s) => s.r >= hi)) {
      const step = easy ? inc * 2 : inc;
      const w = r2(W + step);
      return {
        w, reps: top.map(() => lo), dir: 'up',
        text: `${n === 1 ? 'Your set' : `All ${n} sets`} reached ${hi} reps at ${fmt(W)} ${u}${easy ? ' with reps to spare' : ''}. Go up ${fmt(step)} ${u} and build from ${lo} reps again.`,
      };
    }

    const below = top.filter((s) => s.r < lo).length;
    if (below === 0) {
      return {
        w: W, reps: top.map((s) => Math.min(hi, s.r + (easy ? 2 : 1))), dir: 'reps',
        text: `You're inside your ${lo}–${hi} range. Stay at ${fmt(W)} ${u} and add ${easy ? 'two reps' : 'a rep'} where you can. When every set hits ${hi}, the weight goes up.`,
      };
    }

    const prev = hist[1];
    let prevMiss = false;
    if (prev) {
      const pw = nice(toU(topWeight(prev)));
      prevMiss = pw >= W - 0.01 && prev.sets.some((s) => Math.abs(nice(toU(s.w)) - pw) < 0.01 && s.r < lo);
    }
    if (prevMiss && below >= Math.ceil(n / 2)) {
      let w = r2(Math.round((W * 0.9) / inc) * inc);
      if (w >= W) w = r2(W - inc);
      w = Math.max(w, inc);
      const mid = Math.round((lo + hi) / 2);
      return { w, reps: top.map(() => mid), dir: 'down', text: `Two sessions in a row with sets under ${lo} reps at this weight. Drop about 10% to ${fmt(w)} ${u}, aim for ${mid} reps, and build back up from there.` };
    }
    return {
      w: W, reps: top.map((s) => Math.max(lo, s.r)), dir: 'hold',
      text: `${below} of ${plural(n, 'set')} fell under ${lo} reps. Keep ${fmt(W)} ${u} and get every set to at least ${lo} before adding weight.`,
    };
  }

  // ---------- UI state ----------
  const ui = { q: '', src: 'all', group: '', equip: '', limit: 60, view: 'train', exId: null };
  const drafts = {}; // exId -> { date, sets:[{w,r,target}], rir, note }

  function draftFor(ex) {
    if (drafts[ex.id]) return drafts[ex.id];
    const hist = sessionsFor(ex.id);
    const sug = suggest(ex, hist);
    let sets;
    if (sug) {
      sets = sug.reps.map((r) => ({ w: sug.w ? fmt(sug.w) : '', r: '', target: r }));
      // keep lighter back-off sets from last time
      const W = topWeight(hist[0]);
      for (const s of hist[0].sets) if (s.w < W - 0.001) sets.push({ w: fmt(nice(toU(s.w))), r: '', target: s.r });
    } else {
      sets = [0, 1, 2].map(() => ({ w: '', r: '', target: null }));
    }
    drafts[ex.id] = { date: today(), sets, rir: null, note: '' };
    return drafts[ex.id];
  }

  // ---------- personal record moment ----------
  // A red plate stamped PR drops in for a couple of seconds. Screen readers get the same words through the toast region.
  let prTimer;
  function prMoment(name, what, from) {
    document.querySelector('.pr-moment')?.remove();
    const el = document.createElement('div');
    el.className = 'pr-moment';
    el.innerHTML = `<div class="pr-card" role="presentation">
        <span class="pr-plate" aria-hidden="true"><b>PR</b></span>
        <div><p class="pr-kicker">New personal record</p><p class="pr-what">${esc(what)}</p><p class="pr-from"><span translate="no">${esc(name)}</span>, ${esc(from)}</p></div>
      </div>`;
    el.addEventListener('click', () => el.remove());
    document.body.appendChild(el);
    // Announce it without showing the toast too: the card already says it on screen
    const t = $('#toast'); t.classList.remove('show'); t.textContent = `New personal record on ${name}: ${what}, ${from}.`;
    clearTimeout(prTimer);
    prTimer = setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 2800);
  }

  // ---------- toast ----------
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  // ---------- library list ----------
  function filtered() {
    const tokens = ui.q.toLowerCase().split(/\s+/).filter(Boolean);
    const q = tokens.join(' ');
    const out = [];
    for (const e of EX) {
      if (e.orphan) continue;
      if (ui.src !== 'all' && e.src !== ui.src) continue;
      if (ui.group && e.group !== ui.group) continue;
      if (ui.equip && e.equip !== ui.equip) continue;
      let score = 0;
      if (tokens.length) {
        if (!tokens.every((t) => e.hay.includes(t))) continue;
        const name = e.name.toLowerCase();
        score = name.startsWith(q) ? 0 : name.includes(q) ? 1 : tokens.every((t) => name.includes(t)) ? 2 : 3;
      }
      out.push([score + (e.src === 'library' ? 0.5 : 0), e]);
    }
    out.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name));
    return out.map((x) => x[1]);
  }

  function lastFor(id) {
    let best = null;
    for (const s of db.sessions) if (s.ex === id && (!best || s.date > best.date || (s.date === best.date && s.t > best.t))) best = s;
    return best;
  }

  function rowHtml(e, inRecent) {
    const last = lastFor(e.id);
    let right = '';
    if (last) {
      const w = nice(toU(topWeight(last)));
      const reps = Math.max(...last.sets.filter((s) => Math.abs(nice(toU(s.w)) - w) < 0.01).map((s) => s.r));
      right = `<span class="row-last">${w ? fmt(w) + ' × ' + reps : reps + ' reps'}</span>`;
    } else if (e.src === 'research' || e.src === 'trending' || e.src === 'custom') {
      right = `<span class="tag tag-${e.src}">${e.src === 'research' ? 'Research' : e.src === 'trending' ? 'Trending' : 'Mine'}</span>`;
    }
    const cur = ui.exId === e.id && !inRecent ? ' aria-current="true"' : '';
    return `<a class="row" href="#/ex/${encodeURIComponent(e.id)}"${cur}>
      <span class="row-main"><span class="row-name" translate="no">${esc(e.name)}</span><span class="row-meta">${esc(e.group)}, ${esc(e.equip.toLowerCase())}</span></span>${right}</a>`;
  }

  function renderList() {
    const list = $('#list');
    const items = filtered();
    const noFilters = !ui.q && ui.src === 'all' && !ui.group && !ui.equip;
    let html = '';

    if (noFilters) {
      const seen = new Set();
      const recent = [...db.sessions].sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t)
        .filter((s) => !seen.has(s.ex) && seen.add(s.ex) && BY_ID.has(s.ex)).slice(0, 5);
      if (recent.length) {
        html += `<h3 class="list-label">Recent</h3>` + recent.map((s) => rowHtml(BY_ID.get(s.ex), true)).join('');
        html += `<h3 class="list-label">All exercises <span>${items.length.toLocaleString(LOC())}</span></h3>`;
      } else {
        html += `<h3 class="list-label">${items.length.toLocaleString(LOC())} exercises</h3>`;
      }
    } else {
      html += `<h3 class="list-label">${items.length ? `${items.length.toLocaleString(LOC())} match${items.length === 1 ? '' : 'es'}` : 'No matches'}</h3>`;
    }

    html += items.slice(0, ui.limit).map((e) => rowHtml(e)).join('');
    if (items.length > ui.limit) {
      html += `<button type="button" class="more" data-act="more">Show ${Math.min(60, items.length - ui.limit)} more</button>`;
    }
    const custom = ui.q.trim()
      ? `Can't find it? <button type="button" class="link" data-act="custom" data-name="${esc(ui.q.trim())}">Add “${esc(ui.q.trim())}” as your own exercise</button>`
      : `Missing something? <button type="button" class="link" data-act="custom">Add your own exercise</button>`;
    html += `<p class="list-foot">${custom}</p>`;
    list.innerHTML = html;
  }

  function renderFilters() {
    $('#src-chips').innerHTML = SOURCES.map(([k, label]) =>
      `<button type="button" class="chip" data-src="${k}" aria-pressed="${ui.src === k}">${label}</button>`).join('');
    $('#f-group').innerHTML = `<option value="">All muscles</option>` + GROUPS.map((g) => `<option${ui.group === g ? ' selected' : ''}>${g}</option>`).join('');
    $('#f-equip').innerHTML = `<option value="">All equipment</option>` + EQUIP.map((g) => `<option${ui.equip === g ? ' selected' : ''}>${g}</option>`).join('');
  }

  // ---------- detail ----------
  function chartSvg(hist) {
    const pts = hist.slice(0, 40).reverse();
    if (pts.length < 2) return '';
    const bw = pts.every((s) => topWeight(s) === 0);
    const vals = pts.map((s) => (bw ? s.sets.reduce((a, x) => a + x.r, 0) : r2(toU(bestE1(s)))));
    const prs = prSessions();
    // Match the viewBox to the real width so dots stay round
    const W = Math.max(280, Math.round(($('#detail').clientWidth || 640) - 2 * parseFloat(getComputedStyle($('#detail')).paddingLeft || 0)));
    const H = 220, pl = 44, pr = 16, pt = 22, pb = 28;
    let min = Math.min(...vals), max = Math.max(...vals);
    if (max - min < 1) { min -= 1; max += 1; }
    const pad = (max - min) * 0.08;
    const lo = min - pad, hi = max + pad;
    const x = (i) => pl + (i * (W - pl - pr)) / (pts.length - 1);
    const y = (v) => pt + (1 - (v - lo) / (hi - lo)) * (H - pt - pb);
    const line = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const area = `${x(0).toFixed(1)},${(H - pb).toFixed(1)} ${line} ${x(vals.length - 1).toFixed(1)},${(H - pb).toFixed(1)}`;
    const bestI = vals.lastIndexOf(Math.max(...vals));
    const unitWord = bw ? 'reps' : db.unit;
    const dots = vals.map((v, i) => {
      const isPr = prs.has(pts[i].id);
      return `<circle class="${isPr ? 'pr' : ''}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${isPr ? 4.5 : 3}"><title>${fmtDate(pts[i].date)}: ${fmt(Math.round(v * 10) / 10)} ${unitWord}${isPr ? ', personal record' : ''}</title></circle>`;
    }).join('');
    const ticks = [max, (max + min) / 2, min].map((v) => `<line class="grid" x1="${pl}" x2="${W - pr}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="tick" x="${pl - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${fmt(Math.round(v))}</text>`).join('');
    const bx = x(bestI), by = y(vals[bestI]);
    const anchor = bx > W - 90 ? 'end' : bx < pl + 60 ? 'start' : 'middle';
    const label = bw ? 'Total reps per session' : `Estimated 1-rep max (${db.unit})`;
    const diff = vals[vals.length - 1] - vals[0];
    const change = diff === 0 ? 'no change' : `${diff > 0 ? '+' : '−'}${fmt(Math.abs(Math.round(diff * 10) / 10))} ${unitWord} since ${fmtDate(pts[0].date)}`;
    const nPr = pts.filter((s) => prs.has(s.id)).length;
    return `<figure class="chart">
      <figcaption><span>${label}</span><span class="chart-change ${diff > 0 ? 'pos' : ''}">${change}</span></figcaption>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${label}, ${pts.length} sessions, best ${fmt(Math.round(vals[bestI] * 10) / 10)} ${unitWord}">
        ${ticks}
        <polygon class="area" points="${area}"/>
        <polyline points="${line}"/>${dots}
        <text class="best" x="${bx.toFixed(1)}" y="${(by - 11).toFixed(1)}" text-anchor="${anchor}">Best ${fmt(Math.round(vals[bestI] * 10) / 10)}</text>
        <text class="tick" x="${pl}" y="${H - 8}">${fmtDate(pts[0].date)}</text>
        <text class="tick" x="${W - pr}" y="${H - 8}" text-anchor="end">${fmtDate(pts[pts.length - 1].date)}</text>
      </svg>
      <div class="chart-scale"><span>${nPr ? `<span class="pr-key"></span>${nPr} personal record${nPr === 1 ? '' : 's'}` : 'No personal records yet'}</span><span>Last ${pts.length} sessions</span></div>
    </figure>`;
  }

  function planControl(ex) {
    const days = planDays();
    const on = days.filter((d) => d.items.some((it) => it.ex === ex.id));
    return `<div class="plan-ctl">
      ${on.length ? `<span class="in-plan">In your plan on ${on.map((d) => esc(d.name)).join(' and ')}</span>` : ''}
      <label class="sr" for="plan-add-ex">Add ${esc(ex.name)} to a plan day</label>
      <select class="mini-select" id="plan-add-ex" data-plan-add="${esc(ex.id)}">
        <option value="">${on.length ? 'Add to another day…' : 'Add to plan…'}</option>
        ${days.filter((d) => !on.includes(d)).map((d) => `<option value="${esc(d.id)}" translate="no">${esc(d.name)}</option>`).join('')}
        ${days.length < 7 ? '<option value="new">New day</option>' : ''}
      </select>
    </div>`;
  }

  // Home: today's plan day with the next target for each exercise, or a nudge to build a plan.
  const home = { day: null };
  // ---------- home dashboard (the start page: #/ with no exercise open) ----------
  function renderEmptyDetail() {
    const days = planDays();
    const all = db.sessions;
    const todayIso = today();
    if (!all.length && !days.length) return renderStartDetail();

    // Which plan day to show: the one you picked, else the day after the last one you trained, else the first
    let day = days.find((d) => d.id === home.day);
    if (!day && days.length) {
      const lastDate = all.reduce((m, s) => (s.date > m ? s.date : m), '');
      const lastDay = days.findIndex((d) => d.items.some((it) => all.some((s) => s.ex === it.ex && s.date === lastDate)));
      day = lastDate === todayIso && lastDay >= 0 ? days[lastDay] : days[(lastDay + 1) % days.length] || days[0];
    }
    if (day) home.day = day.id;

    const mon = mondayOf(new Date());
    const monIso = isoDay(mon);
    const trained = new Set(all.map((s) => s.date));
    const week = [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const d = addDays(mon, i);
      const iso = isoDay(d);
      const state = iso === todayIso ? (trained.has(iso) ? 'done today' : 'today') : iso > todayIso ? 'future' : trained.has(iso) ? 'done' : 'rest';
      return `<li class="wd wd-${state.replace(' ', '-')}" title="${fmtDate(iso)}: ${trained.has(iso) ? 'trained' : iso > todayIso ? 'coming up' : 'rest'}">
          <span class="wd-name">${d.toLocaleDateString(LOC(), { weekday: 'narrow' })}</span>
          <span class="wd-plate" aria-hidden="true"></span>
          <span class="sr">${fmtDate(iso)}, ${trained.has(iso) ? 'trained' : iso > todayIso ? 'coming up' : 'rest day'}</span>
        </li>`;
    }).join('');
    const streak = weekStreak();
    const setsIn = (from, to) => all.reduce((a, s) => a + (s.date >= from && s.date <= to ? s.sets.length : 0), 0);
    const thisWeek = setsIn(monIso, todayIso);
    const lastWeek = setsIn(isoDay(addDays(mon, -7)), isoDay(addDays(mon, -1)));
    const sessionsThisWeek = new Set(all.filter((s) => s.date >= monIso).map((s) => s.date)).size;
    const tonnage = all.reduce((a, s) => a + (s.date >= monIso ? s.sets.reduce((b, x) => b + x.w * x.r, 0) : 0), 0);

    // Today's workout from the plan
    let workout = '';
    if (day) {
      let doneN = 0, firstOpen = null;
      const rows = day.items.map((it) => {
        const ex = BY_ID.get(it.ex);
        if (!ex) return '';
        const hist = sessionsFor(ex.id);
        const sug = suggest(ex, hist);
        const doneToday = hist[0] && hist[0].date === todayIso;
        if (doneToday) doneN++; else if (!firstOpen) firstOpen = ex;
        const target = sug ? (sug.w ? `${fmt(sug.w)} ${db.unit} × ${sug.reps[0]}` : `${sug.reps[0]} reps`) : 'First time';
        return `<li${doneToday ? ' class="done"' : ''}><a href="#/ex/${encodeURIComponent(ex.id)}">
          <span class="today-check" aria-hidden="true"></span>
          <span class="today-name" translate="no">${esc(ex.name)}</span>
          <span class="today-sets">${it.sets} sets${doneToday ? ', logged today' : ''}</span>
          <span class="today-target${sug && !doneToday ? '' : ' quiet'}">${doneToday ? 'Done' : esc(target)}</span>
        </a></li>`;
      }).join('');
      const n = day.items.length;
      workout = `<section class="dash-card workout">
          <div class="workout-head">
            <div>
              <p class="dash-kicker">${doneN === n && n ? 'Workout done' : 'Today’s workout'}</p>
              <h2 translate="no">${esc(day.name)}</h2>
            </div>
            ${n ? `<p class="workout-count"><b>${doneN}</b> of ${n} done</p>` : ''}
          </div>
          ${n ? `<div class="workout-progress" aria-hidden="true"><span style="width:${(doneN / n) * 100}%"></span></div>` : ''}
          ${days.length > 1 ? `<div class="seg day-pick" role="group" aria-label="Plan day">${days.map((d) => `<button type="button" data-act="home-day" data-day="${esc(d.id)}" aria-pressed="${d.id === day.id}" translate="no">${esc(d.name)}</button>`).join('')}</div>` : ''}
          ${n ? `<ul class="today">${rows}</ul>` : `<p class="muted">No exercises on this day yet. <a href="#/plan">Edit your plan</a>.</p>`}
          <div class="workout-foot">
            ${firstOpen ? `<a class="btn primary" href="#/ex/${encodeURIComponent(firstOpen.id)}">${doneN ? 'Next' : 'Start with'}:&nbsp;<span translate="no">${esc(firstOpen.name)}</span></a>` : ''}
            <a class="link small" href="#/plan">Edit plan</a>
          </div>
        </section>`;
    } else {
      workout = `<section class="dash-card workout">
          <p class="dash-kicker">No plan yet</p>
          <h2>Build your training week</h2>
          <p class="muted">Pick a template or lay out your own days, and this card shows what to train each time you open Setbook.</p>
          <div class="workout-foot"><a class="btn primary" href="#/plan">Build a plan</a></div>
        </section>`;
    }

    // Latest personal records
    const prs = prSessions();
    const recentPr = all.filter((s) => prs.has(s.id)).sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t).slice(0, 4);
    const prList = recentPr.length ? `<section class="dash-card">
        <h2 class="dash-h">Latest personal records</h2>
        <ul class="pr-list">${recentPr.map((s) => {
          const e = BY_ID.get(s.ex);
          const w = topWeight(s) > 0;
          const val = w ? `${fmt(Math.round(toU(bestE1(s)) * 10) / 10)} ${db.unit}` : `${Math.max(...s.sets.map((x) => x.r))} reps`;
          return `<li><a href="#/ex/${encodeURIComponent(s.ex)}">
            <span class="pr-tag">PR</span>
            <span class="pr-name"><span translate="no">${esc(e ? e.name : s.exName)}</span><small>${w ? 'Estimated 1-rep max' : 'Most reps in a set'}, ${fmtDate(s.date)}</small></span>
            <span class="pr-val">${val}</span>
          </a></li>`;
        }).join('')}</ul>
      </section>` : '';

    const seen = new Set();
    const recent = [...all].sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t)
      .filter((s) => !seen.has(s.ex) && seen.add(s.ex) && BY_ID.has(s.ex)).slice(0, 4);

    $('#detail').innerHTML = `<div class="dash">
      <header class="dash-head">
        <p class="dash-date">${new Date().toLocaleDateString(LOC(), { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        <div class="dash-week">
          <ol class="week-strip" aria-label="This week">${week}</ol>
          <p class="streak"><b>${streak}</b> ${streak === 1 ? 'week' : 'weeks'} in a row</p>
        </div>
        <p class="week-line">${thisWeek
          ? `<strong>${thisWeek} set${thisWeek === 1 ? '' : 's'}</strong> over ${sessionsThisWeek} day${sessionsThisWeek === 1 ? '' : 's'} this week${tonnage ? `, ${fmt(Math.round(toU(tonnage)))} ${db.unit} lifted` : ''}.`
          : 'Nothing logged this week yet.'}${lastWeek ? ` <span class="muted">Last week: ${lastWeek} sets.</span>` : ''}</p>
      </header>
      ${workout}
      ${prList}
      ${recent.length ? `<section class="dash-card dash-resume">
        <h2 class="dash-h">Pick up where you left off</h2>
        <ul class="resume">${recent.map((s) => {
          const e = BY_ID.get(s.ex);
          return `<li><a href="#/ex/${encodeURIComponent(e.id)}"><span translate="no">${esc(e.name)}</span><span class="muted">${setsSummary(s.sets)}, ${fmtDate(s.date)}</span></a></li>`;
        }).join('')}</ul>
      </section>` : ''}
    </div>`;
  }

  // First visit: nothing logged and no plan
  // ---------- welcome screen: first visit only ----------
  const WELCOMED = 'setbook.welcomed';
  function isNewVisitor() {
    try { if (localStorage.getItem(WELCOMED)) return false; } catch (e) { /* storage blocked: treat as new */ }
    return !acct.user && !db.sessions.length && !planDays().length;
  }
  function markWelcomed() { try { localStorage.setItem(WELCOMED, '1'); } catch (e) { /* ignore */ } }
  function renderWelcome() {
    const u = db.unit;
    const w = u === 'kg' ? 82.5 : 185;
    const load = loadBar(w, u);
    const feats = [
      ['Next-weight suggestions', 'Reach the top of your rep range and Setbook adds weight. Stall twice and it backs off.'],
      ['Over 900 exercises', 'Classic lifts, research-backed picks and what is trending, each with the muscles it works on a body map.'],
      ['Plan your week', 'Start from a template or build your own days. Setbook warns you when a muscle gets too much.'],
      ['See your progress', 'A calendar of training days, weekly sets per muscle and every personal record.'],
      ['Food and calories', 'Log meals, look up barcodes, save recipes and estimate a daily calorie target.'],
      ['Train with friends', 'Follow people, join your gym and compare lifts on the leaderboards.'],
    ];
    $('#view-welcome').innerHTML = `<div class="wl">
      <div class="wl-hero">
        <div class="wl-copy">
          <p class="wl-eyebrow">Free training log</p>
          <h1>Know what to lift next time</h1>
          <p class="wl-lead">Log your sets and Setbook works out the weight and reps for your next session. Plan your week, track your food and watch your numbers climb.</p>
          <div class="wl-cta">
            <a class="btn primary" href="#/" data-welcome="start">Start logging</a>
            <button type="button" class="btn" data-welcome="register">Create an account</button>
          </div>
          <p class="wl-note muted">No account needed: your log is saved in this browser and works offline. Already have an account? <button type="button" class="link" data-welcome="login">Sign in</button></p>
        </div>
        <div class="wl-demo" aria-hidden="true">
          <div class="block next">
            <p class="wl-demo-ex"><span translate="no">Barbell bench press</span><span class="muted">Next session</span></p>
            <div class="next-main">
              <span class="next-w">${fmt(w)}<small>${u}</small></span>
              <span class="next-reps"><span class="muted">×</span> 8, 8, 8 <small>reps</small></span>
              <span class="dir dir-up">Increase</span>
            </div>
            ${load ? `<figure class="load">${barbellSvg(load, u)}<figcaption>Each side: <strong>${load.plates.map((p) => fmt(p.w)).join(' + ')}</strong> ${u}</figcaption></figure>` : ''}
          </div>
        </div>
      </div>
      <ul class="wl-feats">${feats.map(([t, d], i) => `<li><span class="wl-num">${String(i + 1).padStart(2, '0')}</span><h2>${t}</h2><p>${d}</p></li>`).join('')}</ul>
      <div class="wl-end">
        <p>Free, with no ads and no tracking. In English and Czech.</p>
        <a class="btn primary" href="#/" data-welcome="start">Start logging</a>
      </div>
      <p class="legal-links"><a href="terms.html#health">Health and safety</a><a href="privacy.html">Privacy policy</a><a href="terms.html">Terms of use</a></p>
    </div>`;
  }

  function renderStartDetail() {
    $('#detail').innerHTML = `<div class="empty">
      <h1>Pick an exercise</h1>
      <p>Search the library, log your sets, and Setbook works out what to lift next time.</p>
      <p class="start-plan"><a class="btn" href="#/plan">Build a training plan</a> <span class="muted">so this page shows what to train today.</span></p>
      <h2>How the suggestions work</h2>
      <ol class="how">
        <li>Each exercise has a rep range, for example 6–10.</li>
        <li>Stay at a weight and add reps until every set reaches the top of the range.</li>
        <li>Then add one weight step and start again from the bottom.</li>
        <li>Miss the bottom of the range two sessions in a row and it drops the weight about 10%.</li>
      </ol>
      <p class="muted small start-legal">Suggestions are estimates, not medical advice. Train within your limits.</p>
      <p class="legal-links"><a href="terms.html#health">Health and safety</a><a href="privacy.html">Privacy policy</a><a href="terms.html">Terms of use</a></p>
    </div>`;
  }

  function renderDetail() {
    const ex = ui.exId && BY_ID.get(ui.exId);
    if (!ex) return renderEmptyDetail();
    const hist = sessionsFor(ex.id);
    const sug = suggest(ex, hist);
    const p = prefs(ex);
    const d = draftFor(ex);
    const u = db.unit;
    const srcNote = { research: 'Research-backed', trending: 'Trending', classic: 'Classic', library: 'Open library', custom: 'Your exercise' }[ex.src];

    const playLoad = ui.loadAnim; ui.loadAnim = false; // set when the page opens or a session is saved
    const load = sug && sug.w && ex.equip === 'Barbell' ? loadBar(sug.w, u) : null;
    const next = sug
      ? `<div class="next-main">
          <span class="next-w">${sug.w ? `${fmt(sug.w)}<small>${u}</small>` : 'Bodyweight'}</span>
          <span class="next-reps"><span class="muted">×</span> ${sug.reps.join(', ')} <small>reps</small></span>
          <span class="dir dir-${sug.dir}">${{ up: 'Increase', reps: 'Add reps', hold: 'Hold', down: 'Reset' }[sug.dir]}</span>
        </div>
        ${load && load.plates.length ? `<figure class="load${playLoad ? ' animate' : ''}">
          ${barbellSvg(load, u)}
          <figcaption>Each side: <strong>${load.plates.map((p) => fmt(p.w)).join(' + ')}</strong> ${u}${load.rest ? `, plus ${fmt(load.rest)} ${u} you'll need small plates for` : ''} <span class="muted">on a ${load.bar} ${u} bar</span></figcaption>
        </figure>` : ''}
        <p class="reason">${esc(sug.text)}</p>`
      : `<p class="reason">No sessions yet. Log what you lift today and the target for next time shows up here.</p>`;

    const rows = d.sets.map((s, i) => `<tr>
        <td class="set-n">${i + 1}</td>
        <td><input class="num" inputmode="decimal" data-i="${i}" data-f="w" value="${esc(s.w)}" placeholder="0" aria-label="Set ${i + 1} weight in ${u}"></td>
        <td><input class="num" inputmode="numeric" data-i="${i}" data-f="r" value="${esc(s.r)}" placeholder="${s.target ?? ''}" aria-label="Set ${i + 1} reps"></td>
        <td><button type="button" class="icon-btn" data-act="rm-set" data-i="${i}" aria-label="Remove set ${i + 1}"${d.sets.length === 1 ? ' disabled' : ''}>${ICON.x}</button></td>
      </tr>`).join('');

    const prSet = prSessions();
    const histRows = hist.map((s) => {
      const bw = topWeight(s) === 0;
      return `<tr>
        <td class="h-date">${fmtDate(s.date)}${prSet.has(s.id) ? ' <span class="pr-tag">PR<span class="sr">, personal record</span></span>' : ''}</td>
        <td class="h-sets">${setsSummary(s.sets)}${s.rir != null ? ` <span class="muted nowrap">${s.rir >= 3 ? '3+' : s.rir} in reserve</span>` : ''}${s.note ? `<div class="h-note" translate="no">${esc(s.note)}</div>` : ''}</td>
        <td class="h-e1">${bw ? s.sets.reduce((a, x) => a + x.r, 0) + ' reps' : fmt(Math.round(toU(bestE1(s)) * 10) / 10)}</td>
        <td><button type="button" class="icon-btn" data-act="del-session" data-id="${esc(s.id)}" aria-label="Delete session from ${fmtDate(s.date)}">${ICON.x}</button></td>
      </tr>`;
    }).join('');

    $('#detail').innerHTML = `
      <a class="back" href="#/">${ICON.back}Exercises</a>
      <header class="ex-head">
        <p class="eyebrow"><span class="pill">${esc(ex.group)}</span><span class="pill">${esc(ex.equip)}</span><span class="pill">${KIND[ex.kind] || 'Compound'}</span><span class="src src-${ex.src}">${srcNote}</span></p>
        <h1 translate="no">${esc(ex.name)}</h1>
        ${ex.src === 'custom' ? `<div class="own-ctl">
          <button type="button" class="btn small" data-act="custom-edit" data-id="${esc(ex.id)}">Edit exercise</button>
          <button type="button" class="btn small danger-quiet" data-act="del-custom" data-id="${esc(ex.id)}">Delete</button>
        </div>` : ''}
        ${ex.sec ? `<p class="sec">Also works: ${esc(ex.sec.toLowerCase())}</p>` : ''}
        ${planControl(ex)}
        ${ex.cue ? `<p class="cue">${esc(ex.cue)}</p>` : ''}
        ${ex.why ? `<p class="why"><strong>Why it's on the list.</strong> ${esc(ex.why)}</p>` : ''}
        ${ex.orphan ? '' : (() => { const r = rateExercise(ex); return `<div class="ex-rating">
          ${(() => { const det = musclesOf(ex); return `<div class="ex-muscles">
            <div class="mus-figs">${bodyMapSvg(det, musclesLabel(det))}${closeUpSvg(det)}</div>
            ${musclesPanel(det)}
          </div>`; })()}
          <div class="ex-rating-main">
          <p class="ex-rating-head">${ratingMeter(ex)}<strong>${ratingWord(r.score)} for muscle growth</strong><span class="muted">${r.score.toFixed(1)} of 5</span></p>
          ${ratingBars(ex)}
          ${ex.src === 'custom' ? `<p class="muted small rating-src">${r.own ? 'Your rating.' : 'Setbook’s guess from the name and equipment.'} <button type="button" class="link small" data-act="custom-edit" data-id="${esc(ex.id)}">${r.own ? 'Change it' : 'Rate it yourself'}</button></p>` : ''}
          </div>
        </div>`; })()}
      </header>

      <section class="block next">
        <div class="block-head">
          <h2>Next session</h2>
          <button type="button" class="link small" data-act="toggle-prefs" aria-expanded="false">${p.lo}–${p.hi} reps, ${fmt(p.inc)} ${u} steps</button>
        </div>
        <form class="prefs" id="prefs" hidden>
          <label>Rep range <span class="pair"><input class="num" name="lo" inputmode="numeric" value="${p.lo}" aria-label="Lowest reps"> – <input class="num" name="hi" inputmode="numeric" value="${p.hi}" aria-label="Highest reps"></span></label>
          <label>Weight step <span class="pair"><input class="num" name="inc" inputmode="decimal" value="${fmt(p.inc)}" aria-label="Weight step"> ${u}</span></label>
          <button type="submit" class="btn">Save</button>
          <button type="button" class="link small" data-act="reset-prefs">Use defaults</button>
        </form>
        ${next}
      </section>

      <section class="block log">
        <div class="block-head">
          <h2>Log today</h2>
          <label class="date"><span class="sr">Date</span><input type="date" id="log-date" value="${d.date}" max="${today()}"></label>
        </div>
        <table class="sets">
          <thead><tr><th>Set</th><th>Weight (${u})</th><th>Reps</th><th><span class="sr">Remove</span></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <button type="button" class="add-set" data-act="add-set">${ICON.plus}Add set</button>
        <fieldset class="rir">
          <legend>Reps left in the tank on your last set <span class="muted">optional</span></legend>
          <div class="seg">${[0, 1, 2, 3].map((v) => `<button type="button" data-act="rir" data-v="${v}" aria-pressed="${d.rir === v}">${v === 3 ? '3+' : v}</button>`).join('')}</div>
        </fieldset>
        <textarea id="log-note" rows="2" maxlength="1000" placeholder="Notes, e.g. belt on, felt slow off the floor" aria-label="Notes">${esc(d.note)}</textarea>
        <div class="log-actions">
          <button type="button" class="btn primary" data-act="save">Save session</button>
          <span class="muted hint">Log working sets only. Leave a row empty to skip it.</span>
        </div>
      </section>

      <section class="block hist">
        <div class="block-head"><h2>History</h2><span class="muted">${hist.length ? `${hist.length} session${hist.length === 1 ? '' : 's'}` : ''}</span></div>
        ${hist.length ? chartSvg(hist) + `<table class="history">
          <thead><tr><th>Date</th><th>Sets (${u} × reps)</th><th>${hist.some((s) => topWeight(s) > 0) ? 'Est. 1RM' : 'Total'}</th><th><span class="sr">Delete</span></th></tr></thead>
          <tbody>${histRows}</tbody></table>` : `<p class="muted">Nothing logged for this exercise yet.</p>`}
        ${ex.src === 'library' ? `<p class="credit">Exercise from the <a href="https://wger.de" target="_blank" rel="noopener">wger</a> open database (CC-BY-SA).</p>` : ''}
      </section>`;
  }

  function saveSession() {
    const ex = BY_ID.get(ui.exId);
    const d = drafts[ex.id];
    const sets = [];
    for (let i = 0; i < d.sets.length; i++) {
      const s = d.sets[i];
      const wStr = String(s.w).trim();
      const rStr = String(s.r).trim();
      if (!wStr && !rStr) continue;
      const r = parseInt(rStr, 10);
      const w = wStr ? parseNum(wStr) : 0;
      if (!(r > 0)) { toast(`Set ${i + 1}: enter how many reps you did.`); focusCell(i, 'r'); return; }
      if (isNaN(w) || w < 0) { toast(`Set ${i + 1}: weight should be a number.`); focusCell(i, 'w'); return; }
      sets.push({ w: Math.round(fromU(w) * 10000) / 10000, r });
    }
    if (!sets.length) { toast('Add at least one set with reps.'); focusCell(0, 'r'); return; }
    const before = sessionsFor(ex.id);
    const prevBest = Math.max(0, ...before.map(bestE1));
    const session = { id: uid(), ex: ex.id, exName: ex.name, date: d.date || today(), sets, rir: d.rir, note: d.note.trim(), t: Date.now() };
    db.sessions.push(session);
    queue('s', session.id, sessionOut(session));
    if (!save()) { db.sessions.pop(); db.outbox.pop(); return; }
    delete drafts[ex.id];
    const nb = bestE1(session);
    const prevReps = Math.max(0, ...before.filter((s) => topWeight(s) === 0).map((s) => Math.max(...s.sets.map((x) => x.r))));
    const reps = Math.max(...sets.map((x) => x.r));
    if (before.length && nb > prevBest && topWeight(session) > 0) {
      prMoment(ex.name, `Estimated 1-rep max ${fmt(Math.round(toU(nb) * 10) / 10)} ${db.unit}`, `up from ${fmt(Math.round(toU(prevBest) * 10) / 10)}`);
    } else if (topWeight(session) === 0 && prevReps && reps > prevReps) {
      prMoment(ex.name, `${reps} reps in one set`, `up from ${prevReps}`);
    } else {
      toast('Session saved.');
    }
    ui.loadAnim = true;
    renderDetail();
    renderList();
    $('.next')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function focusCell(i, f) {
    $(`#detail input[data-i="${i}"][data-f="${f}"]`)?.focus();
  }

  // ---------- progress maths ----------
  // Dates are stored as YYYY-MM-DD in local time; parse them as local days, never as UTC.
  const parseDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const mondayOf = (d) => addDays(d, -((d.getDay() + 6) % 7)); // weeks start on Monday

  // Sessions that beat every earlier session of the same exercise. The first session of an exercise is never a PR.
  // Weighted: best estimated 1RM. Bodyweight: most reps in one set.
  let prCache = { key: '', set: new Set() };
  function prSessions() {
    const key = db.sessions.length + ':' + db.sessions.reduce((a, s) => a + (s.t || 0), 0);
    if (prCache.key === key) return prCache.set;
    const byEx = new Map();
    for (const s of db.sessions) { if (!byEx.has(s.ex)) byEx.set(s.ex, []); byEx.get(s.ex).push(s); }
    const set = new Set();
    for (const list of byEx.values()) {
      list.sort((a, b) => a.date.localeCompare(b.date) || a.t - b.t);
      let bestW = 0, bestR = 0, seenW = false, seenR = false;
      for (const s of list) {
        if (topWeight(s) > 0) {
          const v = bestE1(s);
          if (seenW && v > bestW + 1e-9) set.add(s.id);
          bestW = Math.max(bestW, v); seenW = true;
        } else {
          const v = Math.max(0, ...s.sets.map((x) => x.r));
          if (seenR && v > bestR) set.add(s.id);
          bestR = Math.max(bestR, v); seenR = true;
        }
      }
    }
    prCache = { key, set };
    return set;
  }

  // Weeks in a row (ending this week or last) with at least one session
  function weekStreak() {
    const weeks = new Set(db.sessions.map((s) => isoDay(mondayOf(parseDay(s.date)))));
    let w = mondayOf(new Date());
    if (!weeks.has(isoDay(w))) w = addDays(w, -7);
    let n = 0;
    while (weeks.has(isoDay(w))) { n++; w = addDays(w, -7); }
    return n;
  }

  // Working sets per tracked muscle between two ISO days, counted the same way as the plan guide
  function muscleVolume(fromIso, toIso) {
    const vol = Object.fromEntries(TRACKED.map((g) => [g, 0]));
    for (const s of db.sessions) {
      if (s.date < fromIso || s.date > toIso) continue;
      const ex = BY_ID.get(s.ex);
      if (!ex) continue;
      for (const [g, f] of Object.entries(muscleShare(ex))) vol[g] += s.sets.length * f;
    }
    return vol;
  }

  // Empty pages get a drawing instead of a bare sentence: an unloaded bar, or a few plates for the community
  function emptyArt(kind) {
    if (kind === 'bar') return `<svg class="empty-svg" viewBox="0 0 240 70" aria-hidden="true">
        <rect class="bar-shaft" x="30" y="32" width="180" height="6" rx="1"/>
        <rect class="bar-sleeve" x="0" y="30" width="62" height="10" rx="2"/><rect class="bar-sleeve" x="178" y="30" width="62" height="10" rx="2"/>
        <rect class="bar-collar" x="58" y="26" width="7" height="18" rx="1"/><rect class="bar-collar" x="175" y="26" width="7" height="18" rx="1"/>
        <rect class="ghost-plate" x="40" y="8" width="12" height="54" rx="2"/><rect class="ghost-plate" x="188" y="8" width="12" height="54" rx="2"/>
      </svg>`;
    const plate = (cx, cy, r, c) => `<g><circle class="plate-${c}" cx="${cx}" cy="${cy}" r="${r}"/><circle class="plate-rim" cx="${cx}" cy="${cy}" r="${r - 5}"/><circle class="plate-hub" cx="${cx}" cy="${cy}" r="${r * 0.18}"/></g>`;
    return `<svg class="empty-svg" viewBox="0 0 240 90" aria-hidden="true">${plate(78, 50, 36, 'blue')}${plate(162, 50, 36, 'yellow')}${plate(120, 44, 42, 'red')}</svg>`;
  }
  const emptyState = (kind, title, text, actions = '') => `<div class="empty-state">
      ${emptyArt(kind)}
      <h2>${title}</h2>
      <p>${text}</p>
      ${actions ? `<div class="btn-row">${actions}</div>` : ''}
    </div>`;

  // A competition plate with a number stamped on it
  const plateStamp = (n, label, color) => `<div class="stamp">
      <span class="stamp-plate plate-fill-${color}"><b>${n}</b></span>
      <span class="stamp-label" data-n="${n}">${label}</span>
    </div>`;

  // ---------- history page ----------
  function calendarHtml(byDay, prDays) {
    const WEEKS = window.matchMedia('(max-width: 520px)').matches ? 15 : 22;
    const end = addDays(mondayOf(new Date()), 6);
    const start = addDays(mondayOf(new Date()), -7 * (WEEKS - 1));
    const todayIso = today();
    const level = (n) => (n === 0 ? 0 : n <= 6 ? 1 : n <= 12 ? 2 : n <= 20 ? 3 : 4);
    const cols = [];
    let lastMonth = -1;
    for (let w = 0; w < WEEKS; w++) {
      const mon = addDays(start, w * 7);
      const month = mon.getMonth();
      const head = month !== lastMonth ? mon.toLocaleDateString(LOC(), { month: 'short' }) : '';
      lastMonth = month;
      const cells = [];
      for (let d = 0; d < 7; d++) {
        const day = addDays(mon, d);
        const iso = isoDay(day);
        if (iso > todayIso) { cells.push('<span class="cal-cell cal-future"></span>'); continue; }
        const list = byDay.get(iso) || [];
        const sets = list.reduce((a, s) => a + s.sets.length, 0);
        const pr = prDays.has(iso);
        const tip = `${fmtDate(iso)}: ${sets ? `${sets} set${sets === 1 ? '' : 's'}${pr ? ', personal record' : ''}` : 'rest'}`;
        cells.push(sets
          ? `<button type="button" class="cal-cell lv${level(sets)}${pr ? ' cal-pr' : ''}${iso === todayIso ? ' cal-today' : ''}" data-act="hist-day" data-day="${iso}" title="${tip}" aria-label="${tip}"></button>`
          : `<span class="cal-cell${iso === todayIso ? ' cal-today' : ''}" title="${tip}"></span>`);
      }
      cols.push(`<div class="cal-col"><span class="cal-month">${head}</span>${cells.join('')}</div>`);
    }
    const dayNames = ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'];
    return `<div class="cal" role="group" aria-label="Training days, ${fmtDate(isoDay(start))} to ${fmtDate(isoDay(end))}">
        <div class="cal-days" aria-hidden="true"><span class="cal-month"></span>${dayNames.map((n) => `<span>${n}</span>`).join('')}</div>
        <div class="cal-grid">${cols.join('')}</div>
      </div>
      <div class="cal-key" aria-hidden="true"><span>Fewer sets</span><i class="cal-cell lv1"></i><i class="cal-cell lv2"></i><i class="cal-cell lv3"></i><i class="cal-cell lv4"></i><span>More</span><i class="cal-cell lv2 cal-pr"></i><span>Personal record</span></div>`;
  }

  function weeklyBars() {
    const N = 12;
    const mon = mondayOf(new Date());
    const weeks = [];
    for (let w = N - 1; w >= 0; w--) {
      const from = addDays(mon, -7 * w);
      const fromIso = isoDay(from), toIso = isoDay(addDays(from, 6));
      const sets = db.sessions.reduce((a, s) => a + (s.date >= fromIso && s.date <= toIso ? s.sets.length : 0), 0);
      weeks.push({ from, sets, now: w === 0 });
    }
    const max = Math.max(10, ...weeks.map((w) => w.sets)) * 1.15; // headroom for the numbers on top
    const done = weeks.filter((w) => !w.now && w.sets);
    const avg = done.length ? Math.round(done.reduce((a, w) => a + w.sets, 0) / done.length) : 0;
    return `<div class="weeks" role="img" aria-label="Working sets per week for the last ${N} weeks${avg ? `, about ${avg} on average` : ''}">
        <div class="weeks-plot">
          ${weeks.map((w) => `<div class="wk${w.now ? ' wk-now' : ''}"><span class="wk-bar" style="height:${(w.sets / max) * 100}%">${w.sets ? `<b>${w.sets}</b>` : ''}</span></div>`).join('')}
          ${avg ? `<span class="weeks-avg" style="bottom:${(avg / max) * 100}%"></span>` : ''}
        </div>
        <div class="weeks-labels">${weeks.map((w, i) => `<span${w.now ? ' class="now"' : ''}>${w.now ? 'Now' : i % 3 === 0 ? w.from.toLocaleDateString(LOC(), { day: 'numeric', month: 'short' }) : ''}</span>`).join('')}</div>
      </div>
      ${avg ? `<p class="weeks-note"><span class="avg-key"></span>Average ${avg} sets a week before this one</p>` : ''}`;
  }

  function renderHistory() {
    const el = $('#view-history');
    const all = [...db.sessions].sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t);
    if (!all.length) {
      el.innerHTML = `<div class="page-inner"><h1>History</h1>
        ${emptyState('bar', 'Nothing logged yet', 'Log your first session and this page fills in: a calendar of training days, sets per week, and every personal record.', '<a class="btn primary" href="#/">Pick an exercise</a>')}</div>`;
      return;
    }
    const days = new Map();
    for (const s of all) { if (!days.has(s.date)) days.set(s.date, []); days.get(s.date).push(s); }
    const prs = prSessions();
    const prDays = new Set(all.filter((s) => prs.has(s.id)).map((s) => s.date));
    const first = all[all.length - 1].date;
    const totalSets = all.reduce((a, s) => a + s.sets.length, 0);
    const streak = weekStreak();
    const mon = isoDay(mondayOf(new Date()));
    const unit = db.unit;
    el.innerHTML = `<div class="page-inner">
      <h1>History</h1>
      <p class="muted">Since ${fmtDate(first, true)}.</p>
      <div class="stamps">
        ${plateStamp(days.size, `training day${days.size === 1 ? '' : 's'}`, 'blue')}
        ${plateStamp(totalSets, `working set${totalSets === 1 ? '' : 's'}`, 'yellow')}
        ${plateStamp(prs.size, `personal record${prs.size === 1 ? '' : 's'}`, 'red')}
        ${plateStamp(streak, `week${streak === 1 ? '' : 's'} in a row`, 'green')}
      </div>
      <section class="hist-block">
        <h2>Training days</h2>
        ${calendarHtml(days, prDays)}
      </section>
      <section class="hist-block">
        <h2>Working sets per week</h2>
        ${weeklyBars()}
      </section>
      <section class="hist-block">
        <h2>This week by muscle</h2>
        <p class="muted small">Sets since Monday. The shaded part of each bar is the usual weekly target.</p>
        ${volBars(muscleVolume(mon, today()))}
      </section>
      <h2 class="hist-log">Every session</h2>
      ${[...days].map(([date, list]) => `<section class="day" id="d-${date}">
        <h3>${fmtDate(date, true)}</h3>
        <ul>${list.map((s) => {
          const e = BY_ID.get(s.ex);
          const pr = prs.has(s.id);
          const prText = pr ? (topWeight(s) > 0 ? `Best estimated 1RM: ${fmt(Math.round(toU(bestE1(s)) * 10) / 10)} ${unit}` : `Most reps in a set: ${Math.max(...s.sets.map((x) => x.r))}`) : '';
          return `<li><a href="#/ex/${encodeURIComponent(s.ex)}" translate="no">${esc(e ? e.name : s.exName)}</a>${pr ? `<span class="pr-tag" title="${prText}">PR<span class="sr">, personal record. ${prText}</span></span>` : ''}<span class="day-sets">${setsSummary(s.sets)}</span></li>`;
        }).join('')}</ul></section>`).join('')}
    </div>`;
  }

  // ---------- settings page ----------
  function renderSettings() {
    const el = $('#view-settings');
    const bytes = new Blob([localStorage.getItem(storeKey()) || '']).size;
    el.innerHTML = `<div class="page-inner">
      <h1>Settings</h1>
      ${accountSection()}

      ${installSection()}

      <section class="setting">
        <h2>Units</h2>
        <p class="muted">Weights are stored in kilograms and converted when shown, so switching never changes your numbers.</p>
        <div class="seg seg-wide">
          <button type="button" data-unit="kg" aria-pressed="${db.unit === 'kg'}">Kilograms</button>
          <button type="button" data-unit="lb" aria-pressed="${db.unit === 'lb'}">Pounds</button>
        </div>
      </section>
      <section class="setting">
        <h2>Language</h2>
        <p class="muted">Choose the language Setbook is shown in. Exercise names stay in English, as most gyms use them.</p>
        <div class="seg seg-wide" translate="no">
          <button type="button" data-lang="en" aria-pressed="${curLang() === 'en'}">English</button>
          <button type="button" data-lang="cs" aria-pressed="${curLang() === 'cs'}">Čeština</button>
        </div>
      </section>

      <section class="setting">
        <h2>Your data</h2>
        <p class="muted">${acct.user
          ? `Your log (${db.sessions.length} sessions) is kept on this browser, so it works offline, and synced to your account.`
          : `Everything is saved in this browser only (${db.sessions.length} sessions, ${(bytes / 1024).toFixed(1)} KB). Clearing site data or switching devices loses it, so download your data now and then.`} The file can be imported again here.</p>
        <div class="btn-row">
          <button type="button" class="btn" data-act="export">Download my data</button>
          <label class="btn">Import backup<input type="file" accept="application/json,.json" id="import-file" hidden></label>
        </div>
      </section>

      <section class="setting">
        <h2>Your exercises</h2>
        ${db.custom.length ? `<ul class="custom-list">${db.custom.map((c) => `<li><a href="#/ex/${encodeURIComponent(c.id)}" translate="no">${esc(c.name)}</a><span class="muted">${esc(c.group)}, ${esc(c.equip.toLowerCase())}</span><button type="button" class="link" data-act="custom-edit" data-id="${esc(c.id)}">Edit</button><button type="button" class="link danger" data-act="del-custom" data-id="${esc(c.id)}">Delete</button></li>`).join('')}</ul>` : `<p class="muted">None yet.</p>`}
        <button type="button" class="btn" data-act="custom">Add an exercise</button>
      </section>

      <section class="setting">
        <h2>Start over</h2>
        <p class="muted">Deletes every session, custom exercise, setting, your plan and your food log from ${acct.user ? 'your account and this browser' : 'this browser'}.</p>
        <button type="button" class="btn danger" data-act="wipe">Delete all data</button>
      </section>

      <section class="setting about">
        <h2>Health and legal</h2>
        <p class="muted">Setbook’s targets, estimates, ratings and muscle maps are estimates, not medical advice. Train within your limits and see a doctor if something hurts.</p>
        <p class="legal-links"><a href="terms.html#health">Health and safety</a><a href="privacy.html">Privacy policy</a><a href="terms.html">Terms of use</a><a href="terms.html#credits">Credits and licences</a></p>
      </section>

      <section class="setting about">
        <h2>About the exercise library</h2>
        <p class="muted">${EX.filter((e) => e.src !== 'library' && e.src !== 'custom').length} exercises are hand-picked, including newer research-backed variations. The other ${EX.filter((e) => e.src === 'library').length} come from <a href="https://wger.de" target="_blank" rel="noopener">wger.de</a>, an open exercise database, under <a href="terms.html#credits">CC BY-SA licences</a>.</p>
      </section>
    </div>`;
  }

  // ---------- install on a phone ----------
  let installPrompt = null; // Chrome and Edge on Android hand this over when the app can be installed
  const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function installSection() {
    if (installed() || location.protocol === 'file:') return '';
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const how = installPrompt
      ? '<button type="button" class="btn primary" data-act="install">Install Setbook</button>'
      : ios
        ? '<p class="muted">In Safari, tap the Share button, then Add to Home Screen.</p>'
        : '<p class="muted">On Android, open the browser menu and choose Install app or Add to Home screen. On a computer, use the install icon in the address bar.</p>';
    return `<section class="setting">
        <h2>Install on your phone</h2>
        <p class="muted">Setbook can sit on your home screen like an app, open full screen, and work with no signal at the gym.</p>
        ${how}
      </section>`;
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    if (location.hash === '#/settings') renderSettings();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    toast('Setbook is on your home screen');
    if (location.hash === '#/settings') renderSettings();
  });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  // ---------- body map ----------
  // The figure lives in data/anatomy.js. Each exercise gets a set of main muscles and a set it also works:
  // from its own list when it has one, otherwise from rules on its name, otherwise its whole muscle group.
  const ANAT = window.ANATOMY;
  const MUSCLE = ANAT.info; // id -> [name, parent group]
  const GROUP_DEFAULT = {
    Chest: ['chest-upper', 'chest-mid'], Back: ['lats', 'teres', 'traps-mid', 'rhomboids', 'traps-lower'],
    Shoulders: ['delt-front', 'delt-side', 'delt-rear'], Biceps: ['biceps', 'brachialis'], Triceps: ['triceps-long', 'triceps-lateral'],
    Forearms: ['brachioradialis', 'forearm-flexors', 'forearm-extensors'], Quads: ['quads-rf', 'quads-vl', 'quads-vm'],
    Hamstrings: ['hams-bf', 'hams-st'], Glutes: ['glute-max', 'glute-med'], Calves: ['gastroc', 'soleus'], Core: ['abs', 'obliques'],
    'Full body': ['quads-rf', 'quads-vl', 'quads-vm', 'glute-max', 'hams-bf', 'hams-st', 'erectors', 'traps-upper', 'lats'],
  };
  // Every muscle a group can be narrowed to (the custom exercise picker offers these)
  const GROUP_MUSCLES = {};
  for (const [id, [, g]] of Object.entries(MUSCLE)) (GROUP_MUSCLES[g] = GROUP_MUSCLES[g] || []).push(id);

  // Words in an exercise's "also works" text, or muscle ids stored by the picker
  const WORD_MUSCLES = [
    [/rear delt/, ['delt-rear']], [/front delt/, ['delt-front']], [/side delt|lateral delt|middle delt/, ['delt-side']],
    [/rotator|infraspinatus/, ['infraspinatus']], [/shoulder|\bdelts?\b/, GROUP_DEFAULT.Shoulders],
    [/upper chest/, ['chest-upper']], [/lower chest/, ['chest-mid']], [/chest|pec/, GROUP_DEFAULT.Chest],
    [/upper trap/, ['traps-upper']], [/mid(dle)? trap/, ['traps-mid']], [/lower trap/, ['traps-lower']], [/trap/, ['traps-upper', 'traps-mid']],
    [/rhomboid/, ['rhomboids']], [/upper back|mid back/, ['traps-mid', 'rhomboids']], [/teres/, ['teres']], [/\blats?\b/, ['lats']],
    [/lower back|erector|spinal/, ['erectors']], [/^back$/, GROUP_DEFAULT.Back],
    [/long head/, ['triceps-long']], [/tricep/, GROUP_DEFAULT.Triceps], [/brachioradialis/, ['brachioradialis']],
    [/brachialis/, ['brachialis']], [/bicep/, ['biceps']], [/forearm|grip/, GROUP_DEFAULT.Forearms],
    [/serratus/, ['serratus']], [/oblique/, ['obliques']], [/core/, ['abs', 'obliques']], [/\babs\b|abdominal/, ['abs']],
    [/hip flexor/, ['quads-rf']], [/adductor/, ['adductors']], [/quad/, GROUP_DEFAULT.Quads], [/hamstring/, GROUP_DEFAULT.Hamstrings],
    [/glute med|medius/, ['glute-med']], [/glute/, ['glute-max']], [/soleus/, ['soleus']], [/tibialis|shin/, ['tibialis']],
    [/gastroc/, ['gastroc']], [/calf|calves/, GROUP_DEFAULT.Calves],
  ];
  // "Shoulders" alone means the front delts on a push and the rear delts on a pull
  const SHOULDER_BY_GROUP = { Chest: ['delt-front'], Triceps: ['delt-front'], Back: ['delt-rear'], Biceps: ['delt-front'] };
  const wordMuscles = (text, group) => {
    const out = [];
    for (const raw of String(text || '').toLowerCase().split(/,\s*/)) {
      const part = raw.trim();
      if (!part) continue;
      if (MUSCLE[part]) { out.push(part); continue; }
      if (/^(shoulders?|delts?)$/.test(part) && SHOULDER_BY_GROUP[group]) { out.push(...SHOULDER_BY_GROUP[group]); continue; }
      const hit = WORD_MUSCLES.find(([re]) => re.test(part));
      if (hit) out.push(...hit[1]);
    }
    return out;
  };

  // Rules on the exercise name: [pattern, groups it applies to (null = any), main, also]. First match wins.
  const NAME_RULES = [
    [/triceps? (extension|press|push)|skull ?crusher|french press/, null, ['triceps-long', 'triceps-lateral'], []],
    // back
    [/shrug/, null, ['traps-upper'], ['forearm-flexors']],
    [/face ?pull|rear[- ]delt|reverse (dumbbell |cable |pec deck )?fly|reverse flye|reverse pec deck|butterfly reverse|pull-?apart|bus driver/, null, ['delt-rear', 'traps-mid', 'rhomboids'], ['infraspinatus', 'traps-lower']],
    [/external rotation|internal rotation|cuban|rotator/, null, ['infraspinatus'], ['delt-rear']],
    [/\by[- ]raise|prone y|hyper y|lower trap|trap-3|w-raise|scapula(r)? pull|\(t\/y\/i\)/, null, ['traps-lower'], ['traps-mid', 'delt-rear']],
    [/scapular retraction|snow angel|wall angel|skydiver/, null, ['traps-mid', 'rhomboids'], ['traps-lower', 'delt-rear']],
    [/trap press/, null, ['traps-upper'], []],
    [/upright row|high pull/, null, ['traps-upper', 'delt-side'], ['delt-front', 'biceps']],
    [/pull[- ]?ups?|chin[- ]?up|chins|pulldown|pull down|pullover|lat pull|straight[- ]arm|muscle[- ]?up|front pull|long[- ]pulley|rope climb|front lever/, null, ['lats', 'teres'], ['biceps', 'brachialis', 'traps-lower', 'delt-rear']],
    [/high row|seal row|chest[- ]supported|helms/, ['Back'], ['traps-mid', 'rhomboids', 'lats'], ['delt-rear', 'biceps']],
    [/lateral row|side lateral/, ['Shoulders'], ['delt-side'], ['traps-upper']],
    [/\brows?\b|rowing|\bremo\b/, null, ['lats', 'traps-mid', 'rhomboids'], ['delt-rear', 'teres', 'biceps', 'brachialis', 'erectors']],
    [/hyperext|back extension|superman|reverse hyper/, null, ['erectors'], ['glute-max', 'hams-bf', 'hams-st']],
    [/romanian|\brdl\b|stiff|good ?morning/, null, ['hams-bf', 'hams-st', 'glute-max'], ['erectors', 'adductors']],
    [/deadlift|rack pull/, null, ['erectors', 'glute-max', 'hams-bf', 'hams-st'], ['quads-vl', 'quads-rf', 'traps-upper', 'lats', 'forearm-flexors']],
    // shoulders
    [/lateral raise|side raise|lu raise|lateral delt|\by[- ]?raise/, null, ['delt-side'], ['traps-upper']],
    [/front raise/, null, ['delt-front'], ['chest-upper']],
    [/scaption/, null, ['delt-front', 'delt-side'], ['traps-upper']],
    [/side and front/, ['Shoulders'], ['delt-front', 'delt-side'], []],
    [/press|push press|handstand|pike|landmine|lento/, ['Shoulders'], ['delt-front', 'delt-side'], ['triceps-lateral', 'triceps-long', 'traps-upper', 'chest-upper']],
    // chest
    [/incline|low[- ]to[- ]high|upward/, ['Chest'], ['chest-upper'], ['delt-front', 'triceps-lateral']],
    [/decline|high[- ]to[- ]low|downward|\bdips?\b/, ['Chest'], ['chest-mid'], ['triceps-lateral', 'triceps-long', 'delt-front']],
    [/fly|flye|pec deck|cross-?over/, ['Chest'], ['chest-upper', 'chest-mid'], ['delt-front']],
    [/press|push[- ]?ups?|pushup|bench|supino/, ['Chest'], ['chest-upper', 'chest-mid'], ['delt-front', 'triceps-lateral', 'triceps-long']],
    // arms
    [/hammer|reverse curl|reverse[- ]grip curl|zottman|cross[- ]body curl/, ['Biceps', 'Forearms'], ['brachioradialis', 'brachialis'], ['biceps', 'forearm-extensors']],
    [/preacher|spider|concentration|scott/, ['Biceps'], ['biceps'], ['brachialis']],
    [/curl|bicep/, ['Biceps'], ['biceps', 'brachialis'], ['brachioradialis', 'forearm-flexors']],
    [/overhead|french|skull|lying|behind|tate|jm press/, ['Triceps'], ['triceps-long', 'triceps-lateral'], []],
    [/push-?down|pressdown|kickback|\bdips?\b|close[- ]grip|narrow grip|diamond|push[- ]?up/, ['Triceps'], ['triceps-lateral', 'triceps-long'], ['chest-mid', 'delt-front']],
    [/reverse wrist|wrist ext|wrist rising|radial|extensor|finger extension/, null, ['forearm-extensors'], ['brachioradialis']],
    [/wrist roller|turnover|pronation|supination|ulnar|tyler|rope forearm|wrist rock|wrist circle/, null, ['forearm-flexors', 'forearm-extensors', 'brachioradialis'], []],
    [/wrist curl|wrist flexion|forearm curl|grip|gripper|hang|hold|farmer|carry|squeeze|towel|flexbar/, ['Forearms'], ['forearm-flexors'], ['brachioradialis']],
    // core
    [/serratus|scap(ula)? push|scapular push/, null, ['serratus'], ['chest-mid']],
    [/bird dog/, ['Core'], ['erectors'], ['glute-max', 'abs']],
    [/oblique|side plank|side hold|twist|wood ?chop|russian|pallof|side bend|side dumbbell|windmill|rotation|rotary|suitcase|wiper|heel touch|corkscrew/, ['Core'], ['obliques'], ['abs']],
    [/leg raise|knee raise|toes to bar|hanging|captain|l-?sit|flutter|scissor/, ['Core'], ['abs'], ['obliques', 'quads-rf']],
    [/crunch|sit[- ]?up|hollow|v-?up|ab wheel|roll ?out|roll-out|plank|dead bug|dragon|mountain|jackknife|l hold|lever|tuck|toe tap|reach up|planche|draw-in|vacuum|stabiliz|pelvic tilt|abdominal/, ['Core'], ['abs'], ['obliques']],
    // legs
    [/adduct|copenhagen/, null, ['adductors'], []],
    [/abduct|clam|fire hydrant|monster walk|band walk|lateral walk|lateral step|hip hike|side[- ]lying leg/, null, ['glute-med'], ['glute-max']],
    [/hip thrust|glute bridge|bridge|pull[- ]through|kickback|donkey|reverse hyper|frog pump|glute (extension|drive|press)|hip raise|hip extension|hip hinge/, ['Glutes', 'Hamstrings'], ['glute-max'], ['hams-bf', 'hams-st', 'glute-med']],
    [/swing/, null, ['glute-max', 'hams-bf', 'hams-st'], ['erectors', 'abs']],
    [/nordic|leg curl|hamstring curl|lying curl|seated curl|glute[- ]ham/, null, ['hams-bf', 'hams-st'], ['gastroc']],
    [/curl/, ['Hamstrings'], ['hams-bf', 'hams-st'], ['gastroc']],
    [/leg extension|knee extension|quad set|sissy|spanish squat|reverse nordic/, ['Quads'], ['quads-rf', 'quads-vl', 'quads-vm'], []],
    [/sumo/, ['Quads', 'Glutes', 'Hamstrings'], ['quads-vl', 'quads-vm', 'adductors', 'glute-max'], ['hams-bf', 'hams-st']],
    [/lunge|split squat|step[- ]?up|bulgarian|pistol/, null, ['quads-rf', 'quads-vl', 'quads-vm', 'glute-max'], ['glute-med', 'adductors', 'hams-st']],
    [/squat|leg press|hack|wall[- ]sit|thruster/, null, ['quads-rf', 'quads-vl', 'quads-vm'], ['glute-max', 'adductors', 'erectors']],
    [/tibialis|toe raise|dorsiflex|\btib\b/, null, ['tibialis'], []],
    [/seated calf|bent[- ]knee calf|soleus/, null, ['soleus'], ['gastroc']],
    [/calf|heel raise|plantarflex|pogo/, null, ['gastroc'], ['soleus']],
    [/tricep|extension|press/, ['Triceps'], ['triceps-long', 'triceps-lateral'], []],
  ];

  const detailCache = new Map();
  function musclesOf(ex) {
    const key = `${ex.id}|${ex.name}|${ex.group}|${ex.sec}|${ex.mm || ''}`;
    if (detailCache.has(key)) return detailCache.get(key);
    let main = [], also = [], coarse = false;
    if (ex.mm) main = wordMuscles(ex.mm);
    if (!main.length) {
      const name = String(ex.name || '').toLowerCase();
      const rule = NAME_RULES.find(([re, groups]) => (!groups || groups.includes(ex.group)) && re.test(name));
      if (rule) { main = rule[2]; also = rule[3]; }
    }
    if (!main.length) { main = GROUP_DEFAULT[ex.group] || []; coarse = !!main.length; }
    const m = new Set(main);
    const a = new Set([...also, ...wordMuscles(ex.sec, ex.group)].filter((id) => !m.has(id)));
    const out = { main: m, also: a, coarse };
    detailCache.set(key, out);
    return out;
  }
  const muscleNames = (set) => [...set].map((id) => MUSCLE[id][0].replace(/ \(.*\)$/, '').toLowerCase());
  const musclesLabel = (det) => `Muscles worked: ${muscleNames(det.main).join(', ') || 'none shown'}${det.also.size ? `; also ${muscleNames(det.also).join(', ')}` : ''}`;

  // One view of the figure, both halves, muscles coloured by the exercise
  function figureG(view, det, dx = 0) {
    const cls = (id) => (det.main.has(id) ? ' is-main' : det.also.has(id) ? ' is-also' : '');
    const half = `<path class="bm-base" d="${ANAT.outline}"/>` + ANAT.muscles[view].map(([id, d]) =>
      `<path class="bm-m${cls(id)}" data-m="${id}" d="${d}"><title>${MUSCLE[id][0]}</title></path>`).join('');
    return `<g transform="translate(${dx} 0)"><g>${half}</g><g transform="matrix(-1 0 0 1 200 0)">${half}</g><path class="bm-base" d="${ANAT.head}"/></g>`;
  }
  function bodyMapSvg(det, label) {
    return `<svg class="bodymap" viewBox="0 0 420 452" role="img" aria-label="${esc(label)}">
        ${figureG('front', det)}${figureG('back', det, 220)}
        <text class="bm-cap" x="100" y="450" text-anchor="middle">Front</text><text class="bm-cap" x="320" y="450" text-anchor="middle" data-cs="Zezadu">Back</text>
      </svg>`;
  }
  // A close-up of the area the main muscles sit in, on whichever side shows more of them
  function closeUpSvg(det) {
    if (!det.main.size) return '';
    const inView = (v) => ANAT.muscles[v].filter(([id]) => det.main.has(id));
    const view = inView('back').length > inView('front').length ? 'back' : 'front';
    const nums = inView(view).flatMap(([, d]) => d.match(/-?\d*\.?\d+/g).map(Number));
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < nums.length; i += 2) {
      x0 = Math.min(x0, nums[i]); x1 = Math.max(x1, nums[i]); y0 = Math.min(y0, nums[i + 1]); y1 = Math.max(y1, nums[i + 1]);
    }
    if (x1 >= 62) x1 = 200 - x0; // a torso or leg muscle: show both sides. Arm muscles zoom on one arm.
    const pad = 12;
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
    // Keep it roughly square so a thin forearm or a wide back both fill the box
    let w = x1 - x0, h = y1 - y0;
    if (w < h * 0.75) { const g = (h * 0.75 - w) / 2; x0 -= g; x1 += g; w = x1 - x0; }
    if (h < w * 0.9) { const g = (w * 0.9 - h) / 2; y0 -= g; y1 += g; h = y1 - y0; }
    const r = (n) => Math.round(n * 10) / 10;
    return `<svg class="bodymap zoom" viewBox="${r(x0)} ${r(y0)} ${r(w)} ${r(h)}" aria-hidden="true">${figureG(view, det)}</svg>`;
  }
  function musclesPanel(det) {
    const li = (id, kind) => `<li data-m="${id}"><span class="bm-dot bm-dot-${kind}"></span>${MUSCLE[id][0]}</li>`;
    return `<div class="mus-list">
        <p class="mus-h">Main</p><ul>${[...det.main].map((id) => li(id, 'main')).join('')}</ul>
        ${det.also.size ? `<p class="mus-h">Also works</p><ul>${[...det.also].map((id) => li(id, 'also')).join('')}</ul>` : ''}
        ${det.coarse ? '<p class="muted small">Shown for the whole muscle group. Setbook can’t tell more from this exercise’s name.</p>' : ''}
      </div>`;
  }
  // Hovering a muscle in the list outlines it in the drawings
  document.addEventListener('mouseover', (e) => {
    const li = e.target.closest?.('.mus-list li[data-m]');
    const card = e.target.closest?.('.ex-muscles');
    if (!card) return;
    card.querySelectorAll('.bm-m.hl').forEach((p) => p.classList.remove('hl'));
    if (li) card.querySelectorAll(`.bm-m[data-m="${li.dataset.m}"]`).forEach((p) => p.classList.add('hl'));
  });

  // ---------- exercise rating ----------
  // A rough, explainable score for muscle growth. Each criterion is 1-5, worked out from the exercise's equipment,
  // type and name, since the library has no measured data per exercise. It is a guide for choosing, not a verdict.
  const LONG = /deficit|incline (dumbbell )?curl|bayesian|overhead (cable )?(triceps )?extension|french press|skull ?crusher|romanian|rdl|stiff-?leg|good morning|split squat|bulgarian|sissy|pullover|fly|flye|pec deck|cable crossover|seated (leg )?curl|nordic|lengthened|deep|atg|pause squat|front squat|hack squat|weighted dip|dip\b|pull-?up|chin-?up|pulldown|jefferson|calf raise|preacher|spider curl|stretch/;
  const SHORT = /kickback|concentration|shrug|rack pull|partial(?!.*lengthened)|board press|pin press|floor press|lying leg curl|crunch|hip thrust|glute bridge|upright row|pushdown|leg extension|reverse pec deck|face pull/;
  const HEAVY = /deadlift|back squat|good morning|clean|snatch|jerk|rack pull|barbell row|pendlay|stiff-?leg|romanian|rdl/;
  function rateExercise(ex) {
    const n = ex.name.toLowerCase();
    const clamp = (v) => Math.max(1, Math.min(5, v));
    let stretch = LONG.test(n) ? 5 : SHORT.test(n) ? 2 : 3;
    if (/lying leg curl|crunch/.test(n)) stretch = 2;
    if (/squat|leg press|lunge/.test(n) && !/box|partial|jump|half/.test(n)) stretch = Math.max(stretch, 4);
    const stable = { Machine: 5, 'Smith machine': 5, Cable: 4, Barbell: ex.kind === 'i' ? 4 : 3, Dumbbell: 3, Bodyweight: 3, Kettlebell: 2, Band: 2, Other: 2 };
    let stability = stable[ex.equip] ?? 3;
    if (/single-?leg|one-?leg|1 leg|pistol|bosu|ball|unilateral|standing/.test(n) && ex.equip !== 'Machine') stability -= 1;
    if (/chest-?supported|seated|lying|preacher|supported/.test(n)) stability += 1;
    const prog = { Barbell: 5, Machine: 4, 'Smith machine': 5, Cable: 4, Dumbbell: 3, Kettlebell: 2, Band: 1, Bodyweight: /weighted/.test(n) ? 4 : 2, Other: 2 };
    const progression = prog[ex.equip] ?? 3;
    let fatigue = ex.kind === 'i' ? 5 : ex.kind === 'b' ? 4 : 3;
    if (HEAVY.test(n)) fatigue = 2;
    if (ex.kind === 'c' && /machine|smith|cable|leg press|hack squat/.test(n + ' ' + ex.equip.toLowerCase())) fatigue = 4;
    const guess = { stretch, stability, progression, fatigue };
    const own = validRate(ex.rate) ? ex.rate : null;
    const parts = RATE_PARTS.map((p) => ({ ...p, v: own ? own[p.key] : clamp(guess[p.key]) }));
    return { score: rateScore(parts), parts, own: !!own };
  }
  // The four things a rating is made of. Custom exercises are rated by their owner on these same scales.
  const RATE_PARTS = [
    { key: 'stretch', label: 'Stretch', ask: 'Does it load the muscle while it is long?', say: ['', 'Works only a short range', 'Mostly short range', 'Moderate stretch', 'Good stretch', 'Loads the muscle when lengthened'] },
    { key: 'stability', label: 'Stability', ask: 'Can you push hard without balance getting in the way?', say: ['', 'Balance limits how hard you can push', 'Balance limits how hard you can push', 'Some balance needed', 'Stable, easy to push hard', 'Very stable, safe to take close to failure'] },
    { key: 'progression', label: 'Progression', ask: 'How easy is it to add weight over time?', say: ['', 'Hard to add load', 'Load goes up in big jumps', 'Load goes up in medium jumps', 'Easy to add load', 'Easy to add load in small steps'] },
    { key: 'fatigue', label: 'Low fatigue', ask: 'How easy is it to recover from?', say: ['', 'Very tiring for the whole body', 'Tiring for the whole body', 'Moderate recovery cost', 'Easy to recover from', 'Easy to recover from'] },
  ];
  const validRate = (r) => !!r && typeof r === 'object' && RATE_PARTS.every((p) => [1, 2, 3, 4, 5].includes(r[p.key]));
  // Stretch matters most for growth in current research, so it counts double
  const rateScore = (parts) => Math.round(((parts[0].v * 2 + parts[1].v + parts[2].v + parts[3].v) / 5) * 10) / 10;
  const ratingWord = (s) => (s >= 4.2 ? 'Excellent' : s >= 3.6 ? 'Very good' : s >= 3 ? 'Good' : s >= 2.4 ? 'Fair' : 'Limited');
  function ratingMeter(ex) {
    const r = rateExercise(ex);
    const filled = Math.round(r.score);
    return `<span class="meter" title="Rated ${r.score} of 5 for muscle growth: ${ratingWord(r.score).toLowerCase()}">${[1, 2, 3, 4, 5].map((i) => `<i${i <= filled ? ' class="on"' : ''}></i>`).join('')}</span>`;
  }
  const ratingOpen = new Set(); // plan rows whose rating graph is open, as "dayId:index"
  function ratingPanel(ex) {
    const r = rateExercise(ex);
    const p = prefs(ex);
    return `<div class="plan-rating">
        <p><strong>${ratingWord(r.score)} for muscle growth</strong> <span class="muted">(${r.score.toFixed(1)} of 5)</span>. Do ${p.lo}–${p.hi} reps a set; once every set reaches ${p.hi}, add weight. <a href="#/ex/${encodeURIComponent(ex.id)}">Change the range</a></p>
        ${ratingBars(ex)}
      </div>`;
  }
  function ratingBars(ex) {
    const r = rateExercise(ex);
    return `<ul class="rating-bars">${r.parts.map((p) => `<li>
        <span class="rb-label">${p.label}</span>
        <span class="rb-track" aria-hidden="true"><span class="rb-fill" style="width:${p.v * 20}%"></span></span>
        <span class="rb-v">${p.v}</span>
        <span class="rb-say">${p.say[p.v]}</span>
      </li>`).join('')}</ul>`;
  }

  // ---------- training plan ----------
  // db.plan = { days: [{ id, name, items: [{ ex, name, sets }] }] }. Sets are working sets per session of that day.
  const planDays = () => (db.plan && Array.isArray(db.plan.days) ? db.plan.days : []);
  function savePlan(days) {
    db.plan = { days };
    queue('plan', 'plan', db.plan);
    save();
  }
  const exId = (name) => 'c-' + slug(name);
  const TEMPLATES = [
    { key: 'full', name: 'Full body, 3 days', blurb: 'Every muscle three times a week. Good when you can train Monday, Wednesday, Friday.', days: [
      ['Day A', [['Barbell back squat', 4], ['Barbell bench press', 4], ['Barbell row', 3], ['Romanian deadlift', 3], ['Dumbbell lateral raise', 2], ['Standing calf raise', 3], ['Hanging leg raise', 2]]],
      ['Day B', [['Conventional deadlift', 2], ['Standing overhead press', 3], ['Pull-up', 3], ['Bulgarian split squat', 3], ['Weighted dip', 2], ['Nordic hamstring curl', 2], ['Hammer curl', 2]]],
      ['Day C', [['Front squat', 3], ['Incline dumbbell press', 3], ['Seated cable row', 3], ['Seated leg curl', 3], ['Incline dumbbell curl', 2], ['Standing calf raise', 3], ['Cable crunch', 2]]],
    ] },
    { key: 'ul', name: 'Upper / lower, 4 days', blurb: 'Each muscle twice a week with room for more volume.', days: [
      ['Upper 1', [['Barbell bench press', 4], ['Barbell row', 3], ['Standing overhead press', 2], ['Lat pulldown', 3], ['Incline dumbbell curl', 2], ['Overhead cable triceps extension', 2]]],
      ['Lower 1', [['Barbell back squat', 4], ['Romanian deadlift', 3], ['Leg extension', 2], ['Seated leg curl', 2], ['Standing calf raise', 3], ['Cable crunch', 2]]],
      ['Upper 2', [['Incline dumbbell press', 4], ['Chest-supported dumbbell row', 3], ['Pull-up', 3], ['Cable fly', 2], ['Cable lateral raise', 3], ['Bayesian cable curl', 2], ['Triceps pushdown', 2]]],
      ['Lower 2', [['Conventional deadlift', 2], ['Hack squat', 4], ['Lying leg curl', 3], ['Barbell hip thrust', 3], ['Seated calf raise', 3], ['Hanging leg raise', 3]]],
    ] },
    { key: 'ppl', name: 'Push / pull / legs, 6 days', blurb: 'Pressing, pulling and legs on their own days, each twice a week. For people who like to train most days.', days: [
      ['Push A', [['Barbell bench press', 3], ['Standing overhead press', 2], ['Incline dumbbell press', 3], ['Cable lateral raise', 2], ['Triceps pushdown', 3]]],
      ['Pull A', [['Pull-up', 3], ['Barbell row', 3], ['Face pull', 2], ['Incline dumbbell curl', 3], ['Cable curl', 2]]],
      ['Legs A', [['Barbell back squat', 3], ['Romanian deadlift', 3], ['Leg extension', 2], ['Seated leg curl', 2], ['Standing calf raise', 3], ['Hanging leg raise', 3]]],
      ['Push B', [['Incline barbell bench press', 3], ['Cable fly', 2], ['Dumbbell lateral raise', 2], ['Overhead cable triceps extension', 3]]],
      ['Pull B', [['Lat pulldown', 3], ['Chest-supported dumbbell row', 3], ['Seated cable row', 3], ['Bayesian cable curl', 3]]],
      ['Legs B', [['Hack squat', 3], ['Barbell hip thrust', 3], ['Lying leg curl', 3], ['Bulgarian split squat', 2], ['Seated calf raise', 3], ['Cable crunch', 3]]],
    ] },
  ];
  function useTemplate(key) {
    const t = TEMPLATES.find((x) => x.key === key);
    if (!t) return;
    savePlan(t.days.map(([name, items]) => ({
      id: 'd' + uid(), name,
      items: items.map(([n, sets]) => ({ ex: exId(n), name: n, sets })).filter((it) => BY_ID.has(it.ex)),
    })));
  }

  // ---------- plan guide ----------
  // Weekly working sets per muscle: an exercise counts fully for its main muscle and half for each muscle it also works.
  const TRACKED = ['Chest', 'Back', 'Shoulders', 'Quads', 'Hamstrings', 'Glutes', 'Biceps', 'Triceps', 'Calves', 'Core'];
  // Ranges follow the dose-response research on weekly sets (roughly 10 to 20 hard sets for most muscles).
  const RANGE = { Chest: [10, 20], Back: [10, 22], Shoulders: [8, 20], Quads: [10, 20], Hamstrings: [8, 18], Glutes: [6, 20], Biceps: [6, 16], Triceps: [6, 16], Calves: [6, 16], Core: [4, 16] };
  const SEC_MAP = [
    [/lower back|lat|upper back|mid back|rhomboid|trap|\bback\b/, 'Back'],
    [/delt|shoulder/, 'Shoulders'], [/chest|pec/, 'Chest'], [/bicep|brachialis/, 'Biceps'], [/tricep/, 'Triceps'],
    [/quad/, 'Quads'], [/hamstring/, 'Hamstrings'], [/glute/, 'Glutes'], [/calf|calves/, 'Calves'], [/core|abs|oblique/, 'Core'],
  ];
  function muscleShare(ex) {
    const share = {};
    const add = (g, v) => { if (TRACKED.includes(g)) share[g] = Math.max(share[g] || 0, v); };
    if (ex.group === 'Full body') ['Quads', 'Glutes', 'Hamstrings', 'Back'].forEach((g) => add(g, 0.5));
    else add(ex.group, 1);
    for (const raw of (ex.sec || '').toLowerCase().split(/,\s*/)) {
      const part = window.ANATOMY.info[raw] ? window.ANATOMY.info[raw][1].toLowerCase() : raw;
      const hit = SEC_MAP.find(([re]) => re.test(part));
      if (hit && hit[1] !== ex.group) add(hit[1], 0.5);
    }
    return share;
  }

  // Rough movement pattern and angle from the name, so two genuinely different movements for one muscle aren't called overlap.
  const PATTERNS = [
    ['vpull', /pull-?up|chin-?up|pulldown|pullover/], ['row', /row/], ['press', /press|push-?up|dip/], ['fly', /fly|pec deck|crossover/],
    ['curl', /curl/], ['ext', /extension|pushdown|skull|kickback|jm press/], ['raise', /raise|y-raise/], ['squat', /squat|leg press/],
    ['hinge', /deadlift|good morning|rdl|swing/], ['lunge', /lunge|split|step-up/], ['thrust', /thrust|bridge/], ['shrug', /shrug/], ['carry', /carry/],
  ];
  function pattern(name) {
    const n = name.toLowerCase();
    const p = (PATTERNS.find(([, re]) => re.test(n)) || [n])[0];
    const angle = /incline/.test(n) ? 'incline' : /decline/.test(n) ? 'decline' : /overhead|shoulder press/.test(n) ? 'overhead' : '';
    return p + angle;
  }

  function analyzePlan(days) {
    const vol = Object.fromEntries(TRACKED.map((g) => [g, 0]));
    const dayHits = Object.fromEntries(TRACKED.map((g) => [g, new Set()]));
    const inPlan = new Set();
    const equipUse = {};
    const items = [];
    for (const day of days) {
      for (const it of day.items) {
        const ex = BY_ID.get(it.ex);
        inPlan.add(it.ex);
        if (!ex) continue;
        equipUse[ex.equip] = (equipUse[ex.equip] || 0) + 1;
        items.push({ day, it, ex });
        for (const [g, f] of Object.entries(muscleShare(ex))) {
          vol[g] += it.sets * f;
          if (f === 1) dayHits[g].add(day.id);
        }
      }
    }
    const total = items.reduce((a, x) => a + x.it.sets, 0);
    const usedPatterns = new Set(items.map((x) => `${x.ex.group}|${pattern(x.ex.name)}`));
    const issues = [];
    if (!total) return { vol, issues, total };

    // Pick exercises to suggest: curated ones for that muscle, not already planned, favouring equipment already in use.
    const pick = (group, n = 2, filter = () => true) => EX
      .filter((e) => e.src !== 'library' && e.src !== 'custom' && e.group === group && !inPlan.has(e.id) && filter(e))
      .map((e) => [(equipUse[e.equip] || 0) * 2 + (e.src === 'research' ? 1.5 : e.src === 'classic' ? 1 : 0) + (e.kind === 'c' ? 0.5 : 0)
        // Deadlift variations load the back but are better added as hinges than as "back work"
        - (group === 'Back' && pattern(e.name) === 'hinge' ? 4 : 0)
        // Prefer a movement the plan doesn't already have for this muscle
        - (usedPatterns.has(`${group}|${pattern(e.name)}`) ? 2 : 0), e])
      .sort((a, b) => b[0] - a[0]).slice(0, n).map((x) => x[1].id);
    const r1 = (v) => Math.round(v * 10) / 10;

    for (const g of TRACKED) {
      const [lo, hi] = RANGE[g];
      const v = vol[g];
      if (v === 0) {
        issues.push({ kind: 'add', weight: 100 + lo, group: g, title: `Add ${g.toLowerCase()} work`, text: `Nothing in your plan trains ${g.toLowerCase()}. Aim for at least ${lo} sets a week.`, suggest: pick(g) });
      } else if (v < lo) {
        issues.push({ kind: 'add', weight: 50 + (lo - v), group: g, title: `More ${g.toLowerCase()} volume`, text: `${g} gets about ${r1(v)} sets a week. Most people grow best with ${lo}–${hi}.`, suggest: pick(g) });
      } else if (v > hi) {
        // Suggest dropping the planned exercise that leans most on this muscle, if the muscle stays in range without it.
        const cands = items.filter((x) => muscleShare(x.ex)[g] === 1)
          .sort((a, b) => (a.ex.kind === 'i' ? -1 : 1) - (b.ex.kind === 'i' ? -1 : 1) || b.it.sets - a.it.sets);
        const drop = cands.find((x) => v - x.it.sets >= lo) || null;
        issues.push({
          kind: 'remove', weight: 40 + (v - hi), group: g, title: `${g} may be overloaded`,
          text: `${g} gets about ${r1(v)} sets a week. Past ${hi} or so, extra sets mostly add fatigue.${drop ? ` ${drop.ex.name} on ${drop.day.name} is the easiest to drop.` : ''}`,
          drop: drop ? { day: drop.day.id, ex: drop.it.ex } : null,
        });
      } else if (v >= 10 && dayHits[g].size === 1) {
        issues.push({ kind: 'note', weight: 10, group: g, title: `Spread ${g.toLowerCase()} over two days`, text: `All your direct ${g.toLowerCase()} sets are on one day. Training a muscle twice a week tends to beat once.` });
      }
    }

    // Balance between opposing muscles
    const push = vol.Chest + vol.Shoulders * 0.5;
    if (push >= 8 && vol.Back < push * 0.75 && vol.Back >= RANGE.Back[0]) {
      issues.push({ kind: 'add', weight: 30, group: 'Back', title: 'Balance pushing with pulling', text: `You press about ${r1(push)} sets a week but pull ${r1(vol.Back)}. Extra rows help keep shoulders healthy.`, suggest: pick('Back', 2, (e) => /row|pull/i.test(e.name)) });
    }
    if (vol.Quads >= 8 && vol.Hamstrings > 0 && vol.Hamstrings < vol.Quads * 0.5 && vol.Hamstrings >= RANGE.Hamstrings[0]) {
      issues.push({ kind: 'add', weight: 25, group: 'Hamstrings', title: 'Balance quads with hamstrings', text: `Quads get ${r1(vol.Quads)} sets but hamstrings only ${r1(vol.Hamstrings)}. A hinge or curl evens it out.`, suggest: pick('Hamstrings') });
    }

    // Overlap within one day: several exercises for the same muscle, same equipment and type
    for (const day of days) {
      const seen = new Map();
      for (const it of day.items) {
        const ex = BY_ID.get(it.ex);
        if (!ex) continue;
        const k = `${ex.group}|${ex.equip}|${pattern(ex.name)}`;
        if (seen.has(k)) {
          const first = seen.get(k);
          issues.push({ kind: 'remove', weight: 20, group: ex.group, title: `Overlap on ${day.name}`, text: `${first.name} and ${ex.name} train the same muscle with the same movement and equipment. Swapping one for a different angle or tool covers more ground.`, drop: { day: day.id, ex: ex.id } });
        } else seen.set(k, ex);
      }
      const daySets = day.items.reduce((a, it) => a + it.sets, 0);
      if (daySets > 28) issues.push({ kind: 'note', weight: 15, title: `${day.name} is long`, text: `${daySets} working sets in one session. Quality usually drops after about 25; consider moving some to another day.` });
    }
    // Keep room for both kinds of advice: what's missing, and what's too much or doubled up
    issues.sort((a, b) => b.weight - a.weight);
    const adds = issues.filter((x) => x.kind === 'add').slice(0, 4);
    const rest = issues.filter((x) => x.kind !== 'add').slice(0, 4);
    return { vol, issues: [...adds, ...rest].sort((a, b) => b.weight - a.weight), total };
  }

  function addToPlan(ex, dayId) {
    let days = planDays().map((d) => ({ ...d, items: [...d.items] }));
    let day = days.find((d) => d.id === dayId);
    if (!day) {
      if (days.length >= 7) { toast('A plan can have up to 7 days.'); return false; }
      day = { id: 'd' + uid(), name: `Day ${days.length + 1}`, items: [] };
      days.push(day);
    }
    if (day.items.some((it) => it.ex === ex.id)) { toast(`${ex.name} is already on ${day.name}.`); return false; }
    if (day.items.length >= 20) { toast('A day can have up to 20 exercises.'); return false; }
    day.items.push({ ex: ex.id, name: ex.name, sets: ex.kind === 'i' ? 2 : 3 });
    savePlan(days);
    toast(`Added ${ex.name} to ${day.name}.`);
    return true;
  }

  // ---------- plan page ----------
  const planUi = { addDay: null, q: '' };

  function volBars(vol) {
    const max = Math.max(24, ...Object.values(vol));
    return `<ul class="vol">${TRACKED.map((g) => {
      const [lo, hi] = RANGE[g];
      const v = Math.round(vol[g] * 10) / 10;
      const state = v < lo ? 'low' : v > hi ? 'high' : 'ok';
      const pct = (x) => `${Math.min(100, (x / max) * 100).toFixed(1)}%`;
      return `<li class="vol-row vol-${state}">
        <span class="vol-name">${g}</span>
        <span class="vol-track" aria-hidden="true"><span class="vol-band" style="left:${pct(lo)};width:calc(${pct(hi)} - ${pct(lo)})"></span><span class="vol-fill" style="width:${pct(v)}"></span></span>
        <span class="vol-n">${fmt(v)}</span>
        <span class="sr">${v} sets a week, target ${lo} to ${hi}</span>
      </li>`;
    }).join('')}</ul>`;
  }

  function issueHtml(is, days) {
    const sug = (is.suggest || []).map((id) => BY_ID.get(id)).filter(Boolean);
    const dayOpts = days.map((d) => `<option value="${esc(d.id)}" translate="no">${esc(d.name)}</option>`).join('');
    return `<li class="issue issue-${is.kind}">
      <h3>${esc(is.title)}</h3>
      <p>${esc(is.text)}</p>
      ${sug.length ? `<ul class="issue-sug">${sug.map((e) => `<li>
          <a href="#/ex/${encodeURIComponent(e.id)}" translate="no">${esc(e.name)}</a>
          <span class="muted">${esc(e.equip.toLowerCase())}</span>
          <label class="sr" for="add-${esc(e.id)}">Add ${esc(e.name)} to</label>
          <select class="mini-select" id="add-${esc(e.id)}" data-plan-add="${esc(e.id)}"><option value="">Add to…</option>${dayOpts}</select>
        </li>`).join('')}</ul>` : ''}
      ${is.drop ? `<button type="button" class="link small" data-act="plan-drop" data-day="${esc(is.drop.day)}" data-ex="${esc(is.drop.ex)}">Remove ${esc((BY_ID.get(is.drop.ex) || {}).name || 'it')} from ${esc((days.find((d) => d.id === is.drop.day) || {}).name || 'that day')}</button>` : ''}
    </li>`;
  }

  function renderPlan() {
    const el = $('#view-plan');
    const days = planDays();
    if (!days.length) {
      el.innerHTML = `<div class="page-inner wide">
        <h1>Plan</h1>
        <p class="lead">Lay out your training week. Setbook counts the sets each muscle gets and tells you what to add or drop.</p>
        <h2 class="sub">Start from a template</h2>
        <ul class="templates">${TEMPLATES.map((t) => `<li>
          <button type="button" class="template" data-act="plan-template" data-key="${t.key}">
            <span class="template-name">${esc(t.name)}</span>
            <span class="template-blurb">${esc(t.blurb)}</span>
            <span class="template-days">${t.days.map(([n, items]) => `${esc(n)}: ${items.length} exercises`).join('<br>')}</span>
          </button></li>`).join('')}</ul>
        <p class="muted">Or <button type="button" class="link" data-act="plan-add-day">start with an empty day</button> and add exercises from the library.</p>
      </div>`;
      return;
    }
    const a = analyzePlan(days);
    const results = planUi.addDay && planUi.q.trim() ? (() => { const keep = ui.q; ui.q = planUi.q; const r = filtered().slice(0, 8); ui.q = keep; return r; })() : [];
    el.innerHTML = `<div class="page-inner wide plan-page">
      <div class="plan-main">
        <div class="plan-head">
          <h1>Plan</h1>
          <p class="muted">${days.length} day${days.length === 1 ? '' : 's'}, ${a.total} working sets a week.</p>
        </div>
        ${days.map((d, di) => `<section class="plan-day" data-day="${esc(d.id)}">
          <div class="plan-day-head">
            <input class="day-name" value="${esc(d.name)}" maxlength="30" aria-label="Day name" data-day-name="${esc(d.id)}">
            <span class="muted small">${d.items.reduce((s, it) => s + it.sets, 0)} sets</span>
            <button type="button" class="icon-btn" data-act="plan-del-day" data-day="${esc(d.id)}" aria-label="Delete ${esc(d.name)}">${ICON.x}</button>
          </div>
          ${d.items.length ? `<ol class="plan-items">${d.items.map((it, i) => {
            const ex = BY_ID.get(it.ex);
            return `<li>
              <div class="plan-ex">
                <a href="#/ex/${encodeURIComponent(it.ex)}" translate="no">${esc(ex ? ex.name : it.name)}</a>
                ${ex ? (() => { const p = prefs(ex); const r = rateExercise(ex); const key = `${d.id}:${i}`; const open = ratingOpen.has(key);
                  return `<span class="plan-meta">${esc(ex.group)}, ${p.lo}–${p.hi} reps
                    <button type="button" class="rate-btn" data-act="plan-rate" data-key="${esc(key)}" aria-expanded="${open}" aria-label="Rating ${r.score} of 5, show details">${ratingMeter(ex)}<span class="rate-n">${r.score.toFixed(1)}</span></button></span>`; })() : ''}
              </div>
              <span class="stepper" role="group" aria-label="Sets for ${esc(ex ? ex.name : it.name)}">
                <button type="button" data-act="plan-sets" data-day="${esc(d.id)}" data-i="${i}" data-d="-1" aria-label="One set fewer"${it.sets <= 1 ? ' disabled' : ''}>−</button>
                <span>${it.sets} <small>sets</small></span>
                <button type="button" data-act="plan-sets" data-day="${esc(d.id)}" data-i="${i}" data-d="1" aria-label="One set more"${it.sets >= 10 ? ' disabled' : ''}>+</button>
              </span>
              <button type="button" class="icon-btn" data-act="plan-rm" data-day="${esc(d.id)}" data-i="${i}" aria-label="Remove ${esc(ex ? ex.name : it.name)}">${ICON.x}</button>
              ${ex && ratingOpen.has(`${d.id}:${i}`) ? ratingPanel(ex) : ''}
            </li>`;
          }).join('')}</ol>` : `<p class="muted small">No exercises yet.</p>`}
          ${planUi.addDay === d.id ? `<div class="plan-add">
              <input id="plan-q" type="search" placeholder="Search exercises to add" autocomplete="off" value="${esc(planUi.q)}" aria-label="Search exercises to add to ${esc(d.name)}">
              ${results.length ? `<ul class="plan-results">${results.map((e) => `<li><button type="button" data-act="plan-pick" data-day="${esc(d.id)}" data-ex="${esc(e.id)}"><span translate="no">${esc(e.name)}</span><span class="muted">${esc(e.group)}, ${esc(e.equip.toLowerCase())}</span></button></li>`).join('')}</ul>` : ''}
              <button type="button" class="link small" data-act="plan-add-close">Done</button>
            </div>`
            : `<button type="button" class="add-set" data-act="plan-add-open" data-day="${esc(d.id)}">${ICON.plus}Add exercise</button>`}
        </section>`).join('')}
        <div class="btn-row">
          ${days.length < 7 ? `<button type="button" class="btn" data-act="plan-add-day">Add a day</button>` : ''}
          <button type="button" class="btn danger-quiet" data-act="plan-clear">Clear plan</button>
        </div>
      </div>
      <aside class="plan-guide" aria-label="Plan guide">
        <h2>Weekly sets per muscle</h2>
        <p class="muted small">The shaded part of each bar is the usual target range.</p>
        ${volBars(a.vol)}
        <h2>Suggestions</h2>
        ${a.issues.length ? `<ul class="issues">${a.issues.map((is) => issueHtml(is, days)).join('')}</ul>`
          : `<p class="all-good">Every muscle is in its target range and nothing overlaps. Run it for a few weeks and let the numbers move.</p>`}
      </aside>
    </div>`;
    if (planUi.addDay) {
      const q = $('#plan-q');
      if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
    }
  }

  function planEdit(fn) {
    const days = planDays().map((d) => ({ ...d, items: d.items.map((it) => ({ ...it })) }));
    fn(days);
    savePlan(days);
    renderPlan();
  }

  // ---------- plate math ----------
  const PLATES = { kg: [[25, 'red'], [20, 'blue'], [15, 'yellow'], [10, 'green'], [5, 'white'], [2.5, 'black'], [1.25, 'chrome']],
                   lb: [[45, 'blue'], [35, 'yellow'], [25, 'green'], [10, 'white'], [5, 'black'], [2.5, 'chrome']] };
  const PLATE_H = { 25: 100, 20: 100, 15: 88, 10: 76, 5: 58, 2.5: 46, 1.25: 38, 45: 100, 35: 90 };
  function loadBar(total, unit) {
    const bar = unit === 'kg' ? 20 : 45;
    let side = (total - bar) / 2;
    if (side < 0) return null;
    const plates = [];
    for (const [w, color] of PLATES[unit]) {
      while (side >= w - 1e-6 && plates.length < 12) { plates.push({ w, color }); side -= w; }
    }
    return { bar, plates, rest: Math.round(side * 100) / 100 };
  }
  function barbellSvg(load, unit) {
    const W = 420, H = 112, cy = H / 2;
    // Plates stack outward from each collar: heaviest innermost, like on a real bar.
    let o = 0;
    const right = [];
    for (const p of load.plates) {
      const w = p.w >= 20 || (unit === 'lb' && p.w >= 35) ? 15 : p.w >= 10 ? 12 : 9;
      const h = PLATE_H[p.w] || 34;
      if (o + w > 112) break;
      const n = right.length / 2;
      right.push(`<rect class="plate plate-l plate-${p.color}" style="--i:${n}" x="${114 - o - w}" y="${cy - h / 2}" width="${w}" height="${h}" rx="2"/>`);
      right.push(`<rect class="plate plate-r plate-${p.color}" style="--i:${n}" x="${W - 114 + o}" y="${cy - h / 2}" width="${w}" height="${h}" rx="2"/>`);
      o += w + 2;
    }
    return `<svg class="barbell" viewBox="0 0 ${W} ${H}" role="img" aria-label="Plates per side: ${load.plates.map((p) => fmt(p.w)).join(', ') || 'none'}">
      <rect class="bar-shaft" x="40" y="${cy - 3}" width="${W - 80}" height="6" rx="1"/>
      <rect class="bar-collar" x="${116}" y="${cy - 9}" width="8" height="18" rx="1"/>
      <rect class="bar-collar" x="${W - 124}" y="${cy - 9}" width="8" height="18" rx="1"/>
      <rect class="bar-sleeve" x="0" y="${cy - 5}" width="118" height="10" rx="2"/>
      <rect class="bar-sleeve" x="${W - 118}" y="${cy - 5}" width="118" height="10" rx="2"/>
      ${right.join('')}
    </svg>`;
  }

  // ---------- server ----------
  class ApiError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
  }

  // ---- Supabase transport: auth tokens and database functions over plain fetch ----
  function getTok() { try { return JSON.parse(localStorage.getItem(AUTH)) || null; } catch (e) { return null; } }
  function setTok(d) {
    if (!d) { localStorage.removeItem(AUTH); return; }
    localStorage.setItem(AUTH, JSON.stringify({
      access: d.access_token, refresh: d.refresh_token,
      exp: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
      id: d.user && d.user.id, email: d.user && d.user.email,
    }));
  }

  const AUTH_ERRORS = {
    invalid_credentials: 'That email and password don\'t match.',
    user_already_exists: 'There is already an account with that email. Sign in instead.',
    email_exists: 'There is already an account with that email. Sign in instead.',
    weak_password: 'Choose a longer password: at least 8 characters.',
    email_address_invalid: 'That email address doesn\'t look right.',
    validation_failed: 'Check the email address and password.',
    email_not_confirmed: 'Confirm your email address first, using the link we sent you.',
    over_request_rate_limit: 'Too many attempts. Wait a minute and try again.',
    over_email_send_rate_limit: 'Too many sign-ups right now. Try again in an hour.',
    signup_disabled: 'New accounts are switched off for now.',
    unexpected_failure: 'The account could not be created. Check the username and try again.',
    mfa_verification_failed: 'That code didn’t work. Type the newest code from the app; if it still fails, check your phone’s clock is set automatically.',
    mfa_challenge_expired: 'That code timed out. Type the newest one from the app.',
    mfa_factor_name_conflict: 'An earlier setup was left unfinished. Close this and try again.',
    insufficient_aal: 'Sign out, sign back in with your authenticator code, then try again.',
  };

  // Two-step sign-in. Supabase marks a session that has passed the authenticator code as aal2 in its token.
  function jwtClaims(t) {
    try { return JSON.parse(atob(String(t).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { return {}; }
  }
  const totpFactors = (user) => ((user && user.factors) || []).filter((f) => f.factor_type === 'totp');
  const verifiedTotp = (user) => totpFactors(user).find((f) => f.status === 'verified');
  // Password accepted but the code is still owed: these tokens stay in memory only, never in storage
  let mfaPending = null;
  async function passCode(factorId, code, token) {
    const ch = await sbFetch(`/auth/v1/factors/${encodeURIComponent(factorId)}/challenge`, { method: 'POST', body: {}, token });
    return sbFetch(`/auth/v1/factors/${encodeURIComponent(factorId)}/verify`, { method: 'POST', body: { challenge_id: ch.id, code }, token });
  }

  async function sbFetch(path, { method = 'GET', body, auth = true, prefer, token } = {}) {
    const headers = { apikey: SB_KEY, Accept: 'application/json' };
    const tok = auth ? getTok() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    else if (tok) headers.Authorization = `Bearer ${tok.access}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;
    let res;
    try {
      res = await fetch(SB_URL + path, { method, headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) { throw new ApiError(0, 'network', 'No connection.'); }
    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
    if (res.ok) return data;
    const d = data || {};
    const code = d.error_code || d.code || '';
    if (AUTH_ERRORS[code]) throw new ApiError(res.status, code, AUTH_ERRORS[code]);
    if (res.status === 401 || code === '42501' || /^PGRST30/.test(code)) throw new ApiError(res.status, 'auth', 'Sign in again to sync.');
    if (res.status >= 500 || res.status === 0) throw new ApiError(res.status, 'server', 'The server had a problem. Try again in a moment.');
    throw new ApiError(res.status, code || 'error', d.message || d.msg || d.error_description || 'Something went wrong.');
  }

  // Access tokens last an hour; refresh one shortly before it runs out. Shared by all callers and tabs.
  let refreshing = null;
  async function freshToken() {
    const tok = getTok();
    if (!tok || !tok.refresh) return false;
    if (tok.exp - 60 > Date.now() / 1000) return true;
    if (!refreshing) {
      refreshing = sbFetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: tok.refresh } })
        .then((d) => { setTok(d); return true; })
        .catch((e) => {
          if (e.code === 'network' || e.code === 'server') throw e;
          const now = getTok();
          if (now && now.access !== tok.access) return true; // another tab refreshed first
          setTok(null);
          return false;
        })
        .finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  const rpc = (fn, args) => sbFetch(`/rest/v1/rpc/${fn}`, { method: 'POST', body: args || {} });
  async function fetchMe() {
    const u = await rpc('me');
    if (!u) return null;
    u.email = (getTok() || {}).email || '';
    return u;
  }

  // The app talks in actions (me, sync, feed...). Each maps to a sign-in call or a database function.
  async function api(a, { body, query } = {}) {
    const b = body || {}, q = query || {};
    if (a === 'login' || a === 'register') {
      if (a === 'register') {
        const free = await sbFetch('/rest/v1/rpc/username_available', { method: 'POST', auth: false, body: { uname: b.username } });
        if (free === false) throw new ApiError(409, 'taken', 'That username is taken. Try another.');
      }
      const d = a === 'register'
        ? await sbFetch(withRedirect('/auth/v1/signup'), { method: 'POST', auth: false, body: { email: b.email, password: b.password, data: { username: b.username, display_name: b.displayName, unit: b.unit, terms: b.terms } } })
        : await sbFetch('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email: b.email, password: b.password } });
      if (!d || !d.access_token) throw new ApiError(200, 'confirm', 'Check your email and open the link to confirm your address, then sign in.');
      if (a === 'login' && jwtClaims(d.access_token).aal !== 'aal2') {
        const who = d.user && Array.isArray(d.user.factors) ? d.user : await sbFetch('/auth/v1/user', { token: d.access_token });
        const f = verifiedTotp(who);
        if (f) { mfaPending = { tok: d, factorId: f.id }; throw new ApiError(200, 'mfa', 'Enter the code from your authenticator app.'); }
      }
      setTok(d);
      const user = await fetchMe();
      if (!user) { setTok(null); throw new ApiError(500, 'server', 'Your account is missing its profile. Try again in a moment.'); }
      return { user, created: a === 'register' };
    }
    if (a === 'resend') {
      try {
        await sbFetch(withRedirect('/auth/v1/resend'), { method: 'POST', auth: false, body: { type: 'signup', email: b.email } });
      } catch (e) {
        if (e.status === 429 || /rate_limit/.test(e.code)) throw new ApiError(429, 'rate', 'An email was sent very recently. Wait a minute, then try again.');
        throw e;
      }
      return {};
    }
    // The confirmation link signed this browser in: store the tokens, then ask who they belong to
    if (a === 'adopt_link') {
      setTok({ ...b, user: null });
      try {
        const u = await sbFetch('/auth/v1/user');
        setTok({ ...b, user: u });
      } catch (e) { setTok(null); throw e; }
      return {};
    }
    if (a === 'mfa_verify') {
      const p = mfaPending;
      if (!p) throw new ApiError(400, 'mfa_gone', 'Start again: sign in with your email and password.');
      const d = await passCode(p.factorId, b.code, p.tok.access_token);
      mfaPending = null;
      setTok(d);
      const user = await fetchMe();
      if (!user) { setTok(null); throw new ApiError(500, 'server', 'Your account is missing its profile. Try again in a moment.'); }
      return { user };
    }
    if (a === 'logout') {
      try { if (getTok()) await sbFetch('/auth/v1/logout?scope=local', { method: 'POST', body: {} }); } finally { setTok(null); }
      return {};
    }
    if (!(await freshToken())) {
      if (a === 'me') return { user: null };
      if (acct.user) signedOut();
      throw new ApiError(401, 'auth', 'Sign in again to sync.');
    }
    try {
      switch (a) {
        case 'me': {
          const user = await fetchMe();
          if (!user) setTok(null); // e.g. a session that never passed the authenticator code
          return { user };
        }
        case 'mfa_status': return { factor: verifiedTotp(await sbFetch('/auth/v1/user')) || null };
        case 'mfa_enroll': {
          // Clear any setup that was started and abandoned, then start a fresh one
          for (const f of totpFactors(await sbFetch('/auth/v1/user'))) {
            if (f.status !== 'verified') await sbFetch(`/auth/v1/factors/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
          }
          return await sbFetch('/auth/v1/factors', { method: 'POST', body: { factor_type: 'totp', friendly_name: 'Setbook', issuer: 'Setbook' } });
        }
        case 'mfa_confirm': {
          const d = await passCode(b.factorId, b.code, getTok().access);
          setTok(d);
          return {};
        }
        case 'mfa_remove': return await sbFetch(`/auth/v1/factors/${encodeURIComponent(b.factorId)}`, { method: 'DELETE' });
        case 'sync': return await rpc('sync', { since: b.since || 0, ops: b.ops || [] });
        case 'feed': return await rpc('feed', { page: q.before || '' });
        case 'people': return await rpc('people', { q: q.q || '' });
        case 'follow': case 'unfollow': return await rpc('set_follow', { username: b.username, follow: a === 'follow' });
        case 'gyms': return await rpc('gyms_list', { q: q.q || '' });
        case 'gym_create': return { user: await rpc('gym_create', { name: b.name, city: b.city || '' }).then(fetchMe) };
        case 'gym_join': return { user: await rpc('gym_join', { gym: b.id }).then(fetchMe) };
        case 'delete_account': return await rpc('delete_account');
        case 'gym_leave': return { user: await rpc('gym_leave').then(fetchMe) };
        case 'leaderboard': return await rpc('leaderboard', { scope: q.scope, board: q.board, metric: q.metric, win: q.window });
        case 'profile': {
          const patch = {};
          if ('share' in b) patch.share = !!b.share;
          if ('displayName' in b) patch.display_name = String(b.displayName).trim().replace(/\s+/g, ' ').slice(0, 60) || acct.user.username;
          await sbFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(getTok().id)}`, { method: 'PATCH', body: patch, prefer: 'return=minimal' });
          return { user: await fetchMe() };
        }
        default: throw new ApiError(400, 'error', 'Unknown action.');
      }
    } catch (e) {
      if (e.code === 'auth' && acct.user) signedOut();
      throw e;
    }
  }

  function setUser(user) {
    const before = storeKey();
    if ((user && user.id) !== (acct.user && acct.user.id)) acct.mfa = undefined;
    acct.user = user ? { id: user.id, username: user.username, displayName: user.displayName, email: user.email, share: user.share, gym: user.gym } : null;
    if (acct.user) localStorage.setItem(WHO, JSON.stringify(acct.user)); else localStorage.removeItem(WHO);
    if (storeKey() !== before) {
      if (acct.user) adoptGuestData(acct.user);
      db = load();
      for (const k of Object.keys(drafts)) delete drafts[k];
      buildIndex();
      syncUnitButtons();
    }
    renderAccount();
  }

  function signedOut() {
    if (!acct.user) return;
    setUser(null);
    toast('You were signed out. Sign in again to sync.');
    route();
  }

  // First sign-in on this browser: copy the signed-out log into the account and queue all of it for upload.
  // The signed-out log is then marked as claimed, so a different account signing in here starts empty.
  function adoptGuestData(user) {
    const k = `${KEY}.u${user.id}`;
    if (localStorage.getItem(k)) return;
    const guest = load(KEY);
    const mine = { v: 1, unit: guest.unit, sessions: [], custom: [], prefs: {}, outbox: [], rev: 0 };
    const hasData = guest.sessions.length || guest.custom.length || Object.keys(guest.prefs).length || (guest.plan && guest.plan.days && guest.plan.days.length);
    if (hasData && (!guest.claimedBy || guest.claimedBy === user.id)) {
      const mt = Date.now();
      mine.sessions = guest.sessions;
      mine.custom = guest.custom;
      mine.prefs = guest.prefs;
      mine.outbox = [
        ...guest.custom.map((c) => ({ k: 'c', id: c.id, d: customOut(c), mt })),
        ...guest.sessions.map((s) => ({ k: 's', id: s.id, d: sessionOut(s), mt })),
        ...Object.entries(guest.prefs).map(([id, p]) => ({ k: 'p', id, d: p, mt })),
      ];
      if (guest.plan && guest.plan.days && guest.plan.days.length) {
        mine.plan = guest.plan;
        mine.outbox.push({ k: 'plan', id: 'plan', d: guest.plan, mt });
      }
      guest.claimedBy = user.id;
      localStorage.setItem(KEY, JSON.stringify(guest));
      acct.imported = guest.sessions.length;
    }
    localStorage.setItem(k, JSON.stringify(mine));
  }

  // ---------- sync ----------
  let syncTimer;
  function scheduleSync(ms = 1200) {
    if (!acct.user || !acct.api) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, ms);
  }

  const sessionSig = (s) => JSON.stringify([s.ex, s.exName || '', s.date, s.sets.map((x) => [+x.w, +x.r]), s.rir ?? null, s.note || '', s.t]);

  function applyPull(res) {
    const pending = new Set(db.outbox.map((o) => `${o.k}:${o.id}`));
    let changed = false;

    const sess = new Map(db.sessions.map((s) => [s.id, s]));
    for (const r of res.sessions) {
      if (pending.has('s:' + r.id)) continue;
      const old = sess.get(r.id);
      if (r.deleted) { if (old) { sess.delete(r.id); changed = true; } continue; }
      const s = { id: r.id, ex: r.ex, exName: r.exName, date: r.date, sets: r.sets, rir: r.rir, note: r.note, t: r.t };
      if (!old || sessionSig(old) !== sessionSig(s)) { sess.set(r.id, s); changed = true; }
    }
    db.sessions = [...sess.values()];

    const cus = new Map(db.custom.map((c) => [c.id, c]));
    for (const r of res.custom) {
      if (pending.has('c:' + r.id)) continue;
      const old = cus.get(r.id);
      if (r.deleted) { if (old) { cus.delete(r.id); changed = true; } continue; }
      const c = { id: r.id, name: r.name, group: r.group, sec: r.sec || '', mm: r.mm || '', equip: r.equip, kind: r.kind, ...(r.rate ? { rate: r.rate } : {}) };
      if (!old || JSON.stringify(customOut(old)) !== JSON.stringify(customOut(c))) { cus.set(r.id, c); changed = true; }
    }
    db.custom = [...cus.values()];

    for (const r of res.prefs) {
      if (pending.has('p:' + r.id)) continue;
      const old = db.prefs[r.id];
      if (r.deleted) { if (old) { delete db.prefs[r.id]; delete drafts[r.id]; changed = true; } continue; }
      const p = { lo: r.lo, hi: r.hi, inc: r.inc, incUnit: r.incUnit };
      if (!old || JSON.stringify(old) !== JSON.stringify(p)) { db.prefs[r.id] = p; delete drafts[r.id]; changed = true; }
    }

    if ('plan' in res && !pending.has('plan:plan') && JSON.stringify(res.plan || null) !== JSON.stringify(db.plan || null)) {
      db.plan = res.plan || null;
      changed = true;
    }

    if (!pending.has('u:unit') && (res.unit === 'kg' || res.unit === 'lb') && res.unit !== db.unit) {
      db.unit = res.unit;
      for (const k of Object.keys(drafts)) delete drafts[k];
      changed = true;
    }
    db.rev = res.rev;
    return changed;
  }

  async function sync() {
    if (!acct.user || !acct.api || acct.syncing) return;
    acct.syncing = true;
    renderSyncStatus();
    const key = storeKey();
    let changed = false;
    let dropped = 0;
    try {
      for (let round = 0; round < 200; round++) {
        const batch = db.outbox.slice(0, 200);
        try {
          const res = await api('sync', { body: { since: db.rev || 0, ops: batch } });
          if (storeKey() !== key) return;
          db.outbox = db.outbox.filter((o) => !batch.includes(o));
          changed = applyPull(res) || changed;
        } catch (e) {
          if (e.status !== 422 || batch.length < 2 || storeKey() !== key) throw e;
          // One change was rejected: send them one at a time and drop only the bad ones, so the queue never jams.
          for (const op of batch) {
            try { changed = applyPull(await api('sync', { body: { since: db.rev || 0, ops: [op] } })) || changed; }
            catch (e2) { if (e2.status !== 422) throw e2; dropped++; }
            if (storeKey() !== key) return;
            db.outbox = db.outbox.filter((o) => o !== op);
          }
        }
        save();
        if (!db.outbox.length) break;
      }
      acct.offline = false;
      acct.error = '';
      acct.lastSync = Date.now();
      if (acct.imported) {
        toast(`Copied ${acct.imported} session${acct.imported === 1 ? '' : 's'} from this browser into your account.`);
        acct.imported = 0;
      } else if (dropped) {
        toast(`${dropped} change${dropped === 1 ? '' : 's'} could not be saved to your account and ${dropped === 1 ? 'was' : 'were'} skipped.`);
      }
    } catch (e) {
      if (e.code === 'network') acct.offline = true;
      else if (e.code !== 'auth') acct.error = e.message;
    } finally {
      acct.syncing = false;
    }
    if (storeKey() !== key) return;
    if (changed) refreshViews();
    renderSyncStatus();
  }

  // Re-render after data arrived from the server, without wiping out what the user is typing.
  function refreshViews() {
    buildIndex();
    syncUnitButtons();
    if (ui.view === 'train') {
      renderList();
      const a = document.activeElement;
      if (!(a && $('#detail').contains(a) && a.matches('input, textarea'))) renderDetail();
    } else if (ui.view === 'history') renderHistory();
    else if (ui.view === 'settings') renderSettings();
  }

  // ---------- account UI ----------
  function renderAccount() {
    const b = $('#acct-btn');
    b.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="7" r="3.2"/><path d="M3.8 17c.9-3.2 3.4-5 6.2-5s5.3 1.8 6.2 5"/></svg><span class="acct-label">${acct.user ? '@' + esc(acct.user.username) : 'Sign in'}</span>`;
    b.setAttribute('aria-label', acct.user ? `Account: ${acct.user.username}` : 'Sign in');
    renderSyncStatus();
  }

  function syncText() {
    if (!acct.user) return '';
    const n = db.outbox.length;
    if (acct.syncing) return n ? `Syncing ${n} change${n === 1 ? '' : 's'}…` : 'Syncing…';
    if (acct.offline) return n ? `Offline. ${n} change${n === 1 ? '' : 's'} will sync when you're back online.` : 'Offline. Your log still works and will sync when you reconnect.';
    if (acct.error) return `Sync problem: ${acct.error}`;
    if (n) return `${n} change${n === 1 ? '' : 's'} waiting to sync.`;
    if (acct.lastSync) return `Everything is synced. Last checked ${new Date(acct.lastSync).toLocaleTimeString(LOC(), { hour: 'numeric', minute: '2-digit' })}.`;
    return 'Everything is synced.';
  }

  function renderSyncStatus() {
    const el = $('#sync-status');
    if (el) el.textContent = syncText();
    const b = $('#acct-btn');
    if (b) b.classList.toggle('pending', !!(acct.user && (acct.offline || db.outbox.length)));
  }

  function twoStepSection() {
    if (acct.mfa === undefined) loadMfa();
    const m = acct.mfa;
    let body;
    if (m === 'loading') body = '<p class="muted">Checking…</p>';
    else if (m === 'error') body = '<p class="muted">Couldn’t check right now.</p><button type="button" class="btn" data-act="mfa-retry">Try again</button>';
    else if (m) body = `<p class="muted"><span class="pill pill-on">On</span> Signing in asks for the 6-digit code from your authenticator app as well as your password.</p>
        <p class="muted small">If you lose the app you won’t be able to sign in, so keep it backed up or synced.</p>
        <button type="button" class="btn" data-act="mfa-off">Turn off two-step sign-in</button>`;
    else body = `<p class="muted">Add a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 2FAS…) to every sign-in, so someone who learns your password still can’t get in.</p>
        <button type="button" class="btn primary" data-act="mfa-on">Turn on two-step sign-in</button>`;
    return `<section class="setting" id="two-step"><h2>Two-step sign-in</h2>${body}</section>`;
  }
  async function loadMfa() {
    acct.mfa = 'loading';
    try { acct.mfa = (await api('mfa_status')).factor || false; }
    catch (e) { acct.mfa = 'error'; }
    if (location.hash === '#/settings') route();
  }

  function accountSection() {
    if (!acct.api) return '';
    if (!acct.user) {
      return `<section class="setting">
        <h2>Account</h2>
        <p class="muted">Sign in to back up your log, use it on more than one device, and follow friends and your gym. Your log keeps working without an account.</p>
        ${acct.error ? `<p class="form-error">${esc(acct.error)}</p>` : ''}
        <div class="btn-row">
          <button type="button" class="btn primary" data-act="auth" data-mode="register">Create account</button>
          <button type="button" class="btn" data-act="auth" data-mode="login">Sign in</button>
        </div>
      </section>`;
    }
    const u = acct.user;
    return `<section class="setting">
        <h2>Account</h2>
        <p class="muted">Signed in as <strong class="ink" translate="no">@${esc(u.username)}</strong>${u.email ? ` (${esc(u.email)})` : ''}.</p>
        <p class="sync-line" id="sync-status">${esc(syncText())}</p>
        <form class="inline-form" id="name-form">
          <label class="field">Name shown to others<input name="displayName" maxlength="60" value="${esc(u.displayName)}" autocomplete="name"></label>
          <button type="submit" class="btn">Save name</button>
        </form>
        <div class="btn-row">
          <button type="button" class="btn" data-act="sync-now">Sync now</button>
          <button type="button" class="btn" data-act="logout">Sign out</button>
        </div>
      </section>
      ${twoStepSection()}
      <section class="setting">
        <h2>Delete account</h2>
        <p class="muted">Erases your account, profile, sessions, notes, exercises, follows and gym membership from the server for good. Gyms you created stay, without your name. Download your data first if you want to keep it.</p>
        <button type="button" class="btn danger" data-act="delete-account">Delete my account</button>
      </section>
      <section class="setting">
        <h2>Sharing</h2>
        <p class="muted">When sharing is on, people who follow you and members of your gym see your sessions, and your best lifts can appear on leaderboards with your gym’s name. Everyone signed in can see your username and name. Notes are always private. <a href="privacy.html#visible">What others can see</a></p>
        <div class="seg seg-wide">
          <button type="button" data-act="share" data-v="1" aria-pressed="${!!u.share}">Share my training</button>
          <button type="button" data-act="share" data-v="0" aria-pressed="${!u.share}">Keep it private</button>
        </div>
      </section>`;
  }

  // ---------- sign-in dialog ----------
  const authDlg = $('#auth-dlg');
  let authMode = 'login';
  function openAuth(mode = 'login') {
    authMode = mode;
    mfaPending = null;
    showAuthForm();
    const f = $('#auth-form');
    f.reset();
    $('#auth-error').textContent = '';
    renderAuthMode();
    authDlg.showModal();
    if (acct.api) f.email.focus(); else $('#auth-cancel').focus();
  }
  function renderAuthMode() {
    $('#auth-form').classList.toggle('no-server', !acct.api);
    if (!acct.api) {
      $('#auth-title').textContent = 'Accounts need the Setbook server';
      $('#auth-note').textContent = location.protocol === 'file:'
        ? 'You opened Setbook as a file, so there is no server to sign in to. Your log is saved in this browser and keeps working.'
        : 'This copy of Setbook is running without its server, so sign-in, the community and leaderboards are off here. Your log is saved in this browser and keeps working.';
      $('#auth-cancel').textContent = 'Close';
      return;
    }
    $('#auth-cancel').textContent = 'Cancel';
    const reg = authMode === 'register';
    $('#auth-title').textContent = reg ? 'Create your account' : 'Sign in';
    $$('#auth-form .reg-only').forEach((el) => { el.hidden = !reg; el.querySelectorAll('input').forEach((i) => { i.disabled = !reg; }); });
    $('#auth-form').password.autocomplete = reg ? 'new-password' : 'current-password';
    $('#auth-submit').textContent = reg ? 'Create account' : 'Sign in';
    $('#auth-switch').innerHTML = reg
      ? 'Already have an account? <button type="button" class="link" data-auth-mode="login">Sign in</button>'
      : 'New here? <button type="button" class="link" data-auth-mode="register">Create an account</button>';
    const guest = load(KEY);
    const n = guest.sessions.length;
    $('#auth-note').textContent = n && !guest.claimedBy
      ? `The ${n} session${n === 1 ? '' : 's'} logged on this browser will be copied into your account.`
      : '';
  }
  $('#auth-switch').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-auth-mode]');
    if (!b) return;
    authMode = b.dataset.authMode;
    $('#auth-error').textContent = '';
    renderAuthMode();
  });
  $('#auth-cancel').addEventListener('click', () => authDlg.close());

  // "Check your inbox": shown after sign-up, and when someone tries to sign in before confirming
  let verifyEmail = '';
  let resendTimer = null;
  function showAuthForm() {
    $('#auth-form').hidden = false;
    $('#auth-verify').hidden = true;
    $('#auth-code').hidden = true;
  }
  function showCodeStep() {
    $('#auth-form').hidden = true;
    $('#auth-code').hidden = false;
    $('#auth-code').reset();
    $('#code-error').textContent = '';
    $('#auth-code').code.focus();
  }
  const cleanCode = (v) => String(v).replace(/\D/g, '').slice(0, 6);
  $('#auth-code').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target, err = $('#code-error'), btn = $('#code-submit');
    const code = cleanCode(f.code.value);
    err.textContent = '';
    if (code.length !== 6) { err.textContent = 'Type all 6 digits.'; f.code.focus(); return; }
    btn.disabled = true;
    try {
      const res = await api('mfa_verify', { body: { code } });
      setUser(res.user);
      authDlg.close();
      toast(`Signed in as @${res.user.username}.`);
      route();
      sync();
    } catch (e) {
      if (e.code === 'mfa_gone') { showAuthForm(); $('#auth-error').textContent = e.message; return; }
      err.textContent = e.code === 'network' ? "Can't reach the server. Check your connection." : e.message;
      f.code.select();
    } finally {
      btn.disabled = false;
    }
  });
  $('#code-cancel').addEventListener('click', () => { mfaPending = null; authDlg.close(); });
  authDlg.addEventListener('close', () => { mfaPending = null; });
  function showVerify(email, { lead, note = '', canResendNow = false } = {}) {
    verifyEmail = email;
    $('#auth-form').hidden = true;
    $('#auth-verify').hidden = false;
    $('#verify-lead').innerHTML = lead || `We sent a confirmation link to <strong>${esc(email)}</strong>. Open it and you’ll be signed in to your new account.`;
    $('#verify-note').textContent = note;
    $('#verify-error').textContent = '';
    startResendCooldown(canResendNow ? 0 : 60);
    if (!authDlg.open) authDlg.showModal();
    $('#verify-done').focus();
  }
  function startResendCooldown(sec) {
    const b = $('#verify-resend');
    clearInterval(resendTimer);
    const tick = () => {
      b.disabled = sec > 0;
      b.textContent = sec > 0 ? `Resend in ${sec}s` : 'Resend email';
      if (sec-- <= 0) clearInterval(resendTimer);
    };
    tick();
    if (sec >= 0) resendTimer = setInterval(tick, 1000);
  }
  $('#verify-resend').addEventListener('click', async () => {
    const b = $('#verify-resend');
    $('#verify-error').textContent = '';
    b.disabled = true;
    try {
      await api('resend', { body: { email: verifyEmail } });
      $('#verify-note').textContent = `Sent again. It can take a minute or two; check spam or promotions too.`;
      startResendCooldown(60);
    } catch (e) {
      $('#verify-error').textContent = e.code === 'network' ? "Can't reach the server. Check your connection." : e.message;
      startResendCooldown(e.code === 'rate' ? 60 : 0);
    }
  });
  $('#verify-done').addEventListener('click', () => { clearInterval(resendTimer); authDlg.close(); });
  $('#verify-back').addEventListener('click', () => {
    clearInterval(resendTimer);
    showAuthForm();
    $('#auth-form').email.value = verifyEmail;
    $('#auth-form').email.focus();
  });
  authDlg.addEventListener('close', () => clearInterval(resendTimer));
  $('#auth-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = $('#auth-submit');
    const err = $('#auth-error');
    err.textContent = '';
    const body = { email: f.email.value.trim(), password: f.password.value };
    if (authMode === 'register') {
      body.username = f.username.value.trim().toLowerCase();
      body.displayName = f.displayName.value.trim();
      body.unit = db.unit;
      if (!/^[a-z0-9_]{3,20}$/.test(body.username)) { err.textContent = 'Usernames use 3 to 20 lowercase letters, numbers or underscores.'; f.username.focus(); return; }
      if (body.password.length < 8) { err.textContent = 'Use at least 8 characters for the password.'; f.password.focus(); return; }
      if (!f.consent.checked) { err.textContent = 'Tick the box to confirm your age and agree to the terms and privacy policy.'; f.consent.focus(); return; }
      body.terms = TERMS_VERSION;
    }
    btn.disabled = true;
    try {
      const res = await api(authMode === 'register' ? 'register' : 'login', { body });
      setUser(res.user);
      authDlg.close();
      toast(res.created ? `Welcome, ${res.user.displayName}.` : `Signed in as @${res.user.username}.`);
      route();
      sync();
    } catch (e) {
      if (e.code === 'confirm') { showVerify(body.email); return; }
      if (e.code === 'mfa') { showCodeStep(); return; }
      if (e.code === 'email_not_confirmed') {
        showVerify(body.email, {
          lead: `<strong>${esc(body.email)}</strong> hasn’t been confirmed yet. Open the link in the email we sent when you signed up, or get a new one.`,
          canResendNow: true,
        });
        return;
      }
      err.textContent = e.code === 'network' ? "Can't reach the server. Check your connection." : e.message;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- two-step set-up ----------
  const mfaDlg = $('#mfa-dlg');
  let mfaSetup = null;
  async function startMfaSetup() {
    let r;
    try { r = await api('mfa_enroll', { body: {} }); }
    catch (e) { toast(e.code === 'network' ? 'Can’t reach the server. Try again when you’re online.' : e.message); return; }
    mfaSetup = { factorId: r.id, done: false };
    const qr = String(r.totp.qr_code || '');
    $('#mfa-qr').src = qr.startsWith('data:') ? qr : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qr);
    $('#mfa-secret').textContent = String(r.totp.secret || '').replace(/(.{4})/g, '$1 ').trim();
    $('#mfa-link').href = r.totp.uri;
    $('#mfa-form').reset();
    $('#mfa-error').textContent = '';
    mfaDlg.showModal();
    $('#mfa-form').code.focus();
  }
  $('#mfa-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target, err = $('#mfa-error'), btn = $('#mfa-submit');
    const code = cleanCode(f.code.value);
    err.textContent = '';
    if (code.length !== 6) { err.textContent = 'Type the 6-digit code the app shows for Setbook.'; f.code.focus(); return; }
    btn.disabled = true;
    try {
      await api('mfa_confirm', { body: { factorId: mfaSetup.factorId, code } });
      mfaSetup.done = true;
      acct.mfa = { id: mfaSetup.factorId };
      mfaDlg.close();
      toast('Two-step sign-in is on.');
      route();
    } catch (e) {
      err.textContent = e.code === 'network' ? "Can't reach the server. Check your connection." : e.message;
      f.code.select();
    } finally {
      btn.disabled = false;
    }
  });
  // An unfinished set-up is removed so it can't get in the way next time
  function dropMfaSetup() {
    if (mfaSetup && !mfaSetup.done) api('mfa_remove', { body: { factorId: mfaSetup.factorId } }).catch(() => {});
    mfaSetup = null;
  }
  $('#mfa-cancel').addEventListener('click', () => { dropMfaSetup(); mfaDlg.close(); });
  mfaDlg.addEventListener('cancel', dropMfaSetup); // Escape key
  mfaDlg.addEventListener('close', dropMfaSetup);
  async function turnOffMfa() {
    const m = acct.mfa;
    if (!m || !m.id) return;
    if (!confirm('Turn off two-step sign-in? Your password alone will be enough to sign in again.')) return;
    try {
      await api('mfa_remove', { body: { factorId: m.id } });
      acct.mfa = false;
      toast('Two-step sign-in is off.');
      route();
    } catch (e) {
      toast(e.code === 'network' ? 'Can’t reach the server. Try again when you’re online.' : e.message);
    }
  }

  // GDPR erasure: the server deletes the account and everything that belongs to it, then this browser forgets it too
  async function deleteAccount() {
    const u = acct.user;
    if (!u) return;
    const typed = prompt(`This permanently deletes @${u.username} and all of its data on every device. It can’t be undone.\n\nType your username to confirm:`);
    if (typed === null) return;
    if (typed.trim().replace(/^@/, '').toLowerCase() !== u.username) { toast('The username didn’t match, so nothing was deleted.'); return; }
    try {
      await api('delete_account', { body: {} });
    } catch (e) {
      toast(e.code === 'network' ? 'Can’t reach the server, so nothing was deleted. Try again when you’re online.' : `Couldn’t delete the account: ${e.message}`);
      return;
    }
    localStorage.removeItem(storeKey());
    try { await api('logout', { body: {} }); } catch (e) { /* the account is gone; the local sign-out below is what matters */ }
    setUser(null);
    toast('Your account and its data have been deleted.');
    location.hash = '#/';
    route();
  }

  async function logout() {
    if (db.outbox.length) await sync();
    const n = db.outbox.length;
    if (n && !confirm(`${n} change${n === 1 ? " hasn't" : "s haven't"} reached the server yet. They stay on this browser and upload the next time you sign in. Sign out anyway?`)) return;
    try { await api('logout', { body: {} }); } catch (e) { /* signing out locally still works offline */ }
    setUser(null);
    toast('Signed out. This browser now shows your signed-out log.');
    route();
  }

  // ---------- community ----------
  const comm = { tab: 'feed', feed: [], next: null, peopleQ: '', board: { scope: 'all', board: 'big3', metric: 'e1rm', window: '90' }, gymQ: '', token: 0 };

  function personName(p) {
    return `<span class="who-name" translate="no">${esc(p.displayName)}</span> <span class="muted" translate="no">@${esc(p.username)}</span>`;
  }
  function exLabel(id, name) {
    const e = BY_ID.get(id);
    return e && !e.orphan ? `<a href="#/ex/${encodeURIComponent(id)}" translate="no">${esc(e.name)}</a>` : name ? `<span translate="no">${esc(name)}</span>` : '<span>Exercise</span>';
  }

  function renderCommunity(tab) {
    comm.tab = tab;
    const el = $('#view-community');
    const tabs = [['feed', 'Feed', '#/community'], ['boards', 'Leaderboards', '#/community/boards'], ['people', 'People', '#/community/people'], ['gym', 'Gym', '#/community/gym']];
    const head = `<h1>Community</h1>
      <nav class="tabs" aria-label="Community">${tabs.map(([k, label, href]) => `<a href="${href}"${k === tab ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
    if (!acct.api) {
      el.innerHTML = `<div class="page-inner">${head}
        <div class="notice"><p>The feed, leaderboards and gyms run on the Setbook server, and this copy is running without it. Your own log, plan and progress all work here.</p></div></div>`;
      return;
    }
    if (!acct.user) {
      el.innerHTML = `<div class="page-inner">${head}
        ${emptyState('crew', 'Lift with your friends', 'Sign in to see what friends and your gym are lifting, climb the leaderboards, and share your own sessions.', `<button type="button" class="btn primary" data-act="auth" data-mode="register">Create account</button>
        <button type="button" class="btn" data-act="auth" data-mode="login">Sign in</button>`)}</div>`;
      return;
    }
    el.innerHTML = `<div class="page-inner">${head}<div id="comm-body" class="comm-body"><p class="muted">Loading…</p></div></div>`;
    if (tab === 'feed') loadFeed(true);
    else if (tab === 'boards') renderBoards();
    else if (tab === 'people') renderPeople();
    else renderGym();
  }

  function commError(e) {
    const body = $('#comm-body');
    if (!body) return;
    body.innerHTML = e.code === 'network'
      ? `<div class="notice"><p>You're offline. The community pages need a connection; your own log keeps working.</p></div>`
      : `<div class="notice"><p class="form-error">${esc(e.message)}</p></div>`;
  }

  async function loadFeed(reset) {
    const tok = ++comm.token;
    try {
      const res = await api('feed', { query: reset || !comm.next ? {} : { before: comm.next } });
      if (tok !== comm.token || comm.tab !== 'feed' || ui.view !== 'community') return;
      comm.feed = reset ? res.items : comm.feed.concat(res.items);
      comm.next = res.next;
      renderFeed();
    } catch (e) { if (tok === comm.token) commError(e); }
  }

  function renderFeed() {
    const body = $('#comm-body');
    if (!comm.feed.length) {
      body.innerHTML = emptyState('crew', 'Your feed is empty', 'Sessions you log, and those of people you follow and your gym, show up here.',
        `<a class="btn primary" href="#/community/people">Find people to follow</a>${acct.user.gym ? '' : '<a class="btn" href="#/community/gym">Join your gym</a>'}`);
      return;
    }
    const days = new Map();
    for (const it of comm.feed) { if (!days.has(it.date)) days.set(it.date, []); days.get(it.date).push(it); }
    body.innerHTML = [...days].map(([date, items]) => `<section class="day">
        <h2>${fmtDate(date, true)}</h2>
        <ul class="feed">${items.map((it) => {
          const bw = it.sets.every((s) => s.w === 0);
          const e1 = bw ? '' : `<span class="feed-e1">Est. 1RM ${fmt(Math.round(toU(it.e1rm) * 10) / 10)} ${db.unit}</span>`;
          return `<li>
            <div class="feed-who">${it.isMe ? '<span class="who-name">You</span>' : personName(it)}</div>
            <div class="feed-ex">${exLabel(it.ex, it.exName)}${it.pr ? '<span class="tag tag-pr">PR</span>' : ''}</div>
            <div class="feed-sets">${setsSummary(it.sets)}${it.rir != null ? ` <span class="muted nowrap">${it.rir >= 3 ? '3+' : it.rir} in reserve</span>` : ''}${e1}</div>
          </li>`;
        }).join('')}</ul></section>`).join('')
      + (comm.next ? `<button type="button" class="more" data-act="feed-more">Show older sessions</button>` : '');
  }

  async function renderPeople() {
    const body = $('#comm-body');
    if (!$('#people-q')) {
      body.innerHTML = `<div class="search people-search">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="M13 13l4 4"/></svg>
          <input id="people-q" type="search" placeholder="Search by username or name" autocomplete="off" spellcheck="false" aria-label="Search people" value="${esc(comm.peopleQ)}">
        </div><div id="people-list"><p class="muted">Loading…</p></div>`;
    }
    const tok = ++comm.token;
    try {
      const res = await api('people', { query: comm.peopleQ ? { q: comm.peopleQ } : {} });
      if (tok !== comm.token || !$('#people-list')) return;
      const list = res.people;
      const label = comm.peopleQ
        ? (list.length ? `${list.length} found` : 'Nobody found')
        : `Following ${list.length}, ${res.followers} follower${res.followers === 1 ? '' : 's'}`;
      $('#people-list').innerHTML = `<h3 class="list-label flush">${label}</h3>` + (list.length ? `<ul class="people">${list.map((p) => `<li>
          <div class="people-main">${personName(p)}<div class="people-meta">${p.gym ? `<span translate="no">${esc(p.gym)}</span>` : 'No gym'}${p.share ? '' : ', private'}</div></div>
          ${p.isMe ? '<span class="muted small">You</span>' : `<button type="button" class="btn small${p.following ? '' : ' primary'}" data-act="${p.following ? 'unfollow' : 'follow'}" data-user="${esc(p.username)}">${p.following ? 'Following' : 'Follow'}</button>`}
        </li>`).join('')}</ul>` : (comm.peopleQ ? '' : `<p class="muted">Search for friends by their username to follow them.</p>`));
    } catch (e) { if (tok === comm.token) commError(e); }
  }

  async function renderGym() {
    const body = $('#comm-body');
    const tok = ++comm.token;
    const gym = acct.user.gym;
    try {
      if (!gym) {
        const res = await api('gyms', { query: comm.gymQ ? { q: comm.gymQ } : {} });
        if (tok !== comm.token || !$('#comm-body')) return;
        if (!$('#gym-q')) {
          body.innerHTML = `<p class="muted lead">Join your gym to see how you compare with the people you train next to.</p>
            <div class="search people-search">
              <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="M13 13l4 4"/></svg>
              <input id="gym-q" type="search" placeholder="Search gyms by name or city" autocomplete="off" aria-label="Search gyms" value="${esc(comm.gymQ)}">
            </div>
            <div id="gym-list"></div>
            <form class="inline-form gym-new" id="gym-form">
              <h3 class="list-label flush">Not listed? Add it</h3>
              <div class="field-row">
                <label class="field">Gym name<input name="name" required minlength="2" maxlength="80" autocomplete="off"></label>
                <label class="field">City<input name="city" maxlength="80" autocomplete="off"></label>
              </div>
              <button type="submit" class="btn">Add and join</button>
            </form>`;
        }
        $('#gym-list').innerHTML = res.gyms.length
          ? `<ul class="people">${res.gyms.map((g) => `<li><div class="people-main"><span class="who-name" translate="no">${esc(g.name)}</span>
              <div class="people-meta">${g.city ? `<span translate="no">${esc(g.city)}</span>, ` : ''}${g.members} member${g.members === 1 ? '' : 's'}</div></div>
              <button type="button" class="btn small" data-act="gym-join" data-id="${g.id}">Join</button></li>`).join('')}</ul>`
          : `<p class="muted">${comm.gymQ ? 'No gyms match that search.' : 'No gyms yet. Add yours below.'}</p>`;
        return;
      }
      body.innerHTML = `<div class="gym-head">
          <div><h2 translate="no">${esc(gym.name)}</h2>${gym.city ? `<p class="muted" translate="no">${esc(gym.city)}</p>` : ''}</div>
          <button type="button" class="link small" data-act="gym-leave">Leave gym</button>
        </div><div id="board"></div>`;
      await loadBoard('gym', tok);
    } catch (e) { if (tok === comm.token) commError(e); }
  }

  // ---------- leaderboards ----------
  function renderBoards() {
    $('#comm-body').innerHTML = `<div class="seg seg-scope" role="group" aria-label="Who to compare with">
        <button type="button" data-act="board-scope" data-v="all" aria-pressed="${comm.board.scope === 'all'}">Everyone</button>
        <button type="button" data-act="board-scope" data-v="gym" aria-pressed="${comm.board.scope === 'gym'}">${acct.user.gym ? `<span translate="no">${esc(acct.user.gym.name)}</span>` : 'My gym'}</button>
      </div><div id="board"></div>`;
    loadBoard(comm.board.scope, ++comm.token);
  }

  async function loadBoard(scope, tok) {
    const b = comm.board;
    const box = $('#board');
    if (scope === 'gym' && !acct.user.gym) {
      box.innerHTML = `<div class="notice"><p>Join your gym to compare with the people you train next to.</p><p><a href="#/community/gym">Find your gym</a></p></div>`;
      return;
    }
    try {
      const res = await api('leaderboard', { query: { scope, board: b.board, metric: b.metric, window: b.window } });
      if (tok !== comm.token || !$('#board')) return;
      b.board = res.board;
      $('#board').innerHTML = boardHtml(res, scope);
    } catch (e) { if (tok === comm.token) commError(e); }
  }

  function boardHtml(res, scope) {
    const b = comm.board;
    const exName = (id) => { const e = BY_ID.get(id); return e && !e.orphan ? e.name : (res.exercises.find((x) => x.id === id) || {}).name || 'Exercise'; };
    const opts = [['big3', 'Squat + bench + deadlift'], ['sessions', 'Most training days'], ...res.exercises.map((x) => [x.id, exName(x.id)])];
    if (!opts.some(([id]) => id === res.board)) opts.push([res.board, exName(res.board)]);
    const isSessions = res.board === 'sessions';
    const label = isSessions ? 'Training days' : res.board === 'big3' ? (b.metric === 'top' ? 'Total, heaviest sets' : 'Total, est. 1RM') : (b.metric === 'top' ? 'Heaviest set' : 'Best est. 1RM');
    const val = (r) => isSessions ? String(r.value) : `${fmt(Math.round(toU(r.value) * (res.board === 'big3' ? 1 : 10)) / (res.board === 'big3' ? 1 : 10))} <small>${db.unit}</small>`;
    const empty = res.board === 'big3'
      ? 'Nobody here has logged all three of squat, bench press and deadlift yet. Log the three barbell lifts to get on this board.'
      : isSessions ? 'No sessions logged in this period yet.' : 'Nobody has logged this exercise in this period yet.';
    return `<div class="board-controls">
        <label class="sr" for="board-ex">Board</label>
        <select id="board-ex">${opts.map(([id, n]) => `<option value="${esc(id)}"${id === res.board ? ' selected' : ''}${id === 'big3' || id === 'sessions' ? '' : ' translate="no"'}>${esc(n)}</option>`).join('')}</select>
        ${isSessions ? '' : `<div class="seg" role="group" aria-label="Measure">${[['e1rm', 'Est. 1RM'], ['top', 'Heaviest set']].map(([k, l]) => `<button type="button" data-act="board-metric" data-v="${k}" aria-pressed="${b.metric === k}">${l}</button>`).join('')}</div>`}
        <div class="seg" role="group" aria-label="Period">${[['90', '90 days'], ['all', 'All time']].map(([k, l]) => `<button type="button" data-act="board-window" data-v="${k}" aria-pressed="${b.window === k}">${l}</button>`).join('')}</div>
      </div>
      ${res.rows.length ? `<ol class="board">${res.rows.map((r, i) => `<li class="${r.isMe ? 'me' : ''}${i < 3 ? ` podium podium-${i + 1}` : ''}">
          <span class="rank">${i + 1}</span>
          <span class="board-who">${r.isMe ? '<span class="who-name">You</span>' : personName(r)}${scope === 'all' && r.gym ? `<span class="board-gym" translate="no">${esc(r.gym)}</span>` : ''}</span>
          <span class="board-val">${val(r)}</span>
        </li>`).join('')}</ol>
        <p class="muted small board-note">${label}${isSessions ? ' with at least one logged session' : ''}${b.metric === 'e1rm' && !isSessions ? ', estimated from each lifter\'s best set with the Epley formula' : ''}. People who keep their training private are not listed.</p>`
        : `<div class="notice"><p>${empty}</p>${b.window === '90' ? '<button type="button" class="link small" data-act="board-window" data-v="all">Show all time</button>' : ''}</div>`}`;
  }

  async function commAction(act, a) {
    try {
      if (act === 'follow' || act === 'unfollow') {
        a.disabled = true;
        await api(act, { body: { username: a.dataset.user } });
        renderPeople();
      } else if (act === 'gym-join') {
        const res = await api('gym_join', { body: { id: +a.dataset.id } });
        setUser(res.user);
        comm.board.board = 'big3';
        renderCommunity('gym');
      } else if (act === 'gym-leave') {
        if (!confirm(`Leave ${acct.user.gym.name}?`)) return;
        const res = await api('gym_leave', { body: {} });
        setUser(res.user);
        renderCommunity('gym');
      }
    } catch (e) {
      a.disabled = false;
      toast(e.code === 'network' ? "You're offline." : e.message);
    }
  }

  // ---------- routing ----------
  function route() {
    let h = decodeURIComponent(location.hash.replace(/^#/, '')) || '/';
    // Signed in from the welcome screen: go straight to the app
    if (h === '/welcome' && acct.user) { history.replaceState(null, '', '#/'); h = '/'; }
    const m = h.match(/^\/ex\/(.+)$/);
    ui.view = h === '/welcome' ? 'welcome' : h.startsWith('/history') ? 'history' : h.startsWith('/settings') ? 'settings' : h.startsWith('/community') ? 'community' : h.startsWith('/plan') ? 'plan' : h.startsWith('/food') ? 'food' : 'train';
    if (ui.view !== 'welcome' && ui.lastView === 'welcome') markWelcomed();
    document.body.classList.toggle('on-welcome', ui.view === 'welcome');
    const prevEx = ui.exId, prevView = ui.lastView;
    ui.exId = m ? m[1] : null;
    if (ui.exId && ui.exId !== prevEx) ui.loadAnim = true;
    ui.lastView = ui.view;
    document.body.classList.toggle('has-detail', !!ui.exId);
    if (prevView && (prevView !== ui.view || (ui.view === 'train' && prevEx !== ui.exId))) {
      const v = ui.view === 'train' ? $('#detail') : $('#view-' + ui.view);
      if (v) { v.classList.remove('view-in'); void v.offsetWidth; v.classList.add('view-in'); }
    }
    $('#view-train').hidden = ui.view !== 'train';
    $('#view-history').hidden = ui.view !== 'history';
    $('#view-settings').hidden = ui.view !== 'settings';
    $('#view-community').hidden = ui.view !== 'community';
    $('#view-plan').hidden = ui.view !== 'plan';
    $('#view-food').hidden = ui.view !== 'food';
    $('#view-welcome').hidden = ui.view !== 'welcome';
    $$('[data-nav]').forEach((a) => a.toggleAttribute('aria-current', a.dataset.nav === ui.view));
    if (ui.view === 'train') {
      renderDetail();
      renderList();
      if (ui.exId) {
        if (window.matchMedia('(max-width: 859px)').matches) window.scrollTo(0, 0);
        else $('#detail').scrollTop = 0;
        $('#list [aria-current]')?.scrollIntoView({ block: 'nearest' });
      }
    } else if (ui.view === 'history') renderHistory();
    else if (ui.view === 'plan') renderPlan();
    else if (ui.view === 'food') window.SetbookFood.render(h.replace(/^\/food\/?/, ''));
    else if (ui.view === 'welcome') { renderWelcome(); window.scrollTo(0, 0); }
    else if (ui.view === 'community') renderCommunity(h.startsWith('/community/people') ? 'people' : h.startsWith('/community/gym') ? 'gym' : h.startsWith('/community/boards') ? 'boards' : 'feed');
    else renderSettings();
  }

  function syncUnitButtons() {
    $$('.unit-switch button[data-unit]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.unit === db.unit));
  }

  // ---------- language ----------
  const curLang = () => (window.SETBOOK_I18N ? window.SETBOOK_I18N.lang : 'en');
  function syncLangButtons() {
    $$('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.lang === curLang()));
  }
  function setLang(lang) {
    if (!window.SETBOOK_I18N || lang === curLang()) return;
    window.SETBOOK_I18N.set(lang);
    // Rebuild what was drawn with the old language: search words, filters, the account button and the page
    buildIndex();
    renderFilters();
    renderAccount();
    syncLangButtons();
    route();
  }

  function setUnit(u) {
    if (db.unit === u) return;
    db.unit = u;
    queue('u', 'unit', u);
    save();
    for (const k of Object.keys(drafts)) delete drafts[k];
    syncUnitButtons();
    route();
  }

  // ---------- custom exercise dialog ----------
  const dlg = $('#custom-dlg');
  let editingId = null; // set while the dialog edits an existing exercise
  $('#rate-inputs').innerHTML = RATE_PARTS.map((p) => `<div class="rate-row" role="radiogroup" aria-labelledby="rl-${p.key}" data-part="${p.key}">
      <span class="rate-label" id="rl-${p.key}">${p.label}<small>${p.ask}</small></span>
      <span class="rate-seg">${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="r-${p.key}" value="${n}"><span class="sr">${n} of 5</span></label>`).join('')}</span>
      <span class="rate-say" id="rs-${p.key}">Not rated yet</span>
    </div>`).join('');
  function readRate(f) {
    const r = {};
    for (const p of RATE_PARTS) { const v = +(f[`r-${p.key}`].value || 0); if (v) r[p.key] = v; }
    return r;
  }
  function paintRate() {
    const f = $('#custom-form');
    const r = readRate(f);
    for (const p of RATE_PARTS) {
      const v = r[p.key] || 0;
      document.querySelectorAll(`.rate-row[data-part="${p.key}"] label`).forEach((l, i) => l.classList.toggle('on', i < v));
      $(`#rs-${p.key}`).textContent = v ? p.say[v] : 'Not rated yet';
    }
    const done = validRate(r);
    $('#rate-total').innerHTML = done
      ? (() => { const s = rateScore(RATE_PARTS.map((p) => ({ v: r[p.key] }))); return `<strong>${ratingWord(s)} for muscle growth</strong> <span class="muted">${s.toFixed(1)} of 5</span>`; })()
      : `<span class="muted">${Object.keys(r).length} of 4 filled in</span>`;
    if (done) $('#custom-error').textContent = '';
  }
  function setRate(f, r) {
    for (const p of RATE_PARTS) {
      const want = r && r[p.key] ? String(r[p.key]) : '';
      for (const el of f[`r-${p.key}`]) el.checked = el.value === want;
    }
    paintRate();
  }
  function openCustom(name = '', id = null) {
    const f = $('#custom-form');
    const c = id ? db.custom.find((x) => x.id === id) : null;
    editingId = c ? c.id : null;
    f.reset();
    f.name.value = c ? c.name : name;
    const group = c ? c.group : ui.group || 'Chest';
    const equip = c ? c.equip : ui.equip || 'Barbell';
    f.group.innerHTML = GROUPS.map((g) => `<option${group === g ? ' selected' : ''}>${g}</option>`).join('');
    f.equip.innerHTML = EQUIP.map((g) => `<option${equip === g ? ' selected' : ''}>${g}</option>`).join('');
    if (c) f.kind.value = c.kind;
    $('#custom-title').textContent = c ? 'Edit exercise' : 'New exercise';
    $('#custom-submit').textContent = c ? 'Save changes' : 'Add exercise';
    $('#custom-error').textContent = '';
    setRate(f, c && validRate(c.rate) ? c.rate : null);
    pickMain.clear(); pickAlso.clear();
    if (c) { wordMuscles(c.mm).forEach((id) => pickMain.add(id)); wordMuscles(c.sec, c.group).forEach((id) => { if (!pickMain.has(id)) pickAlso.add(id); }); }
    paintMuscles();
    dlg.showModal();
    f.name.focus();
  }
  // Muscle picker: narrow the main group to specific muscles, and add what else it works,
  // first by group and then muscle by muscle. Tapping a muscle on the drawing does the same.
  const pickMain = new Set(), pickAlso = new Set();
  const PICK_GROUPS = GROUPS.filter((g) => GROUP_MUSCLES[g]);
  const pickChip = (id, on, kind) => `<button type="button" class="chip pick pick-${kind}" data-pick="${kind}" data-m="${id}" aria-pressed="${on}">${MUSCLE[id][0].replace(/ \(.*\)$/, '')}</button>`;
  function paintMuscles() {
    const f = $('#custom-form'), g = f.group.value;
    const own = GROUP_MUSCLES[g] || [];
    $('#main-chips').innerHTML = own.length ? own.map((id) => pickChip(id, pickMain.has(id), 'main')).join('')
      : '<span class="muted small">Whole body</span>';
    $('#main-hint').textContent = own.length && !pickMain.size ? 'None picked, so the whole group counts.' : '';
    const others = PICK_GROUPS.filter((x) => x !== g);
    const open = others.filter((x) => GROUP_MUSCLES[x].some((id) => pickAlso.has(id)));
    $('#sec-chips').innerHTML = others.map((x) =>
      `<button type="button" class="chip pick pick-group" data-group="${x}" aria-pressed="${open.includes(x)}">${x}</button>`).join('');
    $('#sec-detail').innerHTML = open.map((x) => `<div class="sec-group"><span class="sec-group-name">${x}</span>
        ${GROUP_MUSCLES[x].map((id) => pickChip(id, pickAlso.has(id), 'also')).join('')}</div>`).join('');
    const det = { main: new Set(pickMain.size ? pickMain : GROUP_DEFAULT[g] || []), also: new Set([...pickAlso].filter((id) => !pickMain.has(id))) };
    $('#custom-body').innerHTML = bodyMapSvg(det, musclesLabel(det));
  }
  function togglePick(set, id) { if (set.has(id)) set.delete(id); else set.add(id); }
  $('#custom-form').group.addEventListener('change', () => {
    pickMain.clear();
    for (const id of GROUP_MUSCLES[$('#custom-form').group.value] || []) pickAlso.delete(id);
    paintMuscles();
  });
  $('#custom-form').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-pick]');
    const grp = e.target.closest('[data-group]');
    const part = e.target.closest('#custom-body .bm-m');
    if (chip) togglePick(chip.dataset.pick === 'main' ? pickMain : pickAlso, chip.dataset.m);
    else if (grp) {
      const ids = GROUP_MUSCLES[grp.dataset.group];
      if (ids.some((id) => pickAlso.has(id))) ids.forEach((id) => pickAlso.delete(id));
      else (GROUP_DEFAULT[grp.dataset.group] || ids).forEach((id) => pickAlso.add(id));
    } else if (part) {
      const id = part.dataset.m;
      if (MUSCLE[id][1] === $('#custom-form').group.value) togglePick(pickMain, id);
      else togglePick(pickAlso, id);
    } else return;
    paintMuscles();
  });
  $('#rate-inputs').addEventListener('change', paintRate);
  $('#rate-guess').addEventListener('click', () => {
    const f = $('#custom-form');
    const g = rateExercise({ name: f.name.value || '', equip: f.equip.value, kind: f.kind.value });
    setRate(f, Object.fromEntries(g.parts.map((p) => [p.key, p.v])));
  });
  $('#custom-cancel').addEventListener('click', () => dlg.close());
  $('#custom-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const name = f.name.value.trim().replace(/\s+/g, ' ');
    if (!name) return;
    const dup = EX.find((e) => !e.orphan && e.id !== editingId && norm(e.name) === norm(name));
    if (dup) { dlg.close(); toast(`“${dup.name}” is already in the library.`); location.hash = '#/ex/' + encodeURIComponent(dup.id); return; }
    const rate = readRate(f);
    if (!validRate(rate)) {
      $('#custom-error').textContent = 'Fill in all four bars so you can see how good the exercise is. Not sure? Use Setbook’s guess and adjust it.';
      const miss = RATE_PARTS.find((p) => !rate[p.key]);
      f[`r-${miss.key}`][0].focus();
      return;
    }
    const own = new Set(GROUP_MUSCLES[f.group.value] || []);
    const mm = [...pickMain].filter((id) => own.has(id)).join(', ');
    const sec = [...pickAlso].filter((id) => !pickMain.has(id)).join(', ');
    const fields = { name, group: f.group.value, mm, sec, equip: f.equip.value, kind: f.kind.value, rate };
    let c = editingId && db.custom.find((x) => x.id === editingId);
    if (c) Object.assign(c, fields);
    else { c = { id: 'u-' + uid(), ...fields }; db.custom.push(c); }
    queue('c', c.id, customOut(c));
    save();
    buildIndex();
    dlg.close();
    const wasEdit = !!editingId;
    editingId = null;
    ui.q = ''; $('#q').value = '';
    if (wasEdit || location.hash === '#/ex/' + encodeURIComponent(c.id)) route();
    else location.hash = '#/ex/' + encodeURIComponent(c.id);
    toast(wasEdit ? 'Exercise saved.' : 'Exercise added.');
  });

  // ---------- events ----------
  let qTimer;
  $('#q').addEventListener('input', (ev) => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { ui.q = ev.target.value; ui.limit = 60; renderList(); $('#list').scrollTop = 0; }, 80);
  });
  $('#q').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { const first = $('#list .row'); if (first) location.hash = first.getAttribute('href'); }
  });
  $('#f-group').addEventListener('change', (ev) => { ui.group = ev.target.value; ui.limit = 60; renderList(); });
  $('#f-equip').addEventListener('change', (ev) => { ui.equip = ev.target.value; ui.limit = 60; renderList(); });
  $('#src-chips').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-src]');
    if (!b) return;
    ui.src = b.dataset.src; ui.limit = 60;
    $$('#src-chips .chip').forEach((c) => c.setAttribute('aria-pressed', c === b));
    renderList();
  });

  document.addEventListener('click', (ev) => {
    const u = ev.target.closest('[data-unit]');
    if (u) { setUnit(u.dataset.unit); return; }
    const lg = ev.target.closest('[data-lang]');
    if (lg) { setLang(lg.dataset.lang); return; }
    const a = ev.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    const ex = ui.exId && BY_ID.get(ui.exId);
    const d = ex && drafts[ex.id];

    if (act === 'more') { ui.limit += 60; renderList(); }
    else if (act === 'home-day') { home.day = a.dataset.day; renderEmptyDetail(); }
    else if (act === 'hist-day') {
      const sec = document.getElementById('d-' + a.dataset.day);
      if (sec) { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); sec.classList.remove('flash'); void sec.offsetWidth; sec.classList.add('flash'); }
    }
    else if (act === 'plan-template') { useTemplate(a.dataset.key); renderPlan(); toast('Plan created. Change anything you like.'); }
    else if (act === 'plan-add-day') {
      planEdit((days) => { if (days.length < 7) { const d = { id: 'd' + uid(), name: `Day ${days.length + 1}`, items: [] }; days.push(d); planUi.addDay = d.id; planUi.q = ''; } });
    } else if (act === 'plan-del-day') {
      const d = planDays().find((x) => x.id === a.dataset.day);
      if (d && (!d.items.length || confirm(`Delete ${d.name} and its ${d.items.length} exercise${d.items.length === 1 ? '' : 's'}?`))) planEdit((days) => days.splice(days.findIndex((x) => x.id === d.id), 1));
    } else if (act === 'plan-sets') {
      planEdit((days) => { const it = days.find((x) => x.id === a.dataset.day).items[+a.dataset.i]; it.sets = Math.min(10, Math.max(1, it.sets + +a.dataset.d)); });
    } else if (act === 'plan-rate') {
      const k = a.dataset.key;
      if (ratingOpen.has(k)) ratingOpen.delete(k); else ratingOpen.add(k);
      renderPlan();
      document.querySelector(`[data-act="plan-rate"][data-key="${CSS.escape(k)}"]`)?.focus();
    } else if (act === 'plan-rm') {
      ratingOpen.clear(); // indexes shift after a removal
      planEdit((days) => days.find((x) => x.id === a.dataset.day).items.splice(+a.dataset.i, 1));
    } else if (act === 'plan-drop') {
      ratingOpen.clear();
      const ex = BY_ID.get(a.dataset.ex);
      planEdit((days) => { const d = days.find((x) => x.id === a.dataset.day); if (d) d.items = d.items.filter((it) => it.ex !== a.dataset.ex); });
      toast(`Removed ${ex ? ex.name : 'the exercise'}.`);
    } else if (act === 'plan-add-open') { planUi.addDay = a.dataset.day; planUi.q = ''; renderPlan(); }
    else if (act === 'plan-add-close') { planUi.addDay = null; planUi.q = ''; renderPlan(); }
    else if (act === 'plan-pick') {
      const ex = BY_ID.get(a.dataset.ex);
      if (ex && addToPlan(ex, a.dataset.day)) { planUi.q = ''; renderPlan(); }
    } else if (act === 'plan-clear') {
      if (confirm('Clear your whole plan? Your logged sessions are not affected.')) { savePlan([]); renderPlan(); }
    }
    else if (act === 'auth') openAuth(a.dataset.mode);
    else if (act === 'logout') logout();
    else if (act === 'mfa-on') startMfaSetup();
    else if (act === 'mfa-off') turnOffMfa();
    else if (act === 'mfa-retry') { acct.mfa = undefined; route(); }
    else if (act === 'sync-now') { acct.error = ''; sync(); }
    else if (act === 'share') {
      const share = a.dataset.v === '1';
      api('profile', { body: { share } }).then((res) => { setUser(res.user); renderSettings(); toast(share ? 'Your training is shared.' : 'Your training is private.'); })
        .catch((e) => toast(e.code === 'network' ? "You're offline. Try again when connected." : e.message));
    } else if (act === 'feed-more') { a.disabled = true; loadFeed(false); }
    else if (['follow', 'unfollow', 'gym-join', 'gym-leave'].includes(act)) commAction(act, a);
    else if (act === 'board-window' || act === 'board-metric') {
      comm.board[act === 'board-window' ? 'window' : 'metric'] = a.dataset.v;
      loadBoard(comm.tab === 'gym' ? 'gym' : comm.board.scope, ++comm.token);
    } else if (act === 'board-scope') { comm.board.scope = a.dataset.v; renderBoards(); }
    else if (act === 'custom') openCustom(a.dataset.name || '');
    else if (act === 'custom-edit') openCustom('', a.dataset.id);
    else if (act === 'add-set' && d) {
      const last = d.sets[d.sets.length - 1];
      d.sets.push({ w: last ? last.w : '', r: '', target: last ? last.target : null });
      renderDetail();
      focusCell(d.sets.length - 1, 'r');
    } else if (act === 'rm-set' && d) {
      d.sets.splice(+a.dataset.i, 1);
      renderDetail();
    } else if (act === 'rir' && d) {
      const v = +a.dataset.v;
      d.rir = d.rir === v ? null : v;
      $$('.rir [data-act="rir"]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.v === d.rir));
    } else if (act === 'save' && ex) saveSession();
    else if (act === 'del-session') {
      const s = db.sessions.find((x) => x.id === a.dataset.id);
      if (!s || !confirm(`Delete the session from ${fmtDate(s.date, true)}? This can't be undone.`)) return;
      db.sessions = db.sessions.filter((x) => x.id !== s.id);
      queue('s', s.id, null);
      save();
      delete drafts[s.ex];
      renderDetail(); renderList();
      toast('Session deleted.');
    } else if (act === 'toggle-prefs') {
      const f = $('#prefs');
      f.hidden = !f.hidden;
      a.setAttribute('aria-expanded', String(!f.hidden));
      if (!f.hidden) f.lo.focus();
    } else if (act === 'reset-prefs' && ex) {
      delete db.prefs[ex.id];
      queue('p', ex.id, null);
      save(); delete drafts[ex.id]; renderDetail();
      toast('Back to the default range and step.');
    } else if (act === 'install') {
      if (installPrompt) {
        installPrompt.prompt();
        installPrompt.userChoice.finally(() => { installPrompt = null; renderSettings(); });
      }
    } else if (act === 'export') {
      const { v, unit, sessions, custom, prefs, plan, food } = db;
      const u = acct.user;
      const account = u ? { username: u.username, name: u.displayName, email: u.email || '', sharing: !!u.share, gym: u.gym ? u.gym.name || u.gym : null } : undefined;
      const blob = new Blob([JSON.stringify({ v, exported: new Date().toISOString(), account, unit, sessions, custom, prefs, plan: plan || null, food: food || null }, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `setbook-backup-${today()}.json`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } else if (act === 'del-custom') {
      const c = db.custom.find((x) => x.id === a.dataset.id);
      if (!c) return;
      const n = db.sessions.filter((s) => s.ex === c.id).length;
      const inPlan = planDays().some((d) => d.items.some((it) => it.ex === c.id));
      const also = [n ? `its ${n} logged session${n === 1 ? '' : 's'}` : '', inPlan ? 'its place in your plan' : ''].filter(Boolean).join(' and ');
      if (!confirm(also ? `Delete “${c.name}” and ${also}? This can't be undone.` : `Delete “${c.name}”?`)) return;
      if (inPlan) savePlan(planDays().map((d) => ({ ...d, items: d.items.filter((it) => it.ex !== c.id) })));
      db.custom = db.custom.filter((x) => x.id !== c.id);
      for (const s of db.sessions) if (s.ex === c.id) queue('s', s.id, null);
      db.sessions = db.sessions.filter((s) => s.ex !== c.id);
      if (db.prefs[c.id]) queue('p', c.id, null);
      delete db.prefs[c.id];
      queue('c', c.id, null);
      save(); buildIndex();
      if (location.hash === '#/ex/' + encodeURIComponent(c.id)) location.hash = '#/';
      else route();
      toast(`Deleted “${c.name}”.`);
    } else if (act === 'delete-account') {
      deleteAccount();
    } else if (act === 'wipe') {
      if (!confirm(acct.user
        ? 'Delete all sessions, custom exercises and settings from your account, on every device, and your food log from this browser? Export a backup first if you might want them back.'
        : 'Delete all sessions, custom exercises, settings and your food log? Export a backup first if you might want them back.')) return;
      for (const s of db.sessions) queue('s', s.id, null);
      for (const c of db.custom) queue('c', c.id, null);
      for (const id of Object.keys(db.prefs)) queue('p', id, null);
      if (planDays().length) queue('plan', 'plan', null);
      db = { ...db, sessions: [], custom: [], prefs: {}, plan: null, food: null };
      window.SetbookFood.reset();
      save(); buildIndex();
      for (const k of Object.keys(drafts)) delete drafts[k];
      renderSettings();
      toast('All data deleted.');
    }
  });

  let commTimer;
  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.id === 'plan-q') {
      clearTimeout(commTimer);
      commTimer = setTimeout(() => { planUi.q = t.value; renderPlan(); }, 120);
      return;
    }
    if (t.id === 'people-q' || t.id === 'gym-q') {
      clearTimeout(commTimer);
      commTimer = setTimeout(() => {
        if (t.id === 'people-q') { comm.peopleQ = t.value.trim(); renderPeople(); } else { comm.gymQ = t.value.trim(); renderGym(); }
      }, 250);
      return;
    }
    const ex = ui.exId && BY_ID.get(ui.exId);
    const d = ex && drafts[ex.id];
    if (!d) return;
    if (t.matches('#detail input[data-i]')) d.sets[+t.dataset.i][t.dataset.f] = t.value;
    else if (t.id === 'log-note') d.note = t.value;
    else if (t.id === 'log-date') d.date = t.value;
  });

  document.addEventListener('keydown', (ev) => {
    const t = ev.target;
    if (ev.key === 'Enter' && t.matches('#detail input[data-i]')) {
      ev.preventDefault();
      const i = +t.dataset.i;
      if (t.dataset.f === 'w') focusCell(i, 'r');
      else if ($(`#detail input[data-i="${i + 1}"][data-f="w"]`)) focusCell(i + 1, 'w');
      else $('[data-act="save"]')?.focus();
    }
  });

  document.addEventListener('submit', (ev) => {
    if (ev.target.id === 'name-form') {
      ev.preventDefault();
      const displayName = ev.target.displayName.value.trim();
      if (!displayName) { toast('Enter a name.'); return; }
      api('profile', { body: { displayName } }).then((res) => { setUser(res.user); toast('Name saved.'); })
        .catch((e) => toast(e.code === 'network' ? "You're offline. Try again when connected." : e.message));
      return;
    }
    if (ev.target.id === 'gym-form') {
      ev.preventDefault();
      const f = ev.target;
      api('gym_create', { body: { name: f.name.value.trim(), city: f.city.value.trim() } })
        .then((res) => { setUser(res.user); comm.board.board = 'big3'; renderCommunity('gym'); toast(`You joined ${res.user.gym.name}.`); })
        .catch((e) => toast(e.code === 'network' ? "You're offline. Try again when connected." : e.message));
      return;
    }
    if (ev.target.id !== 'prefs') return;
    ev.preventDefault();
    const ex = BY_ID.get(ui.exId);
    const f = ev.target;
    const lo = parseInt(f.lo.value, 10), hi = parseInt(f.hi.value, 10), inc = parseNum(f.inc.value);
    if (!(lo > 0 && hi >= lo && hi <= 100)) { toast('Rep range should look like 6 – 10.'); return; }
    if (!(inc > 0 && inc <= 50)) { toast('Weight step should be a positive number.'); return; }
    db.prefs[ex.id] = { lo, hi, inc, incUnit: db.unit };
    queue('p', ex.id, db.prefs[ex.id]);
    save();
    delete drafts[ex.id];
    renderDetail();
    toast('Saved for this exercise.');
  });

  document.addEventListener('change', (ev) => {
    if (ev.target.matches('[data-plan-add]')) {
      const ex = BY_ID.get(ev.target.dataset.planAdd);
      const v = ev.target.value;
      if (ex && v && addToPlan(ex, v === 'new' ? null : v)) {
        if (ui.view === 'plan') renderPlan(); else renderDetail();
      } else ev.target.value = '';
      return;
    }
    if (ev.target.matches('[data-day-name]')) {
      const name = ev.target.value.trim().slice(0, 30);
      if (name) planEdit((days) => { days.find((x) => x.id === ev.target.dataset.dayName).name = name; });
      else renderPlan();
      return;
    }
    if (ev.target.id === 'board-ex') { comm.board.board = ev.target.value; loadBoard(comm.tab === 'gym' ? 'gym' : comm.board.scope, ++comm.token); return; }
    if (ev.target.id !== 'import-file') return;
    const file = ev.target.files[0];
    if (!file) return;
    file.text().then((txt) => {
      let data;
      try { data = JSON.parse(txt); } catch (e) { toast('That file isn’t a Setbook backup.'); return; }
      if (!data || data.v !== 1 || !Array.isArray(data.sessions)) { toast('That file isn’t a Setbook backup.'); return; }
      const ids = new Set(db.sessions.map((s) => s.id));
      const fresh = data.sessions.filter((s) => s && s.id && s.ex && Array.isArray(s.sets) && !ids.has(s.id));
      const cids = new Set(db.custom.map((c) => c.id));
      const freshCustom = (data.custom || []).filter((c) => c && c.id && !cids.has(c.id));
      db.sessions.push(...fresh);
      db.custom.push(...freshCustom);
      for (const [id, p] of Object.entries(data.prefs || {})) {
        if (!db.prefs[id] && p && p.lo && p.hi && p.inc) { db.prefs[id] = p; queue('p', id, p); }
      }
      for (const x of fresh) queue('s', x.id, sessionOut(x));
      for (const c of freshCustom) queue('c', c.id, customOut(c));
      if (!planDays().length && data.plan && Array.isArray(data.plan.days) && data.plan.days.length) { db.plan = data.plan; queue('plan', 'plan', db.plan); }
      const foodAdded = window.SetbookFood.importData(data.food);
      save(); buildIndex(); renderSettings();
      toast(fresh.length ? `Imported ${fresh.length} session${fresh.length === 1 ? '' : 's'}.` : foodAdded ? `Imported ${foodAdded} food log item${foodAdded === 1 ? '' : 's'}.` : 'Nothing new in that backup.');
    });
  });

  // Keep several open tabs in sync
  window.addEventListener('storage', (ev) => {
    if (ev.key === WHO) {
      let who = null;
      try { who = JSON.parse(ev.newValue); } catch (e) { who = null; }
      if ((who && who.id) !== (acct.user && acct.user.id)) { setUser(who); route(); }
      return;
    }
    if (ev.key !== storeKey()) return;
    db = load(); buildIndex(); syncUnitButtons(); renderSyncStatus(); route();
  });

  // ---------- boot ----------
  // A confirmation link lands here as #access_token=…&type=signup, or #error=…&error_code=otp_expired when it is stale.
  // Read it before the router does, and take the tokens out of the address bar and history.
  const linkReturn = (() => {
    const h = location.hash.slice(1);
    if (!/(^|&)(access_token|error_code|error)=/.test(h)) return null;
    const p = new URLSearchParams(h);
    history.replaceState(null, '', location.pathname + location.search);
    if (p.get('access_token')) {
      return { ok: true, type: p.get('type') || '', tok: {
        access_token: p.get('access_token'), refresh_token: p.get('refresh_token'),
        expires_at: Number(p.get('expires_at')) || undefined, expires_in: Number(p.get('expires_in')) || 3600,
      } };
    }
    return { ok: false, code: p.get('error_code') || p.get('error') || '' };
  })();
  buildIndex();
  renderFilters();
  window.SetbookFood.init({
    db: () => db, save, toast, esc, uid, today, fmtDate, isoDay, parseNum, emptyState, LB,
    icon: (k) => ({ ...ICON, left: ICON.back }[k] || ''),
  });
  syncUnitButtons();
  syncLangButtons();
  window.addEventListener('hashchange', route);
  // First visit: open on the welcome screen in place of the exercise library
  if ((location.hash === '' || location.hash === '#/') && isNewVisitor()) history.replaceState(null, '', '#/welcome');
  $('#view-welcome').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-welcome]');
    if (!b) return;
    const a = b.dataset.welcome;
    if (a === 'start') markWelcomed();
    else openAuth(a);
  });
  $('#acct-btn').addEventListener('click', () => {
    if (acct.user) location.hash = '#/settings';
    else openAuth('login');
  });
  renderAccount();
  route();

  // Find out who is signed in. Offline, the remembered account keeps working locally and syncs later.
  (async function initAccount() {
    const remembered = acct.user;
    let confirmed = false;
    if (linkReturn && linkReturn.ok && acct.api) {
      try { await api('adopt_link', { body: linkReturn.tok }); confirmed = true; }
      catch (e) { toast(e.code === 'network' ? 'Your email is confirmed. Sign in when you’re back online.' : 'Your email is confirmed. Sign in to continue.'); }
    } else if (linkReturn && !linkReturn.ok) {
      openAuth('login');
      $('#auth-error').textContent = linkReturn.code === 'otp_expired'
        ? 'That confirmation link has expired or was already used. Sign in to get a new one.'
        : 'That link didn’t work. Sign in, and if your email isn’t confirmed yet we’ll send a new link.';
    }
    try {
      const me = await api('me');
      if (me.user) {
        setUser(me.user);
        if (confirmed) toast(linkReturn.type === 'signup' ? `Email confirmed. Welcome, ${me.user.displayName || '@' + me.user.username}.` : `Signed in as @${me.user.username}.`);
      } else if (remembered) { setUser(null); toast('You were signed out. Sign in again to sync.'); }
    } catch (e) {
      if (e.code === 'network') acct.offline = true;
      else if (e.code !== 'auth') acct.error = e.message;
    }
    renderAccount();
    route();
    if (acct.user) sync();
  })();

  window.addEventListener('online', () => scheduleSync(200));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleSync(300); });
  setInterval(() => { if (!document.hidden) scheduleSync(0); }, 60000);
})();
