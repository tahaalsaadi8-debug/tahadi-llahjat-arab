// فحص الخيارات: لا يصير الجواب الصحيح مكشوف بطوله أو تفصيله
// node check-options.js  → يطبع المخالفات ويرجع exit code 1 لو فيه أي مخالفة
const { COUNTRIES } = require("./data");

const words = s => s.trim().split(/\s+/).length;
const len = s => s.replace(/\s+/g, "").length;
let violations = [], warnings = [], total = 0;

for (const c of COUNTRIES) {
  if (c.words.length < 15) violations.push(`${c.name}: ${c.words.length} كلمة فقط (لازم 15+)`);
  const seen = new Set();
  for (const q of c.words) {
    total++;
    const [cat, word, correct, ...rest] = q;
    const wrong = rest.slice(0, 3), example = rest[3];
    const tag = `${c.name} «${word}»`;
    if (q.length !== 7 || !example) violations.push(`${tag}: ناقص حقول`);
    if (seen.has(word)) violations.push(`${tag}: مكررة`);
    seen.add(word);
    const opts = [correct, ...wrong];
    if (new Set(opts).size !== 4) violations.push(`${tag}: خيارات مكررة`);
    if (opts.some(o => /[()\/،,.:؛]/.test(o))) violations.push(`${tag}: علامات ترقيم داخل خيار`);
    if (words(correct) > 4) violations.push(`${tag}: الصحيح أكثر من 4 كلمات`);
    if (opts.some(o => words(o) > 3)) violations.push(`${tag}: خيار أطول من 3 كلمات`);
    const avgWrong = wrong.reduce((s, o) => s + len(o), 0) / 3;
    if (len(correct) > 1.8 * avgWrong) violations.push(`${tag}: الصحيح ${len(correct)} حرف مقابل متوسط ${avgWrong.toFixed(1)} (>1.8x)`);
    if (wrong.every(o => words(correct) > words(o))) warnings.push(`${tag}: الصحيح الوحيد بعدد كلمات أكثر`);
    if (wrong.every(o => len(correct) > len(o)) && len(correct) > 1.4 * avgWrong) warnings.push(`${tag}: الصحيح أطول خيار بفارق واضح`);
  }
}

console.log(`الدول: ${COUNTRIES.length} | الكلمات: ${total}`);
for (const c of COUNTRIES) console.log(`  ${c.name}: ${c.words.length}`);
console.log(`مخالفات: ${violations.length}`);
violations.forEach(v => console.log("  ✗ " + v));
console.log(`تنبيهات (خفيفة): ${warnings.length}`);
warnings.forEach(v => console.log("  ! " + v));
process.exit(violations.length ? 1 : 0);
