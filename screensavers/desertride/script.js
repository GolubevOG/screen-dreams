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
/* Desertride — велосипед едет по пустынной дороге на закате.
 *
 * Тот же жанр, что и «прогулка по городу»: один герой, один бесконечный
 * маршрут. Но вместо дождя и неона — жара, пыль и низкое солнце.
 *
 * Слои глубины: три гряды холмов разной скорости, столбы вдоль дороги,
 * сухие кусты у обоих краёв, сам велосипедист и, наконец, крупные камни
 * у самой камеры. Разница скоростей — единственное, что создаёт объём,
 * поэтому важнее параллакса здесь нет ничего.
 *
 * Солнце рисуется один раз в спрайт: диск с ореолом и лучами стоит
 * копейки, если не создавать градиент в каждом кадре.
 *
 * Слои: небо (градиент) → солнце (спрайт) → холмы → столбы → дорога →
 * кусты и камни → велосипедист → пыль → вигнетка.
 */

function hs(i, k) {
    const x = Math.sin(i * 91.7 + k * 241.3) * 38731.21;
    return x - Math.floor(x);
}

SS.start({
    title: 'Desertride',

    init(s) {
        s.rnd = SS.rng(0x0de5);
        s.speed = 168;
        s.dust = [];
        for (let i = 0; i < 46; i++) {
            s.dust.push({
                x: s.rnd(),
                y: s.rnd(),
                r: 1 + s.rnd() * 3.5,
                sp: 0.3 + s.rnd() * 0.9,
                a: 0.06 + s.rnd() * 0.14
            });
        }
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.hor = Math.round(h * 0.58);
        s.roadY = Math.round(h * 0.74);
        s.sc = h / 500;

        s.sky = s.ctx.createLinearGradient(0, 0, 0, s.hor + 10);
        s.sky.addColorStop(0, '#2a1a3a');
        s.sky.addColorStop(0.35, '#7b3b52');
        s.sky.addColorStop(0.62, '#c9634a');
        s.sky.addColorStop(0.85, '#ef9a55');
        s.sky.addColorStop(1, '#f6c27a');

        /* Спрайт солнца: диск + ореол + жёсткое свечение. Создаётся
         * один раз; в кадре только drawImage. */
        if (!s.sun) {
            const size = 420;
            const c = document.createElement('canvas');
            c.width = size;
            c.height = size;
            const g = c.getContext('2d');
            const cx = size / 2;
            const cy = size / 2;

            const halo = g.createRadialGradient(cx, cy, 8, cx, cy, size * 0.5);
            halo.addColorStop(0, 'rgba(255,226,160,0.95)');
            halo.addColorStop(0.16, 'rgba(255,190,110,0.55)');
            halo.addColorStop(0.42, 'rgba(255,150,90,0.18)');
            halo.addColorStop(1, 'rgba(255,140,80,0)');
            g.fillStyle = halo;
            g.fillRect(0, 0, size, size);

            g.fillStyle = '#fff2cc';
            g.beginPath();
            g.arc(cx, cy, 34, 0, SS.TAU);
            g.fill();

            /* Горизонтальные полосы через диск — как у пыльного заката */
            g.globalCompositeOperation = 'destination-out';
            for (let i = 0; i < 5; i++) {
                g.fillStyle = 'rgba(0,0,0,' + (0.20 + hs(i, 2) * 0.3).toFixed(2) + ')';
                g.fillRect(cx - 40, cy - 24 + i * 11, 80, 1.6 + hs(i, 3) * 2);
            }
            s.sun = c;
        }
    },

    /* Гряда холмов. depth 0 — дальняя, 2 — ближняя. */
    drawRidge(ctx, s, depth, t) {
        const par = 0.08 + depth * 0.10;
        const off = (t * s.speed * par) % 9000;
        const baseAmp = [22, 34, 48][depth];
        const step = [120, 170, 230][depth];
        const col = ['rgba(120,70,90,0.55)', 'rgba(88,48,68,0.85)', 'rgba(56,28,44,1)'][depth];
        const y0 = s.hor + depth * 6;

        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(-10, y0 + 200);
        const start = Math.floor(off / step);
        const pts = [];
        for (let x = -10, i = 0; x < s.w + step; x += step, i++) {
            const idx = start + i;
            const px = x - (off % step);
            const peak = y0 - baseAmp * (0.55 + hs(idx, depth + 1) * 0.9);
            ctx.quadraticCurveTo(px + step * 0.5, peak, px + step, y0 - baseAmp * hs(idx + 1, depth + 1) * 0.4);
            pts.push(px + step, y0 - baseAmp * hs(idx + 1, depth + 1) * 0.4);
        }
        ctx.lineTo(s.w + step, y0 + 200);
        ctx.closePath();
        ctx.fill();

        /* Тёплый контровой свет по гребню: солнце садится сзади, и верх
         * холмов должно подсвечивать. Без этого гряды выглядят плоскими
         * пятнами. */
        if (depth > 0) {
            ctx.strokeStyle = 'rgba(255,170,110,' + (0.10 + depth * 0.06).toFixed(2) + ')';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            for (let i = 0; i < pts.length; i += 2) {
                if (i === 0) ctx.moveTo(pts[i], pts[i + 1]);
                else ctx.lineTo(pts[i], pts[i + 1]);
            }
            ctx.stroke();
        }
    },

    drawRoad(ctx, s, t) {
        const { w, h } = s;
        const y = s.roadY;

        /* Полотно: тёмная полоса с тёплым верхом от солнца */
        const rgrad = ctx.createLinearGradient(0, y, 0, h);
        rgrad.addColorStop(0, '#5a3d34');
        rgrad.addColorStop(0.25, '#3c2824');
        rgrad.addColorStop(1, '#1a100f');
        ctx.fillStyle = rgrad;
        ctx.fillRect(0, y - 6 * s.sc, w, h - y + 6 * s.sc);

        /* Обочина светлее дороги — полоса песка */
        ctx.fillStyle = '#8a5f3e';
        ctx.fillRect(0, y - 9 * s.sc, w, 4 * s.sc);

        /* Осевая разметка: штрихи едут с камерой */
        const sp = 150;
        const off = (t * s.speed) % sp;
        ctx.fillStyle = 'rgba(250,225,180,0.55)';
        for (let x = -off; x < w + sp; x += sp) {
            ctx.fillRect(x, y + (h - y) * 0.42, 56, 3.4 * s.sc);
        }

        /* Песок на дороге: светлые размытые пятна, ползут к камере */
        ctx.save();
        for (let i = 0; i < 8; i++) {
            const px = ((hs(i, 5) * w * 1.5 - t * s.speed * 0.45) % (w * 1.5) + w * 1.5) % (w * 1.5);
            const py = y + 12 + hs(i, 6) * (h - y - 16);
            const rw = (30 + hs(i, 7) * 90) * s.sc;
            ctx.fillStyle = 'rgba(200,150,100,0.055)';
            ctx.save();
            ctx.translate(px, py);
            ctx.scale(1, 0.12);
            ctx.beginPath();
            ctx.arc(0, 0, rw, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();

        /* Солнечную дорожку на асфальте не рисуем: любые искусственные
         * пятна на песке выглядят наклейкой. Свет даёт сама дымка на
         * дороге и подсветка обочины. */
    },

    drawPoles(ctx, s, t) {
        const sp = 480;
        const off = (t * s.speed * 0.9) % sp;
        const count = Math.ceil(s.w / sp) + 2;
        const y = s.roadY - 4 * s.sc;
        const ph = 190 * s.sc;

        for (let n = -1; n < count; n++) {
            const x = n * sp - off + 120;
            /* Столб с перекладиной */
            ctx.fillStyle = '#2a1a17';
            ctx.fillRect(x, y - ph, 5 * s.sc, ph);
            ctx.fillRect(x - 22 * s.sc, y - ph + 14 * s.sc, 50 * s.sc, 4 * s.sc);
            ctx.fillRect(x - 14 * s.sc, y - ph + 34 * s.sc, 34 * s.sc, 3 * s.sc);

            /* Провода: провисают до следующего столба */
            ctx.strokeStyle = 'rgba(30,18,16,0.75)';
            ctx.lineWidth = 1.2;
            for (let k = 0; k < 2; k++) {
                const py = y - ph + 16 * s.sc + k * 20 * s.sc;
                ctx.beginPath();
                ctx.moveTo(x - 20 * s.sc + k * 6 * s.sc, py);
                ctx.quadraticCurveTo(x + sp * 0.5, py + 26 * s.sc, x + sp - 20 * s.sc + k * 6 * s.sc, py);
                ctx.stroke();
            }
        }
    },

    drawScrub(ctx, s, t) {
        const { w, h } = s;
        const y = s.roadY + (h - s.roadY) * 0.10;
        const sp = 210;
        const off = (t * s.speed * 1.25) % sp;
        const count = Math.ceil(w / sp) + 2;

        for (let n = -1; n < count; n++) {
            const i = Math.floor((t * s.speed * 1.25) / sp) + n;
            const x = n * sp - off + 30;
            const kind = hs(i, 11);
            const sc = s.sc * (0.75 + hs(i, 12) * 0.5);

            if (kind < 0.45) {
                /* Сухой куст: пучок кривых веток */
                ctx.strokeStyle = '#3a2a1c';
                ctx.lineWidth = 1.5 * sc;
                ctx.beginPath();
                for (let k = 0; k < 7; k++) {
                    const a = (hs(i, 20 + k) - 0.5) * 1.5;
                    const len = (10 + hs(i, 30 + k) * 16) * sc;
                    ctx.moveTo(x, y);
                    ctx.quadraticCurveTo(
                        x + Math.sin(a) * len * 0.5,
                        y - len * 0.6,
                        x + Math.sin(a) * len,
                        y - len
                    );
                }
                ctx.stroke();
            } else if (kind < 0.72) {
                /* Кактус: столбик с двумя отростками */
                const ch = (26 + hs(i, 13) * 22) * sc;
                ctx.fillStyle = '#2c3a26';
                ctx.fillRect(x - 3 * sc, y - ch, 6 * sc, ch);
                ctx.beginPath();
                ctx.arc(x, y - ch, 3 * sc, Math.PI, 0);
                ctx.fill();
                ctx.fillRect(x - 12 * sc, y - ch * 0.62, 4 * sc, ch * 0.30);
                ctx.fillRect(x - 12 * sc, y - ch * 0.62, 10 * sc, 3 * sc);
                ctx.fillRect(x + 8 * sc, y - ch * 0.75, 4 * sc, ch * 0.26);
                ctx.fillRect(x + 2 * sc, y - ch * 0.75, 10 * sc, 3 * sc);
            } else {
                /* Камень */
                const rw = (10 + hs(i, 14) * 16) * sc;
                ctx.fillStyle = '#4a3026';
                ctx.beginPath();
                ctx.ellipse(x, y, rw, rw * 0.55, 0, Math.PI, SS.TAU);
                ctx.fill();
                ctx.fillStyle = 'rgba(255,200,140,0.12)';
                ctx.beginPath();
                ctx.ellipse(x - rw * 0.2, y - rw * 0.22, rw * 0.5, rw * 0.3, 0, Math.PI, SS.TAU);
                ctx.fill();
            }
        }
    },

    /* Велосипедист: силуэт сбоку, вращающиеся колёса и ноги на педалях */
    drawRider(ctx, s, t) {
        const sc = s.sc;
        const y = s.roadY + (s.h - s.roadY) * 0.36;
        const x = s.w * 0.42;
        const wheelR = 26 * sc;
        const ang = t * 4.4;

        ctx.save();
        ctx.translate(x, y);

        /* Тень на песке */
        ctx.fillStyle = 'rgba(30,14,10,0.35)';
        ctx.beginPath();
        ctx.ellipse(0, wheelR * 0.92, wheelR * 2.5, wheelR * 0.26, 0, 0, SS.TAU);
        ctx.fill();

        /* Колёса: обод + спицы */
        const wx = [-wheelR * 1.35, wheelR * 1.35];
        for (let k = 0; k < 2; k++) {
            ctx.strokeStyle = '#1a1210';
            ctx.lineWidth = 3.4 * sc;
            ctx.beginPath();
            ctx.arc(wx[k], 0, wheelR, 0, SS.TAU);
            ctx.stroke();

            ctx.strokeStyle = 'rgba(210,180,150,0.28)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let i = 0; i < 5; i++) {
                const a = ang + k * 0.4 + (i / 5) * Math.PI;
                ctx.moveTo(wx[k] - Math.cos(a) * wheelR, -Math.sin(a) * wheelR);
                ctx.lineTo(wx[k] + Math.cos(a) * wheelR, Math.sin(a) * wheelR);
            }
            ctx.stroke();
        }

        /* Рама: два треугольника */
        ctx.strokeStyle = '#4a3a33';
        ctx.lineWidth = 3.4 * sc;
        ctx.beginPath();
        ctx.moveTo(wx[0], 0);
        ctx.lineTo(-4 * sc, -wheelR * 1.05);
        ctx.lineTo(wx[1], 0);
        ctx.moveTo(-4 * sc, -wheelR * 1.05);
        ctx.lineTo(-2 * sc, -wheelR * 0.12);
        ctx.lineTo(wx[0], 0);
        ctx.stroke();

        /* Руль и седло */
        ctx.beginPath();
        ctx.moveTo(wx[1], 0);
        ctx.lineTo(wx[1] - 4 * sc, -wheelR * 1.55);
        ctx.stroke();
        ctx.fillStyle = '#4a3a33';
        ctx.fillRect(wx[1] - 10 * sc, -wheelR * 1.62, 14 * sc, 3 * sc);
        ctx.fillRect(-12 * sc, -wheelR * 1.16, 13 * sc, 3 * sc);

        /* Ноги на педалях: две, в противофазе. Бедро сидит на седле,
         * колено уходит вперёд — колено обязано быть, иначе нога читается
         * как палка и весь силуэт кажется карликовым. */
        const crank = wheelR * 0.36;
        const hipY = -wheelR * 1.78;
        for (let k = 0; k < 2; k++) {
            const a = ang + k * Math.PI;
            const px = 1 * sc + Math.cos(a) * crank;
            const py = -wheelR * 0.16 + Math.sin(a) * crank;
            const hipX = -3 * sc + (k === 0 ? 3 : -4) * sc;
            const kneeX = hipX + 13 * sc + Math.cos(a + 0.9) * 4 * sc;
            const kneeY = (hipY + py) * 0.52;

            ctx.strokeStyle = k === 0 ? '#e8c2a2' : '#c39b7e';
            ctx.lineWidth = 6.4 * sc;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(hipX, hipY);
            ctx.lineTo(kneeX, kneeY);
            ctx.lineTo(px, py);
            ctx.stroke();

            /* Ботинок на педали */
            ctx.fillStyle = '#2b211d';
            ctx.beginPath();
            ctx.ellipse(px + 1.4 * sc, py + 1.2 * sc, 4.8 * sc, 2.8 * sc, 0, 0, SS.TAU);
            ctx.fill();
        }

        /* Корпус: от седла вверх и вперёд. Светлее дороги — иначе фигура
         * исчезает на фоне песка и остаются одни колёса. */
        ctx.save();
        ctx.translate(3 * sc, -wheelR * 2.20);
        ctx.rotate(0.55);
        /* Спина */
        ctx.fillStyle = '#e8c2a2';
        ctx.beginPath();
        ctx.ellipse(0, 0, 17 * sc, 10 * sc, 0, 0, SS.TAU);
        ctx.fill();
        /* Футболка поверх */
        ctx.fillStyle = '#e2492e';
        ctx.beginPath();
        ctx.ellipse(0, -1.4 * sc, 15.5 * sc, 9 * sc, 0, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        /* Руки к рулю: плечо сверху, локоть чуть ниже, кисть на грипсе */
        ctx.strokeStyle = '#e8c2a2';
        ctx.lineWidth = 5 * sc;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const shoulderX = 12 * sc;
        const shoulderY = -wheelR * 2.42;
        ctx.beginPath();
        ctx.moveTo(shoulderX, shoulderY);
        ctx.lineTo(24 * sc, -wheelR * 2.02);
        ctx.lineTo(wx[1] - 4 * sc, -wheelR * 1.60);
        ctx.stroke();

        /* Голова в шлеме */
        const hx = 26 * sc;
        const hy = -wheelR * 2.86;
        /* Шея */
        ctx.strokeStyle = '#e8c2a2';
        ctx.lineWidth = 4.4 * sc;
        ctx.beginPath();
        ctx.moveTo(20 * sc, -wheelR * 2.56);
        ctx.lineTo(hx - 2 * sc, hy + 6 * sc);
        ctx.stroke();

        ctx.fillStyle = '#c39b7e';
        ctx.beginPath();
        ctx.arc(hx, hy, 8.4 * sc, 0, SS.TAU);
        ctx.fill();
        /* Шлем */
        ctx.fillStyle = '#d8552e';
        ctx.beginPath();
        ctx.arc(hx, hy - 1 * sc, 8.4 * sc, Math.PI * 1.05, Math.PI * 1.98);
        ctx.fill();
        ctx.fillRect(hx - 9 * sc, hy - 1.4 * sc, 19 * sc, 2.6 * sc);

        ctx.restore();
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
            this.layout(s);
        }

        /* Небо */
        ctx.fillStyle = s.sky;
        ctx.fillRect(0, 0, w, s.hor + 200);

        /* Солнце садится медленно: за минуту смещается чуть-чуть */
        const sunX = w * 0.66;
        const sunY = s.hor - 46 * s.sc + Math.sin(t * 0.05) * 6;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.9;
        ctx.drawImage(s.sun, sunX - 210, sunY - 210, 420, 420);
        ctx.restore();

        /* Птицы в небе — три галочки, медленно едут */
        ctx.strokeStyle = 'rgba(60,32,36,0.55)';
        ctx.lineWidth = 1.4;
        const birdOff = (t * 14) % (w + 200);
        for (let i = 0; i < 3; i++) {
            const bx = ((birdOff + i * 64) % (w + 200)) - 100;
            const by = h * (0.10 + i * 0.045) + Math.sin(t * 0.8 + i) * 4;
            const flap = Math.sin(t * 5 + i * 1.4) * 3;
            ctx.beginPath();
            ctx.moveTo(bx - 7, by);
            ctx.quadraticCurveTo(bx - 3, by - 4 - flap, bx, by);
            ctx.quadraticCurveTo(bx + 3, by - 4 - flap, bx + 7, by);
            ctx.stroke();
        }

        /* Холмы: дальние → ближние */
        this.drawRidge(ctx, s, 2, t);
        this.drawRidge(ctx, s, 1, t);
        this.drawRidge(ctx, s, 0, t);

        /* Дорога и обочины */
        this.drawRoad(ctx, s, t);
        this.drawPoles(ctx, s, t);
        this.drawScrub(ctx, s, t);

        /* Велосипедист */
        this.drawRider(ctx, s, t);

        /* Пыль из-под колёс: мелкие светлые точки за колесом */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const px = (d.x * w - t * s.speed * d.sp * 0.55) % w;
            const dx = px < 0 ? px + w : px;
            const py = s.roadY + d.y * (h - s.roadY) - Math.sin(t * d.sp * 2 + i) * 6;
            ctx.fillStyle = 'rgba(240,200,150,' + d.a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(dx, py, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Тёплая дымка поверх нижней части — воздух горячий */
        const haze = ctx.createLinearGradient(0, s.hor - 40 * s.sc, 0, h);
        haze.addColorStop(0, 'rgba(255,170,110,0)');
        haze.addColorStop(0.45, 'rgba(255,150,90,0.07)');
        haze.addColorStop(1, 'rgba(120,60,40,0.10)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, s.hor - 40 * s.sc, w, h);

        SS.vignette(ctx, w, h, 0.88);
    }
});
