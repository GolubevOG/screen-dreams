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
/* Coasttrain — вид из окна поезда, идущего вдоль моря.
 *
 * Сюжет: ты сидишь у окна, вечер, поезд идёт на юг. За стеклом проносятся
 * скалы, пляж, волны, чайки, редкие домики и фонари. В стекле отражается
 * собственное лицо — вернее, только его отсутствие: тёмное пятно и блики.
 *
 * Композиция не «панорама целиком», а «окно в мире»: рамка вагона
 * занимает края, за ней всё движется. Это даёт эффект присутствия,
 * которого нет у плоской сцены.
 *
 * Как рисуется. Пейзаж за окном — три слоя с разной скоростью: дальние
 * холмы (медленно), море и пляж (средне), скалы и фонари у полотна
 * (быстро). Слои рисуются не «на экран», а в отдельное полотно окна —
 * тогда рамку и блики можно положить сверху, не считая маску каждый кадр.
 *
 * Слои: полотно окна (небо, море, берег, скалы) → рамка вагона → блики
 * на стекле → столб дыма снаружи → вигнетка.
 */

function ch(i, k) {
    const x = Math.sin(i * 61.37 + k * 173.91) * 27431.71;
    return x - Math.floor(x);
}

SS.start({
    title: 'Coasttrain',

    init(s) {
        s.rnd = SS.rng(0xc0a5);
        s.speed = 210;
        s.birds = [];
        for (let i = 0; i < 5; i++) {
            s.birds.push({
                y: 0.10 + s.rnd() * 0.18,
                off: s.rnd() * 2,
                sp: 0.55 + s.rnd() * 0.5,
                ph: s.rnd() * SS.TAU
            });
        }
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.sc = h / 700;

        /* Окно: скруглённый прямоугольник с отступами от краёв */
        s.winX = Math.round(w * 0.085);
        s.winY = Math.round(h * 0.13);
        s.winW = Math.round(w - s.winX * 2);
        s.winH = Math.round(h * 0.70);

        s.seaY = s.winY + s.winH * 0.46;
        s.horizon = s.seaY;

        /* Полотно окна: сюда рисуется пейзаж, потом копируется на экран */
        if (!s.pane || s.pane.width !== Math.round(s.winW)) {
            s.pane = document.createElement('canvas');
            s.pane.width = Math.max(2, Math.round(s.winW));
            s.pane.height = Math.max(2, Math.round(s.winH));
            s.pctx = s.pane.getContext('2d');
            s.py = 0;
        }

        /* Небо: градиент один раз на размер */
        const pw = s.pane.width;
        const ph = s.pane.height;
        s.sky = s.pctx.createLinearGradient(0, 0, 0, ph * 0.50);
        s.sky.addColorStop(0, '#2f3c66');
        s.sky.addColorStop(0.42, '#7d6d8e');
        s.sky.addColorStop(0.72, '#d99683');
        s.sky.addColorStop(1, '#f2c28d');
    },

    /* ------------------------------------------------------------------ */
    /* Пейзаж за окном                                                     */
    /* ------------------------------------------------------------------ */

    drawScene(ctx, s, t) {
        const pw = s.pane.width;
        const ph = s.pane.height;
        const hor = ph * 0.46;

        /* Небо */
        ctx.fillStyle = s.sky;
        ctx.fillRect(0, 0, pw, hor + 2);

        /* Солнце низко у горизонта, светит из-за моря */
        const sunX = pw * (0.24 + 0.10 * Math.sin(t * 0.02));
        const sunY = hor - ph * 0.055;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const halo = ctx.createRadialGradient(sunX, sunY, 2, sunX, sunY, ph * 0.30);
        halo.addColorStop(0, 'rgba(255,232,180,0.85)');
        halo.addColorStop(0.25, 'rgba(255,190,130,0.30)');
        halo.addColorStop(1, 'rgba(255,170,110,0)');
        ctx.fillStyle = halo;
        ctx.fillRect(sunX - ph * 0.3, sunY - ph * 0.3, ph * 0.6, ph * 0.6);
        ctx.fillStyle = 'rgba(255,245,215,0.95)';
        ctx.beginPath();
        ctx.arc(sunX, sunY, ph * 0.030, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        /* Облака: длинные низкие полосы, ползут медленно */
        ctx.save();
        for (let i = 0; i < 7; i++) {
            const par = 0.04 + (i % 3) * 0.02;
            const off = (t * s.speed * par + ch(i, 1) * 4000) % (pw * 2.4);
            const cx = pw * 1.2 - off;
            const cy = ph * (0.08 + ch(i, 2) * 0.26);
            const cw = pw * (0.20 + ch(i, 3) * 0.34);
            const chh = ph * (0.012 + ch(i, 4) * 0.022);
            const g = ctx.createLinearGradient(0, cy - chh, 0, cy + chh);
            g.addColorStop(0, 'rgba(255,214,190,0.16)');
            g.addColorStop(1, 'rgba(255,180,160,0.02)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.ellipse(cx, cy, cw, chh, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Дальние холмы правого берега */
        this.drawHills(ctx, s, pw, ph, hor, t);

        /* Море: полоса с бликом от солнца */
        const seaG = ctx.createLinearGradient(0, hor, 0, ph);
        seaG.addColorStop(0, '#c88a6e');
        seaG.addColorStop(0.18, '#8d6f7d');
        seaG.addColorStop(0.55, '#4a5570');
        seaG.addColorStop(1, '#2b3550');
        ctx.fillStyle = seaG;
        ctx.fillRect(0, hor, pw, ph - hor);

        /* Солнечная дорожка на воде: полоса из мягких горизонтальных
         * мазков. Раньше здесь были прямоугольники одинаковой высоты —
         * они читались как лестница. Теперь мазки разной длины, с
         * затуханием к краям и с покачиванием. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 46; i++) {
            const u = i / 46;
            const y = hor + u * u * (ph - hor) * 0.62;
            const spread = (0.015 + u * 0.10) * pw;
            const a = 0.13 * (1 - u * 0.9);
            const wig = Math.sin(t * 1.3 + i * 0.9) * spread * 0.35;
            const seg = spread * (0.6 + 0.4 * Math.sin(i * 1.7 + t * 0.7));
            const cx = sunX + wig;
            const hgt = 1.2 + u * 1.6;
            const g = ctx.createLinearGradient(cx - seg, y, cx + seg, y);
            g.addColorStop(0, 'rgba(255,214,160,0)');
            g.addColorStop(0.5, 'rgba(255,220,175,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(255,214,160,0)');
            ctx.fillStyle = g;
            ctx.fillRect(cx - seg, y, seg * 2, hgt);
        }
        ctx.restore();

        /* Волны: горизонтальные светлые штрихи, бегут к камере */
        ctx.save();
        ctx.strokeStyle = 'rgba(220,225,240,0.10)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < 40; i++) {
            const u = ch(i, 11);
            const y = hor + 6 + u * u * (ph - hor);
            const len = 10 + ch(i, 12) * 70 * (0.4 + u * 2.2);
            const x = ((ch(i, 13) * pw * 1.6 - t * s.speed * 0.22 * (0.3 + u)) % (pw * 1.6) + pw * 1.6) % (pw * 1.6) - pw * 0.3;
            ctx.moveTo(x, y);
            ctx.lineTo(x + len, y);
        }
        ctx.stroke();
        ctx.restore();

        /* Пляж и полотно: нижняя треть, проносится быстро */
        this.drawShore(ctx, s, pw, ph, hor, t);

        /* Чайки: галочки над водой */
        ctx.strokeStyle = 'rgba(70,60,80,0.65)';
        ctx.lineWidth = 1.5;
        for (const b of s.birds) {
            const bx = ((t * s.speed * b.sp * 0.55 + b.off * pw * 1.4) % (pw * 1.5)) - pw * 0.25;
            const by = ph * b.y + Math.sin(t * 1.1 + b.ph) * ph * 0.012;
            const flap = Math.sin(t * 6.2 + b.ph) * ph * 0.005;
            ctx.beginPath();
            ctx.moveTo(bx - 6, by);
            ctx.quadraticCurveTo(bx - 2.5, by - 4 - flap, bx, by);
            ctx.quadraticCurveTo(bx + 2.5, by - 4 - flap, bx + 6, by);
            ctx.stroke();
        }
    },

    drawHills(ctx, s, pw, ph, hor, t) {
        /* Мысы: тёмные силуэты, ползут медленнее всего */
        for (let layer = 0; layer < 2; layer++) {
            const par = 0.05 + layer * 0.03;
            const off = (t * s.speed * par) % (pw * 2);
            const y0 = hor - ph * (0.02 + layer * 0.004);
            const amp = ph * (0.055 + layer * 0.02);
            ctx.fillStyle = layer === 0 ? 'rgba(74,62,84,0.75)' : 'rgba(52,44,62,0.92)';
            ctx.beginPath();
            ctx.moveTo(0, hor + 4);
            ctx.lineTo(0, y0);
            const step = pw / 5;
            for (let x = -step, i = 0; x < pw + step; x += step, i++) {
                const idx = Math.floor(off / step) + i + layer * 30;
                const px = x - (off % step);
                const peak = y0 - amp * (0.3 + ch(idx, layer + 5) * 1.0);
                ctx.quadraticCurveTo(px + step * 0.5, peak, px + step, y0 - amp * ch(idx + 1, layer + 5) * 0.25);
            }
            ctx.lineTo(pw, hor + 4);
            ctx.closePath();
            ctx.fill();
        }
    },

    drawShore(ctx, s, pw, ph, hor, t) {
        const shoreTop = ph * 0.72;
        const sh = ph - shoreTop;

        /* Полоса песка */
        const sandG = ctx.createLinearGradient(0, shoreTop, 0, ph);
        sandG.addColorStop(0, '#b08a6e');
        sandG.addColorStop(0.4, '#8a6b58');
        sandG.addColorStop(1, '#4e3a34');
        ctx.fillStyle = sandG;
        ctx.fillRect(0, shoreTop, pw, sh);

        /* Пена у кромки воды */
        ctx.save();
        for (let i = 0; i < 18; i++) {
            const x = ((ch(i, 21) * pw * 1.5 - t * s.speed * 0.42) % (pw * 1.5) + pw * 1.5) % (pw * 1.5);
            const y = shoreTop - ph * 0.012 + ch(i, 22) * ph * 0.02;
            const rw = 20 + ch(i, 23) * 70;
            ctx.fillStyle = 'rgba(240,240,235,' + (0.05 + ch(i, 24) * 0.10).toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(x, y, rw, rw * 0.10, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Средний план: дюны с травой между пляжем и полотном. Без него
         * берег — пустая коричневая полоса. */
        const duneY = shoreTop + sh * 0.46;
        const dsp = 300;
        const doff = (t * s.speed * 0.62) % dsp;
        for (let n = -1; n < Math.ceil(pw / dsp) + 2; n++) {
            const di = Math.floor((t * s.speed * 0.62) / dsp) + n;
            const dx = n * dsp - doff;
            const dw2 = 240 + ch(di, 61) * 180;
            const crest = duneY + ch(di, 62) * sh * 0.12;

            ctx.fillStyle = 'rgba(104,78,62,0.9)';
            ctx.beginPath();
            ctx.moveTo(dx - dw2 * 0.55, ph * 0.995);
            ctx.quadraticCurveTo(dx - dw2 * 0.15, crest, dx + dw2 * 0.1, crest + sh * 0.04);
            ctx.quadraticCurveTo(dx + dw2 * 0.35, crest + sh * 0.10, dx + dw2 * 0.55, ph * 0.995);
            ctx.closePath();
            ctx.fill();

            /* Трава растёт от гребня дюны, а не висит в воздухе: каждая
             * травинка начинается на линии склона и уходит вверх. */
            ctx.strokeStyle = 'rgba(88,86,60,0.8)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            for (let k = 0; k < 16; k++) {
                const u = ch(di, 63 + k);
                /* Точка на склоне: линейная интерполяция по гребню */
                const gx = dx - dw2 * 0.45 + u * dw2 * 0.9;
                const baseYy = crest + Math.abs(u - 0.15) * sh * 0.10 + 2;
                const gh = 7 + ch(di, 73 + k) * 13;
                const bend = (ch(di, 83 + k) - 0.5) * 7;
                ctx.moveTo(gx, baseYy);
                ctx.quadraticCurveTo(gx + bend, baseYy - gh * 0.5, gx + bend * 1.7, baseYy - gh);
            }
            ctx.stroke();
        }

        /* Скалы и валуны у полотна: главный быстрый слой. Скал должно
         * быть много: пустой берег выглядит как сцена из одной детали. */
        const sp = 130;
        const off = (t * s.speed) % sp;
        const count = Math.ceil(pw / sp) + 2;
        const baseY = ph * 0.965;
        const poles = [];   // собранные столбы — провода тянем только между ними

        for (let n = -1; n < count; n++) {
            const i = Math.floor((t * s.speed) / sp) + n;
            const x = n * sp - off + 40;
            const kind = ch(i, 31);

            if (kind < 0.55) {
                /* Скала: два-три вложенных силуэта */
                const rw = (26 + ch(i, 32) * 46);
                const rh = (14 + ch(i, 33) * 26);
                ctx.fillStyle = '#3a2c31';
                ctx.beginPath();
                ctx.moveTo(x - rw, baseY);
                ctx.lineTo(x - rw * 0.55, baseY - rh);
                ctx.lineTo(x - rw * 0.1, baseY - rh * 0.72);
                ctx.lineTo(x + rw * 0.45, baseY - rh * 0.95);
                ctx.lineTo(x + rw, baseY);
                ctx.closePath();
                ctx.fill();
                /* Тёплый край сверху — солнце за спиной */
                ctx.strokeStyle = 'rgba(255,190,140,0.18)';
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.moveTo(x - rw * 0.55, baseY - rh);
                ctx.lineTo(x - rw * 0.1, baseY - rh * 0.72);
                ctx.lineTo(x + rw * 0.45, baseY - rh * 0.95);
                ctx.stroke();
            } else if (kind < 0.78) {
                /* Столб телеграфной линии вдоль полотна. Высокий: на фоне
                 * низкого берега он и держит вертикаль кадра. Высота у
                 * всех одна — иначе провода между ними не сойдутся. */
                const phh = 118;
                ctx.fillStyle = '#2a2028';
                ctx.fillRect(x, baseY - phh, 3.8, phh);
                /* Две перекладины с изоляторами */
                for (let k = 0; k < 2; k++) {
                    const by = baseY - phh + 10 + k * 18;
                    const bwid = k === 0 ? 24 : 18;
                    ctx.fillRect(x - bwid * 0.5 + 2, by, bwid, 2.8);
                    ctx.fillStyle = 'rgba(220,200,190,0.25)';
                    ctx.fillRect(x - bwid * 0.5, by - 1.2, 2, 2.2);
                    ctx.fillRect(x + bwid * 0.5 - 2, by - 1.2, 2, 2.2);
                    ctx.fillStyle = '#2a2028';
                }
                poles.push({ x: x, top: baseY - phh });
            } else {
                /* Трава: пучок тёмных стеблей */
                ctx.strokeStyle = '#3d4438';
                ctx.lineWidth = 1.3;
                ctx.beginPath();
                for (let k = 0; k < 6; k++) {
                    const bxx = x + k * 2.2;
                    const bend = (ch(i + k, 35) - 0.5) * 8;
                    ctx.moveTo(bxx, baseY);
                    ctx.quadraticCurveTo(bxx + bend, baseY - 10, bxx + bend * 1.8, baseY - 16 - ch(i + k, 36) * 10);
                }
                ctx.stroke();
            }
        }

        /* Провода: тянем только между реально нарисованными столбами,
         * от ближнего к дальнему. Так провис всегда заканчивается на
         * столбе, а не в пустоте. */
        ctx.strokeStyle = 'rgba(38,30,38,0.8)';
        ctx.lineWidth = 1.1;
        poles.sort((a, b) => a.x - b.x);
        for (let p = 0; p < poles.length - 1; p++) {
            const a = poles[p];
            const b = poles[p + 1];
            for (let k = 0; k < 2; k++) {
                const bwid = k === 0 ? 24 : 18;
                const by = a.top + 10 + k * 18;
                const by2 = b.top + 10 + k * 18;
                const sag = 30 + k * 8;
                ctx.beginPath();
                ctx.moveTo(a.x + bwid * 0.5 - 2, by);
                ctx.quadraticCurveTo((a.x + b.x) * 0.5, (by + by2) * 0.5 + sag, b.x - bwid * 0.5 + 2, by2);
                ctx.stroke();
            }
        }

        /* Полотно железной дороги у самой камеры: две полосы и шпалы */
        const railY = ph * 0.985;
        ctx.fillStyle = '#241c22';
        ctx.fillRect(0, railY - 4, pw, 5);
        ctx.fillStyle = 'rgba(180,160,150,0.22)';
        ctx.fillRect(0, railY - 4, pw, 1.2);
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
            this.layout(s);
        }

        const pw = s.pane.width;
        const ph = s.pane.height;

        /* --- пейзаж рисуется в полотно окна --- */
        this.drawScene(s.pctx, s, t);

        /* --- корпус вагона: тёмная панель с текстурой --- */
        const bodyG = ctx.createLinearGradient(0, 0, 0, h);
        bodyG.addColorStop(0, '#1a1418');
        bodyG.addColorStop(0.5, '#221a1e');
        bodyG.addColorStop(1, '#130f12');
        ctx.fillStyle = bodyG;
        ctx.fillRect(0, 0, w, h);

        /* Тонкая вертикальная текстура панели */
        ctx.strokeStyle = 'rgba(255,255,255,0.014)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x < w; x += 26) {
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
        }
        ctx.stroke();

        /* --- окно --- */
        ctx.save();
        const r = Math.round(Math.min(s.winW, s.winH) * 0.06);
        this.roundRect(ctx, s.winX, s.winY, s.winW, s.winH, r);
        ctx.clip();
        ctx.drawImage(s.pane, s.winX, s.winY, s.winW, s.winH);

        /* Блики на стекле: крупное размытое пятно слева и тонкая полоса.
         * Без них стекло читается как дырка в стене. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const gl = ctx.createLinearGradient(s.winX, s.winY, s.winX + s.winW * 0.6, s.winY + s.winH);
        gl.addColorStop(0, 'rgba(210,230,255,0.055)');
        gl.addColorStop(0.35, 'rgba(210,230,255,0.018)');
        gl.addColorStop(1, 'rgba(210,230,255,0)');
        ctx.fillStyle = gl;
        ctx.fillRect(s.winX, s.winY, s.winW, s.winH);
        ctx.restore();

        /* Отражение салона: тёмное пятно в углу стекла */
        const rf = ctx.createRadialGradient(
            s.winX + s.winW * 0.78, s.winY + s.winH * 0.80, 4,
            s.winX + s.winW * 0.78, s.winY + s.winH * 0.80, s.winH * 0.34
        );
        rf.addColorStop(0, 'rgba(14,10,14,0.34)');
        rf.addColorStop(1, 'rgba(14,10,14,0)');
        ctx.fillStyle = rf;
        ctx.fillRect(s.winX, s.winY, s.winW, s.winH);

        /* Мелкие капли на стекле: несколько точек, не двигаются */
        for (let i = 0; i < 26; i++) {
            const dx = s.winX + ch(i, 51) * s.winW;
            const dy = s.winY + ch(i, 52) * s.winH;
            const drr = 0.8 + ch(i, 53) * 2.2;
            ctx.fillStyle = 'rgba(255,240,225,' + (0.05 + ch(i, 54) * 0.10).toFixed(2) + ')';
            ctx.beginPath();
            ctx.arc(dx, dy, drr, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* --- рама окна: светлый кант и тень --- */
        ctx.save();
        this.roundRect(ctx, s.winX, s.winY, s.winW, s.winH, r);
        ctx.strokeStyle = 'rgba(150,120,110,0.30)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.lineWidth = 6;
        this.roundRect(ctx, s.winX - 4, s.winY - 4, s.winW + 8, s.winH + 8, r + 2);
        ctx.stroke();
        ctx.restore();

        /* --- столик внизу вагона, в луче лампы сверху --- */
        const tableY = s.winY + s.winH + Math.round(h * 0.055);

        /* Лампа над столиком: пятно света, медленно качается с вагоном */
        const sway = Math.sin(t * 0.5) * w * 0.012;
        const lampX = w * 0.62 + sway;
        const lampY = s.winY - h * 0.035;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const lampGlow = ctx.createRadialGradient(lampX, lampY, 2, lampX, lampY, h * 0.28);
        lampGlow.addColorStop(0, 'rgba(255,214,150,0.34)');
        lampGlow.addColorStop(0.30, 'rgba(255,190,120,0.10)');
        lampGlow.addColorStop(1, 'rgba(255,180,110,0)');
        ctx.fillStyle = lampGlow;
        ctx.fillRect(0, 0, w, tableY + h * 0.1);
        ctx.restore();

        /* Сам плафон */
        ctx.fillStyle = '#3c2c26';
        ctx.beginPath();
        ctx.moveTo(lampX - 16 * s.sc, lampY);
        ctx.lineTo(lampX + 16 * s.sc, lampY);
        ctx.lineTo(lampX + 22 * s.sc, lampY + 13 * s.sc);
        ctx.lineTo(lampX - 22 * s.sc, lampY + 13 * s.sc);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,222,170,0.75)';
        ctx.beginPath();
        ctx.ellipse(lampX, lampY + 13 * s.sc, 20 * s.sc, 3 * s.sc, 0, 0, SS.TAU);
        ctx.fill();

        ctx.fillStyle = '#2b2024';
        ctx.beginPath();
        ctx.ellipse(w * 0.5, tableY + h * 0.10, w * 0.42, h * 0.055, 0, 0, SS.TAU);
        ctx.fill();
        /* Свет на поверхности столика */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const tableGlow = ctx.createRadialGradient(lampX, tableY + h * 0.09, 4, lampX, tableY + h * 0.09, w * 0.22);
        tableGlow.addColorStop(0, 'rgba(255,206,150,0.16)');
        tableGlow.addColorStop(1, 'rgba(255,190,120,0)');
        ctx.fillStyle = tableGlow;
        ctx.beginPath();
        ctx.ellipse(w * 0.5, tableY + h * 0.095, w * 0.42, h * 0.055, 0, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        /* Стакан на столике с кофе (стекло, видно жидкость, ручка) */
        const cx = w * 0.30 + sway * 0.3;
        const cy = tableY + h * 0.052;

        /* Тень на столике */
        ctx.fillStyle = 'rgba(16,10,12,0.7)';
        ctx.beginPath();
        ctx.ellipse(cx, cy + 15 * s.sc, 22 * s.sc, 6 * s.sc, 0, 0, SS.TAU);
        ctx.fill();

        /* Стекло: цилиндр чуть сужается к низу */
        const cupW = 17 * s.sc;
        const cupH = 30 * s.sc;
        ctx.beginPath();
        ctx.moveTo(cx - cupW, cy - cupH * 0.5);
        ctx.lineTo(cx + cupW, cy - cupH * 0.5);
        ctx.lineTo(cx + cupW * 0.82, cy + cupH * 0.5);
        ctx.lineTo(cx - cupW * 0.82, cy + cupH * 0.5);
        ctx.closePath();
        ctx.fillStyle = 'rgba(96,70,58,0.75)';
        ctx.fill();

        /* Кофе: тёмная жидкость, не до края */
        ctx.beginPath();
        ctx.moveTo(cx - cupW * 0.90, cy - cupH * 0.18);
        ctx.lineTo(cx + cupW * 0.90, cy - cupH * 0.18);
        ctx.lineTo(cx + cupW * 0.82, cy + cupH * 0.48);
        ctx.lineTo(cx - cupW * 0.82, cy + cupH * 0.48);
        ctx.closePath();
        ctx.fillStyle = '#2a1710';
        ctx.fill();

        /* Блик на стекле и ободок */
        ctx.fillStyle = 'rgba(255,232,205,0.28)';
        ctx.fillRect(cx - cupW * 0.66, cy - cupH * 0.40, 3.4 * s.sc, cupH * 0.78);
        ctx.strokeStyle = 'rgba(255,232,205,0.34)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(cx, cy - cupH * 0.5, cupW, 4 * s.sc, 0, 0, SS.TAU);
        ctx.stroke();

        /* Ручка */
        ctx.strokeStyle = 'rgba(150,116,96,0.8)';
        ctx.lineWidth = 2.6 * s.sc;
        ctx.beginPath();
        ctx.arc(cx + cupW * 1.0, cy - cupH * 0.10, 6.5 * s.sc, -1.1, 1.1);
        ctx.stroke();

        /* Пар: три струйки, гнутся вбок от сквозняка */
        ctx.save();
        ctx.strokeStyle = 'rgba(255,240,230,0.14)';
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        for (let k = 0; k < 3; k++) {
            const px = cx + (k - 1) * 5 * s.sc;
            const phase = t * 0.9 + k * 1.9;
            ctx.beginPath();
            ctx.moveTo(px, cy - cupH * 0.55);
            ctx.quadraticCurveTo(
                px + Math.sin(phase) * 7 * s.sc,
                cy - cupH * 0.55 - 14 * s.sc,
                px + Math.sin(phase * 0.8 + 1) * 12 * s.sc,
                cy - cupH * 0.55 - 30 * s.sc
            );
            ctx.stroke();
        }
        ctx.restore();

        /* Подпись вагона на панели снизу: служебная мелочь */
        ctx.fillStyle = 'rgba(220,200,190,0.10)';
        ctx.font = Math.round(11 * s.sc) + 'px ui-monospace, monospace';
        ctx.fillText('ВАГОН 7 · МЕСТА 21—48', s.winX, h - h * 0.055);
        ctx.textAlign = 'right';
        ctx.fillText('НЕ ПРИСЛОНЯТЬСЯ', w - s.winX, h - h * 0.055);
        ctx.textAlign = 'left';

        SS.vignette(ctx, w, h, 0.90);
    },

    roundRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r);
        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
    }
});
