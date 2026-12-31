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
/* Sand — песочные часы, которые действительно идут.
 *
 * Физика здесь одна, и на ней держится вся сцена: если под песчинкой
 * пусто — она падает; если занято — пробует скользнуть по диагонали;
 * иначе лежит. Из этого правила сами собой получаются осыпающиеся
 * склоны, угол естественного откоса и ровная поверхность горки.
 *
 * Чтобы песок не утёк из сосуда, поле размечается маской: клетка
 * внутри стекла или нет. Песчинка не может шагнуть в клетку вне
 * маски — это и есть стекло.
 *
 * Форма колбы считается по профилю: у горловины узко, к дну плавно
 * расширяется по дуге окружности. Дуга даёт пузырь, степенная
 * функция давала конус.
 *
 * Слои: тёмная комната → ореол лампы → стекло с тенями и бликами →
 * песок верхней колбы → струя в горловине → горка внизу → пыль → виньетка.
 */
SS.start({
    title: 'Sand',

    init(s) {
        s.random = SS.rng(1973);
        this.setup(s);
    },

    /** Геометрия часов, маска и поле песка. Пересобирается при resize. */
    setup(s) {
        const { w, h } = s;

        /* Ячейка 4 px: мелко, но не микроскопически. На 1280×720 это
         * около 320×180 клеток — физика уже ощутима глазом. */
        s.cell = 4;
        s.ox = 0;
        s.oy = 0;
        s.cols = Math.ceil(w / s.cell);
        s.rows = Math.ceil(h / s.cell);
        s._w = w;
        s._h = h;

        const n = s.cols * s.rows;
        s.grid = new Uint8Array(n);
        s.tone = new Uint8Array(n);
        s.mask = new Uint8Array(n);

        /* --- Геометрия часов --- */
        s.cx = w * 0.5;
        s.topY = h * 0.085;
        s.neckY = h * 0.500;
        s.botY = h * 0.915;
        s.wideW = Math.min(w * 0.42, h * 0.52);
        /* Горловина шириной 2.5 клетки — это примерно 10 px. Уже песок
         * застревает пробкой, шире струя превращается в толстый канат
         * и перестаёт читаться как песок. */
        s.neckW = s.cell * 2.5;

        s.halfW = (y) => {
            if (y <= s.topY || y >= s.botY) return s.neckW * 0.5;
            /* t — удалённость от горловины: 0 в горловине, 1 у дна.
             * Раньше t считалась от дна, профиль переворачивался,
             * и получалось яйцо вместо песочных часов. */
            const t = y < s.neckY
                ? (s.neckY - y) / (s.neckY - s.topY)
                : (y - s.neckY) / (s.botY - s.neckY);
            /* Нижняя колба уже верхней: так горка внизу собирается
             * в читаемый конус, а не размазывается тонким слоем
             * по широкому плоскому дну. */
            const wide = y < s.neckY ? s.wideW : s.wideW * 0.66;
            const u = Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
            return s.neckW * 0.5 + (wide * 0.5 - s.neckW * 0.5) * u;
        };

        /* Маска: всё, что внутри стекла. Отступ у горловины не даём —
         * иначе к полуширине добавлялась клетка, и горловина на экране
         * становилась вдвое шире профиля: вместо струи выходил канат. */
        for (let y = 0; y < s.rows; y++) {
            const py = (y + 0.5) * s.cell;
            if (py < s.topY - s.cell || py > s.botY + s.cell) continue;
            const hw = s.halfW(py) - s.cell * 0.5;
            const x0 = Math.max(0, Math.floor((s.cx - hw) / s.cell));
            const x1 = Math.min(s.cols - 1, Math.ceil((s.cx + hw) / s.cell));
            for (let x = x0; x <= x1; x++) s.mask[y * s.cols + x] = 1;
        }

        /* Настоящая горловина уже профиля: в маске она ограничена
         * парой клеток, поэтому песок протекает тонкой струёй, а не
         * сплошным столбом. */
        const neckRow0 = Math.floor((s.neckY - s.cell * 2) / s.cell);
        const neckRow1 = Math.floor((s.neckY + s.cell * 2) / s.cell);
        const cxCell0 = Math.round(s.cx / s.cell);
        for (let y = neckRow0; y <= neckRow1; y++) {
            if (y < 0 || y >= s.rows) continue;
            for (let x = 0; x < s.cols; x++) {
                if (Math.abs(x - cxCell0) > 1) s.mask[y * s.cols + x] = 0;
            }
        }

        this.fill(s);

        /* Пыль в воздухе у лампы */
        s.dust = [];
        for (let i = 0; i < 70; i++) {
            s.dust.push({
                x: s.random(),
                y: s.random(),
                size: 0.5 + s.random() * 1.7,
                rise: 0.004 + s.random() * 0.011,
                phase: s.random() * SS.TAU
            });
        }

        s.flip = 0;
        s.phase = 'run';
        s.phaseTime = 0;
        s.acc = 0;
    },

    /** Засыпка: верхняя колба полна примерно на две трети, внизу
     *  уже есть небольшая горка — часы уже идут. */
    fill(s) {
        const r = s.random;
        const level = s.topY + (s.neckY - s.topY) * 0.26;

        for (let y = 0; y < s.rows; y++) {
            const py = (y + 0.5) * s.cell;
            if (py < level) continue;
            if (py > s.neckY) break;
            for (let x = 0; x < s.cols; x++) {
                const idx = y * s.cols + x;
                if (!s.mask[idx]) continue;
                s.grid[idx] = 1;
                s.tone[idx] = 1 + ((r() * 3) | 0);
            }
        }

        /* Начальная горка внизу: настоящие часы не начинают с пустого
         * дна. Конус с углом откоса собирается сам, но за минуту —
         * а сцена должна читаться сразу, поэтому сажаем его заранее. */
        const coneH = (s.botY - s.neckY) * 0.30;
        const coneBase = s.botY;
        for (let y = 0; y < s.rows; y++) {
            const py = (y + 0.5) * s.cell;
            const depth = coneBase - py;
            if (depth < 0 || depth > coneH) continue;
            /* Полуширина конуса растёт линейно: угол откоса ~35° */
            const hw = depth * 1.05 + s.cell;
            const x0 = Math.max(0, Math.floor((s.cx - hw) / s.cell));
            const x1 = Math.min(s.cols - 1, Math.ceil((s.cx + hw) / s.cell));
            for (let x = x0; x <= x1; x++) {
                const idx = y * s.cols + x;
                if (!s.mask[idx]) continue;
                s.grid[idx] = 1;
                s.tone[idx] = 1 + ((r() * 3) | 0);
            }
        }
    },

    /**
     * Один шаг физики. Проходим снизу вверх: песчинка, ушедшая вниз,
     * не должна обработаться повторно в этом же шаге.
     */
    step(s, parity) {
        const { cols, rows, grid, tone, mask } = s;

        for (let y = rows - 2; y >= 0; y--) {
            /* Направление обхода чередуем по строкам, иначе куча
             * всегда сваливается в одну сторону */
            const ltr = ((y + parity) & 1) === 0;

            for (let k = 0; k < cols; k++) {
                const x = ltr ? k : cols - 1 - k;
                const idx = y * cols + x;
                if (!grid[idx]) continue;

                const below = idx + cols;

                /* 1. Падение вниз */
                if (mask[below] && !grid[below]) {
                    grid[below] = 1;
                    tone[below] = tone[idx];
                    grid[idx] = 0;
                    continue;
                }

                /* 2. Скольжение по диагонали. Порядок случайный, иначе
                 * склон всегда получается с одной стороны. */
                const first = Math.random() < 0.5 ? -1 : 1;
                let moved = false;
                for (let d = 0; d < 2; d++) {
                    const dir = d === 0 ? first : -first;
                    const nx = x + dir;
                    if (nx < 0 || nx >= cols) continue;
                    const diag = below + dir;
                    if (!mask[diag] || grid[diag]) continue;

                    /* Скользит, только если рядом стенка кучи.
                     * На открытом краю песчинка не «летит» наискось —
                     * потому и получается угол естественного откоса. */
                    const side = idx + dir;
                    if (!grid[side] && !grid[below]) continue;

                    grid[diag] = 1;
                    tone[diag] = tone[idx];
                    grid[idx] = 0;
                    moved = true;
                    break;
                }
                if (moved) continue;
            }
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        if (w !== s._w || h !== s._h) this.setup(s);

        /* --- Фон: тёмная комната, свет сходится к часам --- */
        const bg = ctx.createRadialGradient(
            w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.80
        );
        bg.addColorStop(0, '#241a14');
        bg.addColorStop(0.40, '#140f0c');
        bg.addColorStop(1, '#050403');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Тёплый ореол за часами: они стоят на столе у лампы */
        ctx.save();
        SS.glow(ctx, w * 0.5, h * 0.5, Math.min(w, h) * 0.74,
            'rgba(255,170,80,0.9)', 0.12);
        SS.glow(ctx, w * 0.5, h * 0.5, Math.min(w, h) * 0.26,
            'rgba(255,205,140,0.9)', 0.10);
        ctx.restore();

        /* --- Фаза переворота --- */
        if (s.phase === 'run') {
            s.phaseTime += dt;
            /* Проверяем, не опустела ли верхняя колба. Раз в полсекунды:
             * полный подсчёт поля каждый кадр — лишняя работа. */
            s.checkAcc = (s.checkAcc || 0) + dt;
            if (s.checkAcc > 0.5) {
                s.checkAcc = 0;
                if (this.topEmpty(s)) {
                    s.phase = 'flip';
                    s.phaseTime = 0;
                }
            }
        } else if (s.phase === 'flip') {
            /* 1.4 секунды на поворот. Угол идёт по гладкой кривой,
             * поэтому нет рывка в начале и в конце. */
            const p = SS.clamp(s.phaseTime / 1.4, 0, 1);
            s.flip = SS.smoothstep(p) * Math.PI;
            if (p >= 1) {
                s.flip = 0;
                s.grid.fill(0);
                s.tone.fill(0);
                this.fill(s);
                s.phase = 'run';
                s.phaseTime = 0;
                s.acc = 0;
            }
        }

        /* --- Физика --- */
        if (s.phase === 'run') {
            s.acc += dt;
            /* Шаг физики примерно 11 раз в секунду: двадцать шагов
             * в секунду опорожняли колбу за три секунды, а песочные
             * часы должны идти медленно и завораживать. */
            const stepTime = 1 / 26;
            let guard = 0;
            while (s.acc >= stepTime && guard < 2) {
                this.step(s, guard);
                s.acc -= stepTime;
                guard++;
            }
        }

        /* --- Часы целиком под наклоном во время переворота --- */
        ctx.save();
        if (s.flip > 0.001) {
            ctx.translate(w * 0.5, h * 0.5);
            ctx.rotate(s.flip);
            ctx.translate(-w * 0.5, -h * 0.5);
        }

        this.drawGlass(s, t);
        this.drawSand(s, t);
        this.drawStream(s, t);
        this.drawShine(s, t);
        ctx.restore();

        this.drawDust(s, t);

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Верхняя колба пуста? Достаточно найти десяток песчинок выше
     *  горловины, чтобы ответить «нет». */
    topEmpty(s) {
        const neckRow = Math.floor(s.neckY / s.cell);
        let count = 0;
        for (let y = 0; y < neckRow; y++) {
            const off = y * s.cols;
            for (let x = 0; x < s.cols; x++) {
                if (s.grid[off + x]) {
                    count++;
                    if (count > 12) return false;
                }
            }
        }
        return true;
    },

    /** Стекло: две колбы одним контуром, стойки сверху и снизу. */
    drawGlass(s, t) {
        const { ctx } = s;
        const cell = s.cell;

        /* Контур по профилю: левая половина снизу вверх, правая
         * сверху вниз. Один путь на всю форму. */
        const left = [];
        const right = [];
        const steps = 72;
        for (let i = 0; i <= steps; i++) {
            const y = s.topY + (i / steps) * (s.botY - s.topY);
            const hw = s.halfW(y);
            left.push({ x: s.cx - hw, y: y });
            right.push({ x: s.cx + hw, y: y });
        }

        const trace = () => {
            ctx.beginPath();
            ctx.moveTo(left[0].x, left[0].y);
            for (let i = 1; i < left.length; i++) ctx.lineTo(left[i].x, left[i].y);
            for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
            ctx.closePath();
        };

        /* Задняя стенка: едва заметная заливка. Без неё песок
         * висит в воздухе, а не лежит в сосуде. */
        trace();
        const inner = ctx.createLinearGradient(s.cx - s.wideW * 0.5, 0, s.cx + s.wideW * 0.5, 0);
        inner.addColorStop(0, 'rgba(255,225,180,0.07)');
        inner.addColorStop(0.35, 'rgba(200,225,240,0.022)');
        inner.addColorStop(0.75, 'rgba(200,225,240,0.012)');
        inner.addColorStop(1, 'rgba(255,225,180,0.055)');
        ctx.fillStyle = inner;
        ctx.fill();

        /* Контур: главная обводка стекла */
        ctx.strokeStyle = 'rgba(222,238,242,0.34)';
        ctx.lineWidth = Math.max(1.2, cell * 0.42);
        trace();
        ctx.stroke();

        /* Вторая, тонкая и светлая — грань стекла */
        ctx.strokeStyle = 'rgba(255,255,252,0.18)';
        ctx.lineWidth = Math.max(0.7, cell * 0.18);
        trace();
        ctx.stroke();

        /* Деревянные стойки: часы стоят, а не летают */
        const capW = s.wideW * 1.30;
        const capH = Math.max(9, s.h * 0.016);
        for (let i = 0; i < 2; i++) {
            const cy = i === 0 ? s.topY : s.botY;
            const grad = ctx.createLinearGradient(0, cy - capH, 0, cy + capH);
            grad.addColorStop(0, SS.hsl(28, 44, 24, 0.96));
            grad.addColorStop(0.5, SS.hsl(31, 50, 15, 0.96));
            grad.addColorStop(1, SS.hsl(24, 42, 8, 0.96));
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.roundRect(s.cx - capW * 0.5, cy - capH * 0.5, capW, capH, capH * 0.40);
            ctx.fill();
            ctx.strokeStyle = 'rgba(255,205,145,0.20)';
            ctx.lineWidth = Math.max(0.8, cell * 0.22);
            ctx.stroke();
        }
    },

    /** Песок. Три тона — три заливки, а не тысяча мелких. */
    drawSand(s, t) {
        const { ctx } = s;
        const cell = s.cell;
        const px = cell - 0.5;

        const tones = [
            { hue: 40, sat: 66, light: 80 },
            { hue: 33, sat: 70, light: 66 },
            { hue: 25, sat: 66, light: 50 }
        ];

        /* Градиент по вертикали общий: верх песка под стеклом в тени,
         * нижняя горка у лампы светлее. Один градиент на все тона —
         * дешевле, чем свой на каждую ячейку. */
        for (let tn = 0; tn < 3; tn++) {
            const tc = tones[tn];
            ctx.beginPath();
            let any = false;
            for (let y = 0; y < s.rows; y++) {
                const rowOff = y * s.cols;
                const py = y * cell;
                for (let x = 0; x < s.cols; x++) {
                    const idx = rowOff + x;
                    if (!s.grid[idx] || s.tone[idx] !== tn + 1) continue;
                    ctx.rect(x * cell, py, px, px);
                    any = true;
                }
            }
            if (!any) continue;
            const g = ctx.createLinearGradient(0, s.topY, 0, s.botY);
            g.addColorStop(0, SS.hsl(tc.hue + 6, tc.sat - 14, tc.light - 34, 0.97));
            g.addColorStop(0.42, SS.hsl(tc.hue + 2, tc.sat - 6, tc.light - 16, 0.97));
            g.addColorStop(0.72, SS.hsl(tc.hue, tc.sat, tc.light - 4, 0.97));
            g.addColorStop(1, SS.hsl(tc.hue - 3, tc.sat, tc.light + 4, 0.97));
            ctx.fillStyle = g;
            ctx.fill();
        }

        /* Свечение на верхушке нижней горки */
        const peak = this.pilePeak(s);
        if (peak > 0) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = 'rgba(255,198,124,0.14)';
            ctx.beginPath();
            ctx.ellipse(s.cx, peak, s.halfW(peak) * 0.95, cell * 3.6, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
    },

    /** Высота верхушки нижней горки — для струи и свечения. */
    pilePeak(s) {
        const cxCell = Math.round(s.cx / s.cell);
        const startRow = Math.floor(s.neckY / s.cell);
        for (let y = startRow; y < s.rows; y++) {
            for (let dx = -2; dx <= 2; dx++) {
                const x = cxCell + dx;
                if (x < 0 || x >= s.cols) continue;
                if (s.grid[y * s.cols + x]) return y * s.cell;
            }
        }
        return 0;
    },

    /** Струя: тонкая светлая нить от горловины до горки. */
    drawStream(s, t) {
        const ctx = s.ctx;
        if (s.phase !== 'run') return;

        const peak = this.pilePeak(s);
        const bottom = peak > 0 ? peak : s.botY;
        const topY = s.neckY + s.cell * 2;
        if (bottom <= topY + s.cell) return;

        const sway = Math.sin(t * 2.4) * s.cell * 0.5;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Широкая мягкая полоса — пыль вокруг струи */
        const g = ctx.createLinearGradient(0, topY, 0, bottom);
        g.addColorStop(0, 'rgba(255,205,140,0.16)');
        g.addColorStop(0.6, 'rgba(255,190,120,0.09)');
        g.addColorStop(1, 'rgba(255,170,100,0.03)');
        ctx.strokeStyle = g;
        ctx.lineWidth = s.cell * 1.5;
        ctx.beginPath();
        ctx.moveTo(s.cx, topY);
        ctx.quadraticCurveTo(s.cx + sway, (topY + bottom) * 0.5, s.cx + sway * 0.4, bottom);
        ctx.stroke();

        /* Ядро струи — яркая нить, но тонкая: это песок, а не вода */
        ctx.strokeStyle = 'rgba(255,240,208,0.55)';
        ctx.lineWidth = Math.max(1, s.cell * 0.5);
        ctx.beginPath();
        ctx.moveTo(s.cx, topY);
        ctx.quadraticCurveTo(s.cx + sway, (topY + bottom) * 0.5, s.cx + sway * 0.4, bottom);
        ctx.stroke();
        ctx.restore();
    },

    /** Блики стекла: длинные полосы вдоль колб, слева от оси. */
    drawShine(s, t) {
        const { ctx } = s;
        const flick = 0.85 + 0.15 * Math.sin(t * 0.7);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < 2; i++) {
            const y0 = i === 0 ? s.topY : s.neckY;
            const y1 = i === 0 ? s.neckY : s.botY;
            for (let k = 1; k <= 2; k++) {
                const x = s.cx - s.halfW(y0 + (y1 - y0) * 0.38) * (0.92 - k * 0.15);
                const grad = ctx.createLinearGradient(x, y0, x, y1);
                grad.addColorStop(0, 'rgba(255,255,240,0)');
                grad.addColorStop(0.35, 'rgba(255,255,240,' + (0.13 * flick / k).toFixed(3) + ')');
                grad.addColorStop(1, 'rgba(255,255,240,0)');
                ctx.strokeStyle = grad;
                ctx.lineWidth = Math.max(1.2, s.cell * (1.6 - k * 0.45));
                ctx.beginPath();
                ctx.moveTo(x, y0 + (y1 - y0) * 0.06);
                ctx.lineTo(s.cx - s.halfW(y1) * (0.88 - k * 0.14), y1 - (y1 - y0) * 0.08);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    /** Пыль в луче лампы: у краёв кадра её почти нет. */
    drawDust(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const y = ((d.y - t * d.rise) % 1 + 1) % 1 * h;
            const x = d.x * w;
            const edge = 1 - Math.abs(x - w * 0.5) / (w * 0.55);
            if (edge <= 0) continue;
            const a = edge * (0.4 + 0.6 * Math.sin(t * 1.1 + d.phase)) * 0.11;
            if (a <= 0) continue;
            ctx.fillStyle = 'rgba(255,215,165,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, d.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
