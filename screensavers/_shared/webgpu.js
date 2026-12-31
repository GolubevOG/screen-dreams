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

        /** Инициализация устройства и контекста. Бросает, если WebGPU нет.
         *  Любая причина сбоя запоминается в api.lastError и уходит в
         *  api.onError, чтобы сцена/kit могли показать пользователю
         *  понятное предупреждение, а не молча уйти в fallback. */
        async open() {
            try {
                if (!navigator.gpu) throw new Error('WebGPU не поддерживается этим браузером');
                const adapter = await navigator.gpu.requestAdapter();
                if (!adapter) throw new Error('GPU-адаптер не найден: видеокарта недоступна или отключена');
                this.device = await adapter.requestDevice();
                installDeviceHooks(this.device);
                try {
                    this.context = this.canvas.getContext('webgpu');
                } catch (ctxErr) {
                    throw new Error('не удалось создать WebGPU-контекст: ' + (ctxErr && ctxErr.message ? ctxErr.message : ctxErr));
                }
                if (!this.context) throw new Error('WebGPU-контекст не получен');
                const format = navigator.gpu.getPreferredCanvasFormat();
                this.format = format;
                this.context.configure({
                    device: this.device,
                    format: format,
                    alphaMode: 'premultiplied'
                });
                this.ready = true;
                return this;
            } catch (e) {
                reportGpuFailure(e && e.message ? e.message : String(e));
                throw e;
            }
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
            const module = this.device.createShaderModule({ code: WGSL_NOISE + code });
            /* Проверяем компиляцию модуля: createShaderModule не бросает
             * ошибки парсинга — модуль становится невалидным, layout
             * пайплайна пустым, и сцена рисует чёрный кадр. Показываем
             * сообщения компилятора в консоль. */
            module.getCompilationInfo().then((info) => {
                if (info.messages.length) {
                    const text = info.messages
                        .map((m) => (m.type || 'error') + ':' + m.lineNum + ': ' + m.message)
                        .join('\n');
                    reportShaderError(text);
                }
            }).catch(() => { /* getCompilationInfo не поддержан — молчим */ });
            return module;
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
                layout: opts.layout || 'auto',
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

        /** Явный BindGroupLayout для uniform-полей сцены.
         *  В Chromium 159 layout: 'auto' НЕ извлекает uniform-struct'ы:
         *  getBindGroupLayout(0) возвращает пустой layout, createBindGroup
         *  падает («binding index 0 not present»), и сцена рисует чёрный
         *  кадр. Решение: описать binding'и явно и передать pipelineLayout.
         *  usage:
         *    const layout = gpu.uniformLayout([{ binding: 0, type: 'uniform', stages: 'all' }]);
         *    gpu.renderPipeline('name', { layout: layout.pipeline, ... })
         *    gpu.pass.setBindGroup(0, device.createBindGroup({ layout: layout.layout, ... }))
         *  type: 'uniform' | 'storage-read' | 'storage-write' (для compute). */
        uniformLayout(entries) {
            const list = entries.map((e) => ({
                binding: e.binding,
                visibility: e.stages === 'compute'
                    ? GPUShaderStage.COMPUTE
                    : (GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT),
                buffer: { type: e.type === 'storage-write' ? 'storage' : (e.type === 'storage-read' ? 'read-only-storage' : 'uniform') }
            }));
            const layout = this.device.createBindGroupLayout({ entries: list });
            const pipeline = this.device.createPipelineLayout({ bindGroupLayouts: [layout] });
            return { layout, pipeline };
        }

        /** Compute pipeline. opts.layout — явный pipelineLayout (см. uniformLayout).
         *  В Chromium 159 auto-layout не извлекает uniform-struct'ы и в compute. */
        computePipeline(name, code, entry, opts) {
            if (this.pipelines[name]) return this.pipelines[name];
            const module = typeof code === 'string' ? this.shader(code) : code;
            const pipe = this.device.createComputePipeline({
                layout: (opts && opts.layout) || 'auto',
                compute: { module, entryPoint: entry || 'main' }
            });
            this.pipelines[name] = pipe;
            return pipe;
        }

        /** Буфер с флагами; при sizeChanged пересоздаётся.
         *  usage от сцены — базовый (UNIFORM 0x40, STORAGE 0x80 и т.п.).
         *  COPY_DST добавляем всегда (writeBuffer при создании и обновлении).
         *  ВАЖНО: нельзя форсировать STORAGE — uniform-буфтер с STORAGE-битом
         *  Chromium отбраковывает (usage invalid), и вся сцена падает. */
        buffer(name, data, usage, sizeChanged) {
            let b = this.buffers[name];
            if (b && !sizeChanged && b.data === data) return b;
            if (b) b.buffer.destroy();
            const size = data.byteLength;
            /* Сцены передают базовый usage числом: 0x02 (COPY_DST в старой
             * нумерации) для uniform-буферов, STORAGE|COPY_SRC|COPY_DST для
             * storage. В Chromium 159 нумерация GPUBufferUsage ИЗМЕНИЛАСЬ:
             * COPY_DST=8, MAP_WRITE=2, COPY_SRC=4, MAP_READ=1. Поэтому наши
             * старые константы 0x02/0x08 означают обратное. Приводим старые
             * числовые usage к новым GPUBufferUsage-флагам. */
            let finalUsage = this._toUsage(usage) | GPUBufferUsage.COPY_DST;
            if (usage === 0x02) finalUsage |= GPUBufferUsage.UNIFORM;
            const buffer = this.device.createBuffer({
                size: Math.max(4, size),
                usage: finalUsage
            });
            this.device.queue.writeBuffer(buffer, 0, data);
            b = this.buffers[name] = { buffer, data, size };
            return b;
        }

        /** Старая числовая нумерация (0x01=COPY_SRC, 0x02=COPY_DST, 0x04=MAP_READ,
         *  0x08=MAP_WRITE, 0x20=VERTEX, 0x40=UNIFORM, 0x80=STORAGE) → новая
         *  нумерация Chromium 159 (COPY_SRC=4, COPY_DST=8, MAP_READ=1, MAP_WRITE=2). */
        _toUsage(oldUsage) {
            let out = 0;
            if (oldUsage & 0x01) out |= GPUBufferUsage.COPY_SRC; // 0x01 → COPY_SRC
            if (oldUsage & 0x02) out |= GPUBufferUsage.COPY_DST; // 0x02 → COPY_DST
            if (oldUsage & 0x04) out |= GPUBufferUsage.MAP_READ; // 0x04 → MAP_READ
            if (oldUsage & 0x08) out |= GPUBufferUsage.MAP_WRITE; // 0x08 → MAP_WRITE
            if (oldUsage & 0x20) out |= GPUBufferUsage.VERTEX; // 0x20 → VERTEX
            if (oldUsage & 0x40) out |= GPUBufferUsage.UNIFORM; // 0x40 → UNIFORM
            if (oldUsage & 0x80) out |= GPUBufferUsage.STORAGE; // 0x80 → STORAGE
            return out;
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
    GPU.UNIFORM = 0x00000040; // 0x40

    /* Глобальный флаг ошибок шейдеров: сцены могут проверить, что их
     * GPU-пайплайн действительно скомпилировался и рисует, а не молча
     * упал в fallback. Сцена может повесить обработчик: gpu.onError = fn. */
    window.__sdShaderError = null;

    /* Причина, по которой GPU-путь не завёлся (нет WebGPU, нет адаптера,
     * не создался контекст). Сцены ловят исключение и уходят в fallback,
     * но пользователь должен видеть, почему сцена упрощённая. */
    window.__sdGpuError = null;

    function reportGpuFailure(msg) {
        window.__sdGpuError = msg;
        /* Причина попадает в window.__sdGpuError и в onError, а kit.js
         * показывает её человеку баннером. Раньше ошибка getContext('webgpu')
         * вылетала необработанной и сцена молча рисовала чёрный экран. */
        if (api.onError) {
            try { api.onError(msg); } catch (e) { /* ошибки обработчика игнорируем */ }
        }
    }

    function reportShaderError(msg) {
        window.__sdShaderError = msg;
        if (api.onError) {
            try { api.onError(msg); } catch (e) { /* ошибки обработчика игнорируем */ }
        }
    }

    /* Ловим ошибки компиляции шейдеров и ошибки устройства: по умолчанию
     * WebGPU молчит, и сцена думает, что она на GPU, хотя рисует fallback.
     * ВАЖНО: у GPUDevice НЕТ свойства uncapturedError (старый код писал туда
     * и ошибки глохли). Реальный API — событие 'uncapturederror' / свойство
     * onuncapturederror. Без этого хука ошибки WGSL невидимы: сцена получает
     * пустой bind group layout и чёрный кадр без единого сообщения. */
    function installDeviceHooks(device) {
        device.addEventListener('uncapturederror', function (event) {
            var err = event && event.error;
            reportShaderError((err && err.message) || 'неизвестная ошибка устройства');
        });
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
        /** Причина, по которой GPU-путь не завёлся (null — всё хорошо). */
        failure() {
            return window.__sdGpuError;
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