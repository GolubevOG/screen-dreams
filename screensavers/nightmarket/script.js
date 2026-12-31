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
/* Nightmarket — ночная улица азиатского города, по которой идёт камера.
 *
 * Сюжет: рынок закрывается, вывески горят, кто-то катит тележку, пёс
 * спит у стены.
 *
 * ГЛАВНОЕ: улица строится в перспективе. Есть точка схода на горизонте,
 * и вдоль неё от краёв кадра уходят две стены домов. Каждый дом — кусок
 * стены между двумя глубинами z; экранные координаты считаются через
 * линейную перспективу:
 *
 *     x(z) = vp.x + (xNear - vp.x) * (1 - z)
 *     y(z) = hor + (h - hor) * (1 - z)^1.7
 *     scale(z) = (1 - z)^1.3
 *
 * Без этого улица превращается в плоскую афишу: вывески висят в небе,
 * дома не связаны с землёй.
 *
 * Вывески собраны в спрайты при layout(); в кадре только drawImage.
 *
 * Слои: небо → дальняя стена в конце улицы → левая стена → правая стена
 * → дым → мостовая с лужами → отражения → тележка, пёс → передний край.
 */

function nh(i, k) {
    const x = Math.sin(i * 71.13 + k * 193.71) * 31211.97;
    return x - Math.floor(x);
}

const SIGN_COLORS = [
    ['#ff3b6b', 'rgba(255,60,110,'],
    ['#2fe0d0', 'rgba(47,224,208,'],
    ['#ffc23b', 'rgba(255,194,59,'],
    ['#7d5cff', 'rgba(125,92,255,'],
    ['#3bff8f', 'rgba(59,255,143,']
];

SS.start({
    title: 'Nightmarket',

    init(s) {
        s.rnd = SS.rng(0x9e77);
        s.speed = 0.075;      // скорость движения по z в секунду
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.hor = Math.round(h * 0.52);
        s.vp = { x: w * 0.50, y: s.hor };
        s.sc = h / 720;

        s.sky = s.ctx.createLinearGradient(0, 0, 0, s.hor + 4);
        s.sky.addColorStop(0, '#07080f');
        s.sky.addColorStop(0.5, '#121022');
        s.sky.addColorStop(0.82, '#2b1a30');
        s.sky.addColorStop(1, '#472833');

        this.makeSigns(s);
    },

    /* ---------------------------------------------------------------- */
    /* Перспектива                                                       */
    /* ---------------------------------------------------------------- */

    /* Экрана x для стены: nearX — где стена касается края кадра у камеры */
    wallX(s, nearX, z) {
        return s.vp.x + (nearX - s.vp.x) * (1 - z);
    },

    groundY(s, z) {
        return s.hor + (s.h - s.hor) * z;
    },

    scaleZ(s, z) {
        return z;
    },

    /* ---------------------------------------------------------------- */
    /* Спрайты вывесок                                                   */
    /* ---------------------------------------------------------------- */

    makeSigns(s) {
        if (s.signSheet) return;
        const n = 8;
        const cw = 96;
        const ch = 260;
        s.signSheet = [];
        s.glowSheet = [];
        for (let k = 0; k < n; k++) {
            const c = document.createElement('canvas');
            c.width = cw;
            c.height = ch;
            const g = c.getContext('2d');
            const col = SIGN_COLORS[k % SIGN_COLORS.length];

            g.fillStyle = 'rgba(12,10,16,0.94)';
            g.fillRect(0, 0, cw, ch);

            g.strokeStyle = col[0];
            g.lineWidth = 2.4;
            g.strokeRect(4, 4, cw - 8, ch - 8);
            g.globalAlpha = 0.26;
            g.lineWidth = 6;
            g.strokeRect(4, 4, cw - 8, ch - 8);
            g.globalAlpha = 1;

            /* «Иероглифы»: штрихи в сетке. Толщина линий растёт с
             * уменьшением вывески на экране, иначе вдали она исчезает. */
            g.strokeStyle = col[0];
            g.lineCap = 'round';
            const per = 6;
            const cellH = (ch - 32) / per;
            for (let i = 0; i < per; i++) {
                const cy = 18 + i * cellH + cellH * 0.5;
                const strokes = 2 + ((nh(k * 13 + i, 1) * 3) | 0);
                g.lineWidth = 4.6;
                g.beginPath();
                for (let st = 0; st < strokes; st++) {
                    const v = nh(k * 13 + i, st + 2);
                    if (v > 0.45) {
                        const hy = cy - cellH * 0.22 + nh(k * 13 + i, st + 9) * cellH * 0.44;
                        const hw = cw * (0.14 + nh(k * 13 + i, st + 15) * 0.18);
                        g.moveTo(cw * 0.5 - hw, hy);
                        g.lineTo(cw * 0.5 + hw, hy);
                    } else {
                        const hx = cw * (0.36 + nh(k * 13 + i, st + 6) * 0.28);
                        const hh2 = cellH * (0.20 + nh(k * 13 + i, st + 12) * 0.22);
                        g.moveTo(hx, cy - hh2);
                        g.lineTo(hx, cy + hh2);
                    }
                }
                g.stroke();
            }
            s.signSheet.push(c);

            /* Ореол вывески: отдельный спрайт с радиальным градиентом.
             * Три вложенных прямоугольника давали видимые ступеньки на
             * стене — особенно на больших ближних вывесках. */
            const gs = 128;
            const gc = document.createElement('canvas');
            gc.width = gs;
            gc.height = gs;
            const gg2 = gc.getContext('2d');
            const rad = gg2.createRadialGradient(gs / 2, gs / 2, 0, gs / 2, gs / 2, gs / 2);
            const rgb = col[1].replace('rgba(', '');
            rad.addColorStop(0, 'rgba(' + rgb + '0.55)');
            rad.addColorStop(0.35, 'rgba(' + rgb + '0.18)');
            rad.addColorStop(1, 'rgba(' + rgb + '0)');
            gg2.fillStyle = rad;
            gg2.fillRect(0, 0, gs, gs);
            s.glowSheet.push(gc);
        }
    },

    /* ---------------------------------------------------------------- */
    /* Улица                                                             */
    /* ---------------------------------------------------------------- */

    /* Стена домов. side: -1 — левая, +1 — правая.
     *
     * Геометрия строится не равными шагами по глубине, а равными шагами
     * по ЭКРАННОЙ ширине: каждый следующий дом в 0.62 раза меньше
     * предыдущего. Равные шаги по z дают у камеры щели — дома выходят
     * полосками по 20 пикселей, и улица не читается.
     *
     * depth_i = 0.62^i: 1 у камеры, ~0 у горизонта. От него зависят
     * и x, и y, и высота дома — так перспектива согласована. */
    /* Стена домов. side: -1 — левая, +1 — правая.
     *
     * Здесь два прохода. Сначала рисуется СПЛОШНАЯ масса зданий одним
     * путём: низ — у края кадра, верх — ломаная кромка крыш, уходящая
     * к точке схода. Отдельные дома со своими прямоугольниками оставляли
     * щели в небо между крышами, и улица рассыпалась на кубики.
     *
     * Потом поверх массы — окна, стыки, вывески, кондиционеры. Так
     * получается и непрерывная стена, и читаемые отдельные дома.
     *
     * Глубина растёт геометрически: каждый следующий дом в 0.62 раза
     * меньше. Проекция линейная: y = hor + (h - hor) * depth.
     */
    drawWall(ctx, s, t, side) {
        const nearX = side < 0 ? 0 : s.w;
        const RATIO = 0.62;
        const phase = (t * s.speed) % 1;
        const shift = Math.floor(t * s.speed);
        const N = 12;

        /* Узлы: экранные x, y основания и масштаб дома */
        /* Узлы: экранные x, y основания и масштаб дома.
         *
         * Начинаем с i = -1: это дом, который уже проехал камеру, его
         * глубина больше единицы и он висит за краем кадра. Без него
         * у самого края остаётся плоская тёмная полоса без крыши. */
        const nodes = [];
        for (let i = -1; i <= N; i++) {
            const depth = Math.pow(RATIO, i - phase);
            const x = s.vp.x + (nearX - s.vp.x) * depth;
            const y = s.hor + (s.h - s.hor) * depth;
            const hgt = s.h * (0.66 + nh(i + shift, side < 0 ? 31 : 32) * 0.58);
            nodes.push({ x: x, y: y, depth: depth, top: y - hgt * depth });
        }

        /* --- Проход 1: сплошная масса стен --- */
        ctx.beginPath();
        ctx.moveTo(nearX, s.h + 2);
        ctx.lineTo(nodes[0].x, nodes[0].top);
        for (let i = 1; i < nodes.length; i++) {
            ctx.lineTo(nodes[i].x, nodes[i].top);
        }
        ctx.lineTo(s.vp.x, s.hor);
        ctx.lineTo(nearX, s.h + 2);
        ctx.closePath();
        const wallG = ctx.createLinearGradient(0, s.hor, 0, s.h);
        wallG.addColorStop(0, '#1d1830');
        wallG.addColorStop(0.35, '#161320');
        wallG.addColorStop(1, '#100d18');
        ctx.fillStyle = wallG;
        ctx.fill();

        /* --- Проход 2: детали домов, от дальних к ближним --- */
        for (let i = nodes.length - 2; i >= 0; i--) {
            const a = nodes[i];
            const b = nodes[i + 1];
            const idx = i + shift;

            const mw = Math.abs(b.x - a.x);
            const mhTop = a.top;
            const mhBot = a.y;
            const mh = mhBot - mhTop;
            const mx = (a.x + b.x) * 0.5;
            if (mw < 2) continue;

            const fade = 0.22 + 0.78 * Math.min(1, a.depth);

            /* Окна: сетка внутри фасада */
            if (mw > 13 && mh > 18) {
                const cols = Math.max(2, Math.round(mw / 19));
                const rows = Math.max(3, Math.round(mh / 22));
                ctx.beginPath();
                for (let cx = 0; cx < cols; cx++) {
                    for (let cy = 0; cy < rows; cy++) {
                        if (nh(idx * 23 + cx + side * 53, cy * 19) < 0.60) continue;
                        const wx = mx - mw * 0.40 + (cx + 0.5) * (mw * 0.80 / cols);
                        const wy = mhTop + mh * 0.10 + (cy + 0.5) * (mh * 0.74 / rows);
                        ctx.rect(
                            wx - mw / cols * 0.17,
                            wy - mh / rows * 0.16,
                            mw / cols * 0.34,
                            mh / rows * 0.28
                        );
                    }
                }
                ctx.fillStyle = 'rgba(255,198,128,' + (0.36 * fade).toFixed(2) + ')';
                ctx.fill();
            }

            /* Вертикальный стык домов */
            ctx.strokeStyle = 'rgba(0,0,0,0.55)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(b.x, b.top);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();

            /* Кромка крыши: светлая линия по верху фасада */
            ctx.strokeStyle = 'rgba(120,120,170,' + (0.16 * fade).toFixed(3) + ')';
            ctx.beginPath();
            ctx.moveTo(a.x, a.top);
            ctx.lineTo(b.x, b.top);
            ctx.stroke();

            /* Вывеска: висит ВПЕРЕД, на кронштейне, а не лежит на фасаде.
             * Фасадные вывески в таких улицах не читаются — висят
             * поперёк, лицом к прохожему, и первыми бросаются в глаза. */
            if (nh(idx, 41) > 0.34 && mw > 24 && i < 9) {
                const si = (nh(idx, 42) * 8) | 0;
                const col = SIGN_COLORS[si % SIGN_COLORS.length];

                const sw = Math.min(mw * 0.52, mh * 0.24);
                const shh = Math.min(mh * 0.50, sw * 3.0);
                const sx = side < 0
                    ? Math.min(a.x, b.x) + mw * (0.04 + nh(idx, 45) * 0.10)
                    : Math.max(a.x, b.x) - mw * 0.06 - sw;
                /* Ярусы: несколько высот, но всегда в верхней половине
                 * фасада. Иначе у высоких ближних домов вывеска свисает
                 * до мостовой и наезжает на прохожих. */
                const sy = mhTop + mh * (0.06 + nh(idx, 46) * 0.26);

                /* Кронштейн от стены */
                ctx.strokeStyle = 'rgba(30,28,40,0.9)';
                ctx.lineWidth = Math.max(1, 2 * a.depth);
                ctx.beginPath();
                ctx.moveTo(side < 0 ? Math.min(a.x, b.x) : Math.max(a.x, b.x), sy + sw * 0.16);
                ctx.lineTo(sx + (side < 0 ? sw : 0), sy + sw * 0.16);
                ctx.stroke();

                /* Ореол: спрайт с радиальным градиентом */
                const gw = sw * 3.4;
                const gh2 = shh * 1.9;
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                ctx.drawImage(
                    s.glowSheet[si],
                    sx + sw * 0.5 - gw * 0.5,
                    sy + shh * 0.5 - gh2 * 0.5,
                    gw, gh2
                );
                ctx.restore();

                ctx.drawImage(s.signSheet[si], sx, sy, sw, shh);
            }

            /* Фонарь на стене: маленькая лампа на кронштейне. Даёт
             * тёплое пятно на фасаде и оживляет плоскую стену. */
            if (nh(idx, 61) > 0.62 && mw > 22 && mh > 40) {
                const lx = side < 0
                    ? Math.min(a.x, b.x) + mw * 0.30
                    : Math.max(a.x, b.x) - mw * 0.34;
                const ly = mhTop + mh * (0.30 + nh(idx, 62) * 0.30);
                const r = Math.max(1.6, mw * 0.020);

                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                const lg = ctx.createRadialGradient(lx, ly, 0, lx, ly, r * 12);
                lg.addColorStop(0, 'rgba(255,214,150,' + (0.34 * fade).toFixed(3) + ')');
                lg.addColorStop(0.25, 'rgba(255,190,120,' + (0.10 * fade).toFixed(3) + ')');
                lg.addColorStop(1, 'rgba(255,180,110,0)');
                ctx.fillStyle = lg;
                ctx.beginPath();
                ctx.arc(lx, ly, r * 12, 0, SS.TAU);
                ctx.fill();
                ctx.restore();

                ctx.fillStyle = 'rgba(255,238,200,' + (0.80 * fade).toFixed(2) + ')';
                ctx.beginPath();
                ctx.arc(lx, ly, r, 0, SS.TAU);
                ctx.fill();
            }

            /* Кондиционер на стене */
            if (nh(idx, 51) > 0.60 && mw > 20 && mh > 30) {
                const acw = mw * 0.13;
                const ach = acw * 0.62;
                const acx = side < 0
                    ? Math.min(a.x, b.x) + mw * 0.16
                    : Math.max(a.x, b.x) - mw * 0.29;
                const acy = mhTop + mh * 0.38;
                ctx.fillStyle = 'rgba(26,24,34,0.95)';
                ctx.fillRect(acx, acy, acw, ach);
                ctx.fillStyle = 'rgba(130,130,160,0.16)';
                ctx.fillRect(acx + 1, acy + 1, acw - 2, 1);
                ctx.fillRect(acx + 1, acy + ach * 0.55, acw - 2, 1);
            }
        }
    },


    /* Дальний конец улицы: стена поперёк, к которой всё сходится */
    drawEndWall(ctx, s, t) {
        const { w, h } = s;
        const vp = s.vp;
        const endW = w * 0.13;

        /* Конец улицы — не плита. Любая плита здесь выше крыш, потому
         * что крыши у горизонта стремятся к нулю. Поэтому только густая
         * россыпь далёких огней прямо над линией горизонта. */
        const topY = s.hor - h * 0.055;
        const g = ctx.createLinearGradient(0, topY - h * 0.02, 0, s.hor + h * 0.01);
        g.addColorStop(0, 'rgba(18,15,28,0)');
        g.addColorStop(0.45, 'rgba(20,16,30,0.80)');
        g.addColorStop(1, 'rgba(34,24,36,0.95)');
        ctx.fillStyle = g;
        ctx.fillRect(vp.x - endW * 0.5, topY - h * 0.02, endW, h * 0.065);

        ctx.fillStyle = 'rgba(255,190,120,0.30)';
        ctx.beginPath();
        for (let i = 0; i < 34; i++) {
            const x = vp.x - endW * 0.46 + nh(i, 81) * endW * 0.92;
            const y = s.hor - h * 0.050 + nh(i, 82) * h * 0.048;
            ctx.rect(x, y, 1.8, 2.2);
        }
        ctx.fill();

        ctx.fillStyle = 'rgba(120,200,255,0.26)';
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
            const x = vp.x - endW * 0.36 + nh(i, 83) * endW * 0.72;
            const y = s.hor - h * 0.038 + nh(i, 84) * h * 0.034;
            ctx.rect(x, y, 2.2, 1.6);
        }
        ctx.fill();

        /* Свечение в конце улицы: там что-то горит и подсвечивает
         * мостовую. Слабое, но без него конец улицы — чёрная дыра. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const gg = ctx.createRadialGradient(vp.x, s.hor, 2, vp.x, s.hor, w * 0.13);
        gg.addColorStop(0, 'rgba(255,170,120,0.14)');
        gg.addColorStop(1, 'rgba(255,150,110,0)');
        ctx.fillStyle = gg;
        ctx.fillRect(vp.x - w * 0.13, s.hor - w * 0.13, w * 0.26, w * 0.26);
        ctx.restore();
    },

    /* Мостовая: полосы, уходящие в точку схода, и лужи */
    drawStreet(ctx, s, t) {
        const { w, h } = s;

        const g = ctx.createLinearGradient(0, s.hor, 0, h);
        g.addColorStop(0, '#221c26');
        g.addColorStop(0.30, '#181420');
        g.addColorStop(1, '#09080e');
        ctx.fillStyle = g;
        ctx.fillRect(0, s.hor, w, h - s.hor);

        /* Поперечные швы брусчатки: сгущаются к горизонту — это и даёт
         * ощущение уходящей вдаль дороги. */
        ctx.strokeStyle = 'rgba(150,160,190,0.045)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let k = 1; k <= 18; k++) {
            const z = 1 - Math.pow(k / 18, 0.62);
            const y = this.groundY(s, z);
            if (y > h) continue;
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
        }
        ctx.stroke();

        /* Продольные швы: лучи от точки схода к нижним углам */
        ctx.beginPath();
        for (let k = -6; k <= 6; k++) {
            const x = s.vp.x + k * w * 0.12;
            ctx.moveTo(s.vp.x, s.hor);
            ctx.lineTo(x, h);
        }
        ctx.stroke();

        /* Лужи: пятна в перспективе, сжатые по вертикали */
        ctx.save();
        for (let i = 0; i < 10; i++) {
            const z = 0.10 + nh(i, 61) * 0.80;
            const y = this.groundY(s, z) - s.h * 0.012;
            const rw = w * (0.03 + nh(i, 63) * 0.10) * (1 - z * 0.6);
            const rh2 = rw * (0.10 + 0.10 * (1 - z));
            const px = s.vp.x + (nh(i, 64) - 0.5) * w * (0.30 + (1 - z) * 0.8);

            const pg = ctx.createRadialGradient(px, y, 0, px, y, rw);
            pg.addColorStop(0, 'rgba(120,110,180,' + (0.11 * (1 - z * 0.5)).toFixed(3) + ')');
            pg.addColorStop(0.6, 'rgba(80,70,130,' + (0.05 * (1 - z * 0.5)).toFixed(3) + ')');
            pg.addColorStop(1, 'rgba(60,50,100,0)');
            ctx.fillStyle = pg;
            ctx.save();
            ctx.translate(px, y);
            ctx.scale(1, rh2 / rw);
            ctx.beginPath();
            ctx.arc(0, 0, rw, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();
    },

    /* Провода поперёк улицы. В азиатском городе они висят на каждой
     * второй поперечине и без них улица выглядит аккуратным макетом.
     * Провис задаётся квадратичной параболой. Толщина привязана к
     * глубине: дальние провода почти исчезают в дымке. */
    drawWires(ctx, s, t) {
        const { w, h } = s;
        const zs = [0.10, 0.22, 0.38, 0.58];
        ctx.lineCap = 'round';

        for (let i = 0; i < zs.length; i++) {
            const z = zs[i];
            const y = s.hor + (h - s.hor) * z;
            const span = w * (0.16 + z * 0.62);
            const sag = h * (0.008 + z * 0.030);
            const a = 0.10 + 0.34 * z;

            /* Провис колеблется — ветер */
            const wind = Math.sin(t * 0.5 + i * 1.9) * sag * 0.25;

            ctx.strokeStyle = 'rgba(12,11,18,' + a.toFixed(2) + ')';
            ctx.lineWidth = Math.max(0.7, 1.6 * z + 0.5);

            /* Три провода на разной высоте */
            for (let k = 0; k < 3; k++) {
                const y0 = y - k * h * (0.010 + z * 0.030);
                ctx.beginPath();
                ctx.moveTo(s.vp.x - span, y0);
                ctx.quadraticCurveTo(s.vp.x, y0 + sag + wind + k * sag * 0.25, s.vp.x + span, y0);
                ctx.stroke();
            }

            /* Изоляторы у краёв: короткие вертикальные штрихи */
            ctx.strokeStyle = 'rgba(26,24,36,' + (a * 1.2).toFixed(2) + ')';
            ctx.lineWidth = Math.max(1, 2.4 * z);
            ctx.beginPath();
            for (const sx of [s.vp.x - span, s.vp.x + span]) {
                ctx.moveTo(sx, y - h * (0.010 + z * 0.030) - 6 * z);
                ctx.lineTo(sx, y + 2);
            }
            ctx.stroke();
        }
    },

    /* Дым от уличной кухни: медленные клубы */
    drawSmoke(ctx, s, t) {
        ctx.save();
        for (let i = 0; i < 6; i++) {
            const baseX = s.w * (0.66 - i * 0.028);
            const rise = (t * (12 + i * 5) + i * 140) % (s.h * 0.34);
            const px = baseX + Math.sin(t * 0.45 + i * 2) * 22;
            const py = s.hor + s.h * 0.26 - rise;
            const rr = (24 + i * 13) * s.sc;
            const a = 0.05 * (1 - rise / (s.h * 0.34));
            if (a <= 0.002) continue;
            const g = ctx.createRadialGradient(px, py, 0, px, py, rr);
            g.addColorStop(0, 'rgba(200,190,180,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(200,190,180,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(px, py, rr, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* Тележка торговца. Стоит на мостовой на конкретной глубине —
     * вдалеке. Ближний край отдан прохожему. */
    drawCart(ctx, s, t) {
        const z = 0.20;
        const sc = s.sc * Math.max(0.5, this.scaleZ(s, z)) * 1.55;
        const x = s.vp.x - s.w * 0.075;
        const y = this.groundY(s, z);
        const bob = Math.sin(t * 4.2) * 1.2 * sc;
        ctx.save();
        ctx.translate(x, y + bob);

        /* Тень */
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.beginPath();
        ctx.ellipse(0, 2 * sc, 62 * sc, 8 * sc, 0, 0, SS.TAU);
        ctx.fill();

        /* Колёса */
        for (const wx of [-36 * sc, 36 * sc]) {
            ctx.strokeStyle = '#15151b';
            ctx.lineWidth = 2.6 * sc;
            ctx.beginPath();
            ctx.arc(wx, -9 * sc, 9.5 * sc, 0, SS.TAU);
            ctx.stroke();
            ctx.strokeStyle = 'rgba(180,180,200,0.22)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let k = 0; k < 3; k++) {
                const a = t * 4 + k * 1.05;
                ctx.moveTo(wx - Math.cos(a) * 8.6 * sc, -9 * sc - Math.sin(a) * 8.6 * sc);
                ctx.lineTo(wx + Math.cos(a) * 8.6 * sc, -9 * sc + Math.sin(a) * 8.6 * sc);
            }
            ctx.stroke();
        }

        /* Корпус и прилавок */
        ctx.fillStyle = '#3a2c22';
        ctx.fillRect(-52 * sc, -34 * sc, 104 * sc, 22 * sc);
        ctx.fillStyle = '#5a4433';
        ctx.fillRect(-52 * sc, -36 * sc, 104 * sc, 3 * sc);

        for (let i = 0; i < 3; i++) {
            ctx.fillStyle = i === 1 ? '#7a5a3a' : '#6a4c30';
            ctx.fillRect(-46 * sc + i * 31 * sc, -50 * sc, 26 * sc, 14 * sc);
            ctx.fillStyle = 'rgba(255,190,120,0.22)';
            ctx.fillRect(-46 * sc + i * 31 * sc, -50 * sc, 26 * sc, 2.2 * sc);
        }

        /* Стойка с лампой */
        ctx.strokeStyle = '#2a2228';
        ctx.lineWidth = 2.2 * sc;
        ctx.beginPath();
        ctx.moveTo(36 * sc, -36 * sc);
        ctx.lineTo(36 * sc, -88 * sc);
        ctx.lineTo(16 * sc, -88 * sc);
        ctx.stroke();

        /* Лампа: главный источник света в кадре */
        const lx = 16 * sc;
        const ly = -86 * sc;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const lg = ctx.createRadialGradient(lx, ly, 1, lx, ly, 95 * sc);
        lg.addColorStop(0, 'rgba(255,214,150,0.60)');
        lg.addColorStop(0.18, 'rgba(255,190,120,0.20)');
        lg.addColorStop(1, 'rgba(255,180,110,0)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.arc(lx, ly, 95 * sc, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = '#fff2cc';
        ctx.beginPath();
        ctx.arc(lx, ly, 4 * sc, 0, SS.TAU);
        ctx.fill();

        /* Торговец за тележкой */
        const tx = -4 * sc;
        ctx.fillStyle = '#241f2a';
        ctx.beginPath();
        ctx.moveTo(tx - 15 * sc, -40 * sc);
        ctx.quadraticCurveTo(tx - 17 * sc, -72 * sc, tx - 4 * sc, -76 * sc);
        ctx.quadraticCurveTo(tx + 11 * sc, -78 * sc, tx + 15 * sc, -64 * sc);
        ctx.quadraticCurveTo(tx + 17 * sc, -46 * sc, tx + 13 * sc, -40 * sc);
        ctx.closePath();
        ctx.fill();

        /* Голова и кепка */
        ctx.fillStyle = '#c99f80';
        ctx.beginPath();
        ctx.arc(tx + 2 * sc, -83 * sc, 6.8 * sc, 0, SS.TAU);
        ctx.fill();
        ctx.fillStyle = '#221d2c';
        ctx.beginPath();
        ctx.ellipse(tx + 2 * sc, -87 * sc, 8 * sc, 3 * sc, 0, Math.PI, SS.TAU);
        ctx.fill();
        ctx.fillRect(tx - 4 * sc, -88 * sc, 15 * sc, 2.2 * sc);

        /* Рука к тележке */
        ctx.strokeStyle = '#241f2a';
        ctx.lineWidth = 4.6 * sc;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx + 11 * sc, -64 * sc);
        ctx.quadraticCurveTo(tx + 24 * sc, -52 * sc, tx + 32 * sc, -44 * sc);
        ctx.stroke();

        ctx.restore();
    },

    /* Пёс у стены слева: спит, изредка дёргает ухом */
    drawDog(ctx, s, t) {
        const z = 0.28;
        const sc = s.sc * Math.max(0.5, this.scaleZ(s, z)) * 1.30;
        const x = s.vp.x - s.w * 0.235;
        const y = this.groundY(s, z) + s.h * 0.012;
        const breathe = Math.sin(t * 1.6) * 0.7 * sc;

        ctx.save();
        ctx.translate(x, y);

        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.beginPath();
        ctx.ellipse(0, 2 * sc, 32 * sc, 4.5 * sc, 0, 0, SS.TAU);
        ctx.fill();

        /* Тело на боку */
        ctx.fillStyle = '#4a3c30';
        ctx.beginPath();
        ctx.ellipse(0, -8 * sc, 26 * sc, 9.5 * sc + breathe, 0, 0, SS.TAU);
        ctx.fill();
        ctx.fillStyle = '#6a5644';
        ctx.beginPath();
        ctx.ellipse(2 * sc, -4 * sc + breathe * 0.5, 18 * sc, 4.6 * sc, 0, 0, SS.TAU);
        ctx.fill();

        /* Голова на лапах */
        ctx.fillStyle = '#4a3c30';
        ctx.beginPath();
        ctx.ellipse(22 * sc, -6 * sc, 10 * sc, 7.4 * sc, 0.2, 0, SS.TAU);
        ctx.fill();
        ctx.fillStyle = '#5c4a3a';
        ctx.beginPath();
        ctx.ellipse(29 * sc, -4 * sc, 5.6 * sc, 4 * sc, 0.2, 0, SS.TAU);
        ctx.fill();

        /* Закрытый глаз */
        ctx.strokeStyle = '#231b14';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(24 * sc, -8 * sc);
        ctx.quadraticCurveTo(26 * sc, -6.8 * sc, 28 * sc, -8 * sc);
        ctx.stroke();

        /* Ухо дёргается раз в несколько секунд */
        const twitch = Math.sin(t * 0.7) > 0.985 ? Math.sin(t * 26) * 2.6 : 0;
        ctx.fillStyle = '#3c3026';
        ctx.beginPath();
        ctx.moveTo(18 * sc, -11 * sc);
        ctx.lineTo(16 * sc + twitch, -18 * sc);
        ctx.lineTo(23 * sc, -12 * sc);
        ctx.closePath();
        ctx.fill();

        /* Нос и хвост */
        ctx.fillStyle = '#1a1410';
        ctx.beginPath();
        ctx.arc(33 * sc, -3 * sc, 1.4 * sc, 0, SS.TAU);
        ctx.fill();
        ctx.strokeStyle = '#3c3026';
        ctx.lineWidth = 3 * sc;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-24 * sc, -8 * sc);
        ctx.quadraticCurveTo(-33 * sc, -6 * sc, -35 * sc, -2 * sc);
        ctx.stroke();

        ctx.restore();
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
            this.layout(s);
        }

        /* Небо */
        ctx.fillStyle = s.sky;
        ctx.fillRect(0, 0, w, s.hor + 2);

        /* Зарево города у горизонта. Только вертикальный градиент:
         * радиальный градиент в прямоугольнике даёт видимую границу
         * сверху и перерезает небо ровной полосой. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const glow = ctx.createLinearGradient(0, s.hor - h * 0.30, 0, s.hor + h * 0.02);
        glow.addColorStop(0, 'rgba(160,70,100,0)');
        glow.addColorStop(0.45, 'rgba(180,85,105,0.045)');
        glow.addColorStop(0.80, 'rgba(255,140,110,0.11)');
        glow.addColorStop(1, 'rgba(255,160,120,0.16)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, s.hor - h * 0.30, w, h * 0.32);
        ctx.restore();

        /* Конец улицы, мостовая, потом стены: основание домов должно
         * лежать поверх асфальта, иначе улица закрашивает низ домов. */
        this.drawEndWall(ctx, s, t);
        this.drawStreet(ctx, s, t);
        this.drawWall(ctx, s, t, -1);
        this.drawWall(ctx, s, t, 1);
        this.drawWires(ctx, s, t);
        this.drawSmoke(ctx, s, t);

        /* Пешеходная зона: тележка и пёс стоят в глубине */
        this.drawCart(ctx, s, t);
        this.drawDog(ctx, s, t);

        /* Прохожий на переднем плане — проходит мимо камеры */
        this.drawPasserby(ctx, s, t);

        /* Виньетка задавливает края и держит взгляд на центре */
        SS.vignette(ctx, w, h, 0.94);
    },

    /* Прохожий проходит мимо камеры — раз в цикл. Он настолько близко,
     * что виден только силуэт, и это правильно: он не часть улицы,
     * а часть кадра. */
    drawPasserby(ctx, s, t) {
        const { w, h } = s;
        const cyc = (t * 0.085) % 1;
        if (cyc > 0.62) return;   // остальное время его нет

        const u = cyc / 0.62;
        const px = w * 1.06 - u * w * 1.30;
        const sc = s.sc * (1.9 + u * 0.3);
        /* Чем ближе к краю, тем ниже и крупнее — и тем прозрачнее */
        const py = h * (1.03 + u * 0.02) - (1 - Math.abs(u - 0.5) * 2) * h * 0.02;
        const alpha = Math.min(1, (1 - Math.abs(u - 0.5) * 2) * 1.8);

        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha) * 0.92;
        ctx.translate(px, py);

        const sw = Math.sin(t * 4.6) * 4 * sc;

        /* Пальто */
        ctx.fillStyle = '#08080d';
        ctx.beginPath();
        ctx.moveTo(-17 * sc, 0);
        ctx.quadraticCurveTo(-19 * sc, -52 * sc, -9 * sc, -70 * sc);
        ctx.quadraticCurveTo(0, -78 * sc, 9 * sc, -70 * sc);
        ctx.quadraticCurveTo(19 * sc, -52 * sc, 17 * sc, 0);
        ctx.closePath();
        ctx.fill();

        /* Голова */
        ctx.beginPath();
        ctx.arc(0, -84 * sc, 10 * sc, 0, SS.TAU);
        ctx.fill();

        /* Ноги */
        ctx.strokeStyle = '#08080d';
        ctx.lineWidth = 8 * sc;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-6 * sc, -4 * sc);
        ctx.lineTo(-7 * sc + sw, 0);
        ctx.moveTo(6 * sc, -4 * sc);
        ctx.lineTo(7 * sc - sw, 0);
        ctx.stroke();

        ctx.restore();
    }
});
