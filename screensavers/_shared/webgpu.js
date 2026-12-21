/* Screen Dreams — GPU-модуль для WebGPU-сцен.
 *
 * Чистый нативный API, ноль зависимостей. Подключается в index.html
 * после script.js (вшивается tools/jekyllify.mjs):
 *   <script src="script.js"></script>
 *   <script src="webgpu.js"></script>
 *
 * Контракт сцены:
 *   SS.start({
 *     gpu: true,                       // объявление: вшить webgpu.js
 *     init(s) { ... },                 // CPU-путь (fallback или данные сцены)
 *     frame(s) { ... }                 // вызывается каждый кадр
 *   });
 *
 * Сцена может работать и на GPU, и на Canvas 2D: если WebGPU нет,
 * kit.js вызывает тот же frame(s), и сцена обязана уметь рисовать
 * через 2D-контекст (проверка: window.SS.gpu && window.SS.gpu.supported()).
 *
 * Что даёт модуль:
 *  - инициализация adapter/device/context с DPR как у kit.js;
 *  - палитра WGSL-чанков (шум, палитры, хеши) для вставки в шейдеры;
 *  - буфер частиц (position/velocity/color) с упаковкой во float32;
 *  - fullscreen-треугольник и helper для render/compute pipeline;
 *  - кадры через requestAnimationFrame — цикл общий с kit.js.
 */
(function () {
    'use strict';

    /* ------------------------------------------------------------------ */
    /* WGSL-чанты: общие для сцен функции                                  */
    /* ------------------------------------------------------------------ */

    /* Хеш-функции и шум. Вставляются в compute/fragment шейдеры.
     * ВНИМАНИЕ: имена локальных переменных внутри функций не должны
     * совпадать с именами параметров — WGSL считает это redeclaration. */
    const WGSL_NOISE = `
fn hash21(p0: vec2<f32>) -> f32 {
    var q = fract(p0 * vec2(123.34, 456.21));
    q += dot(q, q + 45.32);
    return fract(q.x * q.y);
}

fn hash31(p0: vec3<f32>) -> f32 {
    var q = fract(p0 * vec3(123.34, 456.21, 789.92));
    q += dot(q, q + 45.32);
    return fract((q.x + q.y) * q.z);
}

fn noise2(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(hash21(i), hash21(i + vec2(1, 0)), u.x),
        mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), u.x),
        u.y
    );
}

fn fbm2(p: vec2<f32>) -> f32 {
    var sum = 0.0;
    var amp = 0.5;
    var q = p;
    for (var i = 0; i < 5; i = i + 1) {
        sum = sum + amp * noise2(q);
        q = q * 2.03;
        amp = amp * 0.5;
    }
    return sum;
}

fn hsv2rgb(h: f32, s: f32, v: f32) -> vec3<f32> {
    let i = floor(h * 6.0);
    let f = fract(h * 6.0);
    let p = vec3(v, v * (1.0 - s), v * (1.0 - s * f));
    let q = vec3(v * (1.0 - s * (1.0 - f)), v * (1.0 - s), v);
    let r = i % 6.0;
    if (r < 1.0) { return vec3(p.x, q.z, p.y); }
    if (r < 2.0) { return vec3(p.y, p.x, q.y); }
    if (r < 3.0) { return vec3(q.y, p.y, p.x); }
    if (r < 4.0) { return vec3(p.z, q.x, p.y); }
    if (r < 5.0) { return vec3(p.y, p.z, q.x); }
    return vec3(q.y, p.y, p.z);
}
`;

    /* ------------------------------------------------------------------ */
    /* GPU-объект сцены                                                    */
    /* ------------------------------------------------------------------ */

    class GPU {
        constructor(canvas, s) {
            this.canvas = canvas;
            this.s = s;
            this.device = null;
            this.context = null;
            this.pipelines = {};
            this.buffers = {};
            this.ready = false;
        }

        /** Инициализация устройства и контекста. Бросает, если WebGPU нет. */
        async open() {
            if (!navigator.gpu) throw new Error('WebGPU не поддерживается');
            const adapter = await navigator.gpu.requestAdapter({
                powerPreference: 'high-performance'
            });
            if (!adapter) throw new Error('GPU-адаптер не найден');
            this.device = await adapter.requestDevice();
            installDeviceHooks(this.device);
            this.context = this.canvas.getContext('webgpu');
            if (!this.context) throw new Error('webgpu-context не получен');
            const format = navigator.gpu.getPreferredCanvasFormat();
            this.format = format;
            this.context.configure({
                device: this.device,
                format: format,
                alphaMode: 'premultiplied'
            });
            this.ready = true;
            return this;
        }

        /** Вызывается сценой при resize: перенастраивает контекст под новый размер. */
        resize() {
            if (this.context) {
                this.context.configure({
                    device: this.device,
                    format: this.format,
                    alphaMode: 'premultiplied'
                });
            }
        }

        /** Компиляция шейдера с общими чанками. */
        shader(code) {
            return this.device.createShaderModule({ code: WGSL_NOISE + code });
        }

        /** Render pipeline: fullscreen-треугольник, аддитивный блендинг по умолчанию. */
        renderPipeline(name, opts) {
            if (this.pipelines[name]) return this.pipelines[name];
            const module = typeof opts.module === 'string' ? this.shader(opts.module) : opts.module;
            /* Аддитивный блендинг по умолчанию. ВАЖНО: Chromium требует
             * явные alpha-факторы — без них createRenderPipeline падает
             * с «blend.alpha: Required member is undefined», и вся сцена
             * молча уходит в fallback. Поэтому alpha задаётся явно. */
            const blend = opts.blend === false
                ? undefined
                : {
                    color: {
                        srcFactor: 'src-alpha',
                        dstFactor: 'one',
                        operation: 'add'
                    },
                    alpha: {
                        srcFactor: 'one',
                        dstFactor: 'one',
                        operation: 'add'
                    }
                };
            const pipe = this.device.createRenderPipeline({
                layout: 'auto',
                vertex: { module, entryPoint: opts.vertex || 'vs_main' },
                fragment: {
                    module,
                    entryPoint: opts.fragment || 'fs_main',
                    targets: [{ format: this.format, blend }]
                },
                primitive: { topology: 'triangle-list' },
                ...(opts.depth ? { depthStencil: opts.depth } : {})
            });
            this.pipelines[name] = pipe;
            return pipe;
        }

        /** Compute pipeline. */
        computePipeline(name, code, entry) {
            if (this.pipelines[name]) return this.pipelines[name];
            const module = typeof code === 'string' ? this.shader(code) : code;
            const pipe = this.device.createComputePipeline({
                layout: 'auto',
                compute: { module, entryPoint: entry || 'main' }
            });
            this.pipelines[name] = pipe;
            return pipe;
        }

        /** Буфер с флагами; при sizeChanged пересоздаётся. */
        buffer(name, data, usage, sizeChanged) {
            let b = this.buffers[name];
            if (b && !sizeChanged && b.data === data) return b;
            if (b) b.buffer.destroy();
            const size = data.byteLength;
            const buffer = this.device.createBuffer({
                size: Math.max(4, size),
                usage: usage | GPU.STORAGE | GPU.COPY_DST
            });
            this.device.queue.writeBuffer(buffer, 0, data);
            b = this.buffers[name] = { buffer, data, size };
            return b;
        }

        /** Кадрирование: begin render pass с очисткой цветом. */
        frameBegin(color) {
            this.encoder = this.device.createCommandEncoder();
            this.pass = this.encoder.beginRenderPass({
                colorAttachments: [{
                    view: this.context.getCurrentTexture().createView(),
                    clearValue: color || { r: 0, g: 0, b: 0, a: 1 },
                    loadOp: 'clear',
                    storeOp: 'store'
                }]
            });
        }

        frameEnd() {
            this.pass.end();
            this.device.queue.submit([this.encoder.finish()]);
        }
    }

    GPU.STORAGE = 0x00000080; // 0x80
    GPU.COPY_DST = 0x00000002; // 0x02
    GPU.COPY_SRC = 0x00000001; // 0x01
    GPU.MAP_READ = 0x00000004; // 0x04
    GPU.MAP_WRITE = 0x00000008; // 0x08
    GPU.VERTEX = 0x00000020; // 0x20

    /* Глобальный флаг ошибок шейдеров: сцены могут проверить, что их
     * GPU-пайплайн действительно скомпилировался и рисует, а не молча
     * упал в fallback. Сцена может повесить обработчик: gpu.onError = fn. */
    window.__sdShaderError = null;

    function reportShaderError(msg) {
        window.__sdShaderError = msg;
        if (api.onError) {
            try { api.onError(msg); } catch (e) { /* ошибки обработчика игнорируем */ }
        }
    }

    /* Ловим ошибки компиляции шейдеров и ошибки устройства: по умолчанию
     * WebGPU молчит, и сцена думает, что она на GPU, хотя рисует fallback. */
    function installDeviceHooks(device) {
        const origUncx = device.uncapturedError;
        device.uncapturedError = function (error) {
            reportShaderError((error && error.message) || 'неизвестная ошибка устройства');
            if (origUncx) origUncx.call(this, error);
        };
    }

    /* ------------------------------------------------------------------ */
    /* Регистрация в SS                                                    */
    /* ------------------------------------------------------------------ */

    /* Инициализация GPU из сцены: SS.gpu.open(canvas) → GPU-объект.
     * Сцена обязана сама проверить SS.gpu.supported() и иметь fallback. */
    async function open(canvas) {
        const gpu = new GPU(canvas);
        await gpu.open();
        return gpu;
    }

    const api = {
        GPU: GPU,
        WGSL_NOISE: WGSL_NOISE,
        open: open,
        /** Есть ли WebGPU в этом браузере. */
        supported() {
            return typeof navigator !== 'undefined' && !!navigator.gpu;
        },
        /** Была ли ошибка компиляции/устройства с момента запуска. */
        error() {
            return window.__sdShaderError;
        },
        onError: null
    };

    if (window.SS) {
        window.SS.gpu = api;
        window.SS.hasGPU = api.supported;
    } else {
        window.SSGPU = api;
    }
})();