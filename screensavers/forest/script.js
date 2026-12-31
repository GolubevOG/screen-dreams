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
/* Forest — ночной лес в три плана, луна за стволами.
 *
 * Идея: не «набор ёлочек», а настоящая глубина. Лес строится слоями —
 * дальний (светлый, мелкий, съеденный дымкой), средний и ближний (почти
 * чёрный, крупный). Между слоями лежит туман: он и создаёт ощущение
 * расстояния, потому что воздух не бывает прозрачным.
 *
 * Крона не рисуется одним шаром: она собрана из десятков мелких комьев
 * листвы. Круг даёт гладкий силуэт и читается как гриб; сумма неровных
 * комьев — как настоящая листва, где видны просветы.
 *
 * Слои: небо → луна с ореолом → дальний лес → туман → средний лес →
 * туман → ближний лес → земля с травами → лучи света → светляки и
 * листья → виньетка.
 */
SS.start({
    title: 'Forest',

    init(s) {
        s.random = SS.rng(7777);
        s.noise = SS.makeNoise(2024);
        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    /** Геометрия леса зависит от размера окна — строим при resize. */
    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.layers) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Три плана. Чем ближе — тем темнее силуэт и крупнее ствол:
         * это воздушная перспектива, а не просто масштаб. */
        const specs = [
            { count: 12, height: 0.34, ground: 0.735, light: 26, sat: 16, alpha: 0.40, sway: 0.4, trunk: 0.8, puffs: 34, puffScale: 1 },
            { count: 8, height: 0.58, ground: 0.865, light: 15, sat: 20, alpha: 0.80, sway: 1.0, trunk: 1.0, puffs: 46, puffScale: 1 },
            { count: 2, height: 0.98, ground: 1.10, light: 5, sat: 24, alpha: 1.0, sway: 1.5, trunk: 1.9, puffs: 54, puffScale: 0.45 }
        ];

        s.layers = [];
        for (let li = 0; li < specs.length; li++) {
            const sp = specs[li];
            const trees = [];
            for (let i = 0; i < sp.count; i++) {
                /* Шаг по x с разбросом, чтобы стволы не стояли строем.
                 * Ближний план прижат к краям кадра: центр должен
                 * остаться открытым на лунную поляну, иначе крона
                 * превращается в чёрное пятно посреди экрана. */
                const slot = (i + 0.5) / sp.count;
                const x = li === 2
                    ? (i === 0 ? -w * 0.05 : w * 1.05)
                    : (slot + (r() - 0.5) * 0.9 / sp.count) * w * 1.20 - w * 0.10;
                const height = h * sp.height * (0.78 + r() * 0.48);
                const ground = h * sp.ground + (r() - 0.5) * h * 0.035;
                trees.push(this.buildTree(s, x, ground, height, sp, r, li));
            }
            s.layers.push({ spec: sp, trees: trees });
        }

        /* Лунный просвет: ни одно дерево среднего плана не должно
         * встать прямо перед луной — иначе диск режется кроной. */
        const mx = w * 0.74;
        const my = h * 0.19;
        s.moon = { x: mx, y: my, r: Math.min(w, h) * 0.048 };
        s.moonGap = { x: mx, halfW: w * 0.085, yTop: my - h * 0.04 };
        for (let li = 0; li < 2; li++) {
            const trees = s.layers[li].trees;
            for (let i = 0; i < trees.length; i++) {
                const tr = trees[i];
                const b = tr.box;
                /* Пересечение прямоугольника кроны с диском луны */
                const nearX = SS.clamp(s.moon.x, b.x0, b.x1);
                const nearY = SS.clamp(s.moon.y, b.y0, b.y1);
                const dist = Math.hypot(s.moon.x - nearX, s.moon.y - nearY);
                if (dist < s.moon.r * 2.6) {
                    /* Сдвигаем дерево в сторону от лунного диска */
                    const dir = (b.x0 + b.x1) * 0.5 < s.moon.x ? -1 : 1;
                    this.shiftTree(tr, dir * (s.moon.r * 2.6 - dist + w * 0.03));
                    tr.box = this.puffBox(tr.puffs);
                }
            }
        }

        /* Туманные полосы: медленно ползут вбок, живут между планами */
        s.mist = [];
        for (let i = 0; i < 9; i++) {
            s.mist.push({
                y: 0.58 + r() * 0.36,
                band: i % 2,
                speed: (0.003 + r() * 0.009) * (r() < 0.5 ? -1 : 1),
                height: 0.028 + r() * 0.055,
                alpha: 0.04 + r() * 0.08,
                phase: r() * SS.TAU
            });
        }

        /* Светляки: медленно блуждают у земли, вспыхивают по своей фазе */
        s.flies = [];
        for (let i = 0; i < 44; i++) {
            s.flies.push({
                x: r(),
                y: 0.60 + r() * 0.34,
                drift: 0.01 + r() * 0.03,
                phase: r() * SS.TAU,
                speed: 0.5 + r() * 1.4,
                size: 0.7 + r() * 1.6
            });
        }

        /* Опавшие листья: редкие тёплые искры среди холодной зелени */
        s.leaves = [];
        for (let i = 0; i < 32; i++) {
            s.leaves.push(this.newLeaf(s, true));
        }

        /* Травы на переднем плане */
        s.grass = [];
        for (let i = 0; i < 170; i++) {
            const x = r() * w;
            s.grass.push({
                x: x,
                y: h * (0.930 + r() * 0.085),
                len: h * (0.018 + r() * 0.052),
                lean: (r() - 0.5) * 0.9,
                phase: r() * SS.TAU
            });
        }
    },

    /**
     * Одно дерево: ось ствола с изгибом, ветви от оси, крона из комьев.
     * Всё хранится в экранных координатах — в кадре только sway.
     */
    buildTree(s, x, ground, height, spec, r, li) {
        const steps = 6;
        const lean = (r() - 0.5) * height * 0.15;
        const axis = [];
        for (let i = 0; i <= steps; i++) {
            const p = i / steps;
            /* Изгиб ствола: синус по высоте, максимум в середине */
            const bend = Math.sin(p * Math.PI) * lean * 0.6;
            axis.push({ x: x + lean * p + bend, y: ground - height * p });
        }

        const branches = [];
        const puffs = [];
        const branchCount = 3 + Math.floor(r() * 3);

        /* Крона растёт вдоль верхней половины ствола, а не висит
         * отдельным шаром над голым столбом. Поэтому комья листвы
         * сеются вокруг оси на отрезке p = 0.42..1.0. */
        const crownR = height * (0.20 + r() * 0.07);

        for (let b = 0; b < branchCount; b++) {
            const t = 0.44 + (b / branchCount) * 0.46 + r() * 0.05;
            const at = this.pointOn(axis, Math.min(0.97, t));
            const side = r() < 0.5 ? -1 : 1;
            /* Ветви растут вверх и в сторону: угол около -60° от горизонта */
            const ang = -1.10 + side * (0.34 + r() * 0.48);
            const len = height * (0.14 + r() * 0.14) * (1.10 - t * 0.40);
            const tipX = at.x + Math.cos(ang) * len;
            const tipY = at.y + Math.sin(ang) * len;
            branches.push({
                x0: at.x, y0: at.y, x1: tipX, y1: tipY,
                w: height * 0.012 * (1.3 - t * 0.7) * spec.trunk
            });

            /* Хвоя на ветви: узкая лапа у её конца */
            this.addBoughs(s, puffs, tipX, tipY, crownR * (0.42 + r() * 0.18),
                Math.round(spec.puffs * 0.16), r, spec.puffScale);
        }

        /* Крона хвойного дерева: ярусы лап. Широкая внизу, сходящая
         * на нет к верхушке. Каждая лапа — сильно сжатый эллипс,
         * наклонённый вниз, поэтому край силуэта зубчатый, а не
         * круглый. Это и отличает ель от облака. */
        const tiers = Math.max(7, Math.round(9 * spec.height / 0.58));
        for (let i = 0; i < tiers; i++) {
            const p = 0.24 + (i / (tiers - 1)) * 0.74;
            const at = this.pointOn(axis, Math.min(0.995, p));
            /* 1 у земли, 0 у верхушки */
            const taper = 1 - (p - 0.24) / 0.74;
            const tierR = crownR * (0.30 + taper * 0.85);
            this.addBoughs(s, puffs, at.x, at.y, tierR,
                Math.round(spec.puffs * 0.14) + 2, r, spec.puffScale);
        }

        /* Сортируем комья по y: сверху вниз, чтобы светлая подсветка
         * ложилась на верхнюю часть кроны, а не поверх всего */
        puffs.sort((a, b) => a.y - b.y);

        /* Просветы между листьями: берём случайные комья и делаем в них
         * маленькие тёмные дыры — сквозь крону видно небо */
        const gaps = [];
        for (let i = 0; i < 6; i++) {
            const base = puffs[Math.floor(r() * puffs.length)];
            gaps.push({
                x: base.x + (r() - 0.5) * base.r * 1.6,
                y: base.y + (r() - 0.3) * base.r * 1.2,
                r: base.r * (0.16 + r() * 0.22)
            });
        }

        return {
            axis: axis,
            width: Math.max(2.2, height * 0.030 * spec.trunk * (0.8 + r() * 0.5)),
            branches: branches,
            puffs: puffs,
            gaps: gaps,
            /* Габарит кроны — по нему проверяем, не встала ли она
             * перед лунным диском */
            box: this.puffBox(puffs),
            hue: 156 + r() * 26,
            light: spec.light + (r() - 0.5) * 4,
            sat: spec.sat,
            alpha: spec.alpha,
            sway: spec.sway,
            phase: r() * SS.TAU,
            front: li === 2
        };
    },

    /** Облако листвы: n комьев в эллипсе, плотнее к центру.
     *  Каждый комок не выходит за границу облака — иначе мелкие
     *  комья отрываются и висят в воздухе отдельными островками.
     *
     *  Размер комка намеренно небольшой: крупные круги дают гладкий
     *  силуэт, и крона читается как облако или брокколи. Мелкие
     *  комья с разным сжатием дают рваный край — это листва. */
    /** Ярус кроны: плотное тело плюс зубчатый край.
     *
     *  Голая россыпь узких лап читается как отдельные веточки в воздухе.
     *  Поэтому ярус состоит из двух частей: ядро из перекрывающихся
     *  кругов (силуэт сплошной) и лапы по периметру (край зубчатый).
     *  Лапа — сильно сжатый эллипс, направленный вдоль радиуса. */
    addBoughs(s, out, cx, cy, radius, n, r, scale) {
        const ps = scale === undefined ? 1 : scale;

        /* --- Ядро: круги, плотно набитые к центру --- */
        for (let i = 0; i < n * 2; i++) {
            const a = r() * SS.TAU;
            const pr = radius * (0.26 + r() * 0.20) * ps;
            const d = Math.sqrt(r()) * radius * 0.40;
            out.push({
                x: cx + Math.cos(a) * d,
                y: cy + Math.sin(a) * d * 0.52,
                r: pr,
                sq: 0.55 + r() * 0.30,
                rot: r() * Math.PI
            });
        }

        /* --- Край: лапы торчат наружу, задавая зубчатость --- */
        for (let i = 0; i < n; i++) {
            /* Равномерно по кругу — иначе край получается клочьями */
            const a = (i / n) * SS.TAU + (r() - 0.5) * 0.30;
            const d = radius * (0.55 + r() * 0.22);
            const len = radius * (0.30 + r() * 0.24) * ps;
            out.push({
                x: cx + Math.cos(a) * d,
                y: cy + Math.sin(a) * d * 0.55,
                r: len,
                sq: 0.24 + r() * 0.18,
                rot: a
            });
        }
    },

    pointOn(pts, t) {
        const total = pts.length - 1;
        const f = SS.clamp(t, 0, 1) * total;
        const i0 = Math.min(total - 1, Math.floor(f));
        const frac = f - i0;
        const a = pts[i0];
        const b = pts[i0 + 1];
        return { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac };
    },

    /** Прямоугольник, в который вписана вся листва дерева. */
    puffBox(puffs) {
        let x0 = Infinity;
        let x1 = -Infinity;
        let y0 = Infinity;
        let y1 = -Infinity;
        for (let i = 0; i < puffs.length; i++) {
            const p = puffs[i];
            if (p.x - p.r < x0) x0 = p.x - p.r;
            if (p.x + p.r > x1) x1 = p.x + p.r;
            if (p.y - p.r < y0) y0 = p.y - p.r;
            if (p.y + p.r > y1) y1 = p.y + p.r;
        }
        return { x0: x0, x1: x1, y0: y0, y1: y1 };
    },

    /** Сдвиг целого дерева по горизонтали — правим композицию после генерации. */
    shiftTree(tr, dx) {
        for (let i = 0; i < tr.axis.length; i++) tr.axis[i].x += dx;
        for (let i = 0; i < tr.branches.length; i++) {
            tr.branches[i].x0 += dx;
            tr.branches[i].x1 += dx;
        }
        for (let i = 0; i < tr.puffs.length; i++) tr.puffs[i].x += dx;
        for (let i = 0; i < tr.gaps.length; i++) tr.gaps[i].x += dx;
    },

    /** Луна: диск с кратерами и два ореола — воздух вокруг раскалён светом. */
    drawMoon(s, mx, my, mr, t) {
        const { ctx } = s;
        ctx.save();
        SS.glow(ctx, mx, my, mr * 14, 'rgba(120,190,175,0.95)', 0.15);
        SS.glow(ctx, mx, my, mr * 4.6, 'rgba(190,232,212,0.95)', 0.24);

        /* Диск рисуем в обычном режиме, а не lighter: иначе перекрытие
         * с ореолом выжигает центр в белое пятно без деталей. */
        const disc = ctx.createRadialGradient(mx - mr * 0.32, my - mr * 0.34, mr * 0.1, mx, my, mr);
        disc.addColorStop(0, '#fbfff2');
        disc.addColorStop(0.62, '#e2f2dc');
        disc.addColorStop(1, '#b6d4bd');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(mx, my, mr, 0, SS.TAU);
        ctx.fill();

        /* Кратеры: чуть темнее диска, смещены в нижнюю часть */
        ctx.save();
        ctx.beginPath();
        ctx.arc(mx, my, mr * 0.98, 0, SS.TAU);
        ctx.clip();
        for (let i = 0; i < 7; i++) {
            const a = i * 2.399 + 0.6;
            const d = mr * (0.16 + (i % 3) * 0.22);
            const cr = mr * (0.10 + (i % 4) * 0.055);
            ctx.fillStyle = 'rgba(150,186,160,' + (0.20 + (i % 3) * 0.07).toFixed(2) + ')';
            ctx.beginPath();
            ctx.arc(mx + Math.cos(a) * d, my + Math.sin(a) * d * 0.8, cr, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Тонкий ободок: луна отделяется от неба */
        ctx.strokeStyle = 'rgba(255,255,245,0.35)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(mx, my, mr * 0.99, 0, SS.TAU);
        ctx.stroke();
        ctx.restore();
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Небо: холодная ночь, у горизонта чуть теплее --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#040810');
        sky.addColorStop(0.30, '#08161f');
        sky.addColorStop(0.55, '#0c2430');
        sky.addColorStop(0.75, '#123026');
        sky.addColorStop(1, '#060f0c');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* --- Луна: диск и широкий ореол за деревьями --- */
        const mx = w * 0.74;
        const my = h * 0.19;
        const mr = Math.min(w, h) * 0.048;
        this.drawMoon(s, mx, my, mr, t);

        /* --- Звёздная пыль, чтобы небо не было пустым --- */
        ctx.save();
        for (let i = 0; i < 70; i++) {
            const sx = ((i * 0.61803) % 1) * w;
            const sy = ((i * 0.38619) % 1) * h * 0.52;
            const a = 0.08 + 0.20 * (0.5 + 0.5 * Math.sin(t * 1.4 + i * 2.1));
            ctx.fillStyle = 'rgba(210,240,230,' + a.toFixed(3) + ')';
            ctx.fillRect(sx, sy, 1.3, 1.3);
        }
        ctx.restore();

        /* --- Лес по планам, каждый план на своей земле и под своим туманом --- */
        const wind = Math.sin(t * 0.42) * 0.7 + Math.sin(t * 1.13 + 1.7) * 0.3;

        /* Дальняя дымка у горизонта: смягчает стык неба и земли, иначе
         * экран делится на две горизонтальные полосы по линейке */
        ctx.save();
        const hz = ctx.createLinearGradient(0, h * 0.52, 0, h * 0.74);
        hz.addColorStop(0, 'rgba(38,86,74,0)');
        hz.addColorStop(0.55, 'rgba(44,96,82,0.30)');
        hz.addColorStop(1, 'rgba(30,70,60,0)');
        ctx.fillStyle = hz;
        ctx.fillRect(0, h * 0.52, w, h * 0.24);
        ctx.restore();

        for (let li = 0; li < s.layers.length; li++) {
            const layer = s.layers[li];
            this.drawGround(s, layer.spec, li);
            this.drawLayer(s, layer, wind, li);
            if (li < s.layers.length - 1) this.drawMist(s, li);
        }

        /* --- Лучи света: пробиваются от луны сквозь кроны --- */
        this.drawShafts(s, mx, my, t);

        this.drawGrass(s, wind, t);
        this.drawFlies(s, t);
        this.drawLeaves(s, dt, wind);

        /* --- Туман у самой земли: склеивает лес с передним краем --- */
        const fog = ctx.createLinearGradient(0, h * 0.74, 0, h);
        fog.addColorStop(0, 'rgba(18,44,40,0)');
        fog.addColorStop(0.55, 'rgba(22,52,46,0.20)');
        fog.addColorStop(1, 'rgba(6,14,12,0.62)');
        ctx.fillStyle = fog;
        ctx.fillRect(0, h * 0.74, w, h * 0.26);

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Земля плана: полоса от подножий вниз, тон темнее самого дерева. */
    drawGround(s, spec, li) {
        const { ctx, w, h } = s;
        const y0 = spec.ground * h - h * 0.008;
        const grad = ctx.createLinearGradient(0, y0 - h * 0.06, 0, h);
        /* Верхняя кромка полупрозрачная: земля не обрывается в воздух,
         * а растворяется в тумане — иначе планы читаются как полки. */
        grad.addColorStop(0, SS.hsl(158, 16, Math.max(5, spec.light - 6), 0));
        grad.addColorStop(0.14, SS.hsl(158, 16, Math.max(5, spec.light - 6), spec.alpha * 0.8));
        grad.addColorStop(0.45, SS.hsl(168, 20, Math.max(3, spec.light * 0.42), 1));
        grad.addColorStop(1, SS.hsl(175, 24, 2, 1));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(0, y0 + h * 0.02);
        /* Кромка земли волнистая, а не по линейке */
        for (let i = 0; i <= 32; i++) {
            const x = (i / 32) * w;
            const y = y0 + Math.sin(i * 0.7 + li * 2.3) * h * 0.010
                - Math.sin(i * 0.23 + li) * h * 0.006;
            ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fill();
    },

    /** Все деревья одного плана одним проходом: стволы, ветви, крона. */
    drawLayer(s, layer, wind, li) {
        const { ctx, t } = s;
        const spec = layer.spec;

        for (let i = 0; i < layer.trees.length; i++) {
            const tr = layer.trees[i];
            const sway = Math.sin(t * 0.52 + tr.phase) * wind * 5 * tr.sway;

            ctx.save();
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';

            /* Ствол: трапеция по оси, шире у земли.
             * Рисуем ДО кроны — ветки и ствол входят в листву, а не
             * торчат поверх неё, как фонарные столбы. */
            const axis = tr.axis;
            const n = axis.length;
            ctx.beginPath();
            for (let k = 0; k < n; k++) {
                const p = k / (n - 1);
                const halfW = tr.width * (1 - p * 0.60) * 0.5;
                ctx.lineTo(axis[k].x + sway * p - halfW, axis[k].y);
            }
            for (let k = n - 1; k >= 0; k--) {
                const p = k / (n - 1);
                const halfW = tr.width * (1 - p * 0.60) * 0.5;
                ctx.lineTo(axis[k].x + sway * p + halfW, axis[k].y);
            }
            ctx.closePath();
            const trunkGrad = ctx.createLinearGradient(
                axis[0].x - tr.width, 0, axis[0].x + tr.width, 0
            );
            /* Ствол освещён с одной стороны — иначе он плоская палка */
            trunkGrad.addColorStop(0, SS.hsl(tr.hue, tr.sat, Math.max(2, tr.light * 0.45), tr.alpha));
            trunkGrad.addColorStop(0.66, SS.hsl(tr.hue, tr.sat, tr.light * 0.85, tr.alpha));
            trunkGrad.addColorStop(1, SS.hsl(tr.hue + 10, tr.sat, Math.min(38, tr.light * 1.35), tr.alpha));
            ctx.fillStyle = trunkGrad;
            ctx.fill();

            /* Кора: пара тёмных прожилок по стволу ближних деревьев */
            if (tr.front) {
                ctx.strokeStyle = SS.hsl(tr.hue, tr.sat + 10, 2, 0.55);
                ctx.lineWidth = Math.max(0.8, tr.width * 0.07);
                for (let k = 1; k < 4; k++) {
                    const off = (k / 4 - 0.5) * tr.width * 0.55;
                    ctx.beginPath();
                    for (let j = 0; j < n; j++) {
                        const p = j / (n - 1);
                        const xx = axis[j].x + sway * p + off;
                        if (j === 0) ctx.moveTo(xx, axis[j].y);
                        else ctx.lineTo(xx, axis[j].y);
                    }
                    ctx.stroke();
                }
            }

            /* Ветви — линии с той же толщиной, что и ствол у основания */
            ctx.strokeStyle = SS.hsl(tr.hue, tr.sat, Math.max(3, tr.light * 0.8), tr.alpha);
            for (let b = 0; b < tr.branches.length; b++) {
                const br = tr.branches[b];
                ctx.lineWidth = Math.max(0.7, br.w);
                ctx.beginPath();
                ctx.moveTo(br.x0 + sway * 0.5, br.y0);
                /* Лёгкий прогиб вниз: ветка держит вес листвы */
                ctx.quadraticCurveTo(
                    (br.x0 + br.x1) * 0.5 + sway * 0.8,
                    (br.y0 + br.y1) * 0.5 + br.w * 1.2,
                    br.x1 + sway * 1.1, br.y1
                );
                ctx.stroke();
            }

            /* Крона: комья листвы. Один путь на дерево — одна заливка,
             * силуэт получается рваным из-за перекрытия кругов.
             *
             * Заливаем не плоским цветом, а градиентом по всей кроне:
             * сверху листва ловит лунный свет, снизу уходит в темноту.
             * Подсвечивать каждый комок отдельно нельзя — получаются
             * правильные светлые круги, и крона читается как брокколи. */
            ctx.beginPath();
            let topY = Infinity;
            let botY = -Infinity;
            for (let c = 0; c < tr.puffs.length; c++) {
                const pf = tr.puffs[c];
                const pfY = pf.y + sway * 1.1;
                const pfX = pf.x + sway * 1.1;
                if (pfY - pf.r < topY) topY = pfY - pf.r;
                if (pfY + pf.r > botY) botY = pfY + pf.r;
                ctx.moveTo(pfX + pf.r, pfY);
                ctx.ellipse(pfX, pfY, pf.r, pf.r * pf.sq, pf.rot || 0, 0, SS.TAU);
            }
            const crownGrad = ctx.createLinearGradient(0, topY, 0, botY);
            crownGrad.addColorStop(0, SS.hsl(tr.hue + 22, Math.min(80, tr.sat + 26), Math.min(72, tr.light * 2.5), tr.alpha));
            crownGrad.addColorStop(0.45, SS.hsl(tr.hue + 6, tr.sat + 6, tr.light * 1.15, tr.alpha));
            crownGrad.addColorStop(1, SS.hsl(tr.hue - 6, tr.sat, Math.max(2, tr.light * 0.5), tr.alpha));
            ctx.fillStyle = crownGrad;
            ctx.fill();

            /* Просветы: редкие тёмные пятна внутри кроны — листва не стена */
            if (!tr.front) {
                ctx.fillStyle = SS.hsl(tr.hue - 4, tr.sat, Math.max(2, tr.light * 0.42), tr.alpha * 0.55);
                ctx.beginPath();
                for (let c = 0; c < tr.gaps.length; c++) {
                    const gp = tr.gaps[c];
                    const gx = gp.x + sway * 1.1;
                    ctx.moveTo(gx + gp.r, gp.y);
                    ctx.ellipse(gx, gp.y, gp.r, gp.r * 0.8, 0.4, 0, SS.TAU);
                }
                ctx.fill();
            }

            ctx.restore();
        }
    },

    /** Полоса тумана между планами: медленно течёт вбок.
     *  Основа — радиальный градиент: у эллипса видна резкая кромка,
     *  а туман должен не иметь границы вообще. */
    drawMist(s, li) {
        const { ctx, w, h, t } = s;

        for (let i = 0; i < s.mist.length; i++) {
            const m = s.mist[i];
            /* Полосы делятся на два яруса между планами */
            if (m.band !== li % 2) continue;

            const y = m.y * h;
            const rx = w * (0.42 + (i % 3) * 0.14);
            const ry = m.height * h * 1.6;
            const drift = ((t * m.speed + m.phase) % 1.8) - 0.4;
            const x = drift * w + w * 0.2;

            const grad = ctx.createRadialGradient(x, y, 0, x, y, rx);
            grad.addColorStop(0, 'rgba(158,212,196,' + (m.alpha * 1.1).toFixed(3) + ')');
            grad.addColorStop(0.45, 'rgba(150,205,190,' + (m.alpha * 0.62).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(150,205,190,0)');
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(1, ry / rx);
            ctx.translate(-x, -y);
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(x, y, rx, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
    },

    /** Лучи: длинные наклонные клинья аддитивного света из-за крон. */
    drawShafts(s, mx, my, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < 8; i++) {
            const spread = (i - 3.5) * 0.17 + Math.sin(t * 0.11 + i * 1.7) * 0.035;
            const len = Math.max(w, h) * 1.2;
            const ex = mx + Math.sin(spread) * len;
            const ey = my + Math.cos(spread) * len;
            const halfW = Math.max(w, h) * (0.012 + (i % 3) * 0.011);
            const a = 0.038 * (0.55 + 0.45 * Math.sin(t * 0.5 + i));

            const dx = ex - mx;
            const dy = ey - my;
            const norm = Math.hypot(dx, dy) || 1;
            const px = (-dy / norm) * halfW;
            const py = (dx / norm) * halfW;

            const grad = ctx.createLinearGradient(mx, my, ex, ey);
            grad.addColorStop(0, 'rgba(196,240,215,' + (a * 1.5).toFixed(3) + ')');
            grad.addColorStop(0.45, 'rgba(170,230,205,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(140,210,190,0)');

            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.moveTo(mx + px * 0.35, my + py * 0.35);
            ctx.lineTo(ex + px * 2.6, ey + py * 2.6);
            ctx.lineTo(ex - px * 2.6, ey - py * 2.6);
            ctx.lineTo(mx - px * 0.35, my - py * 0.35);
            ctx.closePath();
            ctx.fill();
        }
        ctx.restore();
    },

    /** Травы: тонкие стебли, гнутся общим ветром сильнее у верхушек. */
    drawGrass(s, wind, t) {
        const { ctx } = s;
        ctx.save();
        ctx.lineCap = 'round';

        for (let d = 0; d < 2; d++) {
            ctx.strokeStyle = SS.hsl(152 + d * 12, 30, d === 0 ? 6 : 11, d === 0 ? 0.9 : 0.7);
            ctx.lineWidth = d === 0 ? 2.6 : 1.4;
            ctx.beginPath();
            for (let i = 0; i < s.grass.length; i++) {
                if ((i % 3 === 0) !== (d === 0)) continue;
                const g = s.grass[i];
                const bend = Math.sin(t * 0.8 + g.phase) * 0.30 * wind + g.lean * 0.25;
                ctx.moveTo(g.x, g.y);
                ctx.quadraticCurveTo(
                    g.x + bend * g.len * 0.5,
                    g.y - g.len * 0.6,
                    g.x + bend * g.len * 1.7,
                    g.y - g.len
                );
            }
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Светляки: точка плюс маленький ореол, яркость — по своей фазе. */
    drawFlies(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.flies.length; i++) {
            const f = s.flies[i];
            const x = (f.x + Math.sin(t * f.drift * 6 + f.phase) * 0.05) * w;
            const y = (f.y + Math.cos(t * f.drift * 4.3 + f.phase * 1.7) * 0.035) * h;
            const pulse = 0.5 + 0.5 * Math.sin(t * f.speed + f.phase);
            const a = 0.08 + pulse * 0.82;
            if (a < 0.12) continue;

            SS.glow(ctx, x, y, f.size * 9, 'rgba(230,255,180,1)', a * 0.28);
            ctx.fillStyle = 'rgba(250,255,215,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, f.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    newLeaf(s, initial) {
        const r = s.random;
        const { w, h } = s;
        return {
            x: r() * w,
            y: initial ? r() * h : -h * 0.05,
            size: Math.min(w, h) * (0.004 + r() * 0.006),
            vy: Math.min(w, h) * (0.020 + r() * 0.030),
            vx: Math.min(w, h) * (0.006 + r() * 0.018),
            rot: r() * SS.TAU,
            spin: (r() - 0.5) * 2.2,
            sway: r() * SS.TAU,
            hue: 18 + r() * 34,
            alpha: 0.35 + r() * 0.45
        };
    },

    /** Сухой лист падает медленнее камня: парусность и рыскание. */
    drawLeaves(s, dt, wind) {
        const { ctx, w, h } = s;
        ctx.save();

        for (let i = 0; i < s.leaves.length; i++) {
            const l = s.leaves[i];
            l.y += l.vy * dt;
            l.sway += dt * 1.6;
            l.x += (l.vx + Math.sin(l.sway) * l.vy * 0.75 + wind * 6) * dt;
            l.rot += l.spin * dt;

            if (l.y > h * 1.05 || l.x > w * 1.05 || l.x < -w * 0.05) {
                s.leaves[i] = this.newLeaf(s, false);
                continue;
            }

            const flat = Math.abs(Math.cos(l.sway * 0.7));
            ctx.save();
            ctx.translate(l.x, l.y);
            ctx.rotate(l.rot);
            ctx.scale(0.25 + flat * 0.75, 1);
            ctx.fillStyle = SS.hsl(l.hue, 55, 42 + flat * 22, l.alpha * (0.45 + flat * 0.55));
            ctx.beginPath();
            ctx.moveTo(0, -l.size);
            ctx.quadraticCurveTo(l.size * 0.9, 0, 0, l.size);
            ctx.quadraticCurveTo(-l.size * 0.9, 0, 0, -l.size);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();
    }
});
