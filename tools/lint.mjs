/* Структурная проверка заставок — то, что не видно на скриншоте.
 *
 *   node tools/lint.mjs
 *
 * Ловит:
 *  - index.html не по формату: нет стилей или не подключён рантайм;
 *  - ссылки на общие папки с «_» — Jekyll на GitHub Pages их выбрасывает;
 *  - внешние ресурсы: http(s)://, //cdn, Google Fonts;
 *  - обращение к старому API (requestAnimationFrame, window.innerWidth) в script.js —
 *    всё это уже даёт рантайм kit.js, а дубли ломают DPR и паузу;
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

/* Ссылка в комментарии к стилям — не ссылка: такие строки в проверку не берём */
const htmlCode = (html) => html.replace(/\/\*[\s\S]*?\*\//g, '');
const hrefShared = /href="\.\.\/_shared\//;
const srcShared = /src="\.\.\/_shared\//;

/* Проверки старого API смотрят только на код сцены, без вшитого рантайма.
 * Признак вшивания — первая строка script.js с меткой «kit.js». */
const RUNTIME_MARK = '/* kit.js */';
const ownCode = (js) =>
    js.startsWith(RUNTIME_MARK) ? js.slice(js.indexOf('/* script.js */') + '/* script.js */'.length) : js;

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

    if (!/<style[\s>]/i.test(html)) problems.push([id, 'index.html без стилей']);
    if (hrefShared.test(htmlCode(html)) || srcShared.test(htmlCode(html))) problems.push([id, 'index.html ссылается на ../_shared — Jekyll это выбросит']);
    if (!html.includes('script.js')) problems.push([id, 'index.html без script.js']);
    if (/<script(?![^>]*src=)/i.test(html)) problems.push([id, 'index.html с inline <script>']);
    if (/https?:\/\//i.test(html) || /\/\/cdn/i.test(html)) problems.push([id, 'index.html с внешним ресурсом']);

    if (!hasJs) continue;
    const js = fs.readFileSync(jsFile, 'utf8');

    if (!js.includes('SS.start')) problems.push([id, 'script.js без SS.start']);
    if (!js.startsWith(RUNTIME_MARK)) problems.push([id, 'script.js без вшитого рантайма — запусти tools/jekyllify.mjs']);
    if (/https?:\/\//i.test(js)) problems.push([id, 'script.js с внешним ресурсом']);
    if (/\bconsole\.(log|debug|warn)\b/.test(js)) problems.push([id, 'console.log в script.js']);
    if (/\bdebugger\b/.test(js)) problems.push([id, 'debugger в script.js']);
    const own = ownCode(js);
    if (/\brequestAnimationFrame\b/.test(own)) problems.push([id, 'свой requestAnimationFrame — цикл уже есть в kit.js']);
    if (/window\.innerWidth|window\.innerHeight/.test(own)) problems.push([id, 'window.innerWidth вместо s.w']);
    if (/document\.fullscreenElement|requestFullscreen/.test(own)) problems.push([id, 'свой фуллскрин — он уже в kit.js']);
    if (/addEventListener\(\s*['"]keydown['"]/.test(own)) problems.push([id, 'свой keydown вместо onKey']);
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
