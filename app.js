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
    return d.toLocaleDateString(undefined, opts);
  };
  const e1rm = (w, r) => (r <= 0 ? 0 : r === 1 ? w : w * (1 + r / 30));

  const ICON = {
    back: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12 4l-6 6 6 6"/></svg>',
    x: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg>',
    plus: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>',
  };

  // ---------- storage ----------
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d && d.v === 1) return { unit: 'kg', sessions: [], custom: [], prefs: {}, ...d };
    } catch (e) { /* fall through */ }
    return { v: 1, unit: 'kg', sessions: [], custom: [], prefs: {} };
  }
  let db = load();
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(db)); return true; }
    catch (e) { toast('Could not save. Browser storage is full or blocked.'); return false; }
  }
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
    for (const e of EX) e.hay = `${e.name} ${e.group} ${e.sec} ${e.equip}`.toLowerCase();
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
    // "60 × 10, 10, 9 · 50 × 12"
    const parts = [];
    for (const s of sets) {
      const w = nice(toU(s.w));
      const last = parts[parts.length - 1];
      if (last && last.w === w) last.reps.push(s.r);
      else parts.push({ w, reps: [s.r] });
    }
    return parts.map((p) => (p.w === 0 ? `BW × ${p.reps.join(', ')}` : `${fmt(p.w)} × ${p.reps.join(', ')}`)).join(' · ');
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
      <span class="row-main"><span class="row-name">${esc(e.name)}</span><span class="row-meta">${esc(e.group)} · ${esc(e.equip)}</span></span>${right}</a>`;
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
        html += `<h3 class="list-label">All exercises <span>${items.length.toLocaleString()}</span></h3>`;
      } else {
        html += `<h3 class="list-label">${items.length.toLocaleString()} exercises</h3>`;
      }
    } else {
      html += `<h3 class="list-label">${items.length ? `${items.length.toLocaleString()} match${items.length === 1 ? '' : 'es'}` : 'No matches'}</h3>`;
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
    const pts = hist.slice(0, 24).reverse();
    if (pts.length < 2) return '';
    const bw = pts.every((s) => topWeight(s) === 0);
    const vals = pts.map((s) => (bw ? s.sets.reduce((a, x) => a + x.r, 0) : r2(toU(bestE1(s)))));
    // Match the viewBox to the real width so dots stay round
    const W = Math.max(280, Math.round(($('#detail').clientWidth || 640) - 2 * parseFloat(getComputedStyle($('#detail')).paddingLeft || 0)));
    const H = 150, pl = 10, pr = 10, pt = 14, pb = 14;
    let min = Math.min(...vals), max = Math.max(...vals);
    if (max - min < 1) { min -= 1; max += 1; }
    const x = (i) => pl + (i * (W - pl - pr)) / (pts.length - 1);
    const y = (v) => pt + (1 - (v - min) / (max - min)) * (H - pt - pb);
    const line = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const dots = vals.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3"><title>${fmtDate(pts[i].date)}: ${Math.round(v)}</title></circle>`).join('');
    const label = bw ? 'Total reps per session' : `Estimated 1-rep max (${db.unit})`;
    const lastV = vals[vals.length - 1];
    const firstV = vals[0];
    const diff = lastV - firstV;
    const change = diff === 0 ? 'no change' : `${diff > 0 ? '+' : '−'}${fmt(Math.abs(Math.round(diff * 10) / 10))}${bw ? ' reps' : ' ' + db.unit} since ${fmtDate(pts[0].date)}`;
    return `<figure class="chart">
      <figcaption><span>${label}</span><span class="chart-change ${diff > 0 ? 'pos' : ''}">${change}</span></figcaption>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${label}">
        <line class="grid" x1="${pl}" x2="${W - pr}" y1="${y(max)}" y2="${y(max)}"/>
        <line class="grid" x1="${pl}" x2="${W - pr}" y1="${y(min)}" y2="${y(min)}"/>
        <polyline points="${line}"/>${dots}
      </svg>
      <div class="chart-scale"><span>Low ${fmt(Math.round(Math.min(...vals) * 10) / 10)} · High ${fmt(Math.round(Math.max(...vals) * 10) / 10)}</span><span>Last ${pts.length} sessions</span></div>
    </figure>`;
  }

  function renderEmptyDetail() {
    const seen = new Set();
    const recent = [...db.sessions].sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t)
      .filter((s) => !seen.has(s.ex) && seen.add(s.ex) && BY_ID.has(s.ex)).slice(0, 4);
    $('#detail').innerHTML = `<div class="empty">
      <h1>Pick an exercise</h1>
      <p>Search the library on the left, log your sets, and Setbook works out what to lift next time.</p>
      ${recent.length ? `<h2>Pick up where you left off</h2><ul class="resume">${recent.map((s) => {
        const e = BY_ID.get(s.ex);
        return `<li><a href="#/ex/${encodeURIComponent(e.id)}"><span>${esc(e.name)}</span><span class="muted">${fmtDate(s.date)}</span></a></li>`;
      }).join('')}</ul>` : `<h2>How the suggestions work</h2>
      <ol class="how">
        <li>Each exercise has a rep range, for example 6–10.</li>
        <li>Stay at a weight and add reps until every set reaches the top of the range.</li>
        <li>Then add one weight step and start again from the bottom.</li>
        <li>Miss the bottom of the range two sessions in a row and it drops the weight about 10%.</li>
      </ol>`}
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

    const next = sug
      ? `<div class="next-main">
          <span class="next-w">${sug.w ? `${fmt(sug.w)}<small>${u}</small>` : 'Bodyweight'}</span>
          <span class="next-reps"><span class="muted">×</span> ${sug.reps.join(' · ')} <small>reps</small></span>
          <span class="dir dir-${sug.dir}">${{ up: 'Increase', reps: 'Add reps', hold: 'Hold', down: 'Reset' }[sug.dir]}</span>
        </div>
        <p class="reason">${esc(sug.text)}</p>`
      : `<p class="reason">No sessions yet. Log what you lift today and the target for next time shows up here.</p>`;

    const rows = d.sets.map((s, i) => `<tr>
        <td class="set-n">${i + 1}</td>
        <td><input class="num" inputmode="decimal" data-i="${i}" data-f="w" value="${esc(s.w)}" placeholder="0" aria-label="Set ${i + 1} weight in ${u}"></td>
        <td><input class="num" inputmode="numeric" data-i="${i}" data-f="r" value="${esc(s.r)}" placeholder="${s.target ?? ''}" aria-label="Set ${i + 1} reps"></td>
        <td><button type="button" class="icon-btn" data-act="rm-set" data-i="${i}" aria-label="Remove set ${i + 1}"${d.sets.length === 1 ? ' disabled' : ''}>${ICON.x}</button></td>
      </tr>`).join('');

    const histRows = hist.map((s) => {
      const bw = topWeight(s) === 0;
      return `<tr>
        <td class="h-date">${fmtDate(s.date)}</td>
        <td class="h-sets">${setsSummary(s.sets)}${s.rir != null ? ` <span class="muted nowrap">· ${s.rir >= 3 ? '3+' : s.rir} left</span>` : ''}${s.note ? `<div class="h-note">${esc(s.note)}</div>` : ''}</td>
        <td class="h-e1">${bw ? s.sets.reduce((a, x) => a + x.r, 0) + ' reps' : fmt(Math.round(toU(bestE1(s)) * 10) / 10)}</td>
        <td><button type="button" class="icon-btn" data-act="del-session" data-id="${esc(s.id)}" aria-label="Delete session from ${fmtDate(s.date)}">${ICON.x}</button></td>
      </tr>`;
    }).join('');

    $('#detail').innerHTML = `
      <a class="back" href="#/">${ICON.back}Exercises</a>
      <header class="ex-head">
        <p class="eyebrow">${esc(ex.group)} · ${esc(ex.equip)} · ${KIND[ex.kind] || 'Compound'}<span class="src src-${ex.src}">${srcNote}</span></p>
        <h1>${esc(ex.name)}</h1>
        ${ex.sec ? `<p class="sec">Also works: ${esc(ex.sec.toLowerCase())}</p>` : ''}
        ${ex.cue ? `<p class="cue">${esc(ex.cue)}</p>` : ''}
        ${ex.why ? `<p class="why"><strong>Why it's on the list.</strong> ${esc(ex.why)}</p>` : ''}
      </header>

      <section class="block next">
        <div class="block-head">
          <h2>Next session</h2>
          <button type="button" class="link small" data-act="toggle-prefs" aria-expanded="false">${p.lo}–${p.hi} reps · +${fmt(p.inc)} ${u} steps</button>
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
        <textarea id="log-note" rows="2" placeholder="Notes, e.g. belt on, felt slow off the floor" aria-label="Notes">${esc(d.note)}</textarea>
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
    if (!save()) { db.sessions.pop(); return; }
    delete drafts[ex.id];
    const nb = bestE1(session);
    if (before.length && nb > prevBest && topWeight(session) > 0) {
      toast(`Saved. New best: estimated 1RM ${fmt(Math.round(toU(nb) * 10) / 10)} ${db.unit}.`);
    } else {
      toast('Session saved.');
    }
    renderDetail();
    renderList();
    $('.next')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function focusCell(i, f) {
    $(`#detail input[data-i="${i}"][data-f="${f}"]`)?.focus();
  }

  // ---------- history page ----------
  function renderHistory() {
    const el = $('#view-history');
    const all = [...db.sessions].sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t);
    if (!all.length) {
      el.innerHTML = `<div class="page-inner"><h1>History</h1><p class="muted">Sessions you log show up here, grouped by day.</p><p><a href="#/">Browse exercises</a></p></div>`;
      return;
    }
    const days = new Map();
    for (const s of all) { if (!days.has(s.date)) days.set(s.date, []); days.get(s.date).push(s); }
    const first = all[all.length - 1].date;
    const totalSets = all.reduce((a, s) => a + s.sets.length, 0);
    el.innerHTML = `<div class="page-inner">
      <h1>History</h1>
      <p class="muted">${days.size} training day${days.size === 1 ? '' : 's'}, ${totalSets} working sets since ${fmtDate(first, true)}.</p>
      ${[...days].map(([date, list]) => `<section class="day">
        <h2>${fmtDate(date, true)}</h2>
        <ul>${list.map((s) => {
          const e = BY_ID.get(s.ex);
          return `<li><a href="#/ex/${encodeURIComponent(s.ex)}">${esc(e ? e.name : s.exName)}</a><span class="day-sets">${setsSummary(s.sets)}</span></li>`;
        }).join('')}</ul></section>`).join('')}
    </div>`;
  }

  // ---------- settings page ----------
  function renderSettings() {
    const el = $('#view-settings');
    const bytes = new Blob([localStorage.getItem(KEY) || '']).size;
    el.innerHTML = `<div class="page-inner">
      <h1>Settings</h1>

      <section class="setting">
        <h2>Units</h2>
        <p class="muted">Weights are stored in kilograms and converted when shown, so switching never changes your numbers.</p>
        <div class="seg seg-wide">
          <button type="button" data-unit="kg" aria-pressed="${db.unit === 'kg'}">Kilograms</button>
          <button type="button" data-unit="lb" aria-pressed="${db.unit === 'lb'}">Pounds</button>
        </div>
      </section>

      <section class="setting">
        <h2>Your data</h2>
        <p class="muted">Everything is saved in this browser only (${db.sessions.length} sessions, ${(bytes / 1024).toFixed(1)} KB). Clearing site data or switching devices loses it, so export a backup now and then.</p>
        <div class="btn-row">
          <button type="button" class="btn" data-act="export">Export backup</button>
          <label class="btn">Import backup<input type="file" accept="application/json,.json" id="import-file" hidden></label>
        </div>
      </section>

      <section class="setting">
        <h2>Your exercises</h2>
        ${db.custom.length ? `<ul class="custom-list">${db.custom.map((c) => `<li><a href="#/ex/${encodeURIComponent(c.id)}">${esc(c.name)}</a><span class="muted">${esc(c.group)} · ${esc(c.equip)}</span><button type="button" class="link danger" data-act="del-custom" data-id="${esc(c.id)}">Delete</button></li>`).join('')}</ul>` : `<p class="muted">None yet.</p>`}
        <button type="button" class="btn" data-act="custom">Add an exercise</button>
      </section>

      <section class="setting">
        <h2>Start over</h2>
        <p class="muted">Deletes every session, custom exercise and setting from this browser.</p>
        <button type="button" class="btn danger" data-act="wipe">Delete all data</button>
      </section>

      <section class="setting about">
        <h2>About the exercise library</h2>
        <p class="muted">${EX.filter((e) => e.src !== 'library' && e.src !== 'custom').length} exercises are hand-picked, including newer research-backed variations. The other ${EX.filter((e) => e.src === 'library').length} come from <a href="https://wger.de" target="_blank" rel="noopener">wger.de</a>, an open exercise database licensed <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC-BY-SA 4.0</a>.</p>
      </section>
    </div>`;
  }

  // ---------- routing ----------
  function route() {
    const h = decodeURIComponent(location.hash.replace(/^#/, '')) || '/';
    const m = h.match(/^\/ex\/(.+)$/);
    ui.view = h.startsWith('/history') ? 'history' : h.startsWith('/settings') ? 'settings' : 'train';
    ui.exId = m ? m[1] : null;
    document.body.classList.toggle('has-detail', !!ui.exId);
    $('#view-train').hidden = ui.view !== 'train';
    $('#view-history').hidden = ui.view !== 'history';
    $('#view-settings').hidden = ui.view !== 'settings';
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
    else renderSettings();
  }

  function syncUnitButtons() {
    $$('.unit-switch button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.unit === db.unit));
  }

  function setUnit(u) {
    if (db.unit === u) return;
    db.unit = u;
    save();
    for (const k of Object.keys(drafts)) delete drafts[k];
    syncUnitButtons();
    route();
  }

  // ---------- custom exercise dialog ----------
  const dlg = $('#custom-dlg');
  function openCustom(name = '') {
    const f = $('#custom-form');
    f.reset();
    f.name.value = name;
    f.group.innerHTML = GROUPS.map((g) => `<option${(ui.group || 'Chest') === g ? ' selected' : ''}>${g}</option>`).join('');
    f.equip.innerHTML = EQUIP.map((g) => `<option${(ui.equip || 'Barbell') === g ? ' selected' : ''}>${g}</option>`).join('');
    dlg.showModal();
    f.name.focus();
  }
  $('#custom-cancel').addEventListener('click', () => dlg.close());
  $('#custom-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const name = f.name.value.trim().replace(/\s+/g, ' ');
    if (!name) return;
    const dup = EX.find((e) => !e.orphan && norm(e.name) === norm(name));
    if (dup) { dlg.close(); toast(`“${dup.name}” is already in the library.`); location.hash = '#/ex/' + encodeURIComponent(dup.id); return; }
    const c = { id: 'u-' + uid(), name, group: f.group.value, sec: '', equip: f.equip.value, kind: f.kind.value };
    db.custom.push(c);
    save();
    buildIndex();
    dlg.close();
    ui.q = ''; $('#q').value = '';
    location.hash = '#/ex/' + encodeURIComponent(c.id);
    toast('Exercise added.');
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
    const a = ev.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    const ex = ui.exId && BY_ID.get(ui.exId);
    const d = ex && drafts[ex.id];

    if (act === 'more') { ui.limit += 60; renderList(); }
    else if (act === 'custom') openCustom(a.dataset.name || '');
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
      save(); delete drafts[ex.id]; renderDetail();
      toast('Back to the default range and step.');
    } else if (act === 'export') {
      const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `setbook-backup-${today()}.json`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } else if (act === 'del-custom') {
      const c = db.custom.find((x) => x.id === a.dataset.id);
      if (!c) return;
      const n = db.sessions.filter((s) => s.ex === c.id).length;
      if (!confirm(n ? `Delete “${c.name}” and its ${n} logged session${n === 1 ? '' : 's'}?` : `Delete “${c.name}”?`)) return;
      db.custom = db.custom.filter((x) => x.id !== c.id);
      db.sessions = db.sessions.filter((s) => s.ex !== c.id);
      delete db.prefs[c.id];
      save(); buildIndex(); renderSettings();
    } else if (act === 'wipe') {
      if (!confirm('Delete all sessions, custom exercises and settings? Export a backup first if you might want them back.')) return;
      db = { v: 1, unit: db.unit, sessions: [], custom: [], prefs: {} };
      save(); buildIndex();
      for (const k of Object.keys(drafts)) delete drafts[k];
      renderSettings();
      toast('All data deleted.');
    }
  });

  document.addEventListener('input', (ev) => {
    const t = ev.target;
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
    if (ev.target.id !== 'prefs') return;
    ev.preventDefault();
    const ex = BY_ID.get(ui.exId);
    const f = ev.target;
    const lo = parseInt(f.lo.value, 10), hi = parseInt(f.hi.value, 10), inc = parseNum(f.inc.value);
    if (!(lo > 0 && hi >= lo && hi <= 100)) { toast('Rep range should look like 6 – 10.'); return; }
    if (!(inc > 0 && inc <= 50)) { toast('Weight step should be a positive number.'); return; }
    db.prefs[ex.id] = { lo, hi, inc, incUnit: db.unit };
    save();
    delete drafts[ex.id];
    renderDetail();
    toast('Saved for this exercise.');
  });

  document.addEventListener('change', (ev) => {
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
      db.prefs = { ...(data.prefs || {}), ...db.prefs };
      save(); buildIndex(); renderSettings();
      toast(fresh.length ? `Imported ${fresh.length} session${fresh.length === 1 ? '' : 's'}.` : 'Nothing new in that backup.');
    });
  });

  // Keep several open tabs in sync
  window.addEventListener('storage', (ev) => {
    if (ev.key !== KEY) return;
    db = load(); buildIndex(); syncUnitButtons(); route();
  });

  // ---------- boot ----------
  buildIndex();
  renderFilters();
  syncUnitButtons();
  window.addEventListener('hashchange', route);
  route();
})();
