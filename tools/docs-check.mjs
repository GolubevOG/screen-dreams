/* Согласованность документации с фактической раскладкой заставки.
 *
 *   node tools/docs-check.mjs
 *
 * Ловит первое, что устаревает при смене схемы: README и бриф рассказывают
 * про файлы, которых уже нет, шаблон снова ссылается на общие папки, а
 * инструменты упомянуты, но удалены.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const problems = [];
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* 1. Шаблон — образец для новых заставок */
const template = read('screensavers/_template/index.html');
if (/href="\.\.\/_shared/.test(template) || /src="\.\.\/_shared/.test(template)) {
    problems.push('screensavers/_template/index.html: ссылка на ../_shared — на Pages будет 404');
}
if (!/<style[\s>]/i.test(template)) problems.push('screensavers/_template/index.html: нет стилей');
const templateJs = read('screensavers/_template/script.js');
if (!templateJs.includes('kit.js')) problems.push('screensavers/_template/script.js: нет отметки о вшитом рантайме');

/* 2. Документация не должна звать к gh-pages и устаревшей разметке */
for (const doc of ['README.md', 'AGENT_GUIDE.md', 'tools/README.md']) {
    const text = read(doc);
    if (/npm run deploy/.test(text)) problems.push(`${doc}: упоминает npm run deploy — этой схемы больше нет`);
    if (/gh-pages/.test(text)) problems.push(`${doc}: упоминает ветку gh-pages — сайт собирается из main`);
    if (/link rel="stylesheet" href="\.\.\/_shared/.test(text)) {
        problems.push(`${doc}: в примере разметки ссылка на ../_shared`);
    }
}

/* 3. Все файлы, на которые ссылается документация, существуют */
const toolsDir = path.join(ROOT, 'tools');
const referenced = new Set();
for (const doc of ['README.md', 'AGENT_GUIDE.md', 'tools/README.md']) {
    for (const m of read(doc).matchAll(/tools\/([a-z-]+\.mjs)/g)) referenced.add(m[1]);
}
for (const name of referenced) {
    if (!fs.existsSync(path.join(toolsDir, name))) problems.push(`документация ссылается на удалённый tools/${name}`);
}

/* 4. Упоминание общего рантайма в комментарии стилей не должно выглядеть
 *    ссылкой: иначе повторная вшивка зацепит сам комментарий. */
const css = read('screensavers/_shared/base.css');
if (/href="\.\.\/_shared/.test(css)) problems.push('screensavers/_shared/base.css: комментарий выглядит как ссылка');

if (problems.length) {
    console.log('Проблемы (' + problems.length + '):');
    for (const p of problems) console.log('  - ' + p);
    process.exitCode = 1;
} else {
    console.log(`Документация согласована: шаблон, README, бриф, ${referenced.size} инструментов.`);
}
