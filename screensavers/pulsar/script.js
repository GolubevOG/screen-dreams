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
/* Pulsar — вращающаяся нейтронная звезда с конусами излучения.
 *
 * Конусы — два луча, наклонённые на 22° друг к другу, как у настоящего
 * пульсара: они чертят в пространстве двойной конус. Каждый луч рисуется
 * как треугольник от полюса, залитый градиентом вдоль оси и накрытый
 * мягким свечением. Магнитные линии — ломаные кривые, выходящие из полюсов
 * и выгибающиеся наружу; они качаются вместе со звездой.
 *
 * Слои (сзади вперёд):
 *   1. глубокий фон с туманностью и звёздами
 *   2. магнитные линии поля (за звездой и перед ней)
 *   3. два конуса излучения
 *   4. корона звезды на offscreen-слое
 *   5. сама звезда с магнитными полюсами и крапинами
 *   6. вспышка на полюсе и виньетка
 */
SS.start({
    title: 'Pulsar',

    init(s) {
        s.rng = SS.rng(777777);

        s.low = document.createElement('canvas');
        s.low.width = Math.max(2, Math.round(s.w / 2));
        s.low.height = Math.max(2, Math.round(s.h / 2));
        s.lowCtx = s.low.getContext('2d');

        s.cx = s.w * 0.5;
        s.cy = s.h * 0.5;
        s.R = Math.min(s.w, s.h) * 0.055;
        s.beamHalf = 0.135;      // полутень конуса (радианы)
        s.beamTilt = 0.0;        // магнитная ось поперёк луча зрения → конусы вверх/вниз
        s.spin = 0.22;           // скорость прецессии, рад/с

        // Магнитные линии: параметры «пузыря» диполя
        s.fieldLines = [];
        for (let i = 0; i < 16; i++) {
            s.fieldLines.push({
                off: (i / 15 - 0.5) * 2,       // ширина пузыря
                bulge: 1.7 + Math.abs(i / 15 - 0.5) * 3.2,
                alpha: 0.09 + 0.16 * Math.sin((i / 15) * Math.PI)
            });
        }

        s.stars = [];
        const n = Math.round((s.w * s.h) / 480);
        for (let i = 0; i < n; i++) {
            s.stars.push({
                x: s.rng() * s.w,
                y: s.rng() * s.h,
                r: 0.25 + s.rng() * 1.6,
                phase: s.rng() * SS.TAU,
                sp: 0.25 + s.rng() * 1.5,
                tone: s.rng()
            });
        }

        // Туманность: облака плазмы вокруг пульсара, каждое своего оттенка
        s.clouds = [];
        for (let i = 0; i < 120; i++) {
            const ang = s.rng() * SS.TAU;
            const rad = Math.pow(s.rng(), 0.5) * Math.min(s.w, s.h) * 0.95;
            s.clouds.push({
                x: s.cx + Math.cos(ang) * rad,
                y: s.cy + Math.sin(ang) * rad,
                r: Math.min(s.w, s.h) * (0.05 + s.rng() * 0.34),
                hue: 150 + s.rng() * 170,
                a: 0.07 + s.rng() * 0.18,
                drift: 0.08 + s.rng() * 0.22,
                ph: s.rng() * SS.TAU
            });
        }

        // Пылинки, выметаемые лучом
        s.motes = [];
        for (let i = 0; i < 260; i++) {
            s.motes.push({
                a: s.rng() * SS.TAU,
                rad: 0.2 + s.rng() * 1.2,
                sz: 0.4 + s.rng() * 1.5,
                sp: 0.04 + s.rng() * 0.14,
                tone: s.rng()
            });
        }

        // Зерно: маленькая шумовая плитка, растягивается на кадр. Даёт
        // микровариации яркости и убирает «пластиковую» заливку фона.
        s.grain = document.createElement('canvas');
        s.grain.width = 256;
        s.grain.height = 144;
        const gctx = s.grain.getContext('2d');
        const img = gctx.createImageData(256, 144);
        for (let i = 0; i < img.data.length; i += 4) {
            const v = 110 + Math.floor(s.rng() * 110);
            img.data[i] = v;
            img.data[i + 1] = v;
            img.data[i + 2] = v;
            img.data[i + 3] = 255;
        }
        gctx.putImageData(img, 0, 0);
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const breathe = 0.5 + 0.5 * Math.sin(t * 0.22);
        const zoom = 1 + 0.04 * Math.sin(t * 0.20);

        ctx.save();
        ctx.translate(s.cx, s.cy);
        ctx.scale(zoom, zoom);
        ctx.translate(-s.cx, -s.cy);

        this.drawSpace(s, breathe);
        this.drawBeams(s, breathe);
        this.drawField(s, breathe, false);
        this.buildCorona(s, breathe);
        this.compositeCorona(s);
        this.drawStar(s, breathe);
        this.drawField(s, breathe, true);
        this.drawFlares(s, breathe);

        ctx.restore();
        SS.vignette(ctx, w, h, 0.9);
    },

    drawSpace(s, breathe) {
        const { ctx, w, h } = s;
        const bg = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, Math.hypot(w, h) * 0.7);
        bg.addColorStop(0, '#0a1424');
        bg.addColorStop(0.18, '#081322');
        bg.addColorStop(0.36, '#070d18');
        bg.addColorStop(0.55, '#060a14');
        bg.addColorStop(0.72, '#040710');
        bg.addColorStop(0.88, '#020409');
        bg.addColorStop(1, '#010206');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Облака плазмы
        for (let i = 0; i < s.clouds.length; i++) {
            const c = s.clouds[i];
            const dx = Math.sin(s.t * c.drift * 0.10 + c.ph) * c.r * 0.3;
            const dy = Math.cos(s.t * c.drift * 0.07 + c.ph * 1.4) * c.r * 0.3;
            SS.glow(ctx, c.x + dx, c.y + dy, c.r, SS.hsl(c.hue, 68, 48, 0.5), c.a * (0.7 + breathe * 0.6));
        }

        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.4 + 0.6 * Math.sin(s.t * st.sp + st.phase);
            const a = tw * 0.68;
            if (a < 0.03) continue;
            const hue = 190 + st.tone * 60;
            ctx.fillStyle = SS.hsl(hue, 40 + st.tone * 40, 78 + st.tone * 12, a);
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
            if (st.r > 1.1) {
                SS.glow(ctx, st.x, st.y, st.r * 5, SS.hsl(hue, 60, 70, 0.5), a * 0.3);
            }
        }

        // Зерно поверх звёзд — очень слабо, только чтобы фон не был заливкой
        ctx.globalAlpha = 0.05 + breathe * 0.02;
        ctx.drawImage(s.grain, 0, 0, w, h);
        ctx.globalAlpha = 1;

        // Пылинки вокруг звезды: медленно всплывают от неё
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            const a = m.a + s.t * 0.03;
            const r = s.R * (1.5 + m.rad * 6.5) * (1 + 0.05 * Math.sin(s.t * 0.4 + m.a));
            const px = s.cx + Math.cos(a) * r;
            const py = s.cy + Math.sin(a) * r * 0.9;
            const tw = 0.35 + 0.65 * Math.sin(s.t * m.sp * 6 + m.a);
            ctx.fillStyle = SS.hsl(188 + m.tone * 24, 82, 78, 0.5 * tw);
            ctx.beginPath();
            ctx.arc(px, py, m.sz, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Ось луча: наклон магнитной оси, медленно прецессирует. */
    beamAxis(s, which) {
        // Оба конуса жёстко связаны: ось диполя качается как прожектор маяка
        const precess = Math.sin(s.t * s.spin) * 0.55 + Math.sin(s.t * s.spin * 0.37) * 0.18;
        const base = which === 0 ? -Math.PI * 0.5 + s.beamTilt : Math.PI * 0.5 + s.beamTilt;
        return base + precess;
    },

    /** Конус: треугольник от полюса, растущий к краю экрана. */
    drawBeams(s, breathe) {
        const { ctx, w, h } = s;
        const R = s.R;
        const diag = Math.hypot(w, h);

        // Яркость: когда конус смотрит на нас — вспышка
        const flash = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(s.t * 0.85), 2.2);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let which = 0; which < 2; which++) {
            const ax = this.beamAxis(s, which);
            const spread = s.beamHalf * (1 + 0.12 * Math.sin(s.t * 0.7 + which));
            const len = diag * 0.95;
            const tipX = s.cx + Math.cos(ax) * R * 0.9;
            const tipY = s.cy + Math.sin(ax) * R * 0.9;
            const endX = s.cx + Math.cos(ax) * len;
            const endY = s.cy + Math.sin(ax) * len;
            const px = -Math.sin(ax);
            const py = Math.cos(ax);
            const halfW = Math.tan(spread) * len;

            const f = which === 0 ? 1 : 0.62;
            const alpha = (0.14 + flash * 0.30) * f * (0.75 + breathe * 0.35);

            const grad = ctx.createLinearGradient(tipX, tipY, endX, endY);
            grad.addColorStop(0, 'rgba(210,248,255,' + Math.min(1, alpha * 2.2).toFixed(3) + ')');
            grad.addColorStop(0.10, 'rgba(126,218,255,' + Math.min(1, alpha * 1.5).toFixed(3) + ')');
            grad.addColorStop(0.45, 'rgba(58,146,228,' + (alpha * 0.55).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(26,64,150,0)');

            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(endX + px * halfW, endY + py * halfW);
            ctx.lineTo(endX - px * halfW, endY - py * halfW);
            ctx.closePath();
            ctx.fillStyle = grad;
            ctx.fill();

            // Ядро луча — узкая яркая полоса вдоль оси
            const coreW = halfW * 0.13;
            const g2 = ctx.createLinearGradient(tipX, tipY, endX, endY);
            g2.addColorStop(0, 'rgba(255,255,255,' + Math.min(1, alpha * 1.8).toFixed(3) + ')');
            g2.addColorStop(0.35, 'rgba(196,240,255,' + Math.min(1, alpha * 0.85).toFixed(3) + ')');
            g2.addColorStop(1, 'rgba(90,160,230,0)');
            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(endX + px * coreW, endY + py * coreW);
            ctx.lineTo(endX - px * coreW, endY - py * coreW);
            ctx.closePath();
            ctx.fillStyle = g2;
            ctx.fill();

            // Боковые «усы» конуса — тонкие линии вдоль границы
            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(endX + px * halfW * 0.92, endY + py * halfW * 0.92);
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(endX - px * halfW * 0.92, endY - py * halfW * 0.92);
            ctx.strokeStyle = 'rgba(170,232,255,' + (alpha * 0.9).toFixed(3) + ')';
            ctx.lineWidth = 1.2;
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Магнитные линии диполя: петли из северного полюса в южный.
     *  Диполь наклонён к оси конусов и медленно вращается — так сразу
     *  читается не «кольцо», а вытянутый магнитный пузырь.
     *  before === false — дальняя половина, true — ближняя. */
    drawField(s, breathe, before) {
        const { ctx } = s;
        const R = s.R;
        const t = s.t;

        ctx.save();
        if (before) {
            ctx.beginPath();
            ctx.rect(0, 0, s.w, s.h);
            ctx.arc(s.cx, s.cy, R * 1.04, 0, SS.TAU, true);
            ctx.clip('evenodd');
        }
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        // Наклон оси диполя относительно вертикали кадра
        const tilt = 0.62 + Math.sin(t * 0.13) * 0.13;
        const rot = tilt;

        for (let i = 0; i < s.fieldLines.length; i++) {
            const fl = s.fieldLines[i];
            const w = Math.abs(fl.off);
            // Чем шире петля, тем сильнее она вытянута вдоль оси — так
            // семейство линий читается как вытянутый магнитный пузырь,
            // а не как набор концентрических колец.
            const spread = R * (0.55 + w * 2.5);
            const along = R * (1.05 + w * w * 5.2);
            const side = fl.off >= 0 ? 1 : -1;

            ctx.save();
            ctx.translate(s.cx, s.cy);
            ctx.rotate(rot);
            ctx.beginPath();
            for (let p = 0; p <= 28; p++) {
                const u = p / 28;
                const x = side * spread * Math.sin(u * Math.PI);
                const y = -along * Math.cos(u * Math.PI);
                if (p === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            const alpha = fl.alpha * (before ? 1.20 : 0.45) * (0.62 + breathe * 0.55);
            ctx.strokeStyle = SS.hsl(192, 88, 74, Math.min(1, alpha));
            ctx.lineWidth = before ? 1.4 : 1.0;
            ctx.stroke();

            // Частицы, бегущие по линии: две-три точки на каждой петле
            if (before) {
                for (let k = 0; k < 2; k++) {
                    const u = ((t * (0.10 + w * 0.14) + k * 0.5 + fl.off * 0.3) % 1 + 1) % 1;
                    const x = side * spread * Math.sin(u * Math.PI);
                    const y = -along * Math.cos(u * Math.PI);
                    const bright = Math.sin(u * Math.PI);
                    if (bright < 0.12) continue;
                    ctx.beginPath();
                    ctx.arc(x, y, 1.5 + bright * 1.4, 0, SS.TAU);
                    ctx.fillStyle = 'rgba(226,252,255,' + (bright * 0.85).toFixed(3) + ')';
                    ctx.fill();
                }
            }
            ctx.restore();
        }
        ctx.restore();
    },

    /** Корона на offscreen-слое: мягкое гало и лучи по магнитным полюсам. */
    buildCorona(s, breathe) {
        const { lowCtx, w } = s;
        const sc = s.low.width / w;
        const R = s.R;
        const t = s.t;

        lowCtx.setTransform(1, 0, 0, 1, 0, 0);
        lowCtx.clearRect(0, 0, s.low.width, s.low.height);
        lowCtx.save();
        lowCtx.scale(sc, sc);
        lowCtx.globalCompositeOperation = 'lighter';

        const g = lowCtx.createRadialGradient(s.cx, s.cy, R * 0.5, s.cx, s.cy, R * 4.6);
        g.addColorStop(0, 'rgba(220,252,255,0.80)');
        g.addColorStop(0.18, 'rgba(126,222,255,0.40)');
        g.addColorStop(0.55, 'rgba(52,140,216,0.14)');
        g.addColorStop(1, 'rgba(24,64,150,0)');
        lowCtx.fillStyle = g;
        lowCtx.beginPath();
        lowCtx.arc(s.cx, s.cy, R * 4.6, 0, SS.TAU);
        lowCtx.fill();

        // Полярные струи — короткие лучи вдоль магнитной оси
        lowCtx.lineCap = 'round';
        for (let which = 0; which < 2; which++) {
            const ax = this.beamAxis(s, which);
            for (let k = 0; k < 16; k++) {
                const jitter = (k / 15 - 0.5) * 0.42;
                const a = ax + jitter;
                const fl = 0.55 + 0.45 * Math.sin(t * 1.4 + k * 2.1 + which);
                const len = R * (1.6 + fl * 2.4);
                const x1 = s.cx + Math.cos(ax) * R * 0.98;
                const y1 = s.cy + Math.sin(ax) * R * 0.98;
                const x2 = s.cx + Math.cos(a) * len;
                const y2 = s.cy + Math.sin(a) * len;
                const grad = lowCtx.createLinearGradient(x1, y1, x2, y2);
                grad.addColorStop(0, 'rgba(226,252,255,' + (0.20 * fl).toFixed(3) + ')');
                grad.addColorStop(1, 'rgba(60,150,220,0)');
                lowCtx.strokeStyle = grad;
                lowCtx.lineWidth = 1.2 + fl * 1.8;
                lowCtx.beginPath();
                lowCtx.moveTo(x1, y1);
                lowCtx.lineTo(x2, y2);
                lowCtx.stroke();
            }
        }
        lowCtx.restore();
    },

    compositeCorona(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(20 * s.quality) + 'px)';
        ctx.globalAlpha = 0.9;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.65;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Сама звезда: раскалённый шар с полюсами и крапинами. */
    drawStar(s, breathe) {
        const { ctx, t } = s;
        const R = s.R;
        const pulse = 1 + 0.015 * Math.sin(t * 2.4);

        // Тень под звездой — чтобы она читалась на фоне свечения
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, R * 1.02, 0, SS.TAU);
        ctx.fillStyle = 'rgba(2,6,14,0.55)';
        ctx.fill();

        const core = ctx.createRadialGradient(
            s.cx - R * 0.28, s.cy - R * 0.30, R * 0.04,
            s.cx, s.cy, R * pulse
        );
        core.addColorStop(0, '#ffffff');
        core.addColorStop(0.30, '#e6fbff');
        core.addColorStop(0.62, '#a8e6ff');
        core.addColorStop(0.88, '#4fb4ea');
        core.addColorStop(1, '#1e6cb8');
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, R * pulse, 0, SS.TAU);
        ctx.fillStyle = core;
        ctx.fill();

        // Крапины — неоднородности поверхности
        ctx.save();
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, R * pulse, 0, SS.TAU);
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 7; k++) {
            const a = t * 0.5 + k * 1.9;
            const rad = R * (0.30 + 0.30 * ((k * 7) % 5) / 5);
            const px = s.cx + Math.cos(a) * rad;
            const py = s.cy + Math.sin(a * 1.4) * rad;
            const sz = R * (0.10 + 0.06 * (k % 3));
            SS.glow(ctx, px, py, sz * 2.2, 'rgba(255,255,255,0.6)', 0.16);
        }
        ctx.restore();

        // Магнитные полюса — две горячие точки на оси
        const ax = this.beamAxis(s, 0);
        const nx = Math.cos(ax);
        const ny = Math.sin(ax);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let sg = -1; sg <= 1; sg += 2) {
            const px = s.cx + nx * R * 0.92 * sg;
            const py = s.cy + ny * R * 0.92 * sg;
            SS.glow(ctx, px, py, R * 0.86, 'rgba(255,255,255,0.9)', 0.55);
            SS.glow(ctx, px, py, R * 0.42, 'rgba(200,248,255,1)', 0.8);
        }
        ctx.restore();

        // Лимб
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, R * 1.01, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(228,252,255,' + (0.55 + breathe * 0.25).toFixed(3) + ')';
        ctx.lineWidth = Math.max(1.2, R * 0.05);
        ctx.stroke();
        ctx.restore();
    },

    drawFlares(s, breathe) {
        const { ctx, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const flash = 0.5 + 0.5 * Math.sin(t * 1.24);
        SS.glow(ctx, s.cx, s.cy, s.R * 2.6, 'rgba(150,232,255,0.6)', 0.22 * flash * (0.7 + breathe * 0.5));
        SS.glow(ctx, s.cx, s.cy, s.R * 1.3, 'rgba(255,255,255,0.85)', 0.30 * flash);
        ctx.restore();
    }
});
