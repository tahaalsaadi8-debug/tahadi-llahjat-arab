// «من يفهم لهجة الثاني؟» — سيرفر Node بدون مكتبات خارجية
// node server.js   (PORT, ADMIN_KEY من متغيرات البيئة)
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { COUNTRIES } = require("./data");

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const Q_PER_SIDE = 5;
const Q_TIME_MS = 10000;
const GRACE_MS = 1500;          // سماحية تأخير الشبكة
const REVEAL_MS = 3500;         // وقت عرض الجواب الصحيح والمثال
const ONLINE_WINDOW_MS = 45000; // يعتبر متصل لو نبض خلال 45 ثانية
const AWAY_MS = 12000;          // الخصم ما رد خلال 12 ثانية → «الخصم انقطع؟»
const GONE_MS = 60000;          // دقيقة كاملة → الغرفة تنتهي
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
// طابور اللعب أونلاين (قابلة للتعديل من البيئة عشان الاختبار)
const QUEUE_STALE_MS = Number(process.env.QUEUE_STALE_MS) || 30000; // ما سأل خلال 30 ثانية → يطلع من الطابور
const SAME_AFTER_MS = Number(process.env.SAME_AFTER_MS) || 20000;   // بعد 20 ثانية نعرض «العب ضد نفس الدولة»
const MATCHED_KEEP_MS = 60000;                                       // التذكرة المطابقة تنحفظ دقيقة لين يستلمها صاحبها

const BY_ID = Object.fromEntries(COUNTRIES.map(c => [c.id, c]));
const INDEX_HTML = path.join(__dirname, "public", "index.html");

// ───────── الحالة في الذاكرة ─────────
const stats = {
  startedAt: Date.now(), visits: 0, uniques: new Set(), apiCalls: 0,
  matches: { cpu: 0, local: 0, room: 0, online: 0 }, roomsCreated: 0, roomsJoined: 0,
  queueJoins: 0, onlinePairs: 0, pairs: {}, daily: {}
};
const board = Object.fromEntries(COUNTRIES.map(c => [c.id, { matches: 0, wins: 0, draws: 0, points: 0, correct: 0, asked: 0 }]));
const online = new Map(); // cid → lastSeen
const rooms = new Map();  // code → room
const queue = new Map();  // ticket → waiter

const today = () => new Date().toISOString().slice(0, 10);
function bumpDaily(key) {
  const d = (stats.daily[today()] ||= { visits: 0, matches: 0 });
  d[key]++;
  const days = Object.keys(stats.daily).sort();
  while (days.length > 30) delete stats.daily[days.shift()];
}

// ───────── الأسئلة ─────────
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function makeQuiz(countryId, n = Q_PER_SIDE) {
  const c = BY_ID[countryId];
  return shuffle(c.words.slice()).slice(0, n).map(w => {
    const [cat, word, correct, w1, w2, w3, example] = w;
    const options = shuffle([correct, w1, w2, w3]);
    return { cat, word, options, answer: options.indexOf(correct), correct, example, country: c.id };
  });
}
const publicQ = q => ({ cat: q.cat, word: q.word, options: q.options, country: q.country });
// النقاط: 10 لكل جواب صح + 1 لو جاوبت خلال 4 ثوانٍ (الفهم يغلب دايماً السرعة)
const pointsFor = (ok, ms) => ok ? 10 + (ms <= 4000 ? 1 : 0) : 0;

// ───────── لوحة الصدارة ─────────
function recordMatch(mode, a, b) {
  // a, b: { country, points, correct }
  stats.matches[mode]++;
  bumpDaily("matches");
  const key = [a.country, b.country].sort().join("-");
  stats.pairs[key] = (stats.pairs[key] || 0) + 1;
  for (const [me, other] of [[a, b], [b, a]]) {
    const r = board[me.country];
    r.matches++; r.points += me.points; r.correct += me.correct; r.asked += Q_PER_SIDE;
    if (me.points > other.points) r.wins++;
    else if (me.points === other.points) r.draws++;
  }
}
function boardView() {
  return COUNTRIES.map(c => ({ id: c.id, name: c.name, flag: c.flag, ...board[c.id],
    understand: board[c.id].asked ? Math.round(100 * board[c.id].correct / board[c.id].asked) : null }))
    .sort((x, y) => y.wins - x.wins || y.points - x.points || y.matches - x.matches);
}
function onlineCount() {
  const now = Date.now();
  for (const [k, t] of online) if (now - t > ONLINE_WINDOW_MS) online.delete(k);
  return online.size;
}

// ───────── غرف تحدي الصديق ─────────
function newCode() {
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code;
  do { code = Array.from({ length: 5 }, () => A[crypto.randomInt(A.length)]).join(""); } while (rooms.has(code));
  return code;
}
const token = () => crypto.randomBytes(12).toString("hex");
const cleanName = (s, fallback) => (String(s || "").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 18)) || fallback;

function newPlayer(name, country, fallback) {
  return { token: token(), name: cleanName(name, fallback), country, lastSeen: Date.now(),
    qi: 0, qStart: 0, answers: [], points: 0, correct: 0, done: false, rematch: false };
}
function startRound(room) {
  const h = room.host, g = room.guest;
  // كل لاعب يجاوب كلمات لهجة خصمه
  h.quiz = makeQuiz(g.country); g.quiz = makeQuiz(h.country);
  const startAt = Date.now() + 3500; // عدّ تنازلي 3 ثواني
  for (const p of [h, g]) Object.assign(p, { qi: 0, qStart: startAt, answers: [], points: 0, correct: 0, done: false, rematch: false });
  room.status = "playing"; room.startAt = startAt; room.round++; room.recorded = false;
}
// لو اللاعب ما جاوب خلال الوقت، نسجل عليه «فات الوقت» تلقائياً
function autoTimeout(p, now) {
  while (!p.done && p.quiz && now > p.qStart + Q_TIME_MS + GRACE_MS) {
    p.answers.push({ choice: -1, ok: false, ms: Q_TIME_MS, pts: 0 });
    p.qStart += Q_TIME_MS + GRACE_MS + REVEAL_MS; // وقت عرض الجواب
    advance(p);
  }
}
function advance(p) {
  p.qi++;
  if (p.qi >= p.quiz.length) p.done = true;
}
function tick(room) {
  const now = Date.now();
  if (room.status === "playing") {
    for (const p of [room.host, room.guest]) if (now - p.lastSeen < AWAY_MS) autoTimeout(p, now);
    if (room.host.done && room.guest.done) {
      room.status = "done";
      if (!room.recorded) {
        room.recorded = true;
        recordMatch(room.mode === "online" ? "online" : "room", room.host, room.guest);
      }
    }
  }
  const lastAny = Math.max(room.host.lastSeen, room.guest ? room.guest.lastSeen : 0);
  if (room.status !== "abandoned") {
    const other = room.guest ? Math.min(room.host.lastSeen, room.guest.lastSeen) : room.host.lastSeen;
    if ((room.status === "playing" || room.status === "done") && now - other > GONE_MS) room.status = "abandoned";
    if (room.status === "waiting" && now - room.host.lastSeen > GONE_MS * 3) room.status = "abandoned";
  }
  if (now - lastAny > ROOM_TTL_MS) rooms.delete(room.code);
}
setInterval(() => { for (const r of rooms.values()) tick(r); pruneQueue(); onlineCount(); }, 5000).unref();

// ───────── طابور اللعب أونلاين ─────────
// كل لاعب ينتظر بتذكرة. نطابقه مع أول منتظر من دولة ثانية.
// نفس الدولة: ما نطابق إلا لو الاثنين ضغطوا «العب ضد نفس الدولة» (بعد 20 ثانية انتظار).
// ما يتطابق لاعب مع نفسه (نفس pid)، والمنتظر اللي ما سأل 30 ثانية يطلع.
function pruneQueue() {
  const now = Date.now();
  for (const [t, w] of queue) {
    if (w.status === "waiting" && now - w.lastSeen > QUEUE_STALE_MS) queue.delete(t);
    else if (w.status === "matched" && now - w.matchedAt > MATCHED_KEEP_MS) queue.delete(t);
  }
}
const waiters = () => [...queue.values()].filter(w => w.status === "waiting").sort((x, y) => x.joinedAt - y.joinedAt);
function canPair(a, b) {
  if (a === b || a.pid === b.pid) return false;
  if (a.country !== b.country) return true;
  return a.acceptSame && b.acceptSame;
}
function tryPair() {
  pruneQueue();
  const list = waiters();
  for (let i = 0; i < list.length; i++) {
    const a = list[i]; if (a.status !== "waiting") continue;
    // نفضّل دولة مختلفة: ندور عليها أول، وبعدين نفس الدولة لو الاثنين موافقين
    const b = list.find(x => x !== a && x.status === "waiting" && x.pid !== a.pid && x.country !== a.country)
      || list.find(x => x !== a && x.status === "waiting" && canPair(a, x));
    if (!b) continue;
    if (rooms.size > 3000) return;
    const code = newCode();
    const host = newPlayer(a.name, a.country, "لاعب");
    const guest = newPlayer(b.name, b.country, "لاعب");
    const room = { code, mode: "online", status: "waiting", round: 0, created: Date.now(), host, guest, guestCountry: b.country };
    rooms.set(code, room);
    startRound(room);
    const now = Date.now();
    Object.assign(a, { status: "matched", matchedAt: now, match: { code, token: host.token } });
    Object.assign(b, { status: "matched", matchedAt: now, match: { code, token: guest.token } });
    stats.onlinePairs++;
  }
}
function queueView(w) {
  if (w.status === "matched") return { status: "matched", code: w.match.code, token: w.match.token };
  const now = Date.now();
  const others = waiters().filter(x => x !== w && x.pid !== w.pid);
  const same = others.filter(x => x.country === w.country);
  return { status: "waiting", waited: now - w.joinedAt, sameAfter: SAME_AFTER_MS,
    waiting: others.length + 1, online: onlineCount(), acceptSame: w.acceptSame,
    sameAvailable: same.length > 0 && now - w.joinedAt >= SAME_AFTER_MS,
    sameReady: same.some(x => x.acceptSame) };
}

function playerView(p, revealAll) {
  if (!p) return null;
  return { name: p.name, country: p.country, points: p.points, correct: p.correct,
    qi: p.qi, done: p.done, rematch: p.rematch,
    away: Date.now() - p.lastSeen > AWAY_MS,
    answers: p.answers.map(a => a.ok),
    recap: revealAll && p.quiz ? p.quiz.map((q, i) => ({ word: q.word, correct: q.correct, example: q.example,
      picked: p.answers[i] ? (p.answers[i].choice >= 0 ? q.options[p.answers[i].choice] : null) : null,
      ok: p.answers[i] ? p.answers[i].ok : false })) : undefined };
}
function roomState(room, me) {
  const isHost = me === room.host;
  const opp = isHost ? room.guest : room.host;
  const now = Date.now();
  const s = { code: room.code, mode: room.mode || "room", status: room.status, round: room.round, role: isHost ? "host" : "guest",
    now, startAt: room.startAt, qTime: Q_TIME_MS,
    me: playerView(me, room.status === "done"), opp: playerView(opp, room.status === "done"),
    hostCountry: room.host.country, guestCountry: room.guestCountry };
  if (room.status === "playing" && me.quiz && !me.done) {
    s.q = { index: me.qi, total: me.quiz.length, start: me.qStart, ...publicQ(me.quiz[me.qi]) };
  }
  return s;
}

// ───────── أدوات HTTP ─────────
const SEC_HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", "X-Frame-Options": "DENY" };
function send(res, code, body, type = "application/json; charset=utf-8", extra = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", ...SEC_HEADERS, ...extra });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0, chunks = [];
    req.on("data", c => { size += c.length; if (size > 8192) { reject(new Error("big")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(new Error("json")); } });
    req.on("error", reject);
  });
}
const ipOf = req => (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "?";
const hits = new Map(); // تحديد معدل بسيط
function limited(req, bucket, max, windowMs) {
  const k = bucket + ":" + ipOf(req), now = Date.now();
  let h = hits.get(k);
  if (!h || now - h.t > windowMs) h = { t: now, n: 0 };
  h.n++; hits.set(k, h);
  if (hits.size > 20000) hits.clear();
  return h.n > max;
}
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const validCountry = id => typeof id === "string" && Object.prototype.hasOwnProperty.call(BY_ID, id);

// ───────── المسارات ─────────
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  const M = req.method;

  if (M === "GET" && (p === "/" || p === "/index.html" || /^\/r\/[A-Z0-9]{5}$/i.test(p))) {
    stats.visits++; bumpDaily("visits");
    return fs.readFile(INDEX_HTML, (err, buf) => err ? send(res, 500, "index missing", "text/plain")
      : send(res, 200, buf, "text/html; charset=utf-8", { "Cache-Control": "no-cache" }));
  }
  if (M === "GET" && p === "/og.jpg") {
    return fs.readFile(path.join(__dirname, "public", "og.jpg"), (err, buf) => err ? send(res, 404, "not found", "text/plain")
      : send(res, 200, buf, "image/jpeg", { "Cache-Control": "public, max-age=86400" }));
  }
  if (M === "GET" && p === "/healthz") return send(res, 200, { ok: true });
  if (p === "/admin") return adminPage(req, res, url);
  if (!p.startsWith("/api/")) return send(res, 404, { error: "مو موجود" });

  stats.apiCalls++;
  if (limited(req, "api", 600, 60000)) return send(res, 429, { error: "شوي شوي، حاول بعد دقيقة" });

  // البيانات الأساسية
  if (M === "GET" && p === "/api/countries") {
    return send(res, 200, COUNTRIES.map(c => ({ id: c.id, name: c.name, flag: c.flag,
      dialect: c.dialect, note: c.note || "", count: c.words.length })));
  }
  if (M === "GET" && p === "/api/board") {
    const cid = url.searchParams.get("cid");
    if (cid && /^[a-z0-9]{8,32}$/i.test(cid)) { online.set(cid, Date.now()); stats.uniques.add(cid); }
    return send(res, 200, { board: boardView(), online: onlineCount() });
  }
  // أسئلة للأوضاع المحلية (ضد الكمبيوتر / نفس الجهاز)
  if (M === "GET" && p === "/api/quiz") {
    const c = url.searchParams.get("country");
    if (!validCountry(c)) return send(res, 400, { error: "اختر دولة صحيحة" });
    return send(res, 200, { questions: makeQuiz(c) });
  }
  if (M === "POST" && p === "/api/result") {
    if (limited(req, "result", 40, 3600000)) return send(res, 429, { error: "كثير مباريات! خذ استراحة" });
    let b; try { b = await readBody(req); } catch { return send(res, 400, { error: "طلب غلط" }); }
    const ok = x => x && validCountry(x.country) && Number.isInteger(x.correct) && x.correct >= 0 && x.correct <= Q_PER_SIDE
      && Number.isInteger(x.points) && x.points >= x.correct * 10 && x.points <= x.correct * 11;
    if (!["cpu", "local"].includes(b.mode) || !ok(b.a) || !ok(b.b)) return send(res, 400, { error: "نتيجة غير صالحة" });
    recordMatch(b.mode, b.a, b.b);
    return send(res, 200, { ok: true });
  }

  // اللعب أونلاين: الطابور
  if (M === "POST" && p === "/api/queue") {
    if (limited(req, "queue", 60, 600000)) return send(res, 429, { error: "دخلت الطابور كثير، انتظر شوي" });
    let b; try { b = await readBody(req); } catch { return send(res, 400, { error: "طلب غلط" }); }
    if (!validCountry(b.country)) return send(res, 400, { error: "اختر دولتك" });
    const pid = typeof b.pid === "string" && /^[a-z0-9]{8,32}$/i.test(b.pid) ? b.pid : token();
    if (queue.size > 5000) return send(res, 503, { error: "السيرفر مزحوم، جرب بعد شوي" });
    // نفس اللاعب دخل مرة ثانية (تبويب ثاني أو تحديث): نشيل تذكرته القديمة
    for (const [t, w] of queue) if (w.pid === pid && w.status === "waiting") queue.delete(t);
    const now = Date.now();
    const w = { ticket: token(), pid, name: cleanName(b.name, BY_ID[b.country].name), country: b.country,
      joinedAt: now, lastSeen: now, acceptSame: false, status: "waiting", match: null, matchedAt: 0 };
    queue.set(w.ticket, w);
    online.set("q:" + pid, now); stats.queueJoins++;
    tryPair();
    return send(res, 200, { ticket: w.ticket, ...queueView(w) });
  }
  let qm = p.match(/^\/api\/queue\/([a-f0-9]{24})(?:\/(leave|same))?$/);
  if (qm) {
    const action = qm[2] || "state";
    const wantMethod = action === "state" ? "GET" : "POST";
    if (M !== wantMethod) return send(res, 405, { error: "طريقة الطلب غلط" }, undefined, { Allow: wantMethod });
    pruneQueue();
    const w = queue.get(qm[1]);
    if (!w) return send(res, 404, { error: "انتهى انتظارك، ادخل الطابور من جديد" });
    if (action === "leave") {
      queue.delete(w.ticket);
      return send(res, 200, { ok: true });
    }
    w.lastSeen = Date.now(); online.set("q:" + w.pid, w.lastSeen);
    if (action === "same" && w.status === "waiting") w.acceptSame = true;
    tryPair();
    return send(res, 200, queueView(w));
  }

  // غرف تحدي الصديق
  if (M === "POST" && p === "/api/room") {
    if (limited(req, "room", 30, 600000)) return send(res, 429, { error: "سويت غرف كثير، انتظر شوي" });
    let b; try { b = await readBody(req); } catch { return send(res, 400, { error: "طلب غلط" }); }
    if (!validCountry(b.hostCountry) || !validCountry(b.guestCountry)) return send(res, 400, { error: "اختر الدولتين" });
    if (rooms.size > 3000) return send(res, 503, { error: "السيرفر مزحوم، جرب بعد شوي" });
    const code = newCode();
    const host = newPlayer(b.name, b.hostCountry, "المضيف");
    rooms.set(code, { code, status: "waiting", round: 0, created: Date.now(), host, guest: null, guestCountry: b.guestCountry });
    stats.roomsCreated++;
    return send(res, 200, { code, token: host.token });
  }
  let m = p.match(/^\/api\/room\/([A-Z0-9]{5})(?:\/(join|state|answer|rematch|leave))?$/i);
  if (m) {
    const room = rooms.get(m[1].toUpperCase());
    const action = m[2] || "info";
    const wantMethod = ["join", "answer", "rematch", "leave"].includes(action) ? "POST" : "GET";
    if (M !== wantMethod) return send(res, 405, { error: "طريقة الطلب غلط" }, undefined, { Allow: wantMethod });
    if (!room) return send(res, 404, { error: "الغرفة مو موجودة أو انتهت" });
    tick(room);
    if (M === "GET" && action === "info") {
      return send(res, 200, { code: room.code, status: room.status, hostName: room.host.name,
        hostCountry: room.host.country, guestCountry: room.guestCountry, full: !!room.guest });
    }
    if (M === "POST" && action === "join") {
      let b; try { b = await readBody(req); } catch { return send(res, 400, { error: "طلب غلط" }); }
      if (room.status === "abandoned") return send(res, 410, { error: "الغرفة انتهت" });
      if (room.guest) return send(res, 409, { error: "الغرفة فيها لاعبين خلاص" });
      room.guest = newPlayer(b.name, room.guestCountry, "الضيف");
      stats.roomsJoined++;
      startRound(room);
      return send(res, 200, { token: room.guest.token });
    }
    // باقي العمليات تحتاج توكن
    const tk = url.searchParams.get("token") || req.headers["x-token"];
    const me = room.host.token === tk ? room.host : room.guest && room.guest.token === tk ? room.guest : null;
    if (!me) return send(res, 403, { error: "مو لاعب في هالغرفة" });
    me.lastSeen = Date.now();
    online.set("room:" + me.token.slice(0, 10), me.lastSeen);

    if (M === "GET" && action === "state") { tick(room); return send(res, 200, roomState(room, me)); }
    if (M === "POST" && action === "answer") {
      let b; try { b = await readBody(req); } catch { return send(res, 400, { error: "طلب غلط" }); }
      if (room.status !== "playing" || me.done) return send(res, 409, { error: "مو وقت الجواب" });
      autoTimeout(me, Date.now());
      if (me.done || b.index !== me.qi) return send(res, 409, { error: "السؤال تغير", state: roomState(room, me) });
      const q = me.quiz[me.qi];
      const now = Date.now();
      if (now < me.qStart - 300) return send(res, 409, { error: "لسه ما بدأ" });
      const ms = Math.max(0, Math.min(Q_TIME_MS, now - me.qStart));
      const choice = Number.isInteger(b.choice) && b.choice >= 0 && b.choice < 4 ? b.choice : -1;
      const ok = choice === q.answer;
      const pts = pointsFor(ok, ms);
      me.answers.push({ choice, ok, ms, pts });
      me.points += pts; if (ok) me.correct++;
      me.qStart = now + REVEAL_MS; // وقت قراءة الجواب والمثال قبل السؤال اللي بعده
      advance(me);
      tick(room);
      return send(res, 200, { ok, answer: q.answer, correct: q.correct, example: q.example, pts, points: me.points, next: me.qStart });
    }
    if (M === "POST" && action === "rematch") {
      if (room.status !== "done") return send(res, 409, { error: "المباراة ما خلصت" });
      me.rematch = true;
      if (room.host.rematch && room.guest && room.guest.rematch) startRound(room);
      return send(res, 200, roomState(room, me));
    }
    if (M === "POST" && action === "leave") {
      if (room.status !== "done") room.status = "abandoned";
      me.lastSeen = 0;
      return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { error: "مو موجود" });
}

// ───────── لوحة الإدارة ─────────
function adminPage(req, res, url) {
  if (!ADMIN_KEY) return send(res, 403, "ADMIN_KEY مو مضبوط. شغّل السيرفر مع ADMIN_KEY=...", "text/plain; charset=utf-8");
  const given = url.searchParams.get("key") || "";
  const a = Buffer.from(given), b = Buffer.from(ADMIN_KEY);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    if (limited(req, "admin", 20, 600000)) return send(res, 429, "انتظر شوي", "text/plain; charset=utf-8");
    return send(res, 401, "مفتاح غلط", "text/plain; charset=utf-8");
  }
  const totalM = stats.matches.cpu + stats.matches.local + stats.matches.room + stats.matches.online;
  const inQueue = waiters().length;
  const up = Math.round((Date.now() - stats.startedAt) / 60000);
  const pairs = Object.entries(stats.pairs).sort((x, y) => y[1] - x[1]).slice(0, 10)
    .map(([k, n]) => `<tr><td>${k.split("-").map(id => esc(BY_ID[id].flag) + " " + esc(BY_ID[id].name)).join(" ضد ")}</td><td>${n}</td></tr>`).join("");
  const days = Object.entries(stats.daily).sort().reverse()
    .map(([d, v]) => `<tr><td>${d}</td><td>${v.visits}</td><td>${v.matches}</td></tr>`).join("");
  const rows = boardView().map(r => `<tr><td>${esc(r.flag)} ${esc(r.name)}</td><td>${r.matches}</td><td>${r.wins}</td><td>${r.draws}</td><td>${r.points}</td><td>${r.understand ?? "—"}${r.understand != null ? "٪" : ""}</td></tr>`).join("");
  const activeRooms = [...rooms.values()].filter(r => r.status === "playing" || r.status === "waiting").length;
  const html = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>إحصائيات · من يفهم لهجة الثاني؟</title>
<style>body{font-family:system-ui,"Segoe UI",Tahoma,sans-serif;background:#E8EDF2;color:#1E2230;margin:0;padding:20px;line-height:1.6}
main{max-width:860px;margin:auto}h1{font-size:1.4rem;margin:0 0 4px}p.s{color:#4A5164;margin:0 0 18px}
.k{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:22px}
.k div{background:#fff;border:1px solid #C9D2DD;border-radius:10px;padding:12px}.k b{display:block;font-size:1.6rem;color:#1D3270}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;margin-bottom:22px}
th,td{padding:8px 10px;border-bottom:1px solid #E1E6EC;text-align:right}th{background:#1D3270;color:#fff;font-weight:600}h2{font-size:1.05rem}</style>
<main><h1>إحصائيات اللعبة</h1><p class="s">من آخر تشغيل قبل ${up} دقيقة. البيانات في الذاكرة وتنمسح مع إعادة التشغيل.</p>
<div class="k"><div>زيارات<b>${stats.visits}</b></div><div>زوار مميزين<b>${stats.uniques.size}</b></div><div>متصلين الحين<b>${onlineCount()}</b></div>
<div>مباريات<b>${totalM}</b></div><div>أونلاين<b>${stats.matches.online}</b></div><div>دخلوا الطابور<b>${stats.queueJoins}</b></div><div>ينتظرون الحين<b>${inQueue}</b></div><div>ضد الكمبيوتر<b>${stats.matches.cpu}</b></div><div>نفس الجهاز<b>${stats.matches.local}</b></div>
<div>تحدي صديق<b>${stats.matches.room}</b></div><div>غرف انفتحت<b>${stats.roomsCreated}</b></div><div>غرف اكتملت<b>${stats.roomsJoined}</b></div><div>غرف شغالة<b>${activeRooms}</b></div></div>
<h2>الدول</h2><table><tr><th>الدولة</th><th>مباريات</th><th>فوز</th><th>تعادل</th><th>نقاط</th><th>نسبة الفهم</th></tr>${rows}</table>
<h2>أكثر المواجهات</h2><table><tr><th>المواجهة</th><th>مرات</th></tr>${pairs || '<tr><td colspan="2">ما فيه مباريات للحين</td></tr>'}</table>
<h2>آخر الأيام</h2><table><tr><th>اليوم</th><th>زيارات</th><th>مباريات</th></tr>${days || '<tr><td colspan="3">—</td></tr>'}</table></main></html>`;
  return send(res, 200, html, "text/html; charset=utf-8");
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(err => { console.error(err); if (!res.headersSent) send(res, 500, { error: "صار خطأ، جرب مرة ثانية" }); });
});
server.requestTimeout = 15000;
if (require.main === module) {
  server.listen(PORT, () => console.log(`من يفهم لهجة الثاني؟ → http://localhost:${PORT}`));
}
module.exports = { server, makeQuiz, pointsFor, QUEUE_STALE_MS, SAME_AFTER_MS };
