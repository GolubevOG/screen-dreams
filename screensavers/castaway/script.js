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
/* Castaway — человек живёт на крошечном острове и занят своими делами.
 *
 * Слои: море до горизонта → остров с песком и пальмой → человечек → шалаш →
 * предметы (удочка, плот, костёр) → чайки и облака → время суток по часам.
 *
 * Приём. Это тот же конечный автомат, что в dinotrail, но состояния привязаны
 * к часам суток: утром рыбалка, днём починка плота, вечером костёр, ночью сон.
 * Внутри дня поведение меняется по весам, поэтому «он делает то же самое» не
 * превращается в петлю — и за сутки сцена проходит полный круг.
 */
SS.start({
    title: 'Castaway',

    init(s) {
        s.random = SS.rng(1992);
        s.mode = 'idle';
        s.modeAt = 0;
        s.look = 0;
        s.lookTarget = 0;
        s.arm = 0;
        s.armTarget = 0;
        s.torso = 0;
        s.gulls = [];
        s.nextGull = 5;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.horizon = h * 0.52;
        s.islandY = h * 0.66;
        s.islandW = Math.min(w * 0.42, h * 0.62);
        s.islandX = w * 0.5;
        s.px = s.islandX + w * 0.015;      /* человечек */
        s.py = s.islandY - h * 0.015;
        s.scale = Math.min(w, h) / 640;
    },

    /* Время суток: 0 — ночь, 1 — полдень */
    daylight(s) {
        const now = new Date();
        const hours = now.getHours() + now.getMinutes() / 60;
        /* Светло примерно с 6 до 21, максимум в 13 */
        return SS.clamp(Math.sin(((hours - 6) / 15) * Math.PI), 0, 1);
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);
        const day = this.daylight(s);
        const sc = s.scale;

        /* --- Небо --- */
        const skyTop = SS.hsl(215 - day * 10, 42 - day * 12, 14 + day * 34, 1);
        const skyLow = SS.hsl(28 + day * 14, 52 + day * 10, 30 + day * 40, 1);
        const sky = ctx.createLinearGradient(0, 0, 0, s.horizon);
        sky.addColorStop(0, skyTop);
        sky.addColorStop(1, skyLow);
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, s.horizon);

        /* Солнце: позиция зависит от времени */
        const sunX = w * (0.12 + day * 0.76);
        const sunY = s.horizon - (day * 0.82 + 0.06) * s.horizon;
        const sunSize = Math.min(w, h) * (0.045 + day * 0.03);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const sunG = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunSize * 5);
        sunG.addColorStop(0, `rgba(255,240,205,${0.55 + day * 0.35})`);
        sunG.addColorStop(0.16, `rgba(255,200,130,${0.22 + day * 0.18})`);
        sunG.addColorStop(1, 'rgba(255,170,100,0)');
        ctx.fillStyle = sunG;
        ctx.fillRect(0, 0, w, s.horizon);
        ctx.restore();

        /* --- Море --- */
        const sea = ctx.createLinearGradient(0, s.horizon, 0, h);
        sea.addColorStop(0, SS.hsl(196, 52 - day * 10, 22 + day * 22, 1));
        sea.addColorStop(0.5, SS.hsl(203, 55 - day * 8, 14 + day * 12, 1));
        sea.addColorStop(1, SS.hsl(210, 50, 7 + day * 5, 1));
        ctx.fillStyle = sea;
        ctx.fillRect(0, s.horizon, w, h - s.horizon);

        /* Блики на воде: горизонтальные штрихи, сгущаются у горизонта */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 46; i++) {
            const p = i / 46;
            const y = s.horizon + (h - s.horizon) * p * p;
            const len = w * (0.02 + p * 0.10) * (0.5 + 0.5 * Math.sin(t * 1.1 + i * 1.7));
            const a = (0.10 + day * 0.16) * (1 - p * 0.55);
            const x = w * 0.5 + Math.sin(t * 0.4 + i * 2.3) * w * 0.30 * p;
            ctx.fillStyle = `rgba(255,235,200,${a})`;
            ctx.fillRect(x - len * 0.5, y, len, Math.max(1, (h - s.horizon) * 0.004));
        }
        ctx.restore();

        /* Дорожка от солнца */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 16; i++) {
            const p = i / 16;
            const y = s.horizon + (h - s.horizon) * p * 0.55;
            const spread = 0.02 + p * 0.10;
            const a = (1 - p) * 0.13 * (0.5 + day * 0.8);
            ctx.fillStyle = `rgba(255,225,175,${a})`;
            const lw = w * spread * (0.5 + 0.5 * Math.sin(t * 0.9 + i * 1.9));
            ctx.fillRect(sunX - lw * 0.5, y, lw, Math.max(1, h * 0.003));
        }
        ctx.restore();

        /* --- Остров --- */
        const iw = s.islandW;
        const ih = h * 0.10;
        const ix = s.islandX;

        /* Тень на воде у берега */
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath();
        ctx.ellipse(ix, s.islandY + ih * 0.9, iw * 0.62, ih * 0.30, 0, 0, SS.TAU);
        ctx.fill();

        /* Песок */
        const sand = ctx.createLinearGradient(0, s.islandY - ih, 0, s.islandY + ih);
        sand.addColorStop(0, `hsl(38, ${38 + day * 16}%, ${34 + day * 26}%)`);
        sand.addColorStop(1, `hsl(32, ${34 + day * 12}%, ${24 + day * 16}%)`);
        ctx.fillStyle = sand;
        ctx.beginPath();
        ctx.moveTo(ix - iw * 0.5, s.islandY + ih * 0.35);
        ctx.quadraticCurveTo(ix - iw * 0.26, s.islandY - ih * 1.05, ix, s.islandY - ih * 0.85);
        ctx.quadraticCurveTo(ix + iw * 0.28, s.islandY - ih * 0.95, ix + iw * 0.5, s.islandY + ih * 0.35);
        ctx.quadraticCurveTo(ix, s.islandY + ih * 1.15, ix - iw * 0.5, s.islandY + ih * 0.35);
        ctx.closePath();
        ctx.fill();

        /* --- Пальма --- */
        const palmX = ix - iw * 0.24;
        const palmBase = s.islandY - ih * 0.55;
        const palmH = h * 0.34;
        const sway = Math.sin(t * 0.8) * 0.045 + 0.03;

        ctx.strokeStyle = `hsl(28, ${30 + day * 10}%, ${18 + day * 14}%)`;
        ctx.lineWidth = Math.max(3, 7 * sc);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(palmX, palmBase);
        ctx.quadraticCurveTo(
            palmX + sway * palmH * 1.2, palmBase - palmH * 0.55,
            palmX + sway * palmH * 2.1, palmBase - palmH
        );
        ctx.stroke();

        const crownX = palmX + sway * palmH * 2.1;
        const crownY = palmBase - palmH;

        /* Листья: пять длинных дуг */
        for (let i = 0; i < 5; i++) {
            const a = -Math.PI * 0.9 + i * 0.62 + Math.sin(t * 1.1 + i) * 0.05;
            const len = palmH * (0.48 + 0.12 * Math.sin(i * 2.1));
            const tipX = crownX + Math.cos(a) * len;
            const tipY = crownY + Math.sin(a) * len + len * 0.22;
            ctx.strokeStyle = `hsl(${128 - day * 8}, ${38 + day * 14}%, ${18 + day * 16}%)`;
            ctx.lineWidth = Math.max(3, 6 * sc);
            ctx.beginPath();
            ctx.moveTo(crownX, crownY);
            ctx.quadraticCurveTo(
                crownX + Math.cos(a) * len * 0.6, crownY + Math.sin(a) * len * 0.35 - len * 0.12,
                tipX, tipY
            );
            ctx.stroke();
        }
        /* Кокосы */
        ctx.fillStyle = `hsl(24, 40%, ${16 + day * 10}%)`;
        for (let i = 0; i < 3; i++) {
            ctx.beginPath();
            ctx.arc(crownX + (i - 1) * 4 * sc, crownY + 5 * sc, 3.4 * sc, 0, SS.TAU);
            ctx.fill();
        }

        /* --- Шалаш --- */
        const hutX = ix + iw * 0.10;
        const hutW = iw * 0.20;
        const hutH = ih * 1.1;
        ctx.fillStyle = `hsl(32, 24%, ${12 + day * 9}%)`;
        ctx.beginPath();
        ctx.moveTo(hutX - hutW * 0.5, s.islandY - ih * 0.30);
        ctx.lineTo(hutX, s.islandY - ih * 0.30 - hutH);
        ctx.lineTo(hutX + hutW * 0.5, s.islandY - ih * 0.30);
        ctx.closePath();
        ctx.fill();

        /* --- Костёр: горит вечером и ночью --- */
        const fireLevel = 1 - day;
        if (fireLevel > 0.2) {
            const fx = ix + iw * 0.30;
            const fy = s.islandY - ih * 0.10;
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            for (let i = 0; i < 7; i++) {
                const fh = (7 + Math.sin(t * 6 + i * 2.1) * 4) * sc * (0.6 + fireLevel * 0.6);
                const fw = (2.5 + Math.sin(t * 4 + i) * 1.2) * sc;
                ctx.fillStyle = `rgba(255,${140 + i * 12},${40 + i * 10},${0.35 * fireLevel})`;
                ctx.beginPath();
                ctx.ellipse(fx + (i - 3) * fw * 0.7, fy - fh * 0.5, fw, fh, 0, 0, SS.TAU);
                ctx.fill();
            }
            const fg = ctx.createRadialGradient(fx, fy, 0, fx, fy, 34 * sc);
            fg.addColorStop(0, `rgba(255,170,90,${0.30 * fireLevel})`);
            fg.addColorStop(1, 'rgba(255,140,60,0)');
            ctx.fillStyle = fg;
            ctx.beginPath();
            ctx.arc(fx, fy, 34 * sc, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }

        /* --- Человечек --- */
        this.drawCastaway(s, ctx, sc, day);

        /* --- Чайки --- */
        if (t > s.nextGull) {
            s.nextGull = t + 9 + s.random() * 12;
            s.gulls.push({
                x: -0.1,
                y: 0.12 + s.random() * 0.28,
                v: 0.06 + s.random() * 0.05,
                ph: s.random() * 6.28,
                size: 6 + s.random() * 6
            });
        }
        for (let i = s.gulls.length - 1; i >= 0; i--) {
            const g = s.gulls[i];
            g.x += g.v * s.dt;
            if (g.x > 1.15) { s.gulls.splice(i, 1); continue; }
            const gx = g.x * w;
            const gy = g.y * h + Math.sin(t * 1.3 + g.ph) * h * 0.012;
            const wing = Math.sin(t * 7 + g.ph) * g.size * sc * 0.5;
            ctx.strokeStyle = `rgba(230,235,240,${0.30 + day * 0.25})`;
            ctx.lineWidth = Math.max(1.2, 1.8 * sc);
            ctx.beginPath();
            ctx.moveTo(gx - g.size * sc, gy + wing);
            ctx.quadraticCurveTo(gx, gy - g.size * sc * 0.35, gx + g.size * sc, gy + wing);
            ctx.stroke();
        }

        /* --- Ночь: луна и звёзды --- */
        if (day < 0.5) {
            const night = 1 - day * 2;
            ctx.save();
            ctx.globalAlpha = Math.max(0, night);
            const r = SS.rng(1972);
            for (let i = 0; i < 70; i++) {
                const sx = r() * w;
                const sy = r() * s.horizon * 0.85;
                const tw = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.7 + i));
                ctx.fillStyle = `rgba(235,240,255,${0.55 * tw})`;
                ctx.fillRect(sx, sy, 1.4, 1.4);
            }
            /* Луна */
            ctx.fillStyle = 'rgba(240,242,230,0.85)';
            ctx.beginPath();
            ctx.arc(w * 0.80, s.horizon * 0.24, Math.min(w, h) * 0.030, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }

        SS.vignette(ctx, w, h, 1.02);
    },

    drawCastaway(s, ctx, sc, day) {
        const t = s.t;
        const x = s.px;
        const y = s.py;

        /* Часы суток задают базовое занятие */
        const now = new Date();
        const hours = now.getHours();
        let base;
        if (hours >= 22 || hours < 7) base = 'sleep';
        else if (hours < 11) base = 'fish';
        else if (hours < 15) base = 'raft';
        else if (hours < 19) base = 'walk';
        else base = 'fire';

        /* Смена занятия раз в 20 секунд по весам внутри базового */
        if (t - s.modeAt > 20 || !s.mode || s.mode === 'idle') {
            s.modeAt = t;
            const options = {
                sleep: ['sleep', 'sleep', 'toss'],
                fish: ['fish', 'fish', 'look'],
                raft: ['raft', 'raft', 'look', 'stretch'],
                walk: ['walk', 'look', 'stretch', 'sit'],
                fire: ['fire', 'fire', 'look', 'stretch']
            }[base];
            s.mode = options[Math.floor(s.random() * options.length)];
            s.lookTarget = (s.random() - 0.5) * 0.9;
            s.armTarget = s.mode === 'fish' ? 1 : s.mode === 'raft' ? 0.6 : 0;
        }

        /* Сглаживание: голова поворачивается быстрее корпуса */
        s.look += (s.lookTarget - s.look) * Math.min(1, s.dt * 4);
        s.arm += (s.armTarget - s.arm) * Math.min(1, s.dt * 3);

        const bodyH = 92 * sc;
        const headR = 11 * sc;
        const skin = `hsl(28, ${40 + day * 12}%, ${34 + day * 18}%)`;
        const cloth = `hsl(${200}, ${26 - day * 8}%, ${20 + day * 12}%)`;

        /* Поза: сидит у костра или лежит ночью */
        let lean = 0;
        let offsetY = 0;
        if (s.mode === 'sit') { lean = 0.30; offsetY = bodyH * 0.24; }
        if (s.mode === 'sleep') { lean = 0.9; offsetY = bodyH * 0.74; }

        ctx.save();
        ctx.translate(x, y + offsetY);

        /* Тень */
        ctx.fillStyle = 'rgba(0,0,0,0.30)';
        ctx.beginPath();
        ctx.ellipse(2 * sc, 1.5 * sc, 12 * sc, 3.4 * sc, 0, 0, SS.TAU);
        ctx.fill();

        /* Ноги */
        ctx.strokeStyle = skin;
        ctx.lineWidth = Math.max(2.4, 4.2 * sc);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(0, -bodyH * 0.42);
        ctx.lineTo(-4 * sc, -bodyH * 0.02);
        ctx.moveTo(0, -bodyH * 0.42);
        ctx.lineTo(5 * sc, -bodyH * 0.02);
        ctx.stroke();

        /* Торс */
        ctx.strokeStyle = cloth;
        ctx.lineWidth = Math.max(4, 8 * sc);
        ctx.beginPath();
        ctx.moveTo(0, -bodyH * 0.42);
        ctx.lineTo(lean * 6 * sc, -bodyH * 0.78);
        ctx.stroke();

        const shoulderY = -bodyH * 0.78;

        /* Руки: удочка, работа или отдых */
        ctx.strokeStyle = skin;
        ctx.lineWidth = Math.max(2, 3.4 * sc);
        if (s.mode === 'fish') {
            /* Рука вперёд, к морю */
            ctx.beginPath();
            ctx.moveTo(lean * 6 * sc, shoulderY);
            ctx.lineTo(lean * 6 * sc + 13 * sc, shoulderY - 5 * sc);
            ctx.lineTo(lean * 6 * sc + 24 * sc, shoulderY - 9 * sc);
            ctx.stroke();
            /* Удочка */
            const rodLen = 34 * sc;
            const wob = Math.sin(t * 1.3) * 0.04;
            ctx.strokeStyle = 'rgba(150,130,100,0.75)';
            ctx.lineWidth = Math.max(1, 1.6 * sc);
            ctx.beginPath();
            ctx.moveTo(lean * 6 * sc + 24 * sc, shoulderY - 9 * sc);
            ctx.quadraticCurveTo(
                lean * 6 * sc + 24 * sc + rodLen * 0.6, shoulderY - 9 * sc - rodLen * (0.55 + wob),
                lean * 6 * sc + 24 * sc + rodLen, shoulderY - 9 * sc - rodLen * (0.35 + wob)
            );
            ctx.stroke();
            /* Леска: от кончика удилища вниз к воде */
            const tipX = lean * 6 * sc + 24 * sc + rodLen;
            const tipY = shoulderY - 9 * sc - rodLen * 0.35;
            const waterY = s.islandY + s.h * 0.16 - (y + offsetY);
            ctx.strokeStyle = `rgba(220,230,240,${0.18 + day * 0.14})`;
            ctx.lineWidth = Math.max(0.7, 0.9 * sc);
            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.quadraticCurveTo(tipX + 3 * sc, tipY + (waterY - tipY) * 0.6, tipX + Math.sin(t * 1.7) * 2 * sc, waterY);
            ctx.stroke();
            /* Поплавок */
            ctx.fillStyle = 'rgba(230,110,90,0.75)';
            ctx.beginPath();
            ctx.arc(tipX + Math.sin(t * 1.7) * 2 * sc, waterY, Math.max(1.2, 1.8 * sc), 0, SS.TAU);
            ctx.fill();
        } else if (s.mode === 'raft' || s.mode === 'stretch') {
            /* Руки над головой/вперёд */
            const raise = s.mode === 'stretch' ? -1 : -0.4;
            ctx.beginPath();
            ctx.moveTo(lean * 6 * sc, shoulderY);
            ctx.lineTo(lean * 6 * sc + 8 * sc, shoulderY + raise * 12 * sc);
            ctx.moveTo(lean * 6 * sc, shoulderY);
            ctx.lineTo(lean * 6 * sc - 8 * sc, shoulderY + raise * 10 * sc);
            ctx.stroke();
        } else {
            /* Руки опущены и чуть качаются */
            const sw = Math.sin(t * 1.6) * 2 * sc;
            ctx.beginPath();
            ctx.moveTo(lean * 6 * sc, shoulderY);
            ctx.lineTo(lean * 6 * sc - 4 * sc + sw, shoulderY + 14 * sc);
            ctx.moveTo(lean * 6 * sc, shoulderY);
            ctx.lineTo(lean * 6 * sc + 4 * sc - sw, shoulderY + 14 * sc);
            ctx.stroke();
        }

        /* Голова */
        const headX = lean * 9 * sc + s.look * 2.4 * sc;
        const headY = shoulderY - headR * 1.5;
        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.arc(headX, headY, headR, 0, SS.TAU);
        ctx.fill();

        /* Волосы/шляпа: тёмная шапка */
        ctx.fillStyle = `hsl(20, 24%, ${10 + day * 8}%)`;
        ctx.beginPath();
        ctx.arc(headX, headY - headR * 0.30, headR * 0.92, Math.PI * 1.05, Math.PI * 1.95);
        ctx.fill();

        /* Глаз: точка, смотрит по направлению look */
        ctx.fillStyle = 'rgba(20,16,14,0.9)';
        ctx.beginPath();
        ctx.arc(headX + headR * 0.42 * Math.sign(s.look || 1), headY, Math.max(0.8, headR * 0.16), 0, SS.TAU);
        ctx.fill();

        ctx.restore();
    }
});
