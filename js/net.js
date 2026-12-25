// طبقة الاتصال القابلة للتبديل. كلا الناقلين يقدّمان الواجهة نفسها:
//   { id, code, state, dispatch(action), leave() }  +  onState / onError / onStatus
(function () {
  'use strict';
  const rand = (n, abc) => Array.from(crypto.getRandomValues(new Uint32Array(n)), x => abc[x % abc.length]).join('');
  const newId = () => rand(10, 'abcdefghijklmnopqrstuvwxyz0123456789');
  const newCode = () => rand(5, 'ABCDEFGHJKMNPQRSTUVWXYZ23456789');
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function loadScript(urls) {
    return urls.reduce((p, url) => p.catch(() => new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = url; s.onload = ok;
      s.onerror = () => { s.remove(); fail(new Error('تعذر تحميل مكتبة الاتصال، تحقق من الإنترنت')); };
      document.head.appendChild(s);
    })), Promise.reject());
  }

  class Session {
    constructor(h) { this.h = h; this.id = newId(); this.state = null; this.dead = false; }
    emit(s) { this.state = s; if (!this.dead) this.h.onState(s); }
    error(m) { if (m && !this.dead) this.h.onError(m); }
    status(m) { if (!this.dead) this.h.onStatus(m); }
  }

  /* ───────────── PeerJS: المضيف هو مرجع الحالة، مع نقل تلقائي ───────────── */
  const SLOTS = 8;
  class PeerNet extends Session {
    async load() {
      if (!window.Peer) await loadScript([
        'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js',
        'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js']);
    }
    hostId(slot) { return `lstrike1-${this.code}-${slot}`; }

    openPeer(id) {
      return new Promise((ok, fail) => {
        const ice = window.CONFIG.iceServers;
        const opts = ice ? { config: { iceServers: ice } } : {};
        const p = id ? new window.Peer(id, opts) : new window.Peer(opts);
        const t = setTimeout(() => { p.destroy(); fail(new Error('خادم الاتصال لا يستجيب')); }, 10000);
        p.on('open', () => { clearTimeout(t); ok(p); });
        p.on('error', e => {
          if (e.type === 'peer-unavailable') return;
          clearTimeout(t);
          if (!p.open) { p.destroy(); fail(e); }
        });
        p.on('disconnected', () => { if (!p.destroyed) setTimeout(() => !p.destroyed && p.reconnect(), 1500); });
      });
    }

    // يجرّب كل خانات المضيف بالتوازي ويعيد أول اتصال ينفتح
    findHost(timeout, skip = -1) {
      return new Promise(resolve => {
        const conns = [];
        let done = false;
        const finish = (conn, slot) => {
          if (done) return;
          done = true; clearTimeout(t);
          conns.forEach(c => c !== conn && c.close());
          resolve(conn ? { conn, slot } : null);
        };
        const t = setTimeout(() => finish(null), timeout);
        for (let i = 0; i < SLOTS; i++) {
          if (i === skip) continue;
          const c = this.peer.connect(this.hostId(i), { reliable: true });
          conns.push(c);
          c.on('open', () => finish(c, i));
        }
      });
    }

    async create(name) {
      await this.load();
      this.code = newCode();
      this.peer = await this.openPeer(this.hostId(0));
      this.emit(Room.create(this.code, this.id, name));
      this.beHost(0);
    }

    async join(code, name) {
      await this.load();
      this.code = code; this.name = name;
      this.peer = await this.openPeer();
      const found = await this.findHost(9000);
      if (!found) { this.leave(); throw new Error('لم يتم العثور على الغرفة. تأكد من الرمز وأن المضيف متصل'); }
      await this.useHost(found);
    }

    useHost({ conn, slot }) {
      return new Promise((ok, fail) => {
        this.isHost = false; this.conn = conn; this.slot = slot; this.lastHost = Date.now();
        const t = setTimeout(() => fail(new Error('المضيف لا يستجيب')), 8000);
        conn.on('data', m => {
          if (conn !== this.conn) return;
          this.lastHost = Date.now();
          if (m.t === 'state') { clearTimeout(t); this.emit(m.s); ok(); }
          else if (m.t === 'reject') { clearTimeout(t); fail(new Error(m.why)); if (this.state) this.h.onClosed(m.why); else this.leave(); }
          else if (m.t === 'err') this.error(m.why);
          else if (m.t === 'bye') { this.emit(m.s); this.recover(true); }
        });
        conn.on('close', () => { if (conn === this.conn) this.recover(false); });
        conn.send({ t: 'hello', id: this.id, name: this.name || this.state.players[this.id].name });
        this.startTimer();
      });
    }

    startTimer() {
      clearInterval(this.timer);
      this.lastTick = Date.now();
      this.timer = setInterval(() => this.tick(), 2000);
    }

    tick() {
      const now = Date.now(), gap = now - this.lastTick;
      this.lastTick = now;
      if (this.busy || this.dead) return;
      if (!this.isHost) {
        if (this.conn.open) this.conn.send({ t: 'ping' });
        if (now - this.lastHost > 8000) this.recover(false);
        return;
      }
      // المضيف كان معلّقاً (قفل الشاشة مثلاً): ربما انتقلت الإدارة لغيره
      if (gap > 7000) { this.rejoinIfReplaced(); return; }
      for (const id of Object.keys(this.state.players)) {
        if (id === this.id) continue;
        if (now - (this.seen[id] || 0) > 10000) this.handle({ type: 'leave', id }, this.id);
      }
      this.broadcast();
    }

    beHost(slot) {
      this.isHost = true; this.slot = slot; this.conns = {}; this.seen = {}; this.conn = null;
      Object.keys(this.state.players).forEach(id => this.seen[id] = Date.now());
      this.peer.off && this.peer.off('connection');
      this.peer.on('connection', conn => {
        let pid = null;
        conn.on('data', m => {
          if (!this.isHost) return;
          if (m.t === 'hello' && !pid) {
            const s = Room.apply(this.state, { type: 'join', name: m.name }, m.id);
            if (s.error) { conn.send({ t: 'reject', why: s.error }); return; }
            pid = m.id; this.conns[pid] = conn; this.seen[pid] = Date.now();
            this.emit(s); this.broadcast();
          } else if (pid) {
            this.seen[pid] = Date.now();
            if (m.t === 'act') {
              // لا يُسمح للعميل بإزالة غيره
              if (m.a.type === 'leave') m.a.id = pid;
              this.handle(m.a, pid);
            }
          }
        });
      });
      this.startTimer();
      this.broadcast();
    }

    async rejoinIfReplaced() {
      this.busy = true;
      const found = await this.findHost(3500, this.slot);
      this.busy = false;
      if (!found) { Object.keys(this.seen).forEach(id => this.seen[id] = Date.now()); return; }
      const name = this.state.players[this.id] && this.state.players[this.id].name;
      Object.values(this.conns).forEach(c => c.close());
      this.name = name; this.isHost = false;
      this.peer.destroy(); this.peer = await this.openPeer();
      const again = await this.findHost(6000);
      if (again) await this.useHost(again).catch(e => this.h.onClosed(e.message));
      else this.h.onClosed('انقطع الاتصال بالغرفة');
    }

    broadcast() {
      Object.values(this.conns || {}).forEach(c => c.open && c.send({ t: 'state', s: this.state }));
    }

    handle(action, from) {
      const s = Room.apply(this.state, action, from);
      if (s.error !== undefined) {
        if (from === this.id) this.error(s.error);
        else if (s.error && this.conns[from]) this.conns[from].send({ t: 'err', why: s.error });
        return;
      }
      if (action.type === 'leave') delete this.conns[action.id];
      this.emit(s); this.broadcast();
    }

    async recover(hostSaidBye) {
      if (this.busy || this.dead || this.isHost) return;
      this.busy = true;
      clearInterval(this.timer);
      this.status('انقطع المضيف… جارٍ نقل الإدارة');
      const old = this.conn, oldSlot = this.slot, oldHost = hostSaidBye ? null : this.state.host;
      this.conn = null; old && old.close();
      const order = Room.list(this.state).filter(p => p.id !== oldHost);
      const rank = Math.max(0, order.findIndex(p => p.id === this.id));
      const start = Date.now();
      let claim = (oldSlot + 1) % SLOTS;
      // أولاً: ربما انقطاعنا نحن فقط والمضيف ما زال موجوداً
      let grace = hostSaidBye ? 0 : 3500;
      while (!this.dead && Date.now() - start < 40000) {
        const elapsed = Date.now() - start;
        if (elapsed >= grace + rank * 4000) {
          const found = await this.findHost(1500);
          if (found && await this.tryUse(found)) break;
          try {
            const p = await this.openPeer(this.hostId(claim));
            this.peer.destroy(); this.peer = p;
            this.busy = false;
            this.beHost(claim);
            if (oldHost && this.state.players[oldHost]) this.handle({ type: 'leave', id: oldHost }, this.id);
            else { this.emit(Object.assign({}, this.state, { host: this.id })); this.broadcast(); }
            this.status('');
            return;
          } catch (e) { claim = (claim + 1) % SLOTS; }
        } else {
          const found = await this.findHost(1800);
          if (found && await this.tryUse(found)) break;
          await sleep(500);
        }
      }
      this.busy = false;
      if (!this.conn && !this.dead) { this.h.onClosed('تعذرت استعادة الغرفة'); this.leave(); }
      else this.status('');
    }

    async tryUse(found) {
      try { await this.useHost(found); return true; }
      catch (e) { this.conn = null; return false; }
    }

    dispatch(a) {
      if (this.dead) return;
      if (this.isHost) this.handle(a, this.id);
      else if (this.conn && this.conn.open) this.conn.send({ t: 'act', a });
    }

    leave() {
      if (this.dead) return;
      if (this.isHost && this.state) {
        const s = Room.apply(this.state, { type: 'leave', id: this.id }, this.id);
        Object.values(this.conns).forEach(c => c.open && c.send({ t: 'bye', s }));
      } else if (this.conn && this.conn.open) {
        this.conn.send({ t: 'act', a: { type: 'leave', id: this.id } });
      }
      this.dead = true;
      clearInterval(this.timer);
      const p = this.peer;
      setTimeout(() => p && p.destroy(), 400);
    }
  }

  /* ───────────── Firebase Realtime Database ───────────── */
  // الحالة تُخزَّن كنص JSON وتُعدَّل عبر transaction، والحضور عبر onDisconnect
  class FireNet extends Session {
    async load() {
      const cfg = window.CONFIG.firebase;
      if (!cfg.databaseURL) throw new Error('لم تضبط إعدادات Firebase في js/config.js');
      const v = 'https://www.gstatic.com/firebasejs/10.12.2/';
      if (!window.firebase) await loadScript([v + 'firebase-app-compat.js']);
      if (!window.firebase.database) await loadScript([v + 'firebase-database-compat.js']);
      if (!firebase.apps.length) firebase.initializeApp(cfg);
      this.db = firebase.database();
    }

    ref(path) { return this.db.ref(`lwx/rooms/${this.code}/${path}`); }

    async create(name) {
      await this.load();
      this.code = newCode();
      const r = await this.ref('state').transaction(cur => cur ? undefined : JSON.stringify(Room.create(this.code, this.id, name)));
      if (!r.committed) throw new Error('الرمز مستخدم، أعد المحاولة');
      this.name = name;
      await this.attach();
    }

    async join(code, name) {
      await this.load();
      this.code = code; this.name = name;
      const snap = await this.ref('state').once('value');
      if (!snap.val()) throw new Error('لا توجد غرفة بهذا الرمز');
      this.announce();
      const why = await this.run({ type: 'join', name }, this.id);
      if (why) { this.ref('presence/' + this.id).remove(); throw new Error(why); }
      await this.attach();
    }

    announce() {
      const me = this.ref('presence/' + this.id);
      me.onDisconnect().remove();
      me.set(true);
    }

    async attach() {
      this.missing = {};
      this.present = null;
      this.onValue = snap => { if (snap.val()) { this.emit(JSON.parse(snap.val())); this.check(); } };
      this.onPresence = snap => { this.present = snap.val() || {}; this.check(); };
      this.onConnected = snap => {
        if (!snap.val()) { this.status('انقطع الإنترنت… إعادة الاتصال'); return; }
        this.status('');
        this.announce();
        if (this.state && !this.state.players[this.id]) this.rejoin();
      };
      this.ref('state').on('value', this.onValue);
      this.announce();
      this.ref('presence').on('value', this.onPresence);
      this.db.ref('.info/connected').on('value', this.onConnected);
      this.timer = setInterval(() => this.check(), 2000);
    }

    async rejoin() {
      const why = await this.run({ type: 'join', name: this.name }, this.id);
      if (why) { this.h.onClosed(why); this.leave(); }
    }

    // أي عميل يزيل اللاعبين الغائبين أكثر من 6 ثوانٍ (العملية آمنة للتكرار)
    check() {
      if (!this.state || !this.present || this.dead || !this.present[this.id]) return;
      for (const id of Object.keys(this.state.players)) {
        if (this.present[id]) { delete this.missing[id]; continue; }
        this.missing[id] = this.missing[id] || Date.now();
        if (Date.now() - this.missing[id] > 6000) {
          delete this.missing[id];
          this.run({ type: 'leave', id }, this.id);
        }
      }
    }

    async run(action, from) {
      let why = '';
      try {
        await this.ref('state').transaction(cur => {
          why = '';
          if (cur === null) return cur;
          const s = Room.apply(JSON.parse(cur), action, from);
          if (s.error !== undefined) { why = s.error; return undefined; }
          return JSON.stringify(s);
        }, undefined, false);
      } catch (e) { why = 'تعذر الوصول لقاعدة البيانات، راجع قواعد Firebase'; }
      return why;
    }

    async dispatch(a) {
      if (!this.dead) this.error(await this.run(a, this.id));
    }

    leave() {
      if (this.dead) return;
      this.dead = true;
      clearInterval(this.timer);
      if (this.onValue) {
        this.ref('state').off('value', this.onValue);
        this.ref('presence').off('value', this.onPresence);
        this.db.ref('.info/connected').off('value', this.onConnected);
      }
      const last = this.state && Object.keys(this.state.players).length <= 1;
      this.run({ type: 'leave', id: this.id }, this.id).then(() => {
        this.ref('presence/' + this.id).remove();
        if (last) this.db.ref('lwx/rooms/' + this.code).remove();
      });
    }
  }

  window.Net = {
    async open(handlers, { code, name }) {
      const T = window.CONFIG.transport === 'firebase' ? FireNet : PeerNet;
      const session = new T(handlers);
      try {
        if (code) await session.join(code, name); else await session.create(name);
      } catch (e) {
        session.leave();
        const msg = e.type ? 'تعذر الاتصال بخادم الغرف (' + e.type + ')' : e.message;
        throw new Error(msg);
      }
      return session;
    }
  };
})();
