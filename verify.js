// تحقق شامل: يشغّل السيرفر على بورت اختبار ويجرب كل المسارات المهمة
// node verify.js
"use strict";
process.env.ADMIN_KEY = "test-admin-key";
// أوقات الطابور مختصرة للاختبار فقط (الإنتاج: 30 ثانية و20 ثانية)
process.env.QUEUE_STALE_MS = "1500";
process.env.SAME_AFTER_MS = "700";
const assert = require("assert");
const { server } = require("./server");
const PORT = 3999;
const B = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function j(path, body) {
  const r = await fetch(B + path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, d };
}
const ok = (m) => console.log("  ✓ " + m);
const boardOf = async id => (await j("/api/board")).d.board.find(x => x.id === id);

// يلعب مباراة كاملة 5+5 بين توكنين في غرفة (لازم الحالة playing)
async function playMatch(code, ht, gt) {
  let st = (await j(`/api/room/${code}/state?token=${ht}`)).d;
  assert.equal(st.status, "playing", JSON.stringify(st));
  await sleep(Math.max(0, st.startAt - st.now) + 50);
  for (let i = 0; i < 5; i++) {
    for (const [tk, pickRight] of [[ht, true], [gt, i % 2 === 0]]) {
      const s = (await j(`/api/room/${code}/state?token=${tk}`)).d;
      assert(s.q && s.q.index === i, "سؤال غلط: " + JSON.stringify(s.q));
      const wait = s.q.start - s.now; if (wait > 0) await sleep(wait + 30);
      const res = await j(`/api/room/${code}/answer?token=${tk}`, { index: i, choice: pickRight ? 0 : 1 });
      assert.equal(res.status, 200, JSON.stringify(res.d));
      assert(typeof res.d.example === "string" && res.d.example.length > 0);
    }
    const s2 = (await j(`/api/room/${code}/state?token=${gt}`)).d; assert.equal(s2.opp.qi, i + 1);
  }
  st = (await j(`/api/room/${code}/state?token=${ht}`)).d;
  assert.equal(st.status, "done"); assert.equal(st.me.recap.length, 5); assert.equal(st.opp.recap.length, 5);
  return st;
}

server.listen(PORT, async () => {
  try {
    console.log("تحقق السيرفر على " + B);
    let r = await fetch(B + "/"); const html = await r.text();
    assert.equal(r.status, 200); assert(html.includes('dir="rtl"') && html.includes("og:title")); ok("GET / → 200 مع RTL وog meta");
    assert(html.includes("العب أونلاين")); ok("الواجهة فيها زر «العب أونلاين»");
    r = await fetch(B + "/r/ABCDE"); assert.equal(r.status, 200); ok("GET /r/CODE يرجع الصفحة");

    assert(html.includes("١٥ لهجة") && !html.includes("١٢ لهجة")); ok("نص الرئيسية: «١٥ لهجة»");
    // مزح النتيجة: لكل دولة ٢+ سطر فوز و٢+ خسارة، والحالات الخاصة موجودة، وكل سطر عنوان + سطر ثاني
    {
      const m = html.match(/<script type="application\/json" id="banterData">([\s\S]*?)<\/script>/); assert(m, "banterData ناقص");
      const BT = JSON.parse(m[1]), ids = require("./data").COUNTRIES.map(x => x.id);
      assert.equal(ids.length, 15);
      for (const id of ids) {
        assert(BT.dem[id], "نسبة ناقصة: " + id);
        assert(BT.win[id] && BT.win[id].length >= 2, "فوز ناقص: " + id);
        assert(BT.lose[id] && BT.lose[id].length >= 2, "خسارة ناقصة: " + id);
      }
      const all = [...Object.values(BT.win).flat(), ...Object.values(BT.lose).flat()];
      for (const k of ["perfect", "closeWin", "zero", "closeLose", "draw"]) { assert(BT[k].length >= 2, "حالة ناقصة: " + k); all.push(...BT[k]); }
      assert(all.every(l => Array.isArray(l) && l.length === 2 && l.every(t => typeof t === "string" && t.trim() && !/\{(?!o\}|c\}|d\}|me\})/.test(t))));
      assert(html.includes('id="banter"') && html.includes('id="vsTease"'));
      ok(`مزح النتيجة: ${ids.length} دولة، ${all.length} سطر، والحالات الخاصة (٥/٥، بشعرة، صفر، تعادل)`);
    }
    const c = await j("/api/countries"); assert.equal(c.d.length, 15); assert(c.d.every(x => x.count >= 15)); ok("15 دولة، كل وحدة 15+ كلمة");
    // الشام انفصلت لأربع دول، كل وحدة علم واحد و15+ كلمة، وما فيه كلمة مكررة بين بنوكها
    assert(!c.d.some(x => x.id === "sham")); assert.equal(new Set(c.d.map(x => x.id)).size, 15);
    const { COUNTRIES } = require("./data");
    const LEV = { sy: "سوريا", lb: "لبنان", jo: "الأردن", ps: "فلسطين" }, levSeen = new Map();
    for (const [id, name] of Object.entries(LEV)) {
      const x = c.d.find(y => y.id === id); assert(x, "ناقصة: " + id);
      assert.equal(x.name, name); assert(x.count >= 15, `${name}: ${x.count}`);
      assert.equal(Array.from(x.flag).length, 2, `${name}: علم واحد بس`); assert(!("flagShort" in x));
      for (const w of COUNTRIES.find(y => y.id === id).words) {
        assert(!levSeen.has(w[1]), `«${w[1]}» مكررة في ${name} و${levSeen.get(w[1])}`); levSeen.set(w[1], name);
      }
      const lq = await j("/api/quiz?country=" + id); assert.equal(lq.status, 200); assert.equal(lq.d.questions.length, 5);
    }
    ok(`سوريا ولبنان والأردن وفلسطين موجودة (${Object.keys(LEV).map(id => c.d.find(y => y.id === id).count).join("/")} كلمة)، ما فيه "sham"، وما فيه كلمة مكررة بينهم`);
    assert.equal((await j("/api/quiz?country=sham")).status, 400); ok("sham → 400");
    assert.equal((await j("/api/board")).d.board.length, 15); ok("لوحة الصدارة فيها 15 دولة");
    const q = await j("/api/quiz?country=om"); assert.equal(q.d.questions.length, 5);
    assert(q.d.questions.every(x => x.options.length === 4 && x.options[x.answer] === x.correct)); ok("quiz: 5 أسئلة، 4 خيارات، الجواب صحيح");
    assert.equal((await j("/api/quiz?country=zz")).status, 400); ok("دولة غلط → 400");

    // محاكاة مباراة ضد الكمبيوتر: اللاعب (سعودي) يجاوب 5 عُمانية، الكمبيوتر يجاوب 5 سعودية
    const me = (await j("/api/quiz?country=om")).d.questions, cpu = (await j("/api/quiz?country=sa")).d.questions;
    let a = { country: "sa", points: 0, correct: 0 }, b = { country: "om", points: 0, correct: 0 };
    me.forEach((x, i) => { if (i < 4) { a.correct++; a.points += 10 + (i < 2 ? 1 : 0); } });
    const acc = 0.62; cpu.forEach(() => { if (Math.random() < acc) { b.correct++; b.points += 10; } });
    r = await j("/api/result", { mode: "cpu", a, b }); assert.equal(r.status, 200);
    assert.equal((await j("/api/result", { mode: "cpu", a: { country: "sa", points: 999, correct: 5 }, b })).status, 400); ok(`مباراة ضد الكمبيوتر انسجلت (${a.correct}/5 ضد ${b.correct}/5)، والنتيجة المزورة انرفضت`);
    let bd = await j("/api/board?cid=testclient123"); const sa = bd.d.board.find(x => x.id === "sa");
    assert.equal(sa.matches, 1); assert(bd.d.online >= 1); ok(`لوحة الصدارة: السعودية مباريات=${sa.matches} فوز=${sa.wins} نقاط=${sa.points}، متصلين=${bd.d.online}`);

    // ───── تحدي صديق ─────
    const cr = await j("/api/room", { name: "طه", hostCountry: "sa", guestCountry: "eg" });
    assert.equal(cr.status, 200); const { code, token: ht } = cr.d; ok("إنشاء غرفة: " + code);
    const info = await j(`/api/room/${code}`); assert.equal(info.d.hostName, "طه"); assert.equal(info.d.full, false); ok("معلومات الغرفة للضيف");
    let st = await j(`/api/room/${code}/state?token=${ht}`); assert.equal(st.d.status, "waiting"); assert.equal(st.d.mode, "room"); ok("المضيف ينتظر");
    const jn = await j(`/api/room/${code}/join`, { name: "أحمد" }); assert.equal(jn.status, 200); const gt = jn.d.token; ok("الضيف دخل");
    assert.equal((await j(`/api/room/${code}/join`, { name: "ثالث" })).status, 409); ok("لاعب ثالث → 409");
    assert.equal((await j(`/api/room/${code}/state?token=bad`)).status, 403); ok("توكن غلط → 403");
    st = await j(`/api/room/${code}/state?token=${ht}`); assert.equal(st.d.status, "playing");
    assert.equal(st.d.q.country, "eg"); assert(st.d.q.answer === undefined); ok("المضيف (سعودي) يشوف كلمات مصرية، والجواب مخفي عن العميل");
    const gs = await j(`/api/room/${code}/state?token=${gt}`); assert.equal(gs.d.q.country, "sa"); ok("الضيف (مصري) يشوف كلمات سعودية");
    st = { d: await playMatch(code, ht, gt) };
    ok(`النتيجة: طه ${st.d.me.correct}/5 (${st.d.me.points}) ضد أحمد ${st.d.opp.correct}/5 (${st.d.opp.points})`);
    let rm = await j(`/api/room/${code}/rematch?token=${ht}`, {}); assert.equal(rm.status, 200, JSON.stringify(rm.d));
    let s3 = (await j(`/api/room/${code}/state?token=${gt}`)).d; assert.equal(s3.status, "done"); assert.equal(s3.opp.rematch, true);
    rm = await j(`/api/room/${code}/rematch?token=${gt}`, {}); assert.equal(rm.status, 200, JSON.stringify(rm.d));
    s3 = (await j(`/api/room/${code}/state?token=${gt}`)).d; assert.equal(s3.status, "playing"); assert.equal(s3.round, 2); ok("مباراة ثانية بعد موافقة الطرفين");
    assert.equal((await j(`/api/room/${code}/leave?token=${gt}`, {})).status, 200);
    s3 = (await j(`/api/room/${code}/state?token=${ht}`)).d; assert.equal(s3.status, "abandoned"); ok("خروج الضيف → abandoned والمضيف ياخذ رسالة");
    assert.equal((await j(`/api/room/ZZZZZ/state?token=x`)).status, 404); ok("غرفة مو موجودة → 404");
    bd = await j("/api/board"); const eg = bd.d.board.find(x => x.id === "eg"); assert.equal(eg.matches, 1); ok("مباراة الغرفة انحسبت في لوحة الدول");

    // ───── اللعب أونلاين (الطابور) ─────
    assert.equal((await j("/api/queue", { country: "zz", pid: "pidbadcountry" })).status, 400); ok("طابور: دولة غلط → 400");
    // نفس اللاعب يدخل مرتين: التذكرة القديمة تنشال وما يتطابق مع نفسه
    let x1 = await j("/api/queue", { name: "سعود", country: "sa", pid: "pidsaud0001" }); assert.equal(x1.status, 200); assert.equal(x1.d.status, "waiting");
    let x2 = await j("/api/queue", { name: "سعود", country: "kw", pid: "pidsaud0001" }); assert.equal(x2.d.status, "waiting");
    assert.equal((await j(`/api/queue/${x1.d.ticket}`)).status, 404);
    assert.equal((await j(`/api/queue/${x2.d.ticket}`)).d.status, "waiting"); ok("نفس اللاعب (نفس pid) ما يتطابق مع نفسه، وتذكرته القديمة تنشال");
    // إلغاء من الطابور
    assert.equal((await j(`/api/queue/${x2.d.ticket}/leave`, {})).status, 200);
    assert.equal((await j(`/api/queue/${x2.d.ticket}`)).status, 404); ok("إلغاء الانتظار يشيله من الطابور");
    assert.equal((await j(`/api/queue/${x2.d.ticket}/leave`)).status, 405); ok("leave لازم POST");

    // لاعبين من نفس الدولة: ما يتطابقون تلقائياً
    const p1 = await j("/api/queue", { name: "فهد", country: "sa", pid: "pidfahad001" });
    const p2 = await j("/api/queue", { name: "نورة", country: "sa", pid: "pidnoura001" });
    assert.equal(p1.d.status, "waiting"); assert.equal(p2.d.status, "waiting");
    let s1 = (await j(`/api/queue/${p1.d.ticket}`)).d; assert.equal(s1.status, "waiting"); assert.equal(s1.sameAvailable, false);
    await sleep(800);
    s1 = (await j(`/api/queue/${p1.d.ticket}`)).d; let s2 = (await j(`/api/queue/${p2.d.ticket}`)).d;
    assert.equal(s1.status, "waiting"); assert.equal(s2.status, "waiting");
    assert.equal(s1.sameAvailable, true); assert.equal(s2.sameAvailable, true);
    ok("سعوديين ينتظرون: ما تطابقوا تلقائياً، وبعد المهلة ينعرض لهم «العب ضد نفس الدولة»");
    s2 = (await j(`/api/queue/${p2.d.ticket}/same`, {})).d; assert.equal(s2.status, "waiting"); assert.equal(s2.acceptSame, true);
    s1 = (await j(`/api/queue/${p1.d.ticket}`)).d; assert.equal(s1.status, "waiting"); assert.equal(s1.sameReady, true);
    ok("واحد وافق على نفس الدولة: ما يتطابقون لين يوافق الثاني، والثاني يشوف إنه جاهز");
    await j(`/api/queue/${p2.d.ticket}/leave`, {}); ok("نورة ألغت");

    // لاعب مصري يدخل → يتطابق مع فهد (أقدم منتظر من دولة ثانية)
    const egBefore = (await boardOf("eg")).matches, saBefore = (await boardOf("sa")).matches;
    const p3 = await j("/api/queue", { name: "مينا", country: "eg", pid: "pidmina0001" });
    assert.equal(p3.d.status, "matched", JSON.stringify(p3.d)); assert(p3.d.code && p3.d.token);
    s1 = (await j(`/api/queue/${p1.d.ticket}`)).d; assert.equal(s1.status, "matched"); assert.equal(s1.code, p3.d.code);
    assert.notEqual(s1.token, p3.d.token); ok(`سعودي ومصري تطابقوا في غرفة ${s1.code}`);
    const oc = s1.code, oh = s1.token, og = p3.d.token;
    st = (await j(`/api/room/${oc}/state?token=${oh}`)).d;
    assert.equal(st.mode, "online"); assert.equal(st.me.name, "فهد"); assert.equal(st.opp.name, "مينا");
    assert.equal(st.q.country, "eg"); assert.equal((await j(`/api/room/${oc}/state?token=${og}`)).d.q.country, "sa");
    ok("غرفة أونلاين: فهد يجاوب مصري، ومينا يجاوب سعودي");
    assert.equal((await j(`/api/room/${oc}/join`, { name: "دخيل" })).status, 409); ok("ما أحد يقدر يدخل غرفة أونلاين من الرابط");
    const fin = await playMatch(oc, oh, og);
    ok(`مباراة أونلاين كاملة 5+5: فهد ${fin.me.correct}/5 (${fin.me.points}) ضد مينا ${fin.opp.correct}/5 (${fin.opp.points})`);
    assert.equal((await boardOf("eg")).matches, egBefore + 1); assert.equal((await boardOf("sa")).matches, saBefore + 1);
    ok("مباراة الأونلاين انحسبت في ترتيب الدول");
    rm = await j(`/api/room/${oc}/rematch?token=${og}`, {}); assert.equal(rm.status, 200);
    assert.equal((await j(`/api/room/${oc}/state?token=${oh}`)).d.status, "done");
    rm = await j(`/api/room/${oc}/rematch?token=${oh}`, {}); assert.equal(rm.status, 200);
    st = (await j(`/api/room/${oc}/state?token=${oh}`)).d; assert.equal(st.status, "playing"); assert.equal(st.round, 2);
    ok("إعادة أونلاين بعد موافقة الاثنين");
    await j(`/api/room/${oc}/leave?token=${oh}`, {});
    assert.equal((await j(`/api/room/${oc}/state?token=${og}`)).d.status, "abandoned"); ok("خروج واحد → الثاني ياخذ abandoned");

    // منتظر قديم ما سأل → ينتهي وما يصير «تطابق شبح»
    const p4 = await j("/api/queue", { name: "سالم", country: "om", pid: "pidsalem001" }); assert.equal(p4.d.status, "waiting");
    await sleep(1800);
    const p5 = await j("/api/queue", { name: "عمر", country: "ye", pid: "pidomar0001" });
    assert.equal(p5.d.status, "waiting", "تطابق مع منتظر منتهي: " + JSON.stringify(p5.d));
    assert.equal((await j(`/api/queue/${p4.d.ticket}`)).status, 404); ok("المنتظر اللي ما سأل انتهى، والجديد ما تطابق معه");
    // نفس الدولة بعد موافقة الاثنين
    const p6 = await j("/api/queue", { name: "علي", country: "ye", pid: "pidali00001" }); assert.equal(p6.d.status, "waiting");
    await sleep(800);
    await j(`/api/queue/${p5.d.ticket}`); // نبض عشان ما ينتهي
    await j(`/api/queue/${p6.d.ticket}/same`, {});
    const s5 = (await j(`/api/queue/${p5.d.ticket}/same`, {})).d; assert.equal(s5.status, "matched");
    assert.equal((await j(`/api/queue/${p6.d.ticket}`)).d.status, "matched"); ok("يمنيين تطابقوا لما وافقوا الاثنين على نفس الدولة");
    assert.equal((await j(`/api/queue/0123456789abcdef01234567`)).status, 404); ok("تذكرة مو موجودة → 404");
    // دول الشام صارت دول مستقلة: لبناني وأردني يتطابقون تلقائياً (دولتين مختلفتين)
    const l1 = await j("/api/queue", { name: "رامي", country: "lb", pid: "pidrami0001" }); assert.equal(l1.d.status, "waiting");
    const l2 = await j("/api/queue", { name: "ليث", country: "jo", pid: "pidlaith001" }); assert.equal(l2.d.status, "matched", JSON.stringify(l2.d));
    const ls = (await j(`/api/queue/${l1.d.ticket}`)).d; assert.equal(ls.status, "matched");
    assert.equal((await j(`/api/room/${ls.code}/state?token=${ls.token}`)).d.q.country, "jo");
    assert.equal((await j(`/api/room/${ls.code}/state?token=${l2.d.token}`)).d.q.country, "lb");
    await j(`/api/room/${ls.code}/leave?token=${ls.token}`, {}); ok("أونلاين: لبنان ضد الأردن تطابقوا، كل واحد يجاوب لهجة الثاني");
    r = await j("/api/result", { mode: "local", a: { country: "ps", points: 33, correct: 3 }, b: { country: "sy", points: 20, correct: 2 } });
    assert.equal(r.status, 200); assert.equal((await boardOf("ps")).wins, 1); ok("جوال واحد: فلسطين ضد سوريا انحسبت، وفلسطين فازت");

    // الإدارة
    assert.equal((await fetch(B + "/admin")).status, 401);
    r = await fetch(B + "/admin?key=test-admin-key"); const ah = await r.text(); assert.equal(r.status, 200); assert(ah.includes("زيارات") && ah.includes("أونلاين")); ok("/admin بدون مفتاح → 401، بالمفتاح → 200 وفيه الأونلاين");

    console.log("كل الفحوصات نجحت ✓");
    process.exitCode = 0;
  } catch (e) { console.error("✗ فشل:", e); process.exitCode = 1; }
  server.close(); process.exit();
});
