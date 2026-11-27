/* Инвентарь дорогих приёмов по всем заставкам.
 *
 *   node tools/audit-perf.mjs
 *
 * Ищет в script.js (минуя вшитый рантайм):
 *  - полноэкранный ctx.filter = 'blur(...)' перед drawImage;
 *  - getImageData / putImageData в кадре (CPU-пиксели);
 *  - ctx.shadowBlur;
 *  - счётчики циклов, чтобы видеть плотность рисования.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ssDir = path.join(ROOT, 'screensavers');

const ids = fs
    .readdirSync(ssDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name)
    .sort();

const rows = [];
for (const id of ids) {
    const file = path.join(ssDir, id, 'script.js');
    const text = fs.readFileSync(file, 'utf8');
    /* берём только «свой» код сцены после метки */
    const idx = text.indexOf('/* script.js */');
    const body = idx === -1 ? text : text.slice(idx);

    const blurCalls = (body.match(/ctx\.filter\s*=\s*'blur\(/g) || []).length;
    const getImage = (body.match(/getImageData/g) || []).length;
    const putImage = (body.match(/putImageData/g) || []).length;
    const shadow = (body.match(/shadowBlur/g) || []).length;
    const gradients = (body.match(/create(Radial|Linear)Gradient/g) || []).length;
    if (blurCalls || getImage || putImage || shadow) {
        rows.push({ id, blurCalls, getImage, putImage, shadow, gradients });
    }
}

console.log('Сцены с дорогими приёмами: ' + rows.length + ' из ' + ids.length + '\n');
console.log('id'.padEnd(20) + 'blur  getImg putImg shadow grad');
for (const r of rows.sort((a, b) => b.blurCalls - a.blurCalls || b.getImage - a.getImage)) {
    console.log(
        r.id.padEnd(20) +
            String(r.blurCalls).padStart(4) +
            String(r.getImage).padStart(8) +
            String(r.putImage).padStart(7) +
            String(r.shadow).padStart(7) +
            String(r.gradients).padStart(5)
    );
}
