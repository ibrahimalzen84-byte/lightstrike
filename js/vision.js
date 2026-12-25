// الكاميرا الخلفية + تتبع الألوان عبر canvas + اتجاه الجهاز (البوصلة)
(function () {
  'use strict';
  const video = () => document.getElementById('cam');
  let stream = null, pending = null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let frame = null, frameAt = 0, frameZoom = 1;

  function explain(e) {
    if (!window.isSecureContext) return 'الكاميرا تحتاج رابط HTTPS. ارفع اللعبة على استضافة آمنة (Netlify أو GitHub Pages) ولا تفتح الملف مباشرة.';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return 'هذا المتصفح لا يدعم الكاميرا. إذا فتحت الرابط من داخل تطبيق (واتساب/إنستغرام) فافتحه في Chrome أو Safari.';
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'رُفض إذن الكاميرا. افتح إعدادات الموقع (أيقونة القفل بجانب الرابط) واسمح بالكاميرا ثم أعد المحاولة.';
    if (n === 'NotReadableError') return 'الكاميرا مشغولة بتطبيق آخر. أغلقه ثم أعد المحاولة.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'لم يتم العثور على كاميرا خلفية في هذا الجهاز.';
    if (n === 'FrontOnly') return 'المتاح هو الكاميرا الأمامية فقط، واللعبة تعمل بالخلفية حصراً.';
    return 'تعذر تشغيل الكاميرا: ' + (e && (e.message || e.name) || 'خطأ غير معروف');
  }

  const live = () => stream && stream.getVideoTracks().some(t => t.readyState === 'live');

  async function open() {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error(explain());
    const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: Object.assign({ facingMode: { exact: 'environment' } }, size) });
      } catch (e) {
        if (e.name === 'NotAllowedError' || e.name === 'SecurityError') throw e;
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: Object.assign({ facingMode: 'environment' }, size) });
      }
      const facing = stream.getVideoTracks()[0].getSettings().facingMode;
      if (facing === 'user') { stop(); throw { name: 'FrontOnly' }; }
      const v = video();
      v.srcObject = stream;
      await v.play().catch(() => {});
    } catch (e) { throw new Error(explain(e)); }
  }

  function start() {
    if (live()) { video().play().catch(() => {}); return Promise.resolve(); }
    pending = pending || open().finally(() => pending = null);
    return pending;
  }

  function stop() {
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; frame = null;
  }

  // يلتقط الجزء الظاهر على الشاشة فقط (cover + zoom) إلى canvas صغير
  function grab(zoom) {
    const v = video();
    if (!v.videoWidth) return null;
    const now = performance.now();
    if (frame && now - frameAt < 60 && zoom === frameZoom) return frame;
    const vw = innerWidth, vh = innerHeight;
    const W = 240, H = Math.max(60, Math.round(W * vh / vw));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const k = Math.max(vw / v.videoWidth, vh / v.videoHeight) * zoom;
    const sw = vw / k, sh = vh / k;
    ctx.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, W, H);
    frame = ctx.getImageData(0, 0, W, H); frameAt = now; frameZoom = zoom;
    return frame;
  }

  function hsv(r, g, b) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, max ? d / max : 0, max / 255];
  }
  const hueDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  // عينة اللون من مركز الشاشة: الوسط الدائري للبكسلات المشبعة
  function sample(zoom) {
    const img = grab(zoom);
    if (!img) return { error: 'الكاميرا غير جاهزة' };
    const { width: W, height: H, data } = img;
    const r = Math.round(H * 0.07);
    let x = 0, y = 0, s = 0, v = 0, n = 0, total = 0;
    for (let j = (H >> 1) - r; j <= (H >> 1) + r; j++)
      for (let i = (W >> 1) - r; i <= (W >> 1) + r; i++) {
        const p = (j * W + i) * 4, c = hsv(data[p], data[p + 1], data[p + 2]);
        total++;
        if (c[1] < 0.35 || c[2] < 0.18) continue;
        x += Math.cos(c[0] * Math.PI / 180); y += Math.sin(c[0] * Math.PI / 180);
        s += c[1]; v += c[2]; n++;
      }
    if (n < total * 0.5) return { error: 'اللون باهت أو مظلم. وجّه العلامة على قماش/ورق بلون فاقع وإضاءة أفضل' };
    if (Math.hypot(x, y) / n < 0.85) return { error: 'ألوان مختلطة. املأ العلامة بلون واحد' };
    return { h: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360, s: s / n, v: v / n };
  }

  // خريطة تصنيف: كل بكسل يُنسب لأقرب لون مرشح (أو -1)
  function classify(img, cands) {
    const { width: W, height: H, data } = img;
    const map = new Int8Array(W * H).fill(-1);
    for (let i = 0; i < W * H; i++) {
      const c = hsv(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      if (c[1] < 0.35 || c[2] < 0.15) continue;
      let best = -1, bd = 99;
      for (let k = 0; k < cands.length; k++) {
        const g = cands[k].sig, d = hueDiff(c[0], g.h);
        if (d < bd && d <= 16 && c[1] >= Math.max(0.35, g.s * 0.6) && c[2] >= Math.max(0.15, g.v * 0.4)) { bd = d; best = k; }
      }
      map[i] = best;
    }
    return map;
  }

  function flood(map, W, H, start, seen) {
    const k = map[start], stack = [start];
    let n = 0, sx = 0, sy = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop(), x = p % W, y = (p / W) | 0;
      n++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W])
        if (q >= 0 && q < W * H && !seen[q] && map[q] === k) { seen[q] = 1; stack.push(q); }
    }
    return { k, n, cx: sx / n, cy: sy / n, x0, y0, x1, y1 };
  }

  // (nx, ny) موضع الطلقة كنسبة من الشاشة. cands: [{id, sig}]
  function shoot(nx, ny, zoom, cands) {
    const img = cands.length && grab(zoom);
    if (!img) return null;
    const { width: W, height: H } = img;
    const map = classify(img, cands);
    const x = Math.round(nx * W), y = Math.round(ny * H), r = 3;
    const count = new Array(cands.length).fill(0), first = [];
    let total = 0;
    for (let j = y - r; j <= y + r; j++)
      for (let i = x - r; i <= x + r; i++) {
        if (i < 0 || j < 0 || i >= W || j >= H) continue;
        total++;
        const k = map[j * W + i];
        if (k >= 0) { count[k]++; if (first[k] === undefined) first[k] = j * W + i; }
      }
    const k = count.indexOf(Math.max(...count));
    if (!total || count[k] < total * 0.25) return null;
    const blob = flood(map, W, H, first[k], new Uint8Array(W * H));
    if (blob.n < 18) return null;
    const radius = Math.min(blob.x1 - blob.x0 + 1, blob.y1 - blob.y0 + 1);
    const precise = Math.hypot(x - blob.cx, y - blob.cy) <= Math.max(2.5, radius * 0.2);
    return { id: cands[k].id, precise };
  }

  // أكبر كتلة لكل مرشح، بإحداثيات نسبية، لرسم أقواس التتبع
  function track(zoom, cands) {
    const img = cands.length && grab(zoom);
    if (!img) return [];
    const { width: W, height: H } = img;
    const map = classify(img, cands), seen = new Uint8Array(W * H), best = [];
    for (let i = 0; i < W * H; i++) {
      if (map[i] < 0 || seen[i]) continue;
      const b = flood(map, W, H, i, seen);
      if (b.n >= 40 && (!best[b.k] || b.n > best[b.k].n)) best[b.k] = b;
    }
    return best.filter(Boolean).map(b => ({ id: cands[b.k].id, x: b.x0 / W, y: b.y0 / H, w: (b.x1 - b.x0 + 1) / W, h: (b.y1 - b.y0 + 1) / H }));
  }

  /* ─── الاتجاه: أين تشير الكاميرا الخلفية ─── */
  const sensor = { ok: false, heading: 0, pitch: 0, absolute: false };
  let iosOffset = null, gotAbsolute = false, listening = false;

  function onOrient(e) {
    if (e.alpha === null || e.beta === null) return;
    if (e.type === 'deviceorientationabsolute') gotAbsolute = true;
    else if (gotAbsolute) return;
    if (typeof e.webkitCompassHeading === 'number' && Math.abs(e.beta) < 50 && Math.abs(e.gamma) < 50)
      iosOffset = 360 - e.webkitCompassHeading - e.alpha;
    const d = Math.PI / 180, a = e.alpha * d, b = e.beta * d, g = e.gamma * d;
    const x = -(Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g));
    const y = -(Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.sin(b) * Math.cos(g));
    const z = -(Math.cos(b) * Math.cos(g));
    let h = Math.atan2(x, y) / d;
    sensor.absolute = gotAbsolute || e.absolute === true || iosOffset !== null;
    if (iosOffset !== null) h -= iosOffset;
    sensor.heading = (h + 720) % 360;
    sensor.pitch = Math.asin(Math.max(-1, Math.min(1, z))) / d;
    sensor.ok = true;
  }

  // يجب استدعاؤها من داخل ضغطة المستخدم (شرط iOS)
  function startSensors() {
    if (listening || !window.DeviceOrientationEvent) return;
    const listen = () => {
      listening = true;
      addEventListener('deviceorientationabsolute', onOrient);
      addEventListener('deviceorientation', onOrient);
    };
    if (typeof DeviceOrientationEvent.requestPermission === 'function')
      DeviceOrientationEvent.requestPermission().then(r => r === 'granted' && listen()).catch(() => {});
    else listen();
  }

  window.Vision = { start, stop, live, sample, shoot, track, hueDiff, sensor, startSensors };
})();
