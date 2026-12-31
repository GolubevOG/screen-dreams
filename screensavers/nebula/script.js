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
/* Nebula — газовое облако в глубоком космосе.
 *
 * Слои (сзади вперёд):
 *   1. глубокий фон: радиальный градиент индиго → почти чёрный по краям
 *   2. дальний газ — крупные мягкие массы, сильно размыты, медленный дрейф
 *   3. ближний газ — мелкая волокнистая структура, малиновые и бирюзовые прожилки
 *   4. светящиеся филаменты по волокнам плотного газа (аддитивно)
 *   5. тёмные пылевые прожилки поверх газа
 *   6. ядро туманности — аддитивное свечение с дыханием
 *   7. звёзды двух глубин: дальняя пыль и ближние с крестовыми бликами
 *   8. виньетка
 *
 * Газовые текстуры считаются один раз в init по fbm-шуму с доменным
 * искажением координат: без него шум выглядит ватой, с ним — завитками газа.
 * Плотность газа — это произведение маски областей, фрактального шума и
 * ridged-волокон, а яркость модулируется расстоянием до ядра: тело туманности
 * тёмное и волокнистое, светится только область вокруг ядра.
 */
SS.start({
    title: 'Nebula',

    init(s) {
        s.noise = SS.makeNoise(20261125);
        s.random = SS.rng(4242);

        // Текстуры газа в половинном разрешении: на экран растягиваются с блюром
        s.gw = Math.round(SS.clamp(s.w * 0.62, 380, 760));
        s.gh = Math.round(SS.clamp((s.gw * s.h) / s.w, 210, 760));

        // Ядро смещено от центра, чтобы кадр не был симметричным
        s.core = { x: 0.50, y: 0.46 };

        // Дальний газ: широкие области, кадр покрыт неравномерно
        s.blobsFar = [
            { u: 0.34, v: 0.28, ru: 0.40, rv: 0.44, str: 1.00 },
            { u: 0.78, v: 0.72, ru: 0.32, rv: 0.38, str: 0.82 },
            { u: 0.56, v: 0.62, ru: 0.30, rv: 0.30, str: 0.55 }
        ];
        // Ближний газ: компактная плотная масса вокруг ядра
        s.blobsNear = [
            { u: 0.44, v: 0.50, ru: 0.26, rv: 0.30, str: 1.00 },
            { u: 0.66, v: 0.24, ru: 0.17, rv: 0.19, str: 0.62 },
            { u: 0.24, v: 0.78, ru: 0.19, rv: 0.17, str: 0.55 },
            { u: 0.60, v: 0.68, ru: 0.20, rv: 0.18, str: 0.45 }
        ];

        s.far = this.buildGas(s, {
            seed: 3.1, freq: 2.0, oct: 5, hue: 268, thr: 0.30,
            coreU: 0.50, coreV: 0.44, lightK: 2.4, lightPow: 0.75,
            fiberK: 2.2, blobs: s.blobsFar
        });
        s.near = this.buildGas(s, {
            seed: 21.7, freq: 3.2, oct: 6, hue: 304, thr: 0.34,
            coreU: 0.46, coreV: 0.50, lightK: 3.4, lightPow: 0.9,
            fiberK: 4.4, blobs: s.blobsNear
        });

        s.fil = this.buildFilaments(s);
        s.dust = this.buildDust(s);

        // Звёзды: дальние — мелкая пыль, ближние — крупные с мерцанием
        s.starsFar = [];
        const farCount = Math.round((s.w * s.h) / 1250);
        for (let i = 0; i < farCount; i++) {
            s.starsFar.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.4 + s.random() * 0.6,
                a: 0.14 + s.random() * 0.30,
                warm: s.random() > 0.86
            });
        }

        s.starsNear = [];
        for (let i = 0; i < 140; i++) {
            s.starsNear.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.9 + s.random() * 1.8,
                phase: s.random() * SS.TAU,
                speed: 0.5 + s.random() * 1.7,
                base: 0.45 + s.random() * 0.5,
                warm: s.random() > 0.72
            });
        }

        // Яркие звёзды с крестовым бликом
        s.flares = [];
        for (let i = 0; i < 5; i++) {
            s.flares.push({
                x: (0.08 + s.random() * 0.84) * s.w,
                y: (0.06 + s.random() * 0.8) * s.h,
                r: 1.5 + s.random() * 1.3,
                phase: s.random() * SS.TAU
            });
        }

        s.pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    },

    /** Сумма узких гауссиан со рваными краями — «карта областей». */
    maskAt(s, u, v, blobs, aspect) {
        const n = s.noise;
        let mask = 0;
        for (let i = 0; i < blobs.length; i++) {
            const b = blobs[i];
            const du = (u - b.u) / b.ru;
            const dv = ((v - b.v) * aspect) / b.rv;
            const dist2 = du * du + dv * dv;
            if (dist2 > 3.2) continue;
            const ragged = 0.45 + n.fbm(u * 3.1 + i * 17.3, v * 3.1 + i * 9.1, 3, 2.1, 0.55) * 1.15;
            mask += Math.exp(-dist2 * 2.8) * b.str * ragged;
        }
        return SS.clamp(mask, 0, 1.25);
    },

    /** Строит текстуру газа по fbm с доменным искажением координат. */
    buildGas(s, o) {
        const gw = s.gw;
        const gh = s.gh;
        const aspect = gh / gw;
        const n = s.noise;
        const c = document.createElement('canvas');
        c.width = gw;
        c.height = gh;
        const g = c.getContext('2d');
        const img = g.createImageData(gw, gh);
        const d = img.data;

        for (let y = 0; y < gh; y++) {
            const v = y / (gh - 1);
            for (let x = 0; x < gw; x++) {
                const u = x / (gw - 1);
                const idx = (y * gw + x) * 4;

                // Доменное искажение: два поля шума сдвигают координаты
                const qx = n(u * 1.7 + o.seed, v * 1.7);
                const qy = n(u * 1.7 + 6.4, v * 1.7 + o.seed);
                const wu = u + (qx - 0.5) * 0.62;
                const wv = v + (qy - 0.5) * 0.62;

                const base = n.fbm(wu * o.freq, wv * o.freq, o.oct, 2.07, 0.56);
                const fine = n.fbm(wu * o.freq * 2.8 + 4.3, wv * o.freq * 2.8 + 9.1, 4, 2.2, 0.5);
                const dens = base * 0.74 + fine * 0.26;

                const mask = this.maskAt(s, u, v, o.blobs, aspect);
                if (mask <= 0.02) {
                    d[idx + 3] = 0;
                    continue;
                }

                // Волокна: ridged-шум даёт жгуты, а не вату
                const rid = Math.abs(n.fbm(wu * o.freq * o.fiberK, wv * o.freq * o.fiberK, 4, 2.1, 0.52) - 0.5) * 2;
                const fiber = Math.pow(SS.clamp(1 - rid, 0, 1), 2.4);

                // Тело газа: плотность × маска, с волокнистой модуляцией
                const value = dens * (0.62 + mask * 0.62) - o.thr;
                let a = SS.smoothstep(value / 0.30);
                a = Math.pow(a, 1.7) * (0.22 + fiber * 1.15) * Math.min(1, mask * 1.15);
                if (a <= 0.006) {
                    d[idx + 3] = 0;
                    continue;
                }

                // Освещённость: только то, что рядом с ядром, реально светится
                const cdu = (u - o.coreU) * 1.3;
                const cdv = (v - o.coreV) * aspect * 1.3;
                const glow = Math.pow(Math.exp(-(cdu * cdu + cdv * cdv) * o.lightK), o.lightPow);
                const lit = Math.pow(glow, 1.5) * (0.5 + dens * 0.8);

                // Цвет: глубокий фиолетовый в тени → малиновый у ядра,
                // бирюза на разреженных краях. Узкий веер, не радуга.
                const tint = n.fbm(wu * 1.2 + 8.5, wv * 1.2 + 2.4, 3, 2.0, 0.5);
                const edge = SS.clamp((0.56 - dens) * 2.4, 0, 1);
                let hue = 244 + (tint - 0.5) * 22 + dens * 16 + lit * 44;
                hue = SS.lerp(hue, 186, edge * 0.55);

                const sat = 0.90 - edge * 0.26;
                // Тело почти не светится само: объём даёт только свет ядра
                const lig = 0.020 + fiber * 0.028 + Math.pow(dens, 2.2) * 0.045 + lit * 0.36;

                const rgb = hslToRgb(hue, sat, SS.clamp(lig, 0, 0.62));
                d[idx] = rgb[0];
                d[idx + 1] = rgb[1];
                d[idx + 2] = rgb[2];
                // Тёмный газ почти прозрачен — фон просвечивает, это и есть глубина
                d[idx + 3] = Math.min(255, a * (0.16 + lit * 0.92) * 255);
            }
        }

        g.putImageData(img, 0, 0);
        return c;
    },

    /** Светящиеся волокна: аддитивно подсвечивают плотные жгуты у ядра. */
    buildFilaments(s) {
        const gw = s.gw;
        const gh = s.gh;
        const aspect = gh / gw;
        const n = s.noise;
        const c = document.createElement('canvas');
        c.width = gw;
        c.height = gh;
        const g = c.getContext('2d');
        const img = g.createImageData(gw, gh);
        const d = img.data;
        const seed = 21.7;

        for (let y = 0; y < gh; y++) {
            const v = y / (gh - 1);
            for (let x = 0; x < gw; x++) {
                const u = x / (gw - 1);
                const idx = (y * gw + x) * 4;

                const qx = n(u * 1.7 + seed, v * 1.7);
                const qy = n(u * 1.7 + 6.4, v * 1.7 + seed);
                const wu = u + (qx - 0.5) * 0.62;
                const wv = v + (qy - 0.5) * 0.62;
                const dens = n.fbm(wu * 3.2, wv * 3.2, 6, 2.07, 0.56);

                // Узкая полоса на границе плотного тела — светящаяся кромка
                const rim = Math.pow(Math.max(0, 1 - Math.abs(dens - 0.47) * 9), 3.0);
                if (rim <= 0.02) {
                    d[idx + 3] = 0;
                    continue;
                }

                // Светятся только кромки внутри тела туманности
                const mask = this.maskAt(s, u, v, s.blobsNear, aspect);
                const du = (u - 0.45) / 0.28;
                const dv = ((v - 0.51) * aspect) / 0.32;
                const near = Math.exp(-(du * du + dv * dv) * 1.4);
                const a = rim * Math.min(1, mask * 1.2) * near * 0.85;
                if (a <= 0.02) {
                    d[idx + 3] = 0;
                    continue;
                }

                // Кромки холоднее тела: бирюза → бледно-розовый
                const hue = SS.lerp(192, 318, n(wu * 2.4 + 4, wv * 2.4));
                const rgb = hslToRgb(hue, 0.92, 0.60 + rim * 0.26);
                d[idx] = rgb[0];
                d[idx + 1] = rgb[1];
                d[idx + 2] = rgb[2];
                d[idx + 3] = a * 255;
            }
        }

        g.putImageData(img, 0, 0);
        return c;
    },

    /** Тёмные пылевые прожилки: извилистые волокна поверх газа. */
    buildDust(s) {
        const gw = s.gw;
        const gh = s.gh;
        const aspect = gh / gw;
        const n = s.noise;
        const c = document.createElement('canvas');
        c.width = gw;
        c.height = gh;
        const g = c.getContext('2d');
        const img = g.createImageData(gw, gh);
        const d = img.data;

        for (let y = 0; y < gh; y++) {
            const v = y / (gh - 1);
            for (let x = 0; x < gw; x++) {
                const u = x / (gw - 1);
                const idx = (y * gw + x) * 4;

                // Волокна = узкая полоса ridge-шума (2*|n-0.5|)
                const qx = n(u * 2.0 + 41.3, v * 2.0);
                const qy = n(u * 2.0 + 6.4, v * 2.0 + 41.3);
                const wu = u + (qx - 0.5) * 0.5;
                const wv = v + (qy - 0.5) * 0.5;
                const rid = Math.abs(n.fbm(wu * 4.0, wv * 4.0, 5, 2.11, 0.54) - 0.5) * 2;
                const fiber = Math.pow(SS.clamp(1 - rid * 9, 0, 1), 1.6);
                if (fiber <= 0.03) {
                    d[idx + 3] = 0;
                    continue;
                }

                // Прожилки лежат в теле туманности — в пустоте их не видно
                const mask = this.maskAt(s, u, v, s.blobsNear, aspect);
                const a = fiber * Math.min(1, mask) * 0.75;
                if (a <= 0.02) {
                    d[idx + 3] = 0;
                    continue;
                }

                d[idx] = 3;
                d[idx + 1] = 2;
                d[idx + 2] = 9;
                d[idx + 3] = a * 255;
            }
        }

        g.putImageData(img, 0, 0);
        return c;
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Параллакс от курсора сглаживается, чтобы камера «плыла»
        s.pointer.x += (s.pointer.tx - s.pointer.x) * 0.04;
        s.pointer.y += (s.pointer.ty - s.pointer.y) * 0.04;
        const px = s.pointer.x * 26;
        const py = s.pointer.y * 18;

        // Дыхание сцены: масштаб и яркость, период ~48 с
        const breath = 0.5 + 0.5 * Math.sin(t * 0.13);
        const scale = 1 + breath * 0.06;
        const gain = 0.86 + breath * 0.26;
        const rot = t * 0.0072;

        const coreX = s.core.x * w - px;
        const coreY = s.core.y * h - py;

        /* ---- 1. Фон ---- */
        const bg = ctx.createRadialGradient(coreX, coreY, 0, w * 0.5, h * 0.5, Math.max(w, h) * 1.0);
        bg.addColorStop(0, '#150e30');
        bg.addColorStop(0.26, '#0b0822');
        bg.addColorStop(0.60, '#050410');
        bg.addColorStop(1, '#010103');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* ---- 2. Дальний газ ---- */
        this.layer(s, s.far, coreX - w * 0.02, coreY + h * 0.02, scale * 1.16, rot * 0.7, 0.80 * gain, 22, 0.10);
        /* ---- 3. Ближний газ ---- */
        this.layer(s, s.near, coreX - w * 0.02, coreY, scale * 1.04, -rot, 0.98 * gain, 1.4, 0.20);

        /* ---- 4. Филаменты (аддитивно) ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.12 * gain;
        this.stamp(ctx, s.fil, w, h, coreX - w * 0.02, coreY, scale * 1.04, -rot);
        ctx.filter = 'blur(' + Math.round(1.2 * s.quality) + 'px)';
        ctx.globalAlpha = 0.24 * gain;
        this.stamp(ctx, s.fil, w, h, coreX - w * 0.02, coreY, scale * 1.04, -rot);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- 5. Пыль поверх газа ---- */
        ctx.save();
        ctx.filter = 'blur(' + Math.round(2 * s.quality) + 'px)';
        ctx.globalAlpha = 0.70;
        this.stamp(ctx, s.dust, w, h, coreX - w * 0.02, coreY, scale * 1.04, rot * 1.4);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- 6. Ядро ---- */
        const pulse = 0.72 + 0.28 * Math.sin(t * 0.42) + breath * 0.1;
        const m = Math.min(w, h);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, coreX, coreY, m * 0.52, 'rgba(122,86,246,0.5)', 0.15 * pulse);
        SS.glow(ctx, coreX, coreY, m * 0.24, 'rgba(206,132,255,0.5)', 0.17 * pulse);
        SS.glow(ctx, coreX, coreY, m * 0.09, 'rgba(255,232,255,0.55)', 0.26 * pulse);
        SS.glow(ctx, coreX + w * 0.19, coreY + h * 0.13, m * 0.22, 'rgba(52,182,220,0.45)', 0.10 * pulse);
        ctx.restore();

        /* ---- 7. Звёзды ---- */
        this.drawStars(s, px, py);

        /* ---- 8. Виньетка ---- */
        SS.vignette(ctx, w, h, 0.88);
    },

    /** Газовая масса: тело обычным режимом + аддитивный ореол. */
    layer(s, tex, cx, cy, sc, rot, alpha, blur, glowAlpha) {
        const ctx = s.ctx;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.filter = 'blur(' + Math.round(blur * s.quality) + 'px)';
        this.stamp(ctx, tex, s.w, s.h, cx, cy, sc, rot);
        ctx.filter = 'none';

        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = glowAlpha;
        ctx.filter = 'blur(' + Math.round(blur * 3 * s.quality) + 'px)';
        this.stamp(ctx, tex, s.w, s.h, cx, cy, sc * 1.05, rot);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Растягивает текстуру шире кадра, чтобы поворот не открывал углы. */
    stamp(ctx, tex, w, h, cx, cy, sc, rot) {
        const size = Math.max(w, h) * 1.55;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        ctx.scale(sc, sc);
        ctx.drawImage(tex, -size * 0.5, -size * 0.5, size, size);
        ctx.restore();
    },

    drawStars(s, px, py) {
        const { ctx, w, h, t } = s;

        for (let i = 0; i < s.starsFar.length; i++) {
            const st = s.starsFar[i];
            const x = st.x - px * 0.12;
            const y = st.y - py * 0.12;
            if (x < -2 || x > w + 2 || y < -2 || y > h + 2) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,222,190,' + st.a.toFixed(2) + ')'
                : 'rgba(198,212,255,' + st.a.toFixed(2) + ')';
            ctx.fillRect(x, y, st.r, st.r);
        }

        for (let i = 0; i < s.starsNear.length; i++) {
            const st = s.starsNear[i];
            const tw = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            const a = st.base * (0.45 + tw * 0.75);
            const x = st.x - px * 0.34;
            const y = st.y - py * 0.34;
            if (x < -8 || x > w + 8 || y < -8 || y > h + 8) continue;

            ctx.fillStyle = st.warm
                ? 'rgba(255,236,208,' + a.toFixed(3) + ')'
                : 'rgba(226,236,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, st.r, 0, SS.TAU);
            ctx.fill();

            if (st.r > 1.9) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                SS.glow(ctx, x, y, st.r * 7, 'rgba(160,190,255,0.5)', a * 0.3);
                ctx.restore();
            }
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.flares.length; i++) {
            const f = s.flares[i];
            const tw = 0.55 + 0.45 * Math.sin(t * 0.6 + f.phase);
            const x = f.x - px * 0.5;
            const y = f.y - py * 0.5;
            const len = f.r * (16 + tw * 10);
            const g = ctx.createLinearGradient(x - len, y, x + len, y);
            g.addColorStop(0, 'rgba(190,210,255,0)');
            g.addColorStop(0.5, 'rgba(235,240,255,' + (0.42 * tw).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(190,210,255,0)');
            ctx.fillStyle = g;
            ctx.fillRect(x - len, y - 0.7, len * 2, 1.4);

            const gv = ctx.createLinearGradient(x, y - len * 0.7, x, y + len * 0.7);
            gv.addColorStop(0, 'rgba(190,210,255,0)');
            gv.addColorStop(0.5, 'rgba(235,240,255,' + (0.30 * tw).toFixed(3) + ')');
            gv.addColorStop(1, 'rgba(190,210,255,0)');
            ctx.fillStyle = gv;
            ctx.fillRect(x - 0.6, y - len * 0.7, 1.2, len * 1.4);

            SS.glow(ctx, x, y, f.r * 9, 'rgba(220,230,255,0.55)', 0.55 * tw);
        }
        ctx.restore();
    },

    onPointerMove(p, s) {
        s.pointer.tx = p.nx - 0.5;
        s.pointer.ty = p.ny - 0.5;
    },

    onPointerUp(p, s) {
        s.pointer.tx = 0;
        s.pointer.ty = 0;
    }
});

/** HSL (h в градусах, s и l в 0..1) → [r, g, b] 0..255. */
function hslToRgb(hDeg, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = (((hDeg % 360) + 360) % 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let r = 0;
    let g = 0;
    let b = 0;
    if (hp < 1) { r = c; g = x; }
    else if (hp < 2) { r = x; g = c; }
    else if (hp < 3) { g = c; b = x; }
    else if (hp < 4) { g = x; b = c; }
    else if (hp < 5) { r = x; b = c; }
    else { r = c; b = x; }
    const m = l - c / 2;
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
