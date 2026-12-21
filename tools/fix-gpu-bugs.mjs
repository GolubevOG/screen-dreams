/* Фиксер багов верификации: u32 в uniform, i32/u32 в циклах, float(i),
 * render-size в reaction/wavesim/phasediff. Запуск: node tools/fix-gpu-bugs.mjs
 * Применяется к собранным script.js (после jekyllify-пересборки не затирается,
 * потому что правит блок /* script.js *\/). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ssDir = path.join(ROOT, 'screensavers');
const ids = fs.readdirSync(ssDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name);

let changed = 0;
for (const id of ids) {
    const f = path.join(ssDir, id, 'script.js');
    if (!fs.existsSync(f)) continue;
    let js = fs.readFileSync(f, 'utf8');
    if (!/gpu:\s*true/.test(js)) continue; // только GPU-сцены
    const orig = js;

    // 1. u32-поля в uniform-структурах → f32 (значение пишется как float,
    //    сравнения идут через u32(...)).
    js = js.replace(/(count|size|nodeCount|gridSize):\s*u32,/g, '$1: f32,');

    // 2. Сравнения с u32-полями → явное приведение.
    js = js.replace(/if \(i >= params\.count\)/g, 'if (i >= u32(params.count))');
    js = js.replace(/if \(x >= n \|\| y >= n\)/g, 'if (x >= n || y >= n)'); // n уже u32 в compute
    js = js.replace(/for \(var j = 0u; j < params\.count; j = j \+ 1u\)/g,
        'for (var j = 0u; j < u32(params.count); j = j + 1u)');
    js = js.replace(/for \(var j = 0u; j < params\.nodeCount; j = j \+ 1u\)/g,
        'for (var j = 0u; j < u32(params.nodeCount); j = j + 1u)');

    // 3. let n = params.size (compute) → u32(params.size)
    js = js.replace(/let n = params\.size;/g, 'let n = u32(params.size);');

    // 4. Циклы 3×3: i32-смешение. Приводим x,y к i32.
    js = js.replace(
        /let nx = \(x \+ dx \+ n\) % n;\n(\s*)let ny = \(y \+ dy \+ n\) % n;/g,
        'let nx = u32((i32(x) + dx + i32(n)) % i32(n));\n$1let ny = u32((i32(y) + dy + i32(n)) % i32(n));'
    );

    // 5. nebulacore: float(i) → f32(i)
    js = js.replace(/float\(i\)/g, 'f32(i)');

    if (js !== orig) {
        fs.writeFileSync(f, js, 'utf8');
        changed++;
        console.log('исправлен', id);
    }
}
console.log('Всего исправлено сцен:', changed);