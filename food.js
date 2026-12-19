// Setbook food: a daily food log with full nutrients, product lookup by name or barcode
// (Open Food Facts), a recipe book and a calorie calculator. app.js calls SetbookFood.init(ctx).
// Food data lives in the local log under db.food and is not synced to the account yet.
window.SetbookFood = (function () {
  'use strict';
  let C; // helpers from app.js
  const OFF_PRODUCT = 'https://world.openfoodfacts.org/api/v2/product/';
  const OFF_SEARCH = 'https://search.openfoodfacts.org/search';
  const FIELDS = 'code,product_name,product_name_cs,product_name_en,brands,serving_quantity,serving_size,nutriments,ingredients_text,ingredients_text_cs,ingredients_text_en,additives_tags,allergens_tags,nutriscore_grade,nova_group';
  const NT = ' translate="no"';

  // ---------- nutrients ----------
  // [key, label, unit]; values are stored per 100 g in these units
  const MAIN = [
    ['kcal', 'Energy', 'kcal'], ['protein', 'Protein', 'g'], ['carbs', 'Carbohydrates', 'g'], ['sugars', 'of which sugars', 'g'],
    ['fat', 'Fat', 'g'], ['sat', 'of which saturated', 'g'], ['fiber', 'Fibre', 'g'], ['salt', 'Salt', 'g'],
  ];
  // [key, Open Food Facts name, label, unit, factor from grams]
  const MICRO = [
    ['trans', 'trans-fat', 'Trans fat', 'g', 1], ['chol', 'cholesterol', 'Cholesterol', 'mg', 1e3],
    ['starch', 'starch', 'Starch', 'g', 1], ['polyols', 'polyols', 'Polyols', 'g', 1], ['caffeine', 'caffeine', 'Caffeine', 'mg', 1e3],
    ['vita', 'vitamin-a', 'Vitamin A', 'µg', 1e6], ['vitd', 'vitamin-d', 'Vitamin D', 'µg', 1e6], ['vite', 'vitamin-e', 'Vitamin E', 'mg', 1e3],
    ['vitk', 'vitamin-k', 'Vitamin K', 'µg', 1e6], ['vitc', 'vitamin-c', 'Vitamin C', 'mg', 1e3], ['b1', 'vitamin-b1', 'Thiamin (B1)', 'mg', 1e3],
    ['b2', 'vitamin-b2', 'Riboflavin (B2)', 'mg', 1e3], ['b3', 'vitamin-pp', 'Niacin (B3)', 'mg', 1e3], ['b6', 'vitamin-b6', 'Vitamin B6', 'mg', 1e3],
    ['b9', 'vitamin-b9', 'Folate (B9)', 'µg', 1e6], ['b12', 'vitamin-b12', 'Vitamin B12', 'µg', 1e6],
    ['ca', 'calcium', 'Calcium', 'mg', 1e3], ['fe', 'iron', 'Iron', 'mg', 1e3], ['mg', 'magnesium', 'Magnesium', 'mg', 1e3],
    ['k', 'potassium', 'Potassium', 'mg', 1e3], ['zn', 'zinc', 'Zinc', 'mg', 1e3], ['p', 'phosphorus', 'Phosphorus', 'mg', 1e3],
  ];
  const ALL = MAIN.map(([k, l, u]) => [k, l, u]).concat(MICRO.map(([k, , l, u]) => [k, l, u]));
  const MEALS = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner'], ['snack', 'Snacks']];

  const lang = () => (window.SETBOOK_I18N ? window.SETBOOK_I18N.lang : 'en');
  const num = (v) => { const x = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v; return Number.isFinite(x) ? x : null; };
  const show = (v, u) => {
    if (v == null) return '–';
    if (u === 'kcal') return String(Math.round(v));
    const a = Math.abs(v);
    return String(a >= 100 ? Math.round(v) : a >= 1 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100);
  };
  const scale = (n, f) => { const o = {}; for (const k in n) o[k] = n[k] * f; return o; };

  // ---------- storage ----------
  function F() {
    const db = C.db();
    if (!db.food || typeof db.food !== 'object') db.food = {};
    const f = db.food;
    f.foods = f.foods && typeof f.foods === 'object' ? f.foods : {};
    f.log = Array.isArray(f.log) ? f.log : [];
    f.recipes = Array.isArray(f.recipes) ? f.recipes : [];
    if (!('profile' in f)) f.profile = null;
    if (!('target' in f)) f.target = null;
    return f;
  }

  // ---------- food sources ----------
  const BUILTIN = (window.SETBOOK_FOODS || []).map(([id, en, cs, kcal, protein, carbs, sugars, fat, sat, fiber, salt]) => ({
    id: 'b:' + id, name: en, nameCs: cs, src: 'basic', n: { kcal, protein, carbs, sugars, fat, sat, fiber, salt },
  }));
  const BY_BUILTIN = new Map(BUILTIN.map((f) => [f.id, f]));
  const nameOf = (f) => (lang() === 'cs' && f.nameCs ? f.nameCs : f.name) || 'Unnamed food';

  function fromOff(p) {
    const n = p.nutriments || {};
    const g = (k) => num(n[k + '_100g']);
    let kcal = g('energy-kcal');
    if (kcal == null) { const kj = g('energy-kj') ?? g('energy'); if (kj != null) kcal = kj / 4.184; }
    let salt = g('salt');
    if (salt == null && g('sodium') != null) salt = g('sodium') * 2.5;
    const nut = { kcal, protein: g('proteins'), carbs: g('carbohydrates'), sugars: g('sugars'), fat: g('fat'), sat: g('saturated-fat'), fiber: g('fiber'), salt };
    for (const [k, off, , , f] of MICRO) { const v = g(off); if (v != null) nut[k] = v * f; }
    for (const k in nut) if (nut[k] == null || nut[k] < 0) delete nut[k];
    const brands = Array.isArray(p.brands) ? p.brands : String(p.brands || '').split(',');
    const tag = (t) => String(t).replace(/^[a-z]{2}:/, '').replace(/-/g, ' ').trim();
    const grade = String(p.nutriscore_grade || '').toLowerCase();
    return {
      id: 'off:' + p.code, code: String(p.code), src: 'off',
      name: String(p.product_name_en || p.product_name || p.product_name_cs || '').trim(),
      nameCs: String(p.product_name_cs || p.product_name || '').trim(),
      brand: brands.map(tag).filter(Boolean).slice(0, 2).join(', '),
      n: nut,
      serving: num(p.serving_quantity) > 0 ? num(p.serving_quantity) : null,
      servingLabel: p.serving_size ? String(p.serving_size).slice(0, 40) : '',
      ingredients: String(p.ingredients_text_en || p.ingredients_text || '').trim().slice(0, 3000),
      ingredientsCs: String(p.ingredients_text_cs || '').trim().slice(0, 3000),
      additives: (p.additives_tags || []).map((t) => tag(t).toUpperCase()).slice(0, 40),
      allergens: (p.allergens_tags || []).map((t) => tag(t)).filter(Boolean).slice(0, 20),
      nutriscore: /^[a-e]$/.test(grade) ? grade : '',
      nova: [1, 2, 3, 4].includes(Number(p.nova_group)) ? Number(p.nova_group) : null,
    };
  }

  function getFood(id) {
    if (id.startsWith('b:')) return BY_BUILTIN.get(id) || null;
    if (id.startsWith('r:')) { const r = F().recipes.find((x) => 'r:' + x.id === id); return r ? recipeFood(r) : null; }
    return F().foods[id] || null;
  }
  function keepFood(f) {
    if (f.src === 'off' || f.src === 'mine') { F().foods[f.id] = f; }
  }

  // Requests to Open Food Facts are limited per person (10 searches and 15 products a minute),
  // so Setbook counts its own and stops a little early instead of risking a block.
  const calls = { search: [], product: [] };
  function allowCall(kind, max) {
    const now = Date.now();
    calls[kind] = calls[kind].filter((t) => now - t < 60000);
    if (calls[kind].length >= max) return false;
    calls[kind].push(now);
    return true;
  }
  class LookupError extends Error {}
  async function getJson(url) {
    let res;
    try { res = await fetch(url, { cache: 'no-store' }); } catch (e) { throw new LookupError("Can't reach Open Food Facts. Check your connection."); }
    if (res.status === 404) return null;
    if (res.status === 429 || res.status === 503) throw new LookupError('Open Food Facts is busy right now. Try again in a minute.');
    if (!res.ok) throw new LookupError('Open Food Facts had a problem. Try again in a moment.');
    try { return await res.json(); } catch (e) { throw new LookupError('Open Food Facts had a problem. Try again in a moment.'); }
  }
  async function searchOff(q) {
    if (!allowCall('search', 8)) throw new LookupError('That is a lot of searches in one minute. Wait a moment, then try again.');
    const d = await getJson(`${OFF_SEARCH}?q=${encodeURIComponent(q)}&page_size=20&fields=${FIELDS}`);
    return ((d && d.hits) || []).filter((p) => p.code && (p.product_name || p.product_name_cs || p.product_name_en)).map(fromOff);
  }
  async function productOff(code) {
    const cached = F().foods['off:' + code];
    if (cached) return cached;
    if (!allowCall('product', 12)) throw new LookupError('That is a lot of lookups in one minute. Wait a moment, then try again.');
    const d = await getJson(`${OFF_PRODUCT}${encodeURIComponent(code)}.json?fields=${FIELDS}`);
    if (!d || d.status !== 1 || !d.product) return null;
    return fromOff({ ...d.product, code });
  }

  // Local search: everyday foods, foods you've used, your own foods and recipes
  function localSearch(q) {
    const f = F();
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const pool = [
      ...f.recipes.map(recipeFood),
      ...Object.values(f.foods),
      ...BUILTIN,
    ];
    const hit = (x) => { const hay = `${x.name} ${x.nameCs || ''} ${x.brand || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); };
    const used = new Map();
    for (const e of f.log) used.set(e.ref, (used.get(e.ref) || 0) + 1);
    const list = (words.length ? pool.filter(hit) : pool.filter((x) => used.has(x.id)).concat(BUILTIN.filter((x) => !used.has(x.id))));
    return list.sort((a, b) => (used.get(b.id) || 0) - (used.get(a.id) || 0)).slice(0, 30);
  }

  // ---------- recipes ----------
  function recipeTotals(r) {
    const tot = {}, have = {};
    for (const it of r.items) {
      const part = scale(it.n100 || {}, (it.g || 0) / 100);
      for (const k in part) { tot[k] = (tot[k] || 0) + part[k]; have[k] = (have[k] || 0) + 1; }
    }
    return { tot, have };
  }
  function recipeFood(r) {
    const { tot } = recipeTotals(r);
    const sv = Math.max(1, r.servings || 1);
    return { id: 'r:' + r.id, src: 'recipe', name: r.name, n: scale(tot, 1 / sv), perServing: true, servings: sv };
  }

  // ---------- day log ----------
  const entriesOn = (date) => F().log.filter((e) => e.date === date);
  function sumEntries(list) {
    const tot = {}, have = {};
    for (const e of list) for (const k in e.n) { tot[k] = (tot[k] || 0) + e.n[k]; have[k] = (have[k] || 0) + 1; }
    return { tot, have, count: list.length };
  }
  function addEntry({ food, amount, meal, date }) {
    const per = food.perServing ? food.n : scale(food.n, amount / 100);
    const n = food.perServing ? scale(food.n, amount) : per;
    if (food.src === 'off' || food.src === 'mine') keepFood(food);
    F().log.push({ id: C.uid(), date, meal, ref: food.id, name: food.name, nameCs: food.nameCs || '', unit: food.perServing ? 'sv' : 'g', amount, n, t: Date.now() });
    C.save();
  }

  // ---------- page ----------
  const ui = { date: null, tab: 'diary', recipe: null };
  const $v = () => document.getElementById('view-food');

  function render(sub) {
    if (!ui.date) ui.date = C.today();
    const parts = (sub || '').split('/').filter(Boolean);
    ui.tab = parts[0] === 'recipes' ? 'recipes' : parts[0] === 'calculator' ? 'calculator' : 'diary';
    const tabs = [['diary', 'Diary', '#/food'], ['recipes', 'Recipes', '#/food/recipes'], ['calculator', 'Calorie calculator', '#/food/calculator']];
    const head = `<h1>Food</h1>
      <nav class="tabs" aria-label="Food">${tabs.map(([k, l, h]) => `<a href="${h}"${k === ui.tab ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
    let body;
    if (ui.tab === 'recipes') body = parts[1] ? recipeEditor(parts[1]) : recipeList();
    else if (ui.tab === 'calculator') body = calculator();
    else body = diary();
    $v().innerHTML = `<div class="page-inner">${head}${body}</div>`;
    if (ui.tab === 'calculator') calcUpdate();
  }

  function bar(label, val, goal, unit, kind) {
    const pct = goal ? Math.min(100, (val / goal) * 100) : 0;
    const over = goal && val > goal * 1.05;
    return `<div class="fbar${over ? ' over' : ''}${kind ? ' ' + kind : ''}">
      <div class="fbar-top"><span class="fbar-name">${label}</span><span class="fbar-n"><b>${show(val, unit)}</b>${goal ? ` / ${show(goal, unit)}` : ''} ${unit}</span></div>
      <div class="fbar-track"><span style="width:${pct.toFixed(1)}%"></span></div></div>`;
  }

  function diary() {
    const f = F();
    const list = entriesOn(ui.date);
    const { tot, have, count } = sumEntries(list);
    const t = f.target;
    const isToday = ui.date === C.today();
    const kcal = tot.kcal || 0;
    const left = t ? Math.round(t.kcal - kcal) : null;
    const summary = `<section class="food-sum">
        <div class="food-kcal">
          <div><span class="food-kcal-n">${show(kcal, 'kcal')}</span> <span class="muted">kcal eaten</span></div>
          ${t ? `<div class="food-left ${left < 0 ? 'neg' : ''}"><b>${Math.abs(left)}</b> ${left < 0 ? 'kcal over' : 'kcal left'}</div>` : ''}
        </div>
        ${t ? bar('Energy', kcal, t.kcal, 'kcal', 'energy') : ''}
        <div class="fbars">
          ${bar('Protein', tot.protein || 0, t && t.protein, 'g')}
          ${bar('Carbohydrates', tot.carbs || 0, t && t.carbs, 'g')}
          ${bar('Fat', tot.fat || 0, t && t.fat, 'g')}
          ${bar('Fibre', tot.fiber || 0, t && t.fiber, 'g')}
        </div>
        ${t ? '' : `<p class="muted small">No daily target yet. <a href="#/food/calculator">Work one out with the calorie calculator</a>.</p>`}
      </section>`;
    const meals = MEALS.map(([k, label]) => {
      const es = list.filter((e) => e.meal === k);
      const mk = es.reduce((s, e) => s + (e.n.kcal || 0), 0);
      return `<section class="meal">
        <div class="meal-head"><h2>${label}</h2>${es.length ? `<span class="muted"><b>${show(mk, 'kcal')}</b> kcal</span>` : ''}</div>
        ${es.length ? `<ul class="meal-list">${es.map((e) => `<li>
            <button type="button" class="meal-item" data-fact="entry" data-id="${C.esc(e.id)}">
              <span class="mi-name"${NT}>${C.esc(lang() === 'cs' && e.nameCs ? e.nameCs : e.name)}</span>
              <span class="mi-amt muted"><b>${show(e.amount, 'g')}</b> <span data-n="${e.amount}">${e.unit === 'sv' ? (e.amount === 1 ? 'serving' : 'servings') : 'g'}</span></span>
              <span class="mi-kcal"><b>${e.n.kcal == null ? '?' : show(e.n.kcal, 'kcal')}</b> kcal</span>
            </button>
            <button type="button" class="icon-btn" data-fact="del-entry" data-id="${C.esc(e.id)}" aria-label="Remove from log">${C.icon('x')}</button>
          </li>`).join('')}</ul>` : ''}
        <button type="button" class="btn small meal-add" data-fact="add" data-meal="${k}">Add food</button>
      </section>`;
    }).join('');
    const nutrients = count ? `<details class="all-nutrients">
        <summary>All nutrients this day</summary>
        ${nutrientTable(tot, have, count)}
        <p class="muted small">Totals only include foods that list the nutrient. Packaged foods often list only the basics.</p>
      </details>` : '';
    return `<div class="day-nav">
        <button type="button" class="icon-btn" data-fact="day" data-d="-1" aria-label="Previous day">${C.icon('left')}</button>
        <h2 class="day-title">${isToday ? 'Today' : C.fmtDate(ui.date, true)}</h2>
        <button type="button" class="icon-btn" data-fact="day" data-d="1" aria-label="Next day"${isToday ? ' disabled' : ''}>${C.icon('right')}</button>
        ${isToday ? '' : '<button type="button" class="link small" data-fact="day" data-d="0">Back to today</button>'}
      </div>
      ${summary}${meals}${nutrients}
      <p class="muted small food-note">Your food log is kept in this browser and included in Download my data. It isn't synced to your account yet.</p>`;
  }

  // have/count: how many foods listed each nutrient (to flag partial totals)
  function nutrientTable(n, have, count) {
    const rows = ALL.filter(([k]) => n[k] != null).map(([k, label, unit]) => {
      const sub = label.startsWith('of which');
      const part = have && count && (have[k] || 0) < count;
      return `<tr class="${sub ? 'sub' : ''}"><th scope="row">${label}</th><td><b>${show(n[k], unit)}</b> ${unit}${part ? `<span class="muted small part"> (<span>${have[k]}</span> of <span>${count}</span> foods)</span>` : ''}</td></tr>`;
    });
    const missing = MAIN.filter(([k]) => n[k] == null).map(([, l]) => l);
    return `<table class="nutri">${rows.join('')}</table>
      ${missing.length ? `<p class="muted small">Not listed: ${missing.map((l) => `<span>${l}</span>`).join(', ')}</p>` : ''}`;
  }

  // ---------- add-food dialog ----------
  const dlg = { el: null, meal: 'breakfast', mode: 'log', results: [], online: false, food: null, entry: null, onPick: null, stream: null, timer: 0 };

  function dialog() {
    if (dlg.el) return dlg.el;
    const d = document.createElement('dialog');
    d.id = 'food-dlg';
    d.className = 'food-dlg';
    d.setAttribute('aria-labelledby', 'food-dlg-title');
    document.body.appendChild(d);
    d.addEventListener('close', stopScan);
    d.addEventListener('click', onDialogClick);
    d.addEventListener('submit', onDialogSubmit);
    d.addEventListener('input', onDialogInput);
    d.addEventListener('change', (ev) => { if (ev.target.matches('[data-photo]')) readPhoto(ev.target); });
    dlg.el = d;
    return d;
  }

  function openAdd({ meal, mode = 'log', onPick = null }) {
    Object.assign(dlg, { meal: meal || dlg.meal, mode, onPick, food: null, entry: null, online: false, results: localSearch(''), q: '' });
    const d = dialog();
    showSearch();
    if (!d.open) d.showModal();
    setTimeout(() => d.querySelector('#food-q')?.focus(), 30);
  }

  // Live scanning works wherever there is a camera: the browser's own detector, else barcode.js
  const canScan = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && !!window.SetbookBarcode;
  // "Take a photo" opens the camera on phones and tablets; on a computer it would just be a second file picker
  const canCapture = () => window.matchMedia('(pointer: coarse)').matches;
  const SVG_CAM = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6.5h3l1.5-2h5L14 6.5h3v9.5H3z"/><circle cx="10" cy="11" r="3"/></svg>';
  const SVG_IMG = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="1.5"/><circle cx="7.5" cy="8.5" r="1.5"/><path d="M3.5 15l4.5-4.5 3 3 2-2 3.5 3.5"/></svg>';

  function showSearch(msg = '') {
    const d = dialog();
    d.innerHTML = `<div class="fd">
      <div class="fd-head"><h2 id="food-dlg-title">${dlg.mode === 'pick' ? 'Add ingredient' : 'Add food'}</h2>
        <button type="button" class="icon-btn" data-fact="close" aria-label="Close">${C.icon('x')}</button></div>
      <form class="fd-search" data-form="search" role="search">
        <input id="food-q" type="search" placeholder="Search foods, brands or recipes" autocomplete="off" aria-label="Search foods" value="${C.esc(dlg.q || '')}">
        <button type="submit" class="btn">Search online</button>
      </form>
      <div class="fd-bc">
        <h3 class="list-label flush">Barcode</h3>
        <div class="fd-tools">
          ${canScan() ? `<button type="button" class="btn small" data-fact="scan">${C.icon('scan')}Scan with camera</button>` : ''}
          ${canCapture() ? `<label class="btn small fd-file">${SVG_CAM}<span>Take a photo</span><input type="file" accept="image/*" capture="environment" data-photo></label>` : ''}
          <label class="btn small fd-file">${SVG_IMG}<span>Upload a photo</span><input type="file" accept="image/*" data-photo></label>
        </div>
        <form class="fd-code" data-form="code">
          <input name="code" inputmode="numeric" pattern="[0-9]*" maxlength="14" placeholder="Or type the barcode number" aria-label="Barcode number" autocomplete="off">
          <button type="submit" class="btn small">Look up</button>
        </form>
      </div>
      <div class="fd-msg" role="status">${msg}</div>
      <div id="fd-results">${resultsHtml()}</div>
      <p class="muted small fd-foot">Can't find it? <button type="button" class="link" data-fact="own">Add your own food</button></p>
      <p class="muted small">Search online and barcode lookups are sent to Open Food Facts. <a href="privacy.html#food">Privacy</a></p>
    </div>`;
  }

  function resultsHtml() {
    const list = dlg.results;
    if (!list.length) return dlg.online ? '<p class="muted">Nothing found on Open Food Facts. Try fewer words, the brand name, or the barcode.</p>' : '<p class="muted">No saved foods match. Press Search online to look in Open Food Facts.</p>';
    return `<h3 class="list-label flush">${dlg.online ? 'From Open Food Facts' : dlg.q ? 'Your foods and everyday foods' : 'Recent and everyday foods'}</h3>
      <ul class="fd-list">${list.map((f, i) => {
        const k = f.n.kcal;
        const per = f.perServing ? 'serving' : '100 g';
        return `<li><button type="button" data-fact="pick" data-i="${i}">
          <span class="fd-name"${NT}>${C.esc(nameOf(f))}</span>
          <span class="fd-meta muted">${f.brand ? `<span${NT}>${C.esc(f.brand)}</span> · ` : ''}${f.src === 'recipe' ? 'Recipe · ' : f.src === 'mine' ? 'Your food · ' : ''}<b>${k == null ? '?' : show(k, 'kcal')}</b> kcal / ${per}</span>
        </button></li>`;
      }).join('')}</ul>`;
  }

  function showFood(food, entry) {
    dlg.food = food; dlg.entry = entry || null;
    stopScan();
    const d = dialog();
    const sv = food.perServing;
    const amount = entry ? entry.amount : sv ? 1 : food.serving || 100;
    const meal = entry ? entry.meal : dlg.meal;
    const ingr = lang() === 'cs' && food.ingredientsCs ? food.ingredientsCs : food.ingredients;
    d.innerHTML = `<form class="fd" data-form="food">
      <div class="fd-head"><h2 id="food-dlg-title"${NT}>${C.esc(nameOf(food))}</h2>
        <button type="button" class="icon-btn" data-fact="close" aria-label="Close">${C.icon('x')}</button></div>
      ${food.brand ? `<p class="muted fd-brand"${NT}>${C.esc(food.brand)}</p>` : ''}
      ${food.nutriscore || food.nova ? `<div class="fd-scores">
        ${food.nutriscore ? `<span class="nscore ns-${food.nutriscore}" title="Nutri-Score: overall nutritional quality, A is best">Nutri-Score <b>${food.nutriscore.toUpperCase()}</b></span>` : ''}
        ${food.nova ? `<span class="nova nova-${food.nova}" title="NOVA: how processed the food is, 1 is least">NOVA <b>${food.nova}</b></span>` : ''}
      </div>` : ''}
      ${entry ? '' : dlg.mode === 'pick' ? '' : ''}
      <div class="fd-amount">
        <label class="field">Amount
          <span class="amt-in"><input name="amount" inputmode="decimal" value="${show(amount, 'g')}" autocomplete="off" required><span${sv ? ' data-cs="porce"' : ''}>${sv ? 'servings' : 'g'}</span></span>
        </label>
        ${!sv ? `<div class="amt-quick">
          <button type="button" class="btn small" data-fact="amt" data-v="100">100 g</button>
          ${food.serving ? `<button type="button" class="btn small" data-fact="amt" data-v="${food.serving}">1 serving <span class="muted">(<span>${show(food.serving, 'g')}</span> g)</span></button>` : ''}
        </div>` : ''}
        ${dlg.mode === 'pick' ? '' : `<label class="field">Meal<select name="meal">${MEALS.map(([k, l]) => `<option value="${k}"${k === meal ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`}
      </div>
      <div id="fd-nutri"></div>
      ${ingr ? `<div class="fd-block"><h3>Ingredients</h3><p class="fd-ingr"${NT}>${C.esc(ingr)}</p></div>` : ''}
      ${food.allergens && food.allergens.length ? `<div class="fd-block"><h3>Allergens</h3><p>${food.allergens.map((a) => `<span class="chip-s">${C.esc(cap(a))}</span>`).join(' ')}</p></div>` : ''}
      ${food.additives && food.additives.length ? `<div class="fd-block"><h3>Additives</h3><p${NT}>${food.additives.map((a) => `<span class="chip-s">${C.esc(a)}</span>`).join(' ')}</p></div>` : ''}
      <p class="muted small">${food.src === 'off' ? `Data from <a href="https://world.openfoodfacts.org/product/${encodeURIComponent(food.code)}" target="_blank" rel="noopener">Open Food Facts</a> (ODbL), added by volunteers. Check the pack if something looks off.`
        : food.src === 'basic' ? 'Typical values for this food (USDA FoodData Central). Brands and cooking change them.'
        : food.src === 'recipe' ? 'Worked out from the recipe ingredients.' : 'Values you entered.'}</p>
      <div class="btn-row fd-actions">
        ${entry ? '<button type="button" class="btn danger-quiet" data-fact="del-entry-dlg">Remove</button>' : '<button type="button" class="btn" data-fact="back" data-cs="Zpět">Back</button>'}
        <button type="submit" class="btn primary">${entry ? 'Save' : dlg.mode === 'pick' ? 'Add to recipe' : 'Add to log'}</button>
      </div>
    </form>`;
    if (!d.open) d.showModal();
    updateFoodNutri();
  }
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  function updateFoodNutri() {
    const box = dlg.el && dlg.el.querySelector('#fd-nutri');
    if (!box || !dlg.food) return;
    const a = C.parseNum(dlg.el.querySelector('[name=amount]').value);
    const f = dlg.food;
    const amt = Number.isFinite(a) && a > 0 ? a : 0;
    const n = f.perServing ? scale(f.n, amt) : scale(f.n, amt / 100);
    box.innerHTML = `<h3 class="fd-nh">Nutrients <span class="muted">(<b>${show(amt, 'g')}</b> <span data-n="${amt}">${f.perServing ? (amt === 1 ? 'serving' : 'servings') : 'g'}</span>)</span></h3>${nutrientTable(n)}`;
  }

  function showOwn() {
    const d = dialog();
    d.innerHTML = `<form class="fd" data-form="own">
      <div class="fd-head"><h2 id="food-dlg-title">Your own food</h2>
        <button type="button" class="icon-btn" data-fact="close" aria-label="Close">${C.icon('x')}</button></div>
      <p class="muted small">Copy the values per 100 g from the pack. Leave a box empty if it isn't listed.</p>
      <label class="field" data-cs="Název">Name<input name="name" required maxlength="80" autocomplete="off"></label>
      <div class="own-grid">
        ${MAIN.map(([k, l, u]) => `<label class="field">${l}<span class="amt-in"><input name="${k}" inputmode="decimal" autocomplete="off"${k === 'kcal' ? ' required' : ''}><span>${u}</span></span></label>`).join('')}
        <label class="field">Serving size<span class="amt-in"><input name="serving" inputmode="decimal" autocomplete="off" placeholder="optional"><span>g</span></span></label>
      </div>
      <div class="btn-row fd-actions">
        <button type="button" class="btn" data-fact="back" data-cs="Zpět">Back</button>
        <button type="submit" class="btn primary">Save food</button>
      </div>
    </form>`;
  }

  // ---------- barcode camera ----------
  async function startScan() {
    const d = dialog();
    d.innerHTML = `<div class="fd">
      <div class="fd-head"><h2 id="food-dlg-title">Scan barcode</h2>
        <button type="button" class="icon-btn" data-fact="close" aria-label="Close">${C.icon('x')}</button></div>
      <div class="scan-box"><video playsinline muted></video><span class="scan-line" aria-hidden="true"></span></div>
      <p class="muted small" role="status" id="scan-msg">Point the camera at the barcode and hold still.</p>
      <div class="btn-row fd-actions"><button type="button" class="btn" data-fact="back" data-cs="Zpět">Back</button></div>
    </div>`;
    const video = d.querySelector('video');
    try {
      dlg.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      video.srcObject = dlg.stream;
      await video.play();
      let last = null;
      const tick = async () => {
        if (!dlg.stream) return;
        try {
          // The same code in two frames in a row, so a half-focused frame can't misread
          const c = await window.SetbookBarcode.fromVideo(video);
          if (c && c === last) { stopScan(); lookupCode(c); return; }
          last = c;
        } catch (e) { /* keep trying */ }
        dlg.timer = setTimeout(tick, 200);
      };
      tick();
    } catch (e) {
      stopScan();
      const m = d.querySelector('#scan-msg');
      if (m) m.textContent = e && e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in the browser, or type the barcode number instead.' : "The camera couldn't start. Type the barcode number instead.";
    }
  }
  // ---------- barcode from a photo ----------
  async function readPhoto(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    const msg = dlg.el.querySelector('.fd-msg');
    if (msg) msg.innerHTML = '<p class="muted">Reading the barcode…</p>';
    let code = null;
    try { code = await window.SetbookBarcode.fromFile(file); } catch (e) {
      showSearch("<p class=\"form-error\">That file couldn't be opened as a picture. Try a JPG or PNG photo.</p>");
      return;
    }
    if (!code) {
      showSearch("<p class=\"form-error\">No barcode found in that photo. Take it straight on, close enough that the bars fill most of the picture and in focus, or type the number.</p>");
      return;
    }
    lookupCode(code);
  }

  function stopScan() {
    clearTimeout(dlg.timer);
    if (dlg.stream) { dlg.stream.getTracks().forEach((t) => t.stop()); dlg.stream = null; }
  }

  async function lookupCode(raw) {
    const code = String(raw).replace(/\D/g, '');
    if (!/^\d{8,14}$/.test(code)) { showSearch('<p class="form-error">A barcode has 8 to 14 digits.</p>'); return; }
    showSearch('<p class="muted">Looking up…</p>');
    try {
      const f = await productOff(code);
      if (!f) { showSearch(`<p class="form-error">Barcode <span${NT}>${code}</span> isn't in Open Food Facts yet. <button type="button" class="link" data-fact="own">Add it as your own food</button></p>`); return; }
      showFood(f);
    } catch (e) { showSearch(`<p class="form-error">${C.esc(e.message)}</p>`); }
  }

  function closeDlg() { stopScan(); if (dlg.el && dlg.el.open) dlg.el.close(); }

  function onDialogInput(ev) {
    if (ev.target.id === 'food-q') {
      dlg.q = ev.target.value.trim();
      dlg.online = false;
      dlg.results = localSearch(dlg.q);
      const r = dlg.el.querySelector('#fd-results');
      if (r) r.innerHTML = resultsHtml();
    } else if (ev.target.name === 'amount') updateFoodNutri();
  }

  async function onDialogSubmit(ev) {
    const form = ev.target.closest('[data-form]');
    if (!form) return;
    ev.preventDefault();
    const kind = form.dataset.form;
    if (kind === 'search') {
      const q = dlg.el.querySelector('#food-q').value.trim();
      if (q.length < 2) return;
      if (/^\d{8,14}$/.test(q)) { lookupCode(q); return; }
      const msg = dlg.el.querySelector('.fd-msg');
      msg.innerHTML = '<p class="muted">Searching Open Food Facts…</p>';
      try {
        dlg.results = await searchOff(q); dlg.online = true; dlg.q = q;
        msg.innerHTML = '';
        dlg.el.querySelector('#fd-results').innerHTML = resultsHtml();
      } catch (e) { msg.innerHTML = `<p class="form-error">${C.esc(e.message)}</p>`; }
    } else if (kind === 'code') {
      lookupCode(form.code.value);
    } else if (kind === 'food') {
      const a = C.parseNum(form.amount.value);
      if (!Number.isFinite(a) || a <= 0 || a > 5000) { C.toast('Enter an amount above zero.'); return; }
      const food = dlg.food;
      if (dlg.mode === 'pick' && dlg.onPick) { keepFood(food); dlg.onPick(food, a); closeDlg(); return; }
      if (dlg.entry) {
        const e = F().log.find((x) => x.id === dlg.entry.id);
        if (e) { e.n = scale(e.n, a / e.amount); e.amount = a; e.meal = form.meal.value; C.save(); }
      } else {
        addEntry({ food, amount: a, meal: form.meal.value, date: ui.date || C.today() });
        C.toast('Added to your log.');
      }
      closeDlg();
      if (ui.tab === 'diary') render('');
    } else if (kind === 'own') {
      const name = form.name.value.trim();
      const n = {};
      for (const [k] of MAIN) { const v = C.parseNum(form[k].value); if (Number.isFinite(v) && v >= 0) n[k] = v; }
      if (!name || n.kcal == null) { C.toast('Enter a name and the energy in kcal.'); return; }
      const s = C.parseNum(form.serving.value);
      const food = { id: 'u:' + C.uid(), src: 'mine', name, n, serving: Number.isFinite(s) && s > 0 ? s : null };
      keepFood(food); C.save();
      showFood(food);
    }
  }

  function onDialogClick(ev) {
    if (ev.target === dlg.el) { closeDlg(); return; } // click on the backdrop
    const b = ev.target.closest('[data-fact]');
    if (!b) return;
    const a = b.dataset.fact;
    if (a === 'close') closeDlg();
    else if (a === 'pick') { const f = dlg.results[+b.dataset.i]; if (f) showFood(f); }
    else if (a === 'back') { stopScan(); showSearch(); }
    else if (a === 'own') showOwn();
    else if (a === 'scan') startScan();
    else if (a === 'amt') { const inp = dlg.el.querySelector('[name=amount]'); inp.value = b.dataset.v; updateFoodNutri(); }
    else if (a === 'del-entry-dlg' && dlg.entry) { removeEntry(dlg.entry.id); closeDlg(); }
  }

  function removeEntry(id) {
    const f = F();
    f.log = f.log.filter((e) => e.id !== id);
    C.save();
    C.toast('Removed from your log.');
    if (ui.tab === 'diary') render('');
  }

  // ---------- recipe book ----------
  function recipeList() {
    const rs = F().recipes.slice().sort((a, b) => a.name.localeCompare(b.name));
    if (!rs.length) {
      return C.emptyState('plan', 'Your recipe book', 'Save the meals you cook often. Setbook adds up the nutrients per serving, and you can log a serving in one tap.',
        '<a class="btn primary" href="#/food/recipes/new">New recipe</a>');
    }
    return `<div class="btn-row recipe-top"><a class="btn primary" href="#/food/recipes/new">New recipe</a></div>
      <ul class="recipes">${rs.map((r) => {
        const f = recipeFood(r);
        return `<li><a href="#/food/recipes/${encodeURIComponent(r.id)}">
          <span class="rc-name"${NT}>${C.esc(r.name)}</span>
          <span class="rc-meta muted"><b>${show(f.n.kcal || 0, 'kcal')}</b> kcal · <b>${show(f.n.protein || 0, 'g')}</b> g protein <span>per serving</span></span>
        </a><button type="button" class="btn small" data-fact="log-recipe" data-id="${C.esc(r.id)}">Log a serving</button></li>`;
      }).join('')}</ul>`;
  }

  // The recipe being edited is kept in ui.recipe until it is saved
  function recipeEditor(id) {
    const f = F();
    if (!ui.recipe || ui.recipe.id !== id) {
      const found = f.recipes.find((r) => r.id === id);
      ui.recipe = found ? JSON.parse(JSON.stringify(found)) : { id: id === 'new' ? 'new' : id, name: '', servings: 2, items: [], steps: '', isNew: true };
      if (!found && id !== 'new') return `<p class="muted">That recipe doesn't exist any more. <a href="#/food/recipes">Back to recipes</a></p>`;
    }
    const r = ui.recipe;
    const { tot, have } = recipeTotals(r);
    const sv = Math.max(1, r.servings || 1);
    const per = scale(tot, 1 / sv);
    const count = r.items.length;
    return `<form class="recipe-ed" data-recipe-form>
      <p><a href="#/food/recipes" class="back-link">${C.icon('left')}Recipes</a></p>
      <label class="field" data-cs="Název">Name<input name="name" required maxlength="80" value="${C.esc(r.name)}" autocomplete="off"></label>
      <label class="field small-field">Servings<input name="servings" inputmode="numeric" value="${sv}" autocomplete="off"></label>
      <h2 class="rc-h">Ingredients</h2>
      ${count ? `<ul class="rc-items">${r.items.map((it, i) => `<li>
          <span class="rc-iname"${NT}>${C.esc(lang() === 'cs' && it.nameCs ? it.nameCs : it.name)}</span>
          <span class="amt-in"><input data-rc-g="${i}" inputmode="decimal" value="${show(it.g, 'g')}" aria-label="Amount of ${C.esc(it.name)}"><span>${it.unit === 'sv' ? 'servings' : 'g'}</span></span>
          <button type="button" class="icon-btn" data-fact="rc-rm" data-i="${i}" aria-label="Remove ${C.esc(it.name)}">${C.icon('x')}</button>
        </li>`).join('')}</ul>` : '<p class="muted">No ingredients yet.</p>'}
      <button type="button" class="btn small" data-fact="rc-add">Add ingredient</button>
      <label class="field">Method<textarea name="steps" rows="5" maxlength="4000" placeholder="optional">${C.esc(r.steps || '')}</textarea></label>
      <section class="rc-nutri">
        <h2 class="rc-h">Per serving</h2>
        ${count ? nutrientTable(per, have, count) : '<p class="muted">Add ingredients to see the nutrients.</p>'}
      </section>
      <div class="btn-row">
        <button type="submit" class="btn primary">Save recipe</button>
        ${r.isNew ? '' : `<button type="button" class="btn" data-fact="log-recipe" data-id="${C.esc(r.id)}">Log a serving</button>
        <button type="button" class="btn danger-quiet" data-fact="rc-del">Delete recipe</button>`}
      </div>
    </form>`;
  }

  function readRecipeForm() {
    const form = $v().querySelector('[data-recipe-form]');
    if (!form || !ui.recipe) return;
    ui.recipe.name = form.name.value.trim();
    const s = parseInt(form.servings.value, 10);
    ui.recipe.servings = Number.isFinite(s) && s > 0 ? Math.min(s, 100) : 1;
    ui.recipe.steps = form.steps.value;
    form.querySelectorAll('[data-rc-g]').forEach((inp) => {
      const g = C.parseNum(inp.value);
      const it = ui.recipe.items[+inp.dataset.rcG];
      if (it && Number.isFinite(g) && g >= 0) it.g = g;
    });
  }

  function saveRecipe() {
    readRecipeForm();
    const r = ui.recipe;
    if (!r.name) { C.toast('Give the recipe a name.'); return; }
    if (!r.items.length) { C.toast('Add at least one ingredient.'); return; }
    const f = F();
    const clean = { id: r.isNew ? C.uid() : r.id, name: r.name, servings: r.servings, items: r.items, steps: r.steps || '', t: Date.now() };
    const i = f.recipes.findIndex((x) => x.id === clean.id);
    if (i >= 0) f.recipes[i] = clean; else f.recipes.push(clean);
    C.save();
    ui.recipe = null;
    C.toast('Recipe saved.');
    location.hash = '#/food/recipes';
  }

  // ---------- calorie calculator ----------
  const ACT = [
    [1.2, 'Mostly sitting, little or no exercise'],
    [1.375, 'Light: exercise 1–3 days a week'],
    [1.55, 'Moderate: exercise 3–5 days a week'],
    [1.725, 'Hard: exercise 6–7 days a week'],
    [1.9, 'Very hard: physical job plus training'],
  ];
  const GOALS = [['lose', 'Lose weight'], ['maintain', 'Maintain weight'], ['muscle', 'Build muscle'], ['healthy', 'Eat healthier']];

  function calculator() {
    const p = F().profile || {};
    const lb = C.db().unit === 'lb';
    const wShow = p.weight ? (lb ? Math.round(p.weight * C.LB) : p.weight) : '';
    const totalIn = p.height ? p.height / 2.54 : null;
    const goal = p.goal || 'maintain';
    return `<form class="calc" data-calc-form autocomplete="off">
      <p class="muted calc-intro">Estimate how much to eat each day for your goal. It uses the Mifflin-St Jeor formula, the one dietitians use most for adults.</p>
      <div class="calc-grid">
        <fieldset class="field"><legend>Sex (used by the formula)</legend>
          <div class="seg"><button type="button" data-calc-sex="m" aria-pressed="${p.sex !== 'f'}">Male</button><button type="button" data-calc-sex="f" aria-pressed="${p.sex === 'f'}">Female</button></div>
        </fieldset>
        <label class="field">Age<span class="amt-in"><input name="age" inputmode="numeric" value="${p.age || ''}"><span>years</span></span></label>
        ${lb ? `<div class="field"><span>Height</span><div class="ft-in">
            <span class="amt-in"><input name="ft" inputmode="numeric" aria-label="Height, feet" value="${totalIn ? Math.floor(totalIn / 12) : ''}"><span>ft</span></span>
            <span class="amt-in"><input name="in" inputmode="numeric" aria-label="Height, inches" value="${totalIn ? Math.round(totalIn % 12) : ''}"><span>in</span></span></div></div>`
          : `<label class="field">Height<span class="amt-in"><input name="cm" inputmode="numeric" value="${p.height ? Math.round(p.height) : ''}"><span>cm</span></span></label>`}
        <label class="field">Weight<span class="amt-in"><input name="weight" inputmode="decimal" value="${wShow}"><span>${lb ? 'lb' : 'kg'}</span></span></label>
        <label class="field calc-wide">Activity<select name="act">${ACT.map(([v, l]) => `<option value="${v}"${Number(p.act || 1.375) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <fieldset class="field calc-wide"><legend>Goal</legend>
          <div class="seg seg-wrap">${GOALS.map(([k, l]) => `<button type="button" data-calc-goal="${k}" aria-pressed="${k === goal}">${l}</button>`).join('')}</div>
        </fieldset>
      </div>
      <div id="calc-out" aria-live="polite"></div>
    </form>`;
  }

  function readCalc() {
    const form = $v().querySelector('[data-calc-form]');
    if (!form) return null;
    const lb = C.db().unit === 'lb';
    const sex = form.querySelector('[data-calc-sex="f"]').getAttribute('aria-pressed') === 'true' ? 'f' : 'm';
    const goalBtn = form.querySelector('[data-calc-goal][aria-pressed="true"]');
    const age = parseInt(form.age.value, 10);
    const w = C.parseNum(form.weight.value);
    let h;
    if (lb) { const ft = C.parseNum(form.ft.value) || 0, inch = C.parseNum(form.in.value) || 0; h = (ft * 12 + inch) * 2.54; }
    else h = C.parseNum(form.cm.value);
    return { sex, age, weight: Number.isFinite(w) ? (lb ? w / C.LB : w) : NaN, height: h, act: Number(form.act.value), goal: goalBtn ? goalBtn.dataset.calcGoal : 'maintain' };
  }

  function compute(p) {
    const bmr = 10 * p.weight + 6.25 * p.height - 5 * p.age + (p.sex === 'f' ? -161 : 5);
    const tdee = bmr * p.act;
    const minor = p.age < 18;
    const floor = Math.max(bmr, p.sex === 'f' ? 1200 : 1500);
    let kcal = tdee, note = '', floored = false;
    if (p.goal === 'lose' && !minor) {
      const deficit = Math.min(500, tdee * 0.2, 11 * p.weight); // at most about 1% of body weight a week
      kcal = tdee - deficit;
      if (kcal < floor) { kcal = Math.min(floor, tdee); floored = true; }
    } else if (p.goal === 'muscle' && !minor) kcal = tdee + Math.min(tdee * 0.1, 300);
    kcal = Math.round(kcal / 10) * 10;
    const perKg = { lose: 2.0, muscle: 1.8, maintain: 1.6, healthy: 1.2 }[minor && p.goal !== 'healthy' ? 'maintain' : p.goal];
    let protein = Math.min(perKg * p.weight, (kcal * 0.35) / 4);
    const fat = Math.max((kcal * 0.27) / 9, 0.6 * p.weight);
    const carbs = Math.max(0, (kcal - protein * 4 - fat * 9) / 4);
    protein = Math.round(protein);
    const weekly = (kcal - tdee) * 7 / 7700;
    if (minor) note = "Under 18, Setbook only shows what keeps your weight steady. You're still growing, so talk to a doctor or dietitian before cutting or bulking.";
    else if (floored) note = "Setbook won't suggest eating less than this. A bigger cut is hard to keep up and can cost muscle.";
    return { bmr, tdee, kcal, protein, fat: Math.round(fat), carbs: Math.round(carbs), fiber: Math.round((kcal / 1000) * 14), sugar: Math.round((kcal * 0.1) / 4), weekly, note, minor };
  }

  const GOAL_TEXT = {
    lose: 'A steady deficit: about <b>%w</b> kg a week. Plenty of protein helps keep muscle while you lose fat.',
    maintain: 'Eat about this much to keep your weight where it is.',
    muscle: 'A small surplus: about <b>%w</b> kg a week, enough to build muscle without much extra fat. Keep training hard.',
    healthy: 'The same energy as now, built around fibre, protein and plants, with less sugar and salt.',
  };

  function calcUpdate() {
    const out = $v().querySelector('#calc-out');
    const p = readCalc();
    if (!out || !p) return;
    const ok = p.age >= 15 && p.age <= 100 && p.height >= 120 && p.height <= 230 && p.weight >= 35 && p.weight <= 300;
    if (!ok) {
      out.innerHTML = `<p class="muted calc-wait">Fill in your age (15 or older), height and weight to see your numbers.</p>${disclaimer()}`;
      return;
    }
    const r = compute(p);
    const goalText = (r.minor ? GOAL_TEXT.maintain : GOAL_TEXT[p.goal]).replace('%w', show(Math.abs(r.weekly), 'g'));
    out.innerHTML = `<section class="calc-res">
        <div class="calc-kcal"><span class="muted">Daily target</span><b>${r.kcal}</b><span>kcal</span></div>
        <p class="calc-goal">${goalText}</p>
        ${r.note ? `<p class="calc-note">${r.note}</p>` : ''}
        <dl class="calc-macros">
          <div><dt>Protein</dt><dd><b>${r.protein}</b> g</dd></div>
          <div><dt>Carbohydrates</dt><dd><b>${r.carbs}</b> g</dd></div>
          <div><dt>Fat</dt><dd><b>${r.fat}</b> g</dd></div>
          <div><dt>Fibre</dt><dd><b>${r.fiber}</b> g</dd></div>
        </dl>
        <p class="muted small">Keep added sugar under <b>${r.sugar}</b> g and salt under <b>5</b> g a day (WHO).</p>
        <p class="muted small">Burned at rest (BMR): <b>${Math.round(r.bmr)}</b> kcal. To keep your weight: <b>${Math.round(r.tdee / 10) * 10}</b> kcal.</p>
        <div class="btn-row"><button type="button" class="btn primary" data-fact="use-target">Use as my daily target</button></div>
      </section>
      ${disclaimer()}`;
  }

  function disclaimer() {
    return `<aside class="calc-disclaimer" role="note">
      <h3>Only an estimate</h3>
      <p>These numbers come from a standard formula and averages. They aren't guaranteed to be accurate for you and this calculator is not a medical tool. Use it for a rough overview only.</p>
      <p>Talk to a doctor or registered dietitian before changing your diet, especially if you are pregnant or breastfeeding, under 18, or have a health condition or a history of disordered eating.</p>
    </aside>`;
  }

  // ---------- page events ----------
  function onPageClick(ev) {
    const v = $v();
    if (!v || !v.contains(ev.target)) return;
    const sex = ev.target.closest('[data-calc-sex]');
    if (sex) { v.querySelectorAll('[data-calc-sex]').forEach((b) => b.setAttribute('aria-pressed', b === sex)); calcUpdate(); return; }
    const goal = ev.target.closest('[data-calc-goal]');
    if (goal) { v.querySelectorAll('[data-calc-goal]').forEach((b) => b.setAttribute('aria-pressed', b === goal)); calcUpdate(); return; }
    const b = ev.target.closest('[data-fact]');
    if (!b) return;
    const a = b.dataset.fact;
    if (a === 'day') {
      const d = +b.dataset.d;
      if (d === 0) ui.date = C.today();
      else { const x = new Date(ui.date + 'T00:00:00'); x.setDate(x.getDate() + d); const iso = C.isoDay(x); ui.date = iso > C.today() ? C.today() : iso; }
      render('');
    } else if (a === 'add') openAdd({ meal: b.dataset.meal });
    else if (a === 'entry') {
      const e = F().log.find((x) => x.id === b.dataset.id);
      if (!e) return;
      dlg.mode = 'log';
      const food = getFood(e.ref) || { id: e.ref, src: 'mine', name: e.name, nameCs: e.nameCs, n: scale(e.n, e.unit === 'sv' ? 1 / e.amount : 100 / e.amount), perServing: e.unit === 'sv' };
      dialog(); showFood(food, e);
    } else if (a === 'del-entry') removeEntry(b.dataset.id);
    else if (a === 'log-recipe') {
      const r = F().recipes.find((x) => x.id === b.dataset.id);
      if (!r) return;
      Object.assign(dlg, { mode: 'log', meal: mealNow() });
      dialog(); showFood(recipeFood(r));
    } else if (a === 'rc-add') {
      readRecipeForm();
      openAdd({ mode: 'pick', onPick: (food, amt) => {
        // A recipe used inside a recipe is measured in servings: store it so amount / 100 × n100 gives the right total
        const sv = !!food.perServing;
        ui.recipe.items.push({ ref: food.id, name: food.name, nameCs: food.nameCs || '', g: amt, unit: sv ? 'sv' : 'g', n100: sv ? scale(food.n, 100) : food.n });
        render('recipes/' + ui.recipe.id);
      } });
    } else if (a === 'rc-rm') { readRecipeForm(); ui.recipe.items.splice(+b.dataset.i, 1); render('recipes/' + ui.recipe.id); }
    else if (a === 'rc-del') {
      if (!confirm('Delete this recipe? Servings you already logged stay in your log.')) return;
      const f = F(); f.recipes = f.recipes.filter((x) => x.id !== ui.recipe.id); C.save(); ui.recipe = null;
      location.hash = '#/food/recipes';
    } else if (a === 'use-target') {
      const p = readCalc();
      const r = compute(p);
      const f = F();
      f.profile = { sex: p.sex, age: p.age, height: p.height, weight: p.weight, act: p.act, goal: p.goal };
      f.target = { kcal: r.kcal, protein: r.protein, carbs: r.carbs, fat: r.fat, fiber: r.fiber };
      C.save();
      C.toast('Daily target saved. Your diary now tracks against it.');
    }
  }
  const mealNow = () => { const h = new Date().getHours(); return h < 11 ? 'breakfast' : h < 16 ? 'lunch' : h < 21 ? 'dinner' : 'snack'; };

  function onPageInput(ev) {
    const v = $v();
    if (!v || !v.contains(ev.target)) return;
    if (ev.target.closest('[data-calc-form]')) calcUpdate();
    else if (ev.target.closest('[data-recipe-form]') && (ev.target.dataset.rcG != null || ev.target.name === 'servings')) {
      readRecipeForm();
      const box = v.querySelector('.rc-nutri');
      const r = ui.recipe;
      const { tot, have } = recipeTotals(r);
      if (box && r.items.length) box.innerHTML = `<h2 class="rc-h">Per serving</h2>${nutrientTable(scale(tot, 1 / Math.max(1, r.servings)), have, r.items.length)}`;
    }
  }
  function onPageSubmit(ev) {
    if (ev.target.matches('[data-recipe-form]')) { ev.preventDefault(); saveRecipe(); }
    else if (ev.target.matches('[data-calc-form]')) ev.preventDefault();
  }

  function init(ctx) {
    C = ctx;
    document.addEventListener('click', onPageClick);
    document.addEventListener('input', onPageInput);
    document.addEventListener('change', onPageInput);
    document.addEventListener('submit', onPageSubmit);
  }

  // Merge the food part of a backup file: adds entries, recipes and foods this browser doesn't have
  function importData(food) {
    if (!food || typeof food !== 'object') return 0;
    const f = F();
    let added = 0;
    const okN = (n) => n && typeof n === 'object' && Object.values(n).every((v) => typeof v === 'number' && Number.isFinite(v));
    const logIds = new Set(f.log.map((e) => e.id));
    for (const e of Array.isArray(food.log) ? food.log : []) {
      if (e && e.id && !logIds.has(e.id) && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && MEALS.some(([k]) => k === e.meal) && okN(e.n) && Number.isFinite(e.amount)) {
        f.log.push({ id: String(e.id), date: e.date, meal: e.meal, ref: String(e.ref || ''), name: String(e.name || '').slice(0, 120), nameCs: String(e.nameCs || '').slice(0, 120), unit: e.unit === 'sv' ? 'sv' : 'g', amount: e.amount, n: e.n, t: Number(e.t) || Date.now() });
        added++;
      }
    }
    const rIds = new Set(f.recipes.map((r) => r.id));
    for (const r of Array.isArray(food.recipes) ? food.recipes : []) {
      if (r && r.id && !rIds.has(r.id) && r.name && Array.isArray(r.items) && r.items.every((it) => it && okN(it.n100) && Number.isFinite(it.g))) {
        f.recipes.push({ id: String(r.id), name: String(r.name).slice(0, 80), servings: Math.max(1, Math.min(100, parseInt(r.servings, 10) || 1)), items: r.items, steps: String(r.steps || '').slice(0, 4000), t: Number(r.t) || Date.now() });
        added++;
      }
    }
    for (const [id, x] of Object.entries(food.foods && typeof food.foods === 'object' ? food.foods : {})) {
      if (!f.foods[id] && x && x.name && okN(x.n) && /^(off|u):/.test(id)) f.foods[id] = x;
    }
    if (!f.profile && food.profile && typeof food.profile === 'object') f.profile = food.profile;
    if (!f.target && food.target && okN(food.target)) f.target = food.target;
    return added;
  }

  return { init, render, importData, data: () => F(), reset: () => { ui.recipe = null; ui.date = null; } };
})();
