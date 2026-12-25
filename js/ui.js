// القوائم واللوبي والنتائج وربط الشبكة
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const { COLORS } = Room;
  let session = null, connecting = false, attempt = 0, wake = null;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  function show(id) {
    document.querySelectorAll('.screen').forEach(s => s.hidden = s.id !== id);
    document.body.dataset.screen = id;
  }

  function toast(msg) {
    $('toast').textContent = msg;
    $('toast').hidden = !msg;
    clearTimeout(toast.t);
    if (msg) toast.t = setTimeout(() => $('toast').hidden = true, 4000);
  }

  const name = () => {
    const n = $('name').value.trim() || 'لاعب ' + (100 + Math.random() * 900 | 0);
    $('name').value = n;
    try { localStorage.setItem('ls_name', n); } catch (e) {}
    return n;
  };

  // تُستدعى داخل ضغطة المستخدم: صوت + حساسات + ملء الشاشة + إبقاء الشاشة مضاءة
  function unlock() {
    Sound.init();
    Vision.startSensors();
    const d = document.documentElement;
    if (matchMedia('(pointer: coarse)').matches && d.requestFullscreen && !document.fullscreenElement)
      d.requestFullscreen().then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape')).catch(() => {});
    keepAwake();
  }
  function keepAwake() {
    if (navigator.wakeLock && !document.hidden) navigator.wakeLock.request('screen').then(w => wake = w).catch(() => {});
  }

  function home(msg) {
    attempt++;
    if (session) session.leave();
    session = null; connecting = false;
    Game.exit();
    $('netStatus').hidden = true;
    show('home');
    if (msg) toast(msg);
  }

  async function connect(code) {
    if (connecting) return;
    unlock();
    connecting = true;
    const mine = ++attempt;
    $('btnHost').disabled = $('btnJoin').disabled = true;
    toast(code ? 'جارٍ الانضمام…' : 'جارٍ إنشاء الغرفة…');
    // طلب الإذن مبكراً حتى لا يتأخر المسح
    Vision.start().then(() => { if (!Game.mode) Vision.stop(); }).catch(e => toast(e.message));
    try {
      const s = await Net.open({
        onState: st => { if (mine === attempt && session) render(st); },
        onError: toast,
        onStatus: m => { $('netStatus').textContent = m; $('netStatus').hidden = !m; },
        onClosed: m => { if (mine === attempt) home(m); }
      }, { code, name: name() });
      if (mine !== attempt) { s.leave(); return; }
      session = s;
      toast('');
      render(s.state);
    } catch (e) {
      toast(e.message);
    } finally {
      connecting = false;
      $('btnHost').disabled = $('btnJoin').disabled = false;
    }
  }

  const send = a => session && session.dispatch(a);

  function render(s) {
    if (!session) return;
    const id = session.id, me = s.players[id];
    if (!me) { if (s.phase !== 'lobby') home('تم إخراجك من الغرفة بسبب انقطاع الاتصال'); return; }
    const isHost = s.host === id;

    if (s.phase === 'scan' || s.phase === 'playing') {
      show('game');
      Game.update(s, id, send);
      return;
    }
    Game.update(s, id, send);
    Game.exit();
    if (s.phase === 'results') return results(s, isHost);

    show('lobby');
    $('roomCode').textContent = s.code;
    $('hostBadge').textContent = isHost ? 'أنت المضيف' : 'المضيف: ' + (s.players[s.host] || {}).name;

    const colors = $('colors');
    colors.textContent = '';
    COLORS.forEach((c, i) => {
      const owner = Room.list(s).find(p => p.color === i);
      const b = el('button', 'swatch' + (me.color === i ? ' mine' : ''));
      b.style.background = c.hex;
      b.disabled = !!owner && owner.id !== id;
      b.dataset.color = i;
      b.setAttribute('aria-label', c.name);
      b.appendChild(el('span', '', owner ? (owner.id === id ? '✓ أنت' : owner.name) : c.name));
      b.onclick = () => send({ type: 'color', c: i });
      colors.appendChild(b);
    });

    document.querySelectorAll('[data-mode]').forEach(b => {
      b.classList.toggle('on', b.dataset.mode === s.mode);
      b.disabled = !isHost;
    });

    const roster = $('roster');
    roster.textContent = '';
    Room.list(s).forEach(p => {
      const row = el('div', 'row');
      const dot = el('i', 'dot');
      dot.style.background = p.color >= 0 ? COLORS[p.color].hex : 'transparent';
      row.append(dot, el('b', '', p.name + (p.id === s.host ? ' ★' : '')));
      if (s.mode === 'teams') {
        ['ألفا', 'برافو'].forEach((t, i) => {
          const b = el('button', 'team t' + i + (p.team === i ? ' on' : ''), t);
          b.disabled = !isHost;
          b.onclick = () => send({ type: 'team', id: p.id, t: p.team === i ? -1 : i });
          row.appendChild(b);
        });
      }
      row.appendChild(el('span', 'state' + (p.ready ? ' ok' : ''), p.ready ? 'جاهز' : 'ينتظر'));
      roster.appendChild(row);
    });

    $('btnReady').textContent = me.ready ? 'إلغاء الجاهزية' : 'جاهز';
    $('btnReady').classList.toggle('on', me.ready);
    $('btnReady').disabled = me.color < 0;
    const why = Room.startProblem(s);
    $('btnStart').hidden = !isHost;
    $('btnStart').disabled = !!why;
    $('lobbyHint').textContent = why || (isHost ? 'الكل جاهز — ابدأ' : 'بانتظار المضيف');
    $('wearHint').textContent = 'اللون لتمييزك على الشاشة فقط. البس ما تشاء، ويُفضّل أن تختلف ملابس اللاعبين عن بعضهم.';
  }

  function results(s, isHost) {
    show('results');
    $('winner').textContent = s.winner === 'تعادل' ? 'تعادل' : 'الفائز: ' + s.winner;
    const t = $('scores');
    t.textContent = '';
    const head = el('tr');
    ['اللاعب', 'الانتصارات', 'مجموع الإسقاطات', 'مجموع الضرر', 'هذه الجولة', 'الاستعداد'].forEach(h => head.appendChild(el('th', '', h)));
    t.appendChild(head);
    const players = Room.list(s);
    players.slice().sort((a, b) => b.wins - a.wins || b.totalKills - a.totalKills || b.totalDmg - a.totalDmg).forEach(p => {
      const tr = el('tr');
      [p.name, p.wins, p.totalKills, p.totalDmg, p.kills, p.ready ? '✓ جاهز' : '…'].forEach(v => tr.appendChild(el('td', '', v)));
      if (p.color >= 0) tr.firstChild.style.color = COLORS[p.color].hex;
      t.appendChild(tr);
    });
    const me = s.players[session.id];
    const why = Room.startProblem(s) || (Room.unscanned(s).length ? 'يلزم مسح جديد، عودوا للوبي' : '');
    $('nextReady').textContent = `انتهت الجولة ${s.match} · جاهز ${players.filter(p => p.ready).length}/${players.length}`;
    $('btnReadyNext').textContent = me.ready ? 'إلغاء الاستعداد' : 'جاهز للجولة التالية';
    $('btnReadyNext').classList.toggle('on', me.ready);
    $('btnNext').hidden = !isHost;
    $('btnNext').disabled = !!why;
    $('btnAgain').hidden = !isHost;
    $('againHint').textContent = why || (isHost ? 'الكل جاهز — ابدأ' : 'بانتظار المضيف');
  }

  function init() {
    Game.init();
    Body.load();   // في الخلفية، لا يؤخر التدريب
    try { $('name').value = localStorage.getItem('ls_name') || ''; } catch (e) {}
    const invited = new URLSearchParams(location.search).get('room');
    if (invited) $('code').value = invited.toUpperCase().slice(0, 5);

    $('btnTraining').onclick = () => { unlock(); show('game'); Game.enter('training'); };
    $('btnHost').onclick = () => connect();
    $('btnJoin').onclick = () => {
      const c = $('code').value.trim().toUpperCase();
      if (c.length !== 5) return toast('أدخل رمز الغرفة المكوّن من 5 خانات');
      connect(c);
    };
    $('btnExit').onclick = () => home();
    $('btnLeave').onclick = () => home();
    $('btnLeave2').onclick = () => home();
    $('btnReady').onclick = () => { unlock(); send({ type: 'ready', v: !session.state.players[session.id].ready }); };
    $('btnStart').onclick = () => { unlock(); send({ type: 'start' }); };
    $('btnReadyNext').onclick = () => { unlock(); send({ type: 'ready', v: !session.state.players[session.id].ready }); };
    $('btnNext').onclick = () => { unlock(); send({ type: 'next' }); };
    $('btnAgain').onclick = () => send({ type: 'lobby' });
    document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => send({ type: 'mode', m: b.dataset.mode }));
    $('btnShare').onclick = async () => {
      const url = location.origin + location.pathname + '?room=' + session.code;
      try {
        if (navigator.share) await navigator.share({ title: 'LightStrike', url });
        else { await navigator.clipboard.writeText(url); toast('تم نسخ رابط الدعوة'); }
      } catch (e) { if (e.name !== 'AbortError') toast(url); }
    };
    addEventListener('pagehide', e => { if (session && !e.persisted) session.leave(); });
    addEventListener('contextmenu', e => { if (e.target.tagName !== 'INPUT') e.preventDefault(); });
    document.addEventListener('visibilitychange', keepAwake);
    show('home');
  }

  init();
})();
