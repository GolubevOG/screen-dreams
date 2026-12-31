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
/* Fireflies — светлячки над лесной поляной в июльскую ночь.
 *
 * Прежняя версия — 50 точек в прямоугольнике, которые отражались от
 * стенок экрана. Отскок от невидимой стены выдаёт искусственность
 * мгновенно: живое насекомое так не летает.
 *
 * Здесь светлячок — не точка, а поведение.
 *
 * Полёт. Светлячок идёт по полю шума: направление его движения берётся
 * из плавного двумерного шума, поэтому траектория не повторяется и не
 * распадается на прямые. Скорость непостоянна — он то зависает, то
 * перелетает. Никаких отскоков: у поляны есть мягкий центр, к которому
 * его тянет, и потому он сам возвращается, облетая край.
 *
 * Свечение. Светлячок вспыхивает не по синусоиде, а импульсами: тьма,
 * короткий подъём, яркая вспышка, медленное затухание. Именно так
 * работает его лампирида: пигмент окисляется рывком. Синусоида даёт
 * «дыхание», а нужен «мигнул».
 *
 * Цвет. Не жёлтый светофор, а холодный зеленовато-лаймовый в тени и
 * тёплый в ядре вспышки. Ядро почти белое — там свет максимальной
 * плотности.
 *
 * Сцена: мокрая трава с росой, стволы на разной глубине, звёзды в
 * прогалине. Каждый светлячок освещает крошечный пятачок вокруг себя —
 * поэтому он виден, а не просто висит в воздухе.
 */
SS.start({
    title: 'Fireflies',

    init(s) {
        s.rnd = SS.rng(2718);
        s.noise = SS.makeNoise(1618);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const r = s.rnd;

        s.groundY = h * 0.735;

        /* --- Светлячки ---
         * depth 0 далеко, 1 близко. Дальние мельче, тусклее и медленнее:
         * воздушная перспектива и в этом кадре. */
        s.bugs = [];
        for (let i = 0; i < 58; i++) {
            const depth = Math.pow(r(), 0.85);
            s.bugs.push({
                x: r() * w,
                y: h * (0.28 + r() * 0.62),
                depth: depth,
                /* Скорость в пикселях в секунду: ближний быстрее */
                speed: 10 + depth * 38,
                /* Направление — угол, который ведёт шумовое поле */
                ang: r() * SS.TAU,
                /* Свой сдвиг в поле шума: у каждого свой коридор */
                seed: r() * 200,
                size: 1.1 + depth * 2.6,
                /* Фаза вспышки и её период. Периоды несоизмеримы —
                 * светлячки не мигают в такт, как гирлянда. */
                flashPh: r(),
                flashSp: 0.14 + r() * 0.34,
                /* Часть светлячков «спит» в кадре — это естественно.
                 * Слишком много спящих оставляло кадр пустым. */
                asleep: r() < 0.10,
                hue: 74 + r() * 28,
                /* Насколько близко к центру поляны он держится */
                pull: 0.3 + r() * 0.7
            });
        }

        /* --- Лес ---
         *
         * Хвойная стена: перекрывающиеся треугольники разной высоты.
         * Низкие частоты шума задают рельеф всей стены (настоящий лес
         * редко стоит ровно), высокие — отдельные ели.
         *
         * Треугольник, а не купол: у ели прямые ветви. Купола давали
         * силуэт, похожий на воздушные шары или холмы. */
        s.trunks = [];
        s.conifers = [];
        {
            let cx = -w * 0.04;
            let i = 0;
            while (cx < w * 1.05) {
                /* Ширина ели: от мелкой до крупной, но в разумных
                 * пределах — иначе одна ель съедает полкадра */
                const bw = w * (0.046 + r() * 0.070);
                /* Высота: медленная волна рельефа + случайный разброс.
                 * Так лес идёт уступами, а не по линейке. */
                const swell = s.noise(cx / w * 4.2 + 2.1, 1.7);
                const local = s.noise(cx / w * 13.0 + 7.4, 5.1);
                const topY = h * (0.335 + swell * 0.085 + local * 0.055 - r() * 0.030);

                s.conifers.push({
                    x: cx,
                    halfW: bw * 0.5,
                    top: topY,
                    /* Ель чуть наклонена — ветер и неровный рост */
                    lean: (r() - 0.5) * 0.10,
                    /* Тон: дальние ели светлее от дымки */
                    tone: 0.80 + r() * 0.40,
                    /* Ярусы: у ели ветви идут ступенями, но на таком
                     * расстоянии достаточно лёгкой зубчатости края */
                    tiers: 3 + Math.floor(r() * 3),
                    phase: r() * SS.TAU
                });
                /* Перекрытие: ели стоят густо, между ними нет земли */
                cx += bw * (0.34 + r() * 0.28);
                i++;
            }
        }
        /* Рисуем от дальних (высоких) к ближним — передние перекрывают */
        s.conifers.sort((a, b) => a.top - b.top);

        /* Ближние стволы-рамы: по одному с каждого края. Они обрезаны
         * кадром, поэтому читаются как деревья рядом со зрителем. */
        s.trunks.push({
            x: -w * 0.008,
            w: Math.min(w, h) * 0.115,
            topY: -h * 0.06,
            lean: 0.016,
            dark: 1.0,
            clumps: []
        });
        s.trunks.push({
            x: w * 1.008,
            w: Math.min(w, h) * 0.092,
            topY: -h * 0.08,
            lean: -0.013,
            dark: 1.0,
            clumps: []
        });

        /* Стена леса: непрерывная масса с рваным верхним краем.
         *
         * Профиль берём из фрактального шума, а не из случайных зубцов:
         * зубцы равной ширины читались как шестерёнка. Шум даёт кроны
         * разной ширины и высоты, а редкие острые пики — ели. */
        s.treelineTop = (nx) => {
            /* Три октавы: крупные холмы крон, средние группы, мелкая рябь */
            const n = s.noise;
            const h1 = n(nx * 3.4 + 11, 2.7);
            const h2 = n(nx * 9.1 + 31, 7.3);
            const h3 = n(nx * 24.0 + 5, 13.1);

            let top = 0.485 - (h1 - 0.5) * 0.135 - (h2 - 0.5) * 0.055 - (h3 - 0.5) * 0.018;

            /* Ели: узкие острые пики там, где шум это позволяет */
            const spike = n(nx * 15.3 + 77, 41);
            if (spike > 0.72) {
                top -= (spike - 0.72) * 0.55;
            }
            return top * h;
        };

        s.trunks.sort((a, b) => a.depth - b.depth);

        /* --- Кроны: тёмные массивы листвы в верхней части кадра.
         * Они закрывают небо сверху и превращают ряд стволов в лес:
         * без крон просветы читаются как частокол. --- */
        s.canopy = [];
        for (let i = 0; i < 26; i++) {
            s.canopy.push({
                x: (r() * 1.24 - 0.12) * w,
                /* Кроны лежат в кадре: если увести их за верхний край,
                 * небо остаётся пустым и лес выглядит частоколом */
                y: h * (0.02 + r() * 0.16),
                rad: Math.min(w, h) * (0.10 + r() * 0.16),
                a: 0.55 + r() * 0.45,
                depth: r(),
                ph: r() * SS.TAU
            });
        }

        /* --- Трава: стебли с росой. Короткие, редкие, у самой земли --- */
        s.grass = [];
        for (let i = 0; i < 260; i++) {
            const nz = r();
            s.grass.push({
                x: r() * w,
                h: h * (0.02 + nz * 0.09),
                phase: r() * SS.TAU,
                lean: (r() - 0.5) * 0.6,
                depth: nz,
                /* Роса: часть стеблей ловит свет и блестит */
                dew: r() < 0.30 ? 0.4 + r() * 0.6 : 0
            });
        }

        /* --- Звёзды в прогалине --- */
        s.stars = [];
        for (let i = 0; i < 90; i++) {
            s.stars.push({
                x: r() * w,
                y: r() * h * 0.42,
                rad: 0.4 + r() * 1.1,
                a: 0.10 + r() * 0.45,
                ph: r() * SS.TAU,
                sp: 0.4 + r() * 1.8
            });
        }

        /* --- Пыльца: мельчайшая взвесь, подсвеченная светлячками.
         * Её много и она почти невидима, но в кадре создаёт «толщу
         * ночного воздуха». --- */
        s.pollen = [];
        for (let i = 0; i < 130; i++) {
            s.pollen.push({
                x: r() * w,
                y: h * (0.35 + r() * 0.6),
                rad: 0.5 + r() * 1.3,
                vx: (r() - 0.5) * 6,
                vy: -2 - r() * 7,
                a: 0.05 + r() * 0.16,
                ph: r() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* --- Небо: тёмно-зелёно-синее, к земле почти чёрное --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#060c14');
        sky.addColorStop(0.24, '#0b1d2c');
        sky.addColorStop(0.46, '#12303c');
        sky.addColorStop(0.62, '#1a3a3c');
        sky.addColorStop(0.74, '#24312a');
        sky.addColorStop(0.88, '#161c14');
        sky.addColorStop(1, '#050a08');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        this.drawStars(s, t);

        /* Тёплая полоса у горизонта: за лесом ещё не погас закат.
         * Она даёт тёплый контраст к зелёному свету светлячков —
         * без неё кадр получается одной нотой. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const hz = ctx.createLinearGradient(0, h * 0.52, 0, h * 0.76);
        hz.addColorStop(0, 'rgba(120,80,40,0)');
        hz.addColorStop(0.55, 'rgba(150,95,45,0.14)');
        hz.addColorStop(1, 'rgba(90,55,25,0)');
        ctx.fillStyle = hz;
        ctx.fillRect(0, h * 0.52, w, h * 0.24);

        /* Дальняя дымка в прогалине — воздух не бывает прозрачным */
        SS.glow(ctx, w * 0.48, h * 0.44, Math.min(w, h) * 0.85,
            'rgba(80,120,130,0.85)', 0.09);
        SS.glow(ctx, w * 0.30, h * 0.60, Math.min(w, h) * 0.40,
            'rgba(150,120,80,0.85)', 0.05);
        ctx.restore();

        /* --- Лес: хвойная стена, потом стволы-рамы по краям --- */
        this.drawTreeline(s, t);
        this.drawTrunks(s, t);

        /* --- Земля и трава --- */
        this.drawGround(s, t);
        this.drawGrass(s, t);
        /* --- Пыльца --- */
        this.drawPollen(s, t, s.dt);

        /* --- Светлячки: полёт, потом свечение --- */
        this.updateBugs(s, t, s.dt);
        this.drawBugGlow(s, t);
        this.drawBugCore(s, t);

        SS.vignette(ctx, w, h, 0.88);
    },

    drawStars(s, t) {
        const { ctx } = s;
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = st.a * (0.5 + 0.5 * Math.sin(t * st.sp + st.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(200,225,240,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.rad, 0, SS.TAU);
            ctx.fill();
        }
    },

    /* Стена леса: перекрывающиеся ели. Каждая — треугольник с
     * зубчатым краем. Рисуем их от дальних к ближним, поэтому
     * получается сплошная масса, у которой верх рваный. */
    drawTreeline(s, t) {
        const { ctx, w, h } = s;
        const base = s.groundY + h * 0.05;

        ctx.save();
        for (let i = 0; i < s.conifers.length; i++) {
            const c = s.conifers[i];

            /* Дальние ели светлее и чуть синее — воздушная перспектива */
            const l = 5 + c.tone * 9;
            ctx.fillStyle = SS.hsl(160, 20, l, 1);

            ctx.save();
            ctx.translate(c.x, 0);
            ctx.rotate(c.lean);

            /* Силуэт ели: конус с выступающими ярусами ветвей.
             *
             * Чистый конус читался как копьё. У ели каждый ярус
             * выступает за линию конуса и резко обрывается вниз —
             * поэтому край силуэта пилообразный с шагом в один ярус,
             * а не гладкий. */
            const H = base - c.top;
            const TIERS = 5;
            ctx.beginPath();
            ctx.moveTo(0, c.top);

            /* Правая сторона сверху вниз */
            for (let k = 1; k <= TIERS; k++) {
                const p = k / TIERS;
                const yTier = c.top + H * p;
                /* Вершина яруса: конус плюс выступ */
                const ww = c.halfW * Math.pow(p, 0.82) * 1.10;
                ctx.lineTo(ww, yTier);
                /* Низ яруса: короткий срез внутрь — так читается
                 * отдельная ветвь, а не точка на конусе */
                if (k < TIERS) {
                    const wp = c.halfW * Math.pow(p, 0.82) * 0.72;
                    ctx.lineTo(wp, yTier + H * 0.030);
                }
            }
            /* Левая сторона снизу вверх */
            for (let k = TIERS; k >= 1; k--) {
                const p = k / TIERS;
                const yTier = c.top + H * p;
                const ww = c.halfW * Math.pow(p, 0.82) * 1.10;
                if (k < TIERS) {
                    const wp = c.halfW * Math.pow(p, 0.82) * 0.72;
                    ctx.lineTo(-wp, yTier + H * 0.030);
                }
                ctx.lineTo(-ww, yTier);
            }
            ctx.closePath();
            ctx.fill();

            ctx.restore();
        }

        /* Свет на кронах: луна в прогалине подсвечивает верхушки.
         * Без него масса остаётся плоской заливкой. */
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.conifers.length; i += 2) {
            const c = s.conifers[i];
            SS.glow(ctx, c.x, c.top + h * 0.02, w * 0.022,
                'rgba(110,160,140,0.85)', 0.045);
        }
        ctx.restore();
    },

    /* Ближний ствол-рама. Кора — не ровный прямоугольник: дерево
     * сужается кверху, у комля расширяется. Плоская доска сразу
     * выдаёт вектор — поэтому объём даём боковым градиентом. */
    drawTrunks(s, t) {
        const { ctx, w, h } = s;

        for (let i = 0; i < s.trunks.length; i++) {
            const tr = s.trunks[i];
            const baseY = s.groundY + h * 0.05;
            const topY = tr.topY;
            const halfW = tr.w * 0.5;
            const height = baseY - topY;

            ctx.save();
            ctx.translate(tr.x, 0);
            ctx.rotate(tr.lean);

            const l = 11;
            const g = ctx.createLinearGradient(-halfW * 1.3, 0, halfW * 1.3, 0);
            /* Боковой свет: край ствола, обращённый к прогалине, светлее.
             * Это единственное, что читается у ствола в темноте. */
            const inner = tr.x < w * 0.5 ? 1 : -1;
            g.addColorStop(0, SS.hsl(155, 16, l * 0.42, 1));
            g.addColorStop(inner < 0 ? 0.30 : 0.70, SS.hsl(152, 13, l, 1));
            g.addColorStop(inner < 0 ? 0.78 : 0.22, SS.hsl(146, 12, l * 1.9, 1));
            g.addColorStop(1, SS.hsl(155, 16, l * 0.35, 1));
            ctx.fillStyle = g;

            /* Ствол: узкий вверху, расширяется к комлю */
            ctx.beginPath();
            ctx.moveTo(-halfW * 0.74, topY);
            ctx.quadraticCurveTo(-halfW * 0.86, topY + height * 0.5, -halfW * 1.32, baseY);
            ctx.lineTo(halfW * 1.32, baseY);
            ctx.quadraticCurveTo(halfW * 0.86, topY + height * 0.5, halfW * 0.74, topY);
            ctx.closePath();
            ctx.fill();

            /* Волокна коры: продольные линии разной яркости. На крупном
             * стволе это главный признак дерева. */
            for (let k = 0; k < 7; k++) {
                const kx = (-0.72 + k * 0.24) * halfW;
                const a = 0.05 + (k % 3) * 0.032;
                ctx.strokeStyle = k % 2
                    ? 'rgba(140,166,150,' + a.toFixed(3) + ')'
                    : 'rgba(0,0,0,' + (a * 1.8).toFixed(3) + ')';
                ctx.lineWidth = Math.max(1, tr.w * 0.055);
                ctx.beginPath();
                ctx.moveTo(kx * 0.78, topY);
                ctx.quadraticCurveTo(kx * 1.05, topY + height * 0.5, kx * 1.3, baseY);
                ctx.stroke();
            }

            /* Мох у комля: влажная зелень, единственное цветное пятно */
            const mg = ctx.createRadialGradient(0, baseY - h * 0.03, 0, 0, baseY - h * 0.03, halfW * 2.6);
            mg.addColorStop(0, 'rgba(38,72,46,0.60)');
            mg.addColorStop(1, 'rgba(26,48,32,0)');
            ctx.fillStyle = mg;
            ctx.beginPath();
            ctx.ellipse(0, baseY - h * 0.03, halfW * 2.6, h * 0.055, 0, 0, SS.TAU);
            ctx.fill();

            ctx.restore();
        }
    },

    /* Кроны: массивы листвы сверху. Рисуем до стволов — листва
     * висит перед небом, а стволы уходят в неё. */
    drawCanopy(s, t) {
        const { ctx, h } = s;
        ctx.save();
        for (let i = 0; i < s.canopy.length; i++) {
            const c = s.canopy[i];
            const sway = Math.sin(t * 0.35 + c.ph) * Math.min(s.w, s.h) * 0.006;
            const g = ctx.createRadialGradient(c.x + sway, c.y, 0, c.x + sway, c.y, c.rad);
            /* Листва не сплошная: у края она рвётся на отдельные
             * листья, поэтому альфа падает нелинейно */
            g.addColorStop(0, 'rgba(6,14,11,' + (c.a * 0.95).toFixed(3) + ')');
            g.addColorStop(0.45, 'rgba(5,12,10,' + (c.a * 0.78).toFixed(3) + ')');
            g.addColorStop(0.78, 'rgba(4,10,8,' + (c.a * 0.32).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(3,8,7,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(c.x + sway, c.y, c.rad, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawGround(s, t) {
        const { ctx, w, h } = s;

        /* Земля НЕ начинается резкой горизонтальной линией. Заливка
         * стартует выше кромки и первая треть градиента прозрачна:
         * поле уходит в туман леса, а не отрезано ножом. */
        const top = s.groundY - h * 0.10;
        const g = ctx.createLinearGradient(0, top, 0, h);
        g.addColorStop(0, 'rgba(20,34,26,0)');
        g.addColorStop(0.16, 'rgba(20,34,26,0.55)');
        g.addColorStop(0.30, 'rgba(24,40,30,0.92)');
        g.addColorStop(0.52, 'rgba(16,27,20,1)');
        g.addColorStop(0.78, 'rgba(10,18,13,1)');
        g.addColorStop(1, 'rgba(6,11,8,1)');
        ctx.fillStyle = g;
        ctx.fillRect(0, top, w, h - top);

        /* Мшистые пятна: земля не однотонная. Влажный мох холоднее
         * травы, а проплешины — теплее, от бурой подстилки. Пятна
         * дают цветовую глубину и не дают низу слипнуться в чёрное. */
        for (let i = 0; i < 16; i++) {
            const nx = (i + 0.35) / 16 + Math.sin(i * 4.1) * 0.03;
            const py = s.groundY + (h - s.groundY) * (0.18 + (i % 4) * 0.22);
            const rad = w * (0.07 + (i % 3) * 0.05);
            const warm = i % 3 === 0;
            const g2 = ctx.createRadialGradient(nx * w, py, 0, nx * w, py, rad);
            if (warm) {
                g2.addColorStop(0, 'rgba(52,38,20,' + (0.16 + (i % 2) * 0.06).toFixed(3) + ')');
                g2.addColorStop(1, 'rgba(52,38,20,0)');
            } else {
                g2.addColorStop(0, 'rgba(22,52,40,' + (0.13 + (i % 2) * 0.05).toFixed(3) + ')');
                g2.addColorStop(1, 'rgba(22,52,40,0)');
            }
            ctx.fillStyle = g2;
            ctx.fillRect(nx * w - rad, py - rad * 0.55, rad * 2, rad * 1.1);
        }

        /* Кромка поля: неровный край травы перед лесом. Пятна света и
         * тени вдоль кромки дают «стык» поля и леса без линии. */
        ctx.save();
        for (let i = 0; i < 14; i++) {
            const nx = (i + 0.5) / 14;
            const y = s.groundY + Math.sin(nx * 9.1) * h * 0.008;
            const rad = w * 0.055;
            const dark = i % 2 === 0;
            const g3 = ctx.createRadialGradient(nx * w, y, 0, nx * w, y, rad);
            g3.addColorStop(0, dark
                ? 'rgba(6,12,9,0.34)'
                : 'rgba(40,66,48,0.26)');
            g3.addColorStop(1, dark ? 'rgba(6,12,9,0)' : 'rgba(40,66,48,0)');
            ctx.fillStyle = g3;
            ctx.fillRect(nx * w - rad, y - rad * 0.7, rad * 2, rad * 1.4);
        }
        ctx.restore();
    },

    drawGrass(s, t) {
        const { ctx, h } = s;

        for (let i = 0; i < s.grass.length; i++) {
            const gr = s.grass[i];
            const baseY = s.groundY + h * 0.01 + gr.depth * h * 0.10;
            if (baseY > h * 1.02) continue;

            /* Ветер: трава качается, но не синхронно — фаза своя */
            const sway = Math.sin(t * 0.8 + gr.phase) * gr.h * 0.08;

            const a = 0.10 + gr.depth * 0.25;
            ctx.strokeStyle = 'rgba(' +
                Math.round(30 + gr.depth * 40) + ',' +
                Math.round(60 + gr.depth * 55) + ',' +
                Math.round(40 + gr.depth * 30) + ',' + a.toFixed(3) + ')';
            ctx.lineWidth = 0.7 + gr.depth * 1.6;
            ctx.lineCap = 'round';

            ctx.beginPath();
            ctx.moveTo(gr.x, baseY);
            ctx.quadraticCurveTo(
                gr.x + gr.lean * gr.h * 0.5 + sway * 0.4,
                baseY - gr.h * 0.55,
                gr.x + gr.lean * gr.h + sway,
                baseY - gr.h
            );
            ctx.stroke();

            /* Роса: капля на кончике. Она блестит, когда её задевает
             * свет светлячка, — отсюда мягкое мерцание по траве. */
            if (gr.dew > 0) {
                const dx = gr.x + gr.lean * gr.h + sway;
                const dy = baseY - gr.h;
                const tw = 0.4 + 0.6 * Math.sin(t * 1.4 + gr.phase);
                const da = gr.dew * tw * (0.18 + gr.depth * 0.35);
                if (da > 0.03) {
                    ctx.fillStyle = 'rgba(180,230,200,' + da.toFixed(3) + ')';
                    ctx.beginPath();
                    ctx.arc(dx, dy, 0.6 + gr.depth * 1.4, 0, SS.TAU);
                    ctx.fill();
                }
            }
        }
    },

    drawPollen(s, t, dt) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.pollen.length; i++) {
            const p = s.pollen[i];
            /* Пыльца всплывает: тёплый воздух от земли несёт её вверх */
            p.x += (p.vx + Math.sin(t * 0.6 + p.ph) * 3) * dt;
            p.y += p.vy * dt;

            /* Ушла за верх — вернулась снизу */
            if (p.y < h * 0.20) {
                p.y = h * (0.75 + Math.random() * 0.25);
                p.x = Math.random() * w;
            }
            if (p.x < -6) p.x = w + 6;
            else if (p.x > w + 6) p.x = -6;

            const a = p.a * (0.5 + 0.5 * Math.sin(t * 1.1 + p.ph));
            if (a < 0.02) continue;
            ctx.fillStyle = 'rgba(160,220,180,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.rad, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* Полёт. Направление берётся из шумового поля — так траектория
     * плавно меняется, но не повторяется. Плюс слабое притяжение к
     * центру поляны: светлячок не улетает за кадр и не отскакивает
     * от невидимой стены. */
    updateBugs(s, t, dt) {
        const { w, h } = s;
        const cxp = w * 0.5;
        const cyp = h * 0.58;

        for (let i = 0; i < s.bugs.length; i++) {
            const b = s.bugs[i];
            if (b.asleep) continue;

            /* Угол из шума: два значения поля дают вектор направления */
            const n1 = s.noise(b.seed, t * 0.16);
            const n2 = s.noise(b.seed + 37.4, t * 0.16 + 11);
            /* Плавно подмешиваем новое направление к старому, а не
             * назначаем сразу — иначе на каждом шаге рывок */
            const targetAng = Math.atan2(n2 - 0.5, n1 - 0.5);
            let diff = targetAng - b.ang;
            /* Нормализация в [-π, π]: без неё светлячок рванёт по
             * длинному пути вокруг */
            while (diff > Math.PI) diff -= SS.TAU;
            while (diff < -Math.PI) diff += SS.TAU;
            b.ang += diff * Math.min(1, dt * 1.6);

            /* Притяжение к центру: чем дальше, тем сильнее тянет */
            const dx = b.x - cxp;
            const dy = b.y - cyp;
            const dist = Math.hypot(dx, dy) + 1;
            const pullStrength = b.pull * 90 * (dist / Math.max(w, h)) ** 2;
            const pullX = -dx / dist * pullStrength;
            const pullY = -dy / dist * pullStrength;

            /* Скорость: непостоянна, светлячок то зависает, то
             * перелетает. Модуляция медленная. */
            const spd = b.speed * (0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 0.7 + b.seed)));

            b.x += (Math.cos(b.ang) * spd + pullX) * dt;
            b.y += (Math.sin(b.ang) * spd + pullY) * dt;

            /* Мягкая граница: у самого края направление заворачивается,
             * а не отражается. Отражение (ang = -ang) выглядит как
             * удар о стекло. */
            const m = Math.min(w, h) * 0.10;
            if (b.x < m) b.ang += (Math.random() * 0.6 + 0.2) * dt * 6;
            if (b.x > w - m) b.ang += (Math.random() * 0.6 + 0.2) * dt * 6;
            if (b.y < h * 0.22) b.ang += (Math.random() * 0.6 + 0.2) * dt * 6;
            if (b.y > h * 0.90) b.ang += (Math.random() * 0.6 + 0.2) * dt * 6;

            /* Вспышка. Не синус: импульс.Большую часть цикла — темно,
             * потом короткий подъём и затухание. */
            b.flashPh = (b.flashPh + b.flashSp * dt) % 1;
        }
    },

    /* Форма вспышки: 0..1. Держим отдельно от отрисовки, потому что
     * она же нужна для подсветки земли под светлячком. */
    flashLevel(b) {
        const p = b.flashPh;
        /* Первые 12% цикла — подъём, 28% — спад, остальное — тьма */
        if (p < 0.12) return SS.smoothstep(p / 0.12);
        if (p < 0.40) return 1 - SS.smoothstep((p - 0.12) / 0.28) * 0.92;
        return Math.max(0, 0.08 * (1 - (p - 0.40) / 0.60));
    },

    /* Ореол светлячка. Он же освещает всё вокруг: воздух, траву,
     * ствол за спиной. Поэтому сначала мягкое пятно, потом ядро. */
    drawBugGlow(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.bugs.length; i++) {
            const b = s.bugs[i];
            if (b.asleep) continue;

            const fl = this.flashLevel(b);
            if (fl < 0.02) continue;

            const rad = b.size * (7 + b.depth * 12);
            const a = fl * (0.16 + b.depth * 0.22);

            /* Два слоя: широкий холодный и узкий тёплый */
            SS.glow(ctx, b.x, b.y, rad * 2.4,
                SS.hsl(b.hue - 16, 85, 52, 0.9), a * 0.5);
            SS.glow(ctx, b.x, b.y, rad,
                SS.hsl(b.hue, 95, 68, 0.95), a);
        }
        ctx.restore();
    },

    drawBugCore(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.bugs.length; i++) {
            const b = s.bugs[i];

            /* Спящий светлячок всё равно виден — он тлеет. Полная
             * тьма в кадре выглядит как «светлячок пропал». */
            const fl = b.asleep ? 0.10 + 0.06 * Math.sin(t * 0.9 + b.seed) : this.flashLevel(b);
            if (fl < 0.02) continue;

            const r = b.size * (0.55 + fl * 0.45);

            /* Ядро почти белое: там плотность света максимальная.
             * Зелёный остаётся только на кромке. */
            ctx.fillStyle = SS.hsl(b.hue, 60 + fl * 35, 88 + fl * 10, Math.min(1, fl * 1.5));
            ctx.beginPath();
            ctx.arc(b.x, b.y, r, 0, SS.TAU);
            ctx.fill();

            /* Крылья: едва заметные светлые дуги по бокам. Только у
             * ближних — иначе кадр превращается в ёлочную гирлянду. */
            if (b.depth > 0.72 && fl > 0.35) {
                ctx.strokeStyle = 'rgba(200,240,200,' + (fl * 0.13).toFixed(3) + ')';
                ctx.lineWidth = 0.7;
                for (let k = 0; k < 2; k++) {
                    const side = k ? 1 : -1;
                    ctx.beginPath();
                    ctx.ellipse(b.x + side * r * 1.5, b.y,
                        r * 1.7, r * 0.5, side * 0.5, 0, SS.TAU);
                    ctx.stroke();
                }
            }
        }
        ctx.restore();
    }
});
