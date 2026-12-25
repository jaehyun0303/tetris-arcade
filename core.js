'use strict';
// 🧱 테트리스 대전 규칙(방, 시작, 공격, 탈락, 순위). 접속 방법은 몰라요: 보낼 때 c.send(글)만 불러요.
// 이 파일은 두 곳에서 똑같이 써요 → tetris-arcade/core.js(교실용 server.js), schoolchat/tetris-core.js(인터넷 대전). 한쪽을 고치면 다른 쪽도 똑같이 바꿔 주세요.
const crypto = require('crypto');
// max: 한 방에 몇 명, min: 몇 명부터 시작, wait: 빠른 매칭에서 최소 인원이 모인 뒤 몇 초 더 기다리는지
const MODES = {
  '1v1': { max: 2, min: 2 },
  '2v2': { max: 2, min: 2 },            // 컴퓨터 1대 = 2명 한 팀 (넓은 판 하나)
  team: { max: 4, min: 4, team: true }, // 네 명이 각자 자기 판으로 2 대 2
  ffa: { max: 8, min: 2, wait: 8 }      // 모두가 적! 마지막까지 살아남기
};
const modeOf = (m) => (typeof m === 'string' && Object.prototype.hasOwnProperty.call(MODES, m) ? MODES[m] : null);

module.exports = function createCore({ nameOk = () => true, scores = [], onScore = () => {}, waitScale = 1 } = {}) {
  const clients = new Set(), rooms = new Map();
  let nextId = 1;
  const top = () => scores.slice(0, 20);
  const clean = (s, d) => { const t = (typeof s === 'string' ? s.replace(/[<>]/g, '').trim().slice(0, 16) : '') || d; return nameOk(t) ? t : d; };
  const info = (r) => ({ id: r.id, name: r.name, mode: r.mode, state: r.state, max: MODES[r.mode].max, left: r.at ? Math.max(0, Math.ceil((r.at - Date.now()) / 1000)) : 0, members: r.members.map((m) => ({ name: m.name, ready: m.ready, team: m.team })) });
  const list = () => [...rooms.values()].filter((r) => r.state === 'waiting' && !r.quick && r.members.length < MODES[r.mode].max).map((r) => ({ id: r.id, name: r.name, mode: r.mode, host: r.members[0].name, n: r.members.length, max: MODES[r.mode].max }));
  const all = () => { const l = list(); for (const c of clients) c.send({ t: 'rooms', list: l }); };
  const push = (r) => r.members.forEach((m, i) => m.send({ t: 'room', room: info(r), me: i }));
  const tell = (r, o, not) => { for (const m of r.members) if (m !== not) m.send(o); };
  const size = (r, k) => r.members.filter((m) => m.team === k).length;

  function hush(r) { clearTimeout(r.timer); r.timer = null; r.at = 0; }
  const can = (r) => { const M = MODES[r.mode]; return r.state === 'waiting' && r.members.length >= M.min && r.members.every((m) => m.ready) && (!M.team || (size(r, 0) === 2 && size(r, 1) === 2)); };
  function tryStart(r) {
    const M = MODES[r.mode];
    if (!can(r)) { hush(r); return; }
    if (r.quick && M.wait && r.members.length < M.max) { // 빠른 매칭은 더 들어올 사람을 잠깐 기다려요
      if (!r.timer) { r.at = Date.now() + M.wait * 1000 * waitScale; r.timer = setTimeout(() => { r.timer = null; r.at = 0; if (can(r)) begin(r); }, M.wait * 1000 * waitScale); if (r.timer.unref) r.timer.unref(); }
      return;
    }
    begin(r);
  }
  function begin(r) {
    hush(r); r.state = 'playing';
    r.seats = r.members.map((m, i) => { m.seat = i; return { c: m, name: m.name, team: MODES[r.mode].team ? m.team : i, alive: true, rank: 0, ko: 0, by: -1 }; });
    const seed = crypto.randomBytes(4).readUInt32BE(0), names = r.seats.map((s) => s.name), teams = r.seats.map((s) => s.team);
    r.seats.forEach((s, i) => s.c.send({ t: 'start', seed, you: i, names, teams, mode: r.mode }));
    push(r); all();
  }
  // 한 사람이 탈락했을 때 (gone: 나가서 탈락)
  function out(r, i, gone) {
    const s = r.seats[i]; if (r.state !== 'playing' || !s || !s.alive) return;
    s.rank = new Set(r.seats.filter((x) => x.alive).map((x) => x.team)).size; s.alive = false;
    const k = r.seats[s.by]; if (k && k.team !== s.team) k.ko++; else s.by = -1;
    tell(r, { t: 'out', i, by: s.by, gone: !!gone });
    const left = new Set(r.seats.filter((x) => x.alive).map((x) => x.team));
    if (left.size > 1) return;
    const win = left.size ? [...left][0] : -1;
    if (MODES[r.mode].team) for (const x of r.seats) x.rank = x.team === win ? 1 : 2; else for (const x of r.seats) if (x.alive) x.rank = 1;
    r.state = 'waiting';
    const res = r.seats.map((x) => ({ name: x.name, team: x.team, rank: x.rank, ko: x.ko }));
    for (const m of r.members) { m.ready = false; m.send({ t: 'over', won: r.seats[m.seat].team === win, rank: r.seats[m.seat].rank, res, reason: gone && r.seats.length === 2 ? 'opp_left' : 'ko' }); }
    r.seats = null; push(r); all();
  }
  function join(c, r, ready) { c.team = size(r, 0) <= size(r, 1) ? 0 : 1; r.members.push(c); c.room = r; c.ready = ready; tryStart(r); if (r.state === 'waiting') push(r); all(); }
  function open(c, mode, name, quick) { const r = { id: nextId++, name, mode, state: 'waiting', members: [], quick, seats: null, timer: null, at: 0 }; rooms.set(r.id, r); join(c, r, quick); }
  function leave(c) {
    const r = c.room; if (!r) return;
    c.room = null; c.ready = false; r.members = r.members.filter((m) => m !== c);
    if (!r.members.length) { hush(r); rooms.delete(r.id); }
    else if (r.state === 'playing') out(r, c.seat, true);
    if (r.members.length) { if (r.state === 'waiting') tryStart(r); push(r); }
    c.send({ t: 'room', room: null }); all();
  }

  function handle(c, m) {
    const r = c.room, live = r && r.state === 'playing' && r.seats[c.seat].alive;
    switch (m.t) {
      case 'hello': c.name = clean(m.name, '손님'); break;
      case 'create': if (!r && modeOf(m.mode)) open(c, m.mode, clean(m.name, c.name + '의 방'), false); break;
      case 'join': {
        if (r) return;
        const to = rooms.get(Number(m.id));
        if (!to || to.state !== 'waiting' || to.members.length >= MODES[to.mode].max) { c.send({ t: 'err', msg: '참가할 수 없는 방이에요.' }); return; }
        join(c, to, false); break;
      }
      case 'quick': {
        const M = modeOf(m.mode); if (r || !M) return;
        const fit = (x) => x.mode === m.mode && x.state === 'waiting' && x.members.length < M.max;
        const to = [...rooms.values()].find((x) => fit(x) && (x.quick || M.max === 2));
        if (to) { if (M.max === 2) to.members[0].ready = true; join(c, to, true); } else open(c, m.mode, '빠른 매칭', true);
        break;
      }
      case 'leave': leave(c); break;
      case 'ready': if (r && r.state === 'waiting') { c.ready = !!m.v; tryStart(r); if (r.state === 'waiting') push(r); } break;
      case 'team': // 팀 바꾸기: 네 명이 다 찼을 때도 자리를 바꿀 수 있게 잠깐 3명까지 돼요
        if (r && r.state === 'waiting' && MODES[r.mode].team && size(r, 1 - c.team) < 3) { c.team = 1 - c.team; c.ready = false; tryStart(r); push(r); } break;
      case 'state': if (live && m.s && typeof m.s === 'object') tell(r, { t: 'state', i: c.seat, s: m.s }, c); break;
      case 'attack': {
        if (!live) return;
        const n = Math.max(1, Math.min(20, m.n | 0)), me = r.seats[c.seat], foes = r.seats.filter((s) => s.alive && s.team !== me.team); if (!foes.length) return;
        const s = foes[Math.floor(Math.random() * foes.length)], i = r.seats.indexOf(s); s.by = c.seat; // 여럿이면 그때그때 아무에게나 가요
        s.c.send({ t: 'attack', n, i: c.seat }); if (r.seats.length > 2) tell(r, { t: 'hit', i: c.seat, to: i, n }, s.c);
        break;
      }
      case 'dead': if (live) out(r, c.seat, false); break;
      case 'list': c.send({ t: 'rooms', list: list() }); break;
      case 'score': {
        const score = m.score | 0, lines = m.lines | 0, now = Date.now();
        if (score <= 0 || score > 5e6 || lines < 0 || lines > 5000 || now - c.scored < 3000) return;
        c.scored = now;
        const e = { name: clean(m.name, '손님'), score, lines, date: now };
        scores.push(e); scores.sort((a, b) => b.score - a.score); scores.splice(100);
        const rank = scores.indexOf(e);
        c.send({ t: 'scores', list: top(), rank });
        if (rank >= 0) onScore(scores);
        if (rank >= 0 && rank < 20) for (const o of clients) if (o !== c) o.send({ t: 'scores', list: top(), rank: -1 });
        break;
      }
    }
  }
  return {
    clients, handle, top, list,
    add(send) { const c = { send, name: '손님', room: null, ready: false, team: 0, seat: 0, scored: 0 }; clients.add(c); return c; },
    drop(c) { c.send = () => {}; leave(c); clients.delete(c); }
  };
};
