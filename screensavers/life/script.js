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
/* Game of Life — клеточный автомат Конвея.
 *
 * Правило Конвея невероятно простое: у живой клетки с двумя или тремя
 * соседями жизнь продолжается, у мёртвой с тремя — рождается. Всё.
 * Из этого правила вырастают глайдеры, осцилляторы, пушки и целые
 * самоподдерживающиеся конструкции. Поэтому сцена не «случайные
 * пиксели», а поселение: в поле высажены известные фигуры —
 * пульсары, R-пентомино, жёлудь и пушка Госпера, которая бесконечно
 * печатает глайдеры. Плюс немного случайной затравки, чтобы между
 * ними жило что-то неожиданное.
 *
 * Цвет — это Возраст. Клетка рождается почти белой с жёлтым
 * отливом, взрослеет в зелёный, старится в холодный сине-зелёный.
 * Так видно, где кипит жизнь, а где структура застыла.
 *
 * Смерть оставляет след: отдельный массив затухания хранит, чем было
 * занято место. Умершие клетки гаснут несколько секунд, и поле
 * превращается в фосфорный экран осциллографа, а не в чистую доску.
 */
SS.start({
    title: 'Game of Life',

    init(s) {
        s.random = SS.rng(31337);
        s.acc = 0;
        s.generation = 0;
        this.build(s);
    },

    /** Поле и затравка. Пересобирается при изменении размера окна. */
    build(s) {
        const { w, h } = s;

        /* Клетка примерно от 10 до 14 px: мельче — каша, крупнее — пусто */
        s.cell = Math.max(7, Math.round(Math.min(w, h) / 62));
        s.cols = Math.max(8, Math.floor(w / s.cell));
        s.rows = Math.max(8, Math.floor(h / s.cell));

        /* Смещение: нецентрованный в пикселях сетки остаток отдаём
         * полям, а не прижимаем к левому краю */
        s.ox = (w - s.cols * s.cell) * 0.5;
        s.oy = (h - s.rows * s.cell) * 0.5;

        const n = s.cols * s.rows;
        s.grid = new Uint8Array(n);
        s.next = new Uint8Array(n);
        s.age = new Uint16Array(n);
        /* След смерти: 1 — только что умерла, гаснет к нулю */
        s.decay = new Float32Array(n);

        /* Штамм: у каждой области поля свой оттенок. Плавный шум, а не
         * случайность — поэтому соседние колонии одного штамма, и на
         * экране видны цветовые пятна, а не рябь из пикселей. */
        const noise = SS.makeNoise(6161);
        s.strain = new Uint8Array(n);
        for (let y = 0; y < s.rows; y++) {
            for (let x = 0; x < s.cols; x++) {
                const v = noise(x * 0.055, y * 0.075);
                s.strain[y * s.cols + x] = Math.min(4, Math.floor(v * 5.2));
            }
        }

        const r = s.random;

        /* Известные фигуры — они и создают читаемую жизнь */
        const pulsar = [
            '..OOO...OOO..',
            '.............',
            'O....O.O....O',
            'O....O.O....O',
            'O....O.O....O',
            '..OOO...OOO..',
            '.............',
            '..OOO...OOO..',
            'O....O.O....O',
            'O....O.O....O',
            'O....O.O....O',
            '.............',
            '..OOO...OOO..'
        ];
        const pentomino = ['.OO', 'OO.', '.O.'];
        const acorn = ['.O.....', '...O...', 'OO..OOO'];
        /* Пушка Госпера: 36×9, печатает глайдер раз в 30 поколений */
        const gun = [
            '........................O...........',
            '......................O.O...........',
            '............OO......OO............OO',
            '...........O...O....OO............OO',
            'OO........O.....O...OO..............',
            'OO........O...O.OO....O.O...........',
            '..........O.....O.......O...........',
            '...........O...O....................',
            '............OO......................'
        ];

        const stamp = (pattern, cx, cy) => {
            for (let y = 0; y < pattern.length; y++) {
                for (let x = 0; x < pattern[y].length; x++) {
                    if (pattern[y][x] !== 'O') continue;
                    /* Тор: поле замкнуто по краям, поэтому глайдеры,
                     * ушедшие за границу, возвращаются с другой стороны */
                    const gx = (cx + x) % s.cols;
                    const gy = (cy + y) % s.rows;
                    const idx = gy * s.cols + gx;
                    s.grid[idx] = 1;
                    s.age[idx] = 1;
                }
            }
        };

        stamp(gun, Math.round(s.cols * 0.05), Math.round(s.rows * 0.10));
        stamp(pulsar, Math.round(s.cols * 0.62), Math.round(s.rows * 0.16));
        stamp(pulsar, Math.round(s.cols * 0.24), Math.round(s.rows * 0.66));
        stamp(pentomino, Math.round(s.cols * 0.80), Math.round(s.rows * 0.70));
        stamp(acorn, Math.round(s.cols * 0.46), Math.round(s.rows * 0.44));

        /* Неподвижные фигуры — постоянные цветные якоря композиции.
         * Блок и пчелиные соты не меняются никогда, поэтому поле
         * не может вымереть до пустоты: в кадре всегда есть жизнь. */
        const block = ['OO', 'OO'];
        const beehive = ['.OO.', 'O..O', '.OO.'];
        const loaf = ['.OO.', 'O..O', '.O.O', '..O.'];
        const anchors = [
            [Math.round(s.cols * 0.13), Math.round(s.rows * 0.40), block],
            [Math.round(s.cols * 0.35), Math.round(s.rows * 0.22), beehive],
            [Math.round(s.cols * 0.55), Math.round(s.rows * 0.78), loaf],
            [Math.round(s.cols * 0.72), Math.round(s.rows * 0.44), block],
            [Math.round(s.cols * 0.90), Math.round(s.rows * 0.26), beehive],
            [Math.round(s.cols * 0.08), Math.round(s.rows * 0.86), loaf],
            [Math.round(s.cols * 0.44), Math.round(s.rows * 0.60), block],
            [Math.round(s.cols * 0.62), Math.round(s.rows * 0.92), block],
            [Math.round(s.cols * 0.28), Math.round(s.rows * 0.94), beehive]
        ];
        for (let i = 0; i < anchors.length; i++) {
            stamp(anchors[i][2], anchors[i][0], anchors[i][1]);
        }

        /* Случайная затравка: редкие одиночки и двойки.
         * Плотный «суп» вымирает за десять поколений и оставляет
         * пустой экран, поэтому его здесь нет. */
        const sprinkle = Math.floor(s.cols * s.rows * 0.030);
        for (let i = 0; i < sprinkle; i++) {
            const idx = Math.floor(r() * n);
            s.grid[idx] = 1;
            s.age[idx] = 1;
            /* Часто ставим пару — двойка живёт дольше одиночки */
            if (r() < 0.5 && idx + 1 < n) {
                s.grid[idx + 1] = 1;
                s.age[idx + 1] = 1;
            }
        }
    },

    /** Одно поколение. Тор по краям: поле без стен. */
    step(s) {
        const { cols, rows, grid, next, age, decay } = s;
        const n = cols * rows;

        for (let y = 0; y < rows; y++) {
            const up = ((y - 1 + rows) % rows) * cols;
            const dn = ((y + 1) % rows) * cols;
            const cur = y * cols;

            for (let x = 0; x < cols; x++) {
                const lf = (x - 1 + cols) % cols;
                const rt = (x + 1) % cols;

                /* Соседи берутся по строкам: три обращения к памяти
                 * вместо девяти — для 15 тысяч клеток это существенно */
                const nb = grid[up + lf] + grid[up + x] + grid[up + rt]
                    + grid[cur + lf] + grid[cur + rt]
                    + grid[dn + lf] + grid[dn + x] + grid[dn + rt];

                const idx = cur + x;
                const alive = grid[idx];

                /* Правило Конвея: B3/S23 */
                const lives = alive ? (nb === 2 || nb === 3 ? 1 : 0) : (nb === 3 ? 1 : 0);
                next[idx] = lives;

                if (lives) {
                    /* Возраст растёт, но с потолком: старые клетки
                     * должны оставаться различимыми, а не выцветать */
                    age[idx] = alive ? Math.min(600, age[idx] + 1) : 1;
                } else {
                    if (alive) decay[idx] = 1;
                    age[idx] = 0;
                }
            }
        }

        /* Двойная буферизация: следующий кадр читает только что
         * посчитанное поле, а старое уходит под запись */
        s.grid = next;
        s.next = grid;
        s.generation++;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* --- Фон: тёмная зелёно-синяя бездна --- */
        const bg = ctx.createRadialGradient(
            w * 0.5, h * 0.35, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85
        );
        bg.addColorStop(0, '#0a1a18');
        bg.addColorStop(0.45, '#06100f');
        bg.addColorStop(1, '#010405');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* --- Пятна света в толще: два медленных сгустка разных
         * оттенков. Плоский фон выдаёт «пустой экран», а неровный
         * читается как подсвеченная питательная среда. --- */
        const t2 = t * 0.06;
        SS.glow(ctx, w * (0.30 + Math.sin(t2) * 0.10),
            h * (0.38 + Math.cos(t2 * 1.3) * 0.10),
            Math.max(w, h) * 0.42, 'rgba(40,120,110,0.9)', 0.16);
        SS.glow(ctx, w * (0.72 + Math.cos(t2 * 0.8) * 0.08),
            h * (0.62 + Math.sin(t2 * 1.1) * 0.12),
            Math.max(w, h) * 0.36, 'rgba(96,74,40,0.9)', 0.12);
        SS.glow(ctx, w * 0.5, h * 0.1, Math.max(w, h) * 0.30,
            'rgba(30,90,120,0.9)', 0.10);

        /* --- Сетка: еле видна, но без неё не читается масштаб --- */
        ctx.save();
        ctx.strokeStyle = 'rgba(120,200,180,0.035)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x <= s.cols; x++) {
            const px = s.ox + x * s.cell;
            ctx.moveTo(px, s.oy);
            ctx.lineTo(px, s.oy + s.rows * s.cell);
        }
        for (let y = 0; y <= s.rows; y++) {
            const py = s.oy + y * s.cell;
            ctx.moveTo(s.ox, py);
            ctx.lineTo(s.ox + s.cols * s.cell, py);
        }
        ctx.stroke();
        ctx.restore();

        /* --- Время: одно поколение примерно за 0.1 с.
         * Привязка к dt, а не к кадрам: на 30 и 120 fps эволюция
         * идёт одинаково. --- */
        s.acc += dt;
        const stepTime = 0.085;
        let guard = 0;
        while (s.acc >= stepTime && guard < 3) {
            this.step(s);
            s.acc -= stepTime;
            guard++;
        }

        /* Затухание следа смерти: экспонента, независимая от fps */
        const fade = Math.pow(0.20, dt);
        const n = s.cols * s.rows;
        for (let i = 0; i < n; i++) {
            if (s.decay[i] > 0.003) s.decay[i] *= fade;
            else if (s.decay[i] !== 0) s.decay[i] = 0;
        }

        this.drawCells(s, t);
        this.drawMotes(s, t);

        /* --- Подпись поколения: маленькая, в углу, как на приборе --- */
        ctx.save();
        ctx.font = '600 13px ui-monospace, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = 'rgba(150,230,200,0.30)';
        ctx.fillText('поколение ' + s.generation, s.ox + 2, s.oy + s.rows * s.cell + 26);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.84);
    },

    /** Пылинки в среде: медленно всплывают, дают фону объём.
     *  Это не декор ради декора — плоское поле выглядит как пустой
     *  лист в клетку, а среда с частицами — как чашка Петри. */
    drawMotes(s, t) {
        const { ctx, w, h } = s;
        if (!s.motes) {
            const r = s.random;
            s.motes = [];
            for (let i = 0; i < 90; i++) {
                s.motes.push({
                    x: r(), y: r(),
                    size: 0.6 + r() * 1.9,
                    rise: 0.006 + r() * 0.020,
                    drift: (r() - 0.5) * 0.010,
                    phase: r() * SS.TAU,
                    hue: 140 + r() * 80
                });
            }
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            const y = ((m.y - t * m.rise) % 1 + 1) % 1 * h;
            const x = ((m.x + t * m.drift) % 1 + 1) % 1 * w
                + Math.sin(t * 0.5 + m.phase) * 10;
            const a = 0.06 + 0.14 * (0.5 + 0.5 * Math.sin(t * 0.9 + m.phase));
            ctx.fillStyle = SS.hsl(m.hue, 60, 62, a);
            ctx.beginPath();
            ctx.arc(x, y, m.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Клетки. Цвет = штамм (свой у области) × возраст (свет).
     *  Пятнадцать корзин — пятнадцать заливок, а не тысяча. */
    drawCells(s, t) {
        const { ctx, cols, rows, grid, age, decay, strain } = s;
        const cell = s.cell;
        /* Зазор между клетками: сплошные квадраты сливаются в пятно */
        const inset = Math.max(1, cell * 0.14);
        const size = cell - inset;

        /* Штаммы: пять устойчивых оттенков в одной гамме —
         * золото, лайм, бирюза, индиго, сирень. Это не радуга:
         * оттенки подобраны близко по светлоте, поэтому экран
         * не рассыпается на конфетти. */
        const strains = [
            { hue: 42, sat: 92, light: 62 },
            { hue: 76, sat: 78, light: 58 },
            { hue: 160, sat: 70, light: 52 },
            { hue: 208, sat: 66, light: 56 },
            { hue: 268, sat: 56, light: 62 }
        ];
        /* Возраст гасит и уплотняет цвет: молодое светится ярче */
        const ageLight = [1.22, 1.0, 0.86, 0.74, 0.64];
        const ageAlpha = [0.98, 0.96, 0.93, 0.90, 0.86];

        ctx.save();

        /* --- След: умершие клетки гаснут. Рисуем один раз средним
         * тоном: разбирать след по штаммам незаметно глазу. --- */
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        let anyDecay = false;
        for (let y = 0; y < rows; y++) {
            const rowOff = y * cols;
            const py = s.oy + y * cell;
            for (let x = 0; x < cols; x++) {
                const idx = rowOff + x;
                if (decay[idx] < 0.02 || grid[idx]) continue;
                ctx.rect(s.ox + x * cell + inset * 0.5,
                    py + inset * 0.5, size, size);
                anyDecay = true;
            }
        }
        if (anyDecay) {
            ctx.fillStyle = 'rgba(80,170,160,0.055)';
            ctx.fill();
        }

        /* --- Живые клетки: проход по 25 корзинам --- */
        for (let st = 0; st < strains.length; st++) {
            const sc = strains[st];
            for (let ab = 0; ab < ageLight.length; ab++) {
                ctx.beginPath();
                let any = false;
                for (let y = 0; y < rows; y++) {
                    const rowOff = y * cols;
                    const py = s.oy + y * cell;
                    for (let x = 0; x < cols; x++) {
                        const idx = rowOff + x;
                        if (!grid[idx]) continue;
                        if (strain[idx] !== st) continue;
                        if (Math.min(4, Math.floor(age[idx] / 26)) !== ab) continue;
                        ctx.rect(s.ox + x * cell + inset * 0.5,
                            py + inset * 0.5, size, size);
                        any = true;
                    }
                }
                if (!any) continue;

                ctx.fillStyle = SS.hsl(sc.hue, sc.sat, sc.light * ageLight[ab], ageAlpha[ab]);
                ctx.fill();

                /* Ореол у молодых клеток: один аддитивный проход той же
                 * геометрией — клетки «горят», а не приклеены к фону */
                if (ab <= 1) {
                    ctx.save();
                    ctx.globalCompositeOperation = 'lighter';
                    ctx.fillStyle = SS.hsl(sc.hue, sc.sat, sc.light, 0.065);
                    ctx.fill();
                    ctx.restore();
                }
            }
        }

        /* --- Яркие ядра у новорождённых: точка света внутри клетки --- */
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        let core = false;
        for (let y = 0; y < rows; y++) {
            const rowOff = y * cols;
            const py = s.oy + y * cell;
            for (let x = 0; x < cols; x++) {
                const idx = rowOff + x;
                if (!grid[idx] || age[idx] > 10) continue;
                const cx = s.ox + x * cell + cell * 0.5;
                const cy = py + cell * 0.5;
                const rr = cell * 0.26;
                ctx.moveTo(cx + rr, cy);
                ctx.arc(cx, cy, rr, 0, SS.TAU);
                core = true;
            }
        }
        if (core) {
            ctx.fillStyle = 'rgba(255,252,225,0.30)';
            ctx.fill();
        }
        ctx.restore();
    }
});
