/* Сканер тернарных операторов ?: в WGSL-коде GPU-сцен.
 * WGSL не поддерживает C-тернарник — это ошибка компиляции.
 * Ищет паттерн `? ... :` внутри backtick-блоков шейдеров (исключая комментарии).
 * Запуск: node tools/scan-ternary.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ssDir = path.join(ROOT, 'screensavers');
const ids = fs.readdirSync(ssDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name);

let total = 0;
for (const id of ids) {
    const f = path.join(ssDir, id, 'script.js');
    if (!fs.existsSync(f)) continue;
    const js = fs.readFileSync(f, 'utf8');
    if (!/gpu:\s*true/.test(js)) continue;

    // Все backtick-блоки (шейдеры)
    const blocks = [...js.matchAll(/`([\s\S]*?)`/g)].map((m) => m[1])
        .filter((b) => /@group|@vertex|@fragment|@compute/.test(b));

    const hits = [];
    for (const b of blocks) {
        const lines = b.split('\n');
        lines.forEach((ln, i) => {
            // Убираем комментарий //, потом ищем ?: в строке
            const code = ln.replace(/\/\/.*$/, '');
            if (/\?\s*[^:]*:/.test(code) && !/^\s*\*/.test(code)) {
                hits.push(`${i + 1}: ${ln.trim().slice(0, 80)}`);
            }
        });
    }
    if (hits.length) {
        total += hits.length;
        console.log(`=== ${id} (${hits.length}) ===`);
        hits.slice(0, 6).forEach((h) => console.log('   ' + h));
    }
}
console.log('\nВсего тернарников в WGSL:', total);