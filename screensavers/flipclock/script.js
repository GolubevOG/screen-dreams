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
/* Flip Clock — механическое табло с перекидывающимися карточками.
 *
 * Слои: тёмная комната с двумя цветными подсветками → пыль → ряд карточек
 * (каждая — две половины с тёмным швом) → анимация переворота: верхняя
 * половина старой цифры схлопывается к шву, затем снизу разворачивается
 * новая → двоеточия с мерцанием → световое пятно на «полу» → зерно.
 *
 * Время настоящее. Переворот запускается в момент смены цифры и длится
 * 0.62 с; прогресс считается от s.t, поэтому анимация не зависит от FPS.
 */
SS.start({
    title: 'Flip Clock',

    init(s) {
        s.random = SS.rng(20250425);

        // Пылинки в воздухе перед табло
        s.dust = [];
        for (let i = 0; i < 190; i++) {
            const near = i > 130;
            s.dust.push({
                x: s.random(),
                y: s.random(),
                r: near ? 0.8 + s.random() * 1.8 : 0.4 + s.random() * 1.0,
                a: near ? 0.10 + s.random() * 0.22 : 0.04 + s.random() * 0.12,
                vx: (s.random() - 0.5) * (near ? 0.014 : 0.005),
                vy: -(0.003 + s.random() * (near ? 0.014 : 0.006)),
                phase: s.random() * SS.TAU,
                speed: 0.5 + s.random() * 1.5,
                // Цвет пыли: бирюза → белый → фиолет
                hue: s.random() < 0.5 ? 186 : s.random() < 0.6 ? 275 : 205
            });
        }

        // Зерно
        const tile = document.createElement('canvas');
        tile.width = 128;
        tile.height = 128;
        const tc = tile.getContext('2d');
        const img = tc.createImageData(128, 128);
        for (let i = 0; i < img.data.length; i += 4) {
            img.data[i] = 90 + s.random() * 120;
            img.data[i + 1] = 90 + s.random() * 120;
            img.data[i + 2] = 90 + s.random() * 120;
            img.data[i + 3] = 255;
        }
        tc.putImageData(img, 0, 0);
        s.grain = s.ctx.createPattern(tile, 'repeat');

        // Шесть слотов: ЧЧ ММ СС
        const now = new Date();
        const str = this.timeString(now);
        s.slots = [];
        for (let i = 0; i < 6; i++) {
            s.slots.push({ from: str[i], to: str[i], t0: -100, p: 1 });
        }
    },

    timeString(now) {
        return (
            String(now.getHours()).padStart(2, '0') +
            String(now.getMinutes()).padStart(2, '0') +
            String(now.getSeconds()).padStart(2, '0')
        );
    },

    /** Длительность переворота в секундах. */
    FLIP: 0.26,

    frame(s) {
        const now = new Date();
        const str = this.timeString(now);

        for (let i = 0; i < 6; i++) {
            const slot = s.slots[i];
            if (slot.to !== str[i]) {
                slot.from = slot.to;
                slot.to = str[i];
                slot.t0 = s.t;
            }
            slot.p = SS.clamp((s.t - slot.t0) / this.FLIP, 0, 1);
        }

        const L = this.layout(s);

        this.drawRoom(s);
        this.drawDust(s);
        this.drawFloor(s, L);

        for (let i = 0; i < 8; i++) {
            const item = L.items[i];
            if (item.kind === 'card') {
                const slot = s.slots[item.slot];
                this.drawCard(s, item.x, L.y, L.cardW, L.cardH, slot.from, slot.to, slot.p);
            } else {
                this.drawColon(s, item.x, L.y, item.w, L.cardH);
            }
        }

        this.drawLabels(s, L);
        this.drawDate(s, L, now);
        this.drawGrain(s);
        SS.vignette(s.ctx, s.w, s.h, 0.86);
    },

    /** Раскладка: карточки и двоеточия одной строкой, по центру экрана. */
    layout(s) {
        const u = Math.min((s.w * 0.88) / 7.22, (s.h * 0.44) / 1.34);
        const cardW = u;
        const cardH = u * 1.34;
        const gap = u * 0.06;
        const colonW = u * 0.40;
        const widths = [cardW, cardW, colonW, cardW, cardW, colonW, cardW, cardW];
        let total = 0;
        for (let i = 0; i < widths.length; i++) total += widths[i];
        total += gap * (widths.length - 1);

        const startX = (s.w - total) * 0.5;
        const items = [];
        let x = startX;
        for (let i = 0; i < widths.length; i++) {
            const isColon = i === 2 || i === 5;
            items.push({
                x: x,
                w: widths[i],
                kind: isColon ? 'colon' : 'card',
                // Слоты цифр идут подряд: 0..5 без двоеточий
                slot: isColon ? -1 : i < 2 ? i : i < 5 ? i - 1 : i - 2
            });
            x += widths[i] + gap;
        }

        return { y: s.h * 0.46 - cardH * 0.5, cardW: cardW, cardH: cardH, items: items };
    },

    drawRoom(s) {
        const { ctx, w, h } = s;

        const bg = ctx.createRadialGradient(w * 0.5, h * 0.44, 0, w * 0.5, h * 0.44, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#141a30');
        bg.addColorStop(0.4, '#0b1020');
        bg.addColorStop(1, '#04060e');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Цветной свет: бирюза слева, фиолет справа
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const breathe = 0.85 + 0.15 * Math.sin(s.t * 0.32);
        SS.glow(ctx, w * 0.22, h * 0.28, Math.min(w, h) * 0.72, 'rgba(30,140,190,1)', 0.13 * breathe);
        SS.glow(ctx, w * 0.80, h * 0.62, Math.min(w, h) * 0.68, 'rgba(120,60,190,1)', 0.11 * breathe);
        SS.glow(ctx, w * 0.5, h * 0.44, Math.min(w, h) * 0.46, 'rgba(70,180,220,1)', 0.07 * breathe);
        SS.glow(ctx, w * 0.62, h * 0.10, Math.min(w, h) * 0.44, 'rgba(190,50,150,1)', 0.09 * breathe);
        SS.glow(ctx, w * 0.10, h * 0.86, Math.min(w, h) * 0.46, 'rgba(30,90,210,1)', 0.09 * breathe);
        ctx.restore();

        // Диагональная цветовая вуаль — чтобы фон не сливался в один тон
        const veil = ctx.createLinearGradient(0, h, w, 0);
        veil.addColorStop(0, 'rgba(24,52,120,0.24)');
        veil.addColorStop(0.35, 'rgba(20,34,66,0.06)');
        veil.addColorStop(0.7, 'rgba(70,30,90,0.12)');
        veil.addColorStop(1, 'rgba(24,84,110,0.18)');
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, w, h);
    },

    /** Карточка: фон двух половин + цифры + переворот. */
    drawCard(s, x, y, w, h, from, to, p) {
        const ctx = s.ctx;
        const cx = x + w * 0.5;
        const cy = y + h * 0.5;
        const rad = h * 0.075;
        const fs = h * 0.88;

        // Тень под карточкой
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.6)';
        ctx.shadowBlur = h * 0.16;
        ctx.shadowOffsetY = h * 0.05;
        this.roundRect(ctx, x, y, w, h, rad);
        ctx.fillStyle = '#0a0e1a';
        ctx.fill();
        ctx.restore();

        // Фон верхней половины (светлее) и нижней (темнее)
        ctx.save();
        this.roundRect(ctx, x, y, w, h, rad);
        ctx.clip();

        const topBg = ctx.createLinearGradient(x, y, x, cy);
        topBg.addColorStop(0, '#28324e');
        topBg.addColorStop(1, '#1a2238');
        ctx.fillStyle = topBg;
        ctx.fillRect(x, y, w, h * 0.5);

        const botBg = ctx.createLinearGradient(x, cy, x, y + h);
        botBg.addColorStop(0, '#161d30');
        botBg.addColorStop(1, '#101525');
        ctx.fillStyle = botBg;
        ctx.fillRect(x, cy, w, h * 0.5);
        ctx.restore();

        if (p < 0.5) {
            // Фаза A: сверху уже видна новая цифра, старый верхний клапан
            // падает к шву и в тени становится темнее.
            this.clipHalf(s, x, y, w, h, 'top');
            this.paintDigit(s, to, cx, cy, fs, 1);
            s.ctx.restore();

            this.clipHalf(s, x, y, w, h, 'bottom');
            this.paintDigit(s, from, cx, cy, fs, 1);
            s.ctx.restore();

            const t = p * 2;
            this.clipHalf(s, x, y, w, h, 'top');
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(1, Math.max(0.02, 1 - t));
            this.paintDigit(s, from, 0, 0, fs, 1);
            ctx.restore();
            // Клапан уходит из света: чем ближе к шву, тем темнее
            ctx.fillStyle = 'rgba(3,6,14,' + (0.10 + t * 0.62).toFixed(3) + ')';
            ctx.fillRect(x, y, w, h * 0.5);
            s.ctx.restore();
        } else {
            // Фаза B: верхний клапан уже лёг, снизу открыта НОВАЯ цифра,
            // а поверх неё падает старая нижняя створка. Раньше здесь было
            // наоборот — новая цифра сжималась поверх старой, и старая
            // торчала из-под неё обрывками.
            this.clipHalf(s, x, y, w, h, 'top');
            this.paintDigit(s, to, cx, cy, fs, 1);
            s.ctx.restore();

            // Нижняя половина: сначала новая цифра, она уже открыта
            this.clipHalf(s, x, y, w, h, 'bottom');
            this.paintDigit(s, to, cx, cy, fs, 1);
            s.ctx.restore();

            // Старая нижняя створка падает к зрителю и сжимается к шву
            const t = (p - 0.5) * 2;
            this.clipHalf(s, x, y, w, h, 'bottom');
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(1, Math.max(0.02, 1 - t));
            this.paintDigit(s, from, 0, 0, fs, 1);
            ctx.restore();
            // Створка ещё затеняет открытую цифру, к концу падения светлеет
            ctx.fillStyle = 'rgba(3,6,14,' + ((1 - t) * 0.42).toFixed(3) + ')';
            ctx.fillRect(x, cy, w, h * 0.5);
            s.ctx.restore();
        }

        // Тёмный шов посередине
        ctx.fillStyle = 'rgba(0,0,0,0.85)';
        ctx.fillRect(x, cy - Math.max(1, h * 0.004), w, Math.max(2, h * 0.008));

        // Внутренняя рамка и верхний блик
        ctx.save();
        this.roundRect(ctx, x, y, w, h, rad);
        ctx.strokeStyle = 'rgba(150,205,255,0.13)';
        ctx.lineWidth = Math.max(1, h * 0.008);
        ctx.stroke();

        const shine = ctx.createLinearGradient(x, y, x, y + h);
        shine.addColorStop(0, 'rgba(190,230,255,0.10)');
        shine.addColorStop(0.5, 'rgba(190,230,255,0)');
        ctx.fillStyle = shine;
        ctx.fill();
        ctx.restore();
    },

    /** Обрезка по половине карточки. Каждый вызов требует ctx.restore(). */
    clipHalf(s, x, y, w, h, half) {
        const ctx = s.ctx;
        ctx.save();
        ctx.beginPath();
        if (half === 'top') ctx.rect(x, y, w, h * 0.5);
        else ctx.rect(x, y + h * 0.5, w, h * 0.5);
        ctx.clip();
    },

    /** Цифра с аддитивным свечением и вертикальным градиентом заливки. */
    paintDigit(s, char, cx, cy, fs, alpha) {
        const ctx = s.ctx;
        ctx.font = 'bold ' + fs.toFixed(1) + 'px "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = alpha * 0.22;
        ctx.fillStyle = '#1e9dc4';
        ctx.fillText(char, cx, cy + fs * 0.02);
        ctx.globalAlpha = alpha * 0.14;
        ctx.fillText(char, cx, cy + fs * 0.02);
        ctx.restore();

        // Градиент по высоте цифры: холодный верх → светлый центр → бирюзовый низ
        const grad = ctx.createLinearGradient(cx, cy - fs * 0.45, cx, cy + fs * 0.45);
        grad.addColorStop(0, '#a8f4ff');
        grad.addColorStop(0.35, '#63e9ff');
        grad.addColorStop(0.72, '#3fd0ec');
        grad.addColorStop(1, '#2ba8c8');

        ctx.globalAlpha = alpha;
        ctx.fillStyle = grad;
        ctx.fillText(char, cx, cy + fs * 0.02);
        ctx.globalAlpha = 1;
    },

    drawColon(s, x, y, w, h) {
        const ctx = s.ctx;
        const cx = x + w * 0.5;
        // Мигание: ярко в первую половину секунды
        const blink = 0.32 + 0.68 * SS.smoothstep(Math.sin(s.t * Math.PI) * 0.5 + 0.5);
        const r = w * 0.24;

        for (let i = 0; i < 2; i++) {
            const cy = y + h * (i === 0 ? 0.34 : 0.66);
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, cx, cy, r * 3.2, 'rgba(90,220,255,1)', 0.28 * blink);
            ctx.restore();

            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, SS.TAU);
            ctx.fillStyle = 'rgba(120,238,255,' + (0.55 + 0.45 * blink).toFixed(3) + ')';
            ctx.fill();
        }
    },

    drawLabels(s, L) {
        const ctx = s.ctx;
        const names = ['ЧАСЫ', 'МИНУТЫ', 'СЕКУНДЫ'];
        const pairs = [0, 3, 6];
        const y = L.y + L.cardH + L.cardH * 0.14;

        for (let i = 0; i < 3; i++) {
            const a = L.items[pairs[i]];
            const b = L.items[pairs[i] + 1];
            this.spacedText(ctx, names[i], (a.x + b.x + b.w) * 0.5, y, L.cardH * 0.075, 'rgba(130,186,220,0.55)');
        }
    },

    drawDate(s, L, now) {
        const ctx = s.ctx;
        const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
            'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
        const days = ['воскресенье', 'понедельник', 'вторник', 'среда',
            'четверг', 'пятница', 'суббота'];
        const text = days[now.getDay()] + ', ' + now.getDate() + ' ' + months[now.getMonth()];
        const y = L.y + L.cardH + L.cardH * 0.30;
        this.spacedText(ctx, text.toUpperCase(), s.w * 0.5, y, L.cardH * 0.062, 'rgba(110,150,186,0.42)');
    },

    /** Мягкое световое пятно под табло — намёк на пол. */
    drawFloor(s, L) {
        const ctx = s.ctx;
        const cy = L.y + L.cardH * 1.12;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.translate(s.w * 0.5, cy);
        ctx.scale(1, 0.14);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, s.w * 0.42);
        g.addColorStop(0, 'rgba(60,190,235,0.16)');
        g.addColorStop(0.55, 'rgba(40,120,200,0.07)');
        g.addColorStop(1, 'rgba(20,60,140,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, s.w * 0.42, 0, SS.TAU);
        ctx.fill();
        ctx.restore();
    },

    drawDust(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const x = (((d.x + d.vx * t) % 1) + 1) % 1 * w;
            const y = (((d.y + d.vy * t) % 1) + 1) % 1 * h;
            const tw = 0.4 + 0.6 * Math.sin(t * d.speed + d.phase);
            ctx.beginPath();
            ctx.arc(x, y, d.r, 0, SS.TAU);
            ctx.fillStyle = SS.hsl(d.hue, 75, 72, d.a * tw);
            ctx.fill();
        }
        ctx.restore();
    },

    drawGrain(s) {
        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = 0.09;
        ctx.fillStyle = s.grain;
        ctx.fillRect(0, 0, s.w, s.h);
        ctx.restore();
    },

    spacedText(ctx, text, cx, y, size, color) {
        ctx.font = size.toFixed(1) + 'px "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = color;
        const track = size * 0.55;
        let total = 0;
        for (let i = 0; i < text.length; i++) total += ctx.measureText(text[i]).width + track;
        total -= track;
        let x = cx - total / 2;
        for (let i = 0; i < text.length; i++) {
            const wch = ctx.measureText(text[i]).width;
            ctx.fillText(text[i], x + wch / 2, y);
            x += wch + track;
        }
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
