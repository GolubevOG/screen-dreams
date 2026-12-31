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
/* Paint Splat — краска, растекающаяся по бумаге.
 *
 * Каждая капля — не круг, а «клякса»: контур строится из замкнутой кривой
 * с радиальной модуляцией по шуму. По краю кляксы расходятся мелкие
 * брызги. Цвета берутся из ограниченной палитры, слои накладываются
 * в режиме multiply — как акварель по мокрой бумаге.
 *
 * Капля появляется, растёт, затем медленно выцветает, и на её месте
 * появляется новая. Так картина всё время меняется, но не мусорит.
 *
 * Слои: фактура бумаги → кляксы старые → клякса текущая → брызги → зерно.
 */
SS.start({
    title: 'Paint Splat',

    init(s) {
        s.random = SS.rng(7747);
        s.noise = SS.makeNoise(3311);

        /* Палитра: тёплые и холодные, но приглушённые — акварель, не гуашь */
        s.palette = [
            { h: 6, s: 82, l: 45 },
            { h: 34, s: 88, l: 48 },
            { h: 205, s: 70, l: 42 },
            { h: 268, s: 55, l: 46 },
            { h: 158, s: 52, l: 38 },
            { h: 342, s: 70, l: 48 }
        ];

        s.blots = [];
        s.bursts = [];
        s.timer = 0.3;
        s.active = null;

        /* Предзаполняем холст: иначе первые секунды — чистый лист */
        const pre = 5 + Math.floor(s.random() * 3);
        for (let i = 0; i < pre; i++) {
            this.spawn(s);
            const b = s.blots[s.blots.length - 1];
            // Ставим сразу «высохшими» и с разной степенью выцветания
            b.grow = 1;
            b.alpha = 1;
            b.settled = true;
            b.fade = 0.45 + s.random() * 0.55;
        }
        s.active = null;

        /* Фактура бумаги — один раз в offscreen */
        s.paper = document.createElement('canvas');
        s.paper.width = Math.max(2, Math.round(s.w / 2));
        s.paper.height = Math.max(2, Math.round(s.h / 2));
        this.buildPaper(s);
    },

    /** Волокна и зерно бумаги: мелкий шум плюс редкие длинные волокна. */
    buildPaper(s) {
        const g = s.paper.getContext('2d');
        const bw = s.paper.width;
        const bh = s.paper.height;
        g.clearRect(0, 0, bw, bh);

        // Мягкая неровность тона — бумага не белая, а чуть кремовая с пятнами
        const base = g.createLinearGradient(0, 0, bw, bh);
        base.addColorStop(0, '#f6f2e9');
        base.addColorStop(1, '#eee8dc');
        g.fillStyle = base;
        g.fillRect(0, 0, bw, bh);

        // Крупные пятна влаги
        for (let i = 0; i < 40; i++) {
            const x = s.random() * bw;
            const y = s.random() * bh;
            const r = (0.04 + s.random() * 0.14) * bw;
            const a = 0.012 + s.random() * 0.022;
            const grad = g.createRadialGradient(x, y, 0, x, y, r);
            grad.addColorStop(0, 'rgba(190,178,155,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(190,178,155,0)');
            g.fillStyle = grad;
            g.beginPath();
            g.arc(x, y, r, 0, SS.TAU);
            g.fill();
        }

        // Зерно: мелкие точки
        const dots = Math.round(bw * bh * 0.004);
        for (let i = 0; i < dots; i++) {
            const x = s.random() * bw;
            const y = s.random() * bh;
            const dark = s.random() > 0.5;
            g.fillStyle = dark
                ? 'rgba(150,140,120,' + (0.02 + s.random() * 0.05).toFixed(3) + ')'
                : 'rgba(255,255,250,' + (0.05 + s.random() * 0.10).toFixed(3) + ')';
            g.fillRect(x, y, 1, 1);
        }

        // Волокна: короткие штрихи под случайным углом
        for (let i = 0; i < Math.round(bw * bh * 0.0006); i++) {
            const x = s.random() * bw;
            const y = s.random() * bh;
            const ang = s.random() * SS.TAU;
            const len = 2 + s.random() * 9;
            g.strokeStyle = 'rgba(160,150,132,' + (0.03 + s.random() * 0.06).toFixed(3) + ')';
            g.lineWidth = 1;
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
            g.stroke();
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* Бумага: рисуем один раз за кадр */
        ctx.fillStyle = '#f2ede2';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(s.paper, 0, 0, w, h);

        /* Спавн: следующая капля */
        s.timer -= dt;
        if (!s.active && s.timer <= 0) {
            this.spawn(s);
        }

        /* Активная капля: растёт */
        if (s.active) {
            const b = s.active;
            b.grow = Math.min(1, b.grow + dt * b.growSpeed);
            b.alpha = Math.min(1, b.alpha + dt * 1.6);
            // Впиталась в бумагу — фиксируем и убираем из активных
            if (b.grow >= 1 && b.alpha >= 1) {
                b.settled = true;
                s.active = null;
                s.timer = 0.45 + s.random() * 0.85;
            }
        }

        /* Все капли, от старых к новым */
        for (let i = 0; i < s.blots.length; i++) {
            const b = s.blots[i];
            b.life -= dt;
            if (b.life <= 0) {
                // Выцветает до конца — дальше удалим
                b.fade = Math.max(0, b.fade - dt * 0.14);
            }
            this.drawBlot(s, b);
        }

        /* Уборка выцветших */
        for (let i = s.blots.length - 1; i >= 0; i--) {
            if (s.blots[i].fade <= 0.01) s.blots.splice(i, 1);
        }

        /* Брызги */
        this.updateBursts(s, dt);

        /* Лёгкая виньетка — края листа темнее */
        const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.35,
            w * 0.5, h * 0.5, Math.hypot(w, h) * 0.72);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, 'rgba(90,76,56,0.22)');
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, w, h);
    },

    /** Новая капля в случайном месте, с параметрами. */
    spawn(s) {
        const { w, h } = s;
        const col = s.palette[Math.floor(s.random() * s.palette.length)];
        // Размер сильно варьируется: мелкие капли рядом с крупными
        const big = s.random() < 0.45;
        const size = Math.min(w, h) * (big ? 0.10 + s.random() * 0.14 : 0.035 + s.random() * 0.055);

        /* Не ставим каплю поверх чужой — иначе multiply даёт грязный цвет.
         * Пять попыток найти свободное место, потом соглашаемся. */
        let px = 0.5;
        let py = 0.5;
        for (let attempt = 0; attempt < 6; attempt++) {
            px = 0.08 + s.random() * 0.84;
            py = 0.10 + s.random() * 0.80;
            let ok = true;
            for (let i = 0; i < s.blots.length; i++) {
                const o = s.blots[i];
                const dx = (px * w - o.x) / w;
                const dy = (py * h - o.y) / h;
                const minDist = (size + o.r) * 1.35;
                if (Math.hypot(dx * w, dy * h) < minDist) { ok = false; break; }
            }
            if (ok) break;
        }

        const b = {
            x: px * w,
            y: py * h,
            r: size,
            hue: col.h + (s.random() - 0.5) * 10,
            sat: col.s,
            light: col.l,
            grow: 0,
            growSpeed: 0.7 + s.random() * 0.9,
            alpha: 0,
            fade: 1,
            life: 9 + s.random() * 9,
            // Мало лепестков и слабая неровность — край растекается, а не звездится
            lobes: 2 + Math.floor(s.random() * 3),
            irregular: 0.05 + s.random() * 0.07,
            seed: s.random() * 100,
            rot: s.random() * SS.TAU,
            washAlpha: 0.34 + s.random() * 0.24
        };

        s.blots.push(b);
        s.active = b;
        if (s.blots.length > 9) {
            // Слишком много — самую старую пора гасить
            s.blots[0].life = Math.min(s.blots[0].life, 0.9);
        }

        /* Брызги вокруг новой капли */
        const count = 6 + Math.floor(s.random() * 10);
        for (let i = 0; i < count; i++) {
            const ang = s.random() * SS.TAU;
            const dist = b.r * (1.05 + s.random() * 0.9);
            s.bursts.push({
                x: b.x + Math.cos(ang) * dist,
                y: b.y + Math.sin(ang) * dist,
                r: Math.max(1.2, b.r * (0.02 + s.random() * 0.07)),
                hue: b.hue,
                sat: b.sat,
                light: b.light,
                a: 0.55 + s.random() * 0.4,
                vx: Math.cos(ang) * (0.2 + s.random() * 0.5),
                vy: Math.sin(ang) * (0.2 + s.random() * 0.5),
                life: 1
            });
        }
    },

    /**
     * Клякса: контур из радиальной модуляции шума.
     * r(θ) = R · (1 + Σ a·cos(kθ + φ)) — даёт неровный, «живой» край.
     */
    /** Клякса рисуется один раз в спрайт и дальше масштабируется.
     *
     * В кадре около десяти капель, у каждой 72-точечный контур по шуму,
     * радиальный градиент, сотни точек грануляции и четыре пятна. Всё это
     * было 30 мс JS на кадр. Грануляция вдобавок перегенерировалась каждый
     * кадр случайными точками — капля мерцала. Спрайт убирает и цену, и
     * мерцание.
     */
    blotSprite(s, b) {
        const key = [
            Math.round(b.hue / 4),
            Math.round(b.sat / 8),
            Math.round(b.light / 8),
            Math.round(b.lobes),
            Math.round(b.rot * 8),
            Math.round(b.seed * 8),
            Math.round(b.irregular * 16),
            Math.round(b.washAlpha * 100)
        ].join('_');
        if (!s.blotSprites) s.blotSprites = {};
        if (s.blotSprites[key]) return s.blotSprites[key];

        const S = 220;
        const cv = document.createElement('canvas');
        cv.width = S * 2;
        cv.height = S * 2;
        const g = cv.getContext('2d');
        g.translate(S, S);
        const R = S * 0.86;

        const path = (mod2) => {
            g.beginPath();
            const steps = 72;
            for (let i = 0; i <= steps; i++) {
                const a = (i / steps) * SS.TAU;
                let mod = mod2;
                mod += Math.sin(a * b.lobes + b.rot) * b.irregular;
                mod += Math.sin(a * (b.lobes + 2) + b.seed) * b.irregular * 0.5;
                mod += (s.noise(Math.cos(a) * 0.9 + b.seed, Math.sin(a) * 0.9) - 0.5) * 0.34;
                mod += (s.noise(Math.cos(a) * 2.6 + b.seed + 3, Math.sin(a) * 2.6) - 0.5) * 0.12;
                const rr = R * mod;
                const px = Math.cos(a) * rr;
                const py = Math.sin(a) * rr;
                if (i === 0) g.moveTo(px, py);
                else g.lineTo(px, py);
            }
            g.closePath();
        };

        path(1);
        const grad = g.createRadialGradient(-R * 0.25, -R * 0.25, R * 0.05, 0, 0, R * 1.05);
        grad.addColorStop(0, SS.hsl(b.hue, b.sat + 4, b.light - 8, b.washAlpha * 1.35));
        grad.addColorStop(0.72, SS.hsl(b.hue, b.sat + 6, b.light - 10, b.washAlpha * 1.55));
        grad.addColorStop(1, SS.hsl(b.hue, b.sat + 12, Math.max(18, b.light - 30), b.washAlpha * 2.1));
        g.fillStyle = grad;
        g.fill();

        /* Грануляция — уже зафиксированная, не мерцает */
        g.save();
        g.clip();
        const grains = Math.round(R * 1.4);
        for (let i = 0; i < grains; i++) {
            const ga = s.random() * SS.TAU;
            const gr = Math.sqrt(s.random()) * R;
            const gx = Math.cos(ga) * gr;
            const gy = Math.sin(ga) * gr;
            const gs = Math.max(0.8, R * (0.006 + s.random() * 0.014));
            g.fillStyle = SS.hsl(b.hue, b.sat + 10, Math.max(15, b.light - 26), 0.10 + s.random() * 0.16);
            g.beginPath();
            g.arc(gx, gy, gs, 0, SS.TAU);
            g.fill();
        }
        g.restore();

        /* Тёмный ободок по краю */
        path(1);
        g.strokeStyle = SS.hsl(b.hue, b.sat + 12, Math.max(16, b.light - 28), 0.72);
        g.lineWidth = Math.max(1.4, R * 0.026);
        g.stroke();

        /* Второй контур — «высохшее кольцо» */
        g.beginPath();
        for (let i = 0; i <= 72; i++) {
            const a = (i / 72) * SS.TAU;
            let mod = 0.86;
            mod += Math.sin(a * b.lobes + b.rot + 0.4) * b.irregular * 0.7;
            mod += (s.noise(Math.cos(a) * 2.1 + b.seed + 7, Math.sin(a) * 2.1) - 0.5) * 0.18;
            const rr = R * mod;
            const px = Math.cos(a) * rr;
            const py = Math.sin(a) * rr;
            if (i === 0) g.moveTo(px, py);
            else g.lineTo(px, py);
        }
        g.closePath();
        g.strokeStyle = SS.hsl(b.hue, b.sat, b.light - 6, 0.16);
        g.lineWidth = Math.max(1, R * 0.010);
        g.stroke();

        /* Неоднородность заливки внутри */
        for (let i = 0; i < 4; i++) {
            const wa = s.random() * SS.TAU;
            const wr = Math.sqrt(s.random()) * R * 0.55;
            const wx = Math.cos(wa) * wr;
            const wy = Math.sin(wa) * wr;
            const wrr = R * (0.18 + s.random() * 0.26);
            const patch = g.createRadialGradient(wx, wy, 0, wx, wy, wrr);
            const lighter = s.random() > 0.5;
            patch.addColorStop(0, SS.hsl(
                b.hue + (lighter ? 8 : -8),
                b.sat - (lighter ? 18 : 0),
                lighter ? b.light + 14 : Math.max(14, b.light - 18),
                0.16
            ));
            patch.addColorStop(1, SS.hsl(b.hue, b.sat, b.light, 0));
            g.fillStyle = patch;
            g.beginPath();
            g.arc(wx, wy, wrr, 0, SS.TAU);
            g.fill();
        }

        s.blotSprites[key] = { cv, R: S * 0.86 };
        return s.blotSprites[key];
    },

    drawBlot(s, b) {
        const { ctx } = s;
        const R = b.r * (0.35 + 0.65 * b.grow);
        const alpha = b.alpha * b.fade;

        const sp = this.blotSprite(s, b);
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = alpha;
        const k = R / sp.R;
        const d = sp.cv.width * k;
        ctx.drawImage(sp.cv, b.x - d * 0.5, b.y - d * 0.5, d, d);
        ctx.restore();
    },

    updateBursts(s, dt) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        for (let i = s.bursts.length - 1; i >= 0; i--) {
            const p = s.bursts[i];
            p.x += p.vx * dt * 6;
            p.y += p.vy * dt * 6;
            p.vx *= Math.max(0, 1 - dt * 3.4);
            p.vy *= Math.max(0, 1 - dt * 3.4);
            p.life -= dt * 0.12;
            if (p.life <= 0) {
                s.bursts.splice(i, 1);
                continue;
            }
            const a = p.a * Math.min(1, p.life * 2.2);
            ctx.fillStyle = SS.hsl(p.hue, p.sat, p.light, a * 0.55);
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
