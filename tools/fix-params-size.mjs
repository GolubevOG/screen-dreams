/* Фикс «buffer too small» для GPU-сцен с render Params{f32, _pad:vec3}.
 *
 * Причина: WGSL struct { scale: f32, _pad: vec3<f32> } из-за alignment
 * vec3 (16) раздувается до 32 байт, а буфер params — 16 байт.
 *
 * Решение: увеличить все uniform-буферы до 32 байт (8 float). Compute
 * читает свои первые 16 байт, render — свои; лишние 16 — zero padding.
 * Это безопастно и не меняет семантику шейдеров.
 *
 * Правит: gpu.buffer('params', new Float32Array([a,b,c,d]), ...) →
 *         добавляет 4 нулевых float'ов; writeBuffer(..., Float32Array([a,b]))
 *         оставляет как есть (пишет в начало 32-байтного буфера).
 *
 * Запуск: node tools/fix-params-size.mjs [id ...]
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

    // Только если есть проблемный struct (vec3<f32> + f32 в Params)
    if (!/struct\s+Params\s*\{[^}]*vec3<f32>[^}]*\}/.test(js)) continue;
    // И есть uniform-буфер params
    if (!/gpu\.buffer\('params'/.test(js)) continue;

    const orig = js;

    // Увеличиваем gpu.buffer('params', new Float32Array([a, b, c, d]), ...)
    // до 8 элементов. Ищем вызов и добавляем , 0, 0, 0, 0 перед закрывающей ]).
    js = js.replace(
        /gpu\.buffer\('params',\s*new Float32Array\(\[([^\]]*)\]\)/g,
        (match, inner) => {
            // Считаем текущее число элементов
            const parts = inner.split(',').map((s) => s.trim()).filter((s) => s.length);
            if (parts.length >= 8) return match; // уже 8+
            const pad = 8 - parts.length;
            const extra = Array(pad).fill('0').join(', ');
            return `gpu.buffer('params', new Float32Array([${inner}${inner.trim() ? ', ' : ''}${extra}])`;
        }
    );

    if (js !== orig) {
        fs.writeFileSync(f, js, 'utf8');
        changed++;
        console.log('исправлен', id);
    }
}
console.log('Всего исправлено сцен:', changed);