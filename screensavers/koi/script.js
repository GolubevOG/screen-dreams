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
/* Koi — пруд с карпами, вид сверху.
 *
 * Вода рисуется как тёмная поверхность с медленными круговыми волнами
 * (две сетки синусоид дают муар), поверх — блики солнца и кувшинки.
 * Карпы плавают по кривым, оставляя круги на воде, и периодически
 * поднимаются к поверхности, показывая спину.
 *
 * Слои: глубина пруда → волны на воде → круги от рыб → кувшинки →
 * карпы → блики на поверхности → виньетка.
 */
SS.start({
    title: 'Koi',

    init(s) {
        s.random = SS.rng(1717);
        s.noise = SS.makeNoise(3131);

        /* Карпы: цвет, размер, скорость, орбита */
        const palette = [
            { body: [18, 88, 58], patch: [0, 0, 96] },    // оранжевый с белым
            { body: [0, 0, 88], patch: [8, 85, 55] },     // белый с красным
            { body: [38, 80, 52], patch: [45, 20, 30] },  // золотой с чёрным
            { body: [0, 70, 62], patch: [0, 0, 94] },     // красный
            { body: [30, 25, 82], patch: [200, 30, 30] }  // серебристый
        ];

        s.fish = [];
        for (let i = 0; i < 7; i++) {
            const p = palette[i % palette.length];
            // Свободное плавание: каждая рыба идёт своим путём по шумовому полю,
            // а не по общей орбите — иначе все сбиваются в один угол.
            s.fish.push({
                x: 0.16 + s.random() * 0.68,
                y: 0.16 + s.random() * 0.68,
                angle: s.random() * SS.TAU,
                turn: (s.random() - 0.5) * 0.9,
                turnSpeed: 0.25 + s.random() * 0.35,
                speed: 0.012 + s.random() * 0.014,
                noiseSeed: s.random() * 100,
                size: 0.055 + s.random() * 0.05,
                hue: p.body[0], sat: p.body[1], light: p.body[2],
                patchHue: p.patch[0], patchSat: p.patch[1], patchLight: p.patch[2],
                phase: s.random() * SS.TAU
            });
        }

        /* Кувшинки: листья с вырезом, медленно дрейфуют */
        s.lilies = [];
        for (let i = 0; i < 11; i++) {
            s.lilies.push({
                x: s.random(),
                y: s.random(),
                r: 0.028 + s.random() * 0.032,
                rot: s.random() * SS.TAU,
                drift: 0.008 + s.random() * 0.02,
                phase: s.random() * SS.TAU,
                tone: 0.5 + s.random() * 0.5,
                // Сплюснутость: лист лежит на воде, а не висит шаром
                squash: 0.42 + s.random() * 0.2
            });
        }

        /* Пузырьки и пылинки в воде */
        s.motes = [];
        for (let i = 0; i < 90; i++) {
            s.motes.push({
                x: s.random(),
                y: s.random(),
                r: 0.3 + s.random() * 1.4,
                a: 0.08 + s.random() * 0.25,
                sp: 0.02 + s.random() * 0.06,
                ph: s.random() * SS.TAU
            });
        }

        /* Круги от рыб — кольца с затуханием */
        s.rings = [];
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* Вода: тёмно-зелёно-синяя глубина, светлее к центру */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#1a4048');
        bg.addColorStop(0.4, '#0e2630');
        bg.addColorStop(1, '#03080b');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Глубина: неоднородный «рельеф дна» — пятна разной освещённости
        const depthNoise = s.noise;
        for (let gy = 0; gy < 9; gy++) {
            for (let gx = 0; gx < 14; gx++) {
                const n = depthNoise(gx * 0.35 + t * 0.02, gy * 0.35 - t * 0.014);
                if (n < 0.55) continue;
                const px = (gx + 0.5) / 14 * w;
                const py = (gy + 0.5) / 9 * h;
                const rad = Math.min(w, h) * (0.08 + n * 0.14);
                SS.glow(ctx, px, py, rad, 'rgba(60,130,120,0.9)', (n - 0.55) * 0.09);
            }
        }

        // Медленное «дыхание» воды — общий сдвиг волн
        const breath = Math.sin(t * 0.13) * 0.5 + 0.5;

        this.drawWaves(s, breath);
        this.updateFish(s, dt, t);
        this.drawRings(s, dt);
        this.drawLilies(s, t);
        this.drawFish(s, t);
        this.drawMotes(s, t);

        /* Солнечные блики на поверхности: рваные полосы света */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 5; i++) {
            const bx = w * (0.2 + i * 0.16) + Math.sin(t * 0.21 + i) * w * 0.05;
            const by = h * (0.3 + Math.sin(t * 0.17 + i * 2) * 0.12);
            SS.glow(ctx, bx, by, Math.min(w, h) * 0.13, 'rgba(190,235,215,0.9)', 0.045 + breath * 0.02);
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.82);
    },

    /** Волны: две пересекающиеся системы синусоид, рисуем линиями. */
    drawWaves(s, breath) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.lineWidth = 1.4;

        // Только редкая крупная рябь — сетка из линий выглядела как милиметровка
        const rows = 9;
        for (let i = 0; i < rows; i++) {
            const p = i / rows;
            const y0 = p * h;
            const alpha = 0.03 + (1 - Math.abs(p - 0.5) * 2) * 0.035;
            ctx.strokeStyle = 'rgba(130,200,195,' + (alpha * (0.6 + breath * 0.4)).toFixed(3) + ')';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            for (let x = 0; x <= w; x += 24) {
                const u = x / w;
                const y = y0 +
                    Math.sin(u * 5.5 + t * 0.32 + p * 4) * h * 0.012 +
                    Math.sin(u * 3.1 - t * 0.21 + p * 1.8) * h * 0.016;
                if (x === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.stroke();
        }

        ctx.restore();
    },

    /** Карпы плывут по шумовому полю, плавно поворачивая; оставляют круги. */
    updateFish(s, dt, t) {
        const { w, h } = s;

        for (let i = 0; i < s.fish.length; i++) {
            const f = s.fish[i];

            // Угол плавно тянется к значению шумового поля в текущей точке —
            // получается естественный извилистый путь без резких разворотов
            const field = s.noise(f.x * 2.4 + f.noiseSeed, f.y * 2.4 - t * 0.06);
            const target = (field - 0.5) * SS.TAU * 1.6 + f.turn;
            let diff = target - f.angle;
            // Нормализуем разницу в (-π, π], иначе рыба дёргается на переходе
            while (diff > Math.PI) diff -= SS.TAU;
            while (diff < -Math.PI) diff += SS.TAU;
            f.angle += diff * Math.min(1, dt * f.turnSpeed * 2.2);

            const prevX = f.x;
            const prevY = f.y;
            f.x += Math.cos(f.angle) * f.speed * (w / h) * dt * 8;
            f.y += Math.sin(f.angle) * f.speed * dt * 8;

            // Мягкое отражение от берегов
            const margin = 0.10;
            if (f.x < margin) { f.x = margin; f.angle = Math.PI - f.angle; }
            if (f.x > 1 - margin) { f.x = 1 - margin; f.angle = Math.PI - f.angle; }
            if (f.y < margin) { f.y = margin; f.angle = -f.angle; }
            if (f.y > 1 - margin) { f.y = 1 - margin; f.angle = -f.angle; }

            f.x = SS.clamp(f.x, margin, 1 - margin);
            f.y = SS.clamp(f.y, margin, 1 - margin);
            f.dir = Math.atan2(f.y - prevY, (f.x - prevX) * (h / w));

            f.ringTimer = (f.ringTimer || 0) - dt;
            if (f.ringTimer <= 0) {
                f.ringTimer = 1.4 + s.random() * 1.8;
                s.rings.push({
                    x: f.x * w,
                    y: f.y * h,
                    r: f.size * Math.min(w, h) * 0.5,
                    a: 0.24
                });
            }
        }
    },

    /** Круги на воде: расходятся и гаснут. */
    drawRings(s, dt) {
        const { ctx } = s;
        ctx.save();
        for (let i = s.rings.length - 1; i >= 0; i--) {
            const ring = s.rings[i];
            ring.r += dt * 26;
            ring.a -= dt * 0.16;
            if (ring.a <= 0) {
                s.rings.splice(i, 1);
                continue;
            }
            ctx.strokeStyle = 'rgba(160,225,215,' + ring.a.toFixed(3) + ')';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.ellipse(ring.x, ring.y, ring.r, ring.r * 0.82, 0, 0, SS.TAU);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Кувшинки: тёмно-зелёные листья с характерным вырезом. */
    drawLilies(s, t) {
        const { ctx, w, h } = s;
        const m = Math.min(w, h);

        for (let i = 0; i < s.lilies.length; i++) {
            const L = s.lilies[i];
            // Медленный дрейф по кругу
            const x = L.x * w + Math.cos(t * L.drift + L.phase) * 14;
            const y = L.y * h + Math.sin(t * L.drift * 0.8 + L.phase) * 11;
            const r = L.r * m;
            const rot = L.rot + t * L.drift * 0.5;

            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(rot);
            // Сплющиваем по вертикали: лист лежит на воде в перспективе
            ctx.scale(1, L.squash);

            // Тень под листом — отрывает его от воды
            ctx.fillStyle = 'rgba(2,10,10,0.5)';
            ctx.beginPath();
            ctx.arc(4, 6, r, 0, SS.TAU);
            ctx.fill();

            // Лист с вырезом: дуга почти полного круга
            const grad = ctx.createRadialGradient(-r * 0.3, -r * 0.3, 0, 0, 0, r);
            grad.addColorStop(0, SS.hsl(112, 42, 20 + L.tone * 8, 0.92));
            grad.addColorStop(1, SS.hsl(130, 38, 9, 0.94));
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(0, 0, r, 0.28, SS.TAU - 0.28);
            ctx.closePath();
            ctx.fill();

            // Прожилки
            ctx.strokeStyle = 'rgba(140,195,130,0.12)';
            ctx.lineWidth = 1;
            for (let k = 0; k < 7; k++) {
                const a = 0.4 + (k / 6) * (SS.TAU - 0.8);
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9);
                ctx.stroke();
            }
            ctx.restore();
        }
    },

    /** Карп сверху: тело, хвост, плавники, пятна, блик на спине. */
    drawFish(s, t) {
        const { ctx, w, h } = s;
        const m = Math.min(w, h);

        for (let i = 0; i < s.fish.length; i++) {
            const f = s.fish[i];
            const len = f.size * m;
            const wid = len * 0.31;
            ctx.save();
            ctx.translate(f.x * w, f.y * h);
            ctx.rotate(f.dir + Math.PI / 2);

            // Тень на дне — карп под поверхностью воды
            ctx.save();
            ctx.globalAlpha = 0.3;
            ctx.fillStyle = 'rgba(0,8,8,0.9)';
            ctx.beginPath();
            ctx.ellipse(3, 5, wid * 1.05, len * 0.62, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();

            // Хвост: два плавника, машут
            const tailSwing = Math.sin(t * 3.4 + f.phase) * 0.34;
            ctx.save();
            ctx.rotate(tailSwing);
            ctx.fillStyle = SS.hsl(f.hue, f.sat * 0.8, f.light * 0.85, 0.78);
            ctx.beginPath();
            ctx.moveTo(0, len * 0.4);
            ctx.quadraticCurveTo(-wid * 1.2, len * 0.85, -wid * 0.45, len * 1.12);
            ctx.quadraticCurveTo(0, len * 0.92, wid * 0.45, len * 1.12);
            ctx.quadraticCurveTo(wid * 1.2, len * 0.85, 0, len * 0.4);
            ctx.fill();
            ctx.restore();

            // Боковые плавники
            ctx.fillStyle = SS.hsl(f.hue, f.sat * 0.7, f.light * 0.9, 0.5);
            for (const side of [-1, 1]) {
                ctx.beginPath();
                ctx.ellipse(side * wid * 0.92, len * 0.05, wid * 0.42, len * 0.16,
                    side * 0.5 + Math.sin(t * 3 + f.phase) * 0.1, 0, SS.TAU);
                ctx.fill();
            }

            // Тело
            const bodyGrad = ctx.createLinearGradient(0, -len * 0.6, 0, len * 0.5);
            bodyGrad.addColorStop(0, SS.hsl(f.hue, f.sat, f.light + 12, 0.95));
            bodyGrad.addColorStop(0.5, SS.hsl(f.hue, f.sat, f.light, 0.95));
            bodyGrad.addColorStop(1, SS.hsl(f.hue, f.sat * 0.9, f.light - 14, 0.95));
            ctx.fillStyle = bodyGrad;
            ctx.beginPath();
            ctx.ellipse(0, 0, wid, len * 0.72, 0, 0, SS.TAU);
            ctx.fill();

            // Пятно — характерная окраска кои
            ctx.save();
            ctx.beginPath();
            ctx.ellipse(0, 0, wid, len * 0.72, 0, 0, SS.TAU);
            ctx.clip();
            ctx.fillStyle = SS.hsl(f.patchHue, f.patchSat, f.patchLight, 0.9);
            ctx.beginPath();
            ctx.ellipse(-wid * 0.18, -len * 0.16, wid * 0.66, len * 0.34, 0.5, 0, SS.TAU);
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(wid * 0.32, len * 0.3, wid * 0.38, len * 0.2, -0.3, 0, SS.TAU);
            ctx.fill();
            ctx.restore();

            // Блик на спине — мокрая чешуя
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const spec = ctx.createRadialGradient(-wid * 0.25, -len * 0.2, 0, -wid * 0.25, -len * 0.2, wid * 0.9);
            spec.addColorStop(0, 'rgba(255,255,240,0.42)');
            spec.addColorStop(1, 'rgba(255,255,240,0)');
            ctx.fillStyle = spec;
            ctx.beginPath();
            ctx.ellipse(0, 0, wid, len * 0.72, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();

            ctx.restore();
        }
    },

    /** Пылинки в толще воды — медленно всплывают. */
    drawMotes(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const mo = s.motes[i];
            const y = ((mo.y + t * mo.sp) % 1) * h;
            const x = mo.x * w + Math.sin(t * 0.4 + mo.ph) * 12;
            const a = mo.a * (0.4 + 0.6 * Math.sin(t * 0.8 + mo.ph));
            if (a < 0.015) continue;
            ctx.fillStyle = 'rgba(180,230,220,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, mo.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
