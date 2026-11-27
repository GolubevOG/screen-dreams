/* Разбор отчёта bench.mjs: печатает только медленные сцены и сводку. */
import fs from 'node:fs';
import path from 'node:path';

const file = path.join(process.env.TEMP || '/tmp', 'sd-bench.txt');
const text = fs.readFileSync(file, 'utf8');
const rows = [];
for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+DCL\s+(\d+)\s+мс\s+первый кадр\s+(-?\d+)\s+мс\s+fps\s+(\d+)/);
    if (m) rows.push({ id: m[1], dcl: +m[2], first: +m[3], fps: +m[4] });
}
rows.sort((a, b) => a.fps - b.fps);
console.log('Всего сцен: ' + rows.length);
const slow = rows.filter((r) => r.fps < 40);
console.log('Сцен ниже 40 fps: ' + slow.length + '\n');
for (const r of slow) {
    console.log(r.id.padEnd(18) + 'fps ' + String(r.fps).padStart(3) + '   DCL ' + String(r.dcl).padStart(5) + ' мс');
}
console.log('\nСамые тяжёлые по загрузке (DCL):');
for (const r of rows.slice().sort((a, b) => b.dcl - a.dcl).slice(0, 8)) {
    console.log('  ' + r.id.padEnd(18) + 'DCL ' + String(r.dcl).padStart(5) + ' мс   fps ' + r.fps);
}
