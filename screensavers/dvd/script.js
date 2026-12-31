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
/* DVD — логотип, который скачет по экрану.
 *
 * Прежняя версия была прямоугольником на чёрном фоне. Идея сохранена
 * дословно: логотип летит по прямой, отражается от краёв, при каждом
 * ударе меняет цвет, а попадание в угол — событие. Но теперь у него
 * есть сцена: домашний кинозал. Тёмная стена, полотно экрана с
 * тканью и пылью, косой луч проектора из глубины зала, в луче
 * медленно клубится пыль.
 *
 * Физика простая и честная — упругое отражение. Важно, что позиция
 * считается в пикселях через dt, а не «+2.6 за кадр»: на 144 Гц
 * логотип не должен лететь в два раза быстрее.
 *
 * Удар виден: от точки касания по полотну расходится волна света,
 * а сам логотип на четверть секунды вспыхивает. Угол — три волны и
 * фонтан искр.
 */
SS.start({
    title: 'DVD',

    init(s) {
        s.random = SS.rng(1997);
        s._w = 0;
        s._h = 0;

        /* Цвета переходов: не радуга, а сдержанный набор из четырёх
         * оттенков в одной температурной семье. */
        s.tones = [
            { h: 190, s: 88, l: 58 },   // циан
            { h: 44, s: 92, l: 62 },    // янтарь
            { h: 340, s: 82, l: 62 },   // роза
            { h: 268, s: 70, l: 64 }    // фиолет
        ];
        s.tone = 0;
        s.corners = 0;

        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.screen) return;
        s._w = w;
        s._h = h;

        /* Полотно экрана: рамка с полями. Внутри неё и летает логотип —
         * так у сцены есть граница, а у прыжка — смысл. */
        const padX = w * 0.10;
        const padY = h * 0.12;
        s.screen = {
            x: padX,
            y: padY,
            w: w - padX * 2,
            h: h * 0.72
        };

        /* Размер логотипа — доля полотна, а не константа в пикселях */
        s.lw = Math.round(s.screen.w * 0.24);
        s.lh = Math.round(s.lw * 0.545);

        if (s.x === undefined) {
            /* Старт ближе к правому верхнему углу: к четвёртой секунде
             * логотип уже отметится о края, и полотно не будет пустым. */
            s.x = s.screen.x + s.screen.w * 0.62;
            s.y = s.screen.y + s.screen.h * 0.30;
            /* Скорость в долях полотна за секунду */
            s.vx = s.screen.w * 0.175;
            s.vy = s.screen.h * 0.115;
        }

        /* Волны от ударов и искры */
        s.waves = [];
        s.marks = [];
        s.sparks = [];
        /* Пыль в луче */
        s.dust = [];
        for (let i = 0; i < 70; i++) {
            s.dust.push({
                x: s.random(),
                y: s.random(),
                z: 0.25 + s.random() * 1.0,
                ph: s.random() * SS.TAU,
                sp: 0.012 + s.random() * 0.045
            });
        }
        s.flash = 0;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        this.drawHall(s, t);
        this.updateLogo(s, dt);
        this.drawScreen(s, t);
        /* Портьеры поверх полотна: они обрамляют экран и закрывают
         * его кромки — так кадр получает раму. */
        this.drawCurtains(s, t);
        this.drawWaves(s, dt);
        this.drawLogo(s, t);
        this.drawSparks(s, dt);
        this.drawDust(s, t);
        SS.vignette(ctx, w, h, 0.78);
    },

    /* ---------------------------------------------------------------- */
    /* Зал                                                               */
    /* ---------------------------------------------------------------- */

    drawHall(s, t) {
        const { ctx, w, h } = s;

        /* Стена зала: почти чёрная, но с тёплым градиентом от экрана.
         * Свет от полотна реально заливает комнату — это то, что
         * отличает «сцену» от «прямоугольника на чёрном». */
        const wall = ctx.createRadialGradient(
            w * 0.5, h * 0.42, Math.min(w, h) * 0.1,
            w * 0.5, h * 0.5, Math.max(w, h) * 0.95
        );
        wall.addColorStop(0, 'hsl(220, 22%, 8%)');
        wall.addColorStop(0.5, 'hsl(222, 26%, 5%)');
        wall.addColorStop(1, 'hsl(230, 30%, 2%)');
        ctx.fillStyle = wall;
        ctx.fillRect(0, 0, w, h);

        /* Свет с полотна на стену: широкое пятно за экраном */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.42, Math.min(w, h) * 0.85, 'rgba(120,150,200,0.9)', 0.055);
        ctx.restore();

        /* Проекционный луч — трапеция из глубины зала к полотну.
         * Рисуем за экраном: он должен просвечивать вокруг рамки. */
        const lensX = w * 0.5;
        const lensY = h * 1.02;
        const sc = s.screen;
        const spread = 1.06;
        const cone = ctx.createLinearGradient(lensX, lensY, lensX, sc.y);
        cone.addColorStop(0, 'rgba(150,190,240,0.020)');
        cone.addColorStop(0.6, 'rgba(150,190,240,0.045)');
        cone.addColorStop(1, 'rgba(180,210,255,0.075)');
        ctx.beginPath();
        ctx.moveTo(lensX - w * 0.02, lensY);
        ctx.lineTo(sc.x - sc.w * (spread - 1) * 0.5, sc.y);
        ctx.lineTo(sc.x + sc.w * (spread + (spread - 1) * 0.5), sc.y);
        ctx.lineTo(lensX + w * 0.02, lensY);
        ctx.closePath();
        ctx.fillStyle = cone;
        ctx.fill();
    },

    /** Портьеры: тёмный бордовый бархат со складками. */
    drawCurtains(s, t) {
        const { ctx, w, h } = s;
        const sc = s.screen;
        /* Ширина портьеры: от края окна до полотна плюс нахлёст */
        const cw = sc.x + w * 0.055;

        for (let side = 0; side < 2; side++) {
            const x0 = side === 0 ? 0 : w - cw;

            /* Основа: градиент от почти чёрного к бордо */
            const base = ctx.createLinearGradient(x0, 0, x0 + cw, 0);
            base.addColorStop(0, 'hsl(345, 40%, 5%)');
            base.addColorStop(1, 'hsl(350, 44%, 11%)');
            if (side === 1) {
                base.addColorStop(0, 'hsl(350, 44%, 11%)');
                base.addColorStop(1, 'hsl(345, 40%, 5%)');
            }
            ctx.fillStyle = base;
            ctx.fillRect(x0, 0, cw, h);

            /* Складки: 9 вертикальных полуваликов */
            const folds = 9;
            for (let i = 0; i < folds; i++) {
                const fx = x0 + (i + 0.5) * (cw / folds);
                const fw = cw / folds * 0.62;
                const light = 0.14 + 0.05 * Math.sin(t * 0.4 + i * 1.1);
                const fg = ctx.createLinearGradient(fx - fw, 0, fx + fw, 0);
                fg.addColorStop(0, 'rgba(0,0,0,0.55)');
                fg.addColorStop(0.42, SS.hsl(348, 42, 26, light));
                fg.addColorStop(0.62, SS.hsl(344, 38, 16, light * 0.7));
                fg.addColorStop(1, 'rgba(0,0,0,0.55)');
                ctx.fillStyle = fg;
                ctx.fillRect(fx - fw, 0, fw * 2, h);
            }

            /* Холодный отсвет от полотна на внутренней кромке портьеры */
            const rim = ctx.createLinearGradient(
                side === 0 ? x0 + cw : x0, 0, side === 0 ? x0 + cw - cw * 0.22 : x0 + cw * 0.22, 0
            );
            rim.addColorStop(0, 'rgba(150,180,230,0.11)');
            rim.addColorStop(1, 'rgba(150,180,230,0)');
            ctx.fillStyle = rim;
            ctx.fillRect(x0, 0, cw, h);
        }
    },

    /* ---------------------------------------------------------------- */
    /* Логотип: движение                                                 */
    /* ---------------------------------------------------------------- */

    updateLogo(s, dt) {
        const sc = s.screen;
        const minX = sc.x + 4;
        const maxX = sc.x + sc.w - s.lw - 4;
        const minY = sc.y + 4;
        const maxY = sc.y + sc.h - s.lh - 4;

        /* Отпечатки на полотне гаснут медленно — быстрее, если их много */
        for (let i = s.marks.length - 1; i >= 0; i--) {
            s.marks[i].life -= dt * 0.10;
            if (s.marks[i].life <= 0) s.marks.splice(i, 1);
        }
        if (s.marks.length > 12) s.marks.splice(0, s.marks.length - 12);

        s.x += s.vx * dt;
        s.y += s.vy * dt;

        let hitX = false;
        let hitY = false;

        if (s.x <= minX) { s.x = minX; s.vx = Math.abs(s.vx); hitX = true; }
        else if (s.x >= maxX) { s.x = maxX; s.vx = -Math.abs(s.vx); hitX = true; }
        if (s.y <= minY) { s.y = minY; s.vy = Math.abs(s.vy); hitY = true; }
        else if (s.y >= maxY) { s.y = maxY; s.vy = -Math.abs(s.vy); hitY = true; }

        if (!hitX && !hitY) {
            s.flash = Math.max(0, s.flash - dt * 3.4);
            return;
        }

        /* Удар. Смена цвета — по кругу, а не случайно: так соседние
         * кадры не дают «мерцания» из похожих оттенков. */
        s.tone = (s.tone + 1) % s.tones.length;
        s.flash = 1;

        const cx = hitX ? (s.vx > 0 ? s.x : s.x + s.lw) : s.x + s.lw * 0.5;
        const cy = hitY ? (s.vy > 0 ? s.y : s.y + s.lh) : s.y + s.lh * 0.5;

        const isCorner = hitX && hitY;
        s.waves.push({ x: cx, y: cy, r: 0, life: 1, power: isCorner ? 1.9 : 1 });

        /* Световой отпечаток на полотне: живёт несколько секунд и
         * медленно гаснет — по нему видно, где логотип уже был. */
        s.marks.push({ x: cx, y: cy, r: Math.min(s.screen.w, s.screen.h) * (isCorner ? 0.34 : 0.20), life: 1 });

        if (isCorner) {
            s.corners++;
            this.burst(s, cx, cy, 26);
        } else {
            this.burst(s, cx, cy, 8);
        }
    },

    /** Искры: короткий импульс из точки удара, гаснут по закону тяготения. */
    burst(s, x, y, count) {
        const r = s.random;
        const tone = s.tones[s.tone];
        for (let i = 0; i < count; i++) {
            const a = r() * SS.TAU;
            const sp = (0.4 + r() * 1.6) * Math.min(s.w, s.h) * 0.16;
            s.sparks.push({
                x: x,
                y: y,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 1,
                decay: 1.1 + r() * 1.5,
                size: 1 + r() * 2.4,
                h: tone.h + (r() - 0.5) * 24
            });
        }
        /* Ограничение: длинная серия углов не должна копить искры */
        if (s.sparks.length > 260) s.sparks.splice(0, s.sparks.length - 260);
    },

    /* ---------------------------------------------------------------- */
    /* Полотно экрана                                                    */
    /* ---------------------------------------------------------------- */

    drawScreen(s, t) {
        const { ctx } = s;
        const sc = s.screen;
        const tone = s.tones[s.tone];

        ctx.save();

        /* Само полотно: не белое, а слегка выцветшее — так логотип
         * остаётся самым ярким объектом кадра. */
        const g = ctx.createLinearGradient(sc.x, sc.y, sc.x, sc.y + sc.h);
        g.addColorStop(0, 'hsl(214, 18%, 21%)');
        g.addColorStop(0.45, 'hsl(213, 20%, 16%)');
        g.addColorStop(1, 'hsl(218, 22%, 10%)');
        ctx.fillStyle = g;
        ctx.fillRect(sc.x, sc.y, sc.w, sc.h);

        /* Свет проектора на полотне: широкое пятно от объектива.
         * Настоящий проектор светит неравномерно — центр ярче,
         * углы проваливаются. Из этого и складывается «ткань». */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const beam = ctx.createRadialGradient(
            sc.x + sc.w * 0.5, sc.y + sc.h * 0.42, 0,
            sc.x + sc.w * 0.5, sc.y + sc.h * 0.42, Math.max(sc.w, sc.h) * 0.72
        );
        beam.addColorStop(0, 'rgba(200,220,255,0.085)');
        beam.addColorStop(0.45, 'rgba(170,200,245,0.045)');
        beam.addColorStop(1, 'rgba(140,175,230,0)');
        ctx.fillStyle = beam;
        ctx.fillRect(sc.x, sc.y, sc.w, sc.h);
        ctx.restore();

        /* Отпечатки прежних ударов: медленно гаснущие пятна по местам
         * отскоков. Полотно перестаёт быть пустым — на нём видна
         * история полёта. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.marks.length; i++) {
            const mk = s.marks[i];
            const a = mk.life * 0.13;
            if (a < 0.002) continue;
            const sg = ctx.createRadialGradient(mk.x, mk.y, 0, mk.x, mk.y, mk.r);
            sg.addColorStop(0, SS.hsl(tone.h, tone.s, tone.l, a));
            sg.addColorStop(1, SS.hsl(tone.h, tone.s, tone.l, 0));
            ctx.fillStyle = sg;
            ctx.beginPath();
            ctx.arc(mk.x, mk.y, mk.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Внутренний свет полотна от текущего цвета логотипа */
        ctx.globalCompositeOperation = 'lighter';
        const wash = ctx.createRadialGradient(
            s.x + s.lw * 0.5, s.y + s.lh * 0.5, 0,
            s.x + s.lw * 0.5, s.y + s.lh * 0.5, Math.max(sc.w, sc.h) * 0.62
        );
        wash.addColorStop(0, SS.hsl(tone.h, tone.s, tone.l, 0.085));
        wash.addColorStop(0.45, SS.hsl(tone.h, tone.s * 0.9, tone.l * 0.6, 0.035));
        wash.addColorStop(1, SS.hsl(tone.h, tone.s * 0.8, 20, 0));
        ctx.fillStyle = wash;
        ctx.fillRect(sc.x, sc.y, sc.w, sc.h);
        ctx.globalCompositeOperation = 'source-over';

        /* Ткань полотна: частые тонкие горизонтальные штрихи.
         * Рисуем не каждый пиксель, а с шагом — иначе десятки тысяч
         * линий в кадр. */
        ctx.globalAlpha = 0.05;
        ctx.strokeStyle = 'hsl(210, 30%, 70%)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        const step = Math.max(3, Math.round(sc.h / 90));
        for (let y = sc.y + step; y < sc.y + sc.h; y += step) {
            ctx.moveTo(sc.x, y);
            ctx.lineTo(sc.x + sc.w, y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;

        /* Шум проектора: медленные вертикальные светлые полосы.
         * Их частота гуляет во времени — полотно «дышит». */
        ctx.globalAlpha = 0.03;
        for (let i = 0; i < 3; i++) {
            const bx = sc.x + sc.w * (0.25 + 0.25 * i) + Math.sin(t * 0.13 + i * 2) * sc.w * 0.12;
            const bw = sc.w * 0.10;
            const bg = ctx.createLinearGradient(bx - bw, 0, bx + bw, 0);
            bg.addColorStop(0, 'transparent');
            bg.addColorStop(0.5, 'hsl(200,40%,90%)');
            bg.addColorStop(1, 'transparent');
            ctx.fillStyle = bg;
            ctx.fillRect(bx - bw, sc.y, bw * 2, sc.h);
        }
        ctx.globalAlpha = 1;

        /* Маска проектора: углы полотна чуть темнее, как у настоящего
         * объектива. Плюс рамка. */
        const vig = ctx.createRadialGradient(
            sc.x + sc.w * 0.5, sc.y + sc.h * 0.5, Math.min(sc.w, sc.h) * 0.25,
            sc.x + sc.w * 0.5, sc.y + sc.h * 0.5, Math.max(sc.w, sc.h) * 0.72
        );
        vig.addColorStop(0, 'transparent');
        vig.addColorStop(1, 'rgba(0,0,0,0.55)');
        ctx.fillStyle = vig;
        ctx.fillRect(sc.x, sc.y, sc.w, sc.h);

        /* Кромка рамки: тонкая светлая линия, ловит свет от логотипа */
        ctx.strokeStyle = SS.hsl(tone.h, tone.s * 0.5, tone.l, 0.20 + s.flash * 0.35);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sc.x - 0.5, sc.y - 0.5, sc.w + 1, sc.h + 1);

        /* Мелкое OSD в уголке полотна: счётчик углов. Часть идеи
         * скринсейвера, но набран так, чтобы не спорить с логотипом. */
        ctx.font = Math.max(9, Math.round(s.screen.h * 0.022)) + 'px ui-monospace, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = SS.hsl(tone.h, tone.s * 0.6, tone.l, 0.34);
        ctx.fillText('углов ' + s.corners, sc.x + sc.w - 12, sc.y + sc.h - 10);

        ctx.restore();
    },

    /* Волны света от ударов */
    drawWaves(s, dt) {
        const { ctx } = s;
        const tone = s.tones[s.tone];

        for (let i = s.waves.length - 1; i >= 0; i--) {
            const wv = s.waves[i];
            wv.r += dt * Math.min(s.w, s.h) * 0.85 * wv.power;
            wv.life -= dt * 1.15;
            if (wv.life <= 0) {
                s.waves.splice(i, 1);
                continue;
            }
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = SS.hsl(tone.h, tone.s, tone.l, wv.life * wv.life * 0.42);
            ctx.lineWidth = 3 * wv.life + 0.6;
            ctx.beginPath();
            ctx.arc(wv.x, wv.y, wv.r, 0, SS.TAU);
            ctx.stroke();
            ctx.restore();
        }
    },

    /* ---------------------------------------------------------------- */
    /* Сам логотип                                                       */
    /* ---------------------------------------------------------------- */

    drawLogo(s, t) {
        const { ctx } = s;
        const tone = s.tones[s.tone];
        const x = s.x;
        const y = s.y;
        const lw = s.lw;
        const lh = s.lh;

        /* Пульс после удара: логотип на миг раздувается */
        const kick = s.flash * s.flash;
        const sx = 1 + kick * 0.05;
        const sy = 1 + kick * 0.05;

        ctx.save();
        ctx.translate(x + lw * 0.5, y + lh * 0.5);
        ctx.scale(sx, sy);
        ctx.translate(-lw * 0.5, -lh * 0.5);

        /* Ореол: три слоя, дальний шире и тусклее. Аддитивно. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.5 + 0.5 * Math.sin(t * 1.6);
        SS.glow(ctx, lw * 0.5, lh * 0.5, lw * 0.95, SS.hsl(tone.h, tone.s, tone.l, 0.9), 0.13 + kick * 0.30);
        SS.glow(ctx, lw * 0.5, lh * 0.5, lw * 0.58, SS.hsl(tone.h, tone.s * 0.7, tone.l + 10, 0.95), 0.10 + pulse * 0.03);
        ctx.restore();

        /* Тело: вертикальный градиент от светлой кромки к плотному низу */
        const body = ctx.createLinearGradient(0, 0, 0, lh);
        body.addColorStop(0, SS.hsl(tone.h, tone.s * 0.72, tone.l + 8, 0.98));
        body.addColorStop(0.45, SS.hsl(tone.h, tone.s, tone.l, 0.98));
        body.addColorStop(1, SS.hsl(tone.h, tone.s, tone.l * 0.62, 0.98));
        this.roundRect(ctx, 0, 0, lw, lh, lh * 0.14);
        ctx.fillStyle = body;
        ctx.fill();

        /* Внутренняя светлая кромка — объём коробки */
        this.roundRect(ctx, 1.5, 1.5, lw - 3, lh - 3, lh * 0.11);
        ctx.strokeStyle = SS.hsl(tone.h, tone.s * 0.55, Math.min(96, tone.l + 28), 0.55);
        ctx.lineWidth = Math.max(1, lh * 0.022);
        ctx.stroke();

        /* Блик: диагональная полоса света, медленно проезжает по
         * коробке. Без неё логотип выглядит наклейкой. */
        ctx.save();
        this.roundRect(ctx, 0, 0, lw, lh, lh * 0.14);
        ctx.clip();
        const shift = ((t * 0.35) % 1.6) - 0.3;
        const hx = shift * lw * 1.5;
        const sheen = ctx.createLinearGradient(hx - lw * 0.3, 0, hx + lw * 0.3, lh);
        sheen.addColorStop(0, 'rgba(255,255,255,0)');
        sheen.addColorStop(0.5, 'rgba(255,255,255,0.20)');
        sheen.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = sheen;
        ctx.fillRect(0, 0, lw, lh);
        ctx.restore();

        /* Надписи. DVD крупно, VIDEO мелко — узнаваемый силуэт. */
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const fsMain = lh * 0.44;
        ctx.font = 'italic 900 ' + Math.round(fsMain) + 'px "Arial Black", Arial, sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.96)';
        ctx.fillText('DVD', lw * 0.40, lh * 0.46);

        const fsSub = lh * 0.16;
        ctx.font = '700 ' + Math.round(fsSub) + 'px Arial, sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.fillText('VIDEO', lw * 0.40, lh * 0.755);

        /* Диск справа: два кольца, читается как миниатюра болванки */
        const discR = lh * 0.27;
        const dcx = lw * 0.845;
        const dcy = lh * 0.5;
        const disc = ctx.createRadialGradient(
            dcx - discR * 0.35, dcy - discR * 0.35, discR * 0.05,
            dcx, dcy, discR
        );
        disc.addColorStop(0, SS.hsl(tone.h, 25, 96, 0.95));
        disc.addColorStop(0.55, SS.hsl(tone.h + 40, 40, 80, 0.85));
        disc.addColorStop(1, 'rgba(255,255,255,0.72)');
        ctx.beginPath();
        ctx.arc(dcx, dcy, discR, 0, SS.TAU);
        ctx.fillStyle = disc;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(dcx, dcy, discR * 0.36, 0, SS.TAU);
        ctx.fillStyle = SS.hsl(tone.h, tone.s, tone.l * 0.55, 0.92);
        ctx.fill();

        ctx.restore();
    },

    /** Прямоугольник со скруглёнными углами. */
    roundRect(ctx, x, y, w, h, r) {
        const rr = Math.min(r, w * 0.5, h * 0.5);
        ctx.beginPath();
        ctx.moveTo(x + rr, y);
        ctx.lineTo(x + w - rr, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
        ctx.lineTo(x + w, y + h - rr);
        ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
        ctx.lineTo(x + rr, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
        ctx.lineTo(x, y + rr);
        ctx.quadraticCurveTo(x, y, x + rr, y);
        ctx.closePath();
    },

    drawSparks(s, dt) {
        const { ctx } = s;
        if (!s.sparks.length) return;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = s.sparks.length - 1; i >= 0; i--) {
            const p = s.sparks[i];
            p.vy += 260 * dt;              // искры падают
            p.vx *= 1 - 0.9 * dt;          // и тормозят о воздух
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.life -= p.decay * dt;
            if (p.life <= 0) {
                s.sparks.splice(i, 1);
                continue;
            }
            const a = p.life * p.life;
            ctx.fillStyle = SS.hsl(p.h, 90, 70, a * 0.9);
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size * (0.4 + p.life * 0.9), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawDust(s, t) {
        const { ctx, w, h } = s;
        const sc = s.screen;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            /* Пылинки медленно всплывают в луче и покачиваются */
            const y = ((d.y - t * d.sp * d.z) % 1 + 1) % 1;
            const x = d.x + Math.sin(t * 0.5 + d.ph) * 0.015;
            /* Пылинка существует только там, где проходит луч:
             * у краёв экрана гаснет. */
            const px = x * w;
            const py = y * h;
            const inBeam = SS.clamp(1 - Math.abs(px - w * 0.5) / (w * 0.55), 0, 1);
            const a = 0.06 + inBeam * 0.24 * (0.5 + 0.5 * Math.sin(t * 1.2 + d.ph));
            ctx.fillStyle = 'rgba(200,225,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(px, py, 0.6 + d.z * 1.5, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
        /* Лёгкая засветка от полотна внизу — свет падает на пол зала */
        const spill = ctx.createLinearGradient(0, sc.y + sc.h, 0, h);
        spill.addColorStop(0, 'rgba(140,170,220,0.030)');
        spill.addColorStop(1, 'rgba(120,150,200,0)');
        ctx.fillStyle = spill;
        ctx.fillRect(0, sc.y + sc.h, w, h - sc.y - sc.h);
    }
});
