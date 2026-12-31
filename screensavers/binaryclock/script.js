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
/* Binary Clock — двоичные часы BCD.
 *
 * Слои (сзади вперёд):
 *   1. фон: радиальное свечение + медленно плывущие облака света
 *   2. пылинки-частицы, всплывающие вверх (дальний слой)
 *   3. матрица точек: 6 колонок (ЧЧ ММ СС) по 4 разряда, вес 8-4-2-1
 *   4. цифровое время мелко под матрицей
 *   5. виньетка
 *
 * Время читается из new Date() каждый кадр, а плавность переключения
 * обеспечивают «накопленные» уровни свечения каждой точки.
 */
SS.start({
    title: 'Binary Clock',

    init(s) {
        s.random = SS.rng(20261125);
        s.noise = SS.makeNoise(9090);

        const u = Math.min(s.w / 11.0, s.h / 7.6);
        s.u = u;
        s.dotR = u * 0.40;
        s.colGap = u * 1.55;
        s.rowGap = u * 1.32;

        // Шесть колонок: десятки и единицы часов, минут, секунд
        const cols = 6;
        const groupGap = u * 0.62;
        s.startX = s.w * 0.5 - (5 * s.colGap + 2 * groupGap) * 0.5;
        s.topY = s.h * 0.42 - 1.5 * s.rowGap;

        s.cols = [];
        for (let i = 0; i < cols; i++) {
            const extra = i < 2 ? 0 : i < 4 ? groupGap : groupGap * 2;
            s.cols.push({
                x: s.startX + i * s.colGap + extra,
                // вес разряда по строке: сверху 8, снизу 1
                weights: [8, 4, 2, 1],
                letters: ['Ч', 'Ч', 'М', 'М', 'С', 'С'][i],
                dots: [0, 0, 0, 0]
            });
        }

        // Зернистая «пыль пространства»: готовая текстура, растягивается на кадр.
        // Даёт цветовое богатство фону и убирает бандинг градиента.
        const tw = Math.max(64, Math.round(s.w / 3));
        const th = Math.max(36, Math.round(s.h / 3));
        s.grain = document.createElement('canvas');
        s.grain.width = tw;
        s.grain.height = th;
        const gc = s.grain.getContext('2d');
        const img = gc.createImageData(tw, th);
        // Цветовые «узлы» туманности: каждый тянет оттенок к себе
        const nodes = [
            { x: 0.18, y: 0.20, hue: 212, r: 0.55, p: 1.0 },
            { x: 0.76, y: 0.28, hue: 274, r: 0.50, p: 0.85 },
            { x: 0.50, y: 0.78, hue: 178, r: 0.58, p: 0.80 },
            { x: 0.95, y: 0.85, hue: 232, r: 0.44, p: 0.65 }
        ];
        for (let y = 0; y < th; y++) {
            for (let x = 0; x < tw; x++) {
                const u = x / tw;
                const v = y / th;
                const n = s.noise.fbm(u * 5.5, v * 4.5, 4, 2.2, 0.55);
                const m = s.noise(u * 34, v * 30);

                // Смешиваем оттенки узлов по гауссову весу
                let sr = 0;
                let sg = 0;
                let sb = 0;
                let wsum = 0;
                for (let k = 0; k < nodes.length; k++) {
                    const nd = nodes[k];
                    const dx = u - nd.x;
                    const dy = v - nd.y;
                    const d2 = (dx * dx + dy * dy) / (nd.r * nd.r);
                    const wt = Math.exp(-d2 * 2.0) * nd.p;
                    // HSL-подобный перевод: берём цвет из узла
                    const hue = (nd.hue * Math.PI) / 180;
                    sr += Math.cos(hue) * wt;
                    sg += Math.cos(hue - 2.094) * wt;
                    sb += Math.cos(hue - 4.188) * wt;
                    wsum += wt;
                }
                if (wsum < 1e-4) wsum = 1;
                // cos-палитра даёт насыщенные, но мягкие цвета
                const cr = 0.5 + 0.5 * (sr / wsum);
                const cg = 0.5 + 0.5 * (sg / wsum);
                const cb = 0.5 + 0.5 * (sb / wsum);

                const lum = Math.pow(n, 1.55) * 90 + m * 30 + 4;
                const i = (y * tw + x) * 4;
                img.data[i] = Math.min(255, lum * cr * 1.05);
                img.data[i + 1] = Math.min(255, lum * cg * 1.05);
                img.data[i + 2] = Math.min(255, lum * cb * 1.05);
                img.data[i + 3] = 255;
            }
        }
        gc.putImageData(img, 0, 0);

        // Тонкое зерно-дизеринг: убивает бандинг и обогащает цвет фона
        s.dither = document.createElement('canvas');
        const dw = Math.max(64, Math.round(s.w / 2));
        const dh = Math.max(36, Math.round(s.h / 2));
        s.dither.width = dw;
        s.dither.height = dh;
        const dc = s.dither.getContext('2d');
        const dimg = dc.createImageData(dw, dh);
        for (let i = 0; i < dimg.data.length; i += 4) {
            dimg.data[i] = Math.floor(s.random() * 256);
            dimg.data[i + 1] = Math.floor(s.random() * 256);
            dimg.data[i + 2] = Math.floor(s.random() * 256);
            dimg.data[i + 3] = 255;
        }
        dc.putImageData(dimg, 0, 0);

        // Пылинки: медленно поднимаются, дают глубину фону
        s.dust = [];
        for (let i = 0; i < 110; i++) {
            s.dust.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.4 + s.random() * 1.5,
                speed: 4 + s.random() * 16,
                drift: 3 + s.random() * 10,
                phase: s.random() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const now = new Date();
        const hh = now.getHours();
        const mm = now.getMinutes();
        const ss = now.getSeconds();
        const ms = now.getMilliseconds();

        // Общее «дыхание» сцены: масштаб и яркость ходят с периодом ~22 с
        const breath = 0.5 + 0.5 * Math.sin(t * 0.285);

        this.drawBackground(s, breath);

        /* ---- Матрица ---- */
        const values = [Math.floor(hh / 10), hh % 10, Math.floor(mm / 10), mm % 10, Math.floor(ss / 10), ss % 10];

        ctx.save();
        ctx.translate(w * 0.5, s.h * 0.42);
        ctx.scale(1 + 0.012 * (breath - 0.5) * 2, 1 + 0.012 * (breath - 0.5) * 2);
        ctx.translate(-w * 0.5, -s.h * 0.42);

        this.drawGuides(s, breath);

        // Плавное затухание/разгон каждой точки
        const k = Math.min(1, s.dt * 7.5);
        for (let c = 0; c < s.cols.length; c++) {
            const col = s.cols[c];
            const v = values[c];
            const yTop = s.topY;
            for (let r = 0; r < 4; r++) {
                const on = (v & col.weights[r]) ? 1 : 0;
                col.dots[r] += (on - col.dots[r]) * k;
                const x = col.x;
                const y = yTop + r * s.rowGap;
                this.drawDot(s, x, y, col.dots[r], breath);

                // Тёплый след «только что погасшей» точки
                if (col.dots[r] > 0.04 && col.dots[r] < 0.96) {
                    SS.glow(ctx, x, y, s.dotR * 7, 'rgba(120,225,255,1)', 0.10 * col.dots[r]);
                }
            }

            // Подпись колонки
            ctx.font = '600 ' + (s.u * 0.30).toFixed(1) + 'px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = 'rgba(150,178,225,' + (0.16 + 0.10 * breath).toFixed(3) + ')';
            ctx.fillText(col.letters, col.x, s.topY + 3.7 * s.rowGap);
        }

        ctx.restore();

        /* ---- Цифровое время мелко ---- */
        const pad = (n) => (n < 10 ? '0' : '') + n;
        ctx.font = '500 ' + (s.u * 0.46).toFixed(1) + 'px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(170,205,245,' + (0.30 + 0.14 * breath).toFixed(3) + ')';
        const label = pad(hh) + ' : ' + pad(mm) + ' : ' + pad(ss);
        const labelY = s.topY + 4.85 * s.rowGap;
        ctx.fillText(label, w * 0.5, labelY);
        SS.glow(ctx, w * 0.5, labelY, s.u * 2.6, 'rgba(90,180,255,1)', 0.05 + 0.03 * breath);

        // Пульс от смены секунды: короткая вспышка под часами
        const sinceSec = ss + ms / 1000;
        const flash = Math.max(0, 1 - sinceSec * 2.6);
        if (flash > 0.01) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = 'rgba(120,210,255,' + (0.10 * flash * flash).toFixed(3) + ')';
            ctx.fillRect(0, s.h * 0.86, w, 2 + 8 * flash);
            ctx.restore();
        }

        this.drawDust(s, breath);
        SS.vignette(ctx, w, h, 0.58);
    },

    /** Фон: градиент по вертикали + две плавающие области света. */
    drawBackground(s, breath) {
        const { ctx, w, h, t } = s;

        const bg = ctx.createLinearGradient(0, 0, 0, h);
        bg.addColorStop(0, '#161a3c');
        bg.addColorStop(0.28, '#101a38');
        bg.addColorStop(0.55, '#0a1a2e');
        bg.addColorStop(0.80, '#062028');
        bg.addColorStop(1, '#03121c');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Облачная дымка: медленно перетекает, ломает плоскость заливки
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.32 + 0.10 * breath;
        const ox = Math.sin(t * 0.017) * w * 0.10;
        const oy = Math.cos(t * 0.013) * h * 0.08;
        ctx.drawImage(s.grain, ox - w * 0.1, oy - h * 0.1, w * 1.2, h * 1.2);
        ctx.globalAlpha = 0.18 + 0.06 * breath;
        ctx.drawImage(s.grain, -ox * 1.6 - w * 0.2, -oy * 1.4 - h * 0.2, w * 1.4, h * 1.4);
        ctx.globalAlpha = 1;
        ctx.restore();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const ax = w * (0.30 + 0.10 * Math.sin(t * 0.075));
        const ay = h * (0.30 + 0.08 * Math.cos(t * 0.061));
        SS.glow(ctx, ax, ay, Math.max(w, h) * 0.55, 'rgba(40,96,190,1)', 0.17 + 0.05 * breath);

        const bx = w * (0.72 + 0.09 * Math.cos(t * 0.052 + 1.7));
        const by = h * (0.66 + 0.07 * Math.sin(t * 0.045));
        SS.glow(ctx, bx, by, Math.max(w, h) * 0.44, 'rgba(112,58,180,1)', 0.13 + 0.04 * breath);

        // Тёплый контрпункт снизу — расширяет палитру до трёх цветов
        SS.glow(ctx, w * 0.5, h * 1.02, Math.max(w, h) * 0.48, 'rgba(24,120,140,1)', 0.10 + 0.03 * breath);
        ctx.restore();

        // Дизеринг поверх всего фона: аддитивно, очень слабо
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.11;
        ctx.drawImage(s.dither, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Тонкие направляющие: вертикали колонок и горизонтали разрядов. */
    drawGuides(s, breath) {
        const { ctx } = s;
        const a = 0.035 + 0.02 * breath;
        ctx.save();
        ctx.strokeStyle = 'rgba(120,160,230,' + a.toFixed(3) + ')';
        ctx.lineWidth = 1;

        for (let c = 0; c < s.cols.length; c++) {
            const col = s.cols[c];
            const y0 = s.topY - s.dotR * 1.5;
            const y1 = s.topY + 3 * s.rowGap + s.dotR * 1.5;
            const grad = ctx.createLinearGradient(0, y0, 0, y1);
            grad.addColorStop(0, 'rgba(120,160,230,0)');
            grad.addColorStop(0.5, 'rgba(120,160,230,' + (a * 2).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(120,160,230,0)');
            ctx.strokeStyle = grad;
            ctx.beginPath();
            ctx.moveTo(col.x, y0);
            ctx.lineTo(col.x, y1);
            ctx.stroke();
        }

        // Разрядные горизонтали
        for (let r = 0; r < 4; r++) {
            const y = s.topY + r * s.rowGap;
            const gx0 = s.cols[0].x - s.dotR * 1.6;
            const gx1 = s.cols[5].x + s.dotR * 1.6;
            const grad = ctx.createLinearGradient(gx0, 0, gx1, 0);
            grad.addColorStop(0, 'rgba(120,160,230,0)');
            grad.addColorStop(0.5, 'rgba(120,160,230,' + (a * 1.4).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(120,160,230,0)');
            ctx.strokeStyle = grad;
            ctx.beginPath();
            ctx.moveTo(gx0, y);
            ctx.lineTo(gx1, y);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Одна точка: погасшая — тусклое кольцо, горящая — ядро со свечением. */
    drawDot(s, x, y, v, breath) {
        const { ctx } = s;
        const r = s.dotR;

        // Пассивное кольцо
        ctx.beginPath();
        ctx.arc(x, y, r, 0, SS.TAU);
        ctx.fillStyle = 'rgba(70,104,160,0.10)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(120,160,225,' + (0.14 + 0.05 * breath).toFixed(3) + ')';
        ctx.lineWidth = Math.max(0.8, r * 0.09);
        ctx.stroke();

        if (v < 0.015) return;

        // Ядро: от тускло-голубого к бело-голубому по мере разгорания
        const lightness = 55 + v * 32;
        const core = v * (1 + 0.10 * breath);
        ctx.beginPath();
        ctx.arc(x, y, r * (0.62 + 0.30 * v), 0, SS.TAU);
        ctx.fillStyle = SS.hsl(191, 92, lightness, Math.min(1, core));
        ctx.fill();

        // Белый центр у полностью горящей точки
        if (v > 0.55) {
            ctx.beginPath();
            ctx.arc(x, y, r * 0.34 * v, 0, SS.TAU);
            ctx.fillStyle = 'rgba(238,252,255,' + (0.55 * (v - 0.5) * 2).toFixed(3) + ')';
            ctx.fill();
        }

        // Ореол
        SS.glow(ctx, x, y, r * (3.4 + 1.6 * breath), 'rgba(80,205,255,1)', 0.30 * v * v);
        SS.glow(ctx, x, y, r * 7.5, 'rgba(50,120,255,1)', 0.10 * v * v);

        // Кольцо-«волна» в момент включения
        if (v > 0.15 && v < 0.85) {
            const w2 = (v - 0.15) / 0.7;
            ctx.beginPath();
            ctx.arc(x, y, r * (1.1 + w2 * 1.5), 0, SS.TAU);
            ctx.strokeStyle = 'rgba(150,235,255,' + (0.30 * (1 - w2)).toFixed(3) + ')';
            ctx.lineWidth = Math.max(0.8, r * 0.10);
            ctx.stroke();
        }
    },

    /** Пыль в воздухе — ближний слой, даёт объём. */
    drawDust(s, breath) {
        const { ctx, w, h, t, dt } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            d.y -= d.speed * dt;
            d.x += Math.sin(t * 0.35 + d.phase) * d.drift * dt;
            if (d.y < -10) {
                d.y = h + 10;
                d.x = s.random() * w;
            }
            const a = 0.10 + 0.16 * (0.5 + 0.5 * Math.sin(t * 0.9 + d.phase));
            ctx.fillStyle = 'rgba(150,205,255,' + (a * (0.6 + 0.4 * breath)).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
