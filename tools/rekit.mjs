/* Обновляет вшитый рантайм во всех заставках.
 *
 *   node tools/rekit.mjs          — все сцены
 *   node tools/rekit.mjs <id ...> — только указанные
 *
 * jekyllify.mjs вшивает kit.js один раз и дальше пропускает файлы. Когда
 * рантайм меняется (например, добавляется дешёвый блюр), нужно заменить уже
 * вшитый блок, не трогая код самой сцены.
 *
 * Блок ограничен метками: `/* kit.js *\/` в начале и `/* script.js *\/`
 * перед кодом сцены.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ssDir = path.join(ROOT, 'screensavers');
const kit = fs.readFileSync(path.join(ssDir, '_shared', 'kit.js'), 'utf8');

const only = process.argv.slice(2);
const ids = fs
    .readdirSync(ssDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name)
    .filter((id) => !only.length || only.includes(id))
    .sort();

const MARK = '/* kit.js */';
const SCENE = '/* script.js */';
let done = 0;
let missing = 0;

for (const id of ids) {
    const file = path.join(ssDir, id, 'script.js');
    const js = fs.readFileSync(file, 'utf8');
    const a = js.indexOf(MARK);
    const b = js.indexOf(SCENE, a);
    if (a !== 0 || b === -1) {
        missing++;
        continue;
    }
    const next = MARK + '\n' + kit + '\n' + js.slice(b);
    fs.writeFileSync(file, next, 'utf8');
    done++;
}

console.log(`Рантайм обновлён: ${done}, без меток: ${missing}`);
