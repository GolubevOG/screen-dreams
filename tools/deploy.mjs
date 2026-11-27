/* Публикация на GitHub Pages через ветку gh-pages.
 *
 *   npm run deploy            — собрать свежий сайт и выложить
 *   npm run deploy -- --dry   — только проверить, что уйдёт
 *
 * Почему не «страница из main»: для ветки gh-pages Pages раздаёт файлы
 * как есть, без Jekyll. Jekyll выкидывает всё, что начинается с подчёркивания,
 * а на этом держатся screensavers/_shared (kit.js, base.css) и _template.
 * Собранный сайт не содержит _shared: общий рантайм вшивается в script.js
 * каждой заставки.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dry = process.argv.includes('--dry');
const run = (cmd, args, opts = {}) =>
    execFileSync(cmd, args, { cwd: opts.cwd || ROOT, stdio: 'inherit', shell: process.platform === 'win32' });

/* 1. Рабочее дерево должно быть чистым: иначе на сайт уедет полуфабрикат */
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim();
if (dirty && !dry) {
    console.error('В дереве есть незакоммиченные изменения. Закоммить или спрячь их (git stash).');
    process.exit(1);
}

/* 2. Сборка: общий рантайм внутрь каждой заставки, _shared и _template — вон */
const out = path.join(os.tmpdir(), 'sd-site');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
run('git', ['archive', '--format=tar', '-o', path.join(os.tmpdir(), 'sd-site.tar'), 'HEAD']);
run('tar', ['-xf', path.join(os.tmpdir(), 'sd-site.tar'), '-C', out]);
fs.unlinkSync(path.join(os.tmpdir(), 'sd-site.tar'));

const kit = fs.readFileSync(path.join(out, 'screensavers', '_shared', 'kit.js'), 'utf8');
const base = fs.readFileSync(path.join(out, 'screensavers', '_shared', 'base.css'), 'utf8');

const dirs = fs
    .readdirSync(path.join(out, 'screensavers'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name);

let stitched = 0;
for (const id of dirs) {
    const dir = path.join(out, 'screensavers', id);
    const jsFile = path.join(dir, 'script.js');
    const htmlFile = path.join(dir, 'index.html');
    const js = fs.readFileSync(jsFile, 'utf8');
    /* Повторная сборка не должна вшивать рантайм дважды */
    if (js.startsWith('/* kit.js */')) continue;

    /* kit.js и base.css лежат внутри собственного IIFE (function () {...})(),
     * поэтому вставляем их как есть, без обёртки: одинаковые имена
     * переменных в разных IIFE не конфликтуют. */
    fs.writeFileSync(jsFile, '/* kit.js */\n' + kit + '\n/* script.js */\n' + js, 'utf8');

    /* Стили — в <style> по образцу шаблона (inline допустим и срабатывает
     * и по file://, и на хостинге) */
    const html = fs
        .readFileSync(htmlFile, 'utf8')
        .replace(/[ \t]*<link rel="stylesheet" href="\.\.\/_shared\/base\.css">\r?\n/, '    <style>\n' + base + '\n    </style>\n')
        .replace(/.*<script src="\.\.\/_shared\/kit\.js"><\/script>\r?\n/, '');
    fs.writeFileSync(htmlFile, html, 'utf8');
    stitched++;
}

fs.rmSync(path.join(out, 'screensavers', '_shared'), { recursive: true, force: true });
fs.rmSync(path.join(out, 'screensavers', '_template'), { recursive: true, force: true });
fs.rmSync(path.join(out, 'tools'), { recursive: true, force: true });
fs.rmSync(path.join(out, 'node_modules'), { recursive: true, force: true });

/* .nojekyll: Pages не должен трогать файлы правилами Jekyll */
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log(`Собрано заставок: ${stitched}, сайт: ${out}`);
if (dry) {
    console.log('--dry: на сервер ничего не отправлено');
    process.exit(0);
}

/* 3. Выкладка: содержимое папки уходит в корень ветки gh-pages */
run('npx', ['--yes', 'gh-pages@6', '-d', out, '-b', 'gh-pages', '--nojekyll',
    '-m', `Сборка ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`]);
console.log('\nГотово. Через минуту проверь https://golubevog.github.io/screen-dreams/');
