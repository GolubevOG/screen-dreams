/* Паспорт новой заставки — чтобы добавить её одной командой.
 *
 *   node tools/new.mjs <id> "<Название>" "<Описание>" <категория> <теги через запятую>
 *
 * Например:
 *   node tools/new.mjs chladni "Chladni" "Узоры из песчинок на вибрирующей пластине" Абстракция chladni,sound,math
 *
 * Правка уже добавленной сцены — флаг --update:
 *   node tools/new.mjs --update <id>          — заменить script.js черновиком
 *
 * Что делает:
 *  - переносит готовую сцену из screensavers/_new/<id>/ в screensavers/<id>/;
 *  - берёт index.html из шаблона и ставит правильный заголовок;
 *  - вшивает рантайм и стили через tools/jekyllify.mjs;
 *  - дописывает запись в tools/manifest.mjs (словарь META и категорию).
 *
 * Поэтому новая заставка не может «забыть» про манифест: без записи
 * создание падает, а с ней галерея и проверки видят её сразу.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from './lib.mjs';

const args = process.argv.slice(2);
const update = args.includes('--update');
const [id, name, description, category, tagsArg] = args.filter((a) => !a.startsWith('--'));

const ssDir = path.join(ROOT, 'screensavers');
const draft = path.join(ssDir, '_new', id || '');
const target = path.join(ssDir, id || '');
const templateJs = fs.readFileSync(path.join(ssDir, '_template', 'script.js'), 'utf8');
const cut = templateJs.indexOf('SS.start(');
if (cut === -1) throw new Error('в шаблоне нет SS.start — куда вшивать рантайм?');

/** Папка заставки: чистый код сцены + уже вшитый рантайм из шаблона. */
function writeScene(sourceFile) {
    const scene = fs.readFileSync(sourceFile, 'utf8');
    fs.writeFileSync(path.join(target, 'script.js'), templateJs.slice(0, cut) + scene, 'utf8');
}

/* Правка уже добавленной заставки: только код сцены, манифест не трогаем */
if (update) {
    if (!fs.existsSync(path.join(draft, 'script.js')) || !fs.existsSync(target)) {
        console.error('Для --update нужны и screensavers/_new/' + id + ', и screensavers/' + id);
        process.exit(1);
    }
    writeScene(path.join(draft, 'script.js'));
    execFileSync(process.execPath, ['tools/jekyllify.mjs', id], { cwd: ROOT, stdio: 'inherit' });
    fs.rmSync(draft, { recursive: true, force: true });
    console.log(`Обновлена заставка ${id}`);
    process.exit(0);
}

if (!id || !name || !description || !category || !tagsArg) {
    console.error('Использование: node tools/new.mjs <id> "<Название>" "<Описание>" <категория> <теги>');
    console.error('           node tools/new.mjs --update <id>');
    process.exit(1);
}

const CATEGORIES = ['Космос', 'Природа', 'Абстракция', 'Часы', 'Интерактив', 'Ретро', 'Код', 'Атмосфера'];
if (!CATEGORIES.includes(category)) {
    console.error(`Категория «${category}» не из списка: ${CATEGORIES.join(', ')}`);
    process.exit(1);
}

if (!fs.existsSync(path.join(draft, 'script.js'))) {
    console.error(`Нет черновика screensavers/_new/${id}/script.js`);
    process.exit(1);
}
/* Если папка осталась от упавшего прогона и в ней только каркас, а в
 * манифест запись не попала, — пересобираем её, не требуя ручной чистки. */
const manifestNow = fs.readFileSync(path.join(ROOT, 'tools', 'manifest.mjs'), 'utf8');
const inManifest = manifestNow.includes(`\n    ${id}: [`) || manifestNow.includes(`\n    "${id}": [`);
if (fs.existsSync(target) && inManifest) {
    console.error(`Папка screensavers/${id} уже существует`);
    process.exit(1);
}
if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });

/* 1. Папка заставки: чистая сцена из черновика + каркас из шаблона. */
fs.mkdirSync(target, { recursive: true });
writeScene(path.join(draft, 'script.js'));

const template = fs.readFileSync(path.join(ssDir, '_template', 'index.html'), 'utf8');
fs.writeFileSync(path.join(target, 'index.html'), template.replace(/<title>.*<\/title>/, `<title>${name}</title>`), 'utf8');

/* 2. Рантайм и стили — тем же инструментом, что и для остальных */
execFileSync(process.execPath, ['tools/jekyllify.mjs', id], { cwd: ROOT, stdio: 'inherit' });

/* 3. Запись в манифест: META и категория */
const manifestFile = path.join(ROOT, 'tools', 'manifest.mjs');
let src = fs.readFileSync(manifestFile, 'utf8');
const tags = tagsArg.split(',').map((t) => t.trim()).filter(Boolean);

if (src.includes(`\n    ${id}: [`)) {
    console.error(`В META уже есть запись для ${id}`);
    process.exit(1);
}

/* Вставку записи и правку списка категории не дублируем — это ровно один
 * и тот же шаг в tools/add.mjs, где уже есть защита от порчи файла. */
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'add.mjs'), id, name, description, category, tagsArg], {
    stdio: 'inherit'
});

/* 4. Черновик больше не нужен */
fs.rmSync(draft, { recursive: true, force: true });
if (fs.existsSync(path.join(ssDir, '_new')) && fs.readdirSync(path.join(ssDir, '_new')).length === 0) {
    fs.rmSync(path.join(ssDir, '_new'), { recursive: true, force: true });
}

console.log(`Добавлена заставка ${id} → «${category}»`);
