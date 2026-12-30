/* Статический аудит кода сцен (без браузера).
 *
 *   node tools/audit-static.mjs
 *
 * Что проверяет:
 *  - контракт SS.start, init, frame
 *  - GPU-сцены: gpu:true → initGPU, drawFallback, guard if(!ctx) в fallback
 *  - запрещённые/подозрительные конструкции (console, debugger, rAF, http)
 *  - дубли функций, подозрительные пустые тела
 *  - манифест: technology (webgpu/canvas2d), preview, description, теги
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readCatalog, listDirs } from './lib.mjs';

const ids = listDirs();
const manifest = readCatalog();
const byId = new Map(manifest.map((s) => [s.id, s]));
const problems = [];
const stats = { gpu: 0, canvas: 0 };

for (const id of ids) {
    const jsFile = path.join(ROOT, 'screensavers', id, 'script.js');
    const js = fs.readFileSync(jsFile, 'utf8');
    const i = js.indexOf('/* script.js */');
    const own = i >= 0 ? js.slice(i + 15) : js;
    const isGPU = /gpu:\s*true/.test(own);
    if (isGPU) stats.gpu++;
    else stats.canvas++;

    const add = (msg) => problems.push([id, msg]);

    if (!/SS\.start\s*\(/.test(own)) add('нет SS.start');
    if (!/\binit\s*\(/.test(own)) add('нет init');
    if (!/\bframe\s*\(/.test(own)) add('нет frame');
    if (/frame\s*\(\s*s\s*\)\s*\{\s*\}/.test(own)) add('пустой frame');
    if (isGPU && !/initGPU/.test(own)) add('gpu: true без initGPU');
    if (isGPU && !/drawFallback/.test(own)) add('gpu: true без drawFallback');
    if (isGPU) {
        const fb = own.slice(own.indexOf('drawFallback'));
        if (!/if\s*\(\s*!ctx\s*\)\s*return/.test(fb.slice(0, 500))) add('drawFallback без guard if (!ctx) return');
        if (/getContext\(\s*['"]2d['"]\s*\)/.test(own.slice(0, own.indexOf('drawFallback')))) add('getContext(2d) до drawFallback в GPU-сцене');
        if (/_pad:\s*vec3<f32>/.test(own)) add('WGSL struct с _pad: vec3<f32> (32-байтное выравнивание)');
    }
    if (/console\.(log|warn|debug)/.test(own)) add('console.log');
    if (/\bdebugger\b/.test(own)) add('debugger');
    if (/\brequestAnimationFrame\b/.test(own)) add('свой requestAnimationFrame');
    if (/window\.innerWidth|window\.innerHeight/.test(own)) add('window.innerWidth вместо s.w');
    if (/https?:\/\//.test(own)) add('внешний ресурс');

    // Дубли имён функций в коде сцены
    const names = [];
    for (const m of own.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) names.push(m[1]);
    const seen = new Map();
    for (const n of names) seen.set(n, (seen.get(n) || 0) + 1);
    for (const [n, c] of seen) if (c > 1) add(`дубль функции ${n}`);

    // Манифест
    const meta = byId.get(id);
    if (!meta) add('нет в манифесте');
    else {
        if (!meta.description) add('нет описания');
        if (!Array.isArray(meta.tags) || !meta.tags.length) add('нет тегов');
        if (!meta.category) add('нет категории');
        if (meta.technology !== (isGPU ? 'webgpu' : 'canvas2d')) {
            add(`technology=${meta.technology}, ожидалось ${isGPU ? 'webgpu' : 'canvas2d'}`);
        }
        if (!meta.preview) add('пустой preview в манифесте');
    }
    const poster = path.join(ROOT, 'images', 'previews', id + '.png');
    if (!fs.existsSync(poster)) add('нет постера');
    else if (fs.statSync(poster).size < 3000) add('постер слишком маленький');
    const webp = path.join(ROOT, 'images', 'previews', id + '.webp');
    if (meta && meta.preview && meta.preview.endsWith('.webp') && !fs.existsSync(webp)) {
        add('манифест ссылается на .webp, а файла нет');
    }
}

if (problems.length) {
    console.log(`Проблем статического аудита: ${problems.length}`);
    for (const [id, msg] of problems) console.log(`  ${id.padEnd(18)} ${msg}`);
    process.exitCode = 1;
} else {
    console.log(`Статический аудит: ${ids.length} сцен чисто (GPU: ${stats.gpu}, Canvas 2D: ${stats.canvas}).`);
}
