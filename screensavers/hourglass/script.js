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
/* Hourglass — песочные часы.
 *
 * Слои (сзади вперёд):
 *   1. фон: тёплый радиальный градиент, дышащий отсвет от песка, зерно
 *   2. дальний ореол за колбой, светящийся сквозь стекло
 *   3. песок: нижний конус (растёт), верхний (пустеет), струйка в горле
 *   4. стекло: контур, блики по кромкам, внутренний отблеск
 *   5. деревянные стойки сверху и снизу
 *   6. мелкое время под часами, виньетка
 *
 * Пересыпание зациклено: один цикл длится CYCLE секунд, за которые песок
 * полностью перетекает сверху вниз; затем часы переворачиваются (плавный
 * поворот на 180°) и цикл начинается заново. Текущее время реальное.
 */
SS.start({
    title: 'Hourglass',

    /* Длительность одного цикла пересыпания, секунды */
    CYCLE: 24,

    init(s) {
        s.random = SS.rng(48151623);
        s.noise = SS.makeNoise(6161);

        // Цикл стартует не с нуля: пусть на первом кадре уже половина песка
        // внизу, чтобы экран не был пустым (пункт 8 планки).
        s.phase = 0.38;

        // Зёрна песка — детерминированно, чтобы не мерцали
        s.grains = [];
        const n = 220;
        for (let i = 0; i < n; i++) {
            s.grains.push({
                a: s.random() * SS.TAU,
                r: s.random(),
                s: 0.4 + s.random() * 1.5,
                ph: s.random() * SS.TAU,
                sp: 0.6 + s.random() * 2.2
            });
        }

        // Летящие пылинки-песчинки в воздухе (ближний слой)
        s.floating = [];
        for (let i = 0; i < 60; i++) {
            s.floating.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.5 + s.random() * 1.4,
                vy: 2 + s.random() * 9,
                phase: s.random() * SS.TAU
            });
        }

        // Стекло собрано из готового градиента — пересоздать его дёшево,
        // но лучше хранить заливку как offscreen, чтобы не строить в цикле
        this.buildGrain(s);
    },

    /* ------------------------------------------------------------------ */
    /* Текстура                                                            */
    /* ------------------------------------------------------------------ */

    buildGrain(s) {
        const tw = 320;
        const th = 180;
        s.grain = document.createElement('canvas');
        s.grain.width = tw;
        s.grain.height = th;
        const gc = s.grain.getContext('2d');
        const img = gc.createImageData(tw, th);
        const nodes = [
            { x: 0.44, y: 0.50, hue: 38, r: 0.70, p: 1.0 },
            { x: 0.88, y: 0.18, hue: 18, r: 0.50, p: 0.72 },
            { x: 0.12, y: 0.84, hue: 260, r: 0.52, p: 0.62 },
            { x: 0.62, y: 0.96, hue: 46, r: 0.42, p: 0.68 }
        ];
        for (let y = 0; y < th; y++) {
            for (let x = 0; x < tw; x++) {
                const u = x / tw;
                const v = y / th;
                const n = s.noise.fbm(u * 5.0, v * 4.2, 4, 2.2, 0.56);
                const m = s.noise(u * 36, v * 32);
                let sr = 0;
                let sg = 0;
                let sb = 0;
                let wsum = 0;
                for (let k = 0; k < nodes.length; k++) {
                    const nd = nodes[k];
                    const dx = u - nd.x;
                    const dy = v - nd.y;
                    const d2 = (dx * dx + dy * dy) / (nd.r * nd.r);
                    const wt = Math.exp(-d2 * 2.1) * nd.p;
                    const hue = (nd.hue * Math.PI) / 180;
                    sr += Math.cos(hue) * wt;
                    sg += Math.cos(hue - 2.094) * wt;
                    sb += Math.cos(hue - 4.188) * wt;
                    wsum += wt;
                }
                if (wsum < 1e-4) wsum = 1;
                const cr = 0.5 + 0.5 * (sr / wsum);
                const cg = 0.5 + 0.5 * (sg / wsum);
                const cb = 0.5 + 0.5 * (sb / wsum);
                const lum = Math.pow(n, 1.5) * 74 + m * 26 + 3;
                const i = (y * tw + x) * 4;
                img.data[i] = Math.min(255, lum * cr * 1.08);
                img.data[i + 1] = Math.min(255, lum * cg * 1.02);
                img.data[i + 2] = Math.min(255, lum * cb * 1.0);
                img.data[i + 3] = 255;
            }
        }
        gc.putImageData(img, 0, 0);

        // Дизеринг
        const dw = Math.max(64, Math.round(s.w / 2));
        const dh = Math.max(36, Math.round(s.h / 2));
        s.dither = document.createElement('canvas');
        s.dither.width = dw;
        s.dither.height = dh;
        const dc = s.dither.getContext('2d');
        const di = dc.createImageData(dw, dh);
        for (let i = 0; i < di.data.length; i += 4) {
            di.data[i] = Math.floor(s.random() * 256);
            di.data[i + 1] = Math.floor(s.random() * 256);
            di.data[i + 2] = Math.floor(s.random() * 256);
            di.data[i + 3] = 255;
        }
        dc.putImageData(di, 0, 0);
    },

    /* ------------------------------------------------------------------ */
    /* Геометрия                                                           */
    /* ------------------------------------------------------------------ */

    geometry(s) {
        const { w, h } = s;
        const bodyH = Math.min(h * 0.68, w * 0.62);
        const bodyW = bodyH * 0.56;
        return {
            cx: w * 0.5,
            top: h * 0.5 - bodyH * 0.5,
            bottom: h * 0.5 + bodyH * 0.5,
            bodyW: bodyW,
            neckW: bodyW * 0.115,
            bodyH: bodyH,
            neckY: h * 0.5
        };
    },

    /* ------------------------------------------------------------------ */
    /* Кадр                                                                */
    /* ------------------------------------------------------------------ */

    frame(s) {
        const { ctx, w, h, t } = s;
        const breath = 0.5 + 0.5 * Math.sin(t * 0.248);
        const g = this.geometry(s);

        // Фаза цикла. Когда доходит до 1 — часы переворачиваются.
        s.phase += s.dt / this.CYCLE;
        let flip = 0;
        if (s.phase >= 1) {
            s.phase -= 1;
            s.flipStart = t;
            s.flipDir = (s.flipDir || 1) * -1;
        }
        // Прогресс поворота: 0 — стоит, 1 — перевернулись
        const flipT = s.flipStart !== undefined ? (t - s.flipStart) : 99;
        const FLIP_DUR = 1.3;
        let angle = 0;
        if (flipT < FLIP_DUR) {
            const p = SS.smoothstep(flipT / FLIP_DUR);
            angle = p * Math.PI * (s.flipDir || 1);
            flip = p;
        } else {
            angle = (s.flipDir || 1) * Math.PI;
        }
        // Поворот на 180° не меняет картинку — компенсируем знаком
        s.flipping = Math.abs(Math.sin(angle)) > 0.001;

        this.drawBackground(s, breath, g);

        // Всё содержимое вращается вокруг центра при перевороте
        ctx.save();
        ctx.translate(g.cx, g.neckY);
        // При перевороте добавляем масштаб, чтобы часы «подпрыгнули»
        const bump = 1 + Math.abs(Math.sin(angle)) * 0.06;
        ctx.scale(bump, bump);
        ctx.rotate(angle);
        ctx.translate(-g.cx, -g.neckY);

        // Песок считаем в «нормальной» ориентации, но при перевороте
        // прогресс продолжает идти — визуально песок ползёт вверх
        this.drawGlassHalo(s, breath, g);
        this.drawFrame(s, breath, g);
        this.drawSand(s, breath, g);
        this.drawGlass(s, breath, g);

        ctx.restore();

        // Реальное время мелко под часами
        this.drawTime(s, breath, g);

        this.drawFloating(s, breath);
        SS.vignette(ctx, w, h, 0.66);
    },

    /* ------------------------------------------------------------------ */
    /* Слои                                                                */
    /* ------------------------------------------------------------------ */

    drawBackground(s, breath, g) {
        const { ctx, w, h, t } = s;

        const bg = ctx.createRadialGradient(g.cx, h * 0.46, 0, g.cx, h * 0.5, Math.max(w, h) * 0.86);
        bg.addColorStop(0, '#241a10');
        bg.addColorStop(0.34, '#19110b');
        bg.addColorStop(0.68, '#0e0907');
        bg.addColorStop(1, '#040303');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        // Туманность: тёплое золото + холодный синий контрпункт
        ctx.globalAlpha = 0.62 + 0.14 * breath;
        const ox = Math.sin(t * 0.018) * w * 0.05;
        const oy = Math.cos(t * 0.014) * h * 0.04;
        ctx.drawImage(s.grain, ox - w * 0.02, oy - h * 0.02, w * 1.04, h * 1.04);

        // Отсвет от песка — «дышит» вместе с уровнем песка
        const sandPulse = 0.5 + 0.5 * Math.sin(t * 0.31);
        const cy = h * 0.5 + Math.cos(t * 0.05) * h * 0.02;
        SS.glow(ctx, g.cx, cy, Math.max(w, h) * 0.42, 'rgba(190,120,40,1)', 0.15 + 0.05 * breath);
        SS.glow(ctx, g.cx, g.bottom + h * 0.02, g.bodyW * 1.7, 'rgba(210,140,50,1)', 0.10 + 0.05 * sandPulse);
        SS.glow(ctx, w * 0.12, h * 0.14, Math.max(w, h) * 0.34, 'rgba(50,54,130,1)', 0.10);

        ctx.globalAlpha = 0.09;
        ctx.drawImage(s.dither, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawGlassHalo(s, breath, g) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, g.cx, g.top + g.bodyH * 0.28, g.bodyW * 1.9, 'rgba(255,190,110,1)', 0.09 + 0.03 * breath);
        SS.glow(ctx, g.cx, g.bottom - g.bodyH * 0.24, g.bodyW * 1.7, 'rgba(255,170,80,1)', 0.11 + 0.03 * breath);
        // Свет в горле — ярчайшая точка сцены
        SS.glow(ctx, g.cx, g.neckY, g.bodyW * 1.4, 'rgba(255,214,140,1)', 0.16 + 0.05 * breath);
        ctx.restore();
    },

    /** Песок: нижний растущий конус, верхний убывающий, струйка в горле. */
    drawSand(s, breath, g) {
        const { ctx, t } = s;
        const p = s.phase;              // 0 — всё сверху, 1 — всё внизу
        const bodyW = g.bodyW;
        const neckW = g.neckW;
        const cx = g.cx;
        const top = g.top;
        const bottom = g.bottom;
        const neckY = g.neckY;
        const halfH = g.bodyH * 0.5;

        // Профиль песочных часов: ширина как функция расстояния от горла
        const widthAt = (y) => {
            const d = Math.abs(y - neckY) / halfH;   // 0 в горле, 1 у края
            // сглаженное расширение от горла к краям
            return neckW + (bodyW - neckW) * Math.pow(SS.smoothstep(d), 0.82);
        };

        // --- Нижний конус: объём песка растёт от p ---
        // Площадь «дна» пропорциональна p, поэтому высота конуса ~ p^0.5
        const lowerFill = Math.pow(p, 0.72);
        const lowerH = lowerFill * halfH * 0.92;
        const lowerTopY = bottom - lowerH;

        ctx.save();
        this.clipVessel(s, g);

        // Градиент песка: тёмная кромка у дна → золото → светлая вершина.
        // Дно не уходит в чёрный, иначе насыпь сливается с фоном.
        const sandGrad = ctx.createLinearGradient(0, bottom, 0, lowerTopY);
        sandGrad.addColorStop(0, 'rgba(196,130,52,1)');
        sandGrad.addColorStop(0.28, 'rgba(224,158,68,1)');
        sandGrad.addColorStop(0.66, 'rgba(242,190,104,1)');
        sandGrad.addColorStop(1, 'rgba(253,222,158,1)');

        // Нижний песок: конус-насыпь, сидящий на дне колбы.
        // Апекс в центре, склоны спускаются до стенок, дальше — по стенкам вниз.
        if (lowerH > 0.5) {
            const apexY = lowerTopY;
            const edgeY = apexY + lowerH * 0.62;
            const edgeHalf = widthAt(edgeY);
            const baseHalf = widthAt(bottom - 1);

            ctx.beginPath();
            ctx.moveTo(cx - baseHalf, bottom);
            // левая стенка вверх до точки, где склон встречает стекло
            ctx.lineTo(cx - edgeHalf, edgeY);
            // склон от стенки к апексу
            ctx.quadraticCurveTo(cx - edgeHalf * 0.45, apexY + lowerH * 0.10, cx, apexY);
            // склон вправо вниз
            ctx.quadraticCurveTo(cx + edgeHalf * 0.45, apexY + lowerH * 0.10, cx + edgeHalf, edgeY);
            ctx.lineTo(cx + baseHalf, bottom);
            ctx.closePath();
            ctx.fillStyle = sandGrad;
            ctx.fill();

            ctx.save();
            ctx.globalCompositeOperation = 'lighter';

            // Светлая кромка по склонам насыпи
            ctx.beginPath();
            ctx.moveTo(cx - edgeHalf, edgeY);
            ctx.quadraticCurveTo(cx - edgeHalf * 0.45, apexY + lowerH * 0.10, cx, apexY);
            ctx.quadraticCurveTo(cx + edgeHalf * 0.45, apexY + lowerH * 0.10, cx + edgeHalf, edgeY);
            ctx.strokeStyle = 'rgba(255,228,172,0.34)';
            ctx.lineWidth = Math.max(1, g.bodyW * 0.012);
            ctx.stroke();

            // Апекс — самая яркая точка нижней насыпи
            SS.glow(ctx, cx, apexY, g.bodyW * 0.62, 'rgba(255,208,130,1)', 0.18);
            ctx.restore();
        }

        // --- Песок в воздухе: струйка в горле ---
        const streamTop = neckY + g.bodyH * 0.02;
        const streamBottom = lowerTopY;
        if (p < 0.995 && p > 0.005 && streamBottom > streamTop) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';

            // Основная струйка: сужается книзу
            const streamGrad = ctx.createLinearGradient(0, streamTop, 0, streamBottom);
            streamGrad.addColorStop(0, 'rgba(255,232,178,0.85)');
            streamGrad.addColorStop(0.5, 'rgba(236,178,92,0.62)');
            streamGrad.addColorStop(1, 'rgba(210,140,54,0.30)');
            ctx.fillStyle = streamGrad;
            ctx.beginPath();
            ctx.moveTo(cx - neckW * 0.30, streamTop);
            ctx.lineTo(cx + neckW * 0.30, streamTop);
            ctx.lineTo(cx + neckW * 0.10, streamBottom);
            ctx.lineTo(cx - neckW * 0.10, streamBottom);
            ctx.closePath();
            ctx.fill();

            // Мерцающие песчинки в струе
            for (let i = 0; i < 26; i++) {
                const u = (i / 26 + (t * 0.55 + i * 0.137) % 1) % 1;
                const y = streamTop + (streamBottom - streamTop) * u;
                const jx = Math.sin(t * 3.1 + i * 1.9) * neckW * 0.22 * (0.4 + u);
                const r = 0.6 + (1 - u) * 1.2;
                ctx.fillStyle = 'rgba(255,238,196,' + (0.55 * (1 - u * 0.5)).toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(cx + jx, y, r, 0, SS.TAU);
                ctx.fill();
            }

            // Столб света вокруг струи
            SS.glow(ctx, cx, (streamTop + streamBottom) * 0.5, g.bodyW * 0.55, 'rgba(255,206,132,1)', 0.14);
            ctx.restore();
        }

        // --- Верхний песок: песок лежит на дне верхней колбы и опускается ---
        // surfaceY — уровень поверхности; при p→1 он подходит к горлу.
        const upperFill = Math.pow(1 - p, 0.86);
        const upperH = upperFill * halfH * 0.94;
        if (upperH > 0.5) {
            const surfaceY = neckY - upperH;
            const halfW = widthAt(surfaceY) * 1.02;
            // Глубина воронки: чем меньше песка, тем глубже провал у горла
            const funnel = Math.min(neckW * 2.0, upperH * 0.55) * (0.45 + 0.55 * p);

            const upGrad = ctx.createLinearGradient(0, surfaceY, 0, neckY);
            upGrad.addColorStop(0, 'rgba(244,204,132,0.98)');
            upGrad.addColorStop(0.35, 'rgba(222,166,82,0.98)');
            upGrad.addColorStop(1, 'rgba(150,92,30,0.98)');

            ctx.beginPath();
            // левая стенка колбы вниз к горлу
            ctx.moveTo(cx - halfW, surfaceY);
            ctx.quadraticCurveTo(cx - halfW * 0.55, surfaceY + upperH * 0.45, cx - neckW * 0.80, neckY - 2);
            ctx.lineTo(cx - neckW * 0.50, neckY - 2);
            ctx.lineTo(cx + neckW * 0.50, neckY - 2);
            ctx.lineTo(cx + neckW * 0.80, neckY - 2);
            // правая стенка вверх к поверхности
            ctx.quadraticCurveTo(cx + halfW * 0.55, surfaceY + upperH * 0.45, cx + halfW, surfaceY);
            // поверхность с воронкой по центру
            ctx.quadraticCurveTo(cx + halfW * 0.42, surfaceY + funnel * 0.55, cx, surfaceY + funnel);
            ctx.quadraticCurveTo(cx - halfW * 0.42, surfaceY + funnel * 0.55, cx - halfW, surfaceY);
            ctx.closePath();
            ctx.fillStyle = upGrad;
            ctx.fill();

            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            // Светлая кромка поверхности
            ctx.beginPath();
            ctx.moveTo(cx - halfW * 0.98, surfaceY);
            ctx.quadraticCurveTo(cx - halfW * 0.42, surfaceY + funnel * 0.55, cx, surfaceY + funnel);
            ctx.quadraticCurveTo(cx + halfW * 0.42, surfaceY + funnel * 0.55, cx + halfW * 0.98, surfaceY);
            ctx.strokeStyle = 'rgba(255,232,180,0.34)';
            ctx.lineWidth = Math.max(1, g.bodyW * 0.011);
            ctx.stroke();

            // Воронка у горла светится
            SS.glow(ctx, cx, neckY - upperH * 0.16, g.bodyW * 0.46, 'rgba(255,206,132,1)', 0.15);
            ctx.restore();
        }

        // Зернистость на песке (лёгкие искры)
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.grains.length; i++) {
            const gr = s.grains[i];
            const cycle = (t * gr.sp * 0.25 + gr.ph) % 1;
            // искры бегут вниз там, где есть песок
            const yy = lowerTopY + cycle * (bottom - lowerTopY);
            const hw = widthAt(yy) * 0.88 * Math.sqrt(gr.r);
            const xx = cx + Math.cos(gr.a + t * 0.3) * hw;
            if (yy < lowerTopY || yy > bottom || hw < 1) continue;
            const a = 0.10 + 0.20 * Math.sin(cycle * Math.PI) * gr.r;
            ctx.fillStyle = 'rgba(255,236,190,' + a.toFixed(3) + ')';
            ctx.fillRect(xx, yy, gr.s, gr.s);
        }
        ctx.restore();

        ctx.restore();
    },

    /** Коническая колба: два конуса, сходящихся в горле. */
    clipVessel(s, g) {
        const { ctx } = s;
        const cx = g.cx;
        const bodyW = g.bodyW;
        const top = g.top;
        const bottom = g.bottom;
        const neckY = g.neckY;
        const neckW = g.neckW;

        ctx.beginPath();
        // Верхний конус
        ctx.moveTo(cx - bodyW, top);
        ctx.bezierCurveTo(cx - bodyW * 0.70, top + g.bodyH * 0.20, cx - neckW * 1.05, neckY - g.bodyH * 0.06, cx - neckW * 0.55, neckY);
        // Нижний конус
        ctx.bezierCurveTo(cx - neckW * 1.05, neckY + g.bodyH * 0.06, cx - bodyW * 0.70, bottom - g.bodyH * 0.20, cx - bodyW, bottom);
        ctx.lineTo(cx + bodyW, bottom);
        ctx.bezierCurveTo(cx + bodyW * 0.70, bottom - g.bodyH * 0.20, cx + neckW * 1.05, neckY + g.bodyH * 0.06, cx + neckW * 0.55, neckY);
        ctx.bezierCurveTo(cx + neckW * 1.05, neckY - g.bodyH * 0.06, cx + bodyW * 0.70, top + g.bodyH * 0.20, cx + bodyW, top);
        ctx.closePath();
        ctx.clip();
    },

    /** Контур стекла, блики по кромкам, внутренний отблеск. */
    drawGlass(s, breath, g) {
        const { ctx } = s;
        const cx = g.cx;
        const bodyW = g.bodyW;
        const top = g.top;
        const bottom = g.bottom;
        const neckY = g.neckY;
        const neckW = g.neckW;

        // Внутренняя «толща» стекла: лёгкая дымка по краям
        ctx.save();
        this.clipVessel(s, g);
        const edge = ctx.createLinearGradient(cx - bodyW, 0, cx + bodyW, 0);
        edge.addColorStop(0, 'rgba(180,214,255,' + (0.11 + 0.03 * breath).toFixed(3) + ')');
        edge.addColorStop(0.16, 'rgba(140,180,240,0.02)');
        edge.addColorStop(0.5, 'rgba(255,255,255,0.012)');
        edge.addColorStop(0.84, 'rgba(140,180,240,0.02)');
        edge.addColorStop(1, 'rgba(180,214,255,' + (0.11 + 0.03 * breath).toFixed(3) + ')');
        ctx.fillStyle = edge;
        ctx.fillRect(cx - bodyW, top, bodyW * 2, g.bodyH);

        // Все блики — только внутри силуэта колбы
        ctx.globalCompositeOperation = 'lighter';

        // Широкий блик по левой стенке
        ctx.beginPath();
        ctx.moveTo(cx - bodyW * 0.82, top);
        ctx.bezierCurveTo(cx - bodyW * 0.58, top + g.bodyH * 0.22, cx - neckW * 1.9, neckY - g.bodyH * 0.10, cx - neckW * 1.1, neckY - g.bodyH * 0.01);
        ctx.strokeStyle = 'rgba(226,242,255,0.20)';
        ctx.lineWidth = bodyW * 0.11;
        ctx.lineCap = 'round';
        ctx.stroke();

        // Резкая нить блика поверх широкого
        ctx.beginPath();
        ctx.moveTo(cx - bodyW * 0.76, top + 2);
        ctx.bezierCurveTo(cx - bodyW * 0.53, top + g.bodyH * 0.23, cx - neckW * 1.85, neckY - g.bodyH * 0.10, cx - neckW * 1.05, neckY - g.bodyH * 0.02);
        ctx.strokeStyle = 'rgba(250,253,255,0.50)';
        ctx.lineWidth = Math.max(1, bodyW * 0.014);
        ctx.stroke();

        // Ответный блик по правой стенке нижней половины
        ctx.beginPath();
        ctx.moveTo(cx + bodyW * 0.80, bottom - 2);
        ctx.bezierCurveTo(cx + bodyW * 0.56, bottom - g.bodyH * 0.22, cx + neckW * 1.85, neckY + g.bodyH * 0.10, cx + neckW * 1.02, neckY + g.bodyH * 0.02);
        ctx.strokeStyle = 'rgba(214,232,255,0.24)';
        ctx.lineWidth = Math.max(1, bodyW * 0.013);
        ctx.stroke();

        // Маленькое «окно» отражения на стекле
        SS.glow(ctx, cx - bodyW * 0.46, top + g.bodyH * 0.13, bodyW * 0.24, 'rgba(220,240,255,1)', 0.10 + 0.03 * breath);

        ctx.globalCompositeOperation = 'source-over';
        ctx.restore();

        // Контур силуэта
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx - bodyW, top);
        ctx.bezierCurveTo(cx - bodyW * 0.70, top + g.bodyH * 0.20, cx - neckW * 1.05, neckY - g.bodyH * 0.06, cx - neckW * 0.55, neckY);
        ctx.bezierCurveTo(cx - neckW * 1.05, neckY + g.bodyH * 0.06, cx - bodyW * 0.70, bottom - g.bodyH * 0.20, cx - bodyW, bottom);
        ctx.lineTo(cx + bodyW, bottom);
        ctx.bezierCurveTo(cx + bodyW * 0.70, bottom - g.bodyH * 0.20, cx + neckW * 1.05, neckY + g.bodyH * 0.06, cx + neckW * 0.55, neckY);
        ctx.bezierCurveTo(cx + neckW * 1.05, neckY - g.bodyH * 0.06, cx + bodyW * 0.70, top + g.bodyH * 0.20, cx + bodyW, top);
        ctx.closePath();
        ctx.strokeStyle = 'rgba(198,222,255,' + (0.36 + 0.10 * breath).toFixed(3) + ')';
        ctx.lineWidth = Math.max(1.2, bodyW * 0.013);
        ctx.stroke();
        ctx.restore();

        // Кромки горловины и дна: эллипсы, читаются как толстое стекло
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rims = [
            { y: top, rx: bodyW, ry: bodyW * 0.16 },
            { y: bottom, rx: bodyW, ry: bodyW * 0.16 }
        ];
        for (let i = 0; i < rims.length; i++) {
            const r = rims[i];
            ctx.beginPath();
            ctx.ellipse(cx, r.y, r.rx, r.ry, 0, 0, SS.TAU);
            ctx.strokeStyle = 'rgba(214,236,255,' + (0.30 + 0.10 * breath).toFixed(3) + ')';
            ctx.lineWidth = Math.max(1, bodyW * 0.012);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Деревянные стойки сверху и снизу + стойки-ножки. */
    drawFrame(s, breath, g) {
        const { ctx, h } = s;
        const cx = g.cx;
        const bodyW = g.bodyW;
        const plateW = bodyW * 1.30;
        const plateH = g.bodyH * 0.055;

        // Верхняя и нижняя площадки
        const plates = [
            { y: g.top - plateH, flip: false },
            { y: g.bottom, flip: true }
        ];

        for (let i = 0; i < plates.length; i++) {
            const pl = plates[i];
            const grad = ctx.createLinearGradient(0, pl.y, 0, pl.y + plateH);
            if (pl.flip) {
                grad.addColorStop(0, '#3a2a1a');
                grad.addColorStop(0.25, '#5a4028');
                grad.addColorStop(0.7, '#2c1e12');
                grad.addColorStop(1, '#140d08');
            } else {
                grad.addColorStop(0, '#5a4028');
                grad.addColorStop(0.3, '#3a2a1a');
                grad.addColorStop(0.85, '#241810');
                grad.addColorStop(1, '#120c07');
            }
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.moveTo(cx - plateW * 0.92, pl.y);
            ctx.lineTo(cx + plateW * 0.92, pl.y);
            ctx.lineTo(cx + plateW, pl.y + plateH);
            ctx.lineTo(cx - plateW, pl.y + plateH);
            ctx.closePath();
            ctx.fill();

            // Тёплая кромка
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const rim = ctx.createLinearGradient(cx - plateW, 0, cx + plateW, 0);
            rim.addColorStop(0, 'rgba(255,168,84,0)');
            rim.addColorStop(0.28, 'rgba(255,182,104,0.44)');
            rim.addColorStop(0.72, 'rgba(255,160,74,0.34)');
            rim.addColorStop(1, 'rgba(255,168,84,0)');
            ctx.fillStyle = rim;
            const ry = pl.flip ? pl.y : pl.y + plateH - 2;
            ctx.fillRect(cx - plateW, ry, plateW * 2, 2.2);
            ctx.restore();
        }

        // Три стойки, соединяющие площадки (по бокам и сзади)
        ctx.save();
        for (let k = -1; k <= 1; k += 2) {
            const px = cx + k * bodyW * 1.12;
            const grad = ctx.createLinearGradient(px - bodyW * 0.06, 0, px + bodyW * 0.06, 0);
            grad.addColorStop(0, '#140d08');
            grad.addColorStop(0.35, '#4a3420');
            grad.addColorStop(0.6, '#6a4c30');
            grad.addColorStop(1, '#1a1109');
            ctx.fillStyle = grad;
            ctx.fillRect(px - bodyW * 0.045, g.top - plateH, bodyW * 0.09, g.bodyH + plateH * 2);
        }
        ctx.restore();
    },

    /** Реальное время мелко, с золотистым свечением. */
    drawTime(s, breath, g) {
        const { ctx, w } = s;
        const now = new Date();
        const pad = (n) => (n < 10 ? '0' : '') + n;
        const label = pad(now.getHours()) + ':' + pad(now.getMinutes());

        const fs = Math.min(w * 0.020, g.bodyW * 0.20);
        ctx.font = '400 ' + fs.toFixed(1) + 'px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const y = g.bottom + g.bodyH * 0.13;
        ctx.fillStyle = 'rgba(240,206,150,' + (0.26 + 0.10 * breath).toFixed(3) + ')';
        ctx.fillText(label, g.cx, y);
    },

    drawFloating(s, breath) {
        const { ctx, w, h, t, dt } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.floating.length; i++) {
            const d = s.floating[i];
            d.y += d.vy * dt;
            d.x += Math.sin(t * 0.4 + d.phase) * 6 * dt;
            if (d.y > h + 8) {
                d.y = -8;
                d.x = s.random() * w;
            }
            const a = 0.06 + 0.13 * (0.5 + 0.5 * Math.sin(t * 0.8 + d.phase));
            ctx.fillStyle = 'rgba(255,214,150,' + (a * (0.6 + 0.4 * breath)).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
