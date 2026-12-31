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
/* Geometric — изометрический мир неоновых фигур.
 *
 * Плоскость наклонена «изометрией»: узлы решётки проецируются на экран,
 * соединены тонкими линиями по осям X и Y. В каждом узле стоит фигура
 * (ромб, треугольник, шестиугольник), которая пульсирует, крутится вокруг
 * своей оси и переливается цветом. Вся решётка медленно вращается и дышит
 * масштабом; внизу кадра фигуры крупнее и контрастнее — это глубина.
 * Раз в ~10 с из центра расходится ударная волна с осколками.
 *
 * Слои: градиент глубины → пыль → решётка линий → фигуры → осколки →
 * bloom-слой свечения → виньетка.
 */

/** Базовые оттенки: жёлтый, циан, маджента. */
const HUES_GEOMETRIC = [48, 188, 307];

SS.start({
    title: 'Geometric',

    init(s) {
        s.random = SS.rng(31052025);

        // Слой свечения — половинное разрешение
        s.bloom = document.createElement('canvas');
        s.bloom.width = Math.max(2, Math.round(s.w / 2));
        s.bloom.height = Math.max(2, Math.round(s.h / 2));
        s.bloomCtx = s.bloom.getContext('2d');

        // Решётка: считаем так, чтобы узлы покрывали экран с запасом на поворот
        const TARGET = 900;
        const aspect = s.w / s.h;
        const cols = Math.max(14, Math.round(Math.sqrt(TARGET * aspect)));
        const rows = Math.max(11, Math.ceil(TARGET / cols));
        const cell = Math.max(
            (s.w * 1.55) / (cols * 0.866),
            (s.h * 1.55) / (rows * 0.5),
            24
        );
        s.grid = { cols: cols, rows: rows, cell: cell };

        // Предрасчёт узлов в мировых координатах изометрии
        s.nodes = [];
        s.points = new Float32Array(cols * rows * 2);
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const idx = r * cols + c;
                s.points[idx * 2] = (c - (cols - 1) * 0.5) * cell;
                s.points[idx * 2 + 1] = (r - (rows - 1) * 0.5) * cell;
                const zone = c / cols;
                s.nodes.push({
                    type: Math.floor(s.random() * 3),
                    sizeK: 0.22 + s.random() * 0.12,
                    // Запасной оттенок; фактический цвет считается по экранной X
                    hue: 186 + zone * 140,
                    phase: s.random() * SS.TAU,
                    pulse: 0.4 + s.random() * 0.8,
                    spin: (0.08 + s.random() * 0.4) * (s.random() > 0.5 ? 1 : -1),
                    tilt: s.random() * SS.TAU,
                    empty: s.random() > 0.90
                });
            }
        }

        // Экранные координаты текущего кадра — переиспользуемый буфер
        s.screen = new Float32Array(cols * rows * 3);

        // Пыль — самый дальний слой
        s.dust = [];
        const dustCount = Math.round((s.w * s.h) / 24000);
        for (let i = 0; i < dustCount; i++) {
            s.dust.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.4 + s.random() * 1.2,
                phase: s.random() * SS.TAU,
                speed: 0.15 + s.random() * 0.5
            });
        }

        s.shards = [];
        s.burstIndex = -1;
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* ---- Фон: глубина ---- */
        const bg = ctx.createLinearGradient(0, 0, 0, h);
        bg.addColorStop(0, '#05061a');
        bg.addColorStop(0.45, '#080820');
        bg.addColorStop(0.80, '#0c0a24');
        bg.addColorStop(1, '#04030d');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Общий источник света: три цветовые зоны совпадают с зонами фигур
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const aura = ctx.createRadialGradient(w * 0.5, h * 0.54, 0, w * 0.5, h * 0.54, Math.max(w, h) * 0.60);
        aura.addColorStop(0, 'rgba(46,32,92,0.28)');
        aura.addColorStop(0.45, 'rgba(22,18,56,0.13)');
        aura.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = aura;
        ctx.fillRect(0, 0, w, h);

        // Цветной туман по зонам: циан / маджента / жёлтый
        const breathA = 0.55 + 0.45 * Math.sin(t * 0.19);
        const zones = [[0.12, 186], [0.5, 302], [0.88, 48]];
        for (let i = 0; i < 3; i++) {
            const zx = w * zones[i][0];
            const zy = h * (0.40 + 0.18 * Math.sin(t * 0.11 + i * 2.1));
            const zr = Math.max(w, h) * (0.38 + 0.05 * Math.sin(t * 0.14 + i));
            const zg = ctx.createRadialGradient(zx, zy, 0, zx, zy, zr);
            zg.addColorStop(0, SS.hsl(zones[i][1], 90, 44, 0.26 * breathA));
            zg.addColorStop(0.5, SS.hsl(zones[i][1], 90, 34, 0.09 * breathA));
            zg.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = zg;
            ctx.fillRect(0, 0, w, h);
        }
        ctx.restore();

        /* ---- Пыль ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const a = 0.08 + 0.22 * (0.5 + 0.5 * Math.sin(t * d.speed + d.phase));
            ctx.fillStyle = 'rgba(150,190,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* ---- Волна взрыва ---- */
        const period = 10.5;
        const bp = (t % period) / period;
        const ringR = bp * 1.5;
        const ringFade = 1 - bp * 0.9;
        const cycleIndex = Math.floor(t / period);
        if (cycleIndex !== s.burstIndex) {
            s.burstIndex = cycleIndex;
            this.spawnShards(s);
        }
        this.updateShards(s);

        /* ---- Проекция решётки ---- */
        const cols = s.grid.cols;
        const rows = s.grid.rows;
        const cell = s.grid.cell;
        const ang = 0.32 + t * 0.040;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const breath = 1 + 0.03 * Math.sin(t * 0.24);
        const ox = w * 0.5;
        const oy = h * 0.5 + h * 0.02;
        const diag = Math.hypot(w, h);
        const pts = s.points;
        const scr = s.screen;

        for (let i = 0; i < cols * rows; i++) {
            const wx = pts[i * 2];
            const wy = pts[i * 2 + 1];
            // Изометрия: сжатие по X, сдвиг по Y
            const ix = (wx - wy) * 0.866;
            const iy = (wx + wy) * 0.5;
            scr[i * 3] = ox + (ix * ca - iy * sa) * breath;
            scr[i * 3 + 1] = oy + (ix * sa + iy * ca) * breath;
            scr[i * 3 + 2] = SS.clamp(scr[i * 3 + 1] / h, 0, 1);
        }

        /* ---- Решётка линий: по строкам и столбцам ---- */
        ctx.save();
        ctx.lineWidth = 1;
        for (let pass = 0; pass < 2; pass++) {
            for (let a = 0; a < (pass === 0 ? rows : cols); a++) {
                const len = pass === 0 ? cols : rows;
                ctx.beginPath();
                for (let b = 0; b < len; b++) {
                    const idx = pass === 0 ? a * cols + b : b * cols + a;
                    const x = scr[idx * 3];
                    const y = scr[idx * 3 + 1];
                    if (b === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                // Линии внизу ярче — плоскость «подсвечена» снизу
                const idxMid = pass === 0 ? a * cols + (cols >> 1) : (rows >> 1) * cols + a;
                const d = scr[idxMid * 3 + 2];
                ctx.strokeStyle = 'rgba(86,120,190,' + (0.05 + d * 0.13).toFixed(3) + ')';
                ctx.stroke();
            }
        }
        ctx.restore();

        /* ---- Фигуры ---- */
        s.bloomCtx.clearRect(0, 0, s.bloom.width, s.bloom.height);
        s.bloomCtx.globalCompositeOperation = 'lighter';

        const cellPx = cell * 0.866 * breath;
        for (let i = 0; i < cols * rows; i++) {
            const n = s.nodes[i];
            if (n.empty) continue;
            const x = scr[i * 3];
            const y = scr[i * 3 + 1];
            const depth = scr[i * 3 + 2];

            // Дальние узлы (верх) мельче и тусклее, ближние — крупнее
            const depthK = 0.30 + depth * 0.95;
            const cull = cellPx * 1.2 + 40;
            if (x < -cull || x > w + cull || y < -cull || y > h + cull) continue;

            const puls = 1 + 0.18 * Math.sin(t * n.pulse + n.phase);
            const dist = Math.hypot(x - ox, y - oy) / diag;
            const wave = Math.exp(-Math.pow((dist - ringR) / 0.05, 2)) * ringFade;

            const r = cell * n.sizeK * depthK * puls * (1 + wave * 0.9);
            if (r < 1.2) continue;
            const rot = n.tilt + t * n.spin;

            const alpha = SS.clamp((0.18 + depth * 0.55) * (1 - dist * 0.22) + wave * 0.6, 0, 1);
            // Оттенок по экранной X: циан слева → маджента в центре → жёлтый справа.
            // Три зоны с плавным переходом, плюс переливание фазой.
            const zone = x / w;
            const hue = (zone < 0.34 ? 186 : zone < 0.68 ? 302 : 46) + Math.sin(t * 0.4 + n.phase) * 14;
            const light = 44 + depth * 16 + wave * 20;

            shapePath(ctx, n.type, x, y, r, rot);
            ctx.strokeStyle = SS.hsl(hue, 100, Math.min(90, light + 24), Math.min(1, alpha));
            ctx.lineWidth = 1.1 + depth * 1.8 + wave * 1.4;
            ctx.stroke();

            // Очень прозрачная заливка грани
            ctx.fillStyle = SS.hsl(hue, 96, light * 0.45, 0.16 * alpha);
            ctx.fill();

            // Яркое ядро в узле — «источник света» фигуры
            if (r > 7) {
                ctx.fillStyle = SS.hsl(hue, 100, 82, 0.55 * alpha);
                ctx.beginPath();
                ctx.arc(x, y, Math.max(0.7, r * 0.10), 0, SS.TAU);
                ctx.fill();
            }

            // Внутренний повёрнутый контур — читается как объём
            if (r > 9) {
                shapePath(ctx, n.type, x, y, r * 0.48, rot * -1.4 + n.phase);
                ctx.strokeStyle = SS.hsl(hue + 14, 96, Math.min(90, light + 30), alpha * 0.40);
                ctx.lineWidth = 0.7 + depth * 0.7;
                ctx.stroke();
            }

            // Точка свечения в bloom-слой: узкий диск, размывается на композите
            if (depth > 0.45 || wave > 0.3) {
                const ba = (0.05 + wave * 0.30) * (0.35 + depth * 0.55);
                s.bloomCtx.fillStyle = SS.hsl(hue, 96, 62, ba);
                s.bloomCtx.beginPath();
                s.bloomCtx.arc(x * 0.5, y * 0.5, r * 0.9, 0, SS.TAU);
                s.bloomCtx.fill();
            }
        }

        s.bloomCtx.globalCompositeOperation = 'source-over';

        /* ---- Осколки взрыва ---- */
        this.drawShards(s, ox, oy);

        /* ---- Bloom ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(11 * s.quality) + 'px)';
        ctx.globalAlpha = 0.40;
        ctx.drawImage(s.bloom, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(2 * s.quality) + 'px)';
        ctx.globalAlpha = 0.22;
        ctx.drawImage(s.bloom, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- Ударное кольцо ---- */
        if (ringR < 1.5 && ringFade > 0.04) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.beginPath();
            ctx.arc(ox, oy, ringR * diag, 0, SS.TAU);
            ctx.strokeStyle = 'rgba(120,215,255,' + (0.09 * ringFade).toFixed(3) + ')';
            ctx.lineWidth = 1 + 4 * ringFade;
            ctx.stroke();
            ctx.restore();
        }

        SS.vignette(ctx, w, h, 0.84);
    },

    /** Осколки: ромбы и треугольники, вылетающие из центра волны. */
    spawnShards(s) {
        s.shards.length = 0;
        for (let i = 0; i < 46; i++) {
            const a = s.random() * SS.TAU;
            const sp = 110 + s.random() * 400;
            s.shards.push({
                x: 0,
                y: 0,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp * 0.60,
                r: 2.5 + s.random() * 9,
                rot: s.random() * SS.TAU,
                spin: (s.random() - 0.5) * 5,
                hue: HUES_GEOMETRIC[Math.floor(s.random() * HUES_GEOMETRIC.length)],
                life: 1,
                decay: 0.55 + s.random() * 0.6,
                type: Math.floor(s.random() * 3)
            });
        }
    },

    updateShards(s) {
        for (let i = s.shards.length - 1; i >= 0; i--) {
            const p = s.shards[i];
            p.x += p.vx * s.dt;
            p.y += p.vy * s.dt;
            p.vx *= Math.exp(-s.dt * 0.9);
            p.vy *= Math.exp(-s.dt * 0.9);
            p.rot += p.spin * s.dt;
            p.life -= s.dt * p.decay;
            if (p.life <= 0) s.shards.splice(i, 1);
        }
    },

    drawShards(s, ox, oy) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.shards.length; i++) {
            const p = s.shards[i];
            const a = Math.max(0, p.life);
            const x = ox + p.x;
            const y = oy + p.y;
            shapePath(ctx, p.type, x, y, p.r * (0.6 + a * 0.7), p.rot);
            ctx.strokeStyle = SS.hsl(p.hue, 100, 72, a * 0.85);
            ctx.lineWidth = 1.2;
            ctx.stroke();
            ctx.fillStyle = SS.hsl(p.hue, 100, 58, a * 0.16);
            ctx.fill();
            if (a > 0.3) {
                SS.glow(ctx, x, y, p.r * 4.5, SS.hsl(p.hue, 100, 60, 0.7), a * 0.16);
            }
        }
        ctx.restore();
    }
});

/** Контур фигуры по типу: 0 — ромб, 1 — треугольник, 2 — шестиугольник. */
function shapePath(ctx, type, x, y, r, rot) {
    ctx.beginPath();
    if (type === 0) {
        // Ромб (изометрический квадрат)
        const ca = Math.cos(rot);
        const sa = Math.sin(rot);
        const pts = [[0, -1], [0.6, 0], [0, 1], [-0.6, 0]];
        for (let i = 0; i < 4; i++) {
            const px = x + (pts[i][0] * ca - pts[i][1] * sa) * r;
            const py = y + (pts[i][0] * sa + pts[i][1] * ca) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
    } else if (type === 1) {
        // Треугольник
        for (let i = 0; i < 3; i++) {
            const a = rot + (i / 3) * SS.TAU - Math.PI * 0.5;
            const px = x + Math.cos(a) * r;
            const py = y + Math.sin(a) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
    } else {
        // Шестиугольник
        for (let i = 0; i < 6; i++) {
            const a = rot + (i / 6) * SS.TAU;
            const px = x + Math.cos(a) * r;
            const py = y + Math.sin(a) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
    }
}
