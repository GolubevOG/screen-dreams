/* Фикс WGSL-struct padding: { X: f32, ..., _pad: vec3<f32> } раздувается
 * до 32 байт (alignment vec3 = 16). Меняем _pad: vec3<f32> на три отдельных
 * f32-паддинга (_p0, _p1, _p2) — struct становится 16 байт (alignment 4),
 * и 16-байтного буфера хватает. _pad в шейдерах не читается, переименование
 * безопасно.
 *
 * Запуск: node tools/fix-struct-pad.mjs [id ...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ssDir = path.join(ROOT, 'screensavers');
const only = process.argv.slice(2);
const ids = only.length
    ? only
    : fs.readdirSync(ssDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
        .map((e) => e.name);

let changed = 0;
for (const id of ids) {
    const f = path.join(ssDir, id, 'script.js');
    if (!fs.existsSync(f)) continue;
    let js = fs.readFileSync(f, 'utf8');
    if (!/gpu:\s*true/.test(js)) continue;

    const orig = js;

    // Заменяем _pad: vec3<f32>, на три f32-паддинга.
    // Паттерн: строка с "_pad: vec3<f32>" (возможно с запятой в конце).
    js = js.replace(/_pad:\s*vec3<f32>,?/g, '_p0: f32, _p1: f32, _p2: f32,');
    // На случай "_pad: vec3<f32>" без запятой (последнее поле) — уже покрыто.

    if (js !== orig) {
        fs.writeFileSync(f, js, 'utf8');
        changed++;
        console.log('исправлен', id);
    }
}
console.log('Всего исправлено сцен:', changed);