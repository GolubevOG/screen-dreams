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
/* Boids — стая скворцов над закатным полем.
 *
 * Идея прежней версии (рой птиц по трём правилам Рейнольдса) осталась,
 * но теперь у стаи есть сцена: вечернее небо, солнце у горизонта,
 * два хребта холмов в дымке и пыль в косом свете.
 *
 * Физика стаи:
 *  - разделение — птица отталкивается от ближних, чтобы не слипнуться;
 *  - выравнивание — подхватывает средний вектор соседей;
 *  - сцепление — тянется к центру масс соседей.
 *  Плюс слабое притяжение к блуждающей точке: без него мюрмюрейшн
 *  распадается на несколько независимых пятен и перестаёт читаться.
 *  И «хищник» — невидимая точка, которую стая обходит. Он выедает
 *  в плотной массе дыру, а дыра живёт и дышит: это главный признак
 *  настоящей мюрмюрейшн.
 *
 * Крыло птицы — силуэт из двух дуг; фаза взмаха у каждой своя,
 * поэтому масса не машет синхронно, а «кипит».
 */
SS.start({
    title: 'Boids — стая',

    init(s) {
        s.random = SS.rng(20250823);
        s.noise = SS.makeNoise(5551);
        s._w = 0;
        s._h = 0;
        s.flock = [];
        s.dust = [];
        this.layout(s);
    },

    /** Геометрия сцены под текущее окно. Тяжёлое — здесь, не в кадре. */
    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.flock.length) return;
        s._w = w;
        s._h = h;

        /* Два хребта холмов. Профиль считаем один раз: если гонять шум
         * каждый кадр, линия горизонта начинает мелко дрожать. */
        s.ridges = [
            this.buildRidge(s, 0.735, 0.040, 1.5, 11.3),
            this.buildRidge(s, 0.815, 0.075, 1.0, 31.7)
        ];

        /* Облачные полосы у горизонта: длинные сплюснутые пятна тепла. */
        s.clouds = [];
        for (let i = 0; i < 7; i++) {
            s.clouds.push({
                x: s.random() * w,
                y: h * (0.58 + s.random() * 0.16),
                rx: w * (0.10 + s.random() * 0.18),
                ry: h * (0.012 + s.random() * 0.022),
                a: 0.10 + s.random() * 0.16,
                v: (0.6 + s.random() * 1.4) * (s.random() < 0.5 ? -1 : 1),
                warm: s.random()
            });
        }

        /* Стая: плотность зависит от площади экрана. На ноутбучном
         * окне 230 птиц уже дают сплошную массу. */
        const n = Math.round(SS.clamp((w * h) / 3400, 190, 320));
        while (s.flock.length < n) s.flock.push(this.newBoid(s, true));
        s.flock.length = n;
        /* Порядок рисования фиксирован по глубине: дальние первыми. */
        s.flock.sort((a, b) => b.depth - a.depth);

        /* Пыль в луче света: мелкие тёплые точки, поднимаются вверх. */
        if (!s.dust.length) {
            for (let i = 0; i < 80; i++) {
                s.dust.push({
                    x: s.random(),
                    y: s.random(),
                    z: 0.3 + s.random() * 0.9,
                    ph: s.random() * SS.TAU,
                    a: 0.10 + s.random() * 0.22
                });
            }
        }
    },

    /** Ломаная линии горизонта от x=0 до x=w. */
    buildRidge(s, baseY, amp, freq, seed) {
        const { w, h } = s;
        const n = s.noise;
        const pts = [];
        const steps = 64;
        for (let i = 0; i <= steps; i++) {
            const x = (i / steps) * w;
            const u = (i / steps) * freq;
            /* Крупные волны плюс мелкая рябь — холм, а не синусоида */
            const big = n(seed + u * 1.7, seed * 0.5);
            const small = n(seed * 2.3 + u * 6.1, seed + 9);
            pts.push({ x: x, y: h * (baseY - (big - 0.5) * amp * 2 - (small - 0.5) * amp * 0.45) });
        }
        return pts;
    },

    /** Новая птица. Глубина 0.55..1.2 — только для масштаба и дымки. */
    newBoid(s, initial) {
        const { w, h } = s;
        const r = s.random;
        const depth = 0.55 + r() * 0.65;
        const ang = r() * SS.TAU;
        const size = Math.min(w, h) * 0.0085 * depth;
        return {
            x: initial ? w * (0.15 + r() * 0.7) : w * 0.5 + (r() - 0.5) * w * 0.2,
            y: initial ? h * (0.12 + r() * 0.5) : h * 0.35 + (r() - 0.5) * h * 0.2,
            vx: Math.cos(ang) * Math.min(w, h) * 0.09,
            vy: Math.sin(ang) * Math.min(w, h) * 0.09,
            depth: depth,
            size: size,
            phase: r() * SS.TAU,
            flapRate: 5.5 + r() * 4.5,
            /* Тонкая разница в окраске: одни чуть теплее, другие холоднее */
            tint: r()
        };
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        this.drawSky(s, t);
        this.drawHills(s);
        this.updateFlock(s, dt, t);
        this.drawFlock(s, t);
        this.drawDust(s, t);
        SS.vignette(ctx, w, h, 0.82);
    },

    /* ---------------------------------------------------------------- */
    /* Небо                                                              */
    /* ---------------------------------------------------------------- */

    drawSky(s, t) {
        const { ctx, w, h } = s;

        /* Закат: глубокая синева сверху, охристый горизонт снизу.
         * Три слоя градиента, чтобы переход был «живым», а не плоским. */
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.85);
        sky.addColorStop(0, 'hsl(252, 46%, 8%)');
        sky.addColorStop(0.30, 'hsl(262, 44%, 15%)');
        sky.addColorStop(0.55, 'hsl(285, 38%, 22%)');
        sky.addColorStop(0.76, 'hsl(15, 62%, 34%)');
        sky.addColorStop(0.90, 'hsl(33, 78%, 47%)');
        sky.addColorStop(1, 'hsl(38, 70%, 40%)');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Солнце: уже за кромкой холмов, поэтому только свет, без диска */
        const sx = w * 0.70;
        const sy = h * 0.775;
        const breathe = 1 + 0.04 * Math.sin(t * 0.35);
        SS.glow(ctx, sx, sy, Math.max(w, h) * 0.62 * breathe, 'rgba(255,190,120,0.95)', 0.20);
        SS.glow(ctx, sx, sy, Math.max(w, h) * 0.24 * breathe, 'rgba(255,236,190,1)', 0.30);
        SS.glow(ctx, sx, sy, Math.max(w, h) * 0.06, 'rgba(255,250,230,1)', 0.45);

        /* Облачные полосы: их подсвечивает солнце снизу.
         * Сплюснутое радиальное пятно читается как размытая облачная гряда. */
        for (let i = 0; i < s.clouds.length; i++) {
            const c = s.clouds[i];
            const x = ((c.x + c.v * t * 6) % (w + c.rx * 2)) - c.rx;
            const hue = 20 + c.warm * 22;
            ctx.save();
            ctx.translate(x, c.y);
            ctx.scale(1, c.ry / c.rx);
            const g = ctx.createRadialGradient(0, 0, 0, 0, 0, c.rx);
            g.addColorStop(0, SS.hsl(hue, 62, 58, c.a));
            g.addColorStop(0.55, SS.hsl(hue + 6, 55, 44, c.a * 0.55));
            g.addColorStop(1, SS.hsl(hue + 10, 50, 30, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(0, 0, c.rx, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }

        /* Дымка над горизонтом — воздушная перспектива */
        const haze = ctx.createLinearGradient(0, h * 0.52, 0, h * 0.80);
        haze.addColorStop(0, 'rgba(255,180,120,0)');
        haze.addColorStop(1, 'rgba(255,196,140,0.22)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, h * 0.52, w, h * 0.3);
    },

    /* ---------------------------------------------------------------- */
    /* Холмы                                                             */
    /* ---------------------------------------------------------------- */

    drawHills(s) {
        const { ctx, w, h } = s;

        const layers = [
            /* Дальний: сиреневая дымка, сливается с небом */
            { color: 'hsl(268, 26%, 24%)', alpha: 0.85 },
            /* Ближний: почти чёрный, только кромка теплится на солнце */
            { color: 'hsl(255, 34%, 9%)', alpha: 1 }
        ];

        for (let li = 0; li < s.ridges.length; li++) {
            const pts = s.ridges[li];
            const L = layers[li];

            ctx.beginPath();
            ctx.moveTo(0, h);
            ctx.lineTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
            ctx.lineTo(w, h);
            ctx.closePath();
            ctx.globalAlpha = L.alpha;
            ctx.fillStyle = L.color;
            ctx.fill();
            ctx.globalAlpha = 1;

            /* Тёплая кромка по гребню: свет солнца скользит по холму */
            if (li === 0) {
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y);
                for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
                ctx.strokeStyle = 'hsla(30,85%,62%,0.30)';
                ctx.lineWidth = 1.4;
                ctx.stroke();
            }
        }
    },

    /* ---------------------------------------------------------------- */
    /* Стая                                                              */
    /* ---------------------------------------------------------------- */

    updateFlock(s, dt, t) {
        const { w, h } = s;
        const list = s.flock;
        const n = list.length;
        const unit = Math.min(w, h);

        const perception = unit * 0.15;
        const percSq = perception * perception;
        const sepR = unit * 0.038;
        const sepSq = sepR * sepR;
        const minSpeed = unit * 0.055;
        const maxSpeed = unit * 0.16;
        const maxAccel = maxSpeed * 6.0;

        /* Точка притяжения стаи — медленно блуждает по небу */
        const tx = w * (0.5 + 0.20 * Math.sin(t * 0.13));
        const ty = h * (0.36 + 0.13 * Math.sin(t * 0.19 + 1.7));

        /* «Хищник» — невидимая точка, от которой шарахается масса */
        const px = w * (0.5 + 0.31 * Math.sin(t * 0.29 + 2.1));
        const py = h * (0.40 + 0.19 * Math.cos(t * 0.23));
        const fearR = unit * 0.15;

        for (let i = 0; i < n; i++) {
            const b = list[i];
            let cx = 0;
            let cy = 0;
            let avx = 0;
            let avy = 0;
            let sx = 0;
            let sy = 0;
            let cnt = 0;

            /* Прямой перебор соседей: при n ≤ 260 это 33 тыс. сравнений
             * на кадр — дешевле, чем поддерживать сетку. */
            for (let j = 0; j < n; j++) {
                if (j === i) continue;
                const o = list[j];
                const dx = o.x - b.x;
                const dy = o.y - b.y;
                const d2 = dx * dx + dy * dy;
                if (d2 > percSq || d2 < 0.0001) continue;

                cnt++;
                cx += o.x;
                cy += o.y;
                avx += o.vx;
                avy += o.vy;

                if (d2 < sepSq) {
                    const d = Math.sqrt(d2);
                    /* Сила растёт по мере сближения: мягкий толчок издали,
                     * жёсткий вплотную. */
                    const k = (1 - d / sepR) / d;
                    sx -= dx * k;
                    sy -= dy * k;
                }
            }

            let fx = 0;
            let fy = 0;

            if (cnt > 0) {
                /* Сцепление: к центру масс соседей. Чем оно сильнее,
                 * тем плотнее и «текучее» читается масса. */
                fx += (cx / cnt - b.x) * 1.7;
                fy += (cy / cnt - b.y) * 1.7;
                /* Выравнивание: подхватить средний вектор */
                fx += (avx / cnt - b.vx) * 2.8;
                fy += (avy / cnt - b.vy) * 2.8;
                /* Разделение — ровно столько, чтобы не слипались насмерть */
                fx += sx * 110;
                fy += sy * 110;
            }

            /* Притяжение к блуждающей точке стаи */
            fx += (tx - b.x) * 0.34;
            fy += (ty - b.y) * 0.34;

            /* Паника от хищника */
            const fdx = b.x - px;
            const fdy = b.y - py;
            const fd = Math.sqrt(fdx * fdx + fdy * fdy) + 0.001;
            if (fd < fearR) {
                const k = 1 - fd / fearR;
                fx += (fdx / fd) * k * k * 900;
                fy += (fdy / fd) * k * k * 900;
            }

            /* Личный шум: птица никогда не летит идеально ровно */
            fx += Math.sin(t * 1.9 + b.phase) * 26;
            fy += Math.cos(t * 1.5 + b.phase * 1.3) * 26;

            /* Мягкие границы: у края разворачиваем, а не рвём телепортом */
            const m = unit * 0.12;
            if (b.x < m) fx += (m - b.x) * 5;
            else if (b.x > w - m) fx += (w - m - b.x) * 5;
            if (b.y < m) fy += (m - b.y) * 5;
            else if (b.y > h * 0.62) fy += (h * 0.62 - b.y) * 5;

            /* Ограничение ускорения — иначе на плотной стае физика взрывается */
            const fa = Math.sqrt(fx * fx + fy * fy);
            if (fa > maxAccel) {
                fx = (fx / fa) * maxAccel;
                fy = (fy / fa) * maxAccel;
            }

            b.vx += fx * dt;
            b.vy += fy * dt;

            const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy) + 0.001;
            const want = SS.clamp(sp, minSpeed, maxSpeed);
            if (Math.abs(want - sp) > 0.01) {
                b.vx = (b.vx / sp) * want;
                b.vy = (b.vy / sp) * want;
            }

            b.x += b.vx * dt;
            b.y += b.vy * dt;
        }
    },

    drawFlock(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.lineJoin = 'round';

        for (let i = 0; i < s.flock.length; i++) {
            const b = s.flock[i];
            const ang = Math.atan2(b.vy, b.vx);
            const L = b.size * 2.8;

            /* Взмах: кончики крыльев ходят вверх-вниз относительно корпуса.
             * Когда фаза у нуля — птица в планировании, силуэт узкий. */
            const flap = Math.sin(t * b.flapRate + b.phase);
            const wingY = -L * 0.62 * flap;
            const wingX = L * (0.85 + 0.15 * Math.abs(flap));

            ctx.save();
            ctx.translate(b.x, b.y);
            ctx.rotate(ang);

            ctx.beginPath();
            ctx.moveTo(-wingX, wingY);
            ctx.quadraticCurveTo(-wingX * 0.34, wingY * 0.22, 0, 0);
            ctx.quadraticCurveTo(wingX * 0.34, wingY * 0.22, wingX, wingY);
            ctx.quadraticCurveTo(wingX * 0.30, L * 0.44, 0, L * 0.26);
            ctx.quadraticCurveTo(-wingX * 0.30, L * 0.44, -wingX, wingY);

            /* Дальние птицы светлее — их съедает дымка, ближние почти чёрные */
            const far = (b.depth - 0.55) / 0.65;
            const lum = 10 + (1 - far) * 20;
            ctx.fillStyle = SS.hsl(252 + b.tint * 14, 30 - far * 8, lum, 0.62 + far * 0.32);
            ctx.fill();

            /* Тёплый отблеск на крыле у тех, кто повёрнут к солнцу */
            if (L > 5 && b.vx > 0) {
                ctx.strokeStyle = SS.hsl(32, 85, 66, 0.16 + far * 0.14);
                ctx.lineWidth = Math.max(0.5, L * 0.10);
                ctx.beginPath();
                ctx.moveTo(-wingX * 0.9, wingY * 0.9 + L * 0.12);
                ctx.quadraticCurveTo(0, L * 0.1, wingX * 0.9, wingY * 0.9 + L * 0.12);
                ctx.stroke();
            }

            ctx.restore();
        }
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Пыль в косом свете                                                */
    /* ---------------------------------------------------------------- */

    drawDust(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            /* Медленный подъём с покачиванием */
            const y = ((d.y - t * 0.012 * d.z) % 1 + 1) % 1;
            const x = d.x + Math.sin(t * 0.6 + d.ph) * 0.02;
            const size = 0.7 + d.z * 2.0;
            const a = d.a * (0.6 + 0.4 * Math.sin(t * 1.4 + d.ph));
            ctx.fillStyle = 'rgba(255,214,160,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x * w, y * h * 0.78, size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
