// كل الأصوات مولّدة بـ Web Audio — بدون ملفات خارجية.
(function () {
  'use strict';
  let ac, out, noise;

  function init() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ac = new AC();
      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -14; comp.ratio.value = 6;
      out = ac.createGain(); out.gain.value = 0.8;
      out.connect(comp); comp.connect(ac.destination);
      noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ac.state !== 'running') ac.resume();
  }

  function env(gain, t, peak, dur) {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }

  function hiss(t, dur, type, freq, peak, q = 1, endFreq) {
    const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    src.buffer = noise;
    f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    if (endFreq) f.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    env(g, t, peak, dur);
    src.connect(f); f.connect(g); g.connect(out);
    src.start(t, Math.random() * 0.5, dur + 0.02);
  }

  function tone(t, dur, type, freq, peak, endFreq) {
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    env(g, t, peak, dur);
    o.connect(g); g.connect(out);
    o.start(t); o.stop(t + dur + 0.02);
  }

  const play = fn => (...a) => { if (ac) fn(ac.currentTime, ...a); };
  const vary = (v, p) => v * (1 + (Math.random() - 0.5) * p);

  window.Sound = {
    init,
    shot: play((t, heat) => {
      hiss(t, 0.035, 'highpass', vary(3200, 0.3), 0.55);                   // فرقعة
      hiss(t, vary(0.16, 0.3), 'lowpass', vary(2400, 0.35), 0.8, 0.7, 250); // جسم الطلقة
      tone(t, 0.11, 'triangle', vary(150, 0.2), 0.7, 45);                  // الارتداد
      hiss(t + 0.045, 0.02, 'bandpass', vary(4500, 0.2), 0.12, 8);         // ترباس معدني
      if (heat > 55) tone(t + 0.03, 0.18, 'sine', vary(2100 + heat * 14, 0.08), (heat - 55) / 500); // رنين السبطانة الساخنة
    }),
    tink: play((t, heat) => {                                              // تمدد المعدن أثناء التبريد
      tone(t, 0.07, 'sine', vary(2600 + heat * 12, 0.25), 0.07);
      hiss(t, 0.015, 'bandpass', 6000, 0.06, 12);
    }),
    overheat: play(t => {
      hiss(t, 1.6, 'highpass', 5000, 0.28, 1, 1800);
      [0, 0.18, 0.36].forEach(d => tone(t + d, 0.12, 'square', 920, 0.18, 880));
    }),
    reload: play(t => {
      const clack = (at, f, v) => { hiss(at, 0.05, 'bandpass', f, v, 4); tone(at, 0.05, 'square', f / 9, v * 0.25, f / 18); };
      clack(t + 0.05, 1800, 0.55);                       // إخراج المخزن
      hiss(t + 0.2, 0.2, 'bandpass', 900, 0.12, 2, 400);
      clack(t + 0.82, 1100, 0.8);                        // تركيب المخزن
      clack(t + 1.3, 2600, 0.55); clack(t + 1.42, 1900, 0.7); // سحب الترباس
    }),
    empty: play(t => hiss(t, 0.03, 'bandpass', 3000, 0.3, 6)),
    hit: play((t, precise) => {
      tone(t + 0.03, 0.05, 'square', precise ? 2300 : 1600, 0.2);
      hiss(t + 0.03, 0.04, 'bandpass', 3500, 0.25, 5);
    }),
    kill: play(t => { tone(t, 0.12, 'triangle', 700, 0.35); tone(t + 0.11, 0.22, 'triangle', 1050, 0.35); }),
    hurt: play(t => { tone(t, 0.25, 'sine', 110, 0.9, 40); hiss(t, 0.12, 'lowpass', 700, 0.5); }),
    beep: play((t, f) => tone(t, 0.15, 'sine', f || 700, 0.3)),
    vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} }
  };
})();
