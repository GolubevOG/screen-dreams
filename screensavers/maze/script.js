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
/* Maze — лабиринт, который проходят на глазах у зрителя.
 *
 * Лабиринт строится алгоритмом «рекурсивный откат»: из стартовой клетки
 * пробиваемся в случайного непосещённого соседа, снося стену между
 * ними, и идём дальше. Уперлись в тупик — откатываемся по стеку к первой
 * клетке, где ещё есть куда идти. Так рождается «идеальный» лабиринт:
 * между любыми двумя точками ровно один путь, никаких петель.
 *
 * Сцена живёт тремя фазами, и это главное в ней:
 *   1. Рост. Стены прорастают от старта, как корни: видно, где
 *      строитель сейчас — там светится искра.
 *   2. Поиск. По готовому лабиринту ходит решатель. Он идёт вслепую
 *      и откатывается из тупиков, а не «знает» путь заранее.
 *   3. Показ. Найденный путь обводится нитью, затем лабиринт
 *      растворяется и всё начинается заново.
 *
 * Слои: градиентная тьма → тени стен → тело стен → светлая кромка →
 * след решателя → путь → искры → виньетка.
 */
SS.start({
    title: 'Maze',

    init(s) {
        s.random = SS.rng(20250426);
        this.generate(s);
    },

    /* Направления: N, E, S, W. dx/dy для перехода. */
    DIRS: [[0, -1], [1, 0], [0, 1], [-1, 0]],
    OPP: [2, 3, 0, 1],

    /** Полная генерация поля. Вызывается при старте, resize и сбросе. */
    generate(s) {
        const { w, h } = s;

        /* Поле не должно прилипать к краям экрана: вплотную лабиринт
         * читается как текстура-заливка, а с полями — как предмет,
         * лежащий на столе. Поэтому считаем площадь с отступом. */
        const padX = w * 0.055;
        const padY = h * 0.070;
        s.cell = Math.max(18, Math.min(44, Math.round(Math.min(w * 0.89, h * 0.86) / 20)));
        s.cols = Math.max(6, Math.floor((w - padX * 2) / s.cell));
        s.rows = Math.max(6, Math.floor((h - padY * 2) / s.cell));
        s.ox = (w - s.cols * s.cell) * 0.5;
        s.oy = (h - s.rows * s.cell) * 0.5;
        s._w = w;
        s._h = h;

        const n = s.cols * s.rows;

        /* walls: битовая маска N/E/S/W. 1 — стена на месте. */
        s.walls = new Uint8Array(n).fill(15);
        s.visited = new Uint8Array(n);
        s.orderCount = 0;

        /* Стек рекурсивного отката — массив индексов */
        s.stack = [0];
        s.visited[0] = 1;
        s.orderCount = 1;

        s.phase = 'grow';
        s.phaseTime = 0;
        s.done = 0;

        /* Решатель */
        s.solver = null;
        s.trail = new Uint8Array(n);
        /* Яркость следа: гаснет во времени, поэтому за решателем
         * остаётся тающий след, а не залитые коричневым коридоры.
         * Без затухания к середине поиска половина поля становится
         * грязно-бурой и стены теряются. */
        s.trailGlow = new Float32Array(n);
        s.path = [];

        /* Искры: пыль, поднятая строителем. Без них картинка
         * слишком стерильна — это же не чертёж, а живой процесс. */
        s.sparks = [];
    },

    /** Один шаг генерации: снимаем стену и переходим в новую клетку. */
    growStep(s) {
        const { cols, rows, walls, visited, stack } = s;

        if (!stack.length) {
            s.phase = 'solve';
            s.phaseTime = 0;
            s.solver = { stack: [0], goal: cols * rows - 1, cur: 0 };
            s.trail[0] = 1;
            return;
        }

        const cur = stack[stack.length - 1];
        const cx = cur % cols;
        const cy = (cur / cols) | 0;

        /* Собираем непосещённых соседей */
        const cd = [];
        const ci = [];
        for (let d = 0; d < 4; d++) {
            const nx = cx + this.DIRS[d][0];
            const ny = cy + this.DIRS[d][1];
            if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
            const ni = ny * cols + nx;
            if (visited[ni]) continue;
            cd.push(d);
            ci.push(ni);
        }

        if (!cd.length) {
            /* Тупик: откат по стеку, пока не найдём развилку */
            stack.pop();
            return;
        }

        const k = (s.random() * cd.length) | 0;
        const d = cd[k];
        const ni = ci[k];

        /* Сносим стену с обеих сторон: лабиринт симметричен */
        walls[cur] &= ~(1 << d);
        walls[ni] &= ~(1 << this.OPP[d]);

        visited[ni] = 1;
        s.orderCount++;
        stack.push(ni);

        /* Искра в месте, где только что пробили стену */
        const px = s.ox + (cx + 0.5 + this.DIRS[d][0] * 0.5) * s.cell;
        const py = s.oy + (cy + 0.5 + this.DIRS[d][1] * 0.5) * s.cell;
        s.sparks.push({
            x: px, y: py, life: 1,
            vx: (s.random() - 0.5) * 40,
            vy: -10 - s.random() * 30
        });
    },

    /**
     * Решатель: поиск в глубину от входа к выходу. Он идёт вслепую,
     * поэтому в тупиках откатывается — и зритель видит, как путь
     * отступает. Это честнее, чем сразу нарисовать готовый маршрут.
     */
    solveStep(s) {
        const sv = s.solver;
        if (!sv) return;

        const { cols, walls } = s;

        if (sv.cur === sv.goal) {
            /* Дошли: копия стека и есть маршрут */
            s.path = sv.stack.slice();
            s.phase = 'show';
            s.phaseTime = 0;
            return;
        }

        const cur = sv.cur;
        const cx = cur % cols;
        const cy = (cur / cols) | 0;

        /* Кандидаты — соседи без стены и ещё не пройденные */
        const cand = [];
        for (let d = 0; d < 4; d++) {
            if (walls[cur] & (1 << d)) continue;
            const nx = cx + this.DIRS[d][0];
            const ny = cy + this.DIRS[d][1];
            if (nx < 0 || nx >= cols || ny < 0 || ny >= s.rows) continue;
            const ni = ny * cols + nx;
            if (s.trail[ni]) continue;
            cand.push(ni);
        }

        if (cand.length) {
            const ni = cand[(s.random() * cand.length) | 0];
            sv.stack.push(ni);
            sv.cur = ni;
            s.trail[ni] = 1;
            s.trailGlow[ni] = 1;
        } else {
            /* Тупик: шаг назад. Откат тоже помечаем — видно, что
             * решатель здесь уже был */
            sv.stack.pop();
            if (sv.stack.length) {
                sv.cur = sv.stack[sv.stack.length - 1];
                s.trailGlow[sv.cur] = 0.7;
            }
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* При resize пересобираем поле: лабиринт должен совпадать с окном */
        if (w !== s._w || h !== s._h) this.generate(s);

        /* --- Фон: глубокая ночь с холодным свечением из центра --- */
        const bg = ctx.createRadialGradient(
            w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.80
        );
        bg.addColorStop(0, '#101a2e');
        bg.addColorStop(0.45, '#080d18');
        bg.addColorStop(1, '#020308');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Два цветных сгустка: лабиринт освещён неравномерно, один
         * бок уходит в тёплый фиолетовый, другой — в холодный синий.
         * Это даёт объём плоской сетке. */
        SS.glow(ctx, w * 0.22, h * 0.80, Math.max(w, h) * 0.50,
            'rgba(120,80,190,0.9)', 0.10);
        SS.glow(ctx, w * 0.80, h * 0.20, Math.max(w, h) * 0.45,
            'rgba(60,140,190,0.9)', 0.09);

        /* Фонарь: свет идёт за тем, кто работает. Стены рядом с ним
         * светлее — лабиринт перестаёт быть равномерной сеткой и
         * превращается в освещённый лабиринт в темноте. */
        const worker = s.phase === 'solve' && s.solver ? s.solver.cur
            : (s.phase === 'grow' && s.stack.length ? s.stack[s.stack.length - 1] : -1);
        if (worker >= 0) {
            const lx = s.ox + (worker % s.cols + 0.5) * s.cell;
            const ly = s.oy + (((worker / s.cols) | 0) + 0.5) * s.cell;
            const warm = s.phase === 'grow' ? 'rgba(110,200,255,0.95)' : 'rgba(255,170,95,0.95)';
            SS.glow(ctx, lx, ly, s.cell * 7.5, warm, 0.16);
            SS.glow(ctx, lx, ly, s.cell * 3.0, warm, 0.14);
        }

        /* --- Машина времени сцены --- */
        s.phaseTime += dt;
        const total = s.cols * s.rows;

        if (s.phase === 'grow') {
            /* Рост идёт рывками, но быстро: лабиринт должен собраться
             * за несколько секунд, а не за минуту. Число шагов в
             * секунду привязано к площади поля, чтобы на большом
             * экране сцена не тянулась вдвое дольше. */
            const perSecond = Math.max(60, total * 1.6);
            s.done += perSecond * dt;
            let guard = 0;
            while (s.done >= 1 && guard < 200) {
                this.growStep(s);
                s.done -= 1;
                guard++;
                if (s.phase !== 'grow') break;
            }
        } else if (s.phase === 'solve') {
            /* Скорость решателя. total*0.5 — это весь лабиринт за две
             * секунды: след заливал поле целиком. 0.13 — примерно
             * двенадцать секунд на проход, и движение читается. */
            const perSecond = Math.max(14, total * 0.13);
            s.done += perSecond * dt;
            let guard = 0;
            while (s.done >= 1 && guard < 60) {
                this.solveStep(s);
                s.done -= 1;
                guard++;
                if (s.phase !== 'solve') break;
            }
        } else if (s.phase === 'show') {
            if (s.phaseTime > 5.2) {
                /* Сброс: лабиринт уходит, начинается новый */
                this.generate(s);
            }
        }

        this.drawMaze(s, t);
        this.drawTrail(s, t, dt);
        this.drawPath(s, t);
        this.drawSparks(s, dt);

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Стены: тень, тело, светлая кромка — три прохода по одному пути. */
    drawMaze(s, t) {
        const { ctx } = s;
        const cell = s.cell;
        const total = s.cols * s.rows;
        const prog = s.orderCount / total;

        ctx.save();
        ctx.lineCap = 'square';

        /* Подложка под лабиринтом: мягкая тень смещена вниз. Лабиринт
         * лежит на поверхности, а не проступает из чёрноты. */
        const shadowGrad = ctx.createLinearGradient(0, s.oy, 0, s.oy + s.rows * cell);
        shadowGrad.addColorStop(0, 'rgba(8,14,26,0.55)');
        shadowGrad.addColorStop(1, 'rgba(6,10,20,0.70)');
        ctx.fillStyle = shadowGrad;
        ctx.fillRect(s.ox - cell * 0.5, s.oy - cell * 0.5,
            s.cols * cell + cell, s.rows * cell + cell);

        /* Тёплый отсвет снизу: холодные стены на тёплой земле —
         * это и есть контраст, которого не хватало плоской картинке */
        const floor = ctx.createRadialGradient(
            s.ox + s.cols * cell * 0.55, s.oy + s.rows * cell,
            0,
            s.ox + s.cols * cell * 0.55, s.oy + s.rows * cell,
            s.rows * cell * 0.9
        );
        floor.addColorStop(0, 'rgba(150,96,50,0.30)');
        floor.addColorStop(0.5, 'rgba(110,70,40,0.12)');
        floor.addColorStop(1, 'rgba(60,40,30,0)');
        ctx.fillStyle = floor;
        ctx.fillRect(s.ox - cell, s.oy - cell,
            s.cols * cell + cell * 2, s.rows * cell + cell * 2);

        /* Тень стен: широкий тёмный штрих под телом. Даёт ощущение,
         * что стены стоят над полом, а не лежат на нём. */
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.lineWidth = Math.max(2.5, cell * 0.22);
        this.traceWalls(s, ctx);
        ctx.stroke();

        /* Тело стен: холодный синий. Градиент по вертикали —
         * верхние стены светлее, нижние тонут в тени. */
        const wallGrad = ctx.createLinearGradient(0, s.oy, 0, s.oy + s.rows * cell);
        wallGrad.addColorStop(0, SS.hsl(205, 70, 56, 0.98));
        wallGrad.addColorStop(0.45, SS.hsl(214, 64, 40, 0.98));
        wallGrad.addColorStop(1, SS.hsl(226, 58, 26, 0.98));
        ctx.strokeStyle = wallGrad;
        ctx.lineWidth = Math.max(1.4, cell * 0.10);
        this.traceWalls(s, ctx);
        ctx.stroke();

        /* Светлая кромка: стена подсвечена сверху, как грань камня */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = SS.hsl(196, 95, 72, 0.26);
        ctx.lineWidth = Math.max(0.8, cell * 0.032);
        this.traceWalls(s, ctx);
        ctx.stroke();
        ctx.restore();

        ctx.restore();

        /* --- Строитель: яркий холодный маяк --- */
        if (s.phase === 'grow' && s.stack.length) {
            const cur = s.stack[s.stack.length - 1];
            const cx = s.ox + (cur % s.cols + 0.5) * cell;
            const cy = s.oy + (((cur / s.cols) | 0) + 0.5) * cell;
            const pulse = 0.6 + 0.4 * Math.sin(t * 6);
            SS.glow(ctx, cx, cy, cell * 3.4, 'rgba(120,215,255,0.95)', 0.26 * pulse);
            SS.glow(ctx, cx, cy, cell * 1.1, 'rgba(225,250,255,0.95)', 0.50 * pulse);
        }

        /* --- Решатель: тёплый огонёк, другой по цвету --- */
        if (s.phase === 'solve' && s.solver) {
            const cur = s.solver.cur;
            const cx = s.ox + (cur % s.cols + 0.5) * cell;
            const cy = s.oy + (((cur / s.cols) | 0) + 0.5) * cell;
            const pulse = 0.6 + 0.4 * Math.sin(t * 5);
            SS.glow(ctx, cx, cy, cell * 2.8, 'rgba(255,170,90,0.95)', 0.32 * pulse);
            SS.glow(ctx, cx, cy, cell * 0.9, 'rgba(255,242,215,0.95)', 0.58 * pulse);
        }

        this.drawGates(s, t, prog);
        /* Пылинки в луче фонаря: крошечные светящиеся точки, которые
         * делают воздух видимым. Без них лабиринт — просто чертёж. */
        const worker = s.phase === 'solve' && s.solver ? s.solver.cur
            : (s.phase === 'grow' && s.stack.length ? s.stack[s.stack.length - 1] : -1);
        if (worker >= 0) {
            const lx = s.ox + (worker % s.cols + 0.5) * cell;
            const ly = s.oy + (((worker / s.cols) | 0) + 0.5) * cell;
            this.drawDust(s, t, lx, ly);
        }
    },

    /** Пыль в конусе света над лабиринтом. */
    drawDust(s, t, lx, ly) {
        const { ctx } = s;
        if (!s.dust) {
            const r = s.random;
            s.dust = [];
            for (let i = 0; i < 80; i++) {
                s.dust.push({
                    a: r() * SS.TAU,
                    d: 0.2 + r() * 1.0,
                    z: 0.3 + r() * 0.7,
                    spin: (r() - 0.5) * 0.5,
                    bob: r() * SS.TAU
                });
            }
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rr = s.cell * 9;
        for (let i = 0; i < s.dust.length; i++) {
            const p = s.dust[i];
            const ang = p.a + t * p.spin * 0.4;
            const dist = p.d * rr * (0.55 + 0.45 * Math.sin(t * 0.6 + p.bob));
            const x = lx + Math.cos(ang) * dist;
            const y = ly + Math.sin(ang) * dist * 0.62
                + Math.sin(t * 0.9 + p.bob) * s.cell * 0.4;
            /* Чем дальше от фонаря, тем бледнее пылинка */
            const falloff = 1 - dist / rr;
            if (falloff <= 0.03) continue;
            const a = 0.28 * falloff * falloff * (0.6 + 0.4 * Math.sin(t * 2.1 + p.bob));

            ctx.fillStyle = 'rgba(210,235,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, p.z * 1.5, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /**
     * Обводка стен одним путём. Верх и лево каждой клетки рисуем всегда,
     * низ и право — только на границе поля: так каждая стена попадает
     * в путь ровно один раз, и полупрозрачные слои не складываются.
     */
    traceWalls(s, ctx) {
        const { cols, rows, walls } = s;
        const cell = s.cell;

        ctx.beginPath();
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
                const m = walls[y * cols + x];
                const px = s.ox + x * cell;
                const py = s.oy + y * cell;

                if (m & 1) {
                    ctx.moveTo(px, py);
                    ctx.lineTo(px + cell, py);
                }
                if (m & 8) {
                    ctx.moveTo(px, py);
                    ctx.lineTo(px, py + cell);
                }
                if (y === rows - 1 && (m & 4)) {
                    ctx.moveTo(px, py + cell);
                    ctx.lineTo(px + cell, py + cell);
                }
                if (x === cols - 1 && (m & 2)) {
                    ctx.moveTo(px + cell, py);
                    ctx.lineTo(px + cell, py + cell);
                }
            }
        }
    },

    /** Вход и выход: ромб на старте, круг на финише, оба пульсируют. */
    drawGates(s, t, prog) {
        const { ctx } = s;
        const cell = s.cell;
        const pulse = 0.7 + 0.3 * Math.sin(t * 2.2);

        /* Вход — левый верхний угол */
        const ex = s.ox + cell * 0.5;
        const ey = s.oy + cell * 0.5;
        ctx.save();
        ctx.strokeStyle = SS.hsl(42, 92, 62, 0.80 * pulse);
        ctx.lineWidth = Math.max(1.4, cell * 0.065);
        ctx.beginPath();
        ctx.moveTo(ex, ey - cell * 0.26);
        ctx.lineTo(ex + cell * 0.26, ey);
        ctx.lineTo(ex, ey + cell * 0.26);
        ctx.lineTo(ex - cell * 0.26, ey);
        ctx.closePath();
        ctx.stroke();
        ctx.restore();

        /* Выход — правый нижний угол. Показываем только когда
         * лабиринт достроен, иначе это спойлер */
        if (prog > 0.90) {
            const gx = s.ox + (s.cols - 0.5) * cell;
            const gy = s.oy + (s.rows - 0.5) * cell;
            SS.glow(ctx, gx, gy, cell * 2.2, 'rgba(255,220,140,0.95)', 0.26 * pulse);
            ctx.strokeStyle = SS.hsl(48, 95, 66, 0.85 * pulse);
            ctx.lineWidth = Math.max(1.4, cell * 0.065);
            ctx.beginPath();
            ctx.arc(gx, gy, cell * 0.28, 0, SS.TAU);
            ctx.stroke();
        }
    },

    /** След решателя: клетки, где он уже был. Яркость гаснет. */
    drawTrail(s, t, dt) {
        if (s.phase !== 'solve' && s.phase !== 'show') return;
        const { ctx } = s;
        const cell = s.cell;

        /* Затухание: след живёт около полутора секунд. Умножаем на
         * dt-независимый коэффициент, чтобы скорость не зависела от fps */
        const fade = Math.pow(0.10, dt);
        for (let i = 0; i < s.trailGlow.length; i++) {
            if (s.trailGlow[i] > 0.004) s.trailGlow[i] *= fade;
            else if (s.trailGlow[i] !== 0) s.trailGlow[i] = 0;
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Три уровня яркости вместо одного: альфа заливки должна
         * зависеть от свежести следа, иначе погасшие клетки рисуются
         * с той же силой, что и только что пройденные. */
        const levels = [0.055, 0.13, 0.26];
        for (let lv = 0; lv < levels.length; lv++) {
            const lo = lv === 0 ? 0.02 : (lv === 1 ? 0.25 : 0.6);
            const hi = lv === 0 ? 0.25 : (lv === 1 ? 0.6 : 1.01);

            ctx.beginPath();
            let any = false;
            for (let y = 0; y < s.rows; y++) {
                for (let x = 0; x < s.cols; x++) {
                    const idx = y * s.cols + x;
                    const g = s.trailGlow[idx];
                    if (g < lo || g >= hi) continue;
                    /* Ромб внутри клетки: след не сливается со стенами */
                    const cx = s.ox + (x + 0.5) * cell;
                    const cy = s.oy + (y + 0.5) * cell;
                    const r = cell * 0.16;
                    ctx.moveTo(cx, cy - r);
                    ctx.lineTo(cx + r, cy);
                    ctx.lineTo(cx, cy + r);
                    ctx.lineTo(cx - r, cy);
                    ctx.closePath();
                    any = true;
                }
            }
            if (!any) continue;
            ctx.fillStyle = 'rgba(255,190,120,' + levels[lv] + ')';
            ctx.fill();
        }
        ctx.restore();
    },

    /** Найденный путь: нить по центрам клеток. */
    drawPath(s, t) {
        if (s.phase !== 'show' || s.path.length < 2) return;
        const { ctx } = s;
        const cell = s.cell;

        /* Нить прорисовывается постепенно — так видно направление */
        const drawTime = Math.min(1, s.phaseTime / 2.2);
        const count = Math.max(2, Math.floor(s.path.length * drawTime));

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        /* Широкий ореол, затем ядро — два прохода */
        for (let pass = 0; pass < 2; pass++) {
            ctx.beginPath();
            for (let i = 0; i < count; i++) {
                const idx = s.path[i];
                const cx = s.ox + (idx % s.cols + 0.5) * cell;
                const cy = s.oy + (((idx / s.cols) | 0) + 0.5) * cell;
                if (i === 0) ctx.moveTo(cx, cy);
                else ctx.lineTo(cx, cy);
            }
            if (pass === 0) {
                ctx.strokeStyle = 'rgba(255,150,70,0.16)';
                ctx.lineWidth = cell * 0.44;
            } else {
                ctx.strokeStyle = 'rgba(255,238,205,0.90)';
                ctx.lineWidth = cell * 0.090;
            }
            ctx.stroke();
        }

        /* Голова нити — светлячок, добежавший до финиша */
        if (drawTime >= 1) {
            const idx = s.path[s.path.length - 1];
            const hx = s.ox + (idx % s.cols + 0.5) * cell;
            const hy = s.oy + (((idx / s.cols) | 0) + 0.5) * cell;
            SS.glow(ctx, hx, hy, cell * 2.4, 'rgba(255,214,150,0.95)', 0.28);
        }
        ctx.restore();
    },

    /** Искры от строителя: короткая жизнь, гравитация вниз. */
    drawSparks(s, dt) {
        const { ctx } = s;
        if (!s.sparks.length) return;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = s.sparks.length - 1; i >= 0; i--) {
            const sp = s.sparks[i];
            sp.life -= dt * 1.6;
            if (sp.life <= 0) {
                s.sparks.splice(i, 1);
                continue;
            }
            sp.x += sp.vx * dt;
            sp.y += sp.vy * dt;
            sp.vy += 34 * dt;

            ctx.fillStyle = 'rgba(170,235,255,' + (sp.life * 0.55).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, 1.4 * sp.life + 0.4, 0, SS.TAU);
            ctx.fill();
        }
        /* Ограничиваем длину списка: за минуту роста искр много */
        if (s.sparks.length > 220) s.sparks.splice(0, s.sparks.length - 220);
        ctx.restore();
    }
});
