// الكاميرا الخلفية + قراءة الإطارات عبر canvas + اتجاه الجهاز (البوصلة)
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

  // يرسم الجزء الظاهر على الشاشة فقط (cover + zoom) بعرض W
  function crop(target, W, zoom) {
    const v = video();
    if (!v.videoWidth) return null;
    const vw = innerWidth, vh = innerHeight, H = Math.max(60, Math.round(W * vh / vw));
    if (target.width !== W || target.height !== H) { target.width = W; target.height = H; }
    const k = Math.max(vw / v.videoWidth, vh / v.videoHeight) * zoom;
    const sw = vw / k, sh = vh / k;
    const c = target === canvas ? ctx : target.getContext('2d');
    c.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, W, H);
    return c;
  }

  function grab(zoom) {
    const now = performance.now();
    if (frame && now - frameAt < 60 && zoom === frameZoom) return frame;
    if (!crop(canvas, 480, zoom)) return null;
    frame = ctx.getImageData(0, 0, canvas.width, canvas.height); frameAt = now; frameZoom = zoom;
    return frame;
  }

  function hsv(r, g, b) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, max ? d / max : 0, max / 255];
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

  window.Vision = { start, stop, live, crop, grab, hsv, sensor, startSensors };
})();
