// Language switch. English is what app.js writes; in Czech, this file swaps each piece of text on the page for
// its Czech version from i18n/cs.js as soon as it appears. Only plain text and a few attributes are replaced,
// never HTML and never stored data, so English mode is exactly the app as written.
(() => {
  'use strict';
  const KEY = 'setbook.lang';
  const CS = window.SETBOOK_CS || { exact: {}, rules: [] };
  const ATTRS = ['aria-label', 'title', 'placeholder', 'alt'];
  const norm = (s) => String(s).replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
  const exact = new Map(Object.entries(CS.exact).map(([k, v]) => [norm(k), v]));
  const plural = typeof Intl !== 'undefined' && Intl.PluralRules ? new Intl.PluralRules('cs') : null;

  const I18N = { lang: localStorage.getItem(KEY) === 'cs' ? 'cs' : 'en' };
  window.SETBOOK_I18N = I18N;

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const low = (s) => s.charAt(0).toLowerCase() + s.slice(1);
  // Helpers handed to the rules in cs.js
  const h = {
    prev: null,
    // Czech has three count forms: 1 / 2-4 / 5 and more (decimals take the 2-4 form)
    p(n, one, few, other) {
      const c = plural ? plural.select(Number(n)) : (n == 1 ? 'one' : 'other');
      return c === 'one' ? one : c === 'few' || c === 'many' ? few : other;
    },
    tr: (s) => tr(s),
    // A word inside a sentence: translated, and lower-cased if the English was
    // (dictionary only, never the rules, so a rule can call it on part of its own text)
    lc(s) {
      const t = exact.get(norm(s));
      if (t != null) return t;
      const t2 = exact.get(norm(cap(s)));
      return t2 != null ? low(t2) : s;
    },
    list: (s) => s.split(/,\s*/).map((x) => h.lc(x)).join(', '),
  };

  function lookup(core) {
    const n = norm(core);
    if (exact.has(n)) return exact.get(n);
    for (const [re, fn] of CS.rules) {
      const m = n.match(re);
      if (m) {
        const out = typeof fn === 'string' ? n.replace(re, fn) : fn(m, h);
        if (out != null) return out;
      }
    }
    return null;
  }
  // Translate one piece of text, keeping the spaces around it
  function tr(s) {
    if (I18N.lang !== 'cs' || !/[A-Za-z]/.test(s)) return s;
    const out = lookup(s);
    if (out == null) return s;
    return s.match(/^\s*/)[0] + out + s.match(/\s*$/)[0];
  }
  I18N.t = tr;
  // Extra search words for an exercise, so Czech muscle and equipment names find it too
  I18N.hay = (e) => (I18N.lang === 'cs' ? [e.group, e.equip].map((x) => lookup(x) || '').join(' ').toLowerCase() : '');

  // ---- the page ----
  const origText = new WeakMap(), doneText = new WeakMap();
  const origAttr = new WeakMap(), doneAttr = new WeakMap();
  // Text inside a textarea is what the person typed, so leave it; its placeholder is still translated
  const skip = (el) => !el || el.closest('script, style, [translate="no"]');
  const skipText = (el) => skip(el) || el.closest('textarea');

  function doText(node) {
    if (I18N.lang !== 'cs' || doneText.get(node) === node.data) return;
    const el = node.parentElement;
    if (skipText(el)) return;
    const prevEl = node.previousSibling && node.previousSibling.nodeType === 1 ? node.previousSibling : null;
    // The count a label belongs to: data-n on the label, or a number in the element just before the text
    const nEl = el.closest('[data-n]');
    h.prev = nEl ? Number(nEl.dataset.n)
      : prevEl && /^\s*\d+(\.\d+)?\s*$/.test(prevEl.textContent) ? Number(prevEl.textContent) : null;
    // A label can name its own Czech text when the English word is ambiguous ("Name" of a person or an exercise)
    let out = el.dataset && el.dataset.cs && node === [...el.childNodes].find((c) => c.nodeType === 3 && c.data.trim())
      ? node.data.match(/^\s*/)[0] + el.dataset.cs + node.data.match(/\s*$/)[0]
      : tr(node.data);
    h.prev = null;
    if (out === node.data) return;
    // An option without a value is read by its text: pin the English value before changing the text
    if (el.tagName === 'OPTION' && !el.hasAttribute('value')) el.setAttribute('value', el.textContent.trim());
    origText.set(node, node.data);
    node.data = out;
    doneText.set(node, out);
  }
  function doAttr(el, a) {
    if (I18N.lang !== 'cs' || !el.hasAttribute(a) || skip(el)) return;
    const done = doneAttr.get(el) || {};
    const v = el.getAttribute(a);
    if (done[a] === v) return;
    const out = tr(v);
    if (out === v) return;
    const orig = origAttr.get(el) || {};
    orig[a] = v; done[a] = out;
    origAttr.set(el, orig); doneAttr.set(el, done);
    el.setAttribute(a, out);
  }
  function walk(root) {
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1) return;
    for (const a of ATTRS) doAttr(root, a);
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n;
    while ((n = tw.nextNode())) {
      if (n.nodeType === 3) doText(n);
      else for (const a of ATTRS) if (n.hasAttribute(a)) doAttr(n, a);
    }
  }
  // Put the English back on everything this file changed
  function restore() {
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n;
    while ((n = tw.nextNode())) {
      if (n.nodeType === 3) {
        if (doneText.get(n) === n.data) { n.data = origText.get(n); doneText.delete(n); }
      } else {
        const done = doneAttr.get(n), orig = origAttr.get(n);
        if (done) for (const a of Object.keys(done)) if (n.getAttribute(a) === done[a]) n.setAttribute(a, orig[a]);
        doneAttr.delete(n);
      }
    }
  }

  const observer = new MutationObserver((muts) => {
    if (I18N.lang !== 'cs') return;
    for (const m of muts) {
      if (m.type === 'childList') m.addedNodes.forEach(walk);
      else if (m.type === 'characterData') doText(m.target);
      else if (m.type === 'attributes') doAttr(m.target, m.attributeName);
    }
  });

  let englishTitle = '';
  function applyLang() {
    document.documentElement.lang = I18N.lang;
    if (!englishTitle) englishTitle = document.title;
    document.title = I18N.lang === 'cs' ? tr(englishTitle) : englishTitle;
    if (I18N.lang === 'cs') walk(document.body); else restore();
  }
  I18N.set = (lang) => {
    I18N.lang = lang === 'cs' ? 'cs' : 'en';
    localStorage.setItem(KEY, I18N.lang);
    applyLang();
  };

  // Native confirm and prompt boxes say the same things in Czech
  for (const fn of ['confirm', 'prompt', 'alert']) {
    const orig = window[fn].bind(window);
    window[fn] = (msg, ...rest) => orig(msg == null ? msg : tr(String(msg)), ...rest);
  }

  const start = () => {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    applyLang();
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
