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
/* Deep Field — сверхглубокое поле галактик.
 *
 * Сцена — это оптическая толща вселенной: сотни галактик разного размера,
 * наклона и цвета. Каждая галактика — сплющенный эллипс с ярким ядром,
 * у крупных есть спиральные рукава из мелких точек и пылевая полоса.
 * Параллакс в три слоя: дальние галактики мелкие, тусклые и почти
 * не двигаются; ближние крупнее, светлее и смещаются быстрее.
 *
 * Слои (сзади вперёд):
 *   1. фон — глубокий градиент с фиолетовым и синим уходом
 *   2. дальние галактики (мелкие точки-эллипсы)
 *   3. средний слой — эллипсы с ядрами
 *   4. ближние крупные галактики с рукавами
 *   5. звёзды переднего плана с дифракционными лучиками
 *   6. виньетка
 */
SS.start({
    title: 'Deep Field',

    init(s) {
        s.rng = SS.rng(112358);

        s.low = document.createElement('canvas');
        s.low.width = Math.max(2, Math.round(s.w / 2));
        s.low.height = Math.max(2, Math.round(s.h / 2));
        s.lowCtx = s.low.getContext('2d');

        // Слои глубины. depth 0 — далеко, 1 — близко.
        // Основная масса — далёкие эллипсы; спирали только у крупных.
        s.galaxies = [];
        const layers = [
            { count: 900, depth: 0.16, rMin: 1.4, rMax: 4.5, armChance: 0 },
            { count: 340, depth: 0.42, rMin: 3.0, rMax: 10, armChance: 0.06 },
            { count: 90,  depth: 0.70, rMin: 7,   rMax: 22, armChance: 0.45 },
            { count: 18,  depth: 1.00, rMin: 18,  rMax: 46, armChance: 0.85 }
        ];

        for (let l = 0; l < layers.length; l++) {
            const L = layers[l];
            for (let i = 0; i < L.count; i++) {
                const r = L.rMin + Math.pow(s.rng(), 1.8) * (L.rMax - L.rMin);
                s.galaxies.push({
                    x: s.rng() * s.w,
                    y: s.rng() * s.h,
                    r: r,
                    depth: L.depth,
                    rot: s.rng() * SS.TAU,
                    squash: 0.30 + s.rng() * 0.60,      // сплющенность диска
                    arm: s.rng() < L.armChance ? 1 : 0,
                    arms: 2 + Math.floor(s.rng() * 2),
                    // Цвет: голубоватые, жёлтые, розовые — узкий диапазон
                    hue: 200 + s.rng() * 150,
                    sat: 30 + s.rng() * 45,
                    lit: 62 + s.rng() * 22,
                    phase: s.rng() * SS.TAU,
                    // Мало галактик с выраженной пылевой полосой
                    dusty: s.rng() > 0.78,
                    tilt: (s.rng() - 0.5) * 0.5
                });
            }
        }
        // Сортируем по глубине: дальние раньше, ближние сверху
        s.galaxies.sort((a, b) => a.depth - b.depth);

        // Звёзды переднего плана — с дифракционными лучами
        s.stars = [];
        for (let i = 0; i < 26; i++) {
            s.stars.push({
                x: s.rng() * s.w,
                y: s.rng() * s.h,
                r: 1.0 + s.rng() * 2.4,
                phase: s.rng() * SS.TAU,
                sp: 0.3 + s.rng() * 1.2,
                hue: 30 + s.rng() * 190
            });
        }

        // Пыль — мелкие точки между галактиками
        s.dust = [];
        for (let i = 0; i < 1200; i++) {
            s.dust.push({
                x: s.rng() * s.w,
                y: s.rng() * s.h,
                r: 0.2 + s.rng() * 0.9,
                depth: 0.1 + s.rng() * 0.9,
                phase: s.rng() * SS.TAU,
                sp: 0.2 + s.rng() * 1.0,
                hue: 200 + s.rng() * 130
            });
        }

        // Зерно: шумовая плитка поверх кадра. Убирает «пластиковую»
        // заливку и добавляет микровариации тона в тёмных участках.
        s.grain = document.createElement('canvas');
        s.grain.width = 256;
        s.grain.height = 144;
        const gctx = s.grain.getContext('2d');
        const img = gctx.createImageData(256, 144);
        for (let i = 0; i < img.data.length; i += 4) {
            const v = 40 + Math.floor(s.rng() * 90);
            const ch = s.rng();
            img.data[i] = v * (0.85 + ch * 0.3);
            img.data[i + 1] = v * (0.85 + (1 - ch) * 0.3);
            img.data[i + 2] = v;
            img.data[i + 3] = 255;
        }
        gctx.putImageData(img, 0, 0);
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const breathe = 0.5 + 0.5 * Math.sin(t * 0.18);
        const zoom = 1 + 0.04 * Math.sin(t * 0.15);

        ctx.save();
        ctx.translate(w * 0.5, h * 0.5);
        ctx.scale(zoom, zoom);
        ctx.translate(-w * 0.5, -h * 0.5);

        this.drawSpace(s, breathe);
        this.drawDust(s, t, breathe);
        this.buildBloom(s, t, breathe);
        this.drawGalaxies(s, t, breathe);
        this.compositeBloom(s);
        this.drawStars(s, t);

        // Зерно поверх всего — снимает полосы на градиентах
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.030 + breathe * 0.014;
        ctx.drawImage(s.grain, 0, 0, w, h);
        ctx.restore();

        ctx.restore();
        SS.vignette(ctx, w, h, 0.88);
    },

    /** Блум: только крупные галактики, мягкий свет которых «протекает» в кадр.
     *  Рисуется на половинном разрешении и растягивается с blur. */
    buildBloom(s, t, breathe) {
        const { lowCtx } = s;
        const sc = s.low.width / s.w;
        lowCtx.setTransform(1, 0, 0, 1, 0, 0);
        lowCtx.clearRect(0, 0, s.low.width, s.low.height);
        lowCtx.save();
        lowCtx.scale(sc, sc);
        lowCtx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.galaxies.length; i++) {
            const g = s.galaxies[i];
            if (g.r < 4) continue;
            const par = g.depth;
            const x = g.x + Math.sin(t * 0.06 + g.phase) * s.w * 0.020 * par;
            const y = g.y + Math.cos(t * 0.045 + g.phase * 1.3) * s.h * 0.014 * par;
            const rr = g.r * 1.55;
            lowCtx.save();
            lowCtx.translate(x, y);
            lowCtx.rotate(g.rot + g.tilt * 0.1);
            lowCtx.scale(1, Math.max(0.35, g.squash));
            // Плоская заливка вместо градиента: blur всё равно всё размажет
            lowCtx.fillStyle = SS.hsl(g.hue, g.sat, g.lit - 8, 0.10 * (0.6 + breathe * 0.6));
            lowCtx.beginPath();
            lowCtx.ellipse(0, 0, rr, rr, 0, 0, SS.TAU);
            lowCtx.fill();
            lowCtx.restore();
        }
        lowCtx.restore();
    },

    compositeBloom(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(14 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(4 * s.quality) + 'px)';
        ctx.globalAlpha = 0.32;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawSpace(s, breathe) {
        const { ctx, w, h } = s;
        const bg = ctx.createLinearGradient(0, 0, w, h);
        bg.addColorStop(0, '#05060e');
        bg.addColorStop(0.28, '#080a18');
        bg.addColorStop(0.52, '#0a0b16');
        bg.addColorStop(0.76, '#070711');
        bg.addColorStop(1, '#02030a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Крупные цветовые зоны — «ткань» вселенной
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.28, h * 0.32, Math.max(w, h) * 0.42, 'rgba(48,40,110,0.55)', 0.13 + breathe * 0.05);
        SS.glow(ctx, w * 0.74, h * 0.62, Math.max(w, h) * 0.40, 'rgba(96,44,84,0.55)', 0.11 + breathe * 0.04);
        SS.glow(ctx, w * 0.52, h * 0.86, Math.max(w, h) * 0.34, 'rgba(30,64,110,0.55)', 0.09 + breathe * 0.03);
        ctx.restore();
    },

    drawDust(s, t, breathe) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const tw = 0.35 + 0.65 * Math.sin(t * d.sp + d.phase);
            const a = tw * 0.42 * d.depth;
            if (a < 0.02) continue;
            ctx.fillStyle = SS.hsl(d.hue, 55, 78, a);
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r * d.depth, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Галактика рисуется один раз в спрайт и дальше только копируется.
     *
     * В кадре 1348 галактик, у каждой радиальный градиент диска, второй —
     * ядро, а у крупных ещё десятки кружков рукавов. Это около 3000
     * градиентов на кадр и 27 fps при копеечном JS-времени: платит растр.
     *
     * Спрайт кэшируется по квантованному цвету: hue через 8 градусов,
     * насыщенность и светлота в три ступени, плюс рукава и пыль. Разброс
     * в полтона на глаз не виден, а комбинаций вместо 1348 остаётся ~60.
     */
    galaxySprite(s, g, key) {
        if (!s.sprites) s.sprites = {};
        if (s.sprites[key]) return s.sprites[key];
        const R = 64;
        const cv = document.createElement('canvas');
        cv.width = R * 2;
        cv.height = R * 2;
        const g2 = cv.getContext('2d');
        g2.translate(R, R);
        /* В спрайте радиус диска — R, чтобы потом масштабировать как угодно */
        const r = R;

        const disk = g2.createRadialGradient(0, 0, 0, 0, 0, r);
        disk.addColorStop(0, SS.hsl(g.hue, g.sat * 0.6, 88, 0.72));
        disk.addColorStop(0.14, SS.hsl(g.hue, g.sat, g.lit + 14, 0.50));
        disk.addColorStop(0.44, SS.hsl(g.hue, g.sat, g.lit - 2, 0.26));
        disk.addColorStop(0.78, SS.hsl(g.hue, g.sat, g.lit - 12, 0.10));
        disk.addColorStop(1, SS.hsl(g.hue, g.sat, g.lit - 20, 0));
        g2.fillStyle = disk;
        g2.beginPath();
        g2.arc(0, 0, r, 0, SS.TAU);
        g2.fill();

        if (g.arm) {
            const arms = g.arms;
            const steps = 30;
            for (let a = 0; a < arms; a++) {
                const a0 = (a / arms) * SS.TAU + g.phase * 0.35;
                for (let k = 0; k < steps; k++) {
                    const u = k / steps;
                    const rr = r * (0.18 + u * 0.94);
                    const ang = a0 + Math.log(1 + u * 3.2) * 1.55;
                    const px = Math.cos(ang) * rr;
                    const py = Math.sin(ang) * rr;
                    const fade = Math.pow(1 - u, 0.8);
                    const alpha = 0.115 * fade;
                    if (alpha < 0.012) continue;
                    const dotR = r * (0.16 - u * 0.09) + 0.4;
                    g2.fillStyle = SS.hsl(g.hue + 12, g.sat + 14, g.lit + 16, alpha);
                    g2.beginPath();
                    g2.arc(px, py, dotR, 0, SS.TAU);
                    g2.fill();
                }
            }
        }

        if (g.dusty) {
            g2.save();
            g2.rotate(0.22);
            const dustG = g2.createLinearGradient(-r, 0, r, 0);
            dustG.addColorStop(0, 'rgba(3,3,9,0)');
            dustG.addColorStop(0.5, 'rgba(3,3,9,0.46)');
            dustG.addColorStop(1, 'rgba(3,3,9,0)');
            g2.fillStyle = dustG;
            g2.beginPath();
            g2.ellipse(0, 0, r * 0.86, r * 0.115, 0, 0, SS.TAU);
            g2.fill();
            g2.restore();
        }

        const core = g2.createRadialGradient(0, 0, 0, 0, 0, r * 0.34);
        core.addColorStop(0, SS.hsl(g.hue + 16, g.sat * 0.4, 96, 0.95));
        core.addColorStop(0.40, SS.hsl(g.hue, g.sat * 0.8, g.lit + 22, 0.52));
        core.addColorStop(1, SS.hsl(g.hue, g.sat, g.lit, 0));
        g2.fillStyle = core;
        g2.beginPath();
        g2.arc(0, 0, r * 0.34, 0, SS.TAU);
        g2.fill();

        s.sprites[key] = cv;
        return cv;
    },

    /** Одна галактика: спрайт диска и ядер, поворот и сжатие — трансформом. */
    drawGalaxies(s, t, breathe) {
        const { ctx, w } = s;
        const env = 0.6 + breathe * 0.5;

        for (let i = 0; i < s.galaxies.length; i++) {
            const g = s.galaxies[i];
            // Параллакс: ближние слои сдвигаются сильнее
            const par = g.depth;
            const x = g.x + Math.sin(t * 0.06 + g.phase) * w * 0.020 * par;
            const y = g.y + Math.cos(t * 0.045 + g.phase * 1.3) * s.h * 0.014 * par;

            const r = g.r;
            const pulse = 0.92 + 0.08 * Math.sin(t * 0.5 + g.phase);

            /* Рукава и пыль на мелких галактиках всё равно не читаются —
             * в спрайт они попадают только у крупных. */
            const hasArm = g.arm && r > 9 ? 1 : 0;
            const hasDust = g.dusty && r > 5 ? 1 : 0;
            const key =
                Math.round(g.hue / 8) +
                '_' + Math.round(g.sat / 15) +
                '_' + Math.round(g.lit / 8) +
                '_' + hasArm + (hasArm ? g.arms : 0) +
                '_' + hasDust;
            const sprite = this.galaxySprite(s, { ...g, arm: hasArm, dusty: hasDust }, key);
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(g.rot + g.tilt * 0.1);
            ctx.scale(1, g.squash);
            ctx.globalAlpha = Math.min(1, env * (0.85 + pulse * 0.15));
            ctx.drawImage(sprite, -r, -r, r * 2, r * 2);
            ctx.restore();

            // Свечение вокруг ядра у крупных галактик
            if (r > 9) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                SS.glow(ctx, x, y, r * 1.7, SS.hsl(g.hue, g.sat, 72, 0.5), 0.13 * pulse * env);
                ctx.restore();
            }
        }
    },

    drawStars(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.55 + 0.45 * Math.sin(t * st.sp + st.phase);
            if (tw < 0.1) continue;
            const len = st.r * 6 * tw;
            // Дифракционные лучи — тонкий крест
            const g = ctx.createLinearGradient(st.x - len, st.y, st.x + len, st.y);
            g.addColorStop(0, 'rgba(255,255,255,0)');
            g.addColorStop(0.5, SS.hsl(st.hue, 30, 92, 0.55 * tw));
            g.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = g;
            ctx.fillRect(st.x - len, st.y - 0.7, len * 2, 1.4);
            const g2 = ctx.createLinearGradient(st.x, st.y - len, st.x, st.y + len);
            g2.addColorStop(0, 'rgba(255,255,255,0)');
            g2.addColorStop(0.5, SS.hsl(st.hue, 30, 92, 0.45 * tw));
            g2.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = g2;
            ctx.fillRect(st.x - 0.6, st.y - len, 1.2, len * 2);

            ctx.fillStyle = SS.hsl(st.hue, 24, 96, tw);
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
