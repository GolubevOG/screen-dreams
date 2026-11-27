/* Дописать запись в tools/manifest.mjs для заставки, которой там ещё нет.
 *
 *   node tools/add.mjs <id> "<Название>" "<Описание>" <категория> <теги через запятую>
 *
 * Вынесено из tools/new.mjs: само вшивание рантайма и манифест — разные
 * вещи, и при правке формата META чинится только этот файл.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const CATEGORIES = ['Космос', 'Природа', 'Абстракция', 'Часы', 'Интерактив', 'Ретро'];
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
const tags = tagsArg.split(',').map((t) => t.trim()).filter(Boolean);
const metaLine = `    ${JSON.stringify(id)}: [${JSON.stringify(name)}, ${JSON.stringify(description)}, ${JSON.stringify(tags)}],`;

const metaStart = src.indexOf('const META = {');
const metaClose = src.indexOf('\n};\n', metaStart);
if (metaStart === -1 || metaClose === -1) throw new Error('не найден словарь META');
if (src.slice(metaStart, metaClose).includes(`\n    ${id}: [`)) {
    console.error(`В META уже есть запись для ${id}`);
    process.exit(1);
}
/* Строка встаёт перед закрывающей скобкой; запятая у последней строки
 * обязательна, иначе объект разваливается. Хвостовые запятые срезаем,
 * иначе после повторных добавлений получается `],,` и файл не парсится.
 * metaClose может указывать и на `\n`, и уже на `}`, поэтому хвост
 * обрезаем с допуском: любые пробелы и запятые в конце. */
const head = src.slice(0, metaClose).replace(/[\s,]+$/, '') + ',\n';
let tail = src.slice(metaClose + 1);

/* Категория: дописываем список id этой категории */
const catAnchor = `    '${category}': [`;
const catStart = tail.indexOf(catAnchor);
if (catStart === -1) throw new Error(`в CATEGORIES нет категории ${category}`);
const catEnd = tail.indexOf(']', catStart);
tail = tail.slice(0, catEnd).trimEnd() + `, ${JSON.stringify(id)}` + tail.slice(catEnd);

fs.writeFileSync(manifestFile, head + metaLine + '\n};' + tail, 'utf8');
console.log(`В манифест добавлена ${id} → «${category}»`);
