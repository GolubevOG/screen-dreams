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
/* Eclipse — полное солнечное затмение.
 *
 * Луна медленно наползает на Солнце и в какой-то момент вокруг чёрного
 * диска вспыхивает корона. Корона не симметрична: она рисуется как набор
 * радиальных лучей разной длины на offscreen-слое, а потом растягивается
 * с blur — так получается и мягкое гало, и волокнистая структура. Яркость
 * короны зависит от фазы покрытия: пока диск не сошёлся, виден только
 * серп, на полной фазе — всё сияние.
 *
 * Слои (сзади вперёд):
 *   1. небо с градиентом, гаснущим к зениту, и звёзды, проступающие в тени
 *   2. дальние перистые облака, подсвеченные последним светом
 *   3. корона на offscreen-слое (лучи + гало)
 *   4. диск Луны с лёгкой пепельной подсветкой
 *   5. серп Солнца, пока есть покрытие
 *   6. бриллиантовое кольцо на выходе из полной фазы
 *   7. виньетка
 */
SS.start({
    title: 'Eclipse',

    init(s) {
        s.rng = SS.rng(606060);
        s.noise = SS.makeNoise(9182);

        s.low = document.createElement('canvas');
        s.low.width = Math.max(2, Math.round(s.w / 2));
        s.low.height = Math.max(2, Math.round(s.h / 2));
        s.lowCtx = s.low.getContext('2d');

        s.cx = s.w * 0.5;
        s.cy = s.h * 0.47;
        s.sunR = Math.min(s.w, s.h) * 0.135;
        s.moonR = s.sunR * 1.035;   // Луна чуть больше Солнца — иначе не полное

        // Фаза: 0 — Солнце открыто, 1 — полное покрытие.
        // Цикл 46 с: 0→1 покрытие, короткая полная фаза, 1→0 раскрытие.
        s.cycle = 46;

        // Лучи короны: угол, длина, толщина, яркость
        s.rays = [];
        for (let i = 0; i < 240; i++) {
            const u = i / 240;
            s.rays.push({
                a: u * SS.TAU,
                len: 1.0 + s.rng() * 2.4 + 0.7 * Math.sin(u * 11.0),
                w: 0.8 + s.rng() * 3.4,
                bright: 0.40 + s.rng() * 0.60,
                drift: 0.10 + s.rng() * 0.35
            });
        }

        // Звёзды: видны только в полной фазе
        s.stars = [];
        const n = Math.round((s.w * s.h) / 520);
        for (let i = 0; i < n; i++) {
            s.stars.push({
                x: s.rng() * s.w,
                y: s.rng() * s.h,
                r: 0.25 + s.rng() * 1.5,
                phase: s.rng() * SS.TAU,
                sp: 0.3 + s.rng() * 1.5,
                tone: s.rng()
            });
        }

        // Перистые облака: длинные горизонтальные мазки
        s.cloudBands = [];
        for (let i = 0; i < 34; i++) {
            s.cloudBands.push({
                y: s.h * (0.14 + s.rng() * 0.78),
                len: s.w * (0.16 + s.rng() * 0.62),
                x: s.rng() * s.w,
                th: 2 + s.rng() * 16,
                a: 0.04 + s.rng() * 0.13,
                hue: 12 + s.rng() * 46,
                drift: 0.05 + s.rng() * 0.18,
                ph: s.rng() * SS.TAU
            });
        }

        // Тонкие цветные пелены в небе: бирюза, индиго, лиловый.
        // В полной фазе они читаются как воздушная дымка вокруг короны.
        s.veils = [];
        for (let i = 0; i < 46; i++) {
            const ang = s.rng() * SS.TAU;
            const rad = Math.min(s.w, s.h) * (0.18 + s.rng() * 0.78);
            s.veils.push({
                x: s.cx + Math.cos(ang) * rad,
                y: s.cy + Math.sin(ang) * rad * 0.85,
                r: Math.min(s.w, s.h) * (0.10 + s.rng() * 0.30),
                hue: 168 + s.rng() * 150,
                a: 0.05 + s.rng() * 0.11,
                drift: 0.06 + s.rng() * 0.16,
                ph: s.rng() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Фаза покрытия: 0..1..0. Форма кривой держит полную фазу дольше,
        // чтобы заставка не была «вспышкой на секунду». Смещение на полцикла
        // нужно, чтобы первый кадр уже был в полной фазе — так заставка
        // начинается с самого сильного момента.
        const p = ((t + s.cycle * 0.5) % s.cycle) / s.cycle;
        let phase;
        if (p < 0.42) phase = SS.smoothstep(p / 0.42);
        else if (p < 0.58) phase = 1;
        else phase = 1 - SS.smoothstep((p - 0.58) / 0.42);
        s.phase = phase;

        const corona = SS.smoothstep(Math.max(0, (phase - 0.72) / 0.28));
        const breathe = 0.5 + 0.5 * Math.sin(t * 0.21);
        const zoom = 1 + 0.03 * Math.sin(t * 0.16);

        ctx.save();
        ctx.translate(s.cx, s.cy);
        ctx.scale(zoom, zoom);
        ctx.translate(-s.cx, -s.cy);

        this.drawSky(s, phase, corona, breathe);
        this.drawVeils(s, corona, breathe);
        this.drawStars(s, corona, t);
        this.drawClouds(s, phase, breathe);

        // Луна смещается по диагонали: сначала справа-снизу
        const off = (1 - phase);
        s.moonX = s.cx + off * s.sunR * 2.35;
        s.moonY = s.cy + off * s.sunR * 1.15;

        this.buildCorona(s, corona, breathe);
        this.compositeCorona(s, corona);
        this.drawSunDisk(s, phase, corona);
        this.drawMoon(s, phase, corona);
        this.drawDiamond(s, phase, corona);

        ctx.restore();
        SS.vignette(ctx, w, h, 0.95);
    },

    /** Небо темнеет к полной фазе: дневной свет уходит. */
    drawSky(s, phase, corona, breathe) {
        const { ctx, w, h } = s;
        const dark = SS.smoothstep(phase);

        // Диагональный градиент: сверху холодная синева, слева бирюза,
        // справа и снизу — тёплая дымка. Даёт широкий диапазон оттенков.
        const bg = ctx.createLinearGradient(w * 0.05, 0, w * 0.95, h);
        bg.addColorStop(0.00, SS.hsl(SS.lerp(214, 236, dark), SS.lerp(46, 66, dark), SS.lerp(30, 5, dark), 1));
        bg.addColorStop(0.22, SS.hsl(SS.lerp(205, 228, dark), SS.lerp(44, 60, dark), SS.lerp(38, 7, dark), 1));
        bg.addColorStop(0.46, SS.hsl(SS.lerp(196, 222, dark), SS.lerp(40, 56, dark), SS.lerp(42, 8, dark), 1));
        bg.addColorStop(0.68, SS.hsl(SS.lerp(268, 240, dark), SS.lerp(30, 44, dark), SS.lerp(34, 7, dark), 1));
        bg.addColorStop(0.86, SS.hsl(SS.lerp(24, 258, dark), SS.lerp(44, 48, dark), SS.lerp(30, 6, dark), 1));
        bg.addColorStop(1.00, SS.hsl(SS.lerp(16, 246, dark), SS.lerp(50, 54, dark), SS.lerp(18, 3, dark), 1));
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Тёплый отсвет от серпа на облака — только пока Солнце открыто
        if (phase < 0.96) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const warm = (1 - phase) * (0.30 + breathe * 0.08);
            SS.glow(ctx, s.cx, s.cy, Math.max(w, h) * 0.55, 'rgba(255,196,120,0.5)', warm);
            SS.glow(ctx, s.cx, s.cy, s.sunR * 4.2, 'rgba(255,224,168,0.5)', warm * 0.7);
            ctx.restore();
        }
    },

    /** Цветные пелены неба: чем ближе полная фаза, тем они заметнее. */
    drawVeils(s, corona, breathe) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.veils.length; i++) {
            const v = s.veils[i];
            const dx = Math.sin(s.t * v.drift * 0.12 + v.ph) * v.r * 0.35;
            const dy = Math.cos(s.t * v.drift * 0.09 + v.ph * 1.2) * v.r * 0.30;
            const a = v.a * (0.55 + corona * 0.75) * (0.7 + breathe * 0.5);
            SS.glow(ctx, v.x + dx, v.y + dy, v.r, SS.hsl(v.hue, 72, 52, 0.5), a);
        }
        ctx.restore();
    },

    drawStars(s, corona, t) {
        if (corona < 0.02) return;
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.4 + 0.6 * Math.sin(t * st.sp + st.phase);
            const a = tw * corona * 0.85;
            if (a < 0.03) continue;
            const hue = 200 + st.tone * 140;
            ctx.fillStyle = SS.hsl(hue, 30 + st.tone * 40, 82, a);
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
            if (st.r > 1.2) {
                SS.glow(ctx, st.x, st.y, st.r * 5, SS.hsl(hue, 50, 76, 0.5), a * 0.3);
            }
        }
        ctx.restore();
    },

    drawClouds(s, phase, breathe) {
        const { ctx, w, h, t } = s;
        const light = SS.lerp(1, 0.18, SS.smoothstep(phase));
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.cloudBands.length; i++) {
            const c = s.cloudBands[i];
            const x = c.x + Math.sin(t * c.drift * 0.2 + c.ph) * w * 0.04;
            const y = c.y + Math.cos(t * c.drift * 0.15 + c.ph) * 6;
            const g = ctx.createLinearGradient(x - c.len * 0.5, y, x + c.len * 0.5, y);
            const a = c.a * light * (0.7 + breathe * 0.5);
            g.addColorStop(0, SS.hsl(c.hue, 70, 72, 0));
            g.addColorStop(0.35, SS.hsl(c.hue, 70, 72, a));
            g.addColorStop(0.7, SS.hsl(c.hue + 12, 60, 80, a * 0.8));
            g.addColorStop(1, SS.hsl(c.hue, 70, 72, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.ellipse(x, y, c.len * 0.5, c.th, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Корона: лучи + общее гало на offscreen-слое половинного разрешения. */
    buildCorona(s, corona, breathe) {
        const { lowCtx, w } = s;
        const sc = s.low.width / w;
        const R = s.sunR;
        const t = s.t;

        lowCtx.setTransform(1, 0, 0, 1, 0, 0);
        lowCtx.clearRect(0, 0, s.low.width, s.low.height);
        if (corona < 0.01) return;

        lowCtx.save();
        lowCtx.scale(sc, sc);
        lowCtx.globalCompositeOperation = 'lighter';

        // Общее гало — сильно вытянуто горизонтально: у короны оно шире экватора
        const g = lowCtx.createRadialGradient(s.cx, s.cy, R * 0.95, s.cx, s.cy, R * 2.9);
        g.addColorStop(0, 'rgba(255,251,236,' + (0.95 * corona).toFixed(3) + ')');
        g.addColorStop(0.16, 'rgba(255,238,206,' + (0.42 * corona).toFixed(3) + ')');
        g.addColorStop(0.52, 'rgba(232,224,255,' + (0.14 * corona).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(180,196,255,0)');
        lowCtx.fillStyle = g;
        lowCtx.beginPath();
        lowCtx.arc(s.cx, s.cy, R * 2.9, 0, SS.TAU);
        lowCtx.fill();

        // Лучи
        lowCtx.lineCap = 'round';
        for (let i = 0; i < s.rays.length; i++) {
            const ry = s.rays[i];
            // Медленное «дыхание» отдельного луча
            const flick = 0.70 + 0.30 * Math.sin(t * ry.drift + ry.a * 3.1);
            const inner = R * (1.0 + 0.02 * flick);
            const outer = R * (1.0 + ry.len * flick);
            const x1 = s.cx + Math.cos(ry.a) * inner;
            const y1 = s.cy + Math.sin(ry.a) * inner;
            const x2 = s.cx + Math.cos(ry.a) * outer;
            const y2 = s.cy + Math.sin(ry.a) * outer;
            const grad = lowCtx.createLinearGradient(x1, y1, x2, y2);
            const a = ry.bright * corona * (0.30 + breathe * 0.25);
            grad.addColorStop(0, 'rgba(255,250,238,' + Math.min(1, a * 2.1).toFixed(3) + ')');
            grad.addColorStop(0.28, 'rgba(255,232,196,' + Math.min(1, a * 1.1).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(212,214,255,0)');
            lowCtx.strokeStyle = grad;
            lowCtx.lineWidth = ry.w * (0.55 + flick * 0.8);
            lowCtx.beginPath();
            lowCtx.moveTo(x1, y1);
            lowCtx.lineTo(x2, y2);
            lowCtx.stroke();
        }

        // «Шлемы» — три длинных стримера, характерных для солнечного максимума
        for (let k = 0; k < 3; k++) {
            const baseA = k * (SS.TAU / 3) + 0.4;
            for (let j = 0; j < 12; j++) {
                const a = baseA + (j / 12 - 0.5) * 0.55;
                const len = R * (1.9 + 0.9 * Math.sin(j * 1.3 + t * 0.25));
                lowCtx.beginPath();
                lowCtx.moveTo(s.cx + Math.cos(a) * R * 1.01, s.cy + Math.sin(a) * R * 1.01);
                lowCtx.lineTo(s.cx + Math.cos(a) * len, s.cy + Math.sin(a) * len);
                lowCtx.strokeStyle = 'rgba(240,236,255,' + (0.10 * corona).toFixed(3) + ')';
                lowCtx.lineWidth = 2.4;
                lowCtx.stroke();
            }
        }

        lowCtx.restore();
    },

    compositeCorona(s, corona) {
        if (corona < 0.01) return;
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(18 * s.quality) + 'px)';
        ctx.globalAlpha = 0.85;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(4 * s.quality) + 'px)';
        ctx.globalAlpha = 0.6;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Диск Солнца и серп, пока Луна не закрыла его полностью. */
    drawSunDisk(s, phase, corona) {
        if (phase >= 0.995) return;
        const { ctx, t } = s;
        const R = s.sunR;

        ctx.save();
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, R, 0, SS.TAU);
        ctx.clip();

        const g = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, R);
        g.addColorStop(0, '#fffdf4');
        g.addColorStop(0.55, '#fff2cc');
        g.addColorStop(1, '#ffd79a');
        ctx.fillStyle = g;
        ctx.fillRect(s.cx - R, s.cy - R, R * 2, R * 2);

        // Грануляция тонкими кольцами
        ctx.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 6; k++) {
            const ph = ((t * 0.08 + k / 6) % 1);
            ctx.beginPath();
            ctx.arc(s.cx, s.cy, R * ph, 0, SS.TAU);
            ctx.strokeStyle = 'rgba(255,255,240,' + (0.05 * (1 - ph)).toFixed(3) + ')';
            ctx.lineWidth = R * 0.08;
            ctx.stroke();
        }
        ctx.restore();

        // Лимб
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, R * 0.995, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(255,252,236,0.85)';
        ctx.lineWidth = Math.max(1.2, R * 0.03);
        ctx.stroke();
        ctx.restore();
    },

    /** Луна: чёрный диск с еле заметной пепельной подсветкой края. */
    drawMoon(s, phase, corona) {
        const { ctx } = s;
        const R = s.moonR;

        ctx.beginPath();
        ctx.arc(s.moonX, s.moonY, R, 0, SS.TAU);
        ctx.fillStyle = '#000000';
        ctx.fill();

        // Пепельный свет: тонкий холодный обод по краю диска
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.arc(s.moonX, s.moonY, R * 0.995, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(120,140,190,' + (0.10 + phase * 0.10).toFixed(3) + ')';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();

        // При полной фазе Луна центрируется — в этот момент её край
        // должен совпасть с кромкой Солнца, иначе появится светлая щель
        if (phase > 0.985) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.beginPath();
            ctx.arc(s.moonX, s.moonY, R * 1.004, 0, SS.TAU);
            ctx.strokeStyle = 'rgba(255,236,196,' + (0.10 * corona).toFixed(3) + ')';
            ctx.lineWidth = Math.max(1, R * 0.018);
            ctx.stroke();
            ctx.restore();
        }
    },

    /** Бриллиантовое кольцо: вспышка в момент, когда серп схлопывается в точку. */
    drawDiamond(s, phase, corona) {
        const { ctx, w, h } = s;
        // Пик вспышки — на подходах к полной фазе
        const near = Math.max(0, 1 - Math.abs(phase - 0.90) / 0.10);
        const near2 = Math.max(0, 1 - Math.abs(phase - 0.995) / 0.02);
        const flash = Math.max(near, near2);
        if (flash < 0.02) return;

        // Точка вспышки — на кромке диска там, где серп гаснет последним
        const dx = s.cx - (s.moonX - s.cx);
        const dy = s.cy - (s.moonY - s.cy);
        const ang = Math.atan2(dy - s.cy, dx - s.cx);
        const bx = s.cx + Math.cos(ang) * s.sunR * 1.0;
        const by = s.cy + Math.sin(ang) * s.sunR * 1.0;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const R = s.sunR;
        SS.glow(ctx, bx, by, R * 1.6, 'rgba(255,252,240,0.9)', 0.75 * flash);
        SS.glow(ctx, bx, by, R * 4.5, 'rgba(255,236,200,0.6)', 0.30 * flash);

        // Крест блика
        const len = R * 3.4 * flash;
        const g = ctx.createLinearGradient(bx - len, by, bx + len, by);
        g.addColorStop(0, 'rgba(255,248,230,0)');
        g.addColorStop(0.5, 'rgba(255,252,240,' + (0.55 * flash).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(255,248,230,0)');
        ctx.fillStyle = g;
        ctx.fillRect(bx - len, by - 1.1, len * 2, 2.2);
        const g2 = ctx.createLinearGradient(bx, by - len, bx, by + len);
        g2.addColorStop(0, 'rgba(255,248,230,0)');
        g2.addColorStop(0.5, 'rgba(255,252,240,' + (0.40 * flash).toFixed(3) + ')');
        g2.addColorStop(1, 'rgba(255,248,230,0)');
        ctx.fillStyle = g2;
        ctx.fillRect(bx - 0.9, by - len, 1.8, len * 2);
        ctx.restore();
        void w; void h;
    }
});
