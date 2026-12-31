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

/* Screen Dreams — GPU-модуль для WebGPU-сцен.
 *
 * Чистый нативный API, ноль зависимостей. Подключается в index.html
 * после script.js (вшивается tools/jekyllify.mjs):
 *   <script src="script.js"></script>
 *   <script src="webgpu.js"></script>
 *
 * Контракт сцены:
 *   SS.start({
 *     gpu: true,                       // объявление: вшить webgpu.js
 *     init(s) { ... },                 // CPU-путь (fallback или данные сцены)
 *     frame(s) { ... }                 // вызывается каждый кадр
 *   });
 *
 * Сцена может работать и на GPU, и на Canvas 2D: если WebGPU нет,
 * kit.js вызывает тот же frame(s), и сцена обязана уметь рисовать
 * через 2D-контекст (проверка: window.SS.gpu && window.SS.gpu.supported()).
 *
 * Что даёт модуль:
 *  - инициализация adapter/device/context с DPR как у kit.js;
 *  - палитра WGSL-чанков (шум, палитры, хеши) для вставки в шейдеры;
 *  - буфер частиц (position/velocity/color) с упаковкой во float32;
 *  - fullscreen-треугольник и helper для render/compute pipeline;
 *  - кадры через requestAnimationFrame — цикл общий с kit.js.
 */
(function () {
    'use strict';

    /* ------------------------------------------------------------------ */
    /* WGSL-чанты: общие для сцен функции                                  */
    /* ------------------------------------------------------------------ */

    /* Хеш-функции и шум. Вставляются в compute/fragment шейдеры.
     * ВНИМАНИЕ: имена локальных переменных внутри функций не должны
     * совпадать с именами параметров — WGSL считает это redeclaration. */
    const WGSL_NOISE = `
fn hash21(p0: vec2<f32>) -> f32 {
    var q = fract(p0 * vec2(123.34, 456.21));
    q += dot(q, q + 45.32);
    return fract(q.x * q.y);
}

fn hash31(p0: vec3<f32>) -> f32 {
    var q = fract(p0 * vec3(123.34, 456.21, 789.92));
    q += dot(q, q + 45.32);
    return fract((q.x + q.y) * q.z);
}

fn noise2(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(hash21(i), hash21(i + vec2(1, 0)), u.x),
        mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), u.x),
        u.y
    );
}

fn fbm2(p: vec2<f32>) -> f32 {
    var sum = 0.0;
    var amp = 0.5;
    var q = p;
    for (var i = 0; i < 5; i = i + 1) {
        sum = sum + amp * noise2(q);
        q = q * 2.03;
        amp = amp * 0.5;
    }
    return sum;
}

fn hsv2rgb(h: f32, s: f32, v: f32) -> vec3<f32> {
    let i = floor(h * 6.0);
    let f = fract(h * 6.0);
    let p = vec3(v, v * (1.0 - s), v * (1.0 - s * f));
    let q = vec3(v * (1.0 - s * (1.0 - f)), v * (1.0 - s), v);
    let r = i % 6.0;
    if (r < 1.0) { return vec3(p.x, q.z, p.y); }
    if (r < 2.0) { return vec3(p.y, p.x, q.y); }
    if (r < 3.0) { return vec3(q.y, p.y, p.x); }
    if (r < 4.0) { return vec3(p.z, q.x, p.y); }
    if (r < 5.0) { return vec3(p.y, p.z, q.x); }
    return vec3(q.y, p.y, p.z);
}
`;

    /* ------------------------------------------------------------------ */
    /* GPU-объект сцены                                                    */
    /* ------------------------------------------------------------------ */

    class GPU {
        constructor(canvas, s) {
            this.canvas = canvas;
            this.s = s;
            this.device = null;
            this.context = null;
            this.pipelines = {};
            this.buffers = {};
            this.ready = false;
        }

        /** Инициализация устройства и контекста. Бросает, если WebGPU нет.
         *  Любая причина сбоя запоминается в api.lastError и уходит в
         *  api.onError, чтобы сцена/kit могли показать пользователю
         *  понятное предупреждение, а не молча уйти в fallback. */
        async open() {
            try {
                if (!navigator.gpu) throw new Error('WebGPU не поддерживается этим браузером');
                const adapter = await navigator.gpu.requestAdapter();
                if (!adapter) throw new Error('GPU-адаптер не найден: видеокарта недоступна или отключена');
                this.device = await adapter.requestDevice();
                installDeviceHooks(this.device);
                try {
                    this.context = this.canvas.getContext('webgpu');
                } catch (ctxErr) {
                    throw new Error('не удалось создать WebGPU-контекст: ' + (ctxErr && ctxErr.message ? ctxErr.message : ctxErr));
                }
                if (!this.context) throw new Error('WebGPU-контекст не получен');
                const format = navigator.gpu.getPreferredCanvasFormat();
                this.format = format;
                this.context.configure({
                    device: this.device,
                    format: format,
                    alphaMode: 'premultiplied'
                });
                this.ready = true;
                return this;
            } catch (e) {
                reportGpuFailure(e && e.message ? e.message : String(e));
                throw e;
            }
        }

        /** Вызывается сценой при resize: перенастраивает контекст под новый размер. */
        resize() {
            if (this.context) {
                this.context.configure({
                    device: this.device,
                    format: this.format,
                    alphaMode: 'premultiplied'
                });
            }
        }

        /** Компиляция шейдера с общими чанками. */
        shader(code) {
            const module = this.device.createShaderModule({ code: WGSL_NOISE + code });
            /* Проверяем компиляцию модуля: createShaderModule не бросает
             * ошибки парсинга — модуль становится невалидным, layout
             * пайплайна пустым, и сцена рисует чёрный кадр. Показываем
             * сообщения компилятора в консоль. */
            module.getCompilationInfo().then((info) => {
                if (info.messages.length) {
                    const text = info.messages
                        .map((m) => (m.type || 'error') + ':' + m.lineNum + ': ' + m.message)
                        .join('\n');
                    reportShaderError(text);
                }
            }).catch(() => { /* getCompilationInfo не поддержан — молчим */ });
            return module;
        }

        /** Render pipeline: fullscreen-треугольник, аддитивный блендинг по умолчанию. */
        renderPipeline(name, opts) {
            if (this.pipelines[name]) return this.pipelines[name];
            const module = typeof opts.module === 'string' ? this.shader(opts.module) : opts.module;
            /* Аддитивный блендинг по умолчанию. ВАЖНО: Chromium требует
             * явные alpha-факторы — без них createRenderPipeline падает
             * с «blend.alpha: Required member is undefined», и вся сцена
             * молча уходит в fallback. Поэтому alpha задаётся явно. */
            const blend = opts.blend === false
                ? undefined
                : {
                    color: {
                        srcFactor: 'src-alpha',
                        dstFactor: 'one',
                        operation: 'add'
                    },
                    alpha: {
                        srcFactor: 'one',
                        dstFactor: 'one',
                        operation: 'add'
                    }
                };
            const pipe = this.device.createRenderPipeline({
                layout: opts.layout || 'auto',
                vertex: { module, entryPoint: opts.vertex || 'vs_main' },
                fragment: {
                    module,
                    entryPoint: opts.fragment || 'fs_main',
                    targets: [{ format: this.format, blend }]
                },
                primitive: { topology: 'triangle-list' },
                ...(opts.depth ? { depthStencil: opts.depth } : {})
            });
            this.pipelines[name] = pipe;
            return pipe;
        }

        /** Явный BindGroupLayout для uniform-полей сцены.
         *  В Chromium 159 layout: 'auto' НЕ извлекает uniform-struct'ы:
         *  getBindGroupLayout(0) возвращает пустой layout, createBindGroup
         *  падает («binding index 0 not present»), и сцена рисует чёрный
         *  кадр. Решение: описать binding'и явно и передать pipelineLayout.
         *  usage:
         *    const layout = gpu.uniformLayout([{ binding: 0, type: 'uniform', stages: 'all' }]);
         *    gpu.renderPipeline('name', { layout: layout.pipeline, ... })
         *    gpu.pass.setBindGroup(0, device.createBindGroup({ layout: layout.layout, ... }))
         *  type: 'uniform' | 'storage-read' | 'storage-write' (для compute). */
        uniformLayout(entries) {
            const list = entries.map((e) => ({
                binding: e.binding,
                visibility: e.stages === 'compute'
                    ? GPUShaderStage.COMPUTE
                    : (GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT),
                buffer: { type: e.type === 'storage-write' ? 'storage' : (e.type === 'storage-read' ? 'read-only-storage' : 'uniform') }
            }));
            const layout = this.device.createBindGroupLayout({ entries: list });
            const pipeline = this.device.createPipelineLayout({ bindGroupLayouts: [layout] });
            return { layout, pipeline };
        }

        /** Compute pipeline. opts.layout — явный pipelineLayout (см. uniformLayout).
         *  В Chromium 159 auto-layout не извлекает uniform-struct'ы и в compute. */
        computePipeline(name, code, entry, opts) {
            if (this.pipelines[name]) return this.pipelines[name];
            const module = typeof code === 'string' ? this.shader(code) : code;
            const pipe = this.device.createComputePipeline({
                layout: (opts && opts.layout) || 'auto',
                compute: { module, entryPoint: entry || 'main' }
            });
            this.pipelines[name] = pipe;
            return pipe;
        }

        /** Буфер с флагами; при sizeChanged пересоздаётся.
         *  usage от сцены — базовый (UNIFORM 0x40, STORAGE 0x80 и т.п.).
         *  COPY_DST добавляем всегда (writeBuffer при создании и обновлении).
         *  ВАЖНО: нельзя форсировать STORAGE — uniform-буфтер с STORAGE-битом
         *  Chromium отбраковывает (usage invalid), и вся сцена падает. */
        buffer(name, data, usage, sizeChanged) {
            let b = this.buffers[name];
            if (b && !sizeChanged && b.data === data) return b;
            if (b) b.buffer.destroy();
            const size = data.byteLength;
            /* Сцены передают базовый usage числом: 0x02 (COPY_DST в старой
             * нумерации) для uniform-буферов, STORAGE|COPY_SRC|COPY_DST для
             * storage. В Chromium 159 нумерация GPUBufferUsage ИЗМЕНИЛАСЬ:
             * COPY_DST=8, MAP_WRITE=2, COPY_SRC=4, MAP_READ=1. Поэтому наши
             * старые константы 0x02/0x08 означают обратное. Приводим старые
             * числовые usage к новым GPUBufferUsage-флагам. */
            let finalUsage = this._toUsage(usage) | GPUBufferUsage.COPY_DST;
            if (usage === 0x02) finalUsage |= GPUBufferUsage.UNIFORM;
            const buffer = this.device.createBuffer({
                size: Math.max(4, size),
                usage: finalUsage
            });
            this.device.queue.writeBuffer(buffer, 0, data);
            b = this.buffers[name] = { buffer, data, size };
            return b;
        }

        /** Старая числовая нумерация (0x01=COPY_SRC, 0x02=COPY_DST, 0x04=MAP_READ,
         *  0x08=MAP_WRITE, 0x20=VERTEX, 0x40=UNIFORM, 0x80=STORAGE) → новая
         *  нумерация Chromium 159 (COPY_SRC=4, COPY_DST=8, MAP_READ=1, MAP_WRITE=2). */
        _toUsage(oldUsage) {
            let out = 0;
            if (oldUsage & 0x01) out |= GPUBufferUsage.COPY_SRC; // 0x01 → COPY_SRC
            if (oldUsage & 0x02) out |= GPUBufferUsage.COPY_DST; // 0x02 → COPY_DST
            if (oldUsage & 0x04) out |= GPUBufferUsage.MAP_READ; // 0x04 → MAP_READ
            if (oldUsage & 0x08) out |= GPUBufferUsage.MAP_WRITE; // 0x08 → MAP_WRITE
            if (oldUsage & 0x20) out |= GPUBufferUsage.VERTEX; // 0x20 → VERTEX
            if (oldUsage & 0x40) out |= GPUBufferUsage.UNIFORM; // 0x40 → UNIFORM
            if (oldUsage & 0x80) out |= GPUBufferUsage.STORAGE; // 0x80 → STORAGE
            return out;
        }

        /** Кадрирование: begin render pass с очисткой цветом. */
        frameBegin(color) {
            this.encoder = this.device.createCommandEncoder();
            this.pass = this.encoder.beginRenderPass({
                colorAttachments: [{
                    view: this.context.getCurrentTexture().createView(),
                    clearValue: color || { r: 0, g: 0, b: 0, a: 1 },
                    loadOp: 'clear',
                    storeOp: 'store'
                }]
            });
        }

        frameEnd() {
            this.pass.end();
            this.device.queue.submit([this.encoder.finish()]);
        }
    }

    GPU.STORAGE = 0x00000080; // 0x80
    GPU.COPY_DST = 0x00000002; // 0x02
    GPU.COPY_SRC = 0x00000001; // 0x01
    GPU.MAP_READ = 0x00000004; // 0x04
    GPU.MAP_WRITE = 0x00000008; // 0x08
    GPU.VERTEX = 0x00000020; // 0x20
    GPU.UNIFORM = 0x00000040; // 0x40

    /* Глобальный флаг ошибок шейдеров: сцены могут проверить, что их
     * GPU-пайплайн действительно скомпилировался и рисует, а не молча
     * упал в fallback. Сцена может повесить обработчик: gpu.onError = fn. */
    window.__sdShaderError = null;

    /* Причина, по которой GPU-путь не завёлся (нет WebGPU, нет адаптера,
     * не создался контекст). Сцены ловят исключение и уходят в fallback,
     * но пользователь должен видеть, почему сцена упрощённая. */
    window.__sdGpuError = null;

    function reportGpuFailure(msg) {
        window.__sdGpuError = msg;
        /* Причина попадает в window.__sdGpuError и в onError, а kit.js
         * показывает её человеку баннером. Раньше ошибка getContext('webgpu')
         * вылетала необработанной и сцена молча рисовала чёрный экран. */
        if (api.onError) {
            try { api.onError(msg); } catch (e) { /* ошибки обработчика игнорируем */ }
        }
    }

    function reportShaderError(msg) {
        window.__sdShaderError = msg;
        if (api.onError) {
            try { api.onError(msg); } catch (e) { /* ошибки обработчика игнорируем */ }
        }
    }

    /* Ловим ошибки компиляции шейдеров и ошибки устройства: по умолчанию
     * WebGPU молчит, и сцена думает, что она на GPU, хотя рисует fallback.
     * ВАЖНО: у GPUDevice НЕТ свойства uncapturedError (старый код писал туда
     * и ошибки глохли). Реальный API — событие 'uncapturederror' / свойство
     * onuncapturederror. Без этого хука ошибки WGSL невидимы: сцена получает
     * пустой bind group layout и чёрный кадр без единого сообщения. */
    function installDeviceHooks(device) {
        device.addEventListener('uncapturederror', function (event) {
            var err = event && event.error;
            reportShaderError((err && err.message) || 'неизвестная ошибка устройства');
        });
    }

    /* ------------------------------------------------------------------ */
    /* Регистрация в SS                                                    */
    /* ------------------------------------------------------------------ */

    /* Инициализация GPU из сцены: SS.gpu.open(canvas) → GPU-объект.
     * Сцена обязана сама проверить SS.gpu.supported() и иметь fallback. */
    async function open(canvas) {
        const gpu = new GPU(canvas);
        await gpu.open();
        return gpu;
    }

    const api = {
        GPU: GPU,
        WGSL_NOISE: WGSL_NOISE,
        open: open,
        /** Есть ли WebGPU в этом браузере. */
        supported() {
            return typeof navigator !== 'undefined' && !!navigator.gpu;
        },
        /** Была ли ошибка компиляции/устройства с момента запуска. */
        error() {
            return window.__sdShaderError;
        },
        /** Причина, по которой GPU-путь не завёлся (null — всё хорошо). */
        failure() {
            return window.__sdGpuError;
        },
        onError: null
    };

    if (window.SS) {
        window.SS.gpu = api;
        window.SS.hasGPU = api.supported;
    } else {
        window.SSGPU = api;
    }
})();
/* script.js */
/* Pixel Garden — пиксельный сад на закате, на WebGPU.
 *
 * Один fragment-шейдер рисует весь сад на сетке ~128×72 клетки:
 * небо с звёздами и солнцем, дальние холмы, трава с глубиной, деревья
 * с кроной и бликами, цветы, которые прорастают и раскрываются по
 * циклу, порхающие бабочки и светлячки над травой. Квантование UV в
 * клетки даёт пиксельную картинку без текстуры.
 *
 * Fallback: если WebGPU нет — упрощённый сад на Canvas 2D (трава и цветы).
 */
SS.start({
    title: 'Pixel Garden',
    gpu: true,

    init(s) {
        s.random = SS.rng(8484);
        s._gpu = null;
        s._gpuTried = false;
        s._gpuReady = false;

        const n = 26;
        // Цветы: (cx, cy, stem, hue) + (phase, period)
        s.flowerA = new Float32Array(n * 4);
        s.flowerB = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) {
            s.flowerA[i * 4] = 0.04 + s.random() * 0.92;        // cx
            s.flowerA[i * 4 + 1] = 0.66 + s.random() * 0.30;   // cy
            s.flowerA[i * 4 + 2] = 5 + Math.floor(s.random() * 8); // stem
            s.flowerA[i * 4 + 3] = [340, 45, 290, 12, 200, 55, 320, 0][Math.floor(s.random() * 8)]; // hue
            s.flowerB[i * 4] = s.random() * 20;                 // phase
            s.flowerB[i * 4 + 1] = 7 + s.random() * 6;          // period
            s.flowerB[i * 4 + 2] = 0;
            s.flowerB[i * 4 + 3] = 0;
        }
        s.flowerCount = n;

        const m = 6;
        // Бабочки: (x, y, ax, speed) + (hue, phase)
        s.butterflyA = new Float32Array(m * 4);
        s.butterflyB = new Float32Array(m * 4);
        for (let i = 0; i < m; i++) {
            s.butterflyA[i * 4] = 0.08 + s.random() * 0.84;
            s.butterflyA[i * 4 + 1] = 0.30 + s.random() * 0.30;
            s.butterflyA[i * 4 + 2] = 0.06 + s.random() * 0.10;
            s.butterflyA[i * 4 + 3] = 0.5 + s.random() * 0.8;
            s.butterflyB[i * 4] = [50, 190, 320, 90, 220, 15][i];
            s.butterflyB[i * 4 + 1] = s.random() * SS.TAU;
            s.butterflyB[i * 4 + 2] = 0;
            s.butterflyB[i * 4 + 3] = 0;
        }
        s.butterflyCount = m;
    },

    async initGPU(s) {
        if (!SS.gpu || !SS.gpu.supported()) return false;
        try {
            const gpu = await SS.gpu.open(s.canvas);
            s._gpu = gpu;

            gpu.buffer('flowerA', s.flowerA, SS.gpu.GPU.STORAGE | 0x01 | 0x02, true);
            gpu.buffer('flowerB', s.flowerB, SS.gpu.GPU.STORAGE | 0x01 | 0x02, true);
            gpu.buffer('butterflyA', s.butterflyA, SS.gpu.GPU.STORAGE | 0x01 | 0x02, true);
            gpu.buffer('butterflyB', s.butterflyB, SS.gpu.GPU.STORAGE | 0x01 | 0x02, true);
            gpu.buffer('params', new Float32Array([0, 0, 0, 0]), 0x02, true);

            /* Chromium 159: layout 'auto' не извлекает uniform-struct'ы. */
            const _gardenLayout = gpu.uniformLayout([
                { binding: 0, type: 'uniform', stages: 'all' },
                { binding: 1, type: 'storage-read', stages: 'all' },
                { binding: 2, type: 'storage-read', stages: 'all' },
                { binding: 3, type: 'storage-read', stages: 'all' },
                { binding: 4, type: 'storage-read', stages: 'all' }
            ]);
            s._gardenLayout = _gardenLayout;

            gpu.renderPipeline('garden', {
                layout: _gardenLayout.pipeline,
                module: gpu.shader(`
                    struct Uniforms {
                        time: f32,
                        cols: f32,
                        rows: f32,
                        _pad: f32,
                    };
                    @group(0) @binding(0) var<uniform> uni: Uniforms;
                    @group(0) @binding(1) var<storage, read> flowerA: array<vec4<f32>>;
                    @group(0) @binding(2) var<storage, read> flowerB: array<vec4<f32>>;
                    @group(0) @binding(3) var<storage, read> butterflyA: array<vec4<f32>>;
                    @group(0) @binding(4) var<storage, read> butterflyB: array<vec4<f32>>;

                    struct VSOut {
                        @builtin(position) pos: vec4<f32>,
                        @location(0) uv: vec2<f32>,
                    };

                    @vertex
                    fn vs_main(@builtin(vertex_index) vi: u32) -> VSOut {
                        var out: VSOut;
                        var p = array<vec2<f32>, 3>(
                            vec2<f32>(-1.0, -1.0),
                            vec2<f32>(3.0, -1.0),
                            vec2<f32>(-1.0, 3.0)
                        );
                        out.pos = vec4<f32>(p[vi], 0.0, 1.0);
                        out.uv = (p[vi] + 1.0) * 0.5;
                        return out;
                    }

                    /* HSV -> RGB (h в 0..1) */
                    fn hsv(h: f32, s: f32, v: f32) -> vec3<f32> {
                        let i = floor(h * 6.0);
                        let f = fract(h * 6.0);
                        let p = vec3(v, v * (1.0 - s), v * (1.0 - s * f));
                        let q = vec3(v * (1.0 - s * (1.0 - f)), v * (1.0 - s), v);
                        let r = i % 6.0;
                        if (r < 1.0) { return vec3(p.x, q.z, p.y); }
                        if (r < 2.0) { return vec3(p.y, p.x, q.y); }
                        if (r < 3.0) { return vec3(q.y, p.y, p.x); }
                        if (r < 4.0) { return vec3(p.z, q.x, p.y); }
                        if (r < 5.0) { return vec3(p.y, p.z, q.x); }
                        return vec3(q.y, p.y, p.z);
                    }

                    fn hash(c: vec2<f32>) -> f32 {
                        return fract(sin(dot(c, vec2<f32>(127.1, 311.7))) * 43758.5453);
                    }

                    @fragment
                    fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
                        let t = uni.time;
                        let cols = uni.cols;
                        let rows = uni.rows;

                        // Квантование в клетки — пиксельная решётка.
                        let cell = vec2<f32>(
                            floor(in.uv.x * cols),
                            floor((1.0 - in.uv.y) * rows)
                        );
                        let cx = cell.x;
                        let cy = cell.y;
                        // Нормированные координаты центра клетки (0..1, y вниз)
                        let ux = (cx + 0.5) / cols;
                        let uy = (cy + 0.5) / rows;
                        let horizon = 0.56;
                        let rnd = hash(cell);

                        var col = vec3<f32>(0.0);

                        // ================= Небо и солнце =================
                        if (uy < horizon) {
                            let skyT = uy / horizon;
                            let top = vec3<f32>(0.09, 0.10, 0.32);
                            let mid = vec3<f32>(0.55, 0.22, 0.45);
                            let low = vec3<f32>(1.0, 0.52, 0.22);
                            col = mix(top, mid, smoothstep(0.0, 0.55, skyT));
                            col = mix(col, low, smoothstep(0.5, 1.0, skyT));

                            // Звёзды в верхней части неба (мерцают)
                            if (uy < 0.38 && rnd > 0.9925) {
                                let tw = 0.6 + 0.4 * sin(t * 2.4 + rnd * 40.0);
                                col += vec3<f32>(1.0, 0.95, 0.85) * tw;
                            }

                            // Солнце: несколько клеток, круглая рамка + ореол
                            let sd = vec2<f32>((ux - 0.72) * cols / rows * 0.5625, uy - 0.46);
                            let sr = length(vec2<f32>((ux - 0.72) * 1.7778, uy - 0.46));
                            if (sr < 0.13) {
                                let core = smoothstep(0.13, 0.04, sr);
                                col = mix(col, vec3<f32>(1.0, 0.86, 0.45), core);
                            } else if (sr < 0.24) {
                                col += vec3<f32>(1.0, 0.55, 0.25) * (0.24 - sr) * 1.8;
                            }

                            // Облака: 5 округлых пиксельных клочьев, медленно плывут вправо
                            var cBump = 0.0;
                            for (var k = 0u; k < 5u; k = k + 1u) {
                                let kf = f32(k);
                                let bx = fract(fract(sin(kf * 41.3 + 2.0) * 1234.5) + t * (0.006 + 0.006 * fract(kf * 0.7)));
                                let by = 0.13 + fract(sin(kf * 71.9 + 5.0) * 987.6) * 0.19;
                                let wide = 0.09 + fract(kf * 0.53) * 0.07;
                                let dxc = abs(ux - bx);
                                let dxw = min(dxc, 1.0 - dxc); // заворот через край
                                let d = length(vec2<f32>(dxw * 1.35 / wide, (uy - by) / (wide * 0.42)));
                                cBump += smoothstep(1.0, 0.25, d);
                            }
                            let cloudMask = clamp(cBump, 0.0, 1.0)
                                          * smoothstep(0.05, 0.11, uy)
                                          * smoothstep(0.46, 0.36, uy);
                            let cloudCol = mix(vec3<f32>(0.95, 0.62, 0.58), vec3<f32>(1.0, 0.82, 0.66), smoothstep(0.3, 0.5, uy));
                            col = mix(col, cloudCol, cloudMask * 0.55);
                        }

                        // ================= Дальние холмы =================
                        let h1 = 0.545 + 0.05 * sin(ux * 5.5) + 0.02 * sin(ux * 13.0 + 1.3);
                        let h2 = 0.565 + 0.035 * sin(ux * 8.2 + 2.1) + 0.015 * sin(ux * 19.0);
                        if (uy >= horizon - 0.06) {
                            if (uy >= h1 && uy < h1 + 0.03) {
                                col = vec3<f32>(0.34, 0.16, 0.36);
                            }
                            if (uy >= h2) {
                                col = vec3<f32>(0.18, 0.12, 0.28);
                            }
                        }

                        // ================= Трава =================
                        if (uy >= horizon) {
                            let g = (uy - horizon) / (1.0 - horizon);
                            let near = mix(vec3<f32>(0.10, 0.30, 0.18), vec3<f32>(0.24, 0.62, 0.22), g);
                            let blade = 0.85 + 0.3 * rnd;
                            col = near * blade;
                            // Пятна цветов-подснежников в траве (мелкие точки)
                            if (rnd > 0.996) {
                                col = mix(col, vec3<f32>(1.0, 0.92, 0.65), 0.7);
                            }
                            // Тёмная кромка у горизонта
                            col *= mix(0.55, 1.0, smoothstep(0.0, 0.12, g));
                        }

                        // ================= Деревья =================
                        // Пять деревьев: ствол + крона из трёх кругов, крона качается.
                        for (var i = 0u; i < 5u; i = i + 1u) {
                            let fi = f32(i);
                            let treeX = cols * (0.10 + fract(sin(fi * 12.9898) * 43758.5453) * 0.80);
                            let baseY = rows * (0.62 + fract(sin(fi * 78.233) * 12345.678) * 0.16);
                            let trunkH = rows * (0.10 + fract(sin(fi * 39.425) * 96321.123) * 0.05);
                            let crownR = rows * (0.09 + fract(sin(fi * 63.726) * 65432.987) * 0.035);
                            let sway = sin(t * 0.8 + fi * 1.7) * 0.8;
                            let treeHue = (0.26 + fract(sin(fi * 11.37) * 5123.1) * 0.08);
                            let topY = baseY - trunkH;

                            // Ствол
                            if ((cx == floor(treeX) || cx == floor(treeX) + 1.0) && cy > topY && cy <= baseY) {
                                col = hsv(0.07, 0.45, 0.26);
                            }
                            // Крона из трёх перекрывающихся кругов
                            let c1 = length(vec2<f32>(cx - (treeX + sway), cy - topY));
                            let c2 = length(vec2<f32>(cx - (treeX - crownR * 0.6 + sway), cy - (topY + crownR * 0.35)));
                            let c3 = length(vec2<f32>(cx - (treeX + crownR * 0.6 + sway), cy - (topY + crownR * 0.35)));
                            let d = min(c1, min(c2, c3));
                            if (d <= crownR) {
                                // Свет сверху-слева: ярче в верхней части кроны
                                let lit = clamp(1.0 - (cy - (topY - crownR)) / (crownR * 2.2), 0.0, 1.0);
                                let v = 0.22 + lit * 0.34 + (rnd - 0.5) * 0.10;
                                col = hsv(treeHue + (rnd - 0.5) * 0.03, 0.72, v);
                                if (rnd > 0.93) {
                                    col = hsv(treeHue - 0.04, 0.55, 0.55); // блик-плод
                                }
                            }
                        }

                        // ================= Цветы =================
                        for (var i = 0u; i < 26u; i = i + 1u) {
                            let a = flowerA[i];
                            let b = flowerB[i];
                            let fcx = floor(a.x * cols);
                            let fcy = floor(a.y * rows);
                            let stemMax = a.z;
                            let fHue = a.w / 360.0;
                            let phase = b.x;
                            let period = b.y;

                            // Цикл: прорастание → цветение → увядание
                            let cyc = fract((t + phase) / period);
                            let grow = min(1.0, cyc * 3.0);
                            let bloom = smoothstep(0.28, 0.45, cyc);
                            let fade = 1.0 - smoothstep(0.88, 1.0, cyc);
                            let stemLen = floor(stemMax * grow);
                            let sway = floor(sin(t * 1.3 + phase) * 0.6);

                            // Стебель
                            if (cx == fcx + sway && cy <= fcy && cy > fcy - stemLen) {
                                col = hsv(0.32, 0.62, 0.34 * (0.4 + 0.6 * fade));
                            }
                            // Листья
                            if (stemLen > 3.0) {
                                let ly = fcy - floor(f32(stemLen) * 0.45);
                                if ((cx == fcx - 1.0 + sway && cy == ly) || (cx == fcx + 1.0 + sway && cy == ly - 1.0)) {
                                    col = hsv(0.33, 0.65, 0.42);
                                }
                            }
                            // Бутон и цветок
                            if (bloom > 0.0 && stemLen > 0.0) {
                                let top = fcy - stemLen;
                                let tx = fcx + sway;
                                let light = 0.55 + 0.35 * fade;
                                let petals = 1.0 + floor(bloom * 2.0);
                                if (cx == tx && cy == top - 1.0) {
                                    col = hsv(fHue, 0.80, light);
                                }
                                if (petals >= 2.0) {
                                    if ((cx == tx - 1.0 && cy == top) || (cx == tx + 1.0 && cy == top)
                                     || (cx == tx && cy == top) || (cx == tx && cy == top - 2.0)) {
                                        col = hsv(fHue, 0.85, light);
                                    }
                                }
                                if (petals >= 3.0) {
                                    if ((cx == tx - 1.0 && cy == top - 1.0) || (cx == tx + 1.0 && cy == top - 1.0)
                                     || (cx == tx - 1.0 && cy == top - 2.0) || (cx == tx + 1.0 && cy == top - 2.0)) {
                                        col = hsv(fHue + 0.03, 0.75, light * 0.92);
                                    }
                                }
                                // Сердцевина жёлтая
                                if (bloom > 0.45 && cx == tx && cy == top - 1.0) {
                                    col = hsv(0.13, 0.95, 0.95);
                                }
                            }
                        }

                        // ================= Светлячки =================
                        for (var i = 0u; i < 18u; i = i + 1u) {
                            let fi = f32(i);
                            let fx = fract(sin(fi * 91.7) * 4375.3);
                            let fy = 0.62 + fract(sin(fi * 47.3) * 2137.9) * 0.30;
                            let px = (fx + sin(t * (0.25 + fx * 0.4) + fi) * 0.05) * cols;
                            let py = (fy + cos(t * (0.3 + fy * 0.3) + fi * 2.0) * 0.04) * rows;
                            let glow = 0.5 + 0.5 * sin(t * 2.2 + fi * 1.7);
                            let dx = cx - floor(px);
                            let dy = cy - floor(py);
                            if (dx * dx + dy * dy <= 1.0 && glow > 0.35) {
                                col = mix(col, vec3<f32>(1.0, 0.95, 0.55), 0.75 * glow);
                            }
                        }

                        // ================= Бабочки =================
                        for (var i = 0u; i < 6u; i = i + 1u) {
                            let a = butterflyA[i];
                            let b = butterflyB[i];
                            let hue = b.x / 360.0;
                            let ph = b.y;
                            let bx = a.x + sin(t * a.w + ph) * a.z;
                            let by = a.y + cos(t * a.w * 1.3 + ph * 1.7) * a.z * 0.45;
                            let px = floor(bx * cols);
                            let py = floor(by * rows);
                            let flap = sin(t * 7.0 + ph * 3.0);
                            let wings = 1.0 + floor(abs(flap) * 1.4);
                            if (cx >= px - wings && cx <= px + wings && (cy == py || cy == py - 1.0)) {
                                if (cx == px && cy == py) {
                                    col = vec3<f32>(0.12, 0.10, 0.10); // тельце
                                } else if (abs(cy - py) <= 0.5) {
                                    col = hsv(hue, 0.85, 0.75 + 0.2 * abs(flap));
                                }
                            }
                        }

                        // Виньетка по краям
                        let vx = in.uv.x - 0.5;
                        let vy = in.uv.y - 0.5;
                        let vig = 1.0 - (vx * vx + vy * vy) * 0.7;
                        col *= clamp(vig, 0.0, 1.0);

                        return vec4<f32>(col, 1.0);
                    }
                `)
            });
            s._gpuReady = true;
            return true;
        } catch (e) {
            return false;
        }
    },

    async frame(s) {
        if (!s._gpuTried) {
            s._gpuTried = true;
            await this.initGPU(s);
        }

        if (s._gpuReady && s._gpu) {
            const gpu = s._gpu;
            const px = Math.max(4, Math.round(Math.min(s.w, s.h) / 72));
            const pdata = new Float32Array([s.t, Math.ceil(s.w / px), Math.ceil(s.h / px), 0]);
            gpu.device.queue.writeBuffer(gpu.buffers.params.buffer, 0, pdata);

            gpu.frameBegin({ r: 0, g: 0, b: 0, a: 1 });
            gpu.pass.setPipeline(gpu.pipelines.garden);
            gpu.pass.setBindGroup(0, gpu.device.createBindGroup({
                layout: s._gardenLayout.layout,
                entries: [
                    { binding: 0, resource: { buffer: gpu.buffers.params.buffer } },
                    { binding: 1, resource: { buffer: gpu.buffers.flowerA.buffer } },
                    { binding: 2, resource: { buffer: gpu.buffers.flowerB.buffer } },
                    { binding: 3, resource: { buffer: gpu.buffers.butterflyA.buffer } },
                    { binding: 4, resource: { buffer: gpu.buffers.butterflyB.buffer } }
                ]
            }));
            gpu.pass.draw(3);
            gpu.frameEnd();
            return;
        }

        this.drawFallback(s);
    },

    drawFallback(s) {
        const { ctx, w, h, t } = s;
        if (!ctx) return; // GPU-сцена до инициализации GPU: рисовать нечем
        // Небо: закатный градиент
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.56);
        sky.addColorStop(0, '#1a1a55');
        sky.addColorStop(0.55, '#8c3873');
        sky.addColorStop(1, '#ff8538');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h * 0.56);

        // Солнце
        ctx.fillStyle = 'rgba(255,220,115,0.95)';
        ctx.beginPath();
        ctx.arc(w * 0.72, h * 0.46, Math.min(w, h) * 0.09, 0, SS.TAU);
        ctx.fill();

        // Трава
        const grass = ctx.createLinearGradient(0, h * 0.56, 0, h);
        grass.addColorStop(0, '#1a4d2e');
        grass.addColorStop(1, '#3d9e38');
        ctx.fillStyle = grass;
        ctx.fillRect(0, h * 0.56, w, h * 0.44);

        // Цветы
        const px = Math.max(4, Math.round(Math.min(w, h) / 72));
        for (let i = 0; i < s.flowerCount; i++) {
            const f = s.flowerA;
            const fx = f[i * 4] * w;
            const fy = f[i * 4 + 1] * h;
            const cyc = ((t + s.flowerB[i * 4]) % s.flowerB[i * 4 + 1]) / s.flowerB[i * 4 + 1];
            const height = Math.min(1, cyc * 3);
            const bloom = cyc > 0.3 ? Math.min(1, (cyc - 0.3) * 4) : 0;
            const stemLen = Math.floor(f[i * 4 + 2] * height);
            ctx.fillStyle = 'hsl(120,60%,34%)';
            ctx.fillRect(fx, fy - stemLen * px, px, stemLen * px);
            if (bloom > 0) {
                ctx.fillStyle = `hsl(${f[i * 4 + 3]},85%,62%)`;
                ctx.fillRect(fx, fy - stemLen * px - px, px, px);
                if (bloom > 0.5) {
                    ctx.fillRect(fx - px, fy - stemLen * px, px * 3, px);
                }
            }
        }
        SS.vignette(ctx, w, h, 0.85);
    }
});
