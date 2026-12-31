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
/* Neon Alley — мокрый переулок ночью: неон в лужах, огни в окнах, дымка.
 *
 * Слои: глубина улицы → два ряда домов с освещёнными окнами → вывески-неон
 * (с мигающей буквой) → фонари на столбах → лужи на асфальте с отражением
 * неона → идущая фигура с зонтом → дождь, летящий по косой → виньетка.
 *
 * Приём. Отражения в лужах не рисуются второй раз: под каждой лужей
 * растягивается вертикальная копия её цвета с рябью, а водная поверхность
 * накладывается полупрозрачным синим слоем. Неоновые вывески сделаны
 * свечением двух радиусов — узкий яркий контур и широкий ореол — так они
 * читаются даже на фоне тёмной стены.
 */
SS.start({
    title: 'Neon Alley',

    init(s) {
        s.random = SS.rng(9494);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;
        const rnd = s.random;

        s.horizon = h * 0.62;
        s.vanishX = w * 0.52;

        /* Дома двумя рядами: слева и справа, сужаются к точке схода */
        s.buildings = [];
        for (let side = 0; side < 2; side++) {
            let depth = 0.06;
            while (depth < 1) {
                const bw = 0.06 + rnd() * 0.08;
                const bh = h * (0.20 + rnd() * 0.35) * (1 - depth * 0.35);
                const bx = side === 0
                    ? s.vanishX - (s.vanishX + w * 0.15) * depth
                    : s.vanishX + (w * 0.85 - s.vanishX) * depth;
                /* Окна */
                const windows = [];
                const wc = 2 + Math.floor(rnd() * 3);
                const wr = 3 + Math.floor(rnd() * 5);
                for (let c = 0; c < wc; c++) {
                    for (let r = 0; r < wr; r++) {
                        windows.push({
                            fx: (c + 0.5) / wc,
                            fy: (r + 0.5) / wr,
                            lit: rnd() < 0.45,
                            warm: rnd() < 0.7,
                            phase: rnd() * SS.TAU
                        });
                    }
                }
                s.buildings.push({ side, depth, bx, bw: bw * w, bh, windows });
                depth += bw * (0.9 + rnd() * 0.5);
            }
        }

        /* Вывески-неон */
        s.signs = [
            { side: 0, d: 0.42, hue: 320, text: 'HOTEL' },
            { side: 1, d: 0.30, hue: 190, text: 'BAR' },
            { side: 0, d: 0.75, hue: 45, text: 'RAMEN' },
            { side: 1, d: 0.62, hue: 300, text: 'LIVE' }
        ];

        /* Лужи: эллипсы на асфальте */
        s.puddles = [];
        for (let i = 0; i < 7; i++) {
            s.puddles.push({
                x: w * (0.1 + rnd() * 0.8),
                y: h * (0.72 + rnd() * 0.26),
                rx: w * (0.05 + rnd() * 0.12),
                ry: h * (0.010 + rnd() * 0.020),
                hue: [320, 190, 45, 300][i % 4]
            });
        }

        /* Дождь */
        s.rain = [];
        for (let i = 0; i < 260; i++) {
            s.rain.push({
                x: rnd() * w * 1.2 - w * 0.1,
                y: rnd() * h,
                len: h * (0.02 + rnd() * 0.04),
                speed: h * (1.2 + rnd() * 1.4),
                alpha: 0.05 + rnd() * 0.12
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);
        const vx = s.vanishX;
        const hy = s.horizon;

        /* --- Небо --- */
        const sky = ctx.createLinearGradient(0, 0, 0, hy);
        sky.addColorStop(0, '#0a0c18');
        sky.addColorStop(0.6, '#161428');
        sky.addColorStop(1, '#2a1b2e');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, hy);

        /* --- Асфальт --- */
        const road = ctx.createLinearGradient(0, hy, 0, h);
        road.addColorStop(0, '#14121a');
        road.addColorStop(1, '#07070b');
        ctx.fillStyle = road;
        ctx.fillRect(0, hy, w, h - hy);

        /* Дальние дома — призрачные силуэты в дымке */
        for (let i = 0; i < s.buildings.length; i++) {
            const b = s.buildings[i];
            const alpha = 0.35 + b.depth * 0.75;
            const base = hy + (h - hy) * b.depth * 0.10;
            ctx.fillStyle = 'rgba(10,9,14,' + Math.min(1, alpha).toFixed(2) + ')';
            const x0 = b.side === 0 ? b.bx - b.bw : b.bx;
            /* Дома уходят корнями под перспективную точку — стены выше у
             * ближнего ряда, ниже у дальнего */
            const bh = b.bh * (1.15 - b.depth * 0.35);
            ctx.fillRect(x0, base - bh, b.bw, bh + h);

            /* Засветка стен от вывесок */
            if (b.depth > 0.2) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                SS.glow(ctx, b.side === 0 ? b.bx : b.bx, base - b.bh * 0.35, b.bw * 1.6, 'rgba(120,60,140,0.08)', 1);
                ctx.restore();
            }

            /* Окна */
            for (let k = 0; k < b.windows.length; k++) {
                const wn = b.windows[k];
                if (!wn.lit) continue;
                const flick = 0.85 + 0.15 * Math.sin(t * 0.7 + wn.phase);
                const cw = b.bw * 0.14;
                const chh = bh * 0.05;
                const wx = x0 + wn.fx * b.bw - cw / 2;
                const wy = base - bh + wn.fy * bh * 0.95;
        ctx.fillStyle = wn.warm
                    ? 'rgba(255,205,120,' + (0.75 * flick).toFixed(3) + ')'
                    : 'rgba(150,210,255,' + (0.65 * flick).toFixed(3) + ')';
                ctx.fillRect(wx, wy, cw, chh);
            }
        }

        /* --- Вывески-неон --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.signs.length; i++) {
            const sg = s.signs[i];
            const base = hy + (h - hy) * sg.d * 0.10;
            const x = sg.side === 0
                ? vx - (vx + w * 0.15) * sg.d + w * 0.02
                : vx + (w * 0.85 - vx) * sg.d - w * 0.02;
            const y = base - h * 0.14;
            /* мигает буква — реально мерцает весь знак, но с паузами */
            const blink = (Math.sin(t * 2.2 + i * 2) > -0.93) ? 1 : 0.15;
            const hue = sg.hue;
            ctx.font = Math.round(Math.min(w, h) * 0.036) + 'px "Arial Black", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';

            /* Широкий ореол и узкий контур */
            SS.glow(ctx, x, y, h * 0.09, 'hsla(' + hue + ',100%,60%,' + (0.18 * blink).toFixed(3) + ')', 1);
            ctx.shadowColor = 'hsla(' + hue + ',100%,65%,' + (0.9 * blink).toFixed(3) + ')';
            ctx.shadowBlur = h * 0.045;
            ctx.fillStyle = 'hsla(' + hue + ',100%,78%,' + blink.toFixed(3) + ')';
            ctx.fillText(sg.text, x, y);
            ctx.shadowBlur = 0;
        }
        ctx.restore();

        /* --- Фонари столбов --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 2; i++) {
            const x = i === 0 ? w * 0.20 : w * 0.80;
            const y = h * 0.30;
            SS.glow(ctx, x, y, h * 0.22, 'rgba(255,220,160,0.20)', 1);
            ctx.fillStyle = 'rgba(255,240,200,0.9)';
            ctx.beginPath();
            ctx.arc(x, y, Math.min(w, h) * 0.008, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* --- Лужи: мокрый асфальт с отражением вывески --- */
        for (let i = 0; i < s.puddles.length; i++) {
            const pd = s.puddles[i];
            const shape = () => {
                ctx.beginPath();
                for (let k = 0; k < 24; k++) {
                    const a = (k / 24) * SS.TAU;
                    const j = 0.82 + Math.sin(a * 3 + i * 2.1) * 0.10 + Math.sin(a * 5 + i) * 0.06;
                    ctx.lineTo(pd.x + Math.cos(a) * pd.rx * j, pd.y + Math.sin(a) * pd.ry * j);
                }
                ctx.closePath();
            };
            ctx.save();

            /* Мокрое пятно: асфальт вокруг темнее, внутри — тёмное зеркало */
            ctx.fillStyle = 'rgba(0,0,0,0.45)';
            shape();
            ctx.fill();
            ctx.fillStyle = 'rgba(14,18,32,0.75)';
            shape();
            ctx.fill();

            /* Внутри лужи — узкая вертикальная полоса отражённой вывески */
            ctx.save();
            shape();
            ctx.clip();
            ctx.globalCompositeOperation = 'lighter';
            const reflW = pd.rx * 0.9;
            const refl = ctx.createLinearGradient(pd.x - reflW, 0, pd.x + reflW, 0);
            refl.addColorStop(0, 'hsla(' + pd.hue + ',100%,60%,0)');
            refl.addColorStop(0.5, 'hsla(' + pd.hue + ',100%,62%,0.28)');
            refl.addColorStop(1, 'hsla(' + pd.hue + ',100%,60%,0)');
            ctx.fillStyle = refl;
            ctx.fillRect(pd.x - pd.rx, pd.y - pd.ry * 1.2, pd.rx * 2, pd.ry * 2.4);

            /* Горизонтальные блики ряби поверх отражения */
            for (let k = 0; k < 4; k++) {
                const yy = pd.y - pd.ry * 0.6 + (k / 4) * pd.ry * 1.2;
                const wob = Math.sin(t * 1.6 + k * 1.7 + i) * pd.rx * 0.12;
                ctx.fillStyle = 'hsla(' + pd.hue + ',100%,85%,' + (0.18 - k * 0.03).toFixed(3) + ')';
                ctx.fillRect(pd.x - pd.rx * 0.5 + wob, yy, pd.rx * (0.4 + (k % 2) * 0.3), 1.4);
            }
            ctx.restore();

            /* Светлая кромка по дальнему краю — вода ловит небо */
            ctx.beginPath();
            ctx.ellipse(pd.x, pd.y - pd.ry * 0.15, pd.rx * 0.82, pd.ry * 0.55, 0, Math.PI * 1.05, Math.PI * 1.95);
            ctx.strokeStyle = 'rgba(160,180,220,0.14)';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
        }

        /* --- Фигура с зонтом --- */
        const walkU = (t * 0.035) % 1.2 - 0.1;
        const fx = w * (0.15 + walkU * 0.6);
        const fy = h * 0.86;
        const fh = h * 0.16;
        ctx.fillStyle = 'rgba(4,4,8,0.92)';
        /* Тело */
        ctx.beginPath();
        ctx.moveTo(fx - fh * 0.10, fy);
        ctx.lineTo(fx - fh * 0.08, fy - fh * 0.62);
        ctx.quadraticCurveTo(fx, fy - fh * 0.78, fx + fh * 0.08, fy - fh * 0.62);
        ctx.lineTo(fx + fh * 0.10, fy);
        ctx.closePath();
        ctx.fill();
        /* Ноги в шаге */
        const step = Math.sin(t * 3) * fh * 0.06;
        ctx.fillRect(fx - fh * 0.07, fy - fh * 0.05, fh * 0.045, fh * 0.06);
        ctx.fillRect(fx + fh * 0.02 + step, fy - fh * 0.05, fh * 0.045, fh * 0.06);
        /* Зонт */
        ctx.beginPath();
        ctx.ellipse(fx, fy - fh * 0.80, fh * 0.30, fh * 0.12, 0, Math.PI, SS.TAU);
        ctx.fill();
        ctx.fillRect(fx - 1, fy - fh * 0.80, 2, fh * 0.20);

        /* --- Дождь --- */
        const slant = 0.20;
        for (let i = 0; i < s.rain.length; i++) {
            const r = s.rain[i];
            r.y += r.speed * dt;
            r.x += r.speed * slant * dt;
            if (r.y > h + 20) {
                r.y = -30;
                r.x = Math.random() * w * 1.2 - w * 0.1;
            }
            ctx.beginPath();
            ctx.moveTo(r.x, r.y);
            ctx.lineTo(r.x - r.len * slant, r.y - r.len);
            ctx.strokeStyle = 'rgba(200,220,235,' + r.alpha.toFixed(3) + ')';
            ctx.lineWidth = 0.9;
            ctx.stroke();
        }

        /* --- Дымка от вывесок --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, vx, hy * 0.95, w * 0.40, 'rgba(160,70,160,0.10)', 1);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.9);
    }
});
