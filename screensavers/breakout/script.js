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
/* Breakout — аркейдный брейкаут с автоигрой.
 *
 * Слои (сзади вперёд):
 *   1. фон: тёмно-синий градиент + дышащее свечение за полем
 *   2. поле: едва заметная сетка и рамка арены
 *   3. кирпичи: цветные ряды, вспышка и осколки при разбитии
 *   4. след мяча на offscreen-слое половинного разрешения
 *   5. платформа с подсветкой снизу, мяч с ядром
 *   6. счёт, виньетка
 *
 * Физика считается в пикселях экрана со скоростями в px/сек, поэтому
 * картинка одинаково быстрая на любом FPS. Платформу ведёт ИИ:
 * предсказывает точку падения мяча с учётом отскоков от стен,
 * мышь перехватывает управление на 2.5 секунды.
 */
SS.start({
    title: 'Breakout',

    init(s) {
        s.random = SS.rng(71803);

        // Границы арены
        s.margin = Math.round(s.w * 0.055);
        s.arenaL = s.margin;
        s.arenaR = s.w - s.margin;
        s.arenaT = Math.round(s.h * 0.075);
        s.arenaB = 0.93 * s.h;

        // Платформа
        s.paddleH = Math.max(6, Math.round(s.h * 0.017));
        s.paddleW = Math.round((s.arenaR - s.arenaL) * 0.155);
        s.paddleY = s.h * 0.828;
        s.paddleX = (s.arenaL + s.arenaR) * 0.5;
        s.paddleTarget = s.paddleX;

        // Мяч
        s.ballR = Math.max(5, Math.round(s.h * 0.0095));
        s.ballSpeed = s.h * 1.06;
        s.ball = { x: (s.arenaL + s.arenaR) * 0.5, y: s.h * 0.52, vx: 0, vy: 0 };

        // Слой следа: половинное разрешение, гасится каждый кадр
        s.trailScale = 0.5;
        s.trail = document.createElement('canvas');
        s.trail.width = Math.max(2, Math.round(s.w * s.trailScale));
        s.trail.height = Math.max(2, Math.round(s.h * s.trailScale));
        s.trailCtx = s.trail.getContext('2d');

        // Кирпичи
        s.flash = 0;          // вспышка всего поля при разбитии
        s.shake = 0;
        s.score = 0;
        s.combo = 0;
        s.particles = [];
        s.hits = [];          // временные вспышки на месте разбитых кирпичей
        s.pointerUntil = -99; // до какого времени мышь управляет платформой
        s.pointerX = s.paddleX;

        // Пыль в объёме арены: медленно плывущие точки дают глубину
        s.dust = [];
        const dustN = Math.round((s.arenaR - s.arenaL) * (s.paddleY - s.arenaT) / 9000);
        for (let i = 0; i < dustN; i++) {
            s.dust.push({
                x: s.arenaL + s.random() * (s.arenaR - s.arenaL),
                y: s.arenaT + s.random() * (s.paddleY - s.arenaT),
                r: 0.5 + s.random() * 1.4,
                vx: (s.random() - 0.5) * 7,
                vy: -4 - s.random() * 10,
                a: 0.07 + s.random() * 0.16,
                phase: s.random() * SS.TAU
            });
        }

        this.buildBricks(s, true);
        this.serveBall(s, 1);
        this.seedTrail(s);
    },

    /** Кладка кирпичей: ширина подбирается под экран, цвета — по рядам. */
    buildBricks(s, first) {
        const arenaW = s.arenaR - s.arenaL;
        s.cols = Math.max(6, Math.min(14, Math.round(arenaW / (s.h * 0.115))));
        s.rows = 6;
        s.gap = Math.max(3, Math.round(s.h * 0.0058));
        s.brickH = Math.round(s.h * 0.034);
        s.brickW = (arenaW - s.gap * (s.cols - 1)) / s.cols;
        s.bricksTop = s.arenaT + s.h * (first ? 0.055 : 0.07);

        // Ряды от бирюзового к фиолетовому — узкий диапазон hue
        s.rowHue = [186, 200, 216, 236, 258, 282];

        s.bricks = [];
        for (let r = 0; r < s.rows; r++) {
            for (let c = 0; c < s.cols; c++) {
                s.bricks.push({
                    x: s.arenaL + c * (s.brickW + s.gap),
                    y: s.bricksTop + r * (s.brickH + s.gap),
                    w: s.brickW,
                    h: s.brickH,
                    row: r,
                    col: c,
                    hue: s.rowHue[r % s.rowHue.length],
                    alive: true,
                    hp: 1,
                    lit: 0
                });
            }
        }
        s.bricksLeft = s.bricks.length;
    },

    /** Запуск мяча с платформы под случайным углом вверх. */
    serveBall(s, dir) {
        const b = s.ball;
        b.x = s.paddleX;
        b.y = s.paddleY - s.paddleH - s.ballR * 1.4;
        const angle = (-Math.PI / 2) + (s.random() - 0.5) * 0.9;
        const speed = s.ballSpeed * (0.94 + s.random() * 0.12);
        b.vx = Math.cos(angle) * speed * (dir || 1);
        b.vy = Math.sin(angle) * speed;
        s.ballPrev = { x: b.x, y: b.y };
    },

    /** Первый кадр должен быть полным: рисуем «историю» следа назад по траектории. */
    seedTrail(s) {
        const g = s.trailCtx;
        const k = s.trailScale;
        g.clearRect(0, 0, s.trail.width, s.trail.height);
        g.globalCompositeOperation = 'lighter';
        const b = s.ball;
        const len = Math.hypot(b.vx, b.vy) || 1;
        for (let i = 0; i < 46; i++) {
            const d = i * 9;
            const x = (b.x - (b.vx / len) * d) * k;
            const y = (b.y - (b.vy / len) * d) * k;
            const a = (1 - i / 46) * 0.10;
            const r = Math.max(1.2, s.ballR * k * (1 - i / 70));
            const grad = g.createRadialGradient(x, y, 0, x, y, r * 3.2);
            grad.addColorStop(0, 'rgba(190,245,255,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(120,190,255,0)');
            g.fillStyle = grad;
            g.beginPath();
            g.arc(x, y, r * 3.2, 0, SS.TAU);
            g.fill();
        }
        g.globalCompositeOperation = 'source-over';
    },

    onPointerMove(p, s) {
        s.pointerX = p.x;
        s.pointerUntil = s.t + 2.5;
    },

    onPointerDown(p, s) {
        s.pointerX = p.x;
        s.pointerUntil = s.t + 3.5;
        // Клик — всплеск искр у платформы и ускорение мяча
        for (let i = 0; i < 18; i++) {
            const a = -Math.PI / 2 + (s.random() - 0.5) * 2.2;
            const sp = s.h * (0.15 + s.random() * 0.5);
            s.particles.push({
                x: p.x, y: s.paddleY,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 0.6 + s.random() * 0.5,
                max: 1.1,
                r: 1 + s.random() * 2.2,
                hue: 195 + s.random() * 60
            });
        }
        const sp = Math.hypot(s.ball.vx, s.ball.vy) || 1;
        const boost = Math.min(s.ballSpeed * 1.55, sp * 1.12);
        s.ball.vx = (s.ball.vx / sp) * boost;
        s.ball.vy = (s.ball.vy / sp) * boost;
        s.flash = Math.max(s.flash, 0.45);
    },

    frame(s) {
        const dt = s.dt;
        this.stepGame(s, dt);
        this.drawScene(s);
    },

    /* ---------------- логика ---------------- */

    stepGame(s, dt) {
        const b = s.ball;
        const prevX = b.x;
        const prevY = b.y;

        b.x += b.vx * dt;
        b.y += b.vy * dt;

        // Стены и потолок
        if (b.x - s.ballR < s.arenaL) {
            b.x = s.arenaL + s.ballR;
            b.vx = Math.abs(b.vx);
            this.spark(s, b.x, b.y, 4, 200);
        } else if (b.x + s.ballR > s.arenaR) {
            b.x = s.arenaR - s.ballR;
            b.vx = -Math.abs(b.vx);
            this.spark(s, b.x, b.y, 4, 200);
        }
        if (b.y - s.ballR < s.arenaT) {
            b.y = s.arenaT + s.ballR;
            b.vy = Math.abs(b.vy);
            this.spark(s, b.x, b.y, 4, 200);
        }

        // Платформа
        const py = s.paddleY;
        if (
            b.vy > 0 &&
            b.y + s.ballR >= py &&
            b.y - s.ballR <= py + s.paddleH + 2 &&
            b.x >= s.paddleX - s.paddleW * 0.5 - s.ballR &&
            b.x <= s.paddleX + s.paddleW * 0.5 + s.ballR
        ) {
            b.y = py - s.ballR;
            // Угол отскока зависит от точки попадания: край — острее
            const hit = SS.clamp((b.x - s.paddleX) / (s.paddleW * 0.5), -1, 1);
            const angle = -Math.PI / 2 + hit * 1.05;
            let speed = Math.hypot(b.vx, b.vy) * 1.012;
            speed = Math.min(speed, s.ballSpeed * 1.6);
            b.vx = Math.cos(angle) * speed;
            b.vy = Math.sin(angle) * speed;
            s.combo = 0;
            for (let i = 0; i < 8; i++) {
                this.spark(s, b.x, py, 1, 160);
            }
        }

        // Потеря мяча — новый розыгрыш, кирпичи остаются
        if (b.y - s.ballR > s.h + 20) {
            s.shake = 0.35;
            this.serveBall(s, b.vx > 0 ? -1 : 1);
            s.paddleTarget = s.paddleX;
        }

        // Кирпичи: AABB-проверка только для соседних по сетке клеток
        this.collideBricks(s, prevX, prevY);

        // ИИ платформы
        let target;
        if (s.t < s.pointerUntil) {
            target = s.pointerX;
        } else {
            target = b.vy > 0 ? this.predictX(s) : (s.arenaL + s.arenaR) * 0.5;
            // Небольшое опоздание делает игру «живой»
            target += Math.sin(s.t * 1.7) * s.paddleW * 0.08;
        }
        const maxSpeed = s.h * 1.5;
        const dx = target - s.paddleX;
        const step = SS.clamp(dx, -maxSpeed * dt, maxSpeed * dt);
        s.paddleX += step;
        s.paddleX = SS.clamp(
            s.paddleX,
            s.arenaL + s.paddleW * 0.5,
            s.arenaR - s.paddleW * 0.5
        );

        // След мяча: интерполируем между кадрами, чтобы линия была непрерывной
        this.pushTrail(s, prevX, prevY, b.x, b.y, dt);

        // Частицы
        for (let i = s.particles.length - 1; i >= 0; i--) {
            const p = s.particles[i];
            p.life -= dt;
            if (p.life <= 0) {
                s.particles.splice(i, 1);
                continue;
            }
            p.vy += s.h * 1.6 * dt;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vx *= 1 - 1.2 * dt;
        }

        // Вспышки разбитых кирпичей
        for (let i = s.hits.length - 1; i >= 0; i--) {
            s.hits[i].life -= dt * 2.4;
            if (s.hits[i].life <= 0) s.hits.splice(i, 1);
        }

        for (let i = 0; i < s.bricks.length; i++) {
            const br = s.bricks[i];
            if (br.lit > 0) br.lit = Math.max(0, br.lit - dt * 3);
        }

        // Пыль: вверх, с заворотом у потолка
        const dustTop = s.arenaT;
        const dustBot = s.paddleY;
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            d.x += (d.vx + Math.sin(s.t * 0.6 + d.phase) * 4) * dt;
            d.y += d.vy * dt;
            if (d.y < dustTop) {
                d.y = dustBot;
                d.x = s.arenaL + s.random() * (s.arenaR - s.arenaL);
            }
            if (d.x < s.arenaL) d.x = s.arenaR;
            else if (d.x > s.arenaR) d.x = s.arenaL;
        }

        s.flash = Math.max(0, s.flash - dt * 2.2);
        s.shake = Math.max(0, s.shake - dt * 2.6);

        // Волна полностью снесена — новая кладка
        if (s.bricksLeft <= 0) {
            this.buildBricks(s, false);
            s.flash = 1;
        }
    },

    /** Предсказание X мяча на линии платформы с учётом отскоков от стен. */
    predictX(s) {
        const b = s.ball;
        const targetY = s.paddleY - s.ballR;
        if (b.vy <= 1) return (s.arenaL + s.arenaR) * 0.5;
        const t = (targetY - b.y) / b.vy;
        let x = b.x + b.vx * t;
        const left = s.arenaL + s.ballR;
        const right = s.arenaR - s.ballR;
        const span = right - left;
        if (span <= 1) return (left + right) * 0.5;
        // Складывание координаты: треугольная волна вместо цикла отскоков
        let p = (x - left) % (span * 2);
        if (p < 0) p += span * 2;
        if (p > span) p = span * 2 - p;
        return left + p;
    },

    collideBricks(s, prevX, prevY) {
        const b = s.ball;
        // Проверяем только те клетки, куда мяч мог попасть
        const minCol = Math.max(0, Math.floor((Math.min(prevX, b.x) - s.ballR - s.arenaL) / (s.brickW + s.gap)) - 1);
        const maxCol = Math.min(s.cols - 1, Math.floor((Math.max(prevX, b.x) + s.ballR - s.arenaL) / (s.brickW + s.gap)) + 1);
        const minRow = Math.max(0, Math.floor((Math.min(prevY, b.y) - s.ballR - s.bricksTop) / (s.brickH + s.gap)) - 1);
        const maxRow = Math.min(s.rows - 1, Math.floor((Math.max(prevY, b.y) + s.ballR - s.bricksTop) / (s.brickH + s.gap)) + 1);

        for (let r = minRow; r <= maxRow; r++) {
            for (let c = minCol; c <= maxCol; c++) {
                const idx = r * s.cols + c;
                const br = s.bricks[idx];
                if (!br || !br.alive) continue;

                const cx = SS.clamp(b.x, br.x, br.x + br.w);
                const cy = SS.clamp(b.y, br.y, br.y + br.h);
                const dx = b.x - cx;
                const dy = b.y - cy;
                if (dx * dx + dy * dy > s.ballR * s.ballR) continue;

                // Нормаль по меньшему проникновению: сверху/снизу или слева/справа
                const overlapX = Math.min(b.x + s.ballR - br.x, br.x + br.w - (b.x - s.ballR));
                const overlapY = Math.min(b.y + s.ballR - br.y, br.y + br.h - (b.y - s.ballR));

                if (overlapX < overlapY) {
                    b.vx = -b.vx;
                    b.x += b.vx > 0 ? s.ballR - dx : -(s.ballR + dx);
                } else {
                    b.vy = -b.vy;
                    b.y += b.vy > 0 ? s.ballR - dy : -(s.ballR + dy);
                }

                this.breakBrick(s, br);
                return;
            }
        }
    },

    breakBrick(s, br) {
        br.alive = false;
        s.bricksLeft--;
        s.combo++;
        s.score += 10 * Math.min(4, s.combo);
        s.flash = Math.min(1, s.flash + 0.16);
        s.shake = Math.min(0.5, s.shake + 0.09);

        s.hits.push({
            x: br.x + br.w * 0.5,
            y: br.y + br.h * 0.5,
            w: br.w,
            h: br.h,
            hue: br.hue,
            life: 1
        });

        // Осколки: 9–14 кусочков с разлётом от центра
        const n = 9 + Math.floor(s.random() * 6);
        for (let i = 0; i < n; i++) {
            const a = s.random() * SS.TAU;
            const sp = s.h * (0.12 + s.random() * 0.42);
            s.particles.push({
                x: br.x + s.random() * br.w,
                y: br.y + s.random() * br.h,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp - s.h * 0.08,
                life: 0.45 + s.random() * 0.6,
                max: 1.05,
                r: 1.2 + s.random() * 2.6,
                hue: br.hue + (s.random() - 0.5) * 16
            });
        }
    },

    spark(s, x, y, n, speedBase) {
        for (let i = 0; i < n; i++) {
            const a = s.random() * SS.TAU;
            const sp = speedBase * (0.4 + s.random());
            s.particles.push({
                x: x, y: y,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 0.25 + s.random() * 0.3,
                max: 0.55,
                r: 1 + s.random() * 1.8,
                hue: 190 + s.random() * 40
            });
        }
    },

    pushTrail(s, x0, y0, x1, y1, dt) {
        const g = s.trailCtx;
        const k = s.trailScale;

        // Затухание: доля, зависящая от dt, чтобы шлейф жил одинаково при любом FPS
        const fade = 1 - Math.pow(0.90, dt * 60);
        g.globalCompositeOperation = 'destination-out';
        g.fillStyle = 'rgba(0,0,0,' + fade.toFixed(4) + ')';
        g.fillRect(0, 0, s.trail.width, s.trail.height);

        g.globalCompositeOperation = 'lighter';
        const speed = Math.hypot(x1 - x0, y1 - y0);
        const steps = Math.max(1, Math.min(12, Math.ceil(speed / (s.ballR * 0.7))));
        for (let i = 0; i < steps; i++) {
            const u = i / steps;
            const x = SS.lerp(x0, x1, u) * k;
            const y = SS.lerp(y0, y1, u) * k;
            const r = s.ballR * k * 1.5;
            const grad = g.createRadialGradient(x, y, 0, x, y, r);
            grad.addColorStop(0, 'rgba(220,252,255,0.55)');
            grad.addColorStop(0.35, 'rgba(120,200,255,0.32)');
            grad.addColorStop(1, 'rgba(90,150,255,0)');
            g.fillStyle = grad;
            g.beginPath();
            g.arc(x, y, r, 0, SS.TAU);
            g.fill();
        }
        g.globalCompositeOperation = 'source-over';
    },

    /* ---------------- отрисовка ---------------- */

    drawScene(s) {
        const { ctx, w, h, t } = s;

        ctx.save();
        if (s.shake > 0.01) {
            const m = s.shake * s.h * 0.012;
            ctx.translate((s.random() - 0.5) * m, (s.random() - 0.5) * m);
        }

        const breathe = 0.5 + 0.5 * Math.sin(t * 0.32);

        /* 1. Фон */
        const bg = ctx.createLinearGradient(0, 0, 0, h);
        bg.addColorStop(0, '#070d1c');
        bg.addColorStop(0.45, '#050a16');
        bg.addColorStop(1, '#02040a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Свечение за полем — «дыхание» сцены
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.30, w * 0.62, 'rgba(40,110,190,0.55)', 0.10 + breathe * 0.05);
        SS.glow(ctx, w * 0.20, h * 0.75, w * 0.40, 'rgba(120,70,200,0.45)', 0.05 + breathe * 0.03);
        ctx.restore();

        /* 2. Поле */
        this.drawField(s);

        /* 2б. Пыль */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const a = d.a * (0.6 + 0.4 * Math.sin(t * 1.3 + d.phase));
            ctx.fillStyle = 'rgba(160,210,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* 3. Кирпичи */
        this.drawBricks(s);

        /* 4. След + мяч */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.9;
        ctx.drawImage(s.trail, 0, 0, s.trail.width, s.trail.height, 0, 0, w, h);
        ctx.restore();

        this.drawBall(s);
        this.drawPaddle(s);

        /* 5. Частицы */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.particles.length; i++) {
            const p = s.particles[i];
            const a = Math.max(0, p.life / p.max);
            ctx.fillStyle = SS.hsl(p.hue, 95, 68, a * 0.95);
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r * (0.5 + a * 0.8), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* 6. Вспышка поля при разбитии */
        if (s.flash > 0.01) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const fg = ctx.createRadialGradient(w * 0.5, h * 0.3, 0, w * 0.5, h * 0.3, w * 0.7);
            fg.addColorStop(0, 'rgba(140,210,255,' + (s.flash * 0.10).toFixed(3) + ')');
            fg.addColorStop(1, 'rgba(60,110,200,0)');
            ctx.fillStyle = fg;
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
        }

        this.drawHud(s);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.62);
    },

    drawField(s) {
        const { ctx } = s;
        const arenaW = s.arenaR - s.arenaL;

        // Сетка, почти сливающаяся с фоном
        ctx.save();
        ctx.strokeStyle = 'rgba(110,170,235,0.055)';
        ctx.lineWidth = 1;
        const step = arenaW / s.cols;
        for (let c = 0; c <= s.cols; c++) {
            const x = Math.round(s.arenaL + c * step) + 0.5;
            ctx.beginPath();
            ctx.moveTo(x, s.arenaT);
            ctx.lineTo(x, s.paddleY + s.h * 0.04);
            ctx.stroke();
        }
        const vstep = s.h * 0.06;
        for (let y = s.arenaT; y < s.paddleY; y += vstep) {
            const yy = Math.round(y) + 0.5;
            ctx.beginPath();
            ctx.moveTo(s.arenaL, yy);
            ctx.lineTo(s.arenaR, yy);
            ctx.stroke();
        }

        // Светящиеся направляющие стен
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.5 + 0.5 * Math.sin(s.t * 0.5);
        const edge = ctx.createLinearGradient(s.arenaL, 0, s.arenaR, 0);
        edge.addColorStop(0, 'rgba(90,190,255,' + (0.10 + pulse * 0.06).toFixed(3) + ')');
        edge.addColorStop(0.5, 'rgba(120,150,255,0.04)');
        edge.addColorStop(1, 'rgba(160,110,240,' + (0.10 + pulse * 0.06).toFixed(3) + ')');
        ctx.fillStyle = edge;
        ctx.fillRect(s.arenaL - 2, s.arenaT - 2, arenaW + 4, 2);
        ctx.fillRect(s.arenaL - 2, s.arenaT, 2, s.h * 0.79);
        ctx.fillRect(s.arenaR, s.arenaT, 2, s.h * 0.79);
        ctx.restore();
    },

    drawBricks(s) {
        const { ctx } = s;
        ctx.save();
        for (let i = 0; i < s.bricks.length; i++) {
            const br = s.bricks[i];
            if (!br.alive) continue;

            const r = Math.min(br.h * 0.3, 6);
            const grad = ctx.createLinearGradient(br.x, br.y, br.x, br.y + br.h);
            grad.addColorStop(0, SS.hsl(br.hue, 82, 62));
            grad.addColorStop(0.55, SS.hsl(br.hue, 78, 48));
            grad.addColorStop(1, SS.hsl(br.hue - 8, 72, 34));

            ctx.beginPath();
            this.roundRect(ctx, br.x, br.y, br.w, br.h, r);
            ctx.fillStyle = grad;
            ctx.fill();

            // Светлая кромка сверху — объём
            ctx.beginPath();
            this.roundRect(ctx, br.x + 1, br.y + 1, br.w - 2, br.h * 0.28, r * 0.6);
            ctx.fillStyle = SS.hsl(br.hue, 95, 82, 0.30);
            ctx.fill();
        }
        ctx.restore();

        // Вспышки на месте разбитых кирпичей
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.hits.length; i++) {
            const hit = s.hits[i];
            const a = hit.life * hit.life;
            const grow = 1 + (1 - hit.life) * 0.5;
            const cw = hit.w * grow;
            const ch = hit.h * grow;
            const g = ctx.createRadialGradient(hit.x, hit.y, 0, hit.x, hit.y, cw * 0.85);
            g.addColorStop(0, SS.hsl(hit.hue, 100, 90, a * 0.55));
            g.addColorStop(0.5, SS.hsl(hit.hue, 100, 70, a * 0.20));
            g.addColorStop(1, SS.hsl(hit.hue, 100, 60, 0));
            ctx.fillStyle = g;
            ctx.fillRect(hit.x - cw, hit.y - ch, cw * 2, ch * 2);
        }
        ctx.restore();
    },

    drawBall(s) {
        const { ctx } = s;
        const b = s.ball;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Аура
        const breathe = 0.85 + 0.15 * Math.sin(s.t * 3.1);
        SS.glow(ctx, b.x, b.y, s.ballR * 5.5, 'rgba(130,215,255,0.8)', 0.30 * breathe);

        // Ядро
        const core = ctx.createRadialGradient(b.x - s.ballR * 0.3, b.y - s.ballR * 0.3, 0, b.x, b.y, s.ballR);
        core.addColorStop(0, '#ffffff');
        core.addColorStop(0.55, '#cdefff');
        core.addColorStop(1, '#7cc4f5');
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(b.x, b.y, s.ballR, 0, SS.TAU);
        ctx.fill();
        ctx.restore();
    },

    drawPaddle(s) {
        const { ctx } = s;
        const x = s.paddleX - s.paddleW * 0.5;
        const y = s.paddleY;
        const pw = s.paddleW;
        const ph = s.paddleH;
        const hot = Math.min(1, Math.abs(s.ball.x - s.paddleX) < pw ? 1.6 : 0);
        const pulse = 0.6 + 0.4 * Math.sin(s.t * 2.4);

        ctx.save();
        // Мягкий свет под платформой
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.paddleX, y + ph * 0.5, pw * 0.85, 'rgba(90,190,255,0.7)', 0.20 + pulse * 0.08);
        SS.glow(ctx, s.paddleX, y + ph * 0.5, pw * 0.35, 'rgba(190,240,255,0.7)', 0.18 + hot * 0.10);

        // Тело
        const g = ctx.createLinearGradient(x, y, x, y + ph);
        g.addColorStop(0, '#e8fbff');
        g.addColorStop(0.45, '#7fd4ff');
        g.addColorStop(1, '#2c7fc4');
        ctx.beginPath();
        this.roundRect(ctx, x, y, pw, ph, ph * 0.5);
        ctx.fillStyle = g;
        ctx.fill();

        // Тонкая светящаяся полоса по центру
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.fillRect(x + pw * 0.18, y + ph * 0.30, pw * 0.64, Math.max(1, ph * 0.16));
        ctx.restore();
    },

    drawHud(s) {
        const { ctx, w } = s;
        ctx.save();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.font = '600 ' + Math.round(s.h * 0.026) + 'px ui-monospace, "Courier New", monospace';
        ctx.fillStyle = 'rgba(190,225,255,0.62)';
        ctx.fillText(String(s.score).padStart(5, '0'), Math.round(w * 0.055), Math.round(s.h * 0.022));

        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(150,190,235,0.34)';
        ctx.font = '500 ' + Math.round(s.h * 0.017) + 'px ui-monospace, "Courier New", monospace';
        ctx.fillText('BRICKS ' + s.bricksLeft, Math.round(w - w * 0.055), Math.round(s.h * 0.028));
        ctx.restore();
    },

    roundRect(ctx, x, y, w, h, r) {
        const rr = Math.min(r, w * 0.5, h * 0.5);
        ctx.moveTo(x + rr, y);
        ctx.lineTo(x + w - rr, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
        ctx.lineTo(x + w, y + h - rr);
        ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
        ctx.lineTo(x + rr, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
        ctx.lineTo(x, y + rr);
        ctx.quadraticCurveTo(x, y, x + rr, y);
    }
});
