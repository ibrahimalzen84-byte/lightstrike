// منطق الغرفة: دالة واحدة يشترك فيها PeerJS و Firebase.
(function () {
  'use strict';
  const COLORS = [
    { name: 'أحمر',     hex: '#ff2a2a', hue: 0 },
    { name: 'برتقالي',  hex: '#ff7a00', hue: 28 },
    { name: 'أصفر',     hex: '#ffe600', hue: 55 },
    { name: 'أخضر',     hex: '#2fe23a', hue: 115 },
    { name: 'سماوي',    hex: '#00e5e5', hue: 182 },
    { name: 'أزرق',     hex: '#2563ff', hue: 223 },
    { name: 'بنفسجي',   hex: '#9b30ff', hue: 272 },
    { name: 'وردي',     hex: '#ff2fa8', hue: 325 }
  ];
  const MAX_HP = 200, MAX_PLAYERS = 8;

  const list = s => Object.values(s.players).sort((a, b) => a.joined - b.joined);

  function event(s, e) {
    e.n = ++s.seq;
    s.events.push(e);
    if (s.events.length > 16) s.events.shift();
  }

  // سبب منع البدء، أو '' إذا كان كل شيء جاهزاً
  function startProblem(s) {
    const p = list(s);
    if (p.length < 2) return 'يلزم لاعبان على الأقل';
    if (p.some(x => x.color < 0)) return 'كل لاعب يجب أن يختار لوناً';
    if (s.mode === 'teams') {
      const a = p.filter(x => x.team === 0).length, b = p.filter(x => x.team === 1).length;
      if (p.some(x => x.team < 0)) return 'وزّع كل اللاعبين على الفريقين';
      if (a < 3 || b < 3 || a > 4 || b > 4) return `كل فريق 3 أو 4 لاعبين (الآن ${a} ضد ${b})`;
    }
    if (p.some(x => !x.ready)) return 'بانتظار جاهزية الجميع';
    return '';
  }

  // بصمة المظهر: 28 عدداً للجذع، ومثلها للساقين أو null
  const isHist = a => Array.isArray(a) && a.length === 28 && a.every(x => Number.isInteger(x) && x >= 0 && x <= 1000);

  const unscanned = s => list(s).filter(p => !s.scans[p.id]);

  function settle(s) {
    const p = list(s);
    if (!s.players[s.host]) {
      s.host = p.length ? p[0].id : '';
      if (p.length) event(s, { type: 'host', to: p[0].name });
    }
    if (s.phase === 'scan' && p.length < 2) { s.phase = 'lobby'; p.forEach(x => x.ready = false); }
    if (s.phase === 'playing') {
      const alive = p.filter(x => x.alive);
      const sides = s.mode === 'teams' ? new Set(alive.map(x => x.team)) : new Set(alive.map(x => x.id));
      if (sides.size <= 1) {
        s.phase = 'results';
        s.winner = !alive.length ? 'تعادل'
          : s.mode === 'teams' ? (alive[0].team === 0 ? 'الفريق ألفا' : 'الفريق برافو')
          : alive[0].name;
        // ترحيل نقاط الجولة إلى المجموع
        p.forEach(x => {
          x.ready = false; x.totalKills += x.kills; x.totalDmg += x.dmg;
          if (alive.length && (s.mode === 'teams' ? x.team === alive[0].team : x === alive[0])) x.wins++;
        });
      }
    }
    return s;
  }

  function create(code, id, name) {
    const s = { code, host: id, mode: 'ffa', phase: 'lobby', match: 0, seq: 0,
                players: {}, scans: {}, events: [], winner: '' };
    addPlayer(s, id, name);
    return s;
  }

  function addPlayer(s, id, name) {
    s.players[id] = { id, name: String(name || 'لاعب').slice(0, 14), color: -1, team: -1,
      ready: false, hp: MAX_HP, alive: true, kills: 0, dmg: 0, wins: 0, totalKills: 0, totalDmg: 0, joined: ++s.seq };
  }

  // يعيد حالة جديدة، أو {error} إذا رُفض الإجراء
  function apply(state, a, from) {
    const s = JSON.parse(JSON.stringify(state));
    const me = s.players[from], isHost = from === s.host;
    const no = error => ({ error });

    if (a.type === 'join') {
      if (me) return s;
      if (s.phase !== 'lobby') return no('المباراة جارية، انتظر انتهاءها');
      if (list(s).length >= MAX_PLAYERS) return no('الغرفة ممتلئة (8 لاعبين)');
      addPlayer(s, from, a.name);
      event(s, { type: 'join', to: s.players[from].name });
      return settle(s);
    }
    if (a.type === 'leave') {
      // يغادر اللاعب بنفسه، أو يُزال المنقطع بواسطة المضيف (PeerJS) أو أي عميل (Firebase)
      const t = s.players[a.id];
      if (!t) return s;
      delete s.players[a.id];
      delete s.scans[a.id];
      event(s, { type: 'leave', to: t.name });
      return settle(s);
    }
    if (!me) return no('لست في الغرفة');

    switch (a.type) {
      case 'color': {
        if (s.phase !== 'lobby') return no('لا يمكن تغيير اللون الآن');
        if (!COLORS[a.c]) return no('لون غير صالح');
        if (list(s).some(p => p.id !== from && p.color === a.c)) return no('اللون محجوز');
        me.color = a.c; me.ready = false; break;
      }
      case 'ready':
        if (s.phase !== 'lobby' && s.phase !== 'results') return no('');
        if (me.color < 0) return no('اختر لوناً أولاً');
        me.ready = !!a.v; break;
      case 'mode':
        if (!isHost || s.phase !== 'lobby') return no('المضيف فقط يغيّر الطور');
        s.mode = a.m === 'teams' ? 'teams' : 'ffa';
        list(s).forEach(p => { p.ready = false; p.team = -1; });
        break;
      case 'team': {
        if (!isHost || s.phase !== 'lobby') return no('المضيف فقط يوزّع الفرق');
        const t = s.players[a.id];
        if (!t) return no('');
        if (a.t >= 0 && list(s).filter(p => p.id !== a.id && p.team === a.t).length >= 4) return no('الفريق ممتلئ (4)');
        t.team = a.t === 0 || a.t === 1 ? a.t : -1; break;
      }
      case 'start': {
        if (!isHost || s.phase !== 'lobby') return no('المضيف فقط');
        const why = startProblem(s);
        if (why) return no(why);
        s.phase = 'scan'; s.scans = {}; s.winner = ''; break;
      }
      case 'next': {                       // جولة جديدة بنفس المسح
        if (!isHost || s.phase !== 'results') return no('المضيف فقط');
        const why = startProblem(s) || (unscanned(s).length ? 'يلزم مسح جديد، عودوا للوبي' : '');
        if (why) return no(why);
        s.phase = 'playing'; s.match++; s.winner = '';
        list(s).forEach(p => { p.hp = MAX_HP; p.alive = true; p.kills = 0; p.dmg = 0; p.ready = false; });
        break;
      }
      case 'scan': {
        // المسح الأولي، أو إعادة المسح أثناء القتال (للأحياء فقط)
        if (!(s.phase === 'scan' || (s.phase === 'playing' && me.alive)) || !s.players[a.target] || a.target === from) return no('');
        const sig = a.sig || {};
        if (!isHist(sig.t) || (sig.l && !isHist(sig.l))) return no('بصمة غير صالحة، حدّث الصفحة');
        // حتى 4 زوايا لكل لاعب؛ إعادة المسح تبدأ من جديد
        const views = !a.reset && s.scans[a.target] ? s.scans[a.target].views : [];
        s.scans[a.target] = { views: views.concat({ t: sig.t, l: sig.l || null }).slice(-4) };
        break;
      }
      case 'fight':
        if (!isHost || s.phase !== 'scan') return no('المضيف فقط');
        if (unscanned(s).length) return no('لم يُمسح كل اللاعبين بعد');
        s.phase = 'playing'; s.match++;
        list(s).forEach(p => { p.hp = MAX_HP; p.alive = true; p.kills = 0; p.dmg = 0; });
        break;
      case 'hit': {
        const t = s.players[a.target];
        if (s.phase !== 'playing' || !me.alive || !t || !t.alive || t === me) return no('');
        if (s.mode === 'teams' && t.team === me.team) return no('');
        const dmg = a.dmg === 40 ? 40 : 25;
        const done = Math.min(dmg, t.hp);
        t.hp -= done; me.dmg += done;
        const bearing = typeof a.bearing === 'number' ? (a.bearing + 180) % 360 : -1;
        event(s, { type: 'hit', by: from, to: t.id, dmg: done, bearing });
        if (t.hp <= 0) {
          t.alive = false; me.kills++;
          event(s, { type: 'kill', by: me.name, to: t.name, byColor: me.color, toColor: t.color });
        }
        break;
      }
      case 'lobby':
        if (!isHost) return no('المضيف فقط');
        s.phase = 'lobby'; s.scans = {};
        list(s).forEach(p => { p.ready = false; p.hp = MAX_HP; p.alive = true; });
        break;
      default: return no('إجراء غير معروف');
    }
    return settle(s);
  }

  window.Room = { COLORS, MAX_HP, MAX_PLAYERS, create, apply, list, startProblem, unscanned };
})();
