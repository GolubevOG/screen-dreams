/* Удаление записи сцены из манифеста и папки.
 *   node tools/_rm.mjs <id>
 * Нужен для замены неудачной сцены другой, без мусора в META и CATEGORIES.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const id = process.argv[2];
if (!id) {
    console.error('Использование: node tools/_rm.mjs <id>');
    process.exit(1);
}

const manifestFile = path.join(ROOT, 'tools', 'manifest.mjs');
let src = fs.readFileSync(manifestFile, 'utf8');
const before = src;

/* 1. Строка META */
const lines = src.split('\n');
const filtered = lines.filter((line) => !line.trimStart().startsWith(JSON.stringify(id) + ': ['));
src = filtered.join('\n');

/* 2. id в списке категории */
src = src.replace(new RegExp(`,\\s*${JSON.stringify(id)}(?=\\s*[\\],])`), '');
src = src.replace(new RegExp(`\\[${JSON.stringify(id)},\\s*`), '[');

if (src === before) {
    console.error('Запись не найдена: ' + id);
    process.exit(1);
}
fs.writeFileSync(manifestFile, src, 'utf8');

const dir = path.join(ROOT, 'screensavers', id);
if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });

console.log('Удалена сцена ' + id);
