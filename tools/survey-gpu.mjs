/* Разведка GPU-сцен: какие pipeline, какие bindings, какие uniform-структуры.
 * Вывод для ручного применения явного layout. */
import fs from 'node:fs';
import path from 'node:path';

const ssDir = path.resolve('screensavers');
const ids = fs.readdirSync(ssDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name);

for (const id of ids) {
    const f = path.join(ssDir, id, 'script.js');
    if (!fs.existsSync(f)) continue;
    const js = fs.readFileSync(f, 'utf8');
    if (!/gpu:\s*true/.test(js)) continue;

    // Находим renderPipeline и computePipeline вызовы
    const renderCalls = [...js.matchAll(/renderPipeline\('(\w+)'/g)].map((m) => m[1]);
    const computeCalls = [...js.matchAll(/computePipeline\('(\w+)'/g)].map((m) => m[1]);
    // Находим uniform-struct'ы в WGSL
    const structs = [...js.matchAll(/struct\s+(\w+)\s*\{([^}]*)\}/g)]
        .filter((m) => /uniform/.test(js.slice(Math.max(0, m.index - 200), m.index)))
        .map((m) => m[1]);
    // Находим binding'и
    const bindings = [...js.matchAll(/@group\(0\)\s*@binding\((\d+)\)\s*var<(uniform|storage[^>]*)>\s*(\w+):/g)]
        .map((m) => ({ binding: +m[1], type: m[2], name: m[3] }));

    console.log('\n=== ' + id + ' ===');
    console.log('  render:', renderCalls.join(', ') || 'нет');
    console.log('  compute:', computeCalls.join(', ') || 'нет');
    console.log('  bindings:', bindings.map((b) => `${b.binding}:${b.type}:${b.name}`).join(', ') || 'нет');
}