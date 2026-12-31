/* kit.js */
/* Screen Dreams — общий рантайм заставок.
 *
 * Любая заставка подключается так:
 *   <canvas id="canvas"></canvas>
 *   <script src="../_shared/kit.js"></script>
 *   <script src="script.js"></script>
 *
 * В script.js:
 *   SS.start({
 *     init(s) { ... },   // вызывается при старте и при каждом resize
 *     frame(s) { ... }   // вызывается каждый кадр, s.t — секунды, s.dt — шаг
 *   });
 *
 * Что даёт kit:
 *  - canvas с учётом devicePixelRatio (не мыло на retina/4K)
 *  - время в секундах вместо счётчика кадров (одинаковая скорость на любом FPS)
 *  - авто-пауза, когда вкладка скрыта
 *  - режим ?preview=1 → без контролов, ограничение кадров
 *  - адаптивное понижение качества, если не тянет
 *  - общие утилиты: случайные числа с сидом, шум, палитры, свечение, виньетка
 *  - контролы «Назад» / «Полный экран», Escape, watermark — вставляются сами
 */
(function () {
    'use strict';

    const DPR_CAP = 2;
    const PREVIEW_FPS = 30;

    /* ------------------------------------------------------------------ */
    /* Утилиты                                                             */
    /* ------------------------------------------------------------------ */

    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    const lerp = (a, b, t) => a + (b - a) * t;
    const smoothstep = (t) => {
        const x = clamp(t, 0, 1);
        return x * x * (3 - 2 * x);
    };
    const TAU = Math.PI * 2;

    /* Ошибка кадра: один раз сообщаем и неspam-им консоль. Сцены с GPU
     * могут падать в fallback по разным причинам — важно увидеть это. */
    function reportFrameError(e) {
        window.__sdFrameError = String(e && e.message ? e.message : e).slice(0, 300);
        if (window.SS && window.SS.gpu && window.SS.gpu.onError) {
            try { window.SS.gpu.onError(window.__sdFrameError); } catch (e2) { /* тихо */ }
        }
    }

    /** Генератор псевдослучайных чисел с сидом (mulberry32). */
    function rng(seed) {
        let a = seed >>> 0;
        return function () {
            a = (a + 0x6d2b79f5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    /** Двумерный value-noise с плавной интерполяцией. Возвращает 0..1. */
    function makeNoise(seed) {
        const random = rng(seed);
        const size = 256;
        const table = new Float32Array(size * size);
        for (let i = 0; i < table.length; i++) table[i] = random();

        const at = (x, y) => table[((y & 255) << 8) + (x & 255)];

        function noise2(x, y) {
            const xi = Math.floor(x);
            const yi = Math.floor(y);
            const xf = smoothstep(x - xi);
            const yf = smoothstep(y - yi);
            const a = at(xi, yi);
            const b = at(xi + 1, yi);
            const c = at(xi, yi + 1);
            const d = at(xi + 1, yi + 1);
            return lerp(lerp(a, b, xf), lerp(c, d, xf), yf);
        }

        /** Фрактальный шум из нескольких октав. */
        noise2.fbm = function (x, y, octaves, lacunarity, gain) {
            let amp = 1;
            let freq = 1;
            let sum = 0;
            let norm = 0;
            const oct = octaves || 4;
            for (let i = 0; i < oct; i++) {
                sum += noise2(x * freq, y * freq) * amp;
                norm += amp;
                amp *= gain === undefined ? 0.5 : gain;
                freq *= lacunarity === undefined ? 2 : lacunarity;
            }
            return sum / norm;
        };

        return noise2;
    }

    const hsl = (h, s, l, a) =>
        a === undefined
            ? 'hsl(' + h + ',' + s + '%,' + l + '%)'
            : 'hsla(' + h + ',' + s + '%,' + l + '%,' + a + ')';

    /** HSL (h 0..360, s/l 0..100) → [r, g, b] 0..255. Для fallback-путей,
     * которым нужны пиксели ImageData, а не CSS-цвет. */
    function hsl2rgb(h, s, l) {
        const hh = ((h % 360) + 360) % 360;
        const ss = clamp(s, 0, 100) / 100;
        const ll = clamp(l, 0, 100) / 100;
        const c = (1 - Math.abs(2 * ll - 1)) * ss;
        const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
        const m = ll - c / 2;
        let r = 0, g = 0, b = 0;
        if (hh < 60) { r = c; g = x; }
        else if (hh < 120) { r = x; g = c; }
        else if (hh < 180) { g = c; b = x; }
        else if (hh < 240) { g = x; b = c; }
        else if (hh < 300) { r = x; b = c; }
        else { r = c; b = x; }
        return [
            Math.round((r + m) * 255),
            Math.round((g + m) * 255),
            Math.round((b + m) * 255)
        ];
    }

    /** Мягкое радиальное свечение. Аддитивное — само переключает режим. */
    function glow(ctx, x, y, radius, color, alpha) {
        if (radius <= 0) return;
        const prev = ctx.globalCompositeOperation;
        ctx.globalCompositeOperation = 'lighter';
        const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
        grad.addColorStop(0, color);
        grad.addColorStop(1, 'transparent');
        ctx.globalAlpha = alpha === undefined ? 1 : alpha;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = prev;
    }

    /** Затемнение по краям экрана — добавляет глубину плоским сценам. */
    function vignette(ctx, w, h, strength, color) {
        const s = strength === undefined ? 0.75 : strength;
        const grad = ctx.createRadialGradient(
            w * 0.5, h * 0.5, Math.min(w, h) * 0.25,
            w * 0.5, h * 0.5, Math.hypot(w, h) * 0.75
        );
        grad.addColorStop(0, 'transparent');
        grad.addColorStop(1, color || 'rgba(0,0,0,' + s + ')');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
    }

    /* ------------------------------------------------------------------ */
    /* Дешёвый блюр вместо ctx.filter                                      */
    /* ------------------------------------------------------------------ */

    /* ctx.filter = 'blur(Npx)' заставляет движок каждый кадр прогонять фильтр
     * по всему полотну. На полноэкранном слое это стоит десятки миллисекунд:
     * замеры давали 1-7 fps там, где без фильтра 50-60.
     *
     * Тот же результат дешевле: уменьшить картинку в несколько раз и
     * растянуть обратно с билинейной интерполяцией. Мягкость та же, цена —
     * копирование маленького буфера. Мелкие объекты (туманность-спрайт,
     * щупальце) по-прежнему идут через настоящий filter: там он дёшев.
     */
    const SOFT = new WeakMap();

    function installSoftBlur() {
        if (typeof CanvasRenderingContext2D === 'undefined') return;
        const proto = CanvasRenderingContext2D.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'filter');
        if (!desc || !desc.set) return;

        /* Режим: по умолчанию дешёвая подмена; ?blur=raw — честный filter,
         * ?blur=off — без размытия совсем (для замеров). */
        const Q = new URLSearchParams(location.search);
        const MODE = Q.get('blur') || 'soft';

        const BLUR_RE = /^blur\(\s*([\d.]+)px\s*\)$/;
        /* Перехватываем любой радиус. Мелкий blur(1px) на крупной фигуре тоже
         * дорог: замер aquarium давал 3 fps против 60 без фильтров. */
        const MIN_RADIUS = 0;
        Object.defineProperty(proto, 'filter', {
            configurable: true,
            get() {
                return desc.get.call(this);
            },
            set(value) {
                const m = typeof value === 'string' ? BLUR_RE.exec(value.trim()) : null;
                const radius = m ? parseFloat(m[1]) : 0;
                const st = SOFT.get(this) || { radius: 0, tmp: null, proj: null };
                if (MODE === 'raw') {
                    st.radius = 0;
                    SOFT.set(this, st);
                    desc.set.call(this, value);
                    return;
                }
                if (MODE === 'off') {
                    st.radius = 0;
                    SOFT.set(this, st);
                    desc.set.call(this, 'none');
                    return;
                }
                if (MODE === 'skip') {
                    /* Совсем без размытия: крупное пятно рисуется резко */
                    st.radius = 0;
                    SOFT.set(this, st);
                    desc.set.call(this, 'none');
                    return;
                }
                if (radius >= MIN_RADIUS) {
                    st.radius = radius;
                    SOFT.set(this, st);
                    desc.set.call(this, 'none');
                    return;
                }
                st.radius = 0;
                SOFT.set(this, st);
                desc.set.call(this, value);
            }
        });

        /* save/restore восстанавливают настоящий filter, но не наш архив
         * радиуса. Без этого сохранённый blur «протекал» на следующие
         * drawImage даже после restore — и полноэкранный слой попадал в
         * дорогую ветку. Держим стек сами. */
        const origSave = proto.save;
        const origRestore = proto.restore;
        const STACK = new WeakMap();
        proto.save = function softSave(...args) {
            const st = SOFT.get(this);
            const stack = STACK.get(this) || [];
            stack.push(st ? st.radius : 0);
            STACK.set(this, stack);
            return origSave.apply(this, args);
        };
        proto.restore = function softRestore(...args) {
            const r = origRestore.apply(this, args);
            const stack = STACK.get(this);
            const st = SOFT.get(this);
            if (stack && st) st.radius = stack.length ? stack.pop() : 0;
            return r;
        };

        const draw = proto.drawImage;

        /* Заливка и обводка с blur: настоящий фильтр на крупной фигуре стоит
         * как полноэкранный блюр (замер: 6 fps вместо 60). Рисуем резко —
         * полупрозрачные слои всё равно дают мягкий край. */
        for (const name of ['fill', 'stroke']) {
            const orig = proto[name];
            if (!orig) continue;
            proto[name] = function softPaint(...args) {
                const st = SOFT.get(this);
                if (!st || !st.radius) return orig.apply(this, args);
                return orig.apply(this, args);
            };
        }
        proto.drawImage = function softDrawImage(img, ...rest) {
            const st = SOFT.get(this);
            if (!st || !st.radius) return draw.apply(this, [img, ...rest]);

            /* Разбираем аргументы: 3, 5 или 9 штук */
            let sx = 0;
            let sy = 0;
            let sw = img.width;
            let sh = img.height;
            let dx;
            let dy;
            let dw;
            let dh;
            if (rest.length === 2) {
                dx = rest[0];
                dy = rest[1];
                dw = sw;
                dh = sh;
            } else if (rest.length === 4) {
                dx = rest[0];
                dy = rest[1];
                dw = rest[2];
                dh = rest[3];
            } else if (rest.length === 8) {
                sx = rest[0];
                sy = rest[1];
                sw = rest[2];
                sh = rest[3];
                dx = rest[4];
                dy = rest[5];
                dw = rest[6];
                dh = rest[7];
            } else {
                return draw.apply(this, [img, ...rest]);
            }
            if (!(dw > 0 && dh > 0) || !(sw > 0 && sh > 0)) return draw.apply(this, [img, ...rest]);

            /* Заметно ли это на кадре: пятно должно быть крупным */
            const cw = this.canvas.width;
            const ch = this.canvas.height;
            const big = Math.abs(dw) >= cw * 0.30 || Math.abs(dh) >= ch * 0.25;
            if (!big) {
                desc.set.call(this, 'blur(' + st.radius + 'px)');
                try {
                    return draw.apply(this, [img, ...rest]);
                } finally {
                    desc.set.call(this, 'none');
                }
            }

            /* Крупное пятно размывать незачем, если источник уже мелкий
             * (низкодетальный слой, растянутый на экран): интерполяция при
             * растяжении даёт ту же мягкость бесплатно. Настоящий блюр нужен
             * только когда источник детальный. */
            const srcDetail = Math.max(sw, sh) / Math.max(64, Math.abs(dw));
            if (srcDetail <= 0.5) {
                return draw.apply(this, [img, ...rest]);
            }

            /* Уменьшенная копия: во столько раз мельче, насколько крупный блюр */
            const factor = Math.min(8, Math.max(2, Math.round(st.radius / 2.5)));
            const tw = Math.max(1, Math.round(sw / factor));
            const th = Math.max(1, Math.round(sh / factor));
            let tmp = st.tmp;
            if (!tmp) {
                tmp = document.createElement('canvas');
                st.tmp = tmp;
            }
            if (tmp.width !== tw || tmp.height !== th) {
                tmp.width = tw;
                tmp.height = th;
            }
            const tctx = tmp.getContext('2d');
            tctx.globalCompositeOperation = 'copy';
            tctx.imageSmoothingEnabled = true;
            tctx.imageSmoothingQuality = 'low';
            tctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
            tctx.globalCompositeOperation = 'source-over';

            const prevSmooth = this.imageSmoothingEnabled;
            this.imageSmoothingEnabled = true;
            /* 'high' в software-растре стоит как настоящий блюр: на полный
             * экран разница в разы, а на глаз её не видно */
            this.imageSmoothingQuality = 'low';
            draw.call(this, tmp, 0, 0, tw, th, dx, dy, dw, dh);
            this.imageSmoothingEnabled = prevSmooth;
        };
    }

    /** Готовые гармоничные палитры: массив [h, s, l]. */
    const PALETTES = {
        aurora: [[160, 90, 60], [190, 95, 62], [285, 70, 66], [140, 85, 55]],
        fire: [[8, 95, 60], [28, 100, 60], [45, 100, 65], [350, 90, 55]],
        ocean: [[200, 85, 55], [215, 80, 45], [185, 90, 62], [240, 60, 60]],
        neon: [[300, 100, 65], [195, 100, 60], [120, 100, 60], [55, 100, 62]],
        gold: [[42, 95, 62], [30, 90, 55], [52, 100, 70], [20, 80, 50]],
        mono: [[210, 25, 70], [210, 20, 55], [210, 15, 40], [210, 30, 80]],
        candy: [[330, 95, 68], [280, 85, 70], [200, 95, 68], [45, 100, 70]]
    };

    /** Палитра → массив CSS-цветов с сидом для выбора. */
    function paletteToColors(name, alpha) {
        const p = PALETTES[name] || PALETTES.aurora;
        return p.map((c) => hsl(c[0], c[1], c[2], alpha));
    }

    /* ------------------------------------------------------------------ */
    /* Разметка контролов                                                  */
    /* ------------------------------------------------------------------ */

    /* Предупреждение о fallback: пользователь должен видеть, почему GPU-сцена
     * работает не на полную (нет WebGPU/адаптера/контекста или шейдер не собрался),
     * а не гадать над молча упрощённой картинкой. В превью внутри галереи
     * не показываем — там мелко и мешает карточке. */
    function showFallbackNotice(reason, isShader) {
        if (document.querySelector('.sd-notice')) return;
        const style = document.createElement('style');
        style.textContent =
            '.sd-notice{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:200;' +
            'max-width:min(620px,calc(100vw - 32px));padding:12px 16px;border-radius:10px;' +
            'background:rgba(30,22,8,.92);border:1px solid rgba(250,194,19,.45);color:#f4e9c8;' +
            'font:13px/1.45 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.5);' +
            'pointer-events:none;text-align:center}' +
            '.sd-notice b{color:#fac213}';
        document.head.appendChild(style);
        const box = document.createElement('div');
        box.className = 'sd-notice';
        box.setAttribute('role', 'status');
        const title = isShader ? 'Ошибка GPU-шейдера' : 'WebGPU недоступен';
        const tail = isShader
            ? ' Сцена переключилась на упрощённый режим Canvas 2D.'
            : ' Сцена работает в упрощённом режиме Canvas 2D. Полная версия требует видеокарты и браузера с поддержкой WebGPU (Chrome/Edge 113+).';
        box.innerHTML = '<b>' + title + ':</b> ' + escapeText(reason) + '.' + tail;
        document.body.appendChild(box);
        /* Не висит вечно: через 14 секунд убираем, чтобы не мешать просмотру */
        setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 14000);
    }

    function escapeText(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function injectChrome(isPreview, title) {
        if (isPreview) {
            document.body.classList.add('ss-preview');
            return;
        }
        const style = document.createElement('style');
        style.textContent =
            '.sd-controls{position:fixed;top:18px;left:18px;right:18px;display:flex;' +
            'justify-content:space-between;align-items:center;z-index:100;opacity:0;' +
            'transition:opacity .35s ease;pointer-events:none;font-family:system-ui,sans-serif}' +
            'body:hover .sd-controls{opacity:1;pointer-events:auto}' +
            '.sd-btn{background:rgba(255,255,255,.08);color:#fff;padding:10px 18px;border:1px solid rgba(255,255,255,.14);' +
            'border-radius:9px;cursor:pointer;font-size:13px;letter-spacing:.02em;text-decoration:none;' +
            'backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);transition:background .2s,border-color .2s}' +
            '.sd-btn:hover{background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.35)}' +
            '.sd-title{color:rgba(255,255,255,.35);font-size:12px;letter-spacing:.18em;text-transform:uppercase}' +
            '.sd-mark{position:fixed;bottom:16px;right:20px;color:rgba(255,255,255,.18);font-size:12px;' +
            'font-family:ui-monospace,monospace;z-index:100;pointer-events:none;letter-spacing:.08em}';
        document.head.appendChild(style);

        const box = document.createElement('div');
        box.className = 'sd-controls';
        box.innerHTML =
            '<a class="sd-btn" href="../../index.html">&#8592; К галерее</a>' +
            '<span class="sd-title">' + (title || '') + '</span>' +
            '<button class="sd-btn" id="sdFullscreen">&#9974; Полный экран</button>';
        document.body.appendChild(box);

        const mark = document.createElement('div');
        mark.className = 'sd-mark';
        mark.textContent = 'GolubevOG';
        document.body.appendChild(mark);

        const btn = box.querySelector('#sdFullscreen');
        btn.addEventListener('click', () => SS.toggleFullscreen());
    }

    function toggleFullscreen() {
        if (!document.fullscreenElement) {
            const el = document.documentElement;
            const req = el.requestFullscreen || el.webkitRequestFullscreen;
            if (req) req.call(el);
        } else {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (exit) exit.call(document);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Рантайм                                                             */
    /* ------------------------------------------------------------------ */

    function start(config) {
        const params = new URLSearchParams(location.search);
        const isPreview = params.get('preview') === '1';

        const canvas = document.getElementById('canvas') || document.querySelector('canvas');
        if (!canvas) throw new Error('kit.js: не найден <canvas id="canvas">');

        /* GPU-сценам 2D-контекст не нужен и вреден: canvas с 2D-контекстом
         * нельзя перевести в webgpu-контекст (getContext вернёт null), и
         * сцена молча упадёт в fallback. Поэтому 2D-контекст создаётся
         * ЛЕНИВО — только когда сцена реально дошла до drawFallback (WebGPU
         * нет или initGPU упал). Раньше для GPU-сцен ctx был null навсегда,
         * и при отсутствии WebGPU все 36 GPU-сцен рисовали чёрный экран. */
        const wantsGPU = config.gpu === true;
        let ctx = wantsGPU ? null : canvas.getContext('2d', { alpha: false });
        let ctxDpr = 1;

        function ensure2d() {
            if (ctx) return ctx;
            try {
                ctx = canvas.getContext('2d', { alpha: false });
            } catch (e) {
                ctx = null;
            }
            if (ctx) ctx.setTransform(ctxDpr, 0, 0, ctxDpr, 0, 0);
            return ctx;
        }

        const s = {
            canvas: canvas,
            get ctx() {
                return ensure2d();
            },
            w: 0,
            h: 0,
            dpr: 1,
            t: 0,
            dt: 0,
            frameCount: 0,
            isPreview: isPreview,
            quality: 1,
            random: rng(Date.now() & 0xffffffff)
        };

        /* Размеры и DPR */
        let firstResize = true;
        function resize() {
            const cssW = window.innerWidth;
            const cssH = window.innerHeight;
            const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP) * s.quality;
            canvas.width = Math.round(cssW * dpr);
            canvas.height = Math.round(cssH * dpr);
            canvas.style.width = cssW + 'px';
            canvas.style.height = cssH + 'px';
            ctxDpr = dpr;
            if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            s.w = cssW;
            s.h = cssH;
            s.dpr = dpr;
            if (config.init) config.init.call(config, s, firstResize);
            firstResize = false;
        }

        let resizeTimer = 0;
        window.addEventListener('resize', () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(resize, 120);
        });

        /* Цикл */
        const minDt = 1 / 240;
        const maxDt = 1 / 20;
        const frameGate = isPreview ? 1000 / PREVIEW_FPS : 0;
        let lastTime = 0;
        let gateAcc = 0;
        let rafId = 0;
        let running = false;
        let slowFrames = 0;

        function loop(now) {
            if (!running) return;
            const raw = lastTime ? (now - lastTime) / 1000 : 1 / 60;
            lastTime = now;

            if (frameGate) {
                gateAcc += raw * 1000;
                if (gateAcc < frameGate) {
                    rafId = requestAnimationFrame(loop);
                    return;
                }
                gateAcc = 0;
            }

            const dt = clamp(raw, minDt, maxDt);
            s.dt = dt;
            s.t += isPreview ? dt * 0.6 : dt;
            s.frameCount++;

            if (config.frame) {
                try {
                    config.frame.call(config, s);
                } catch (e) {
                    /* Ошибка кадра не должна убивать цикл: один раз
                     * сообщаем и продолжаем — сцена сама решит, что делать. */
                    if (!s._frameErrShown) {
                        s._frameErrShown = true;
                        reportFrameError(e);
                    }
                }
            }

            /* GPU-сцена попробовала GPU и не смогла (или рисовала ошибку
             * шейдера): один раз показываем пользователю причину — иначе он
             * видит упрощённый fallback и не понимает, почему картинка «не та». */
            if (wantsGPU && !s._gpuNoticeShown && !isPreview) {
                const gpuApi = window.SS && window.SS.gpu;
                const gpuErr = gpuApi && gpuApi.failure ? gpuApi.failure() : null;
                const shaderErr = window.__sdShaderError;
                if (gpuErr) {
                    s._gpuNoticeShown = true;
                    showFallbackNotice(gpuErr, false);
                } else if (shaderErr && s.frameCount > 2) {
                    s._gpuNoticeShown = true;
                    showFallbackNotice(shaderErr, true);
                } else if (s.frameCount > 60 && !s._gpuReady) {
                    /* initGPU вернул false молча: WebGPU нет или адаптер не дали */
                    const supported = !!(gpuApi && gpuApi.supported && gpuApi.supported());
                    s._gpuNoticeShown = true;
                    showFallbackNotice(
                        supported
                            ? 'GPU-путь не запустился: видеокарта или WebGPU-адаптер недоступны'
                            : 'браузер не поддерживает WebGPU',
                        false
                    );
                }
            }

            // Адаптивное качество: если стабильно тормозит — снижаем DPR
            if (raw > 1 / 28) {
                slowFrames++;
                if (slowFrames > 90 && s.quality > 0.55) {
                    s.quality = Math.max(0.55, s.quality - 0.25);
                    slowFrames = 0;
                    resize();
                }
            } else if (slowFrames > 0) {
                slowFrames--;
            }

            rafId = requestAnimationFrame(loop);
        }

        function play() {
            if (running) return;
            running = true;
            lastTime = 0;
            rafId = requestAnimationFrame(loop);
        }

        function pause() {
            running = false;
            cancelAnimationFrame(rafId);
        }

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) pause();
            else play();
        });

        /* Escape: сначала выход из фуллскрина, потом назад в галерею */
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (document.fullscreenElement) {
                    const exit = document.exitFullscreen || document.webkitExitFullscreen;
                    if (exit) exit.call(document);
                } else {
                    window.location.href = '../../index.html';
                }
            }
            if (config.onKey) config.onKey(e, s);
        });

        if (config.onPointer !== false) {
            const send = (type) => (e) => {
                if (!config[type]) return;
                const rect = canvas.getBoundingClientRect();
                config[type].call(config, {
                    x: e.clientX - rect.left,
                    y: e.clientY - rect.top,
                    nx: (e.clientX - rect.left) / s.w,
                    ny: (e.clientY - rect.top) / s.h
                }, s);
            };
            canvas.addEventListener('pointermove', send('onPointerMove'));
            canvas.addEventListener('pointerdown', send('onPointerDown'));
            canvas.addEventListener('pointerup', send('onPointerUp'));
        }

        injectChrome(isPreview, config.title || document.title);
        document.title = config.title || document.title;

        /* 66 сцен вызывают clamp(...) в коде сцены (внутри drawFallback и
         * т.п.), но kit.js был IIFE и наружу clamp не отдавал. Даём SS.clamp,
         * а заодно кладём глобальные алиасы clamp/lerp/smoothstep — иначе
         * такие fallback-пути падали с ReferenceError. */
        try {
            if (typeof window.clamp === 'undefined') window.clamp = clamp;
            if (typeof window.lerp === 'undefined') window.lerp = lerp;
            if (typeof window.smoothstep === 'undefined') window.smoothstep = smoothstep;
        } catch (e) { /* тихо */ }

        resize();
        play();
        return s;
    }

    installSoftBlur();

    window.SS = {
        start: start,
        toggleFullscreen: toggleFullscreen,
        clamp: clamp,
        lerp: lerp,
        smoothstep: smoothstep,
        TAU: TAU,
        rng: rng,
        makeNoise: makeNoise,
        hsl: hsl,
        hsl2rgb: hsl2rgb,
        glow: glow,
        vignette: vignette,
        PALETTES: PALETTES,
        paletteToColors: paletteToColors
    };
})();

/* script.js */
/* Aquarium — подводный сад.
 *
 * Слои (сзади вперёд):
 *   1. вода: градиент от бирюзовой толщи к тёмному дну
 *   2. лучи света сверху — offscreen-слой половинного разрешения
 *   3. песчаное дно с камнями и размытыми тенями
 *   4. задние кораллы и кусты водорослей (размытые, приглушённые)
 *   5. стайка рыб среднего плана
 *   6. передние водоросли-ленты, колышущиеся волной
 *   7. крупные кораллы «мозг» и «веер» на переднем плане
 *   8. пузырьки, планктон в свете, виньетка
 *
 * Свет: сверху-слева. Лучи падают сквозь воду, рыбы ловят блики на спине.
 */
SS.start({
    title: 'Aquarium',

    init(s) {
        s.noise = SS.makeNoise(6161);
        s.random = SS.rng(1212);

        s.gw = Math.max(2, Math.round(s.w / 2));
        s.gh = Math.max(2, Math.round(s.h / 2));
        s.lightCv = document.createElement('canvas');
        s.lightCv.width = s.gw;
        s.lightCv.height = s.gh;
        s.lightCtx = s.lightCv.getContext('2d');

        s.floorY = s.h * 0.80;

        // Профиль дна: пологие песчаные волны
        s.floor = [];
        for (let x = -4; x <= s.w + 4; x += 6) {
            const n = s.noise.fbm(x * 0.0022, 4.4, 4, 2.1, 0.5);
            s.floor.push({ x: x, y: s.floorY + (n - 0.5) * s.h * 0.055 });
        }

        // Задние водоросли: высокие тёмные ленты
        s.backWeeds = [];
        for (let i = 0; i < 16; i++) {
            const x = s.random() * s.w;
            s.backWeeds.push({
                x: x,
                h0: s.h * (0.18 + s.random() * 0.30),
                w: 4 + s.random() * 9,
                phase: s.random() * SS.TAU,
                speed: 0.30 + s.random() * 0.45,
                hue: 150 + s.random() * 40,
                lean: (s.random() - 0.5) * 0.5
            });
        }

        // Передние водоросли-ленты: широкие, с подсветкой по кромке
        s.frontWeeds = [];
        const fwDefs = [
            { x: 0.04, hh: 0.62 }, { x: 0.09, hh: 0.48 }, { x: 0.15, hh: 0.66 },
            { x: 0.21, hh: 0.44 }, { x: 0.28, hh: 0.52 },
            { x: 0.70, hh: 0.50 }, { x: 0.77, hh: 0.68 }, { x: 0.84, hh: 0.54 },
            { x: 0.90, hh: 0.64 }, { x: 0.96, hh: 0.42 },
            { x: 0.35, hh: 0.30 }
        ];
        for (let i = 0; i < fwDefs.length; i++) {
            const d = fwDefs[i];
            s.frontWeeds.push({
                x: d.x * s.w,
                h0: s.h * d.hh,
                w: s.w * (0.016 + s.random() * 0.020),
                phase: s.random() * SS.TAU,
                speed: 0.22 + s.random() * 0.3,
                leaves: 6 + Math.floor(s.random() * 5),
                curve: 0.6 + s.random() * 0.9
            });
        }

        // Кораллы: ветвистые кустики
        s.corals = [];
        const coralDefs = [
            { x: 0.30, y: 0.99, sc: 1.35, hue: 18, depth: 0.34 },
            { x: 0.40, y: 0.99, sc: 1.00, hue: 340, depth: 0.30 },
            { x: 0.61, y: 0.99, sc: 1.15, hue: 30, depth: 0.32 },
            { x: 0.53, y: 0.99, sc: 0.75, hue: 275, depth: 0.26 },
            { x: 0.22, y: 0.99, sc: 0.85, hue: 350, depth: 0.27 },
            { x: 0.70, y: 0.99, sc: 0.90, hue: 8, depth: 0.28 }
        ];
        for (let i = 0; i < coralDefs.length; i++) {
            const d = coralDefs[i];
            s.corals.push({
                x: d.x * s.w,
                y: s.floorY * 0.99,
                sc: d.sc,
                hue: d.hue,
                depth: d.depth,
                seed: s.random() * 100,
                color: d.hue
            });
        }

        // Стайка рыб: три вида с разной формой и цветом
        s.fish = [];
        for (let i = 0; i < 46; i++) {
            const kind = s.random();
            s.fish.push({
                x: s.random() * s.w,
                y: s.h * (0.16 + s.random() * 0.58),
                len: kind < 0.45 ? 7 + s.random() * 9 : 10 + s.random() * 18,
                speed: 12 + s.random() * 26,
                dir: s.random() > 0.4 ? 1 : -1,
                phase: s.random() * SS.TAU,
                wob: 0.6 + s.random() * 1.4,
                // вид: 0 — неон (синий с красной полосой), 1 — цихлида (жёлтая),
                //      2 — серебристая (вытянутая), 3 — коралловая (розовая)
                species: kind < 0.42 ? 0 : kind < 0.68 ? 1 : kind < 0.88 ? 2 : 3,
                depth: 0.22 + s.random() * 0.62
            });
        }

        // Крупные рыбы на переднем плане
        s.bigFish = [];
        for (let i = 0; i < 2; i++) {
            s.bigFish.push({
                x: s.w * (0.25 + i * 0.5) + s.random() * s.w * 0.2,
                y: s.h * (0.38 + s.random() * 0.20),
                len: s.h * (0.095 + s.random() * 0.035),
                speed: 6 + s.random() * 7,
                dir: i % 2 === 0 ? 1 : -1,
                phase: s.random() * SS.TAU,
                wob: 0.45 + s.random() * 0.5,
                species: i === 0 ? 1 : 3,
                depth: 1
            });
        }

        // Пузырьки
        s.bubbles = [];
        for (let i = 0; i < 90; i++) {
            s.bubbles.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 1 + s.random() * 4,
                vy: -18 - s.random() * 42,
                phase: s.random() * SS.TAU
            });
        }

        // Планктон в лучах
        s.motes = [];
        for (let i = 0; i < 180; i++) {
            s.motes.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.4 + s.random() * 1.4,
                phase: s.random() * SS.TAU,
                rate: 0.3 + s.random(),
                vy: -2 - s.random() * 6
            });
        }
    },

    frame(s) {
        const { ctx, w, h } = s;

        this.drawWater(s);
        this.buildLight(s);
        this.blitLight(s);
        this.drawFloor(s);
        this.drawBackWeeds(s);
        this.drawCorals(s);
        this.drawFish(s, 'small');
        this.drawFish(s, 'big');
        this.drawFrontWeeds(s);
        this.drawBubbles(s);
        this.drawMotes(s);
        SS.vignette(ctx, w, h, 0.86);
    },

    drawWater(s) {
        const { ctx, w, h } = s;
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#1d6f77');
        g.addColorStop(0.14, '#166168');
        g.addColorStop(0.34, '#0f4a55');
        g.addColorStop(0.58, '#0a3542');
        g.addColorStop(0.80, '#05222c');
        g.addColorStop(1, '#02141a');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Тёплое пятно у дна — подсветка от песка
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const warm = ctx.createRadialGradient(w * 0.5, s.floorY, 0, w * 0.5, s.floorY, w * 0.7);
        warm.addColorStop(0, 'rgba(60,150,140,0.16)');
        warm.addColorStop(0.55, 'rgba(30,90,96,0.07)');
        warm.addColorStop(1, 'rgba(10,40,50,0)');
        ctx.fillStyle = warm;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    },

    buildLight(s) {
        const { lightCtx, gw, gh, w, h, t } = s;
        const breathe = 0.62 + 0.38 * (0.5 + 0.5 * Math.sin(t * 0.17));

        lightCtx.clearRect(0, 0, gw, gh);
        lightCtx.globalCompositeOperation = 'lighter';

        // Общее свечение поверхности
        const top = lightCtx.createRadialGradient(gw * 0.40, 0, 0, gw * 0.40, 0, gw);
        top.addColorStop(0, 'rgba(180,255,235,' + (0.22 * breathe).toFixed(3) + ')');
        top.addColorStop(0.45, 'rgba(90,200,190,' + (0.07 * breathe).toFixed(3) + ')');
        top.addColorStop(1, 'rgba(30,90,90,0)');
        lightCtx.fillStyle = top;
        lightCtx.fillRect(0, 0, gw, gh);

        // Клинья
        const rays = 11;
        for (let i = 0; i < rays; i++) {
            const u = (i + 0.5) / rays;
            const n = s.noise(u * 3.6 + 11, t * 0.10);
            const n2 = s.noise(u * 11.3, t * 0.17 + 5);
            const x = u * gw + (n - 0.5) * gw * 0.06;
            const width = gw * (0.018 + n * 0.05);
            const len = gh * (0.5 + n2 * 0.5);
            const a = 0.055 + Math.pow(n, 1.5) * 0.15;

            const g = lightCtx.createLinearGradient(x, 0, x + gw * 0.06, len);
            g.addColorStop(0, 'rgba(200,255,240,' + (a * breathe).toFixed(3) + ')');
            g.addColorStop(0.45, 'rgba(130,230,215,' + (a * 0.5 * breathe).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(40,120,130,0)');
            lightCtx.fillStyle = g;
            lightCtx.beginPath();
            lightCtx.moveTo(x - width * 0.4, 0);
            lightCtx.lineTo(x + width * 0.4, 0);
            lightCtx.lineTo(x + gw * 0.06 + width * 1.8, len);
            lightCtx.lineTo(x + gw * 0.06 - width * 1.8, len);
            lightCtx.closePath();
            lightCtx.fill();
        }

        // Пятна каустики на дне
        for (let i = 0; i < 26; i++) {
            const cx = s.noise(i * 2.7, 1.3) * gw;
            const cy = (s.floorY / h) * gh + (s.noise(i * 4.1, 6.6) - 0.5) * gh * 0.05;
            const r = gw * (0.02 + s.noise(i * 5.3, 3.3) * 0.05);
            const a = 0.06 + 0.06 * Math.sin(t * 1.1 + i);
            SS.glow(lightCtx, cx, cy, r, 'rgba(190,255,235,0.7)', Math.max(0, a));
        }

        lightCtx.globalCompositeOperation = 'source-over';
    },

    blitLight(s) {
        const { ctx, w, h, gw, gh } = s;
        /* Два прохода «размытия» раньше шли через ctx.filter = blur(18px) и
         * blur(4px) на весь экран: замер давал 3 fps вместо 60. Слой и так
         * половинного разрешения и без мелких деталей — растяжение на полный
         * кадр даёт ту же мягкость бесплатно. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.52;
        ctx.drawImage(s.lightCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.globalAlpha = 0.36;
        ctx.drawImage(s.lightCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawFloor(s) {
        const { ctx, w, h } = s;

        // Тень под водой — тело песка
        ctx.beginPath();
        ctx.moveTo(-10, h + 10);
        for (let i = 0; i < s.floor.length; i++) ctx.lineTo(s.floor[i].x, s.floor[i].y);
        ctx.lineTo(w + 10, h + 10);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, s.floorY - s.h * 0.05, 0, h);
        g.addColorStop(0, '#2a3c3a');
        g.addColorStop(0.25, '#25332f');
        g.addColorStop(0.65, '#1a2622');
        g.addColorStop(1, '#0e1714');
        ctx.fillStyle = g;
        ctx.fill();

        // Песчаная поверхность: мелкие пятна и камешки
        ctx.save();
        ctx.clip();
        for (let i = 0; i < 320; i++) {
            const px = s.noise(i * 1.9, 2.7) * w;
            const pn = s.noise(i * 3.1, 7.7);
            const py = s.floorY + pn * (h - s.floorY) * 1.1;
            const r = 1 + s.noise(i * 4.9, 1.1) * 5;
            const a = 0.04 + s.noise(i * 6.7, 5.2) * 0.10;
            const warm = 1 - (py - s.floorY) / Math.max(1, h - s.floorY);
            ctx.fillStyle = 'rgba(' + Math.round(130 + warm * 50) + ',' + Math.round(118 + warm * 40) + ',' + Math.round(92 + warm * 26) + ',' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(px, py, r * 1.8, r * 0.8, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // Кромка песка — светлая линия под лампой
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        for (let i = 0; i < s.floor.length; i++) {
            if (i === 0) ctx.moveTo(s.floor[i].x, s.floor[i].y);
            else ctx.lineTo(s.floor[i].x, s.floor[i].y);
        }
        ctx.strokeStyle = 'rgba(150,220,205,0.16)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
    },

    drawBackWeeds(s) {
        const { ctx, t } = s;
        ctx.save();
        ctx.filter = 'blur(' + Math.round(3 * s.quality) + 'px)';
        for (let i = 0; i < s.backWeeds.length; i++) {
            const wd = s.backWeeds[i];
            const baseY = s.floorY + 4;
            const g = ctx.createLinearGradient(wd.x, baseY, wd.x, baseY - wd.h0);
            g.addColorStop(0, SS.hsl(wd.hue, 46, 16, 0.85));
            g.addColorStop(0.55, SS.hsl(wd.hue + 8, 44, 22, 0.62));
            g.addColorStop(1, SS.hsl(wd.hue + 20, 50, 30, 0.20));
            ctx.fillStyle = g;

            ctx.beginPath();
            const N = 12;
            const amp = wd.h0 * 0.13;
            ctx.moveTo(wd.x - wd.w * 0.5, baseY);
            for (let k = 0; k <= N; k++) {
                const p = k / N;
                const sway = Math.sin(t * wd.speed + wd.phase + p * 2.2) * amp * p * p;
                ctx.lineTo(wd.x - wd.w * 0.5 + sway + wd.lean * p * wd.h0 * 0.3, baseY - p * wd.h0);
            }
            for (let k = N; k >= 0; k--) {
                const p = k / N;
                const sway = Math.sin(t * wd.speed + wd.phase + p * 2.2) * amp * p * p;
                ctx.lineTo(wd.x + wd.w * 0.5 + sway + wd.lean * p * wd.h0 * 0.3, baseY - p * wd.h0);
            }
            ctx.closePath();
            ctx.fill();
        }
        ctx.restore();
    },

    drawFrontWeeds(s) {
        const { ctx, t } = s;
        for (let i = 0; i < s.frontWeeds.length; i++) {
            const wd = s.frontWeeds[i];
            const baseY = s.h + 4;
            const N = 22;
            const amp = wd.h0 * 0.16;

            // Тело ленты: тёмный силуэт почти чёрный, к концу прозрачнее
            ctx.beginPath();
            const spine = [];
            for (let k = 0; k <= N; k++) {
                const p = k / N;
                const sway = Math.sin(t * wd.speed + wd.phase + p * 2.4) * amp * p * p
                    + Math.sin(t * wd.speed * 0.5 + p * 5) * amp * 0.3 * p;
                spine.push({ x: wd.x + sway, y: baseY - p * wd.h0 });
            }
            ctx.moveTo(spine[0].x - wd.w * 0.5, spine[0].y);
            for (let k = 0; k <= N; k++) {
                const taper = 1 - Math.pow(k / N, 2.2) * 0.9;
                ctx.lineTo(spine[k].x - wd.w * 0.5 * taper, spine[k].y);
            }
            for (let k = N; k >= 0; k--) {
                const taper = 1 - Math.pow(k / N, 2.2) * 0.9;
                ctx.lineTo(spine[k].x + wd.w * 0.5 * taper, spine[k].y);
            }
            ctx.closePath();
            const g = ctx.createLinearGradient(wd.x, baseY, wd.x, baseY - wd.h0);
            g.addColorStop(0, 'rgba(10,26,22,0.98)');
            g.addColorStop(0.45, 'rgba(14,38,30,0.92)');
            g.addColorStop(0.80, 'rgba(22,56,42,0.62)');
            g.addColorStop(1, 'rgba(34,76,54,0.10)');
            ctx.fillStyle = g;
            ctx.fill();

            // Светлая кромка — луч скользит по краю ленты
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.beginPath();
            for (let k = 0; k <= N; k++) {
                const p = k / N;
                const taper = 1 - Math.pow(p, 2.2) * 0.9;
                const x = spine[k].x - wd.w * 0.5 * taper;
                if (k === 0) ctx.moveTo(x, spine[k].y);
                else ctx.lineTo(x, spine[k].y);
            }
            ctx.strokeStyle = 'rgba(120,220,175,0.20)';
            ctx.lineWidth = 1.4;
            ctx.stroke();
            ctx.restore();

            // Листья-ответвления
            for (let k = 1; k <= wd.leaves; k++) {
                const p = (k / (wd.leaves + 1));
                const idx = Math.round(p * N);
                const sp = spine[idx];
                const side = k % 2 === 0 ? 1 : -1;
                const ll = wd.w * (1.4 + Math.sin(k * 1.7) * 0.5);
                const droop = ll * 0.55;
                ctx.beginPath();
                ctx.moveTo(sp.x, sp.y);
                ctx.quadraticCurveTo(sp.x + side * ll * 0.55, sp.y - ll * 0.30,
                    sp.x + side * ll, sp.y - ll * 0.05 + droop * 0.4);
                ctx.quadraticCurveTo(sp.x + side * ll * 0.5, sp.y + ll * 0.10,
                    sp.x, sp.y);
                const lg = ctx.createLinearGradient(sp.x, sp.y, sp.x + side * ll, sp.y);
                lg.addColorStop(0, 'rgba(24,64,44,0.85)');
                lg.addColorStop(1, 'rgba(52,110,66,0.22)');
                ctx.fillStyle = lg;
                ctx.fill();
            }
        }
    },

    /** Ветвистый коралл: пучок стволов из одной точки, густой куст. */
    drawCorals(s) {
        const { ctx, t } = s;
        for (let i = 0; i < s.corals.length; i++) {
            const c = s.corals[i];
            const blur = (1 - c.depth) * 2.5;
            ctx.save();
            if (blur > 0.5) ctx.filter = 'blur(' + (blur * s.quality).toFixed(1) + 'px)';

            const sway = Math.sin(t * 0.30 + c.seed) * c.sc * s.h * 0.004;
            const baseLen = s.h * 0.034 * c.sc;
            const stems = 3 + (i % 3);

            // Несколько стволов из общего основания — куст, а не дерево
            for (let k = 0; k < stems; k++) {
                const u = stems === 1 ? 0.5 : k / (stems - 1);
                const lean = (u - 0.5) * 1.05 + Math.sin(c.seed + k * 3.1) * 0.18;
                const bx = c.x + (u - 0.5) * baseLen * 1.1 + sway;
                const ang = -Math.PI / 2 + lean;

                // Ствол: короткий, толстый, слегка изгибается
                ctx.strokeStyle = SS.hsl(c.hue + 4, 54, 20, 0.95);
                ctx.lineWidth = baseLen * (0.34 - k * 0.03);
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(bx, c.y);
                ctx.quadraticCurveTo(bx + lean * baseLen * 0.5, c.y - baseLen * 0.6,
                    bx + lean * baseLen, c.y - baseLen * 1.05);
                ctx.stroke();

                // Ветви на конце ствола
                const tx = bx + lean * baseLen;
                const ty = c.y - baseLen * 1.05;
                const br = 2 + (k % 2);
                for (let q = 0; q < br; q++) {
                    const sa = (q / Math.max(1, br - 1) - 0.5) * 1.5 + lean * 0.4;
                    this.branch(s, tx, ty, ang + sa * 0.75, baseLen * 1.15, c.hue, 2,
                        c.seed + k * 7.3 + q * 3.9, 0.95);
                }
            }
            ctx.restore();
        }

        // Плоские веера-горгонарии на заднем плане
        this.seaFans(s);
    },

    branch(s, x, y, ang, len, hue, depth, seed, alpha) {
        if (depth <= 0 || len < 2.5) return;
        const ctx = s.ctx;
        const ex = x + Math.cos(ang) * len;
        const ey = y + Math.sin(ang) * len;
        const bendX = (x + ex) * 0.5 + Math.sin(seed + depth * 1.3) * len * 0.22;
        const bendY = (y + ey) * 0.5;

        ctx.strokeStyle = SS.hsl(hue + depth * 4, 68, 30 + depth * 7, alpha);
        ctx.lineWidth = Math.max(1, len * (0.16 + depth * 0.06));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(bendX, bendY, ex, ey);
        ctx.stroke();

        // Верхушки светятся — коралловый флуоресцент в луче
        if (depth <= 1) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, ex, ey, len * 1.6, SS.hsl(hue + 16, 92, 70, 0.7), 0.24);
            ctx.fillStyle = SS.hsl(hue + 20, 92, 84, 0.55);
            ctx.beginPath();
            ctx.arc(ex, ey, Math.max(0.9, len * 0.10), 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }

        // Три-четыре побега — куст получается плотным
        const n = depth >= 2 ? 3 : 2;
        for (let q = 0; q < n; q++) {
            const spread = (q / Math.max(1, n - 1) - 0.5) * 1.5
                + Math.sin(seed + q * 2.7) * 0.22;
            this.branch(s, ex, ey, ang + spread, len * (0.58 + (q % 2) * 0.10),
                hue, depth - 1, seed + q * 4.3 + 1.1, alpha * 0.96);
        }
    },

    /** Мягкие веера-горгонарии — полупрозрачная решётка на заднем плане. */
    seaFans(s) {
        const { ctx, t } = s;
        const fans = [
            { x: 0.20, y: 0.995, r: 0.19, hue: 320, sc: 1.0 },
            { x: 0.76, y: 0.995, r: 0.22, hue: 290, sc: 1.0 },
            { x: 0.47, y: 0.995, r: 0.15, hue: 350, sc: 0.9 }
        ];
        ctx.save();
        ctx.filter = 'blur(' + Math.round(1.5 * s.quality) + 'px)';
        for (let f = 0; f < fans.length; f++) {
            const d = fans[f];
            const cx = d.x * s.w;
            const cy = s.floorY + 6;
            const R = d.r * s.h * d.sc;
            const sway = Math.sin(t * 0.22 + f * 2.1) * R * 0.06;

            ctx.save();
            ctx.translate(cx + sway, cy);

            // Ветки веера: радиальные лучи с поперечными перемычками
            const rays = 13;
            for (let k = 0; k < rays; k++) {
                const u = k / (rays - 1);
                const ang = -Math.PI + u * Math.PI;
                const len = R * (0.72 + Math.sin(u * Math.PI) * 0.35);
                const ex = Math.cos(ang) * len;
                const ey = Math.sin(ang) * len * 0.85;
                ctx.strokeStyle = SS.hsl(d.hue + u * 20, 62, 42, 0.32);
                ctx.lineWidth = Math.max(0.7, R * 0.012);
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.quadraticCurveTo(ex * 0.6 + Math.sin(u * 7) * R * 0.05, ey * 0.55, ex, ey);
                ctx.stroke();

                // Перемычки «сетки» горгонарии
                ctx.strokeStyle = SS.hsl(d.hue + u * 16, 58, 52, 0.15);
                ctx.lineWidth = Math.max(0.4, R * 0.006);
                for (let q = 1; q <= 3; q++) {
                    const qq = q / 4;
                    const px = ex * qq;
                    const py = ey * qq;
                    const nx = Math.cos(ang + 0.34) * len * qq;
                    const ny = Math.sin(ang + 0.34) * len * 0.85 * qq;
                    ctx.beginPath();
                    ctx.moveTo(px, py);
                    ctx.lineTo(nx, ny);
                    ctx.stroke();
                }
            }
            ctx.restore();
        }
        ctx.restore();
    },

    drawFish(s, kind) {
        const { ctx, w, h, t } = s;
        const list = kind === 'big' ? s.bigFish : s.fish;

        for (let i = 0; i < list.length; i++) {
            const f = list[i];
            f.x += f.dir * f.speed * s.dt;
            const margin = f.len * 3;
            if (f.x > w + margin) { f.x = -margin; f.y = h * (0.20 + s.random() * 0.48); }
            if (f.x < -margin) { f.x = w + margin; f.y = h * (0.20 + s.random() * 0.48); }

            const bob = Math.sin(t * f.wob + f.phase) * f.len * 0.22;
            const y = f.y + bob;
            const tilt = Math.cos(t * f.wob + f.phase) * 0.16 * f.dir;

            const depth = kind === 'big' ? 1 : f.depth;
            const alpha = kind === 'big' ? 1 : 0.42 + depth * 0.58;

            // Плавно гасим рыбу у краёв — иначе из-за кадра торчит обрезанный хвост
            const edge = Math.min(f.x + f.len * 0.85, w + f.len * 0.85 - f.x);
            const edgeV = Math.min(y, h - y) + f.len * 0.25;
            if (edge <= 0) continue;
            const edgeA = SS.clamp(edge / (f.len * 0.9), 0, 1) * SS.clamp(edgeV / (f.len * 1.6), 0, 1);
            if (edgeA < 0.02) continue;

            ctx.save();
            ctx.translate(f.x, y);
            ctx.rotate(tilt);
            if (f.dir < 0) ctx.scale(-1, 1);
            if (depth < 0.42) ctx.filter = 'blur(' + ((0.42 - depth) * 6 * s.quality).toFixed(1) + 'px)';

            this.fishBody(s, f, kind === 'big' ? this.speciesOf(f) : this.speciesOf(f), f.len, alpha * edgeA);
            ctx.restore();
        }
    },

    speciesOf(f) {
        switch (f.species) {
            case 0: return 'neon';
            case 1: return 'cichlid';
            case 2: return 'silver';
            default: return 'coral';
        }
    },

    /** Рисует рыбу в локальных координатах: нос смотрит в +X. */
    fishBody(s, f, species, L, alpha) {
        const ctx = s.ctx;
        const Hh = L * 0.34;
        const pal = {
            neon: { top: '#5fd0f5', mid: '#2b7fe0', low: '#1a3f9a', fin: '#7fe0ff', stripe: 'rgba(255,72,92,' },
            cichlid: { top: '#ffdf8a', mid: '#f5b93a', low: '#b96a16', fin: '#ffeaa8', stripe: 'rgba(255,255,225,' },
            silver: { top: '#e8f2f6', mid: '#b4c8d6', low: '#6a8296', fin: '#dff0f8', stripe: 'rgba(255,255,255,' },
            coral: { top: '#ffc4c8', mid: '#ff8e9e', low: '#c8556e', fin: '#ffd9dd', stripe: 'rgba(255,240,240,' }
        }[species];

        // Хвост — позади тела, мягкий контур с двумя лопастями
        const wag = Math.sin(s.t * 2.4 + f.phase) * 0.30;
        ctx.beginPath();
        ctx.moveTo(-L * 0.30, 0);
        ctx.bezierCurveTo(-L * 0.46, -Hh * 0.15, -L * 0.54, -Hh * 0.60 + wag * Hh * 0.5,
            -L * 0.66, -Hh * 0.72 + wag * Hh * 0.6);
        ctx.quadraticCurveTo(-L * 0.58, -Hh * 0.20, -L * 0.50, 0);
        ctx.quadraticCurveTo(-L * 0.58, Hh * 0.20, -L * 0.66, Hh * 0.72 + wag * Hh * 0.6);
        ctx.bezierCurveTo(-L * 0.54, Hh * 0.60 + wag * Hh * 0.5, -L * 0.46, Hh * 0.15,
            -L * 0.30, 0);
        ctx.closePath();
        ctx.fillStyle = pal.low;
        ctx.globalAlpha = alpha * 0.55;
        ctx.fill();

        // Тело: веретено
        const g = ctx.createLinearGradient(0, -Hh, 0, Hh);
        g.addColorStop(0, pal.top);
        g.addColorStop(0.45, pal.mid);
        g.addColorStop(1, pal.low);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(L * 0.5, 0);
        ctx.bezierCurveTo(L * 0.16, -Hh * 1.02, -L * 0.22, -Hh * 0.82, -L * 0.42, 0);
        ctx.bezierCurveTo(-L * 0.22, Hh * 0.82, L * 0.16, Hh * 1.02, L * 0.5, 0);
        ctx.closePath();
        ctx.fill();

        // Полоса вдоль тела — характерная для неонов и коралловых
        if (species === 'neon' || species === 'coral') {
            ctx.strokeStyle = pal.stripe + (0.55 * alpha).toFixed(3) + ')';
            ctx.lineWidth = Hh * 0.20;
            ctx.beginPath();
            ctx.moveTo(L * 0.28, -Hh * 0.05);
            ctx.quadraticCurveTo(-L * 0.06, Hh * 0.02, -L * 0.38, -Hh * 0.02);
            ctx.stroke();
        }

        // Спинной плавник
        ctx.beginPath();
        ctx.moveTo(L * 0.04, -Hh * 0.82);
        ctx.quadraticCurveTo(-L * 0.10, -Hh * 1.24, -L * 0.24, -Hh * 0.70);
        ctx.closePath();
        ctx.fillStyle = pal.fin;
        ctx.globalAlpha = alpha * 0.45;
        ctx.fill();

        // Брюшной плавник-«юбочка»
        ctx.beginPath();
        ctx.moveTo(0, Hh * 0.78);
        ctx.quadraticCurveTo(-L * 0.12, Hh * 1.10, -L * 0.20, Hh * 0.60);
        ctx.closePath();
        ctx.fillStyle = pal.fin;
        ctx.globalAlpha = alpha * 0.32;
        ctx.fill();

        // Блик на спине и глаз
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 1;
        ctx.fillStyle = 'rgba(255,255,245,' + (0.32 * alpha).toFixed(3) + ')';
        ctx.beginPath();
        ctx.ellipse(L * 0.10, -Hh * 0.42, L * 0.19, Hh * 0.17, -0.16, 0, SS.TAU);
        ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = 'rgba(14,20,30,' + (0.85 * alpha).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(L * 0.33, -Hh * 0.14, Math.max(0.8, L * 0.045), 0, SS.TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,' + (0.7 * alpha).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(L * 0.343, -Hh * 0.18, Math.max(0.3, L * 0.016), 0, SS.TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
    },

    drawBubbles(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        for (let i = 0; i < s.bubbles.length; i++) {
            const b = s.bubbles[i];
            b.y += b.vy * s.dt;
            b.x += Math.sin(t * 1.4 + b.phase) * 12 * s.dt;
            if (b.y < -12) { b.y = h + 12; b.x = s.random() * w; }
            const a = 0.14 + 0.16 * (0.5 + 0.5 * Math.sin(t * 2.2 + b.phase));
            ctx.strokeStyle = 'rgba(190,245,235,' + a.toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(b.x, b.y, b.r, 0, SS.TAU);
            ctx.stroke();
            ctx.fillStyle = 'rgba(220,255,250,' + (a * 0.6).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(b.x - b.r * 0.32, b.y - b.r * 0.32, Math.max(0.35, b.r * 0.30), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawMotes(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            m.y += m.vy * s.dt;
            m.x += Math.sin(t * 0.5 + m.phase) * 3 * s.dt;
            if (m.y < -6) { m.y = h + 6; m.x = s.random() * w; }
            const a = (0.10 + 0.32 * (0.5 + 0.5 * Math.sin(t * m.rate + m.phase))) * 0.9;
            ctx.fillStyle = 'rgba(200,250,225,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(m.x, m.y, m.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
