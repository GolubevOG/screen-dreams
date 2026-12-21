/* Сравнение: создаёт ли ocean pipeline успешно, а voronoi — нет.
 * Оба через один и тот же renderPipeline(). */
import { launch, urlFor } from './lib.mjs';

const browser = await launch();

for (const id of ['ocean', 'voronoi']) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 800));

    const r = await page.evaluate(async () => {
        try {
            const gpu = await window.SS.gpu.open(document.querySelector('canvas'));
            // Минимальный шейдер с storage-буфером (как у voronoi)
            const pts = new Float32Array(78 * 4);
            gpu.buffer('pts', pts, 0x03, true);
            gpu.buffer('params', new Float32Array(4), 0x02, true);
            gpu.renderPipeline('test', {
                module: gpu.shader(`
@group(0) @binding(1) var<storage, read> pts: array<vec4<f32>>;
struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs_main(@builtin(vertex_index) vi: u32) -> VSOut {
    var out: VSOut;
    var p = array<vec2<f32>, 3>(vec2(-1,-1), vec2(3,-1), vec2(-1,3));
    out.pos = vec4(p[vi], 0.0, 1.0);
    out.uv = (p[vi] + 1.0) * 0.5;
    return out;
}
@fragment fn fs_main(in: VSOut) -> @location(0) vec4<f32> { return vec4(in.uv, 0.0, 1.0); }
`)
            });
            return 'pipeline OK';
        } catch (e) {
            return 'ОШИБКА: ' + (e.message || String(e)).slice(0, 300);
        }
    });

    console.log(id.padEnd(10) + r);
    await page.close();
}
await browser.close();