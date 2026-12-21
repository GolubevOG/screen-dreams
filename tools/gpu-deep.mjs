/* Глубокая диагностика: вручную повторяем путь initGPU сцены и смотрим,
 * на каком шаге всё ломается. */
import { launch, urlFor } from './lib.mjs';

const id = process.argv[2];
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
await new Promise((r) => setTimeout(r, 2000));

const res = await page.evaluate(async () => {
    const out = { steps: [] };
    try {
        out.steps.push('navigator.gpu: ' + !!navigator.gpu);
        const adapter = await navigator.gpu.requestAdapter();
        out.steps.push('adapter: ' + !!adapter);
        const device = await adapter.requestDevice();
        out.steps.push('device: ' + !!device);
        const canvas = document.querySelector('canvas');
        out.steps.push('canvas: ' + !!canvas);
        const ctx = canvas.getContext('webgpu');
        out.steps.push('webgpu ctx: ' + !!ctx);
        const format = navigator.gpu.getPreferredCanvasFormat();
        out.steps.push('format: ' + format);
        ctx.configure({ device, format, alphaMode: 'premultiplied' });
        out.steps.push('configure: ok');

        // Пробуем создать минимальный pipeline
        const module = device.createShaderModule({
            code: `
@vertex
fn vs_main(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
    var p = array<vec2<f32>, 3>(vec2<f32>(-1,-1), vec2<f32>(3,-1), vec2<f32>(-1,3));
    return vec4<f32>(p[vi], 0.0, 1.0);
}
@fragment
fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0, 0.0, 0.0, 1.0); }
`
        });
        out.steps.push('shader module: ' + !!module);
        const pipe = device.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint: 'vs_main' },
            fragment: { module, entryPoint: 'fs_main', targets: [{ format }] },
            primitive: { topology: 'triangle-list' }
        });
        out.steps.push('pipeline: ' + !!pipe);

        // Пробуем нарисовать кадр
        const enc = device.createCommandEncoder();
        const pass = enc.beginRenderPass({
            colorAttachments: [{
                view: ctx.getCurrentTexture().createView(),
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                loadOp: 'clear',
                storeOp: 'store'
            }]
        });
        pass.setPipeline(pipe);
        pass.draw(3);
        pass.end();
        device.queue.submit([enc.finish()]);
        out.steps.push('render frame: ok');

        await device.queue.onSubmittedWorkDone();
        out.steps.push('work done: ok');
        out.ok = true;
    } catch (e) {
        out.ok = false;
        out.error = String(e && e.message ? e.message : e).slice(0, 400);
    }
    return out;
});

console.log(JSON.stringify(res, null, 2));
await browser.close();