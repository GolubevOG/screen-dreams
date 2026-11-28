/* Дописать запись в tools/manifest.mjs для заставки, которой там ещё нет.
 *
 *   node tools/add.mjs <id> "<Название>" "<Описание>" <категория> <теги через запятую>
 *
 * Вынесено из tools/new.mjs: само вшивание рантайма и манифест — разные
 * вещи, и при правке формата META чинится только этот файл.
 *
 * Работаем в два независимых реза: сначала вставляем строку META перед
 * закрывающей скобкой объекта, затем правим список категории. Каждый рез
 * берёт исходную строку заново, поэтому вторая правка не зависит от того,
 * как сдвинулись индексы после первой.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const CATEGORIES = ['Космос', 'Природа', 'Абстракция', 'Часы', 'Интерактив', 'Ретро', 'Код', 'Атмосфера'];
const [id, name, description, category, tagsArg] = process.argv.slice(2);
if (!id || !name || !description || !category || !tagsArg) {
    console.error('Использование: node tools/add.mjs <id> "<Название>" "<Описание>" <категория> <теги>');
    process.exit(1);
}
if (!CATEGORIES.includes(category)) {
    console.error(`Категория «${category}» не из списка: ${CATEGORIES.join(', ')}`);
    process.exit(1);
}

const manifestFile = path.join(ROOT, 'tools', 'manifest.mjs');
let src = fs.readFileSync(manifestFile, 'utf8');
const before = src;
const tags = tagsArg.split(',').map((t) => t.trim()).filter(Boolean);
const metaLine = `    ${JSON.stringify(id)}: [${JSON.stringify(name)}, ${JSON.stringify(description)}, ${JSON.stringify(tags)}],`;

/* --- Шаг 1: строка в META --- */
const metaStart = src.indexOf('const META = {');
const metaClose = src.indexOf('\n};', metaStart + 1);
if (metaStart === -1 || metaClose === -1) throw new Error('не найден словарь META');
if (src.slice(metaStart, metaClose).includes(`\n    ${JSON.stringify(id)}: [`)) {
    console.error(`В META уже есть запись для ${id}`);
    process.exit(1);
}
/* У последней записи обязательно должна быть запятая — иначе объект
 * разваливается. Срезаем хвост до чистой строки и ставим запятую сами. */
const beforeMeta = src.slice(0, metaClose).replace(/[\s,]+$/, '');
src = beforeMeta + ',\n' + metaLine + src.slice(metaClose);

/* --- Шаг 2: id в список нужной категории ---
 * Первая `]` после начала списка — его конец, если дальше сразу идёт
 * запятая или конец объекта. Иначе это `]]` тегов в хвостовой строке META,
 * и поиск надо продолжить. У последней категории запятой может не быть
 * вовсе, поэтому проверяем не только `,`, но и `}` / конец строки. */
const catAnchor = `'${category}': [`;
const catAt = src.indexOf(catAnchor);
if (catAt === -1) throw new Error(`в CATEGORIES нет категории ${category}`);
const catStart = catAt + catAnchor.length;
let catEnd = src.indexOf(']', catStart);
while (catEnd !== -1 && !/^\s*(,|\}|$|\n\s*\})/.test(src.slice(catEnd + 1))) {
    catEnd = src.indexOf(']', catEnd + 1);
}
if (catEnd === -1) throw new Error(`не найден конец списка категории ${category}`);
const listBody = src.slice(catStart, catEnd).replace(/[\s,]+$/, '');
src = src.slice(0, catStart) + listBody + `, ${JSON.stringify(id)}` + src.slice(catEnd);

fs.writeFileSync(manifestFile, src, 'utf8');

/* --- Самопроверка ---
 * Любая ошибка вставки (лишняя скобка, `]]` в чужом месте, разваленный
 * литерал) обнаруживается сразу: файл либо не парсится, либо теряет
 * строку с именем записи. В таком случае откатываем запись и падаем —
 * битый манифест лучше не оставлять. */
try {
    const check = fs.readFileSync(manifestFile, 'utf8');
    if (!check.includes('name: meta[0],') && !check.includes('name: meta[0]')) {
        throw new Error('строка name: meta[0] не найдена — файл испорчен');
    }
    /* Проверка синтаксиса без запуска побочных эффектов: парсим через import
     * в отдельном процессе, чтобы не тянуть генерацию данных */
    const { execFileSync } = await import('node:child_process');
    execFileSync(process.execPath, ['--check', manifestFile], { stdio: 'pipe' });
} catch (e) {
    fs.writeFileSync(manifestFile, before, 'utf8');
    console.error('Ошибка вставки, файл восстановлен: ' + (e.message || e));
    process.exit(1);
}

console.log(`В манифест добавлена ${id} → «${category}»`);
