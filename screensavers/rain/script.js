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
/* Rain — ночной город за стеклом, залитым дождём.
 *
 * Прошлая версия — просто палочки на чёрном фоне. Здесь появилось
 * стекло и то, что за ним: кварталы с горящими окнами, фонари, мокрая
 * улица. Дождь идёт в двух слоях сразу — капли ползут по стеклу
 * (передний план, резкие) и струи летят в воздухе (дальний, размытые).
 *
 * Капля на стекле живёт по-настоящему: гравитация тянет её вниз, но
 * поверхностное натяжение и трение держат. Капля набирает массу,
 * срывается, оставляет за собой мокрый след. Мелкая капля висит почти
 * неподвижно и только дрожит — крупная сбегает быстро. Это и есть
 * «дождь по стеклу», а не анимация падающих точек.
 *
 * За стеклом — расфокусированный город: пятна окон вместо домов.
 * Так и видит глаз через мокрое стекло ночью.
 *
 * Слои: ночное небо → силуэты домов → окна и фонари → отражения в
 * лужах → струи в воздухе → капли на стекле → потёки → блик стекла →
 * виньетка.
 */
SS.start({
    title: 'Rain',

    init(s) {
        s.rnd = SS.rng(5150);
        s.noise = SS.makeNoise(8080);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const r = s.rnd;

        /* --- Кварталы: дальние ниже и бледнее (воздушная перспектива) --- */
        s.blocks = [];
        const layers = 3;
        for (let L = 0; L < layers; L++) {
            const p = L / (layers - 1);
            let x = -w * 0.05;
            while (x < w * 1.05) {
                const bw = w * (0.05 + r() * 0.09) * (0.7 + p * 0.6);
                const bh = h * (0.10 + r() * 0.26) * (0.55 + p * 0.75);
                const baseY = h * (0.60 + p * 0.06);
                s.blocks.push({
                    x: x,
                    w: bw,
                    h: bh,
                    baseY: baseY,
                    layer: L,
                    /* Окна: сетка с шагом в долях корпуса */
                    cols: 2 + Math.floor(r() * 3),
                    rows: 2 + Math.floor(r() * 5),
                    lit: 0.35 + r() * 0.5,
                    seed: r() * 1000,
                    hue: 32 + r() * 22
                });
                x += bw + w * (0.004 + r() * 0.014);
            }
        }

        /* --- Струи в воздухе: z даёт масштаб и скорость --- */
        s.streaks = [];
        for (let i = 0; i < 320; i++) {
            const z = Math.pow(r(), 1.8);
            s.streaks.push({
                x: r() * w * 1.15 - w * 0.1,
                y: r() * h * 1.1,
                z: z,
                len: h * (0.02 + z * 0.10),
                vy: h * (0.55 + z * 0.9),
                a: 0.06 + z * 0.24,
                wob: r() * SS.TAU
            });
        }

        /* --- Капли на стекле ---
         * Их около сотни: каждая рисуется телом с градиентом, бликом и
         * кромкой. Больше — уже не читается как стекло, а только ест
         * кадр. */
        s.drops = [];
        const dc = 78;
        for (let i = 0; i < dc; i++) s.drops.push(this.newDrop(s, true));

        /* --- Потёки: капли, которые уже прочертили дорожку --- */
        s.trails = [];
        for (let i = 0; i < 26; i++) {
            s.trails.push({
                x: r() * w,
                y: r() * h * 0.7,
                len: h * (0.08 + r() * 0.3),
                wd: 0.8 + r() * 2.2,
                a: 0.04 + r() * 0.10,
                life: 0.5 + r() * 0.5
            });
        }

        /* Точка схода для уличных фонарей — они стоят вдоль улицы.
         * Список храним здесь: по нему же считаются пятна блеска на
         * мокром асфальте под каждым фонарём. */
        s.streetY = h * 0.66;
        s.lamps = [
            { x: 0.16, scale: 1.0 },
            { x: 0.63, scale: 0.8 },
            { x: 0.92, scale: 0.55 }
        ];
    },

    newDrop(s, initial) {
        const r = s.rnd;
        /* Капля ближе к зрителю крупнее: r — радиус, m — её масса.
         * Масса ограничивает длину пути: крупная успевает сбежать,
         * мелкая едва трогается с места. */
        const radius = 1.4 + Math.pow(r(), 2.4) * 7.5;
        return {
            x: r() * s.w,
            y: initial ? r() * s.h : -r() * s.h * 0.1 - 6,
            r: radius,
            m: radius * radius,
            /* Пока капля висит, она только дышит — «held» */
            held: r() < 0.4,
            vy: 0,
            vx: 0,
            wob: r() * SS.TAU,
            wobSpeed: 0.7 + r() * 2.1,
            a: 0.30 + r() * 0.5,
            /* За каплей остаётся влажный след: он тает со временем */
            trace: 0
        };
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* --- Небо: тёмный синий, чуть теплее к горизонту от города --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#050810');
        sky.addColorStop(0.32, '#0a1120');
        sky.addColorStop(0.52, '#101b2e');
        /* К горизонту небо НЕ светлеет: раньше здесь был светлый стоп,
         * и в просвет между основанием домов и асфальтом пробивалась
         * ровная голубая лента через весь кадр. Ночью у самой земли
         * небо темнее всего. */
        sky.addColorStop(0.66, '#080e19');
        sky.addColorStop(1, '#05080f');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Зарево города у горизонта — свет от тысяч окон, рассеянный
         * в мокром воздухе.
         *
         * Одно широкое пятно на всю ширину давало ровную светящуюся
         * ленту через кадр. Зарево неровное: где-то плотнее квартал,
         * где-то пустырь. Поэтому несколько пятен разного размера. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const glows = [
            { x: 0.18, y: 0.00, r: 0.30, c: 'rgba(90,120,180,0.85)', a: 0.075 },
            { x: 0.44, y: -0.02, r: 0.26, c: 'rgba(80,110,170,0.85)', a: 0.055 },
            { x: 0.68, y: 0.01, r: 0.34, c: 'rgba(95,125,185,0.85)', a: 0.070 },
            { x: 0.92, y: -0.01, r: 0.24, c: 'rgba(85,115,175,0.85)', a: 0.050 },
            { x: 0.30, y: -0.05, r: 0.20, c: 'rgba(220,160,90,0.85)', a: 0.075 },
            { x: 0.78, y: -0.02, r: 0.17, c: 'rgba(230,170,100,0.85)', a: 0.060 }
        ];
        for (let i = 0; i < glows.length; i++) {
            const gl = glows[i];
            SS.glow(ctx, gl.x * w, s.streetY + gl.y * h, gl.r * w, gl.c, gl.a);
        }
        ctx.restore();

        this.drawBlocks(s, t);
        this.drawStreetLights(s, t);
        this.drawStreet(s, t);

        /* Мокрая улица: отражения фонарей вытянуты вертикально, потому
         * что вода на асфальте размазывает источник света в столбик */
        this.drawReflections(s, t);

        /* Мгла между городом и стеклом: воздух полон водяной пыли */
        this.drawHaze(s, t);

        this.drawStreaks(s, t, s.dt);
        this.drawTrails(s, t);
        this.updateDrops(s, t, s.dt);
        this.drawDrops(s, t);
        this.drawForeground(s, t);

        /* Блик на стекле: влага ловит свет и разбивает его в мягкую
         * полосу поперёк кадра */
        ctx.save();
        const sheen = ctx.createLinearGradient(w * 0.1, 0, w * 0.95, h);
        sheen.addColorStop(0, 'rgba(150,180,230,0)');
        sheen.addColorStop(0.42, 'rgba(150,180,230,0.035)');
        sheen.addColorStop(0.5, 'rgba(170,200,240,0.055)');
        sheen.addColorStop(0.58, 'rgba(150,180,230,0.02)');
        sheen.addColorStop(1, 'rgba(150,180,230,0)');
        ctx.fillStyle = sheen;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.82);
    },

    drawBlocks(s, t) {
        const { ctx, w, h } = s;
        for (let i = 0; i < s.blocks.length; i++) {
            const b = s.blocks[i];
            const p = b.layer / 2;

            /* Дома не чёрные: их подсвечивает город. Дальние — светлее
             * за счёт дымки, ближние — темнее */
            const top = 16 - p * 9;
            const g = ctx.createLinearGradient(0, b.baseY - b.h, 0, b.baseY);
            g.addColorStop(0, SS.hsl(214, 26 - p * 10, top + 7, 1));
            g.addColorStop(0.55, SS.hsl(216, 24 - p * 8, Math.max(5, top - 1), 1));
            g.addColorStop(1, SS.hsl(220, 22 - p * 8, Math.max(3, top - 9), 1));
            ctx.fillStyle = g;
            ctx.fillRect(b.x, b.baseY - b.h, b.w, b.h);

            /* Боковой объём: левый край корпуса в тени, правый ловит
             * зарево. Без этого фасад — плоская доска. */
            const side = ctx.createLinearGradient(b.x, 0, b.x + b.w, 0);
            side.addColorStop(0, 'rgba(0,0,0,0.30)');
            side.addColorStop(0.55, 'rgba(0,0,0,0)');
            side.addColorStop(1, 'rgba(140,170,220,0.06)');
            ctx.fillStyle = side;
            ctx.fillRect(b.x, b.baseY - b.h, b.w, b.h);

            /* Окна: не все горят, часть погасла. Сетка мелкая и с
             * перемычками — иначе корпус читается как детский конструктор.
             * Горящее окно не плоский квадрат: вокруг него ореол, потому
             * что свет проходит через мокрое стекло и пыль. */
            const cw = b.w / b.cols;
            const ch = b.h / b.rows;
            const ww = cw * 0.52;
            const wh = ch * 0.34;

            for (let cy = 0; cy < b.rows; cy++) {
                for (let cx = 0; cx < b.cols; cx++) {
                    const seed = b.seed + cx * 7.3 + cy * 13.1;
                    const on = (Math.sin(seed) * 0.5 + 0.5) < b.lit;
                    if (!on) continue;
                    const flick = 0.6 + 0.4 * Math.sin(t * 0.35 + seed * 1.7);
                    const a = (0.20 + flick * 0.55) * (0.78 - p * 0.34);
                    if (a < 0.02) continue;

                    const wx = b.x + cw * (cx + 0.24);
                    const wy = b.baseY - b.h + ch * (cy + 0.30);

                    ctx.fillStyle = SS.hsl(b.hue, 72, 58, a);
                    ctx.fillRect(wx, wy, ww, wh);

                    /* Ядро окна: ближе к центру ярче — свет не заливает
                     * проём ровно, он собирается в середине */
                    ctx.fillStyle = SS.hsl(b.hue + 8, 80, 78, a * 0.75);
                    ctx.fillRect(wx + ww * 0.2, wy + wh * 0.2, ww * 0.6, wh * 0.6);
                }
            }

            /* Верх здания: свечение от окон «протекает» над крышей —
             * тёплый ореол, а не рамка */
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, b.x + b.w * 0.5, b.baseY - b.h * 0.72,
                b.w * 0.85, SS.hsl(b.hue, 85, 60, 0.9), 0.06 * (1 - p * 0.5));
            ctx.restore();

            /* Кромка крыши: подсвечена заревом, отделяет дом от неба */
            ctx.fillStyle = 'rgba(150,180,225,0.10)';
            ctx.fillRect(b.x, b.baseY - b.h, b.w, 1);
        }
    },

    /* Уличные фонари: три вдоль улицы, дальние мельче. Свет тёплый,
     * контраст к холодному городу. */
    drawStreetLights(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        for (let i = 0; i < s.lamps.length; i++) {
            const lp = s.lamps[i];
            const lx = w * lp.x;
            const ly = s.streetY - h * 0.075 * lp.scale;
            const breath = 0.88 + 0.12 * Math.sin(t * 0.7 + i * 2.1);

            /* Столб */
            ctx.strokeStyle = 'rgba(6,10,16,0.9)';
            ctx.lineWidth = 2.2 * lp.scale;
            ctx.beginPath();
            ctx.moveTo(lx, s.streetY + h * 0.005);
            ctx.lineTo(lx, ly);
            ctx.stroke();

            /* Ореол: мокрая пыль вокруг фонаря светится сильнее */
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, lx, ly, Math.min(w, h) * 0.17 * lp.scale,
                'rgba(255,190,110,0.95)', 0.22 * breath);
            SS.glow(ctx, lx, ly, Math.min(w, h) * 0.05 * lp.scale,
                'rgba(255,236,200,1)', 0.55 * breath);

            /* Лампа */
            ctx.fillStyle = 'rgba(255,244,214,' + (0.85 * breath).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(lx, ly, 2.6 * lp.scale, 0, SS.TAU);
            ctx.fill();
            ctx.globalCompositeOperation = 'source-over';
        }
        ctx.restore();
    },

    /* Улица: мокрый асфальт. Светлая полоса у горизонта переходит в
     * почти чёрный передний план — так работает перспектива. */
    drawStreet(s, t) {
        const { ctx, w, h } = s;

        /* Улица НЕ начинается резкой горизонтальной линией: заливка
         * стартует выше тротуара и первые двадцать процентов градиента
         * прозрачны. Дождь размывает стык домов и асфальта — там не
         * видно границы, только полоса блеска. */
        const top = s.streetY - h * 0.09;
        const g = ctx.createLinearGradient(0, top, 0, h);
        g.addColorStop(0, 'rgba(16,24,37,0)');
        g.addColorStop(0.22, 'rgba(16,24,37,0.62)');
        g.addColorStop(0.36, 'rgba(10,16,24,0.95)');
        g.addColorStop(0.62, 'rgba(7,12,18,1)');
        g.addColorStop(1, 'rgba(3,6,10,1)');
        ctx.fillStyle = g;
        ctx.fillRect(0, top, w, h - top);

        /* Блеск на тротуаре: не полоса через весь кадр — она читалась
         * как светящаяся лента, а локальные пятна там, где фонари
         * ложатся на мокрый асфальт. Асфальт отражает источник, а не
         * горизонт целиком. */
        for (let i = 0; i < s.lamps.length; i++) {
            const lp = s.lamps[i];
            const lx = lp.x * w;
            const rad = w * 0.055 * (0.7 + lp.scale * 0.6);
            const rg = ctx.createRadialGradient(lx, s.streetY + h * 0.008, 0, lx, s.streetY + h * 0.008, rad);
            rg.addColorStop(0, 'rgba(150,180,225,0.16)');
            rg.addColorStop(0.5, 'rgba(130,162,212,0.07)');
            rg.addColorStop(1, 'rgba(120,150,200,0)');
            ctx.fillStyle = rg;
            ctx.beginPath();
            /* Не прямоугольник: у прямоугольной заливки видны прямые
             * верхний и нижний края, и они ложились полосой через
             * улицу. Круг с прозрачной кромкой — только пятно. */
            ctx.ellipse(lx, s.streetY + h * 0.010, rad, h * 0.022, 0, 0, SS.TAU);
            ctx.fill();
        }

        /* Пятна воды: неоднородная мокрота. Мягкие пятна, асфальт не
         * расчерчен на плитки. */
        ctx.save();
        for (let i = 0; i < 10; i++) {
            const nx = (i + 0.4) / 10 + Math.sin(i * 3.7) * 0.03;
            const py = s.streetY + (h - s.streetY) * (0.16 + (i % 4) * 0.20);
            const rad = w * (0.09 + (i % 3) * 0.06);
            const g2 = ctx.createRadialGradient(nx * w, py, 0, nx * w, py, rad);
            g2.addColorStop(0, 'rgba(110,150,205,' + (0.04 + (i % 3) * 0.015).toFixed(3) + ')');
            g2.addColorStop(1, 'rgba(110,150,205,0)');
            ctx.fillStyle = g2;
            ctx.fillRect(nx * w - rad, py - rad * 0.45, rad * 2, rad * 0.9);
        }
        ctx.restore();
    },

    /* Отражения: столбик света на мокром асфальте. Он не ровный, а
     * дробится рябью — поэтому рисуем цепочкой коротких штрихов. */
    drawReflections(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const src = [
            { x: 0.16, a: 0.62, hue: 34, sc: 1.0 },
            { x: 0.63, a: 0.42, hue: 36, sc: 0.82 },
            { x: 0.92, a: 0.28, hue: 32, sc: 0.6 },
            { x: 0.40, a: 0.20, hue: 202, sc: 0.7 },
            { x: 0.78, a: 0.16, hue: 196, sc: 0.65 }
        ];

        for (let i = 0; i < src.length; i++) {
            const r = src[i];
            const rx = w * r.x;
            const top = s.streetY + h * 0.004;
            /* Отражение не тянется до низа кадра: лужа локальна, а не
             * бесконечная дорожка. Столб гаснет на трети улицы. */
            const len = (h - top) * 0.42 * r.sc;
            const halfW = w * 0.030 * r.sc;

            /* Мокрый асфальт — вертикальное зеркало с размытием:
             * источник вытягивается в столб, сужающийся книзу */
            for (let layer = 0; layer < 3; layer++) {
                const k = layer / 2;
                const tw = halfW * (1 - k * 0.55);
                const ta = r.a * (0.09 + k * 0.13);
                const tg = ctx.createLinearGradient(0, top, 0, top + len);
                /* У верхней кромки столб не начинается сразу во всю
                 * яркость: иначе получается горизонтальный отрез на
                 * уровне тротуара через весь кадр. Отражение втекает
                 * из-под домов в первые проценты длины. */
                tg.addColorStop(0, SS.hsl(r.hue, 85, 70, 0));
                tg.addColorStop(0.10, SS.hsl(r.hue, 85, 70, ta * 0.75));
                tg.addColorStop(0.28, SS.hsl(r.hue, 82, 62, ta * 0.6));
                tg.addColorStop(1, SS.hsl(r.hue, 75, 50, 0));
                ctx.fillStyle = tg;
                ctx.beginPath();
                ctx.moveTo(rx - tw, top);
                ctx.lineTo(rx + tw, top);
                ctx.lineTo(rx + tw * 0.35, top + len);
                ctx.lineTo(rx - tw * 0.35, top + len);
                ctx.closePath();
                ctx.fill();
            }

            /* Рябь поперёк столба: вода не стоит, по ней бьёт дождь */
            for (let k = 0; k < 7; k++) {
                const p = k / 7;
                const yy = top + len * p;
                const jitter = Math.sin(t * 2.3 + k * 2.1 + i * 3.1) * halfW * 1.4 * p;
                const wd = halfW * (0.9 - p * 0.5);
                const a = r.a * (1 - p) * 0.20;
                if (a < 0.005) continue;
                ctx.fillStyle = SS.hsl(r.hue, 82, 72, a);
                ctx.beginPath();
                ctx.ellipse(rx + jitter, yy, wd, h * 0.0032, 0, 0, SS.TAU);
                ctx.fill();
            }
        }

        /* Круги от капель в лужах у фонарей: расходятся кольца, гаснут.
         * Это и есть «дождь по мокрому асфальту», а не статичный блик. */
        for (let i = 0; i < src.length; i++) {
            const r = src[i];
            const rx = w * r.x;
            const baseY = s.streetY + (h - s.streetY) * (0.16 + (i % 3) * 0.12);

            for (let k = 0; k < 3; k++) {
                /* Каждый круг стартует со своим сдвигом фазы */
                const ph = (t * 0.75 + k / 3 + i * 0.37) % 1;
                const rad = w * 0.040 * r.sc * ph;
                const a = (1 - ph) * (1 - ph) * r.a * 0.34;
                if (a < 0.006) continue;
                ctx.strokeStyle = SS.hsl(r.hue, 80, 74, a);
                ctx.lineWidth = 1.2;
                ctx.beginPath();
                ctx.ellipse(rx, baseY, rad, rad * 0.22, 0, 0, SS.TAU);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    /* Мгла между городом и стеклом: водяная пыль. Раньше это были четыре
     * широких пятна ровно на уровне улицы — они сливались в светящуюся
     * ленту через весь кадр. Пыль висит над городом неровно, поэтому
     * пятна мелкие, разнесены по высоте и слабые. */
    drawHaze(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 6; i++) {
            const x = w * ((i * 0.19 + t * 0.006) % 1.25 - 0.12);
            const y = s.streetY - h * (0.10 + (i % 3) * 0.085);
            SS.glow(ctx, x, y, w * 0.115, 'rgba(120,150,200,0.9)', 0.022);
        }
        ctx.restore();
    },

    drawStreaks(s, t, dt) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.lineCap = 'round';

        /* Струи: 320 отдельных градиентов в кадре — дорого. Группируем
         * по трём полосам альфы и толщины: на глаз разницы нет, а
         * создание градиента на каждую струю съедало половину бюджета. */
        const bands = [
            { lo: 0.00, hi: 0.10, alpha: 0.055, lw: 0.9 },
            { lo: 0.10, hi: 0.20, alpha: 0.15, lw: 1.6 },
            { lo: 0.20, hi: 1.00, alpha: 0.28, lw: 2.4 }
        ];

        for (let b = 0; b < bands.length; b++) {
            const band = bands[b];
            ctx.strokeStyle = 'rgba(190,214,248,' + band.alpha + ')';
            ctx.lineWidth = band.lw;
            ctx.beginPath();

            let any = false;
            for (let i = 0; i < s.streaks.length; i++) {
                const st = s.streaks[i];

                /* Движение обновляем в первом проходе, чтобы не делать
                 * это трижды на одну и ту же струю */
                if (b === 0) {
                    st.y += st.vy * dt;
                    st.x -= st.vy * 0.10 * dt;
                    if (st.y - st.len > h) {
                        st.y = -st.len;
                        st.x = s.rnd() * w * 1.2 - w * 0.1;
                    }
                }

                if (st.a < band.lo || st.a >= band.hi) continue;
                ctx.moveTo(st.x, st.y - st.len);
                ctx.lineTo(st.x, st.y);
                any = true;
            }
            if (any) ctx.stroke();
        }

        /* Верхушки самых ярких струй: короткая светлая точка, в которой
         * дождь заканчивается. Без неё штрихи висят в воздухе. */
        ctx.fillStyle = 'rgba(226,240,255,0.30)';
        ctx.beginPath();
        let any = false;
        for (let i = 0; i < s.streaks.length; i++) {
            const st = s.streaks[i];
            if (st.a < 0.18) continue;
            ctx.moveTo(st.x + 1.2, st.y);
            ctx.arc(st.x, st.y, 1.2, 0, SS.TAU);
            any = true;
        }
        if (any) ctx.fill();

        ctx.restore();
    },

    drawTrails(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 0; i < s.trails.length; i++) {
            const tr = s.trails[i];
            const a = tr.a * (0.6 + 0.4 * Math.sin(t * 0.4 + i));
            const g = ctx.createLinearGradient(tr.x, tr.y, tr.x, tr.y + tr.len);
            g.addColorStop(0, 'rgba(180,205,245,0)');
            g.addColorStop(0.5, 'rgba(180,205,245,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(180,205,245,0)');
            ctx.strokeStyle = g;
            ctx.lineWidth = tr.wd;
            ctx.beginPath();
            ctx.moveTo(tr.x, tr.y);
            ctx.lineTo(tr.x + Math.sin(t * 0.3 + i) * tr.wd, tr.y + tr.len);
            ctx.stroke();
        }
        ctx.restore();
    },

    /* Физика капли. Пока натяжение держит — капля дрожит на месте.
     * Как только масса превысила порог, она срывается и разгоняется,
     * пока трение о стекло не сравняет силы. */
    updateDrops(s, t, dt) {
        const { w, h } = s;
        for (let i = 0; i < s.drops.length; i++) {
            const d = s.drops[i];
            d.wob += d.wobSpeed * dt;

            if (d.held) {
                /* Висит: дрожит от капель, попадающих рядом */
                d.x += Math.sin(d.wob) * 1.4 * dt;
                if (d.m > 26 && s.rnd() < 0.004) d.held = false;
            } else {
                /* Сбегает: ускорение от силы тяжести минус вязкое
                 * сопротивление, пропорциональное скорости */
                d.vy += (d.m * 9.0 - d.vy * 5.2) * dt;
                d.y += d.vy * dt;
                /* Крупная капля идёт почти прямо, мелкую сносит */
                d.x += Math.sin(d.wob * 1.7) * 3.5 * dt / (1 + d.m * 0.05);

                /* Оставляет влажный след, который потом испаряется */
                if (d.vy > 30 && s.rnd() < 0.25) d.trace = Math.min(1, d.trace + dt * 2);
            }

            /* Ушла за нижний край — родилась заново сверху */
            if (d.y > h + 12 || d.x < -12 || d.x > w + 12) {
                s.drops[i] = this.newDrop(s, false);
            }
        }
    },

    /* Передний план: капли вплотную к объективу, полностью расфокусированные.
     * Они «сжимают» сцену — так снимает камера у самого мокрого окна.
     * Рисуем их аддитивно: у настоящей расфокусированной капли яркая
     * кромка и прозрачная середина, тёмных клякс на стекле не бывает. */
    drawForeground(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 9; i++) {
            /* Медленный дрейф вниз: капля ползёт по внешней стороне стекла */
            const ph = (t * 0.03 + i * 0.111) % 1;
            const x = (i * 0.113 + 0.05) * w + Math.sin(t * 0.4 + i) * w * 0.010;
            const y = h * (1.10 - ph * 1.20);
            const rad = Math.min(w, h) * (0.030 + (i % 3) * 0.014);
            const a = 0.030 + (i % 3) * 0.012;

            const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
            /* Профиль расфокуса: не кольцо, а плавное «пятно с тонким
             * светлым краем». Резкий стоп на 0.88 давал обруч, будто на
             * стекле наклеен кружок: между 0.55 и краем яркость должна
             * меняться без скачков. */
            g.addColorStop(0, 'rgba(150,185,235,' + (a * 0.40).toFixed(3) + ')');
            g.addColorStop(0.35, 'rgba(158,192,238,' + (a * 0.52).toFixed(3) + ')');
            g.addColorStop(0.62, 'rgba(172,204,244,' + (a * 0.70).toFixed(3) + ')');
            g.addColorStop(0.80, 'rgba(196,222,255,' + (a * 0.86).toFixed(3) + ')');
            g.addColorStop(0.92, 'rgba(198,224,255,' + (a * 0.48).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(180,212,250,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.ellipse(x, y, rad, rad * 1.15, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawDrops(s, t) {
        const { ctx } = s;

        /* Капля — самый дорогой объект кадра: тело с радиальным
         * градиентом, блик, кромка. Поэтому блик и кромку собираем в
         * общие пути по группам, а градиент тела оставляем только
         * крупным каплям — мелкая всё равно читается как точка света. */
        const cores = [];
        const rims = [];
        const smalls = [];

        for (let i = 0; i < s.drops.length; i++) {
            const d = s.drops[i];

            /* След: влажная дорожка позади капли, сужается книзу */
            if (d.trace > 0.02 && d.vy > 20) {
                const len = Math.min(d.vy * 0.55, 90);
                const g = ctx.createLinearGradient(d.x, d.y - len, d.x, d.y);
                g.addColorStop(0, 'rgba(170,200,240,0)');
                g.addColorStop(1, 'rgba(180,210,250,' + (d.a * 0.28 * d.trace).toFixed(3) + ')');
                ctx.strokeStyle = g;
                ctx.lineWidth = d.r * 1.1;
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(d.x, d.y - len);
                ctx.lineTo(d.x, d.y);
                ctx.stroke();
            }

            const r = d.r;
            /* Сбегающая капля вытянута по ходу движения */
            const squash = d.held ? 1 : 1 + Math.min(d.vy * 0.004, 0.7);

            if (r < 3.2) {
                /* Мелкая капля — просто светлая точка, без градиента */
                smalls.push(d.x, d.y, r, d.a);
            } else {
                /* Тело: линза. Свет сверху — верхняя кромка светлая,
                 * снизу капля собирает свет города в яркую точку. */
                const bodyG = ctx.createRadialGradient(
                    d.x - r * 0.35, d.y - r * 0.4, r * 0.12,
                    d.x, d.y, r
                );
                bodyG.addColorStop(0, 'rgba(235,246,255,' + Math.min(1, d.a * 1.5).toFixed(3) + ')');
                bodyG.addColorStop(0.45, 'rgba(150,185,235,' + (d.a * 0.7).toFixed(3) + ')');
                bodyG.addColorStop(0.85, 'rgba(60,90,140,' + (d.a * 0.55).toFixed(3) + ')');
                bodyG.addColorStop(1, 'rgba(30,50,80,' + (d.a * 0.4).toFixed(3) + ')');
                ctx.fillStyle = bodyG;
                ctx.beginPath();
                ctx.ellipse(d.x, d.y, r, r * squash, 0, 0, SS.TAU);
                ctx.fill();

                cores.push(d.x + r * 0.15, d.y + r * 0.35, Math.max(0.4, r * 0.22), d.a * 0.85);
                rims.push(d.x, d.y, r, r * squash, d.a * 0.45);
            }
        }

        /* Мелкие капли: точки одним путём */
        if (smalls.length) {
            ctx.fillStyle = 'rgba(196,218,252,0.42)';
            ctx.beginPath();
            for (let i = 0; i < smalls.length; i += 4) {
                const x = smalls[i];
                const y = smalls[i + 1];
                const rr = smalls[i + 2];
                ctx.moveTo(x + rr, y);
                ctx.arc(x, y, rr, 0, SS.TAU);
            }
            ctx.fill();
        }

        /* Нижняя точка капли: там она работает линзой и светит ярко */
        if (cores.length) {
            ctx.fillStyle = 'rgba(255,255,255,0.7)';
            ctx.beginPath();
            for (let i = 0; i < cores.length; i += 4) {
                const x = cores[i];
                const y = cores[i + 1];
                const rr = cores[i + 2];
                ctx.moveTo(x + rr, y);
                ctx.arc(x, y, rr, 0, SS.TAU);
            }
            ctx.fill();
        }

        /* Тёмное ребро по контуру — капля отделяется от фона */
        if (rims.length) {
            ctx.strokeStyle = 'rgba(10,18,30,0.32)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let i = 0; i < rims.length; i += 5) {
                const x = rims[i];
                const y = rims[i + 1];
                const rx = rims[i + 2];
                const ry = rims[i + 3];
                ctx.moveTo(x + rx, y);
                ctx.ellipse(x, y, rx, ry, 0, 0, SS.TAU);
            }
            ctx.stroke();
        }
    }
});
