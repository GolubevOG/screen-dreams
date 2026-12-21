/* Перенос заставок на схему «Pages собирает сайт сам, без сборки».
 *
 *   node tools/jekyllify.mjs          — переписать все заставки
 *   node tools/jekyllify.mjs <id ...> — только указанные
 *
 * Что делает с каждой заставкой screensavers/<id>/:
 *  1. Вшивает общий рантайм внутрь script.js: kit.js лежит в собственной
 *     IIFE, поэтому вставка как есть не даёт конфликтов имён.
 *     Признак проделанной работы — метка kit в первой строке.
 *  2. Вшивает webgpu.js сразу после kit.js — только если сцена объявляет
 *     gpu: true (иначе GPU-модуль не нужен и раздувает файл впустую).
 *  3. Копирует стили в <style> внутри index.html вместо ссылки на общий файл.
 *
 * Зачем: Jekyll на GitHub Pages выбрасывает файлы и папки, имя которых
 * начинается с подчёркивания. Ссылка на ../_shared/kit.js отдавала 404,
 * и все сцены падали с «SS is not defined». После переноса у каждой
 * заставки нет зависимостей от соседних папок, и Pages собирает сайт сам.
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
const GPU_MARK = '/* webgpu.js */';
const gpuShared = fs.readFileSync(path.join(shared, 'webgpu.js'), 'utf8');
const STYLE_OPEN = '    <style>\n';
const STYLE_CLOSE = '\n    </style>\n';
let done = 0;
let skipped = 0;
let gpuCount = 0;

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

    /* GPU-модуль: вшиваем только если сцена его использует (gpu: true в SS.start).
     * Порядок важен: webgpu.js присоединяет себя к window.SS при загрузке,
     * поэтому он обязан идти ПОСЛЕ kit.js и ДО кода сцены. Пересобираем
     * файл целиком: kit + [gpu] + код сцены — так чинится и старый баг,
     * когда gpu-модуль вшивался до рантайма и сцены молча падали в fallback. */
    const SCENE_MARK = '/* script.js */';
    const usesGPU = /gpu:\s*true/.test(js);
    const si = js.indexOf(SCENE_MARK);
    if (si !== -1) {
        const scene = js.slice(si);
        let rebuilt = MARK + '\n' + kit + '\n';
        if (usesGPU) rebuilt += gpuShared + '\n';
        rebuilt += scene;
        if (rebuilt !== js) {
            fs.writeFileSync(jsFile, rebuilt, 'utf8');
            if (usesGPU) gpuCount++;
        }
    }

    /* Стили: содержимое первого <style> заменяем целиком — так повторный
     * прогон не вкладывает копию внутрь комментария предыдущей. */
    const open = html.indexOf(STYLE_OPEN);
    const close = html.indexOf(STYLE_CLOSE, open);
    if (open !== -1 && close !== -1) {
        html = html.slice(0, open) + STYLE_OPEN + css + STYLE_CLOSE + html.slice(close + STYLE_CLOSE.length);
    } else {
        /* Старый формат: ссылка на _shared → <style> по образцу шаблона */
        html = html.replace(
            /[ \t]*<link rel="stylesheet" href="\.\.\/_shared\/base\.css">\r?\n/,
            STYLE_OPEN + css + STYLE_CLOSE
        );
    }
    html = html.replace(/.*<script src="\.\.\/_shared\/kit\.js"><\/script>\r?\n/, '');
    fs.writeFileSync(htmlFile, html, 'utf8');
    done++;
}

console.log(`Заставок обработано: ${done}, рантайм уже был: ${skipped}, вшит GPU-модуль: ${gpuCount}`);
