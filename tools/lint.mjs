/* Структурная проверка заставок — то, что не видно на скриншоте.
 *
 *   node tools/lint.mjs
 *
 * Ловит:
 *  - index.html не по шаблону (лишние <style>/<script>, нет base.css или kit.js);
 *  - внешние ресурсы: http(s)://, //cdn, Google Fonts;
 *  - обращение к старому API (requestAnimationFrame, window.innerWidth) в script.js —
 *    всё это уже даёт kit.js, а дубли ломают DPR и паузу;
 *  - отсутствие контракта SS.start;
 *  - console.log / debugger;
 *  - размер script.js (пустая заготовка).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const ssDir = path.join(ROOT, 'screensavers');
const ids = fs
    .readdirSync(ssDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
    .map((d) => d.name)
    .sort();

const problems = [];

for (const id of ids) {
    const dir = path.join(ssDir, id);
    const htmlFile = path.join(dir, 'index.html');
    const jsFile = path.join(dir, 'script.js');

    if (!fs.existsSync(htmlFile)) {
        problems.push([id, 'нет index.html']);
        continue;
    }
    const html = fs.readFileSync(htmlFile, 'utf8');
    const hasJs = fs.existsSync(jsFile);

    if (!html.includes('_shared/base.css')) problems.push([id, 'index.html без base.css']);
    if (!html.includes('_shared/kit.js')) problems.push([id, 'index.html без kit.js']);
    if (!hasJs && !html.includes('script.js')) problems.push([id, 'index.html без script.js']);
    if (/<style[\s>]/i.test(html)) problems.push([id, 'index.html со <style> — стили должны быть в base.css']);
    if (/<script(?![^>]*src=)/i.test(html)) problems.push([id, 'index.html с inline <script>']);
    if (/https?:\/\//i.test(html) || /\/\/cdn/i.test(html)) problems.push([id, 'index.html с внешним ресурсом']);

    if (!hasJs) continue;
    const js = fs.readFileSync(jsFile, 'utf8');

    if (!js.includes('SS.start')) problems.push([id, 'script.js без SS.start']);
    if (/https?:\/\//i.test(js)) problems.push([id, 'script.js с внешним ресурсом']);
    if (/\bconsole\.(log|debug|warn)\b/.test(js)) problems.push([id, 'console.log в script.js']);
    if (/\bdebugger\b/.test(js)) problems.push([id, 'debugger в script.js']);
    if (/\brequestAnimationFrame\b/.test(js)) problems.push([id, 'свой requestAnimationFrame — цикл уже есть в kit.js']);
    if (/window\.innerWidth|window\.innerHeight/.test(js)) problems.push([id, 'window.innerWidth вместо s.w']);
    if (/document\.fullscreenElement|requestFullscreen/.test(js)) problems.push([id, 'свой фуллскрин — он уже в kit.js']);
    if (/addEventListener\(\s*['"]keydown['"]/.test(js)) problems.push([id, 'свой keydown вместо onKey']);
    if (js.length < 900) problems.push([id, 'script.js подозрительно короткий (' + js.length + ' байт)']);
}

/* Согласованность манифеста */
const manifestFile = path.join(ROOT, 'data', 'screensavers.json');
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')).screensavers;
const mIds = manifest.map((s) => s.id);
for (const id of ids) if (!mIds.includes(id)) problems.push([id, 'нет записи в манифесте']);
for (const id of mIds) if (!ids.includes(id)) problems.push([id, 'запись в манифесте без папки']);

const seen = new Set();
for (const s of manifest) {
    if (seen.has(s.id)) problems.push([s.id, 'дубль id в манифесте']);
    seen.add(s.id);
    if (!s.category) problems.push([s.id, 'нет категории']);
    if (!s.description) problems.push([s.id, 'нет описания']);
    if (!Array.isArray(s.tags) || !s.tags.length) problems.push([s.id, 'нет тегов']);
}

/* Уникальность описаний — копипаста видна сразу */
const descs = new Map();
for (const s of manifest) {
    if (!s.description) continue;
    if (descs.has(s.description)) {
        problems.push([s.id, 'описание совпадает с ' + descs.get(s.description)]);
    } else descs.set(s.description, s.id);
}

if (problems.length) {
    console.log('Проблемы (' + problems.length + '):');
    for (const [id, msg] of problems) console.log(`  ${id.padEnd(18)} ${msg}`);
    process.exitCode = 1;
} else {
    console.log(`Проверено заставок: ${ids.length}. Проблем нет.`);
}
