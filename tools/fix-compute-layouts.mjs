/* Фикс явных layout'ов для compute+render GPU-сцен (Chromium 159).
 *
 * Для каждой GPU-сцены:
 *  1. Парсит WGSL compute-пайплайна → его bindings (storage-write/uniform).
 *  2. Парсит WGSL render-пайплайна → его bindings (storage-read/uniform).
 *  3. Вставляет gpu.uniformLayout([...]) перед каждым pipeline.
 *  4. Подменяет layout: 'auto' (или дефолт) на layout: <var>.pipeline.
 *  5. В frame() меняет layout: gpu.pipelines.X.getBindGroupLayout(0)
 *     на layout: s._XLayout.layout.
 *
 * СЕМАНТИКУ (struct padding, clip space, тернарники) чинит человек
 * после прогона debug.mjs — этот скрипт делает только механику layout.
 *
 * Запуск: node tools/fix-compute-layouts.mjs [id ...]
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

/** Парсит WGSL-код → список bindings [{binding, type}]. */
function parseBindings(code) {
    const out = [];
    const re = /@group\(0\)\s*@binding\((\d+)\)\s*var<(uniform|storage[^>]*)>/g;
    let m;
    while ((m = re.exec(code)) !== null) {
        const binding = +m[1];
        const raw = m[2];
        let type;
        if (raw === 'uniform') type = 'uniform';
        else if (/read_write/.test(raw)) type = 'storage-write';
        else type = 'storage-read';
        if (!out.some((b) => b.binding === binding)) out.push({ binding, type });
    }
    return out.sort((a, b) => a.binding - b.binding);
}

/** Извлекает WGSL-код compute-пайплайна по имени. */
function getComputeCode(js, name) {
    const re = new RegExp("computePipeline\\('" + name + "',\\s*`([\\s\\S]*?)`", 'm');
    const m = js.match(re);
    return m ? m[1] : null;
}

/** Извлекает WGSL-код render-пайплайна по имени. */
function getRenderCode(js, name) {
    const re = new RegExp("renderPipeline\\('" + name + "',\\s*\\{[\\s\\S]*?module:\\s*gpu\\.shader\\(`([\\s\\S]*?)`\\)", 'm');
    const m = js.match(re);
    return m ? m[1] : null;
}

let changed = 0;
for (const id of ids) {
    const f = path.join(ssDir, id, 'script.js');
    if (!fs.existsSync(f)) continue;
    let js = fs.readFileSync(f, 'utf8');
    if (!/gpu:\s*true/.test(js)) continue;

    const computeNames = [...js.matchAll(/computePipeline\('(\w+)'/g)].map((m) => m[1]);
    const renderNames = [...js.matchAll(/renderPipeline\('(\w+)'/g)].map((m) => m[1]);
    if (!computeNames.length && !renderNames.length) continue;

    const orig = js;
    const fixes = [];

    // --- RENDER пайплайны ---
    for (const name of renderNames) {
        const code = getRenderCode(js, name);
        if (!code) continue;
        const bindings = parseBindings(code);
        if (!bindings.length) continue;

        const layoutVar = '_' + name + 'Layout';
        if (js.includes('const ' + layoutVar)) continue; // уже есть

        // Вставляем объявление перед gpu.renderPipeline('name'
        const callStr = "gpu.renderPipeline('" + name + "'";
        const callIdx = js.indexOf(callStr);
        if (callIdx === -1) continue;
        const lineStart = js.lastIndexOf('\n', callIdx) + 1;
        const indent = js.slice(lineStart, callIdx).match(/^[ \t]*/)[0];

        const entries = bindings
            .map((b) => `                { binding: ${b.binding}, type: '${b.type}', stages: 'all' }`)
            .join(',\n');
        const decl = indent + '/* Chromium 159: layout \'auto\' не извлекает uniform-struct\'ы. */\n'
            + indent + 'const ' + layoutVar + ' = gpu.uniformLayout([\n' + entries + '\n            ]);\n'
            + indent + 's.' + layoutVar + ' = ' + layoutVar + ';\n\n';
        js = js.slice(0, lineStart) + decl + js.slice(lineStart);

        // layout: в вызове renderPipeline (после '{')
        const callIdx2 = js.indexOf(callStr);
        const openIdx = js.indexOf('{', callIdx2 + callStr.length);
        const insertAt = openIdx + 1;
        js = js.slice(0, insertAt) + '\n' + indent + '    layout: ' + layoutVar + '.pipeline,'
            + js.slice(insertAt);

        // createBindGroup: layout: gpu.pipelines.name.getBindGroupLayout(0) → s._nameLayout.layout
        const bgRe = new RegExp('layout:\\s*gpu\\.pipelines\\.' + name + '\\.getBindGroupLayout\\(0\\)');
        if (bgRe.test(js)) {
            js = js.replace(bgRe, 'layout: s.' + layoutVar + '.layout');
        }
        fixes.push(name + '(render)');
    }

    // --- COMPUTE пайплайны ---
    for (const name of computeNames) {
        const code = getComputeCode(js, name);
        if (!code) continue;
        const bindings = parseBindings(code);
        if (!bindings.length) continue;

        const layoutVar = '_' + name + 'Layout';
        if (js.includes('const ' + layoutVar)) continue;

        // Вставляем объявление перед gpu.computePipeline('name'
        const callStr = "gpu.computePipeline('" + name + "'";
        const callIdx = js.indexOf(callStr);
        if (callIdx === -1) continue;
        const lineStart = js.lastIndexOf('\n', callIdx) + 1;
        const indent = js.slice(lineStart, callIdx).match(/^[ \t]*/)[0];

        const entries = bindings
            .map((b) => `                { binding: ${b.binding}, type: '${b.type}', stages: 'compute' }`)
            .join(',\n');
        const decl = indent + '/* Chromium 159: layout \'auto\' не извлекает uniform-struct\'ы. */\n'
            + indent + 'const ' + layoutVar + ' = gpu.uniformLayout([\n' + entries + '\n            ]);\n'
            + indent + 's.' + layoutVar + ' = ' + layoutVar + ';\n\n';
        js = js.slice(0, lineStart) + decl + js.slice(lineStart);

        // computePipeline(name, code, entry, opts) — добавляем 3-й и 4-й аргументы.
        // Ищем конец вызова: обратная кавычка + );  →  заменяем на `, 'main', { layout: ... });
        const callIdx2 = js.indexOf(callStr);
        // Находим закрывающую `); после начала вызова
        const backtickClose = js.indexOf('`);', callIdx2);
        if (backtickClose !== -1) {
            js = js.slice(0, backtickClose) + '`, \'main\', { layout: s.' + layoutVar + '.pipeline });'
                + js.slice(backtickClose + 3);
        }

        // createBindGroup: layout: gpu.pipelines.name.getBindGroupLayout(0) → s._nameLayout.layout
        const bgRe = new RegExp('layout:\\s*gpu\\.pipelines\\.' + name + '\\.getBindGroupLayout\\(0\\)');
        if (bgRe.test(js)) {
            js = js.replace(bgRe, 'layout: s.' + layoutVar + '.layout');
        }
        fixes.push(name + '(compute)');
    }

    if (js !== orig) {
        fs.writeFileSync(f, js, 'utf8');
        changed++;
        console.log('исправлен', id, ':', fixes.join(', '));
    }
}
console.log('Всего исправлено сцен:', changed);