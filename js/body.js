// التعرف على اللاعبين: MediaPipe Pose يحدد الأشخاص، وبصمة مظهر (من ملابسه كما هي) تحدد من هو، وتتبع بين الإطارات.
// إذا تعذر تحميل النموذج لا تُحتسب أي إصابة على شخص حقيقي.
(function () {
  'use strict';
  const BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  const DEFAULTS = {
    bundle: [BASE + '/vision_bundle.mjs', 'https://unpkg.com/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs'],
    wasm: [BASE + '/wasm', 'https://unpkg.com/@mediapipe/tasks-vision@0.10.14/wasm'],
    // النموذج الأدق مع GPU، والخفيف للأجهزة الأضعف
    model: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
    liteModel: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task'
  };
  const MATCH = 0.70, KEEP = 0.64, MARGIN = 0.05, VIEWS = 4;
  const cfg = () => Object.assign({}, DEFAULTS, window.CONFIG.body || {});
  const frameCanvas = document.createElement('canvas');
  let status = 'loading', landmarker = null, loading = null, snap = null, nextRun = 0, lastTs = 0, errors = 0, tries = 0;

  async function build() {
    const c = cfg();
    const again = tries++ ? '?retry=' + tries : '';   // المتصفح يتذكر فشل import لنفس العنوان
    for (let i = 0; i < c.bundle.length; i++) {
      try {
        const lib = await import(c.bundle[i] + again);
        const files = await lib.FilesetResolver.forVisionTasks(c.wasm[i] || c.wasm[0]);
        const make = (modelAssetPath, delegate) => lib.PoseLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath, delegate },
          runningMode: 'VIDEO', numPoses: 4,
          minPoseDetectionConfidence: 0.55, minPosePresenceConfidence: 0.55, minTrackingConfidence: 0.5
        });
        return await make(c.model, 'GPU').catch(() => make(c.liteModel, 'GPU')).catch(() => make(c.liteModel, 'CPU'));
      } catch (e) { console.warn('pose load failed', e); }
    }
    throw new Error('load');
  }

  // لا يحجب التدريب: يُحمَّل في الخلفية، وبعد 30 ثانية ننتقل للوضع الاحتياطي
  function load() {
    if (landmarker || loading) return;
    status = 'loading'; errors = 0;
    const slow = setTimeout(() => { if (!landmarker) status = 'fallback'; }, 30000);
    loading = build()
      .then(l => { landmarker = l; status = 'ready'; })
      .catch(() => status = 'fallback')
      .finally(() => { clearTimeout(slow); loading = null; });
  }

  /* ─── هندسة الجسم بإحداثيات صورة الألوان ─── */
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function toBody(marks, W, H) {
    const p = marks.map(m => ({ x: m.x * W, y: m.y * H, ok: (m.visibility === undefined ? 1 : m.visibility) > 0.5 }));
    const sl = p[11], sr = p[12];
    if (!sl.ok || !sr.ok) return null;
    const sh = mid(sl, sr), width = dist(sl, sr);
    let hl = p[23], hr = p[24];
    if (!hl.ok || !hr.ok) {                       // الوركان خارج الإطار: نقدّرهما
      const drop = Math.max(width, H * 0.04) * 1.35;
      hl = { x: sl.x, y: sl.y + drop }; hr = { x: sr.x, y: sr.y + drop };
    }
    const len = dist(sh, mid(hl, hr)), scale = Math.max(width, len * 0.7);
    if (len < H * 0.05) return null;              // أصغر من أن يُعتمد عليه
    const c = mid(sh, mid(hl, hr));
    const widen = q => ({ x: c.x + (q.x - c.x) * 1.12, y: c.y + (q.y - c.y) * 1.04 });
    const torso = [sl, sr, hr, hl].map(widen);
    const head = p[0].ok ? p[0] : { x: sh.x, y: sh.y - scale * 0.5 };
    const limbs = [[11, 13, .17], [13, 15, .14], [12, 14, .17], [14, 16, .14], [23, 25, .22], [25, 27, .18], [24, 26, .22], [26, 28, .18]]
      .filter(([a, b]) => p[a].ok && p[b].ok).map(([a, b, r]) => [p[a], p[b], r * scale]);
    const thighs = [[23, 25], [24, 26]].filter(([a, b]) => p[a].ok && p[b].ok).map(([a, b]) => [p[a], p[b], 0.13 * scale]);
    return { torso, center: c, head: { x: head.x, y: head.y, r: scale * 0.4 }, limbs, thighs, scale, len };
  }

  function inPoly(poly, x, y) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }
  function nearSegment(x, y, a, b, r) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - a.x - dx * t, y - a.y - dy * t) <= r;
  }
  const contains = (b, x, y) => inPoly(b.torso, x, y) || Math.hypot(x - b.head.x, y - b.head.y) <= b.head.r ||
    b.limbs.some(([a, c, r]) => nearSegment(x, y, a, c, r));

  function torsoPixels(b, W, H, visit) {
    const xs = b.torso.map(q => q.x), ys = b.torso.map(q => q.y);
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(H - 1, Math.max(...ys)); y++)
      for (let x = Math.max(0, Math.floor(Math.min(...xs))); x <= Math.min(W - 1, Math.max(...xs)); x++)
        if (inPoly(b.torso, x, y)) visit(y * W + x);
  }

  /* ─── بصمة المظهر: توزيع ألوان الملابس كما هي (يشمل الأسود والأبيض والرمادي) ───
     28 خانة: 12 صبغة × (غامق/فاتح) + 4 درجات رمادي، بتوزيع ناعم حتى لا يقلبها تغير بسيط في الإضاءة */
  function addPixel(hist, r, g, b) {
    const [h, s, v] = Vision.hsv(r, g, b);
    const chroma = v < 0.12 ? 0 : Math.max(0, Math.min(1, (s - 0.15) / 0.2));
    if (chroma > 0) {
      const hp = (h / 30) % 12, h0 = hp | 0, hf = hp - h0;
      const light = Math.max(0, Math.min(1, (v - 0.3) / 0.4));
      for (const [hb, hw] of [[h0, 1 - hf], [(h0 + 1) % 12, hf]]) {
        hist[hb] += chroma * hw * (1 - light);
        hist[12 + hb] += chroma * hw * light;
      }
    }
    if (chroma < 1) {
      const gp = Math.min(2.999, v * 3), g0 = gp | 0, gf = gp - g0;
      hist[24 + g0] += (1 - chroma) * (1 - gf);
      hist[25 + g0] += (1 - chroma) * gf;
    }
  }
  const normalize = (hist, n) => hist.map(x => Math.round(x / n * 1000));

  function signature(b, img) {
    const { width: W, height: H, data } = img;
    const add = (hist, i) => addPixel(hist, data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    // داخل الجذع قليلاً لتجنب الخلفية عند الحواف
    const inner = b.torso.map(q => ({ x: b.center.x + (q.x - b.center.x) * 0.82, y: b.center.y + (q.y - b.center.y) * 0.9 }));
    const t = new Array(28).fill(0), l = new Array(28).fill(0);
    let nt = 0, nl = 0;
    torsoPixels({ torso: inner }, W, H, i => { add(t, i); nt++; });
    if (nt < 60) return null;
    for (const [a, c, r] of b.thighs) {
      for (let y = Math.max(0, Math.floor(Math.min(a.y, c.y))); y <= Math.min(H - 1, Math.max(a.y, c.y)); y++)
        for (let x = Math.max(0, Math.floor(Math.min(a.x, c.x) - r)); x <= Math.min(W - 1, Math.max(a.x, c.x) + r); x++)
          if (nearSegment(x, y, a, c, r)) { add(l, y * W + x); nl++; }
    }
    return { t: normalize(t, nt), l: nl >= 40 ? normalize(l, nl) : null };
  }

  // معامل Bhattacharyya: 1 = متطابق
  const overlap = (a, b) => a.reduce((sum, x, i) => sum + Math.sqrt(x * b[i]), 0) / 1000;
  const similarity = (a, b) => a.l && b.l ? overlap(a.t, b.t) * 0.65 + overlap(a.l, b.l) * 0.35 : overlap(a.t, b.t);
  const bestView = (sig, views) => Math.max(0, ...views.map(v => similarity(sig, v)));

  /* ─── التتبع: نربط الأشخاص بين الإطارات ونراكم الثقة بالهوية ─── */
  let targets = [], tracks = [];
  function setTargets(list) { targets = list; }

  function recognise(s) {
    const now = s.t, free = tracks.filter(k => now - k.seen < 800 && k.zoom === s.zoom), pairs = [];
    s.bodies.forEach(body => free.forEach(k => {
      const d = dist(body.center, k.center) / Math.max(body.scale, k.scale), ratio = body.scale / k.scale;
      if (d < 1.3 && ratio > 0.6 && ratio < 1.65) pairs.push({ d, body, k });
    }));
    pairs.sort((a, b) => a.d - b.d);
    const used = new Set();
    for (const p of pairs) if (!p.body.track && !used.has(p.k)) { p.body.track = p.k; used.add(p.k); }

    for (const body of s.bodies) {
      const k = body.track || (body.track = { scores: {}, id: null, box: null });
      Object.assign(k, { center: body.center, scale: body.scale, seen: now, zoom: s.zoom });
      const sig = signature(body, s.img);
      body.raw = {};
      for (const c of targets) {
        const score = sig ? bestView(sig, c.views) : 0;
        body.raw[c.id] = score;
        k.scores[c.id] = k.scores[c.id] === undefined ? score : k.scores[c.id] * 0.55 + score * 0.45;
      }
    }

    // هوية واحدة لكل شخص وشخص واحد لكل هوية
    const options = [];
    for (const body of s.bodies) {
      const k = body.track;
      for (const c of targets) {
        const kept = k.id === c.id;
        const rival = Math.max(0, ...targets.filter(o => o.id !== c.id).map(o => k.scores[o.id] || 0));
        const score = k.scores[c.id];
        const solid = score >= (kept ? KEEP : MATCH) && score - rival >= (kept ? 0 : MARGIN) && body.raw[c.id] >= KEEP - 0.04;
        // لا نفقد الهوية بسبب لحظة التفاف أو اهتزاز ما دام التتبع متصلاً
        const held = !solid && kept && now - k.confirmed < 600 && body.raw[c.id] >= 0.55 && score >= rival;
        if (solid || held) options.push({ rank: score + (kept ? 0.03 : 0), body, id: c.id, solid });
      }
    }
    options.sort((a, b) => b.rank - a.rank);
    const taken = new Set();
    for (const o of options) if (!o.body.id && !taken.has(o.id)) { o.body.id = o.id; taken.add(o.id); if (o.solid) o.body.track.confirmed = now; }
    s.bodies.forEach(b => b.track.id = b.id || null);
    tracks = s.bodies.map(b => b.track).concat(free.filter(k => !used.has(k)));
  }

  /* ─── الكشف ─── */
  function detect(zoom) {
    if (!landmarker || status !== 'ready') return null;
    const started = performance.now();
    const img = Vision.grab(zoom);
    if (!img || !Vision.crop(frameCanvas, 768, zoom)) return null;
    try {
      lastTs = Math.max(lastTs + 1, Math.round(started));
      const found = landmarker.detectForVideo(frameCanvas, lastTs).landmarks || [];
      snap = { img, zoom, t: performance.now(), bodies: found.map(m => toBody(m, img.width, img.height)).filter(Boolean) };
      recognise(snap);
      errors = 0;
    } catch (e) {
      if (++errors >= 3) status = 'fallback';
      snap = null;
    }
    nextRun = performance.now() + Math.max(60, (performance.now() - started) * 1.5);  // يتكيف مع سرعة الهاتف
    return snap;
  }
  function update(zoom, minGap = 0) {
    if (performance.now() >= nextRun + minGap) detect(zoom);
  }
  const current = (zoom, maxAge) => snap && snap.zoom === zoom && performance.now() - snap.t <= maxAge ? snap : detect(zoom);
  const bodyAt = (s, x, y) => s.bodies.filter(b => contains(b, x, y)).sort((a, b) => b.len - a.len)[0];

  /* ─── الواجهة المستخدمة في اللعبة ─── */
  // (nx, ny) موضع الطلقة. يعيد صاحب الجسم تحت العلامة إن تم التعرف عليه
  function shoot(nx, ny, zoom) {
    if (status !== 'ready' || !targets.length) return null;
    const s = current(zoom, 120);
    if (!s) return null;
    const x = nx * s.img.width, y = ny * s.img.height;
    const body = bodyAt(s, x, y);
    if (!body || !body.id) return null;
    return { id: body.id, precise: Math.hypot(x - body.center.x, y - body.center.y) <= body.scale * 0.28 };
  }

  // صناديق اللاعبين المعروفين بحركة ملساء
  function track(zoom) {
    if (!snap || snap.zoom !== zoom || performance.now() - snap.t > 500) return [];
    const { width: W, height: H } = snap.img;
    return snap.bodies.filter(b => b.id && targets.some(c => c.id === b.id)).map(b => {
      const pts = b.torso.concat([{ x: b.head.x, y: b.head.y - b.head.r }]);
      const xs = pts.map(q => q.x), ys = pts.map(q => q.y);
      const to = { x: Math.min(...xs) / W, y: Math.min(...ys) / H };
      to.w = Math.max(...xs) / W - to.x; to.h = Math.max(...ys) / H - to.y;
      const box = b.track.box || (b.track.box = Object.assign({}, to));
      const ease = Math.min(0.85, 0.35 + Math.hypot(to.x - box.x, to.y - box.y) * 8);
      for (const key in to) box[key] += (to[key] - box[key]) * ease;
      return Object.assign({ id: b.id }, box);
    });
  }

  // هياكل الأجسام المكتشفة (نِسَب من الشاشة) لإرشاد اللاعب أثناء القفل
  function outlines(zoom) {
    if (status !== 'ready' || !snap || snap.zoom !== zoom || performance.now() - snap.t > 800) return [];
    const { width: W, height: H } = snap.img;
    return snap.bodies.map(b => ({
      torso: b.torso.map(q => ({ x: q.x / W, y: q.y / H })),
      head: { x: b.head.x / W, y: b.head.y / H, r: b.head.r / H },
      aimed: contains(b, W / 2, H / 2)
    }));
  }

  // قفل الشخص الموجود في منتصف الشاشة: متوسط عدة لقطات، مهما كان لون ملابسه
  async function lock(zoom) {
    if (status === 'loading') return { error: 'كشف الجسم ما زال يُحمَّل… انتظر لحظات' };
    if (status !== 'ready') return { error: 'تعذر تحميل كشف الجسم. تحقق من الإنترنت واضغط شارة BODY' };
    const samples = [];
    for (let i = 0; i < 6; i++) {
      const s = detect(zoom);
      const body = s && bodyAt(s, s.img.width / 2, s.img.height / 2);
      const sig = body && signature(body, s.img);
      if (sig) samples.push(sig);
      await new Promise(r => setTimeout(r, 110));
    }
    if (samples.length < 3) return { error: 'أبقِ العلامة على شخص، وأظهر كتفيه وجذعه، واقترب إن كان بعيداً' };
    const mean = key => {
      const have = samples.filter(x => x[key]);
      return have.length * 2 >= samples.length ? have[0][key].map((_, j) => Math.round(have.reduce((n, x) => n + x[key][j], 0) / have.length)) : null;
    };
    return { sig: { t: mean('t'), l: mean('l') } };
  }

  window.Body = { load, update, setTargets, shoot, track, outlines, lock, similarity, VIEWS, get status() { return status; } };
})();
