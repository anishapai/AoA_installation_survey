/* Audience survey: a single-page, step-by-step questionnaire.
   Answers are kept in the browser until "Submit", then sent as one JSON payload
   to the Google Apps Script endpoint set in config.js. */
(() => {
  'use strict';

  const ENDPOINT = ((window.SURVEY_CONFIG || {}).endpoint || '').trim();
  const STORE = 'aibi-survey-draft-v1';
  const MAX_RECORD_SECONDS = 180;

  const A = {};            // answers, keyed by field
  const FILES = {};        // key -> { url, data(base64), mime, name }  (photos, voice notes)
  const fields = [];       // registry: what to send, in column order
  const watchers = [];     // re-render callbacks, run after every change
  const stoppers = [];     // stop any recording when leaving a step
  const checks = [];       // input checks: { step, conds, run() -> error text or '' }
  const ctx = { step: null, conds: [] };
  let meta = { id: uid(), started: Date.now() };
  let current = 'welcome';

  /* ---------------- helpers ---------------- */
  function uid() {
    return (crypto.randomUUID && crypto.randomUUID()) ||
      Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  function setAttrs(el, attrs) {
    if (!attrs) return;
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.setAttribute('class', v);
      else if (k === 'text') el.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  function add(el, kids) {
    for (const c of kids.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
  }
  function h(tag, attrs, ...kids) { const el = document.createElement(tag); setAttrs(el, attrs); add(el, kids); return el; }
  function s(tag, attrs, ...kids) { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); setAttrs(el, attrs); add(el, kids); return el; }
  const $ = (q, r = document) => r.querySelector(q);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function empty(v) {
    return v == null || v === '' || (Array.isArray(v) && !v.length) ||
      (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
  }
  function set(key, val) {
    if (empty(val)) delete A[key]; else A[key] = val;
    changed();
  }
  function changed() { watchers.forEach(fn => fn()); save(); updateNav(); }
  function fmt(v) { return v == null ? '' : Array.isArray(v) ? v.join(' | ') : v; }

  /** Register a field so it is sent (in this order) when its step and reveal conditions are visible. */
  function reg(key, cols, isFile) {
    fields.push({ key, step: ctx.step, conds: ctx.conds.slice(), file: !!isFile, cols: cols || (() => [[key, fmt(A[key])]]) });
  }

  function save() {
    try { localStorage.setItem(STORE, JSON.stringify({ A, meta, current })); } catch (e) { /* private mode */ }
  }
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (d && d.A) { Object.assign(A, d.A); meta = d.meta || meta; return d.current; }
    } catch (e) { /* ignore */ }
    return null;
  }

  /* ---------------- icons ---------------- */
  const icon = {
    mic: () => s('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' },
      s('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3 }), s('path', { d: 'M5 11a7 7 0 0 0 14 0M12 18v3' })),
    camera: () => s('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linejoin': 'round' },
      s('path', { d: 'M4 8h3l2-3h6l2 3h3v11H4z' }), s('circle', { cx: 12, cy: 13, r: 3.5 })),
    plus: () => s('svg', { viewBox: '0 0 24 24', width: 15, height: 15, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round' },
      s('path', { d: 'M12 5v14M5 12h14' })),
    share: () => s('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
      s('circle', { cx: 18, cy: 5, r: 3 }), s('circle', { cx: 6, cy: 12, r: 3 }), s('circle', { cx: 18, cy: 19, r: 3 }), s('path', { d: 'M8.6 13.5l6.8 4M15.4 6.5l-6.8 4' })),
  };

  /* ---------------- building blocks ---------------- */
  function Q(title, hint, opts = {}) {
    return [
      opts.optional && h('span', { class: 'optional-tag' }, 'Optional'),
      h('h2', { class: 'q', tabindex: '-1' }, title),
      hint && h('p', { class: 'hint' }, hint),
    ];
  }
  function sub(text, opts = {}) {
    return [opts.optional && h('span', { class: 'optional-tag' }, 'Optional'), h('p', { class: 'sub-q' }, text)];
  }
  function block(...kids) { return h('div', { class: 'block' }, kids); }

  /** Content that slides open when cond() is true. Fields inside are only sent while open. */
  function reveal(cond, build) {
    ctx.conds.push(cond);
    const inner = build();
    ctx.conds.pop();
    const el = h('div', { class: 'reveal' }, h('div', null, inner));
    const sync = () => { const open = !!cond(); el.classList.toggle('open', open); el.inert = !open; };
    watchers.push(sync); sync();
    return el;
  }

  function choice(key, options, o = {}) {
    reg(key);
    const multi = !!o.multi;
    const excl = o.exclusive || [];
    const wrap = h('div', { class: 'choices ' + (o.variant || ''), role: 'group' });
    const btns = options.map(opt => {
      const b = h('button', { type: 'button', class: 'choice' + (multi ? ' multi' : ''), 'aria-pressed': 'false', onclick: () => toggle(opt) },
        h('span', { class: 'mark' }), h('span', null, opt));
      wrap.append(b);
      return [opt, b];
    });
    function toggle(opt) {
      let next;
      if (!multi) next = A[key] === opt ? undefined : opt;
      else {
        const cur = (A[key] || []).slice();
        if (cur.includes(opt)) next = cur.filter(x => x !== opt);
        else if (excl.includes(opt)) next = [opt];
        else next = cur.filter(x => !excl.includes(x)).concat(opt);
      }
      if (o.onChange) o.onChange(next || (multi ? [] : undefined));
      set(key, next);
    }
    const sync = () => {
      const v = A[key];
      btns.forEach(([opt, b]) => b.setAttribute('aria-pressed', String(multi ? (v || []).includes(opt) : v === opt)));
    };
    watchers.push(sync); sync();
    const out = [wrap];
    if (o.other) {
      const isOn = () => multi ? (A[key] || []).includes(o.other) : A[key] === o.other;
      out.push(reveal(isOn, () => h('div', { class: 'reveal-pad' }, textInput(key + '_other', o.otherPlaceholder || 'Please tell us'))));
    }
    return out;
  }

  /** A one-line text box. Optional: filter(value) tidies what is typed; validate(value) returns an error message or ''. */
  function textInput(key, placeholder, type = 'text', extra = {}) {
    reg(key);
    const { filter, validate, ...attrs } = extra;
    const el = h('input', { class: 'field', type, placeholder, maxlength: 500, ...attrs });
    el.value = A[key] || '';
    watchers.push(() => { if (document.activeElement !== el) el.value = A[key] || ''; });
    if (!validate) {
      el.addEventListener('input', () => set(key, el.value.trim() ? el.value : undefined));
      return el;
    }
    const errId = 'err_' + key;
    const err = h('p', { class: 'field-error', id: errId, 'aria-live': 'polite' });
    const wrap = h('div', { class: 'field-wrap' }, el, err);
    const show = msg => {
      err.textContent = msg;
      el.classList.toggle('invalid', !!msg);
      if (msg) el.setAttribute('aria-describedby', errId); else el.removeAttribute('aria-describedby');
    };
    const run = () => { const v = el.value.trim(); return v ? validate(v) : ''; };
    el.addEventListener('input', () => {
      if (filter) { const f = filter(el.value); if (f !== el.value) el.value = f; }
      set(key, el.value.trim() ? el.value.trim() : undefined);
      if (err.textContent) show(run());        // once an error shows, clear it as soon as it is fixed
    });
    el.addEventListener('blur', () => show(run()));
    checks.push({ step: ctx.step, conds: ctx.conds.slice(), run, show, el });
    return wrap;
  }

  const digitsOnly = v => v.replace(/\D/g, '');
  function checkBand(v) {
    return /^\d{1,8}$/.test(v) ? '' : 'Please enter just the number on your band (digits only).';
  }
  function checkEmail(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(v) ? '' : 'That doesn’t look like an email address. Please check it, e.g. name@example.com.';
  }
  function checkPhone(v) {
    const digits = v.replace(/\D/g, '');
    if (!/^\+?[\d\s().-]+$/.test(v)) return 'Please use only numbers, spaces and +.';
    return digits.length >= 8 && digits.length <= 15 ? '' : 'Please enter a full phone number, with the country code if outside India.';
  }
  function textArea(key, placeholder, rows = 5, id) {
    reg(key);
    const el = h('textarea', { class: 'field', placeholder, rows, maxlength: 5000, id });
    el.value = A[key] || '';
    watchers.push(() => { if (document.activeElement !== el) el.value = A[key] || ''; });
    el.addEventListener('input', () => set(key, el.value.trim() ? el.value : undefined));
    return el;
  }

  /** An open text box with a voice-note option underneath. The voice note is saved as <key>_voice. */
  function freeText(key, placeholder, rows = 4, label) {
    const id = 'ta_' + key;
    return h('div', { class: 'free' },
      label && h('label', { class: 'free-label', for: id }, label),
      textArea(key, placeholder, rows, id),
      h('div', { class: 'free-voice' }, recorder(key + '_voice', 'Or record a voice note')));
  }

  /** 7-point scale drawn as growing circles; tap or drag. */
  function scale7(key, left = 'Not at all', right = 'Very much', label = '') {
    reg(key);
    const fill = h('div', { class: 'scale-fill' });
    const track = h('div', { class: 'scale-track', role: 'radiogroup', 'aria-label': label });
    track.append(h('div', { class: 'scale-line' }), fill);
    const dots = [];
    for (let i = 1; i <= 7; i++) {
      const size = 13 + i * 2.6;
      const b = h('button', { type: 'button', class: 'sdot', role: 'radio', 'aria-checked': 'false', 'aria-label': `${i} of 7` + (i === 1 ? `, ${left}` : i === 7 ? `, ${right}` : ''), tabindex: '-1' },
        h('i', { style: { width: size + 'px', height: size + 'px' } }));
      b.addEventListener('click', () => set(key, i));
      dots.push(b); track.append(b);
    }
    let dragging = false;
    const pick = e => {
      const r = track.getBoundingClientRect();
      const i = Math.round(clamp((e.clientX - r.left - 22) / (r.width - 44), 0, 1) * 6) + 1;
      if (A[key] !== i) set(key, i);
    };
    track.addEventListener('pointerdown', e => { dragging = true; pick(e); });
    track.addEventListener('pointermove', e => { if (dragging) pick(e); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => track.addEventListener(ev, () => { dragging = false; }));
    track.addEventListener('keydown', e => {
      const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      const v = clamp((A[key] || 4) + (A[key] ? d : 0), 1, 7);
      set(key, v); dots[v - 1].focus();
    });
    const sync = () => {
      const v = A[key] || 0;
      fill.style.width = v ? `calc((100% - 44px) * ${(v - 1) / 6})` : '0';
      dots.forEach((b, idx) => {
        const i = idx + 1;
        b.classList.toggle('on', v && i < v);
        b.classList.toggle('sel', i === v);
        b.setAttribute('aria-checked', String(i === v));
        b.tabIndex = (v ? i === v : i === 1) ? 0 : -1;
      });
    };
    watchers.push(sync); sync();
    return h('div', { class: 'scale' }, track, h('div', { class: 'scale-ends' }, h('span', null, left), h('span', null, right)));
  }

  /** Continuous slider between two poles; starts "untouched" so there is no default answer. */
  function range(key, left, right, label) {
    reg(key);
    const el = h('input', { type: 'range', min: 0, max: 100, step: 1, class: 'range' + (A[key] == null ? ' untouched' : ''), 'aria-label': label });
    el.value = A[key] != null ? A[key] : 50;
    const paint = () => el.style.setProperty('--v', el.value + '%');
    const commit = () => { el.classList.remove('untouched'); paint(); set(key, +el.value); };
    paint();
    el.addEventListener('input', commit);
    el.addEventListener('change', commit);
    el.addEventListener('pointerup', commit);
    return h('div', { class: 'range-wrap' }, el, h('div', { class: 'scale-ends' }, h('span', null, left), h('span', null, right)));
  }

  function segmented(key, options) {
    reg(key);
    if (!A[key]) A[key] = options[0];
    const wrap = h('div', { class: 'segmented', role: 'group' });
    const btns = options.map(opt => {
      const b = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => set(key, opt) }, opt);
      wrap.append(b); return [opt, b];
    });
    const sync = () => btns.forEach(([o, b]) => b.setAttribute('aria-pressed', String(A[key] === o)));
    watchers.push(sync); sync();
    return wrap;
  }

  /* ---------------- voice notes & photos ---------------- */
  function blobToDataUrl(blob) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
  }
  function extFor(type) { return /mp4|m4a|aac/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : 'webm'; }

  function recorder(key, label = 'Record a voice note') {
    reg(key, null, true);
    const root = h('div');
    let rec = null, stream = null, chunks = [], timer = null, t0 = 0, msg = '';

    function render() {
      root.replaceChildren();
      const f = FILES[key];
      if (rec && rec.state === 'recording') {
        root.append(h('div', { class: 'media-row' },
          h('button', { type: 'button', class: 'pill-btn recording', onclick: stop }, h('span', { class: 'rec-dot' }), h('span', { class: 't' }, 'Stop  0:00'))));
      } else if (f) {
        root.append(h('div', { class: 'media-row recorded' },
          h('audio', { controls: true, src: f.url, preload: 'metadata' }),
          h('button', { type: 'button', class: 'link-btn', onclick: start }, 'Record again'),
          h('button', { type: 'button', class: 'link-btn', onclick: () => { delete FILES[key]; render(); changed(); } }, 'Delete')));
      } else {
        root.append(h('div', { class: 'media-row' },
          h('button', { type: 'button', class: 'pill-btn', onclick: start }, icon.mic(), label)));
      }
      if (msg) root.append(h('p', { class: 'media-note' }, msg));
    }
    async function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
        msg = 'Voice recording isn’t available in this browser. You can type your answer instead.'; render(); return;
      }
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch (e) { msg = 'We couldn’t use your microphone. You can type your answer instead.'; render(); return; }
      const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find(m => MediaRecorder.isTypeSupported(m)) || '';
      rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
      chunks = [];
      rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        clearInterval(timer);
        const type = (rec.mimeType || mime || 'audio/webm');
        const blob = new Blob(chunks, { type });
        const dataUrl = await blobToDataUrl(blob);
        FILES[key] = { url: URL.createObjectURL(blob), data: dataUrl.split(',')[1], mime: type.split(';')[0], name: `${key}.${extFor(type)}` };
        rec = null; render(); changed();
      };
      rec.start(1000);
      t0 = Date.now(); msg = '';
      render();
      timer = setInterval(() => {
        const sec = Math.floor((Date.now() - t0) / 1000);
        const t = root.querySelector('.t');
        if (t) t.textContent = `Stop  ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
        if (sec >= MAX_RECORD_SECONDS) stop();
      }, 250);
    }
    function stop() { if (rec && rec.state === 'recording') rec.stop(); }
    stoppers.push(stop);
    render();
    return root;
  }

  function compressImage(file, maxSide = 1400, quality = 0.82) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, maxSide / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        res(c.toDataURL('image/jpeg', quality));
      };
      img.onerror = rej;
      img.src = url;
    });
  }

  function photo(key, label) {
    reg(key, null, true);
    const id = 'file_' + key;
    const input = h('input', { type: 'file', accept: 'image/*', class: 'file-input', id });
    const root = h('div');
    let msg = '';
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      try {
        const dataUrl = await compressImage(f);
        FILES[key] = { url: dataUrl, data: dataUrl.split(',')[1], mime: 'image/jpeg', name: key + '.jpg' };
        msg = '';
      } catch (e) { msg = 'We couldn’t read that image. Please try another, or type the number instead.'; }
      input.value = '';
      render(); changed();
    });
    function render() {
      root.replaceChildren(input);
      const f = FILES[key];
      if (f) {
        root.append(h('div', { class: 'photo-preview' },
          h('img', { src: f.url, alt: 'Your photo' }),
          h('div', null,
            h('label', { class: 'link-btn', for: id, style: { display: 'block' } }, 'Retake'),
            h('button', { type: 'button', class: 'link-btn', onclick: () => { delete FILES[key]; render(); changed(); } }, 'Remove'))));
      } else {
        root.append(h('label', { class: 'pill-btn', for: id }, icon.camera(), label));
      }
      if (msg) root.append(h('p', { class: 'media-note' }, msg));
    }
    render();
    return root;
  }

  /* ---------------- body map ---------------- */
  const REGIONS = [
    { id: 'head_neck', label: 'Head / Neck' },
    { id: 'shoulders', label: 'Shoulders' },
    { id: 'arms_elbows', label: 'Arms / Elbows' },
    { id: 'hands_wrists', label: 'Hands / Wrists' },
    { id: 'chest_torso', label: 'Chest / Torso' },
    { id: 'hips', label: 'Hips' },
    { id: 'legs_knees', label: 'Legs / Knees' },
    { id: 'feet_ankles', label: 'Feet / Ankles' },
  ];
  const LEVELS = [[1, 'Faint'], [2, ''], [3, 'Moderate'], [4, ''], [5, 'Strong']];

  // An abstract figure built from circles and capsules, mirrored left/right.
  function capsule(x1, y1, x2, y2, w) {
    const len = Math.hypot(x2 - x1, y2 - y1), cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
    const ang = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
    return s('rect', { x: cx - (len + w) / 2, y: cy - w / 2, width: len + w, height: w, rx: w / 2, transform: `rotate(${ang} ${cx} ${cy})` });
  }
  const M = x => 240 - x;
  const SHAPES = {
    head_neck: () => [s('circle', { cx: 120, cy: 40, r: 26 }), capsule(120, 68, 120, 82, 18)],
    chest_torso: () => [s('rect', { x: 88, y: 90, width: 64, height: 112, rx: 24 })],
    hips: () => [s('rect', { x: 86, y: 200, width: 68, height: 46, rx: 22 })],
    shoulders: () => [s('circle', { cx: 84, cy: 100, r: 15 }), s('circle', { cx: M(84), cy: 100, r: 15 })],
    arms_elbows: () => [capsule(72, 116, 60, 174, 19), capsule(60, 182, 52, 234, 16), capsule(M(72), 116, M(60), 174, 19), capsule(M(60), 182, M(52), 234, 16)],
    hands_wrists: () => [s('ellipse', { cx: 49, cy: 258, rx: 10, ry: 14 }), s('ellipse', { cx: M(49), cy: 258, rx: 10, ry: 14 })],
    legs_knees: () => [capsule(105, 256, 102, 334, 25), capsule(101, 344, 99, 414, 20), capsule(M(105), 256, M(102), 334, 25), capsule(M(101), 344, M(99), 414, 20)],
    feet_ankles: () => [s('ellipse', { cx: 93, cy: 442, rx: 16, ry: 9 }), s('ellipse', { cx: M(93), cy: 442, rx: 16, ry: 9 })],
  };
  const DRAW_ORDER = ['arms_elbows', 'legs_knees', 'hands_wrists', 'feet_ankles', 'chest_torso', 'hips', 'shoulders', 'head_neck'];

  function bodymap(key, extraKey) {
    reg(key, () => {
      const m = A[key] || {};
      const any = Object.keys(m).length > 0;
      return REGIONS.map(r => [`${key}_${r.id}`, m[r.id] || (any ? 0 : '')]);
    });
    let focused = null;

    const svg = s('svg', { viewBox: '0 0 240 470', class: 'body-svg', role: 'group', 'aria-label': 'Body map' });
    const partLayer = s('g');
    svg.append(partLayer);
    const els = {};
    DRAW_ORDER.forEach(id => {
      const r = REGIONS.find(x => x.id === id);
      // Invisible wider outline under each part makes small parts (hands, feet) easier to tap.
      const g = s('g', { class: 'region', tabindex: 0, role: 'button', 'aria-label': r.label },
        SHAPES[id]().map(el => { el.setAttribute('class', 'hit'); return el; }),
        SHAPES[id]().map(el => { el.setAttribute('class', 'part'); return el; }));
      g.addEventListener('click', () => focusRegion(id));
      g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); focusRegion(id); } });
      partLayer.append(g);
      els[id] = { g };
    });

    const panel = h('div', { class: 'bm-panel', 'aria-live': 'polite' });
    const chips = h('div', { class: 'bm-list' });
    const chipEls = {};
    REGIONS.forEach(r => {
      const c = h('button', { type: 'button', class: 'bm-chip', onclick: () => focusRegion(r.id) }, h('span', { class: 'd' }), r.label);
      chipEls[r.id] = c; chips.append(c);
    });

    function focusRegion(id) {
      focused = focused === id && (A[key] || {})[id] ? null : id;
      renderPanel(); sync();
      if (focused) {
        // Keep the strength picker in view above the bottom buttons on small screens.
        const r = panel.getBoundingClientRect(), limit = window.innerHeight - 110;
        if (r.bottom > limit) window.scrollBy({ top: r.bottom - limit, behavior: 'smooth' });
      }
    }
    function setLevel(lvl) {
      const m = Object.assign({}, A[key] || {});
      m[focused] = lvl;
      if (A[extraKey]) A[extraKey] = A[extraKey].filter(x => x !== 'No particular body part');
      set(key, m);
      renderPanel();
    }
    function removeRegion() {
      const m = Object.assign({}, A[key] || {});
      delete m[focused]; focused = null;
      set(key, m); renderPanel();
    }
    function renderPanel() {
      panel.replaceChildren();
      if (!focused) {
        const n = Object.keys(A[key] || {}).length;
        panel.append(
          h('h3', null, n ? 'Anywhere else?' : 'Where did you feel it?'),
          h('p', { class: 'hint' }, n ? 'Tap another part, or tap a marked part to change it.' : 'Tap a part of the body, then choose how strongly it responded. Mark as many as you like.'));
      } else {
        const r = REGIONS.find(x => x.id === focused);
        const lvl = (A[key] || {})[focused];
        panel.append(
          h('h3', null, r.label),
          h('p', { class: 'hint' }, 'How strongly did it respond?'),
          h('div', { class: 'intensity', role: 'group', 'aria-label': `Strength for ${r.label}` },
            LEVELS.map(([n, lab]) => {
              return h('button', { type: 'button', class: 'lvl', 'aria-pressed': String(lvl === n), 'aria-label': `${n} of 5${lab ? ', ' + lab : ''}`, onclick: () => setLevel(n) },
                h('i'), h('span', null, lab || ' '));
            })),
          h('div', { class: 'bm-actions' },
            lvl && h('button', { type: 'button', class: 'link-btn', onclick: () => { focused = null; renderPanel(); sync(); } }, 'Done'),
            lvl && h('button', { type: 'button', class: 'link-btn', style: { color: 'var(--muted)' }, onclick: removeRegion }, 'Remove')));
      }
    }
    function sync() {
      const m = A[key] || {};
      if (focused && !REGIONS.some(r => r.id === focused)) focused = null;
      REGIONS.forEach(({ id }) => {
        const lvl = m[id];
        [els[id].g, chipEls[id]].forEach(el => lvl ? el.setAttribute('data-level', lvl) : el.removeAttribute('data-level'));
        els[id].g.classList.toggle('focus', focused === id);
        chipEls[id].classList.toggle('focus', focused === id);
        els[id].g.setAttribute('aria-pressed', String(!!lvl));
      });
    }
    watchers.push(sync);
    renderPanel(); sync();
    const resetPanel = () => { focused = null; renderPanel(); sync(); };
    const listWrap = h('div', { class: 'bm-list-wrap' }, h('p', { class: 'field-label', style: { marginTop: '10px' } }, 'Or pick from the list'), chips);
    return { el: h('div', { class: 'bodymap' }, svg, panel, listWrap), reset: resetPanel };
  }

  /* ---------------- mood grid ---------------- */
  // Eight mood words arranged by pleasantness (x) and activation (y), in % of the square.
  const MOODS = [
    ['tense\nnervous', 24, 20], ['irritated\nannoyed', 36, 36],
    ['cheerful\nhappy', 64, 36], ['excited\nlively', 76, 20],
    ['gloomy\nsad', 36, 64], ['bored\nweary', 24, 80],
    ['calm\nserene', 64, 64], ['relaxed\ncarefree', 76, 80],
  ];
  function nearestMood(m) {
    if (!m) return null;
    const x = (m.v + 100) / 2, y = (100 - m.a) / 2;
    let best = null, bd = Infinity;
    MOODS.forEach(([w, mx, my]) => { const d = Math.hypot(mx - x, my - y); if (d < bd) { bd = d; best = w; } });
    return { word: best, dist: bd };
  }

  function moodGrid(key, ghostKey, ghostLabel) {
    reg(key, () => {
      const m = A[key];
      return [[key + '_valence', m ? m.v : ''], [key + '_arousal', m ? m.a : ''], [key + '_nearest_mood', m ? nearestMood(m).word.replace('\n', '-') : '']];
    });
    const grid = h('div', { class: 'mood', tabindex: 0, role: 'application', 'aria-label': 'Mood square. Use arrow keys: left and right for unpleasant to pleasant, up and down for activated to deactivated.' },
      h('span', { class: 'axis ax-top' }, 'activated'),
      h('span', { class: 'axis ax-bottom' }, 'deactivated'),
      h('span', { class: 'axis ax-left' }, 'unpleasant'),
      h('span', { class: 'axis ax-right' }, 'pleasant'));
    const words = MOODS.map(([w, x, y]) => { const el = h('span', { class: 'word', style: { left: x + '%', top: y + '%' } }, w); grid.append(el); return [w, el]; });
    const trail = s('svg', { class: 'trail', viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
    const line = s('line', { 'vector-effect': 'non-scaling-stroke' });
    trail.append(line);
    const ghost = ghostKey ? h('div', { class: 'pin ghost' }) : null;
    const ghostLab = ghostKey ? h('span', { class: 'ghost-label' }, ghostLabel) : null;
    const pin = h('div', { class: 'pin' });
    grid.append(trail);
    if (ghost) grid.append(ghost, ghostLab);
    grid.append(pin);
    const readout = h('p', { class: 'mood-readout', 'aria-live': 'polite' });

    let down = false;
    const place = e => {
      const r = grid.getBoundingClientRect();
      const x = clamp((e.clientX - r.left) / r.width, 0, 1), y = clamp((e.clientY - r.top) / r.height, 0, 1);
      set(key, { v: Math.round((x * 2 - 1) * 100), a: Math.round((1 - y * 2) * 100) });
    };
    grid.addEventListener('pointerdown', e => { down = true; grid.setPointerCapture(e.pointerId); place(e); });
    grid.addEventListener('pointermove', e => { if (down) place(e); });
    ['pointerup', 'pointercancel'].forEach(ev => grid.addEventListener(ev, () => { down = false; }));
    grid.addEventListener('keydown', e => {
      const d = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[e.key];
      if (!d) return;
      e.preventDefault();
      const m = A[key] || { v: 0, a: 0 };
      set(key, { v: clamp(m.v + d[0], -100, 100), a: clamp(m.a + d[1], -100, 100) });
    });

    const describe = m => {
      const v = m.v > 20 ? 'pleasant' : m.v < -20 ? 'unpleasant' : 'neutral';
      const a = m.a > 20 ? 'activated' : m.a < -20 ? 'deactivated' : 'in between';
      return [h('b', null, v), ' and ', h('b', null, a)];
    };
    const sync = () => {
      const m = A[key];
      pin.style.display = m ? '' : 'none';
      if (m) { pin.style.left = (m.v + 100) / 2 + '%'; pin.style.top = (100 - m.a) / 2 + '%'; }
      const n = nearestMood(m);
      words.forEach(([w, el]) => el.classList.toggle('near', !!n && n.word === w && n.dist < 16));
      const g = ghostKey && A[ghostKey];
      if (ghost) {
        ghost.style.display = ghostLab.style.display = g ? '' : 'none';
        if (g) {
          ghost.style.left = ghostLab.style.left = (g.v + 100) / 2 + '%';
          ghost.style.top = ghostLab.style.top = (100 - g.a) / 2 + '%';
        }
      }
      line.style.display = g && m ? '' : 'none';
      if (g && m) setAttrs(line, { x1: (m.v + 100) / 2, y1: (100 - m.a) / 2, x2: (g.v + 100) / 2, y2: (100 - g.a) / 2 });
      readout.replaceChildren(...(m ? ['You placed yourself: ', ...describe(m)] : ['Tap or drag anywhere on the square']));
    };
    watchers.push(sync); sync();
    return [grid, readout];
  }

  /* ---------------- steps ---------------- */
  const STEPS = [];
  function step(id, section, build, opts = {}) {
    ctx.step = id;
    const content = build();
    ctx.step = null;
    const el = h('section', { class: 'step', id: 'step-' + id, 'data-step': id }, opts.bare ? content : h('div', { class: 'card' }, content));
    STEPS.push({ id, section, el, when: opts.when, submit: opts.submit, bare: opts.bare });
  }
  const attended = () => A.attended === 'Yes';

  step('welcome', '', () => h('div', { class: 'welcome' },
    h('p', { class: 'eyebrow' }, 'Embodied interaction and meaning-making in abstract dance'),
    h('h1', null, 'Be our audience eyes'),
    h('p', { class: 'lede' }, 'Share your view of the performance.'),
    h('button', { type: 'button', class: 'btn primary start', onclick: () => next() }, 'Begin'),
    h('p', { class: 'fine' }, 'About 8 minutes. Skip anything you’d rather not answer.')
  ), { bare: true });

  step('attend', 'Welcome', () => [
    Q('Did you attend the installation?'),
    choice('attended', ['Yes', 'No'], { variant: 'big' }),
    reveal(attended, () => h('div', { class: 'reveal-pad' },
      h('label', { class: 'field-label', for: 'band' }, 'Please enter the number on your band'),
      textInput('wristband_number', 'Band number', 'text', { id: 'band', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', maxlength: 8, filter: digitsOnly, validate: checkBand }),
      h('div', { class: 'or-sep' }, 'or'),
      photo('wristband_photo', 'Take a picture of your wristband'))),
  ]);

  step('perf', 'The performance', () => [
    Q('We would love to have your perspective on this performance', 'Tick the best option, and tell us more wherever you feel like.'),
    block(sub('Did you enjoy the performance?'), scale7('q1_enjoy', 'Not at all', 'Very much', 'Did you enjoy the performance?'), freeText('q1_enjoy_note', 'Anything you would like to add', 3, 'Tell us more')),
    block(sub('Did you find it meaningful?'), scale7('q2_meaningful', 'Not at all', 'Very much', 'Did you find it meaningful?'), freeText('q2_meaningful_note', 'Anything you would like to add', 3, 'Tell us more')),
    block(sub('How abstract did you find it?'), scale7('q3_abstract', 'Not at all', 'Very much', 'How abstract did you find it?'), freeText('q3_abstract_note', 'Anything you would like to add', 3, 'Tell us more')),
  ]);

  step('response', 'In your body', () => [
    Q('While watching the performance, did you notice any physical response in your body?'),
    choice('q4_physical_response', [
      'I felt like moving along with the dancers.',
      'I noticed sensations or movements in my own body.',
      'I mostly watched without a physical response.',
      'I did not notice any physical response.',
      'Not sure',
      'Other',
    ], { other: 'Other' }),
  ]);

  let bm;
  step('body', 'In your body', () => {
    bm = bodymap('q5_body', 'q5_extra');
    return [
      Q('Which parts of your body did you notice responding to the performance?', 'Select all that apply on the body map.'),
      bm.el,
      h('div', { class: 'bm-extra' }, choice('q5_extra', ['No particular body part', 'Other'], {
        multi: true, variant: 'pills', other: 'Other', otherPlaceholder: 'Which other part?',
        onChange: v => { if (v.includes('No particular body part')) { delete A.q5_body; bm.reset(); } },
      })),
    ];
  });

  step('anticipate', 'In your body', () => [
    Q('Were you able to anticipate what moves would happen next?'),
    scale7('q6_anticipate', 'Not at all', 'Very much', 'Were you able to anticipate what moves would happen next?'),
    reveal(attended, () => h('div', { class: 'reveal-pad' }, block(
      sub('Do you think interacting with the installation changed this?', { optional: true }),
      freeText('q6_installation_effect', 'Tell us in your own words', 3)))),
  ]);

  step('interpret', 'Meaning', () => [
    Q('Did you form your own meaning or interpretation of the performance while watching it?'),
    choice('q7_interpretation', [
      'Yes, I had a clear interpretation.',
      'Yes, I had a few different interpretations.',
      'I had a general idea, but wasn’t sure.',
      'I felt something, but couldn’t put it into words.',
      'No, I didn’t form any particular meaning.',
      'I’m not sure.',
    ]),
  ]);

  step('about', 'Meaning', () => [
    Q('What do you think the piece was about?', 'What did it mean to you? How would you describe the performance to a close friend?'),
    freeText('q8_about', 'Write as much or as little as you like', 6),
  ]);

  step('helped', 'Meaning', () => [
    Q('What helped you create this meaning or interpretation?', 'Multiple selections allowed.'),
    choice('q9_helped', [
      'The dancers’ body movements',
      'The shapes and positions they created',
      'The speed or rhythm of the movements',
      'The dancers’ expressions',
      'The space and environment',
      'The music or sound',
      'My personal experiences or memories',
      'My emotions at the time',
      'Something else',
      'I didn’t form a particular interpretation',
    ], { multi: true, variant: 'cols2', other: 'Something else', exclusive: ['I didn’t form a particular interpretation'] }),
  ]);

  step('meaning', 'Meaning', () => [
    Q('What does finding meaning in a performance mean to you?', 'Choose any that feel true.'),
    choice('q10_finding_meaning', [
      'Understanding what the performance is trying to communicate',
      'Connecting the performance to my own life or experiences',
      'Feeling an emotional connection to the performance',
      'Imagining a story or situation from the movements',
      'Finding a message or idea in the performance',
      'Having my own interpretation, even if it is different from others',
      'Simply experiencing or feeling something without needing to understand it',
      'I don’t think every performance needs to have a meaning',
      'Something else',
    ], { multi: true, other: 'Something else' }),
  ]);

  step('moment', 'Meaning', () => [
    Q('Was there a moment that stayed with you after the show?', 'Could you share what it was and why? Anything else about what you felt about the performance that you would like to share?', { optional: true }),
    freeText('q10_moment', 'A moment, an image, a feeling…', 6),
  ]);

  step('moodnow', 'Feeling', () => [
    Q('How are you feeling right now?', 'Move the dot left for unpleasant, right for pleasant, up for more activated and down for more deactivated. Place it where those two feelings meet to match your mood right now.'),
    h('p', { class: 'hint', style: { fontSize: '14px', marginTop: '-10px' } }, 'Activated means energized, alert, or wound up. Deactivated means calm, sluggish, or low-energy.'),
    moodGrid('q11_mood_now'),
  ]);

  step('moodbefore', 'Feeling', () => [
    Q('How do you think you were feeling before the performance?', 'Place the dot in the area that best describes it. The open circle shows where you are now.'),
    moodGrid('q12_mood_before', 'q11_mood_now', 'now'),
  ]);

  step('feelings', 'Feeling', () => [
    Q('Which feelings did the piece stir in you?', 'Tick all that apply.', { optional: true }),
    choice('q13_feelings', ['Joy', 'Calm', 'Sadness', 'Tension', 'Wonder', 'Confusion', 'Longing', 'Unease', 'Nothing in particular', 'Other'],
      { multi: true, variant: 'pills', other: 'Other', exclusive: ['Nothing in particular'] }),
    block(sub('Was there a moment or aspect that brought these feelings on most strongly?'),
      freeText('q13_moment', 'Describe it and what it felt like', 4)),
  ]);

  step('install', 'The installation', () => [
    Q('The installation', 'A few questions about your time with the installation.'),
    block(sub('Did you enjoy the installation?'), range('inst_enjoy', 'No', 'Yes', 'Did you enjoy the installation?')),
    block(sub('Did you feel the installation helped you understand the piece?'), range('inst_helped_understand', 'No', 'Yes', 'Did the installation help you understand the piece?')),
    block(sub('Tell us how you feel the installation impacted your experience of the performance.'),
      freeText('inst_impact', 'In your own words', 4)),
  ], { when: attended });

  step('practice', 'Your life in motion', () => [
    h('div', { class: 'eyebrow' }, 'Your life in motion'),
    Q('Do you have a regular practice that involves moving the body?'),
    choice('q14_practice', ['Yes', 'No'], { variant: 'big' }),
    reveal(() => A.q14_practice === 'Yes', () => h('div', { class: 'reveal-pad' },
      block(sub('Tick all that apply'),
        choice('q14_types', ['Dance experience', 'Theatre / physical theatre', 'Yoga / somatic practice', 'Martial arts', 'Sport / gym', 'Other'],
          { multi: true, variant: 'cols2', other: 'Other' })),
      reveal(() => (A.q14_types || []).includes('Dance experience'), () => h('div', null, block(
        h('div', { class: 'stack' },
          h('label', { class: 'field-label', for: 'dk' }, 'What kind of dance?'),
          textInput('q15_dance_kind', 'e.g. Bharatanatyam, contemporary, hip-hop', 'text', { id: 'dk' }),
          h('p', { class: 'field-label', style: { marginTop: '20px' } }, 'Did you receive professional training?'),
          choice('q15_professional_training', ['Yes', 'No'], { variant: 'pills' }))))),
      block(sub('Years of regular movement practice'),
        choice('q16_years', ['Less than 1 year', '1–3 years', '3–5 years', '5–10 years', '10+ years'], { variant: 'pills' })))),
  ]);

  step('you', 'About you', () => [
    Q('Help us to get to know you a little better'),
    segmented('q17_mode', ['Choose from options', 'In my own words']),
    reveal(() => A.q17_mode === 'In my own words', () => h('div', null,
      freeText('q17_free_text', 'e.g. age, gender, occupation, anything else you would like to share', 5))),
    reveal(() => A.q17_mode !== 'In my own words', () => h('div', null,
      sub('Which age group are you in?'),
      choice('age_group', ['Under 18', '18–24', '25–34', '35–55', '55–64', '65+'], { variant: 'pills' }),
      block(sub('How do you identify?'),
        choice('gender', ['Woman', 'Man', 'Non-binary', 'Prefer to self-describe', 'Prefer not to say'],
          { variant: 'pills', other: 'Prefer to self-describe', otherPlaceholder: 'How do you describe yourself?' })),
      block(sub('What is your line of work?'),
        textInput('occupation', 'Your line of work'),
        h('div', { class: 'free-voice' }, recorder('occupation_voice', 'Or record a voice note'))))),
  ]);

  step('habits', 'About you', () => [
    Q('How often do you view dance, performances or films?'),
    choice('q18_viewing_frequency', ['Rarely', 'Few times a year', 'Few times a month', 'Weekly', 'Daily'], { variant: 'pills' }),
    block(sub('When you watch or read, what do you usually enjoy more?'),
      choice('q19_preference', ['Clear stories / narrative', 'Abstract / open-ended work', 'A bit of both', 'Not sure'], { variant: 'cols2' })),
  ]);

  step('loved', 'About you', () => [
    Q('Is there a performance you loved in recent times that you watched?', 'Could you tell us a little bit about what it was about and why you liked it?', { optional: true }),
    freeText('recent_performance', 'What was it, and what stayed with you?', 5),
  ]);

  step('contact', 'Stay in touch', () => [
    Q('We would love to contact you and ask you more about your experience', 'Please enter a phone number or email if you are willing to be contacted.', { optional: true }),
    h('label', { class: 'field-label', for: 'c_email' }, 'Email'),
    textInput('contact_email', 'name@example.com', 'email', { id: 'c_email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'off', spellcheck: 'false', maxlength: 120, validate: checkEmail }),
    h('label', { class: 'field-label', for: 'c_phone', style: { marginTop: '18px' } }, 'Phone number'),
    textInput('contact_phone', '+91 98765 43210', 'tel', { id: 'c_phone', autocomplete: 'tel', inputmode: 'tel', maxlength: 24, validate: checkPhone }),
    h('p', { class: 'media-note', style: { marginTop: '12px' } }, 'Your answers are stored privately and only seen by the research team.'),
    h('p', { class: 'status', id: 'submitStatus', role: 'alert' }),
  ], { submit: true });

  step('thanks', '', () => h('div', { class: 'thanks' },
    h('h1', { tabindex: '-1' }, 'Thank you'),
    h('p', null, 'Thank you for lending your body and mind to this study!'),
    h('p', null, 'Know someone who’d enjoy it? Pass it on to help us understand how movement creates meaning in dance.'),
    h('button', { type: 'button', class: 'btn primary start', style: { marginTop: '14px' }, onclick: share }, 'Pass it on'),
    h('p', { class: 'fine' }, 'Want to know more? Reach out to us and find us at BLR Hubba.')
  ), { bare: true });

  async function share(e) {
    const url = location.href.split('#')[0];
    try {
      if (navigator.share) await navigator.share({ title: 'Be our audience eyes', text: 'Share your view of the performance', url });
      else { await navigator.clipboard.writeText(url); e.currentTarget.lastChild.textContent = 'Link copied'; }
    } catch (err) { /* cancelled */ }
  }

  /* ---------------- navigation ---------------- */
  const stepsEl = $('#steps');
  STEPS.forEach(st => stepsEl.append(st.el));
  const nextBtn = $('#nextBtn'), backBtn = $('#backBtn'), nav = $('#nav'), top = $('#top');

  const visibleSteps = () => STEPS.filter(st => !st.when || st.when());
  const stepById = id => STEPS.find(st => st.id === id);

  function stepHasAnswer(id) {
    return fields.some(f => f.step === id && (f.file ? !!FILES[f.key] : !empty(A[f.key])) && f.key !== 'q17_mode');
  }

  function updateNav() {
    const st = stepById(current);
    const vis = visibleSteps();
    const i = vis.findIndex(x => x.id === current);
    const isEdge = current === 'welcome' || current === 'thanks';
    nav.classList.toggle('hidden', isEdge);
    top.classList.toggle('hidden', isEdge);
    backBtn.hidden = i <= 1;
    if (!nextBtn.disabled) nextBtn.textContent = st && st.submit ? 'Submit' : stepHasAnswer(current) ? 'Continue' : 'Skip';
    const p = clamp(i / (vis.length - 1), 0, 1);
    document.documentElement.style.setProperty('--p', p.toFixed(3));
    $('#progress i').style.width = (p * 100).toFixed(1) + '%';
    $('#progress').setAttribute('aria-valuenow', Math.round(p * 100));
    $('#sectionLabel').textContent = st ? st.section : '';
    $('#counter').textContent = i > 0 && !isEdge ? `${String(i).padStart(2, '0')} / ${String(vis.length - 2).padStart(2, '0')}` : '';
  }

  function go(id, dir = 1) {
    stoppers.forEach(fn => fn());
    const from = stepById(current), to = stepById(id);
    if (!to) return;
    if (from) from.el.classList.remove('active', 'from-back');
    to.el.classList.toggle('from-back', dir < 0);
    to.el.classList.add('active');
    current = id;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const head = to.el.querySelector('h2.q, h1[tabindex]');
    if (head) head.focus({ preventScroll: true });
    if (id !== 'thanks') save();
    updateNav();
  }

  /** Checks the typed-in fields on the current step. Shows every problem and focuses the first one. */
  function stepIsValid(id) {
    let first = null;
    for (const c of checks) {
      if (c.step !== id) continue;
      const msg = c.conds.every(f => f()) ? c.run() : '';
      c.show(msg);
      if (msg && !first) first = c;
    }
    if (first) {
      first.el.focus();
      first.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      first.el.classList.remove('shake'); void first.el.offsetWidth; first.el.classList.add('shake');
    }
    return !first;
  }

  function next() {
    const st = stepById(current);
    if (!stepIsValid(current)) return;
    if (st && st.submit) return submit();
    const vis = visibleSteps();
    const i = vis.findIndex(x => x.id === current);
    if (vis[i + 1]) go(vis[i + 1].id, 1);
  }
  function back() {
    const vis = visibleSteps();
    const i = vis.findIndex(x => x.id === current);
    if (i > 0) go(vis[i - 1].id, -1);
  }
  nextBtn.addEventListener('click', next);
  backBtn.addEventListener('click', back);
  // The phone's back gesture steps back through the survey instead of leaving the page.
  window.addEventListener('popstate', () => {
    if (current === 'welcome') return;
    if (current !== 'thanks') back();
    history.pushState({ survey: 1 }, '');
  });

  /* ---------------- submit ---------------- */
  function buildPayload() {
    const vis = new Set(visibleSteps().map(st => st.id));
    const responses = {
      response_id: meta.id,
      submitted_at: new Date().toISOString(),
      duration_seconds: Math.round((Date.now() - meta.started) / 1000),
    };
    const files = [];
    for (const f of fields) {
      const on = vis.has(f.step) && f.conds.every(c => c());
      if (f.file) {
        responses[f.key] = '';
        const file = FILES[f.key];
        if (on && file) files.push({ field: f.key, name: file.name, mimeType: file.mime, data: file.data });
        continue;
      }
      for (const [col, val] of f.cols()) responses[col] = on ? val : '';
    }
    return { responses, files, hp: $('#hp').value };
  }

  async function send(payload) {
    const body = JSON.stringify(payload);
    const opts = { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body };
    let res;
    try {
      res = await fetch(ENDPOINT, opts);
    } catch (err) {
      // Some browsers block reading the reply; send blind. The server ignores duplicate response_ids.
      await fetch(ENDPOINT, Object.assign({ mode: 'no-cors' }, opts));
      return;
    }
    const data = await res.json().catch(() => ({ ok: res.ok }));
    if (!data.ok) throw new Error(data.error || 'The server did not accept the response.');
  }

  async function submit() {
    const status = $('#submitStatus');
    status.textContent = '';
    nextBtn.disabled = true;
    nextBtn.replaceChildren(h('span', { class: 'spinner' }), 'Sending…');
    try {
      const payload = buildPayload();
      if (!ENDPOINT) {
        window.lastSurveyPayload = payload;
        console.info('[demo mode] No endpoint set in config.js. This is what would be sent (window.lastSurveyPayload):', payload);
        await sleep(900);
      } else {
        await send(payload);
      }
      localStorage.removeItem(STORE);
      go('thanks');
    } catch (err) {
      console.error(err);
      status.textContent = 'We couldn’t send your answers. Please check your connection and tap Submit again.';
    } finally {
      nextBtn.disabled = false;
      updateNav();
    }
  }

  /* ---------------- start ---------------- */
  if (!ENDPOINT) document.body.append(h('div', { class: 'demo-banner' }, 'Demo mode: answers are not saved'));
  const resumeAt = load();
  watchers.forEach(fn => fn());
  history.replaceState({ base: 1 }, '');
  history.pushState({ survey: 1 }, '');
  const resume = resumeAt && resumeAt !== 'thanks' && stepById(resumeAt) && visibleSteps().some(x => x.id === resumeAt) ? resumeAt : 'welcome';
  current = '';
  go(resume, 1);
})();
