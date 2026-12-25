'use strict';
// 공학아카데미 테트리스 아케이드 서버 (외부 라이브러리 없이 Node.js만으로 동작)
// 실행: node server.js  →  http://<이 컴퓨터 IP>:3000
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const PORT = +process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.json':'application/json'};

const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { res.writeHead(400); return res.end(); }
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(PUB, p));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': p.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'});
    res.end(d);
  });
});

/* ---------- 최소 WebSocket 구현 ---------- */
const createCore = require('./core');
const SCORE_FILE = path.join(__dirname, 'scores.json');
let saved = [];
try { saved = JSON.parse(fs.readFileSync(SCORE_FILE, 'utf8')); } catch (e) {}
const core = createCore({ scores: saved, onScore: list => fs.writeFile(SCORE_FILE, JSON.stringify(list), () => {}) }), clients = new Set();
class Client {
  constructor(socket) {
    this.socket = socket; this.buf = Buffer.alloc(0); this.frag = [];
    this.alive = true; this.c = core.add(o => this.send(o));
    socket.on('data', d => { this.buf = Buffer.concat([this.buf, d]); this.parse(); });
    socket.on('close', () => this.close());
    socket.on('error', () => this.close());
  }
  parse() {
    for (;;) {
      const b = this.buf; if (b.length < 2) return;
      const fin = !!(b[0] & 0x80), op = b[0] & 0x0f, masked = !!(b[1] & 0x80);
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (len > 65536) { this.socket.destroy(); return; }
      const need = off + (masked ? 4 : 0) + len; if (b.length < need) return;
      let payload = b.subarray(off + (masked ? 4 : 0), need);
      if (masked) { const mk = b.subarray(off, off + 4); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= mk[i & 3]; }
      this.buf = b.subarray(need);
      if (op === 8) { this.socket.end(); return; }
      if (op === 9) { this.write(10, payload); continue; }
      if (op === 10) continue;
      if (op === 0 || op === 1 || op === 2) {
        if (op !== 0) this.frag = [];
        this.frag.push(payload);
        if (fin) { const text = Buffer.concat(this.frag).toString('utf8'); this.frag = []; this.onMessage(text); }
      }
    }
  }
  write(op, payload) {
    if (!this.alive) return;
    const n = payload.length; let h;
    if (n < 126) h = Buffer.from([0x80 | op, n]);
    else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(n, 2); }
    else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
    try { this.socket.write(Buffer.concat([h, payload])); } catch (e) {}
  }
  send(o) { this.write(1, Buffer.from(JSON.stringify(o))); }
  close() {
    if (!this.alive) return;
    this.alive = false; core.drop(this.c); clients.delete(this); try { this.socket.destroy(); } catch (e) {}
  }
  onMessage(text) {
    let m; try { m = JSON.parse(text); } catch (e) { return; }
    if (m && typeof m.t === 'string') core.handle(this.c, m);
  }
}
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const c = new Client(socket); clients.add(c);
  c.send({t: 'rooms', list: core.list()}); c.send({t: 'scores', list: core.top(), rank: -1});
});
setInterval(() => { for (const c of clients) c.write(9, Buffer.alloc(0)); }, 25000);

server.listen(PORT, () => {
  console.log('\n공학아카데미 테트리스 아케이드 서버 실행 중!');
  console.log('  이 컴퓨터:   http://localhost:' + PORT);
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list) if (i.family === 'IPv4' && !i.internal) console.log('  다른 컴퓨터: http://' + i.address + ':' + PORT);
  console.log('\n(종료: Ctrl + C)\n');
});
