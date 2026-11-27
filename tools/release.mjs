/* Выпуск: версия сборки и дата в подвале галереи.
 *
 *   node tools/release.mjs            — поставить текущее время и хеш коммита
 *   node tools/release.mjs 2.1.0      — ещё и поднять версию в package.json
 *
 * Что делает:
 *  - в js/gallery.js между метками SCREEN_DREAMS_BUILD_START/END пишет
 *    версию, дату сборки и короткий хеш коммита;
 *  - при переданной версии обновляет package.json.
 *
 * Дату в подвале видно на сайте, поэтому видно, какая сборка на Pages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const galleryFile = path.join(ROOT, 'js', 'gallery.js');
const pkgFile = path.join(ROOT, 'package.json');

const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
const nextVersion = process.argv[2];
if (nextVersion) {
    pkg.version = nextVersion;
    fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
}

const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

const START = '/* SCREEN_DREAMS_BUILD_START */';
const END = '/* SCREEN_DREAMS_BUILD_END */';
const block =
    START + '\n' +
    `const BUILD = { version: '${pkg.version}', date: '${date}', sha: '${sha}' };\n` +
    END;

let gallery = fs.readFileSync(galleryFile, 'utf8');
if (gallery.includes(START) && gallery.includes(END)) {
    const from = gallery.indexOf(START);
    const to = gallery.indexOf(END) + END.length;
    gallery = gallery.slice(0, from) + block + gallery.slice(to);
} else {
    /* Первый запуск: блок кладём после шапки-комментария файла */
    const header = gallery.indexOf('*/') + 2;
    gallery = gallery.slice(0, header) + '\n\n' + block + gallery.slice(header);
}
fs.writeFileSync(galleryFile, gallery, 'utf8');

console.log(`Версия ${pkg.version}, сборка ${date}, коммит ${sha}`);
