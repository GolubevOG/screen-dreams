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
/* Donut — вращающийся ASCII-тор.
 *
 * Держим идею «бублика из символов», но вместо плоской заливки делаем
 * неоновую трубку в тёмной лаборатории: объёмный тор, вокруг него
 * ореол, снизу — отражение на глянцевом полу.
 *
 * Как строится объём. Тор задан параметрически: угол theta идёт по
 * большому кольцу, phi — по малой окружности трубки. Точку
 * поворачиваем двумя углами (A — вокруг X, B — вокруг Y), получаем
 * координаты в камере. Перспектива — деление на глубину: чем дальше
 * точка, тем ближе она к центру. Символ выбирается по освещённости:
 * нормаль поверхности умножаем на направление света. Такой Z-буфер
 * на символах даёт настоящий самоперекрывающийся тор, а не проекцию
 * контура.
 *
 * Плотность сетки привязана к размеру экрана: на 1280×720 это ~9000
 * сэмплов, из них на экран попадает ~3000 символов — предел по
 * стоимости рисования. Крупные символы рисуются по одному прямо
 * в canvas, без промежуточного буфера.
 */
SS.start({
    title: 'Donut',

    init(s) {
        s.random = SS.rng(7734);
        s._w = 0;
        s._h = 0;
        s.A = 0.60;
        s.B = 0.34;
        s.spin = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.cell) return;
        s._w = w;
        s._h = h;

        /* Размер символа: тор должен занимать ~55% высоты экрана,
         * иначе на большом мониторе он теряется в пустоте. */
        /* Крупнее символы — меньше глифов в кадре. fillText в software-растре
         * дороже всего остального: 2400 ячеек текста давали 26 fps. */
        const fontSize = Math.max(11, Math.round(h * 0.029));
        s.fontSize = fontSize;
        s.charW = fontSize * 0.60;
        s.cols = Math.max(32, Math.floor(w / s.charW));
        s.rows = Math.max(20, Math.floor(h / fontSize));
        s.zbuf = new Float32Array(s.cols * s.rows);
        s.chars = new Uint8Array(s.cols * s.rows);
        s.lums = new Float32Array(s.cols * s.rows);

        /* Плотность сетки: 114 колец × 70 трубок ≈ 8000 сэмплов.
         * Меньше — дыры между символами, больше — не влезаем в бюджет. */
        s.thetaStep = 0.055;
        s.phiStep = 0.090;

        /* Символы по яркости — от тени к свету */
        s.ramp = '.,-:;~=+*ox#%@';
        /* Цвет по глубине символа: холодная тень, тёплый блик */
        s.hue = 186;
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);

        this.drawBackdrop(s, t);

        /* Кольцо вращается вокруг СВОЕЙ оси — силуэт при этом не меняется,
         * а блики текут по трубке. Наклон к камере держим в узком
         * коридоре: при полном обороте по второй оси тор встаёт торцом,
         * дырка пропадает и «бублик» перестаёт читаться. */
        s.spin += 0.55 * s.dt;
        s.A = 0.42 + 0.07 * Math.sin(t * 0.21);
        s.B = 0.20 + 0.09 * Math.sin(t * 0.17 + 1.3);

        this.drawDonut(s, t);
        this.drawFloor(s);

        SS.vignette(ctx, w, h, 0.86);
    },

    /* Фон: тёмная комната с неоновым свечением из центра.
     * Плоская заливка здесь была бы смертью сцены: тор висит в воздухе
     * и без опоры теряет масштаб. */
    drawBackdrop(s, t) {
        const { ctx, w, h } = s;

        const bg = ctx.createRadialGradient(
            w * 0.5, h * 0.48, 0,
            w * 0.5, h * 0.52, Math.max(w, h) * 0.85
        );
        bg.addColorStop(0, 'hsl(200, 40%, 9%)');
        bg.addColorStop(0.45, 'hsl(210, 38%, 5%)');
        bg.addColorStop(1, 'hsl(230, 30%, 2%)');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Ореол тора — он же освещает «комнату» */
        const pulse = 0.5 + 0.5 * Math.sin(t * 0.9);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.47, Math.min(w, h) * 0.62, 'rgba(40,200,255,0.9)', 0.085 + pulse * 0.03);
        SS.glow(ctx, w * 0.5, h * 0.47, Math.min(w, h) * 0.27, 'rgba(120,255,230,0.9)', 0.06 + pulse * 0.03);
        ctx.restore();

        /* Сетка перспективного пола: линии сходятся к точке схода.
         * Это тот единственный слой, который превращает «чёрный экран
         * с тором» в сцену с пространством. */
        const horizon = h * 0.70;
        ctx.save();
        ctx.globalAlpha = 0.20;
        ctx.strokeStyle = 'hsl(190, 70%, 55%)';
        ctx.lineWidth = 1;

        /* Поперечные линии: уходят вглубь с ускорением */
        const flow = (t * 0.35) % 1;
        for (let i = 0; i < 12; i++) {
            const k = ((i + flow) / 12);
            /* Нелинейно: редкие далёкие, частые близкие */
            const y = horizon + (h - horizon) * k * k;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        }

        /* Продольные линии, сходящиеся к центру горизонта */
        for (let i = -10; i <= 10; i++) {
            ctx.beginPath();
            ctx.moveTo(w * 0.5 + i * w * 0.045, horizon);
            ctx.lineTo(w * 0.5 + i * w * 0.32, h);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Кэш глифов: символ × ступень яркости.
     *
     * fillText в software-растре — самая дорогая операция кадра: 2000 вызовов
     * давали 22-26 fps независимо от остальной сцены. Каждый символ нужного
     * цвета рисуется один раз в маленький спрайт, дальше идёт drawImage.
     * Палитра квантуется по яркости: 17 символов × 8 ступеней ≈ 136 спрайтов.
     */
    glyphSprite(s, ch, light, sat, alpha) {
        const hu = Math.round((s.hue + (light - 34) / 52 * 34) / 6) * 6;
        const li = Math.round(light / 6) * 6;
        const sa = Math.round(sat / 8) * 8;
        const al = Math.round(alpha * 8) / 8;
        const key = ch + '|' + hu + '|' + li + '|' + sa + '|' + al;
        if (!s.glyphs) s.glyphs = {};
        if (s.glyphs[key]) return s.glyphs[key];

        const pad = Math.ceil(s.fontSize * 0.35);
        const cw = Math.ceil(s.charW) + pad * 2;
        const chh = s.fontSize + pad * 2;
        const cv = document.createElement('canvas');
        cv.width = cw;
        cv.height = chh;
        const g = cv.getContext('2d');
        g.font = s.fontSize + 'px ui-monospace, "Cascadia Mono", monospace';
        g.textBaseline = 'top';
        g.textAlign = 'left';
        g.fillStyle = SS.hsl(hu, sa, li, al);
        g.fillText(ch, pad, pad);
        s.glyphs[key] = { cv, pad };
        return s.glyphs[key];
    },

    drawDonut(s, t) {
        const { ctx, w, h } = s;
        const cols = s.cols;
        const rows = s.rows;
        const zbuf = s.zbuf;
        const chars = s.chars;
        const lums = s.lums;

        zbuf.fill(0);

        const cosA = Math.cos(s.A);
        const sinA = Math.sin(s.A);
        const cosB = Math.cos(s.B);
        const sinB = Math.sin(s.B);

        /* Масштаб проекции в пикселях: тор диаметром ~0.62 высоты экрана */
        const kp = h * 1.70;
        const cx0 = w * 0.5;
        const cy0 = h * 0.47;
        const invCharW = 1 / s.charW;
        const invFont = 1 / s.fontSize;
        /* Радиус большого кольца и трубки в единицах модели */
        const R1 = 1.0;
        const R2 = 0.40;

        /* Свет слева-сверху-спереди: блик должен читаться на кромке трубки */
        const lx = -0.42;
        const ly = -0.62;
        const lz = -0.66;

        const rampLen = s.ramp.length;

        let theta = 0;
        for (let ti = 0; theta < SS.TAU; ti++) {
            theta = ti * s.thetaStep;
            const cosT = Math.cos(theta);
            const sinT = Math.sin(theta);

            /* Окружность трубки в системе тора */
            const cx = R1 + R2 * cosT;
            const cy = R2 * sinT;

            for (let pi = 0; pi < SS.TAU / s.phiStep; pi++) {
                const phi = pi * s.phiStep;
                const cosP = Math.cos(phi);
                const sinP = Math.sin(phi);

                /* Точка на торе в пространстве модели */
                const px = cx * cosP;
                const py = cx * sinP;
                const pz = cy;

                /* Поворот вокруг X (угол A) */
                const y1 = py * cosA - pz * sinA;
                const z1 = py * sinA + pz * cosA;
                /* Поворот вокруг Y (угол B) */
                const x2 = px * cosB + z1 * sinB;
                const z2 = -px * sinB + z1 * cosB;

                /* Камера отодвинута на 5 — иначе перспектива сходит с ума */
                const depth = z2 + 5.2;
                const ooz = 1 / depth;

                const sx = cx0 + kp * ooz * x2;
                const sy = cy0 - kp * ooz * y1;

                const xi = Math.round(sx * invCharW);
                const yi = Math.round(sy * invFont);
                if (xi < 0 || xi >= cols || yi < 0 || yi >= rows) continue;

                const idx = yi * cols + xi;
                if (ooz <= zbuf[idx]) continue;

                /* Нормаль поверхности: для тора это направление от оси
                 * трубки к точке, повёрнутое теми же углами. */
                const nx = cosT * cosP;
                const ny = cosT * sinP;
                const nz = sinT;

                const ny1 = ny * cosA - nz * sinA;
                const nz1 = ny * sinA + nz * cosA;
                const nx2 = nx * cosB + nz1 * sinB;
                const nz2 = -nx * sinB + nz1 * cosB;

                /* Ламберт: скалярное произведение нормали и света */
                let lum = nx2 * lx + ny1 * ly + nz2 * lz;
                lum = SS.clamp(lum * 1.35 + 0.32, 0, 1);

                /* Френель по краям трубки — узкая светлая кромка */
                const rim = Math.pow(1 - Math.abs(nz2), 3) * 0.5;

                /* Атмосферная перспектива: дальняя стенка тóра глуше,
                 * ближняя ярче. Без этого дырка сливается с телом —
                 * и «бублик» превращается в бесформенное облако. */
                const fog = SS.clamp((depth - 3.9) / 3.0, 0, 1);
                const dim = 1 - fog * 0.55;
                lum *= dim;

                /* Бегущая полоса по трубке: тор вращается вокруг своей
                 * оси, а поскольку форма симметрична, вращение видно
                 * только по такому «ползущему» блику. */
                const band = 0.5 + 0.5 * Math.sin(theta * 2 + phi * 2 - s.spin * 2.4);
                const rimF = rim * dim * (0.5 + band * 0.8);
                lum = SS.clamp(lum + band * 0.14, 0, 1);

                zbuf[idx] = ooz;
                const ci = 1 + Math.round((lum + rimF) * (rampLen - 1));
                chars[idx] = ci > rampLen - 1 ? rampLen - 1 : ci;
                lums[idx] = (lum + rimF) * (1 - fog * 0.45);
            }
        }

        /* --- Вывод буфера --- */
        ctx.save();
        ctx.font = s.fontSize + 'px ui-monospace, "Cascadia Mono", monospace';
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';

        /* Свечение всей фигуры под символами: аддитивный ореол.
         * Обходим только занятые ячейки — это дешевле полного экрана. */
        ctx.globalCompositeOperation = 'lighter';

        /* Раньше каждый глиф рисовался дважды: тусклый ореол и тело. В
         * software-растре fillText стоит дорого, и 3000 вызовов давали 12 fps.
         * Свечение даёт сам цвет в режиме lighter плюс подложка ниже. */
        let drawn = 0;
        for (let y = 0; y < rows; y++) {
            const rowOff = y * cols;
            const py = y * s.fontSize;
            for (let x = 0; x < cols; x++) {
                const ci = chars[rowOff + x];
                if (!ci) continue;
                drawn++;
                const lu = lums[rowOff + x];
                const ch = s.ramp[Math.min(rampLen - 1, ci - 1)];
                const hue = s.hue + lu * 34;
                const sat = 82 - lu * 16;
                const light = 34 + lu * 52;
                const gl = this.glyphSprite(s, ch, light, sat, 0.55 + lu * 0.45);
                ctx.drawImage(gl.cv, x * s.charW - gl.pad, py - gl.pad);
            }
        }
        ctx.restore();
        s.drawn = drawn;
    },

    /* Отражение тора на полу: вертикальное зеркало с затуханием.
     * Дешёвый трюк, который сильно добавляет глубины. */
    drawFloor(s) {
        const { ctx, w, h } = s;
        const horizon = h * 0.70;

        const g = ctx.createLinearGradient(0, horizon, 0, h);
        g.addColorStop(0, 'rgba(20,180,210,0.055)');
        g.addColorStop(0.35, 'rgba(20,150,190,0.028)');
        g.addColorStop(1, 'rgba(20,120,160,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, horizon, w, h - horizon);
    }
});
