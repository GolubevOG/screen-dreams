/* Массовый фикс паттерна «render с одним uniform uni (binding 0)».
 * Правка собранных script.js:
 *  1. Перед gpu.renderPipeline('name', { вставляем объявление layout + s._nameLayout.
 *  2. В том же вызове: layout: 'auto' → layout: _nameLayout.pipeline.
 *  3. В frame(): layout: gpu.pipelines.name.getBindGroupLayout(0) → s._nameLayout.layout.
 * Запуск: node tools/fix-simple-layouts.mjs [id ...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ssDir = path.join(ROOT, 'screensavers');
const only = process.argv.slice(2);
const ids = only.length
    ? only
    : fs.readdirSync(ssDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
        .map((e) => e.name);

let changed = 0;
for (const id of ids) {
    const f = path.join(ssDir, id, 'script.js');
    if (!fs.existsSync(f)) continue;
    let js = fs.readFileSync(f, 'utf8');
    if (!/gpu:\s*true/.test(js)) continue;
    if (js.includes('gpu.uniformLayout')) continue; // уже починена

    const orig = js;

    // Ищем renderPipeline с ровно одним uniform binding 0
    const re = /renderPipeline\('(\w+)',\s*\{\s*module:\s*gpu\.shader\(`([\s\S]*?)`\)\s*\}\)/g;
    let m;
    const targets = [];
    while ((m = re.exec(js)) !== null) {
        const uniforms = [...m[2].matchAll(/@group\(0\)\s*@binding\((\d+)\)\s*var<uniform>/g)].map((x) => +x[1]);
        if (uniforms.length === 1 && uniforms[0] === 0) targets.push(m[1]);
    }
    if (!targets.length) continue;

    for (const name of targets) {
        const layoutVar = '_' + name + 'Layout';

        // 1. Вставка объявления: перед строкой с gpu.renderPipeline('name'
        const callStr = "gpu.renderPipeline('" + name + "'";
        const callIdx = js.indexOf(callStr);
        if (callIdx === -1) { console.log('  ! не найден вызов', name); continue; }
        const lineStart = js.lastIndexOf('\n', callIdx) + 1;
        const indent = js.slice(lineStart, callIdx).match(/^[ \t]*/)[0];
        const decl = '/* Chromium 159: layout \'auto\' не извлекает uniform-struct\'ы. */\n'
            + indent + 'const ' + layoutVar + ' = gpu.uniformLayout([{ binding: 0, type: \'uniform\', stages: \'all\' }]);\n'
            + indent + 's.' + layoutVar + ' = ' + layoutVar + ';\n'
            + indent;
        js = js.slice(0, lineStart) + decl + js.slice(lineStart);

        // 2. layout: 'auto' → layout: <var>.pipeline (в этом же вызове renderPipeline)
        const callIdx2 = js.indexOf(callStr);
        const layoutIdx = js.indexOf("layout: 'auto'", callIdx2);
        if (layoutIdx !== -1 && layoutIdx < callIdx2 + 900) {
            js = js.slice(0, layoutIdx) + 'layout: ' + layoutVar + '.pipeline'
                + js.slice(layoutIdx + "layout: 'auto'".length);
        } else {
            // Явного layout нет — вставляем сразу после "gpu.renderPipeline('name', {"
            const openIdx = js.indexOf('{', callIdx2 + callStr.length);
            if (openIdx === -1) { console.log('  ! не найден { для', name); continue; }
            const insertAt = openIdx + 1;
            const insert = '\n' + indent + '    layout: ' + layoutVar + '.pipeline,';
            js = js.slice(0, insertAt) + insert + js.slice(insertAt);
        }

        // 3. createBindGroup: layout: gpu.pipelines.name.getBindGroupLayout(0) → s._nameLayout.layout
        const bgRe = new RegExp('layout:\\s*gpu\\.pipelines\\.' + name + '\\.getBindGroupLayout\\(0\\)');
        if (!bgRe.test(js)) { console.log('  ! createBindGroup не найден для', name); continue; }
        js = js.replace(bgRe, 'layout: s.' + layoutVar + '.layout');
    }

    if (js !== orig) {
        fs.writeFileSync(f, js, 'utf8');
        changed++;
        console.log('исправлен', id, ':', targets.join(', '));
    }
}
console.log('Всего исправлено сцен:', changed);