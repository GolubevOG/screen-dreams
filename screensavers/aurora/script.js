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
/* Aurora — полярное сияние над замёрзшим озером.
 *
 * Слои (сзади вперёд):
 *   1. ночное небо с градиентом и млечным путём
 *   2. звёзды с мерцанием
 *   3. занавеси сияния на offscreen-слое: мягкое гало + резкие лучи
 *   4. силуэт гор в две гряды со снежной кромкой
 *   5. отражение сияния в воде с рябью
 *   6. дымка у горизонта и виньетка
 */
SS.start({
    title: 'Aurora',

    init(s) {
        s.noise = SS.makeNoise(1337);
        s.noise2 = SS.makeNoise(4242);
        s.random = SS.rng(20261125);

        // Слой сияния — половинное разрешение, растягивается на композите
        s.sky = document.createElement('canvas');
        s.offW = Math.max(2, Math.round(s.w / 2));
        s.offH = Math.max(2, Math.round(s.h / 2));
        s.sky.width = s.offW;
        s.sky.height = s.offH;
        s.skyCtx = s.sky.getContext('2d');

        // Слой отражения — отдельный, чтобы не затирать сияние
        s.refl = document.createElement('canvas');
        s.refl.width = s.offW;
        s.refl.height = s.offH;
        s.reflCtx = s.refl.getContext('2d');

        s.stars = [];
        const count = Math.round((s.w * s.h) / 3800);
        for (let i = 0; i < count; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.h * 0.7,
                r: 0.3 + s.random() * 1.6,
                phase: s.random() * SS.TAU,
                speed: 0.4 + s.random() * 1.8,
                warm: s.random() > 0.82
            });
        }

        s.horizon = s.h * 0.70;
        const step = 4;

        const far = [];
        for (let x = 0; x <= s.w + step; x += step) {
            const n = s.noise.fbm(x * 0.00075, 11.3, 5, 2.05, 0.58);
            const ridgeMod = Math.sin(x * 0.00042 + 1.2) * 0.5 + 0.5;
            far.push({ x: x, y: s.horizon - Math.pow(n, 1.35) * s.h * (0.30 + ridgeMod * 0.26) });
        }
        s.farRidge = far;

        const near = [];
        for (let x = 0; x <= s.w + step; x += step) {
            const n = s.noise.fbm(x * 0.0016, 3.7, 5, 2.2, 0.52);
            const n2 = s.noise.fbm(x * 0.007, 21.1, 3, 2.4, 0.45);
            const hgt = Math.pow(n * 0.70 + n2 * 0.30, 1.75);
            near.push({ x: x, y: s.horizon - hgt * s.h * 0.30 });
        }
        s.ridge = near;

        s.ripples = [];
        for (let i = 0; i < 120; i++) {
            s.ripples.push({
                x: s.random() * s.w,
                y: s.horizon + 8 + s.random() * (s.h - s.horizon),
                len: 14 + s.random() * 120,
                phase: s.random() * SS.TAU,
                speed: 0.3 + s.random() * 0.9
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon;

        /* ---- 1. Небо ---- */
        const sky = ctx.createLinearGradient(0, 0, 0, horizon);
        sky.addColorStop(0, '#02040b');
        sky.addColorStop(0.30, '#051223');
        sky.addColorStop(0.62, '#061c2c');
        sky.addColorStop(0.88, '#082936');
        sky.addColorStop(1, '#0a333e');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, horizon);

        // Млечный путь
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 30; i++) {
            const p = i / 29;
            const cx = w * (-0.05 + p * 1.1);
            const cy = horizon * (0.74 - p * 0.62);
            const r = w * 0.10 + Math.sin(p * Math.PI) * w * 0.06;
            SS.glow(ctx, cx, cy, r, 'rgba(74,104,180,0.55)', 0.12 * Math.sin(p * Math.PI));
        }
        ctx.restore();

        /* ---- 2. Звёзды ---- */
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            if (st.y > horizon) continue;
            const twinkle = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            const alpha = twinkle * 0.95;
            if (alpha < 0.03) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,232,200,' + alpha.toFixed(3) + ')'
                : 'rgba(206,228,255,' + alpha.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
            if (st.r > 1.3) {
                SS.glow(ctx, st.x, st.y, st.r * 6, 'rgba(170,205,255,0.5)', alpha * 0.4);
            }
        }

        /* ---- 3. Сияние ---- */
        const glowStrength = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.17));
        this.buildSky(s, horizon, glowStrength);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Мягкое гало
        ctx.filter = 'blur(' + Math.round(14 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55 * glowStrength;
        ctx.drawImage(s.sky, 0, 0, w, horizon);

        // Средняя мягкость — объём
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.40 * glowStrength;
        ctx.drawImage(s.sky, 0, 0, w, horizon);

        // Структура лучей — почти без размытия
        ctx.filter = 'blur(' + Math.round(1.5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.42 * glowStrength;
        ctx.drawImage(s.sky, 0, 0, w, horizon);

        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- 4. Горы ---- */
        this.fillRidge(s, s.farRidge, horizon, '#07161f', '#020a12', 0.55);
        this.fillRidge(s, s.ridge, horizon, '#040d14', '#01050a', 1);

        /* ---- 5. Вода ---- */
        const waterH = h - horizon;
        const water = ctx.createLinearGradient(0, horizon, 0, h);
        water.addColorStop(0, '#05171f');
        water.addColorStop(0.35, '#020c13');
        water.addColorStop(1, '#000306');
        ctx.fillStyle = water;
        ctx.fillRect(0, horizon, w, waterH);

        this.drawReflection(s, horizon, waterH, glowStrength);

        /* ---- 6. Ледяная кромка ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const edge = ctx.createLinearGradient(0, horizon - 3, 0, horizon + 4);
        edge.addColorStop(0, 'rgba(110,255,220,0)');
        edge.addColorStop(0.45, 'rgba(110,255,220,' + (0.22 + 0.14 * glowStrength).toFixed(3) + ')');
        edge.addColorStop(1, 'rgba(110,255,220,0)');
        ctx.fillStyle = edge;
        ctx.fillRect(0, horizon - 3, w, 7);
        ctx.restore();

        /* ---- 7. Дымка у горизонта ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haze = ctx.createLinearGradient(0, horizon - h * 0.22, 0, horizon + 4);
        haze.addColorStop(0, 'rgba(18,70,64,0)');
        haze.addColorStop(1, 'rgba(38,140,118,' + (0.14 * glowStrength).toFixed(3) + ')');
        ctx.fillStyle = haze;
        ctx.fillRect(0, horizon - h * 0.22, w, h * 0.22 + 4);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.78);
    },

    /** Заливает гряду гор и рисует светлую кромку по вершинам. */
    fillRidge(s, ridge, horizon, topColor, bottomColor, edgeAlpha) {
        const { ctx, w } = s;

        ctx.beginPath();
        ctx.moveTo(0, horizon + 2);
        for (let i = 0; i < ridge.length; i++) ctx.lineTo(ridge[i].x, ridge[i].y);
        ctx.lineTo(w, horizon + 2);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, horizon - s.h * 0.42, 0, horizon + 2);
        grad.addColorStop(0, topColor);
        grad.addColorStop(1, bottomColor);
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < ridge.length; i++) {
            const p = ridge[i];
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = 'rgba(130,215,210,' + (0.16 * edgeAlpha).toFixed(3) + ')';
        ctx.lineWidth = 1.1;
        ctx.stroke();
    },

    buildSky(s, horizon, glowStrength) {
        const { skyCtx, offW, offH, t } = s;
        const noise = s.noise;
        const scaleY = offH / s.h;

        skyCtx.clearRect(0, 0, offW, offH);
        skyCtx.globalCompositeOperation = 'lighter';

        const groups = [
            { yBase: 0.46, amp: 0.13, alpha: 0.42, hue: 148, speed: 0.085, rays: 100, wMul: 0.85 },
            { yBase: 0.36, amp: 0.16, alpha: 0.30, hue: 184, speed: 0.052, rays: 130, wMul: 0.70 },
            { yBase: 0.28, amp: 0.10, alpha: 0.19, hue: 290, speed: 0.125, rays: 70, wMul: 0.95 }
        ];

        for (let g = 0; g < groups.length; g++) {
            const grp = groups[g];
            const step = offW / grp.rays;

            for (let i = 0; i < grp.rays; i++) {
                const x = i * step;
                const u = i / grp.rays;

                // Пучки: низкочастотная огибающая, внутри — тонкая структура
                const bundle = noise(u * 3.2 + g * 13.7, t * grp.speed * 0.35 + g * 3.1);
                const fine = noise(u * 19 + g * 5.3, t * grp.speed * 0.9 + g * 7.7);
                const wave = Math.sin(u * 5.2 + t * 0.21 + g * 1.7) * 0.5 + 0.5;

                const envelope = Math.pow(bundle, 1.7);
                const strength = envelope * (0.45 + fine * 0.85);

                const top = horizon * (grp.yBase - bundle * grp.amp * 0.85 - fine * grp.amp * 0.2);
                const bottom = horizon * (grp.yBase + grp.amp * 1.9 + wave * grp.amp * 1.5);
                if (bottom <= top) continue;

                const hueShift = (fine - 0.5) * 46;
                const a = grp.alpha * (0.12 + strength * 1.55) * (0.5 + wave * 0.5) * glowStrength;
                if (a < 0.004) continue;

                const grad = skyCtx.createLinearGradient(0, top * scaleY, 0, bottom * scaleY);
                grad.addColorStop(0, SS.hsl(grp.hue + hueShift, 96, 78, 0));
                grad.addColorStop(0.08, SS.hsl(grp.hue + hueShift, 99, 74, Math.min(0.85, a * 1.8)));
                grad.addColorStop(0.36, SS.hsl(grp.hue + hueShift - 14, 94, 63, a));
                grad.addColorStop(0.72, SS.hsl(grp.hue + hueShift - 44, 89, 50, a * 0.30));
                grad.addColorStop(1, SS.hsl(grp.hue + hueShift - 66, 82, 42, 0));

                skyCtx.fillStyle = grad;
                const bw = step * grp.wMul * (0.8 + fine * 2.4 + envelope * 1.6);
                skyCtx.fillRect(x - bw * 0.5, top * scaleY, bw, (bottom - top) * scaleY);
            }
        }

        // Отдельные яркие «шпили» над занавесью
        for (let i = 0; i < 14; i++) {
            const u = (i + 0.5) / 14;
            const jitter = noise(u * 5.3, t * 0.2 + i * 1.7);
            if (jitter < 0.45) continue;
            const x = (u + (jitter - 0.5) * 0.06) * offW;
            const topY = horizon * (0.06 + jitter * 0.16) * scaleY;
            const botY = horizon * (0.44 + jitter * 0.12) * scaleY;
            const grad = skyCtx.createLinearGradient(0, topY, 0, botY);
            grad.addColorStop(0, SS.hsl(170, 98, 82, 0));
            grad.addColorStop(0.3, SS.hsl(172, 98, 74, 0.16 * glowStrength * jitter));
            grad.addColorStop(1, SS.hsl(180, 92, 58, 0));
            skyCtx.fillStyle = grad;
            skyCtx.fillRect(x - 1.2, topY, 2.4, botY - topY);
        }

        skyCtx.globalCompositeOperation = 'source-over';
    },

    drawReflection(s, horizon, waterH, glowStrength) {
        const { ctx, w, h, t, reflCtx, offW, offH } = s;
        const noise = s.noise2;

        // Отражение = сияние, перевёрнутое и сжатое по вертикали
        const srcH = Math.round(horizon * 0.62 * (offH / h));
        const dstH = Math.round(waterH * 0.55 * (offH / h));

        if (srcH > 2 && dstH > 2) {
            reflCtx.clearRect(0, 0, offW, offH);
            reflCtx.save();
            reflCtx.translate(0, dstH);
            reflCtx.scale(1, -1);
            reflCtx.drawImage(s.sky, 0, 0, offW, srcH, 0, 0, offW, srcH);
            reflCtx.restore();

            // Вертикальная маска: отражение угасает к низу
            reflCtx.globalCompositeOperation = 'destination-in';
            const mask = reflCtx.createLinearGradient(0, 0, 0, dstH);
            mask.addColorStop(0, 'rgba(0,0,0,0.95)');
            mask.addColorStop(0.45, 'rgba(0,0,0,0.42)');
            mask.addColorStop(1, 'rgba(0,0,0,0)');
            reflCtx.fillStyle = mask;
            reflCtx.fillRect(0, 0, offW, dstH);
            reflCtx.globalCompositeOperation = 'source-over';

            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.filter = 'blur(' + Math.round(7 * s.quality) + 'px)';
            ctx.globalAlpha = 0.34 * glowStrength;
            ctx.drawImage(s.refl, 0, 0, offW, dstH, 0, horizon, w, waterH * 0.55);
            ctx.filter = 'none';
            ctx.globalAlpha = 1;
            ctx.restore();

            // Второй слой — яркое ядро отражения у самой кромки воды
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.filter = 'blur(' + Math.round(3 * s.quality) + 'px)';
            ctx.globalAlpha = 0.26 * glowStrength;
            ctx.drawImage(s.refl, 0, 0, offW, dstH * 0.5, 0, horizon, w, waterH * 0.30);
            ctx.filter = 'none';
            ctx.globalAlpha = 1;
            ctx.restore();
        }

        // Горизонтальные блики
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 34; i++) {
            const p = i / 34;
            const y = horizon + Math.pow(p, 1.6) * waterH;
            const mag = noise(p * 3, t * 0.6);
            const a = 0.08 * (1 - p) * (0.4 + 0.6 * Math.sin(t * 0.9 + i * 0.7)) * (0.4 + mag);
            const grad = ctx.createLinearGradient(0, y, w, y);
            grad.addColorStop(0, 'rgba(60,235,195,0)');
            grad.addColorStop(0.3, 'rgba(60,235,195,' + a.toFixed(3) + ')');
            grad.addColorStop(0.7, 'rgba(60,235,195,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(60,235,195,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(0, y, w, 1 + p * 1.4);
        }

        for (let i = 0; i < s.ripples.length; i++) {
            const rp = s.ripples[i];
            const a = 0.045 + 0.075 * (0.5 + 0.5 * Math.sin(t * rp.speed + rp.phase));
            ctx.strokeStyle = 'rgba(110,215,200,' + a.toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(rp.x, rp.y);
            ctx.lineTo(rp.x + rp.len, rp.y + Math.sin(t * 0.6 + rp.phase) * 1.4);
            ctx.stroke();
        }
        ctx.restore();
    }
});
