// تحقق شامل: يشغّل السيرفر على بورت اختبار ويجرب كل المسارات المهمة
// node verify.js
"use strict";
process.env.ADMIN_KEY = "test-admin-key";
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

server.listen(PORT, async () => {
  try {
    console.log("تحقق السيرفر على " + B);
    let r = await fetch(B + "/"); const html = await r.text();
    assert.equal(r.status, 200); assert(html.includes('dir="rtl"') && html.includes("og:title")); ok("GET / → 200 مع RTL وog meta");
    r = await fetch(B + "/r/ABCDE"); assert.equal(r.status, 200); ok("GET /r/CODE يرجع الصفحة");

    const c = await j("/api/countries"); assert.equal(c.d.length, 12); assert(c.d.every(x => x.count >= 15)); ok("12 دولة، كل وحدة 15+ كلمة");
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

    // تحدي صديق
    const cr = await j("/api/room", { name: "طه", hostCountry: "sa", guestCountry: "eg" });
    assert.equal(cr.status, 200); const { code, token: ht } = cr.d; ok("إنشاء غرفة: " + code);
    const info = await j(`/api/room/${code}`); assert.equal(info.d.hostName, "طه"); assert.equal(info.d.full, false); ok("معلومات الغرفة للضيف");
    let st = await j(`/api/room/${code}/state?token=${ht}`); assert.equal(st.d.status, "waiting"); ok("المضيف ينتظر");
    const jn = await j(`/api/room/${code}/join`, { name: "أحمد" }); assert.equal(jn.status, 200); const gt = jn.d.token; ok("الضيف دخل");
    assert.equal((await j(`/api/room/${code}/join`, { name: "ثالث" })).status, 409); ok("لاعب ثالث → 409");
    assert.equal((await j(`/api/room/${code}/state?token=bad`)).status, 403); ok("توكن غلط → 403");
    st = await j(`/api/room/${code}/state?token=${ht}`); assert.equal(st.d.status, "playing");
    assert.equal(st.d.q.country, "eg"); assert(st.d.q.answer === undefined); ok("المضيف (سعودي) يشوف كلمات مصرية، والجواب مخفي عن العميل");
    const gs = await j(`/api/room/${code}/state?token=${gt}`); assert.equal(gs.d.q.country, "sa"); ok("الضيف (مصري) يشوف كلمات سعودية");

    // نسرّع الوقت: نخلي بداية الأسئلة الحين بدل ما ننتظر العد التنازلي
    // (بدون تعديل السيرفر: ننتظر لين يبدأ فعلاً)
    await sleep(Math.max(0, st.d.startAt - st.d.now) + 50);
    for (let i = 0; i < 5; i++) {
      for (const [tk, pickRight] of [[ht, true], [gt, i % 2 === 0]]) {
        const s = (await j(`/api/room/${code}/state?token=${tk}`)).d;
        const wait = s.q.start - s.now; if (wait > 0) await sleep(wait + 30);
        // نجرب خيار، ولو طلع غلط نعرف الجواب الصحيح من الرد
        const res = await j(`/api/room/${code}/answer?token=${tk}`, { index: i, choice: pickRight ? 0 : 1 });
        assert.equal(res.status, 200, JSON.stringify(res.d));
      }
      // نتأكد إن الثاني يشوف تقدم الأول
      const s2 = (await j(`/api/room/${code}/state?token=${gt}`)).d; assert.equal(s2.opp.qi, i + 1);
    }
    ok("الطرفين جاوبوا 5 أسئلة، وكل واحد يشوف تقدم الثاني مباشرة");
    st = (await j(`/api/room/${code}/state?token=${ht}`)).d;
    assert.equal(st.status, "done"); assert.equal(st.me.recap.length, 5); assert.equal(st.opp.recap.length, 5);
    ok(`النتيجة: طه ${st.me.correct}/5 (${st.me.points}) ضد أحمد ${st.opp.correct}/5 (${st.opp.points})`);
    // إعادة
    // rematch وleave عمليات POST في السيرفر والواجهة؛ j() بدون body ترسل GET
    let rm = await j(`/api/room/${code}/rematch?token=${ht}`, {}); assert.equal(rm.status, 200, JSON.stringify(rm.d));
    let s3 = (await j(`/api/room/${code}/state?token=${gt}`)).d; assert.equal(s3.status, "done"); assert.equal(s3.opp.rematch, true);
    rm = await j(`/api/room/${code}/rematch?token=${gt}`, {}); assert.equal(rm.status, 200, JSON.stringify(rm.d));
    s3 = (await j(`/api/room/${code}/state?token=${gt}`)).d; assert.equal(s3.status, "playing"); assert.equal(s3.round, 2); ok("مباراة ثانية بعد موافقة الطرفين");
    // خروج = الغرفة تنتهي بدون كراش
    assert.equal((await j(`/api/room/${code}/leave?token=${gt}`, {})).status, 200);
    s3 = (await j(`/api/room/${code}/state?token=${ht}`)).d; assert.equal(s3.status, "abandoned"); ok("خروج الضيف → abandoned والمضيف ياخذ رسالة");
    assert.equal((await j(`/api/room/ZZZZZ/state?token=x`)).status, 404); ok("غرفة مو موجودة → 404");

    bd = await j("/api/board"); const eg = bd.d.board.find(x => x.id === "eg"); assert.equal(eg.matches, 1); ok("مباراة الغرفة انحسبت في لوحة الدول");

    // الإدارة
    assert.equal((await fetch(B + "/admin")).status, 401);
    r = await fetch(B + "/admin?key=test-admin-key"); const ah = await r.text(); assert.equal(r.status, 200); assert(ah.includes("زيارات")); ok("/admin بدون مفتاح → 401، بالمفتاح → 200");

    console.log("كل الفحوصات نجحت ✓");
    process.exitCode = 0;
  } catch (e) { console.error("✗ فشل:", e); process.exitCode = 1; }
  server.close(); process.exit();
});
