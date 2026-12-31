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
/* Riverside — лодка идёт вдоль берега реки на рассвете.
 *
 * Сюжет: раннее утро, туман стоит над водой, кто-то гребёт вдоль
 * камышей. Камера едет рядом с лодкой на одной высоте, как будто
 * наблюдатель идёт по берегу.
 *
 * Отличие от прочих «бесконечных» сцен: главная масса кадра внизу —
 * не дорога и не вода, а высокая трава у самой камеры. Она размыта,
 * тёмная, движется быстрее всего и обрамляет кадр снизу. За счёт этого
 * река кажется находящейся в стороне, а не нарисованной на стене.
 *
 * Слои глубины: небо и солнце → дальний берег с лесом → туман →
 * вода с бликами → лодка → камыши среднего плана → трава у камеры.
 */

function rh(i, k) {
    const x = Math.sin(i * 43.17 + k * 113.53) * 18237.13;
    return x - Math.floor(x);
}

SS.start({
    title: 'Riverside',

    init(s) {
        s.rnd = SS.rng(0x21ae);
        s.speed = 46;            // медленнее города: река течёт неспешно
        s.grass = [];
        for (let i = 0; i < 34; i++) {
            s.grass.push({
                x: s.rnd(),
                h: 0.06 + s.rnd() * 0.10,
                bend: (s.rnd() - 0.5) * 30,
                w: 2 + s.rnd() * 3.5,
                ph: s.rnd() * SS.TAU
            });
        }
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.waterY = Math.round(h * 0.56);
        s.sc = h / 720;

        s.sky = s.ctx.createLinearGradient(0, 0, 0, s.waterY);
        s.sky.addColorStop(0, '#1d2a44');
        s.sky.addColorStop(0.35, '#4a5c7e');
        s.sky.addColorStop(0.68, '#b78f92');
        s.sky.addColorStop(1, '#eddcc0');

        /* Спрайт солнца: мягкий диск с сильным ореолом в тумане */
        if (!s.sun) {
            const size = 360;
            const c = document.createElement('canvas');
            c.width = size;
            c.height = size;
            const g = c.getContext('2d');
            const cx = size / 2;
            const halo = g.createRadialGradient(cx, cx, 4, cx, cx, size * 0.5);
            halo.addColorStop(0, 'rgba(255,248,225,0.92)');
            halo.addColorStop(0.10, 'rgba(255,228,185,0.60)');
            halo.addColorStop(0.30, 'rgba(255,200,160,0.20)');
            halo.addColorStop(1, 'rgba(255,190,150,0)');
            g.fillStyle = halo;
            g.fillRect(0, 0, size, size);
            s.sun = c;
        }
    },

    /* Дальний берег: сплошная масса леса с неровным верхом, поверх —
     * туман. Отдельные ёлки рисуются лишь иногда и только как выступы
     * на этой массе: ряд одинаковых треугольников читается как копья. */
    drawFarBank(ctx, s, t) {
        const { w, h } = s;
        const y0 = s.waterY;
        const par = 0.12;
        const off = (t * s.speed * par) % 400;
        const baseTop = y0 - h * 0.052;

        /* Масса леса: два прохода — тёмный и чуть светлее сверху */
        for (let pass = 0; pass < 2; pass++) {
            ctx.fillStyle = pass === 0 ? 'rgba(44,56,66,0.92)' : 'rgba(62,76,84,0.75)';
            ctx.beginPath();
            ctx.moveTo(-20, y0 + 4);
            ctx.lineTo(-20, baseTop);
            const step = 16;
            for (let x = -20 - (off % step); x < w + 40; x += step) {
                const i = Math.round((x + off) / step) + pass * 137;
                /* Неровный верх: сумма двух частот даёт и крупный рельеф,
                 * и мелкую зубчатость кроны. */
                const big = Math.sin(i * 0.07) * h * 0.012 + Math.sin(i * 0.021 + 2) * h * 0.016;
                const teeth = (rh(i, pass + 3) - 0.5) * h * 0.020;
                /* Изредка одна ёлка торчит выше остальных */
                const spike = rh(i, pass + 11) > 0.93 ? h * 0.020 : 0;
                const top = baseTop + big - teeth - spike + pass * h * 0.008;
                ctx.lineTo(x, top);
            }
            ctx.lineTo(w + 40, y0 + 4);
            ctx.closePath();
            ctx.fill();
        }

        /* Отдельные верхушки ёлок: редко, поверх массы */
        ctx.strokeStyle = 'rgba(40,52,60,0.9)';
        for (let i = 0; i < 14; i++) {
            const x = ((rh(i, 21) * w * 1.4 - t * s.speed * par) % (w * 1.4) + w * 1.4) % (w * 1.4) - w * 0.2;
            const th = h * (0.012 + rh(i, 22) * 0.022);
            const tw = 5 + rh(i, 23) * 6;
            ctx.fillStyle = 'rgba(46,58,66,0.92)';
            ctx.beginPath();
            ctx.moveTo(x - tw, baseTop + h * 0.014);
            ctx.lineTo(x, baseTop - th);
            ctx.lineTo(x + tw, baseTop + h * 0.014);
            ctx.closePath();
            ctx.fill();
        }

        /* Полоса тумана: горизонтальный градиент, растворяющийся вверх */
        const fog = ctx.createLinearGradient(0, y0 - h * 0.075, 0, y0 + h * 0.02);
        fog.addColorStop(0, 'rgba(228,222,210,0)');
        fog.addColorStop(0.55, 'rgba(228,222,210,0.40)');
        fog.addColorStop(1, 'rgba(236,230,218,0.16)');
        ctx.fillStyle = fog;
        ctx.fillRect(0, y0 - h * 0.075, w, h * 0.095);

        /* Второй, более плотный слой тумана прямо над водой */
        const fog2 = ctx.createLinearGradient(0, y0 - h * 0.018, 0, y0 + h * 0.010);
        fog2.addColorStop(0, 'rgba(240,236,226,0)');
        fog2.addColorStop(0.5, 'rgba(240,236,226,0.50)');
        fog2.addColorStop(1, 'rgba(240,236,226,0)');
        ctx.fillStyle = fog2;
        ctx.fillRect(0, y0 - h * 0.018, w, h * 0.028);
    },

    /* Вода: тёмная поверхность с длинными горизонтальными бликами */
    drawWater(ctx, s, t) {
        const { w, h } = s;
        const y = s.waterY;

        const wg = ctx.createLinearGradient(0, y, 0, h);
        wg.addColorStop(0, '#b9a894');
        wg.addColorStop(0.16, '#7d8288');
        wg.addColorStop(0.55, '#4a555f');
        wg.addColorStop(1, '#2c343d');
        ctx.fillStyle = wg;
        ctx.fillRect(0, y, w, h - y);

        /* Отражение солнца на воде: короткие пятна у горизонта */
        const sunX = w * 0.28;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 34; i++) {
            const u = i / 34;
            const yy = y + u * u * (h - y) * 0.55;
            const spread = (0.006 + u * 0.045) * w;
            const a = 0.20 * (1 - u * 0.88);
            const wig = Math.sin(t * 1.20 + i * 1.4) * spread * 0.5;
            const seg = spread * (0.5 + 0.5 * Math.sin(i * 2.1 + t * 0.6));
            const g = ctx.createLinearGradient(sunX + wig - seg, yy, sunX + wig + seg, yy);
            g.addColorStop(0, 'rgba(255,230,190,0)');
            g.addColorStop(0.5, 'rgba(255,235,200,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(255,230,190,0)');
            ctx.fillStyle = g;
            ctx.fillRect(sunX + wig - seg, yy, seg * 2, 1 + u * 2);
        }
        ctx.restore();

        /* Дорожки отражений от дальнего леса: тёмные вертикальные штрихи
         * под кромкой берега — признак, что вода настоящая. */
        ctx.save();
        ctx.strokeStyle = 'rgba(56,66,74,0.16)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i < 60; i++) {
            const x = ((rh(i, 31) * w * 1.3 - t * s.speed * 0.35) % (w * 1.3) + w * 1.3) % (w * 1.3);
            const len = (h - y) * (0.06 + rh(i, 32) * 0.22);
            ctx.moveTo(x, y + 1);
            ctx.lineTo(x + Math.sin(t * 0.8 + i) * 2, y + len);
        }
        ctx.stroke();
        ctx.restore();

        /* Полоса тумана над водой: медленно ползущие клочья. Без неё
         * вода стыкуется с берегом резкой линией. Клочья — широкие
         * сплюснутые овалы с радиальным градиентом, они не мигают. */
        ctx.save();
        for (let i = 0; i < 7; i++) {
            const u = rh(i, 91);
            const yy = s.waterY + h * 0.012 + u * h * 0.035;
            const drift = ((rh(i, 92) * w * 1.4 + t * (4 + u * 8)) % (w * 1.5)) - w * 0.25;
            const rw = w * (0.12 + rh(i, 93) * 0.22);
            const rh2 = h * (0.010 + rh(i, 94) * 0.016);
            const g = ctx.createRadialGradient(drift, yy, 0, drift, yy, rw);
            const a = 0.16 + rh(i, 95) * 0.12;
            g.addColorStop(0, 'rgba(238,236,230,' + a.toFixed(3) + ')');
            g.addColorStop(0.6, 'rgba(232,230,224,' + (a * 0.4).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(232,230,224,0)');
            ctx.fillStyle = g;
            ctx.save();
            ctx.translate(drift, yy);
            ctx.scale(1, rh2 / rw);
            ctx.beginPath();
            ctx.arc(0, 0, rw, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();

        /* Рябь: тонкие светлые линии по всей воде */
        ctx.save();
        ctx.strokeStyle = 'rgba(230,232,228,0.10)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < 44; i++) {
            const yy = y + 8 + rh(i, 41) * (h - y - 10);
            const depth = (yy - y) / (h - y);
            const len = 14 + rh(i, 42) * 80 * (0.4 + depth * 2);
            const xx = ((rh(i, 43) * w * 1.4 - t * s.speed * 0.5 * (0.3 + depth)) % (w * 1.4) + w * 1.4) % (w * 1.4) - w * 0.2;
            ctx.moveTo(xx, yy);
            ctx.lineTo(xx + len, yy);
        }
        ctx.stroke();
        ctx.restore();
    },

    /* Лодка: плоскодонка с гребцом. Качается на волне. */
    drawBoat(ctx, s, t) {
        const sc = s.sc;
        const bx = s.w * 0.46;
        const by = s.waterY + (s.h - s.waterY) * 0.30;
        const bob = Math.sin(t * 1.6) * 2.4 * sc;
        const tilt = Math.sin(t * 1.6 + 0.6) * 0.018;

        ctx.save();
        ctx.translate(bx, by + bob);
        ctx.rotate(tilt);

        const L = 96 * sc;   // половина длины
        const H = 16 * sc;   // высота борта

        /* Отражение лодки в воде: тёмное пятно под корпусом */
        ctx.fillStyle = 'rgba(28,34,40,0.30)';
        ctx.beginPath();
        ctx.ellipse(0, H * 1.5, L * 0.95, H * 0.55, 0, 0, SS.TAU);
        ctx.fill();

        /* Корпус: трапеция с приподнятыми носом и кормой */
        ctx.beginPath();
        ctx.moveTo(-L, -H * 0.15);
        ctx.quadraticCurveTo(-L * 0.9, -H, -L * 0.35, -H);
        ctx.lineTo(L * 0.45, -H);
        ctx.quadraticCurveTo(L * 0.95, -H * 0.9, L, -H * 0.2);
        ctx.lineTo(L * 0.86, H * 0.35);
        ctx.lineTo(-L * 0.88, H * 0.35);
        ctx.closePath();
        ctx.fillStyle = '#4a3a2e';
        ctx.fill();

        /* Внутренний борт светлее — виден планширь */
        ctx.beginPath();
        ctx.moveTo(-L * 0.92, -H * 0.62);
        ctx.lineTo(L * 0.92, -H * 0.62);
        ctx.lineTo(L * 0.84, -H * 0.30);
        ctx.lineTo(-L * 0.86, -H * 0.30);
        ctx.closePath();
        ctx.fillStyle = '#6b5443';
        ctx.fill();

        /* Вода внутри лодки: тёмная полоса */
        ctx.fillStyle = 'rgba(40,52,58,0.55)';
        ctx.fillRect(-L * 0.80, -H * 0.32, L * 1.6, H * 0.16);

        /* Скамья */
        ctx.fillStyle = '#7a6050';
        ctx.fillRect(-L * 0.30, -H * 0.52, L * 0.5, H * 0.16);

        /* --- гребец: силуэт в профиль, наклоняется на каждом гребке --- */
        const stroke = Math.sin(t * 1.9);
        const lean = stroke * 0.14;
        const gx = -L * 0.05;
        const gy = -H * 0.75;

        ctx.save();
        ctx.translate(gx, gy);
        ctx.rotate(-0.18 + lean);

        /* Корпус */
        ctx.fillStyle = '#3a4450';
        ctx.beginPath();
        ctx.moveTo(-9 * sc, 6 * sc);
        ctx.quadraticCurveTo(-11 * sc, -8 * sc, -4 * sc, -13 * sc);
        ctx.quadraticCurveTo(4 * sc, -15 * sc, 7 * sc, -7 * sc);
        ctx.quadraticCurveTo(9 * sc, 2 * sc, 5 * sc, 7 * sc);
        ctx.closePath();
        ctx.fill();

        /* Голова в шляпе — важная деталь: без шляпы силуэт читается
         * как мешок. */
        ctx.fillStyle = '#c9a888';
        ctx.beginPath();
        ctx.arc(1 * sc, -19 * sc, 6.4 * sc, 0, SS.TAU);
        ctx.fill();
        ctx.fillStyle = '#2e343e';
        ctx.beginPath();
        ctx.ellipse(0 * sc, -22 * sc, 10 * sc, 2.6 * sc, 0, 0, SS.TAU);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(0.5 * sc, -25 * sc, 6 * sc, 3.6 * sc, 0, 0, SS.TAU);
        ctx.fill();

        /* Весло: от плеча через лопасть в воду */
        const oarAng = -0.55 + lean * 2.2;
        ctx.save();
        ctx.translate(2 * sc, -8 * sc);
        ctx.rotate(oarAng);
        ctx.strokeStyle = '#8a6a4e';
        ctx.lineWidth = 3.4 * sc;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-20 * sc, 0);
        ctx.lineTo(62 * sc, 0);
        ctx.stroke();
        /* Лопасть */
        ctx.fillStyle = '#8a6a4e';
        ctx.beginPath();
        ctx.ellipse(62 * sc, 0, 9 * sc, 4 * sc, 0, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        /* Рука к веслу */
        ctx.strokeStyle = '#3a4450';
        ctx.lineWidth = 4.2 * sc;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(4 * sc, -8 * sc);
        ctx.lineTo(16 * sc, -3 * sc);
        ctx.stroke();

        ctx.restore();
        ctx.restore();
    },

    /* Камыши среднего плана: растут из воды, качаются. Камыш растёт
     * куртинами, а не по одному стеблю — иначе выглядит как забытые
     * в воде палки. */
    drawReeds(ctx, s, t) {
        const { w, h } = s;
        const y = s.waterY + (h - s.waterY) * 0.46;
        const sp = 210;
        const off = (t * s.speed * 1.5) % sp;
        const count = Math.ceil(w / sp) + 2;

        for (let n = -1; n < count; n++) {
            const i = Math.floor((t * s.speed * 1.5) / sp) + n;
            const cx = n * sp - off;
            if (rh(i, 51) < 0.30) continue;

            /* Куртина: 5-9 стеблей вразброс вокруг центра, разной высоты */
            const stems = 5 + ((rh(i, 55) * 5) | 0);
            const hh = h * (0.045 + rh(i, 52) * 0.075);
            const sway0 = Math.sin(t * 0.9 + i * 0.7) * 4 * s.sc;

            ctx.strokeStyle = 'rgba(58,66,46,0.95)';
            ctx.lineCap = 'round';
            ctx.beginPath();
            for (let k = 0; k < stems; k++) {
                const a = rh(i * 7 + k, 56);
                const bx = cx + (a - 0.5) * 46 * s.sc;
                const bh = hh * (0.55 + rh(i * 7 + k, 57) * 0.75);
                const sw = sway0 * (0.4 + rh(i * 7 + k, 58) * 1.1) + (a - 0.5) * 6;
                ctx.moveTo(bx, y);
                ctx.quadraticCurveTo(bx + sw * 0.5, y - bh * 0.6, bx + sw, y - bh);
            }
            ctx.stroke();

            /* Метёлки — вторым проходом, чтобы лежали поверх стеблей.
             * Толщина линии у каждого стебля своя, поэтому разбиваем
             * на два прохода: сначала все тонкие, потом наконечники. */
            for (let k = 0; k < stems; k++) {
                const a = rh(i * 7 + k, 56);
                const bx = cx + (a - 0.5) * 46 * s.sc;
                const bh = hh * (0.55 + rh(i * 7 + k, 57) * 0.75);
                const sw = sway0 * (0.4 + rh(i * 7 + k, 58) * 1.1) + (a - 0.5) * 6;
                ctx.fillStyle = 'rgba(52,50,38,0.95)';
                ctx.beginPath();
                ctx.ellipse(bx + sw, y - bh, 1.5 * s.sc, 3.2 * s.sc, sw * 0.008, 0, SS.TAU);
                ctx.fill();
            }

            /* Отражение куртины на воде: короткие тёмные штрихи вниз */
            ctx.strokeStyle = 'rgba(48,58,50,0.20)';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            for (let k = 0; k < stems; k++) {
                const a = rh(i * 7 + k, 56);
                const bx = cx + (a - 0.5) * 46 * s.sc;
                ctx.moveTo(bx, y + 2);
                ctx.lineTo(bx + (a - 0.5) * 3, y + 10 + rh(i * 7 + k, 59) * 22);
            }
            ctx.stroke();
        }
    },

    /* Трава у самой камеры: тёмная, размытая, крупная. Обрамляет низ.
     * Под травой обязана быть земля: без полосы берега стебли торчат
     * прямо из воды и читаются как сваи. */
    drawForegroundGrass(ctx, s, t) {
        const { w, h } = s;
        const bankY = h * 0.885;

        /* Земля: тёмная полоса берега с неровной верхней кромкой */
        const g = ctx.createLinearGradient(0, bankY - h * 0.02, 0, h);
        g.addColorStop(0, 'rgba(26,32,24,0)');
        g.addColorStop(0.18, 'rgba(24,30,22,0.92)');
        g.addColorStop(1, 'rgba(10,14,11,1)');
        ctx.fillStyle = g;
        ctx.fillRect(0, bankY - h * 0.02, w, h - bankY + h * 0.02);

        /* Кромка земли: тёмные кочки, чтобы линия не была линейкой.
         * Верхняя граница берега гуляет по высоте и растёт кучеряво. */
        ctx.fillStyle = 'rgba(20,26,20,0.95)';
        const bsp = 130;
        const boff = (t * s.speed * 2.6) % bsp;
        ctx.beginPath();
        ctx.moveTo(-bsp, h);
        ctx.lineTo(-bsp, bankY + h * 0.03);
        for (let x = -bsp + boff; x < w + bsp; x += bsp) {
            const i = Math.round((x - boff) / bsp);
            const mid = bankY - h * 0.008 - rh(i, 71) * h * 0.020;
            const end = bankY + h * 0.030 - rh(i + 1, 71) * h * 0.010;
            ctx.quadraticCurveTo(x + bsp * 0.30, mid - h * 0.006, x + bsp * 0.55, mid);
            ctx.quadraticCurveTo(x + bsp * 0.80, mid + h * 0.006, x + bsp, end);
        }
        ctx.lineTo(w + bsp, h);
        ctx.closePath();
        ctx.fill();

        const off = (t * s.speed * 3.1) % (w + 420);
        for (let i = 0; i < s.grass.length; i++) {
            const gr = s.grass[i];
            const x = ((gr.x * (w + 420) - off) % (w + 420) + w + 420) % (w + 420) - 210;
            const baseY = bankY + h * 0.035;
            const gh = h * gr.h * 1.45;
            const sway = Math.sin(t * 1.4 + gr.ph) * 10 + Math.sin(t * 0.6 + gr.ph) * 5;

            /* Пучок: стебли стоят неровно, каждый со своим наклоном,
             * высотой и толщиной. Симметричный веер читается как метла —
             * именно поэтому все параметры берутся из хеша. */
            ctx.save();
            ctx.translate(x, baseY);
            const n = 7 + ((rh(i, 81) * 4) | 0);
            for (let k = 0; k < n; k++) {
                const a = rh(i * 13 + k, 82);
                const spread = (a - 0.5) * 1.9;
                const tall = gh * (0.55 + rh(i * 13 + k, 83) * 0.65);
                const bend = gr.bend * (0.3 + a * 1.1) + sway * (0.5 + a * 0.8);
                const wt = Math.max(1.2, gr.w * s.sc * (0.30 + rh(i * 13 + k, 84) * 0.34));
                const rootX = spread * 11 * s.sc;

                ctx.strokeStyle = 'rgba(18,25,19,0.96)';
                ctx.lineWidth = wt;
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(rootX, 8);
                ctx.quadraticCurveTo(
                    rootX + spread * 16 * s.sc + bend * 0.30,
                    -tall * 0.52,
                    rootX + spread * 34 * s.sc + bend,
                    -tall
                );
                ctx.stroke();
            }
            ctx.restore();
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
            this.layout(s);
        }

        /* Небо */
        ctx.fillStyle = s.sky;
        ctx.fillRect(0, 0, w, s.waterY + 2);

        /* Солнце сквозь туман: стоит почти на месте, слегка дышит */
        const sunX = w * 0.28;
        const sunY = s.waterY - h * 0.055 + Math.sin(t * 0.07) * 2;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(s.sun, sunX - 180 * s.sc, sunY - 180 * s.sc, 360 * s.sc, 360 * s.sc);
        ctx.restore();

        /* Птицы: два-три силуэта, летят медленно в сторону */
        ctx.strokeStyle = 'rgba(60,66,74,0.55)';
        ctx.lineWidth = 1.4;
        for (let i = 0; i < 4; i++) {
            const bx = ((t * 16 + i * 210) % (w + 240)) - 120;
            const by = h * (0.12 + i * 0.035) + Math.sin(t * 0.9 + i) * 3;
            const flap = Math.sin(t * 5.5 + i * 1.7) * 3;
            ctx.beginPath();
            ctx.moveTo(bx - 7, by);
            ctx.quadraticCurveTo(bx - 3, by - 4 - flap, bx, by);
            ctx.quadraticCurveTo(bx + 3, by - 4 - flap, bx + 7, by);
            ctx.stroke();
        }

        this.drawFarBank(ctx, s, t);
        this.drawWater(ctx, s, t);
        this.drawBoat(ctx, s, t);
        this.drawReeds(ctx, s, t);
        this.drawForegroundGrass(ctx, s, t);

        SS.vignette(ctx, w, h, 0.90);
    }
});
