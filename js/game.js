// شاشة اللعب: السلاح والحرارة والـ HUD، وأطوار التدريب / المسح / القتال
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const MAG = 30, RELOAD = 1600, RPM_GAP = 100, HFOV = 65;
  const { COLORS, MAX_HP } = Room;

  let mode = null;               // 'training' | 'scan' | 'match'
  let state = null, myId = '', send = () => {};
  let raf = 0, last = 0;
  const gun = { ammo: MAG, heat: 0, hot: false, reloadUntil: 0, nextShot: 0, firing: false, aim: false, kick: 0, spread: 0, tink: 0 };
  let seenEvent = 0, countdownEnd = 0, lastBeep = 0, dmgDirs = [];
  // التدريب
  let targets = [], tHp = MAX_HP, tKills = 0, enemyFire = 0, realViews = [];
  let scanPick = null, mySigs = {}, rescan = false, locking = false;

  const zoom = () => gun.aim ? 1.6 : 1;

  /* ───── عناصر HUD ───── */
  function feed(text, color) {
    const d = document.createElement('div');
    d.textContent = text;
    if (color) d.style.borderColor = color;
    $('feed').appendChild(d);
    while ($('feed').children.length > 4) $('feed').firstChild.remove();
    setTimeout(() => d.remove(), 4500);
  }
  function flash(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
  function banner(text, ms) {
    $('banner').textContent = text;
    clearTimeout(banner.t);
    if (ms) banner.t = setTimeout(() => $('banner').textContent = '', ms);
  }
  function hitmarker(precise, kill) {
    const h = $('hitmarker');
    h.classList.toggle('precise', !!precise || !!kill);
    flash(h, 'show');
    Sound.hit(precise);
    Sound.vibrate(kill ? [30, 40, 80] : 25);
  }
  function hurt(bearing) {
    flash($('blood'), 'show');
    Sound.hurt();
    Sound.vibrate(90);
    if (bearing >= 0 && Vision.sensor.ok && Vision.sensor.absolute) dmgDirs.push({ bearing, until: performance.now() + 1800 });
  }

  /* ───── السلاح ───── */
  const busy = now => rescan || now < gun.reloadUntil || gun.hot || (mode === 'match' && (now < countdownEnd || !me() || !me().alive));
  const me = () => state && state.players[myId];

  function reload() {
    const now = performance.now();
    if (mode === 'scan' || gun.reloadUntil > now || gun.ammo === MAG) return;
    gun.reloadUntil = now + RELOAD;
    Sound.reload();
  }

  function fire(now) {
    if (now < gun.nextShot || busy(now)) return;
    if (gun.ammo <= 0) { Sound.empty(); reload(); return; }
    gun.nextShot = now + RPM_GAP;
    gun.ammo--;
    // التشتت: يزيد مع الحرارة، ويقل مع التصويب. القيمة كنسبة من ارتفاع الشاشة
    const spread = (0.008 + 0.075 * Math.pow(gun.heat / 100, 1.5)) * (gun.aim ? 0.35 : 1);
    const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * spread;
    const nx = 0.5 + Math.cos(a) * r * innerHeight / innerWidth, ny = 0.5 + Math.sin(a) * r;
    Sound.shot(gun.heat);
    gun.kick = 1;
    flash($('muzzle'), 'show');
    impact(nx, ny);
    resolve(nx, ny);
    gun.heat = Math.min(100, gun.heat + 4.6);
    if (gun.heat >= 100) { gun.hot = true; Sound.overheat(); Sound.vibrate([60, 40, 60]); }
    if (gun.ammo === 0) reload();
  }

  function impact(nx, ny) {
    const d = document.createElement('i');
    d.className = 'impact';
    d.style.left = nx * 100 + '%'; d.style.top = ny * 100 + '%';
    $('fx').appendChild(d);
    setTimeout(() => d.remove(), 250);
  }

  function resolve(nx, ny) {
    if (mode === 'training') return resolveTraining(nx, ny);
    if (mode !== 'match') return;
    const hit = Body.shoot(nx, ny, zoom());
    if (!hit) return;
    const t = state.players[hit.id];
    if (!t || !t.alive) return;
    if (state.mode === 'teams' && t.team === me().team) { banner('زميلك! لا تطلق', 800); return; }
    const s = Vision.sensor;
    hitmarker(hit.precise, false);
    send({ type: 'hit', target: hit.id, dmg: hit.precise ? 40 : 25, bearing: s.ok && s.absolute ? s.heading : null });
  }

  // زوايا كل لاعب: ما مسحته أنا (نفس الكاميرا) + ما في الغرفة
  const viewsOf = id => (mySigs[id] || []).concat((state.scans[id] || {}).views || []);
  // الجميع مرشحون (الزملاء والساقطون أيضاً) حتى لا يُحسب أحدهم خصماً آخر
  function candidates() {
    return Room.list(state).filter(p => p.id !== myId).map(p => ({ id: p.id, views: viewsOf(p.id) })).filter(c => c.views.length);
  }

  /* ───── التدريب ───── */
  function spawn(i) {
    const s = Vision.sensor;
    return { az: ((s.ok ? s.heading : 0) + (i - 1) * 28 + (Math.random() - 0.5) * 14 + 360) % 360,
      el: (s.ok ? Math.max(-15, Math.min(15, s.pitch)) : 0) - 3,
      size: 0.34 + Math.random() * 0.2, hp: MAX_HP, color: COLORS[(Math.random() * 8) | 0].hex,
      phase: Math.random() * 7, dead: 0, box: null };
  }

  function placeTarget(t, now) {
    const W = innerWidth, H = innerHeight, s = Vision.sensor, z = zoom();
    const az = t.az + Math.sin(now / 1100 + t.phase) * 7;
    const dAz = ((az - (s.ok ? s.heading : 0) + 540) % 360) - 180;
    const dEl = t.el - (s.ok ? s.pitch : 0);
    const k = W / HFOV * z;
    const h = H * t.size * z, w = h * 0.5;
    const cx = W / 2 + dAz * k, cy = H / 2 - dEl * k;
    t.box = { x: cx - w / 2, y: cy - h / 2, w, h, dAz };
  }

  function resolveTraining(nx, ny) {
    const x = nx * innerWidth, y = ny * innerHeight;
    if (realViews.length) {
      const hit = Body.shoot(nx, ny, zoom());
      if (hit) { hitmarker(hit.precise, false); banner(hit.precise ? 'إصابة دقيقة 40' : 'إصابة 25', 600); return; }
    }
    for (const t of targets) {
      const b = t.box;
      if (t.dead || !b) continue;
      const u = (x - b.x) / b.w, v = (y - b.y) / b.h;
      const head = Math.hypot((u - 0.5) * b.w, (v - 0.14) * b.h) < b.h * 0.13;
      const body = u > 0.08 && u < 0.92 && v > 0.26 && v < 1;
      if (!head && !body) continue;
      const precise = head || Math.hypot((u - 0.5) * b.w, (v - 0.52) * b.h) < b.w * 0.2;
      t.hp -= precise ? 40 : 25;
      if (t.hp <= 0) {
        t.dead = performance.now(); tKills++;
        hitmarker(precise, true); Sound.kill();
        feed('أنت ⟶ هدف تدريبي', t.color);
      } else hitmarker(precise, false);
      return;
    }
  }

  function training(now, ctx) {
    targets.forEach((t, i) => {
      if (t.dead) { if (now - t.dead > 1500) targets[i] = spawn(i); return; }
      placeTarget(t, now);
      const { x, y, w, h, dAz } = t.box;
      if (x > innerWidth || x + w < 0) { arrow(ctx, dAz > 0 ? 1 : -1, t.color); return; }
      ctx.fillStyle = t.color;
      ctx.beginPath(); ctx.arc(x + w / 2, y + h * 0.14, h * 0.13, 0, 7); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x + w * 0.08, y + h); ctx.lineTo(x + w * 0.1, y + h * 0.4);
      ctx.quadraticCurveTo(x + w / 2, y + h * 0.2, x + w * 0.9, y + h * 0.4);
      ctx.lineTo(x + w * 0.92, y + h); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x + w / 2, y + h * 0.52, w * 0.2, 0, 7); ctx.stroke();
      ctx.fillStyle = '#000a'; ctx.fillRect(x, y - 10, w, 5);
      ctx.fillStyle = '#fff'; ctx.fillRect(x, y - 10, w * t.hp / MAX_HP, 5);
    });
    if ($('enemyFire').checked && now > enemyFire) {
      enemyFire = now + 3500 + Math.random() * 3000;
      const alive = targets.filter(t => !t.dead);
      if (alive.length) {
        const t = alive[(Math.random() * alive.length) | 0];
        tHp -= 20;
        hurt(-1);
        if (t.box && Math.abs(t.box.dAz) > 15) dmgDirs.push({ rel: t.box.dAz, until: now + 1800 });
        if (tHp <= 0) { feed('سقطت! إعادة ظهور', '#ff2a2a'); tHp = MAX_HP; }
      }
    }
  }

  function arrow(ctx, side, color) {
    const x = side > 0 ? innerWidth - 26 : 26, y = innerHeight * 0.45;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(x + side * 14, y); ctx.lineTo(x - side * 8, y - 16); ctx.lineTo(x - side * 8, y + 16); ctx.fill();
  }

  /* ───── المسح وإعادة المسح (قفل يدوي) ───── */
  function renderScan() {
    const teamMate = p => state.mode === 'teams' && me() && p.team === me().team;
    const others = Room.list(state).filter(p => p.id !== myId && (!rescan || (p.alive && !teamMate(p))));
    if (!others.some(p => p.id === scanPick)) scanPick = (others.find(p => !mySigs[p.id]) || others[0] || {}).id;
    const box = $('scanList');
    box.textContent = '';
    others.forEach(p => {
      const b = document.createElement('button');
      b.className = 'chip' + (p.id === scanPick ? ' on' : '');
      b.style.setProperty('--c', COLORS[p.color].hex);
      const done = ((state.scans[p.id] || {}).views || []).length;
      b.textContent = `${p.name} ${mySigs[p.id] ? '✓' + mySigs[p.id].length : done ? '◐' : ''}`;
      b.onclick = () => { scanPick = p.id; renderScan(); };
      box.appendChild(b);
    });
    const missing = Room.unscanned(state);
    const isHost = state.host === myId;
    $('scanStatus').textContent = rescan ? 'اختر الخصم ووجّه العلامة عليه ثم LOCK (يستبدل مسحه القديم)'
      : missing.length ? 'لم يُمسح بعد: ' + missing.map(p => p.name).join('، ')
      : isHost ? 'اكتمل المسح — ابدأ القتال' : 'اكتمل المسح — بانتظار المضيف';
    $('btnFight').hidden = !isHost || rescan;
    $('btnFight').disabled = missing.length > 0;
  }

  function setRescan(on) {
    rescan = on; gun.firing = false; scanPick = null;
    $('game').classList.toggle('rescan', on);
    $('btnRescan').textContent = on ? 'إغلاق ✕' : 'RE-SCAN';
    if (on) renderScan();
    else if (mode === 'training') banner('');
  }

  async function lockTarget() {
    if (locking) return;
    const training = mode === 'training', p = !training && state.players[scanPick];
    if (!training && !p) return;
    const was = mode, wasRescan = rescan;
    locking = true;
    banner('جارٍ المسح… ثبّت العلامة على الشخص');
    const got = await Body.lock(zoom());
    locking = false;
    if (mode !== was || rescan !== wasRescan) return;
    if (got.error) { banner(got.error, 3000); Sound.beep(220); return; }
    Sound.beep(1000);
    if (training) {
      realViews = realViews.concat(got.sig).slice(-Body.VIEWS);
      banner('تم قفل الشخص ✓ أطلق عليه', 2500);
      return;
    }
    const twin = Room.list(state).find(o => o.id !== myId && o.id !== p.id && viewsOf(o.id).some(v => Body.similarity(got.sig, v) > 0.85));
    mySigs[p.id] = (wasRescan ? [] : mySigs[p.id] || []).concat(got.sig).slice(-Body.VIEWS);
    send({ type: 'scan', target: p.id, sig: got.sig, reset: wasRescan });
    if (wasRescan) setRescan(false); else renderScan();
    banner(twin ? `تنبيه: مظهر ${p.name} يشبه ${twin.name} وقد يختلطان. غيّر أحدهما قطعة ملابس`
      : wasRescan ? `🔒 تم تحديث ${p.name}`
      : `🔒 ${p.name} (${mySigs[p.id].length}/${Body.VIEWS}) — ليستدِر ثم LOCK لزاوية أخرى`, twin ? 4500 : 3000);
  }

  function drawBodies(ctx, W, H) {
    for (const b of Body.outlines(zoom())) {
      ctx.strokeStyle = b.aimed ? '#5be35b' : '#ffffff88';
      ctx.lineWidth = b.aimed ? 3 : 1.5;
      ctx.beginPath();
      b.torso.forEach((q, i) => ctx[i ? 'lineTo' : 'moveTo'](q.x * W, q.y * H));
      ctx.closePath(); ctx.stroke();
      ctx.beginPath(); ctx.arc(b.head.x * W, b.head.y * H, b.head.r * H, 0, 7); ctx.stroke();
    }
  }

  function bodyBadge() {
    const st = Body.status;
    $('bodyBadge').textContent = st === 'ready' ? 'BODY ✓' : st === 'loading' ? 'BODY … تحميل' : 'BODY ✕ تعذر التحميل — اضغط للإعادة';
    $('bodyBadge').className = st;
  }

  /* ───── حلقة الرسم ───── */
  function loop(now) {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000 || 0);
    last = now;
    if (gun.firing && mode !== 'scan') fire(now);
    if (gun.reloadUntil && now >= gun.reloadUntil) { gun.reloadUntil = 0; gun.ammo = MAG; }
    if (now > gun.nextShot + 150 || gun.hot) gun.heat = Math.max(0, gun.heat - (gun.hot ? 30 : 24) * dt);
    if (gun.hot && gun.heat <= 30) gun.hot = false;
    if (gun.heat > 25 && now > gun.nextShot + 300 && now > gun.tink) { gun.tink = now + 180 + (100 - gun.heat) * 6; Sound.tink(gun.heat); }
    gun.kick = Math.max(0, gun.kick - dt * 9);

    const cv = $('overlay'), ctx = cv.getContext('2d');
    if (cv.width !== innerWidth || cv.height !== innerHeight) { cv.width = innerWidth; cv.height = innerHeight; }
    ctx.clearRect(0, 0, cv.width, cv.height);

    if (mode === 'training') training(now, ctx);
    // الكشف أثقل في التدريب فيعمل ببطء ما لم يُقفل هدف حقيقي
    Body.setTargets(mode === 'match' ? candidates()
      : mode === 'training' && realViews.length ? [{ id: 'real', views: realViews }] : []);
    Body.update(zoom(), mode === 'training' && !realViews.length ? 350 : 0);
    if (mode === 'scan' || rescan || (mode === 'training' && !realViews.length)) drawBodies(ctx, cv.width, cv.height);
    bodyBadge();

    const boxes = mode === 'scan' ? [] : Body.track(zoom());
    for (const b of boxes) {
      const p = state && state.players[b.id];
      const ally = mode === 'match' && p && state.mode === 'teams' && me() && p.team === me().team;
      bracket(ctx, b.x * cv.width, b.y * cv.height, b.w * cv.width, b.h * cv.height,
        p ? COLORS[p.color].hex : '#fff', p ? p.name + (ally ? ' (زميل)' : '') : 'هدف حقيقي');
    }

    if (mode === 'match') {
      const left = Math.ceil((countdownEnd - now) / 1000);
      if (left > 0) { banner('استعد… ' + left); if (left !== lastBeep) { lastBeep = left; Sound.beep(600); } }
      else if (lastBeep) { lastBeep = 0; banner('اشتبك!', 900); Sound.beep(1200); }
    }
    hud(now);
  }

  function bracket(ctx, x, y, w, h, color, label) {
    const l = Math.min(w, h) * 0.25 + 4;
    ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.beginPath();
    [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]].forEach(([px, py, dx, dy]) => {
      ctx.moveTo(px + dx * l, py); ctx.lineTo(px, py); ctx.lineTo(px, py + dy * l);
    });
    ctx.stroke();
    ctx.fillStyle = color; ctx.font = 'bold 13px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(label, x + w / 2, y - 6);
  }

  function hud(now) {
    const p = me();
    const hp = mode === 'training' ? tHp : p ? p.hp : 0;
    $('hpFill').style.width = hp / MAX_HP * 100 + '%';
    $('hpText').textContent = hp;
    $('hp').classList.toggle('low', hp <= 60);
    $('ammo').textContent = gun.ammo;
    $('ammo').classList.toggle('low', gun.ammo <= 6);
    const reloading = gun.reloadUntil > now;
    $('heatFill').style.width = gun.heat + '%';
    $('heatLabel').textContent = gun.hot ? 'OVERHEAT' : 'HEAT';
    $('heat').classList.toggle('hot', gun.hot);
    $('reloadBar').hidden = !reloading;
    if (reloading) $('reloadBar').firstElementChild.style.width = (1 - (gun.reloadUntil - now) / RELOAD) * 100 + '%';
    const spread = (0.008 + 0.075 * Math.pow(gun.heat / 100, 1.5)) * (gun.aim ? 0.35 : 1);
    $('cross').style.setProperty('--gap', 4 + spread * innerHeight + gun.kick * 6 + 'px');
    $('weapon').style.transform = `translate(${gun.aim ? -22 : 0}%, ${gun.kick * 14 + (reloading ? 60 : 0)}px) rotate(${-gun.kick * 1.5 + (reloading ? 14 : 0)}deg)`;

    const s = Vision.sensor;
    $('compass').hidden = !s.ok;
    if (s.ok) {
      const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
      $('compass').textContent = [-45, 0, 45].map(o => names[Math.round(((s.heading + o + 360) % 360) / 45) % 8]).join('  ·  ') + '  ' + Math.round(s.heading) + '°';
    }
    dmgDirs = dmgDirs.filter(d => d.until > now);
    const arc = $('dmgDir');
    if (dmgDirs.length) {
      const d = dmgDirs[dmgDirs.length - 1];
      arc.style.transform = `rotate(${d.rel !== undefined ? d.rel : d.bearing - s.heading}deg)`;
      arc.style.opacity = Math.min(1, (d.until - now) / 600);
    } else arc.style.opacity = 0;

    if (mode === 'training') $('score').textContent = 'تدريب · إسقاطات ' + tKills;
    else if (p && mode === 'match') {
      const alive = Room.list(state).filter(x => x.alive);
      $('score').textContent = state.mode === 'teams'
        ? `ألفا ${alive.filter(x => x.team === 0).length} : ${alive.filter(x => x.team === 1).length} برافو · إسقاطاتك ${p.kills}`
        : `أحياء ${alive.length} · إسقاطاتك ${p.kills}`;
    } else $('score').textContent = 'مرحلة المسح';
  }

  /* ───── دخول/خروج الأطوار ───── */
  function resetGun() {
    setRescan(false);
    Object.assign(gun, { ammo: MAG, heat: 0, hot: false, reloadUntil: 0, nextShot: 0, firing: false, aim: false, kick: 0 });
    $('game').classList.remove('aiming', 'dead');
    $('cam').style.transform = '';
    $('btnAim').classList.remove('on');
  }

  async function camera() {
    $('camError').hidden = true;
    try { await Vision.start(); }
    catch (e) { $('camErrorText').textContent = e.message; $('camError').hidden = false; }
  }

  function enter(next) {
    if (mode === next) return;
    mode = next;
    resetGun();
    dmgDirs = [];
    $('feed').textContent = ''; banner('');
    $('blood').classList.remove('show');
    $('game').dataset.mode = next;
    if (next === 'training') {
      tHp = MAX_HP; tKills = 0; realViews = [];
      targets = [0, 1, 2].map(spawn);
      enemyFire = performance.now() + 5000;
      banner('أطلق على الأهداف. للتجربة على شخص حقيقي وجّه العلامة على جذعه ثم LOCK TARGET', 4000);
      setTimeout(() => { if (mode === 'training' && Vision.sensor.ok) targets = [0, 1, 2].map(spawn); }, 700);
    }
    if (next === 'match') { countdownEnd = performance.now() + 5000; lastBeep = 0; }
    if (next === 'scan') banner('وجّه العلامة على اللاعب المحدد واضغط LOCK TARGET، من الأمام ثم من الخلف', 4000);
    camera();
    cancelAnimationFrame(raf);
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }

  function exit() {
    mode = null; gun.firing = false;
    cancelAnimationFrame(raf);
    Vision.stop();
  }

  // تحديث حالة الغرفة القادمة من الشبكة
  function update(s, id, dispatch) {
    const fresh = !state || state.code !== s.code || myId !== id;
    if (fresh || s.phase === 'lobby') { mySigs = {}; scanPick = null; }
    if (fresh) seenEvent = s.seq;
    state = s; myId = id; send = dispatch;
    if (s.phase === 'scan') { enter('scan'); renderScan(); }
    if (s.phase === 'playing') { enter('match'); if (rescan) renderScan(); }
    for (const e of s.events) {
      if (e.n <= seenEvent || mode !== 'match') continue;
      if (e.type === 'hit' && e.to === myId) hurt(e.bearing);
      if (e.type === 'kill') {
        feed(`${e.by} ⟶ ${e.to}`, COLORS[e.byColor].hex);
        const mine = state.players[myId];
        if (mine && e.by === mine.name && e.byColor === mine.color) { Sound.kill(); hitmarker(true, true); }
      }
      if (e.type === 'leave') feed(`${e.to} غادر`);
    }
    seenEvent = s.seq;
    const p = me();
    const dead = mode === 'match' && p && !p.alive;
    $('game').classList.toggle('dead', !!dead);
    if (dead) { if (rescan) setRescan(false); gun.firing = false; banner('تم إسقاطك — أنت الآن مشاهد'); }
  }

  /* ───── التحكم باللمس ───── */
  function press(el, down, up) {
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); Sound.init();
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      down();
    });
    if (up) ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(n => el.addEventListener(n, up));
  }

  function init() {
    press($('btnFire'), () => { gun.firing = true; fire(performance.now()); }, () => gun.firing = false);
    press($('btnReload'), reload);
    press($('btnAim'), () => {
      gun.aim = !gun.aim;
      $('game').classList.toggle('aiming', gun.aim);
      $('btnAim').classList.toggle('on', gun.aim);
      $('cam').style.transform = gun.aim ? 'scale(1.6)' : '';
    });
    press($('btnCapture'), lockTarget);
    press($('btnRescan'), () => {
      if (mode === 'training') { realViews = []; banner('أُلغي القفل. وجّه على الشخص ثم LOCK TARGET', 2500); }
      else if (mode === 'match' && me() && me().alive) setRescan(!rescan);
    });
    $('bodyBadge').onclick = () => { if (Body.status === 'fallback') Body.load(); };
    $('btnFight').onclick = () => send({ type: 'fight' });
    $('btnCamRetry').onclick = camera;
    // اختصارات لتجربة اللعبة على الحاسوب
    addEventListener('keydown', e => {
      if (!mode || e.repeat) return;
      if (e.code === 'Space') { e.preventDefault(); gun.firing = true; }
      if (e.code === 'KeyR') reload();
    });
    addEventListener('keyup', e => { if (e.code === 'Space') gun.firing = false; });
    addEventListener('blur', () => gun.firing = false);
    document.addEventListener('visibilitychange', () => {
      gun.firing = false;
      if (!document.hidden && mode) camera();
    });
  }

  window.Game = { init, enter, exit, update, get mode() { return mode; }, _gun: gun };
})();
