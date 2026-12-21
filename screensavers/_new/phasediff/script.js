/* Phasediff — фазовые поля и домены.
 *
 * Сетка осцилляторов с фазами, которые синхронизируются по локальным
 * правилам (модель Kuramoto с запаздыванием). Формируются домены —
 * области одинаковых фаз, которые растут и сливаются. Отрисовка —
 * цвет по фаной, границы доменов подсвечены.
 *
 * Симуляция на compute shader: сетка 256×256, каждый пиксель —
 * осциллятор. Отрисовка — fragment-шейдер.
 *
 * Fallback: упрощённые домены на Canvas 2D.
 */
SS.start({
    title: 'Phasediff',
    gpu: true,

    init(s) {
        s.random = SS.rng(525252);
        this.initGrid(s);
    },

    initGrid(s) {
        const n = 256;
        s.gridSize = n;
        s.phase = new Float32Array(n * n);
        for (let i = 0; i < n * n; i++) {
            s.phase[i] = s.random() * SS.TAU;
        }
        s._gpu = null;
        s._gpuReady = false;
    },

    async initGPU(s) {
        if (!SS.gpu || !SS.gpu.supported()) return false;
        try {
            const gpu = await SS.gpu.open(s.canvas);
            s._gpu = gpu;
            const n = s.gridSize;

            gpu.computePipeline('phase', `
                struct Params {
                    dt: f32,
                    size: u32,
                    coupling: f32,
                    _pad: f32,
                };
                @group(0) @binding(0) var<storage, read> phaseIn: array<f32>;
                @group(0) @binding(1) var<storage, read_write> phaseOut: array<f32>;
                @group(0) @binding(2) var<uniform> params: Params;

                @compute @workgroup_size(16, 16)
                fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
                    let n = params.size;
                    let x = gid.x;
                    let y = gid.y;
                    if (x >= n || y >= n) { return; }
                    let i = y * n + x;

                    // Средняя фаза соседей (модель Куромото)
                    var sumSin = 0.0;
                    var count = 0.0;
                    for (var dy = -1; dy <= 1; dy = dy + 1) {
                        for (var dx = -1; dx <= 1; dx = dx + 1) {
                            if (dx == 0 && dy == 0) { continue; }
                            let nx = (x + dx + n) % n;
                            let ny = (y + dy + n) % n;
                            let j = ny * n + nx;
                            sumSin += sin(phaseIn[j] - phaseIn[i]);
                            count += 1.0;
                        }
                    }

                    // Базовая частота + синхронизация
                    let omega = 1.5 + fract(f32(i) * 0.017) * 0.5;
                    let newPhase = phaseIn[i] + (omega + params.coupling * sumSin / count) * params.dt;
                    phaseOut[i] = mod(newPhase, 6.28318);
                }
            `);

            gpu.renderPipeline('domains', {
                module: gpu.shader(`
                    struct VSOut {
                        @builtin(position) pos: vec4<f32>,
                        @location(0) uv: vec2<f32>,
                    };
                    struct Params {
                        size: f32,
                        _pad: vec3<f32>,
                    };
                    @group(0) @binding(0) var<storage, read> phase: array<f32>;
                    @group(0) @binding(1) var<uniform> params: Params;

                    @vertex
                    fn vs_main(@builtin(vertex_index) vi: u32) -> VSOut {
                        var out: VSOut;
                        var p = array<vec2<f32>, 3>(
                            vec2<f32>(-1.0, -1.0),
                            vec2<f32>(3.0, -1.0),
                            vec2<f32>(-1.0, 3.0)
                        );
                        out.pos = vec4<f32>(p[vi], 0.0, 1.0);
                        out.uv = (p[vi] + 1.0) * 0.5;
                        return out;
                    }

                    @fragment
                    fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
                        let n = u32(params.size);
                        let x = u32(in.uv.x * params.size);
                        let y = u32((1.0 - in.uv.y) * params.size);
                        let i = y * n + x;
                        let ph = phase[i];

                        // Цвет по фазе: радуга
                        let hue = ph / 6.28318;
                        var col = hsv2rgb(hue, 0.85, 0.9);

                        // Границы доменов: резкие смены фазы подсвечены
                        let right = phase[y * n + min(x + 1u, n - 1u)];
                        let down = phase[min(y + 1u, n - 1u) * n + x];
                        let edge = abs(sin((ph - right) * 0.5)) + abs(sin((ph - down) * 0.5));
                        col += vec3<f32>(edge * 0.3);

                        return vec4<f32>(col, 1.0);
                    }
                `),
                blend: false
            });

            gpu.buffer('phaseIn', s.phase, SS.gpu.GPU.STORAGE | 0x01 | 0x02);
            gpu.buffer('phaseOut', new Float32Array(n * n), SS.gpu.GPU.STORAGE | 0x01 | 0x02);
            gpu.buffer('params', new Float32Array([0.016, n, 2.0, 0]), 0x02, true);
            s._pingPong = false;
            s._gpuReady = true;
            return true;
        } catch (e) {
            return false;
        }
    },

    async frame(s) {
        if (s._gpu === null && !s._gpuTried) {
            s._gpuTried = true;
            await this.initGPU(s);
        }

        if (s._gpuReady && s._gpu) {
            const gpu = s._gpu;
            const n = s.gridSize;
            // Сила связи пульсирует
            const coupling = 2.0 + Math.sin(s.t * 0.1) * 1.0;
            gpu.device.queue.writeBuffer(gpu.buffers.params.buffer, 0,
                new Float32Array([s.dt, n, coupling, 0]));

            const cencode = gpu.device.createCommandEncoder();
            const cpass = cencode.beginComputePass();
            cpass.setPipeline(gpu.pipelines.phase);

            const ping = s._pingPong;
            const inP = ping ? gpu.buffers.phaseOut : gpu.buffers.phaseIn;
            const outP = ping ? gpu.buffers.phaseIn : gpu.buffers.phaseOut;

            cpass.setBindGroup(0, gpu.device.createBindGroup({
                layout: gpu.pipelines.phase.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: { buffer: inP.buffer } },
                    { binding: 1, resource: { buffer: outP.buffer } },
                    { binding: 2, resource: { buffer: gpu.buffers.params.buffer } }
                ]
            }));
            cpass.dispatchWorkgroups(Math.ceil(n / 16), Math.ceil(n / 16));
            cpass.end();
            gpu.device.queue.submit([cencode.finish()]);
            s._pingPong = !ping;

            const viewP = s._pingPong ? gpu.buffers.phaseIn : gpu.buffers.phaseOut;
            gpu.frameBegin({ r: 0, g: 0, b: 0, a: 1 });
            gpu.pass.setPipeline(gpu.pipelines.domains);
            gpu.pass.setBindGroup(0, gpu.device.createBindGroup({
                layout: gpu.pipelines.domains.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: { buffer: viewP.buffer } },
                    { binding: 1, resource: { buffer: gpu.buffers.params.buffer } }
                ]
            }));
            gpu.pass.draw(3);
            gpu.frameEnd();
            return;
        }

        this.drawFallback(s);
    },

    drawFallback(s) {
        const { ctx, w, h, t } = s;
        if (!ctx) return;
        // Упрощённые домены: радужные области
        const img = ctx.createImageData(w, h);
        const d = img.data;
        for (let y = 0; y < h; y += 2) {
            for (let x = 0; x < w; x += 2) {
                const ph = Math.sin(x * 0.02 + t) * Math.cos(y * 0.02 - t * 0.5);
                const hue = (ph * 0.5 + 0.5) * 360;
                const [r, g, b] = SS.hsl2rgb(hue, 80, 55);
                const o = (y * w + x) * 4;
                d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
            }
        }
        ctx.putImageData(img, 0, 0);
        SS.vignette(ctx, w, h, 0.8);
    }
});