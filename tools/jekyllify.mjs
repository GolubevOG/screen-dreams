/* Перенос заставок на схему «Pages из main, Jekyll не трогает ничего».
 *
 *   node tools/jekyllify.mjs          — переписать все заставки
 *   node tools/jekyllify.mjs <id ...> — только указанные
 *
 * Что делает с каждой заставкой screensavers/<id>/:
 *  1. Вшивает общий рантайм внутрь script.js: kit.js лежит в собственной
 *     IIFE, поэтому вставка как есть не даёт конфликтов имён.
 *     Признак проделанной работы в первой строке — метка «kit.js».
 *  2. Копирует стили из _shared/base.css в <style> внутри index.html
 *     вместо ссылки на общий файл.
 *
 * Зачем: Jekyll на GitHub Pages выбрасывает файлы и папки, имя которых
 * начинается с «_». Ссылка на ../_shared/kit.js отдавала 404, и все сцены
 * падали с «SS is not defined». После переноса у каждой заставки нет
 * зависимостей от соседних папок, и сборка на Pages работает сама.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ssDir = path.join(ROOT, 'screensavers');
const shared = path.join(ssDir, '_shared');

const kit = fs.readFileSync(path.join(shared, 'kit.js'), 'utf8');
const css = fs.readFileSync(path.join(shared, 'base.css'), 'utf8');

const only = process.argv.slice(2);
const ids = fs
    .readdirSync(ssDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name)
    .filter((id) => !only.length || only.includes(id))
    .sort();

const MARK = '/* kit.js */';
let done = 0;
let skipped = 0;

for (const id of ids) {
    const dir = path.join(ssDir, id);
    const jsFile = path.join(dir, 'script.js');
    const htmlFile = path.join(dir, 'index.html');
    let js = fs.readFileSync(jsFile, 'utf8');
    let html = fs.readFileSync(htmlFile, 'utf8');

    /* Рантайм уже вшит — второй раз не вшиваем */
    if (!js.startsWith(MARK)) {
        js = MARK + '\n' + kit + '\n/* script.js */\n' + js;
        fs.writeFileSync(jsFile, js, 'utf8');
    } else {
        skipped++;
    }

    /* Стили: ссылка на _shared → <style> по образцу шаблона */
    html = html.replace(
        /[ \t]*<link rel="stylesheet" href="\.\.\/_shared\/base\.css">\r?\n/,
        '    <style>\n' + css + '\n    </style>\n'
    );
    html = html.replace(/.*<script src="\.\.\/_shared\/kit\.js"><\/script>\r?\n/, '');
    fs.writeFileSync(htmlFile, html, 'utf8');
    done++;
}

console.log(`Заставок обработано: ${done}, рантайм уже был: ${skipped}`);
