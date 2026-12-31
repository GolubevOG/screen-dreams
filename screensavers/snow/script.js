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
/* Snow — снегопад над заснеженной долиной в лунную ночь.
 * Прежняя версия была просто точками на чёрном фоне. Здесь появилась
 * сцена, в которой снегу есть куда падать: две гряды холмов, ельник на
 * них, луна с ореолом и мгла у горизонта.
 *
 * Снежинки живут в трёхмерном объёме: у каждой есть «глубина» z. Чем
 * ближе к зрителю, тем она крупнее, быстрее и ярче — это и создаёт
 * ощущение толщи воздуха. Ближние размыты в боке: глаз так и видит
 * снежинку в полуметре от лица.
 *
 * Ветер не константа, а медленная волна с двумя периодами. Поэтому
 * снег идёт то почти вертикально, то косо, и вся масса одновременно
 * сносит в сторону — как в реальную метель.
 *
 * Слои: небо → луна и звёзды → дальний снег → дальний холм и лес →
 * мгла → средний снег → ближний холм и лес → ближний снегбоке →
 * сугроб с искрами → виньетка.
 */

/** '#rrggbb' → [r, g, b]: нужно, чтобы подмешивать дизеринг к градиенту. */
function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

SS.start({
    title: 'Snow',

    init(s) {
        s.rnd = SS.rng(7311);
        s.noise = SS.makeNoise(20240);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const r = s.rnd;

        /* Звёзды — только в верхней половине: ниже небо затянуто мглой */
        s.stars = [];
        for (let i = 0; i < 140; i++) {
            s.stars.push({
                x: r() * w,
                y: r() * h * 0.5,
                rad: 0.4 + r() * 1.3,
                a: 0.12 + r() * 0.6,
                ph: r() * SS.TAU,
                sp: 0.4 + r() * 1.7
            });
        }

        /* Луна висит справа: она задаёт направление света в сцене */
        s.moon = {
            x: w * (0.70 + r() * 0.08),
            y: h * (0.15 + r() * 0.05),
            rad: Math.min(w, h) * 0.048
        };

        /* Два яруса ельника: дальний мельче и бледнее (воздушная
         * перспектива), ближний крупнее и почти чёрный */
        s.forestFar = this.makeForest(s, 36, 0.038, 0.13);
        s.forestNear = this.makeForest(s, 20, 0.062, 0.27);
        s.forestMid = this.makeForest(s, 14, 0.085, 0.17);

        /* Снег: z тянем степенной функцией, чтобы дальних было больше */
        s.flakes = [];
        const count = 440;
        for (let i = 0; i < count; i++) s.flakes.push(this.newFlake(s, true));

        /* Искры на сугробе */
        s.sparkles = [];
        for (let i = 0; i < 110; i++) {
            s.sparkles.push({
                x: r() * w,
                y: h * (0.88 + r() * 0.11),
                rad: 0.5 + r() * 1.4,
                ph: r() * SS.TAU,
                sp: 1.2 + r() * 2.6
            });
        }
    },

    /* Ельник расставляем вдоль холма; размер и наклон случайны, чтобы
     * ряд не выглядел линейкой. */
    makeForest(s, count, sizeFrac, shade) {
        const r = s.rnd;
        const trees = [];
        for (let i = 0; i < count; i++) {
            const nx = (i + 0.5 + (r() - 0.5) * 0.9) / count;
            trees.push({
                nx: nx,
                x: nx * s.w,
                size: s.h * sizeFrac * (0.55 + r() * 0.95),
                lean: (r() - 0.5) * 0.09,
                tiers: 4 + Math.floor(r() * 3),
                phase: r() * SS.TAU,
                shade: shade * (0.8 + r() * 0.35)
            });
        }
        trees.sort((a, b) => a.size - b.size);
        return trees;
    },

    newFlake(s, initial) {
        const r = s.rnd;
        const z = Math.pow(r(), 2.1);            // 0 далеко, 1 у самого стекла
        return {
            x: r() * s.w,
            y: initial ? r() * s.h : -r() * s.h * 0.15 - 10,
            z: z,
            rad: 0.5 + z * 3.4,
            /* Скорость падения: крупная снежинка падает быстрее (drag
             * пропорционален площади, но масса растёт быстрее) */
            vy: 16 + z * 74,
            drift: (r() - 0.5) * 6,
            wind: 0.4 + z * 1.2,
            sway: r() * SS.TAU,
            swaySpeed: 0.6 + r() * 1.8,
            swayAmp: 5 + z * 22,
            a: 0.30 + z * 0.62
        };
    },

    /* Профиль холма: крупная волна задаёт сам холм, две октавы шума —
     * неровности склона. Без крупной волны гребень выходит почти прямой
     * линией, и пейзаж читается как поставленный друг на друга ящики. */
    hillY(s, base, amp, nx) {
        const n = s.noise;
        const swell = Math.sin(nx * 3.4 + base * 37) * 0.55 +
            Math.sin(nx * 6.1 + base * 71) * 0.25;
        return (base -
            (n(nx * 2.6, base * 8.0) - 0.5) * amp * 1.5 -
            (n(nx * 7.3 + 17, base * 11) - 0.5) * amp * 0.5 -
            swell * amp * 0.9) * s.h;
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.updateFlakes(s, t, s.dt);

        /* --- Небо: холодный градиент, у горизонта светлее от луны --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#04070f');
        sky.addColorStop(0.32, '#0a1526');
        sky.addColorStop(0.58, '#122b40');
        sky.addColorStop(0.78, '#1b3a52');
        sky.addColorStop(1, '#0a1622');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Мягкое сияние вокруг луны — рассеянный свет в морозном воздухе */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.moon.x, s.moon.y, Math.max(w, h) * 0.55, 'rgba(150,190,240,0.85)', 0.10);
        SS.glow(ctx, s.moon.x, s.moon.y, Math.min(w, h) * 0.22, 'rgba(200,220,255,0.9)', 0.20);
        ctx.restore();

        this.drawMoon(s, t);
        this.drawStars(s, t);

        /* Дальний слой снега идёт за холмами — глубина */
        this.drawFlakes(s, -1, 0.55);

        /* --- Дальний холм: снег под луной, светлее и холоднее --- */
        this.drawHill(s, 0.612, 0.048, '#2c4a66', '#21374f', 0.26, 0.735, 0.2);
        this.drawForest(s, s.forestFar, 0.612, 0.048, t, '#0b1727', 0.92);

        /* Мгла у горизонта: воздух между ярусами холмов */
        this.drawMist(s, t, 0.62, 0.14, 'rgba(140,175,215,0.12)');

        /* Средний снег: уже за ближним хребтом, но перед зрителем */
        this.drawFlakes(s, 0.55, 0.92);

        /* --- Ближний холм: в тени, но не чёрный — снег отражает луну --- */
        this.drawHill(s, 0.792, 0.070, '#20374e', '#080f1a', 0.16, 0.90, 1);
        this.drawForest(s, s.forestNear, 0.792, 0.070, t, '#04080f', 1);

        /* --- Средний ярус ельника на склоне ближнего холма ---
         * Он закрывает пустую тёмную полосу и добавляет третий план:
         * без него между рядами деревьев зияет провал. */
        this.drawForest(s, s.forestMid, 0.860, 0.030, t, '#03070d', 1);

        /* Крупный снег у самого стекла: боке */
        this.drawFlakes(s, 0.92, 2);

        /* --- Сугроб на переднем плане --- */
        this.drawDrift(s, t);

        SS.vignette(ctx, w, h, 0.72);
    },

    drawMoon(s, t) {
        const { ctx } = s;
        const m = s.moon;

        /* Диск: не плоский круг, а шар — светлее к верхнему левому краю */
        const disc = ctx.createRadialGradient(
            m.x - m.rad * 0.3, m.y - m.rad * 0.35, m.rad * 0.1,
            m.x, m.y, m.rad
        );
        disc.addColorStop(0, '#fdfbf2');
        disc.addColorStop(0.65, '#e6ecf4');
        disc.addColorStop(1, '#b9c8dc');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.rad, 0, SS.TAU);
        ctx.fill();

        /* Морозные прожилки — намёк на рельеф, а не белый блин */
        ctx.save();
        ctx.globalAlpha = 0.16;
        for (let i = 0; i < 5; i++) {
            const a = i * 1.31;
            ctx.fillStyle = '#8c9fb8';
            ctx.beginPath();
            ctx.ellipse(
                m.x + Math.cos(a) * m.rad * 0.45,
                m.y + Math.sin(a) * m.rad * 0.42,
                m.rad * (0.10 + (i % 3) * 0.06),
                m.rad * (0.07 + (i % 2) * 0.06),
                a, 0, SS.TAU
            );
            ctx.fill();
        }
        ctx.restore();

        /* Тонкая дымка, наползающая на диск снизу: луна «смотрит сквозь»
         * морозную мглу. Слабые широкие эллипсы, не полосы. */
        ctx.save();
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.rad, 0, SS.TAU);
        ctx.clip();
        ctx.globalCompositeOperation = 'source-atop';
        for (let i = 0; i < 2; i++) {
            const yy = m.y + m.rad * (0.30 + i * 0.34) + Math.sin(t * 0.11 + i) * m.rad * 0.05;
            const g2 = ctx.createRadialGradient(
                m.x - m.rad * 0.2, yy, 0,
                m.x - m.rad * 0.2, yy, m.rad * 1.15
            );
            g2.addColorStop(0, 'rgba(96,118,150,0.22)');
            g2.addColorStop(1, 'rgba(96,118,150,0)');
            ctx.fillStyle = g2;
            ctx.beginPath();
            ctx.ellipse(m.x - m.rad * 0.2, yy, m.rad * 1.4, m.rad * 0.55, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawStars(s, t) {
        const { ctx } = s;
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            /* Мерцание: звёзды «дышат» из-за турбулентности атмосферы */
            const a = st.a * (0.55 + 0.45 * Math.sin(t * st.sp + st.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(214,230,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.rad, 0, SS.TAU);
            ctx.fill();
        }
    },

    drawFlakes(s, zMin, zMax) {
        const { ctx } = s;
        for (let i = 0; i < s.flakes.length; i++) {
            const f = s.flakes[i];
            if (f.z < zMin || f.z >= zMax) continue;

            if (f.z > 0.92) {
                /* Ближняя снежинка расфокусирована: объектив не может
                 * держать в фокусе и пейзаж, и точку в 20 см от лица */
                const rad = f.rad * 3.4;
                const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
                g.addColorStop(0, 'rgba(240,248,255,' + (f.a * 0.5).toFixed(3) + ')');
                g.addColorStop(0.45, 'rgba(198,222,255,' + (f.a * 0.17).toFixed(3) + ')');
                g.addColorStop(1, 'rgba(180,214,255,0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(f.x, f.y, rad, 0, SS.TAU);
                ctx.fill();

                ctx.fillStyle = 'rgba(255,255,255,' + (f.a * 0.8).toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(f.x, f.y, f.rad * 0.5, 0, SS.TAU);
                ctx.fill();
            } else {
                ctx.fillStyle = 'rgba(230,242,255,' + f.a.toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(f.x, f.y, f.rad, 0, SS.TAU);
                ctx.fill();
            }
        }
    },

    updateFlakes(s, t, dt) {
        const { w, h } = s;
        /* Порыв: сумма двух медленных волн с несоизмеримыми периодами —
         * поэтому ветер никогда не повторяется точно */
        const gust = Math.sin(t * 0.23) * 0.62 + Math.sin(t * 0.71 + 1.7) * 0.38;

        for (let i = 0; i < s.flakes.length; i++) {
            const f = s.flakes[i];
            f.y += f.vy * dt;
            f.sway += f.swaySpeed * dt;
            f.x += (f.drift + gust * 46 * f.wind + Math.sin(f.sway) * f.swayAmp) * dt;

            if (f.y > h + f.rad * 6) {
                s.flakes[i] = this.newFlake(s, false);
                continue;
            }
            /* Завернул за край — вернулся с другой стороны: снегопад
             * бесконечен по горизонтали */
            if (f.x < -50) f.x += w + 100;
            else if (f.x > w + 50) f.x -= w + 100;
        }
    },

    /* Один холм. yEnd — до какой доли высоты холм виден (его перекрывает
     * следующая гряда): градиент привязываем к видимой полосе, иначе у
     * дальней гряды на экран попадает только светлая верхушка градиента
     * и склон превращается в ровную ленту. */
    drawHill(s, base, amp, top, bottom, crestA, yEnd, depth) {
        const { ctx, w, h } = s;
        const steps = 52;
        const y0 = (base - amp * 1.7) * h;
        const y1 = yEnd * h;

        const traceCrest = () => {
            for (let i = 0; i <= steps; i++) {
                const nx = i / steps;
                const y = this.hillY(s, base, amp, nx);
                if (i === 0) ctx.moveTo(0, y);
                else ctx.lineTo(nx * w, y);
            }
        };

        ctx.beginPath();
        ctx.moveTo(-2, h + 2);
        traceCrest();
        ctx.lineTo(w + 2, h + 2);
        ctx.closePath();

        /* Ступенчатый градиент: плавный переход двух тёмных цветов на
         * большом участке даёт бандинг — полосы. Промежуточные стопы с
         * противоположным смещением по каналам его размывают. */
        const g = ctx.createLinearGradient(0, y0, 0, y1);
        const cT = hexToRgb(top);
        const cB = hexToRgb(bottom);
        const STOPS = 12;
        for (let i = 0; i <= STOPS; i++) {
            const p = i / STOPS;
            const j = i === 0 || i === STOPS ? 0 : (i % 2 ? 1.5 : -1.5);
            g.addColorStop(p, 'rgb(' +
                Math.round(SS.clamp(SS.lerp(cT[0], cB[0], p) + j, 0, 255)) + ',' +
                Math.round(SS.clamp(SS.lerp(cT[1], cB[1], p) + j * 0.5, 0, 255)) + ',' +
                Math.round(SS.clamp(SS.lerp(cT[2], cB[2], p) - j * 0.5, 0, 255)) + ')');
        }
        ctx.fillStyle = g;
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(-2, h + 2);
        traceCrest();
        ctx.lineTo(w + 2, h + 2);
        ctx.closePath();
        ctx.clip();

        /* Свет слева-справа: луна одна, поэтому склон не может быть
         * равномерным. Горизонтальная тень от левого края убирает
         * «ленточность» и разворачивает склон в объём. */
        const side = ctx.createLinearGradient(0, 0, w, 0);
        side.addColorStop(0, 'rgba(3,8,16,0.5)');
        side.addColorStop(0.42, 'rgba(3,8,16,0.08)');
        side.addColorStop(0.75, 'rgba(3,8,16,0)');
        side.addColorStop(1, 'rgba(3,8,16,0.3)');
        ctx.fillStyle = side;
        ctx.fillRect(0, y0, w, y1 - y0);

        /* Рельеф склона: мягкие пятна света и тени. Снег никогда не
         * бывает ровной заливкой — ветер наметает его волнами, а луна
         * подсвечивает выпуклости. Пятна рисуем радиальными
         * градиентами: они дают объём и не читаются как штриховка. */
        const span = y1 - y0;
        for (let i = 0; i < 7; i++) {
            const nx = (i + 0.35) / 7 + Math.sin(i * 2.1) * 0.04;
            const cxp = nx * w;
            const cyp = this.hillY(s, base, amp, nx) + span * (0.25 + (i % 3) * 0.22);
            const rad = w * (0.13 + (i % 4) * 0.045);

            const dark = i % 2 === 0;
            const g2 = ctx.createRadialGradient(cxp, cyp, 0, cxp, cyp, rad);
            if (dark) {
                g2.addColorStop(0, 'rgba(4,9,18,' + (0.26 + depth * 0.08).toFixed(3) + ')');
                g2.addColorStop(1, 'rgba(4,9,18,0)');
            } else {
                g2.addColorStop(0, 'rgba(158,196,240,' + (0.09 - depth * 0.03).toFixed(3) + ')');
                g2.addColorStop(1, 'rgba(158,196,240,0)');
            }
            ctx.fillStyle = g2;
            ctx.fillRect(cxp - rad, cyp - rad, rad * 2, rad * 2);
        }
        ctx.restore();

        /* Кромка: подсветка гребня. Очень мягкая — резкая линия
         * превращала холм в натянутую проволоку. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        traceCrest();
        ctx.strokeStyle = 'rgba(170,202,240,' + (crestA * 0.35).toFixed(3) + ')';
        ctx.lineWidth = 7;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(202,226,252,' + (crestA * 0.55).toFixed(3) + ')';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
    },

    drawForest(s, trees, base, amp, t, color, alpha) {
        const { ctx } = s;
        for (let i = 0; i < trees.length; i++) {
            const tr = trees[i];
            const baseY = this.hillY(s, base, amp, tr.nx) + tr.size * 0.06;
            this.drawPine(s, tr, baseY, t, color, alpha);
        }
    },

    /* Ель: ствол и ярусы-треугольники. Верхние ярусы уже, поэтому
     * силуэт сужается к макушке. Снег лежит на ветвях — светлая
     * линия по нижней кромке каждого яруса. */
    drawPine(s, tr, baseY, t, color, alpha) {
        const { ctx } = s;
        const size = tr.size;
        const sway = Math.sin(t * 0.5 + tr.phase) * size * 0.012;

        ctx.save();
        ctx.translate(tr.x + sway, baseY);
        ctx.rotate(tr.lean);

        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fillRect(-size * 0.012, -size * 0.16, size * 0.024, size * 0.18);

        for (let k = 0; k < tr.tiers; k++) {
            const p = k / (tr.tiers - 1);
            const y0 = -size * (0.12 + p * 0.80);
            const halfW = size * (0.30 - p * 0.22);
            const hTier = size * 0.26;

            ctx.beginPath();
            ctx.moveTo(0, y0 - hTier);
            ctx.lineTo(halfW, y0);
            ctx.lineTo(-halfW, y0);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();

            /* Снежная шапка на ветви */
            ctx.beginPath();
            ctx.moveTo(-halfW * 0.86, y0 - hTier * 0.10);
            ctx.quadraticCurveTo(0, y0 + hTier * 0.16, halfW * 0.86, y0 - hTier * 0.10);
            ctx.strokeStyle = 'rgba(176,206,240,' + (0.20 * tr.shade).toFixed(3) + ')';
            ctx.lineWidth = Math.max(0.5, size * 0.014);
            ctx.stroke();
        }

        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawMist(s, t, yFrac, heightFrac, color) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createLinearGradient(0, h * yFrac, 0, h * (yFrac + heightFrac));
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(0.45, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, h * yFrac, w, h * heightFrac);

        /* Две медленно ползущие дымки — мгла не стоит на месте */
        for (let i = 0; i < 3; i++) {
            const x = w * ((i * 0.37 + t * 0.004) % 1.3 - 0.15);
            SS.glow(ctx, x, h * (yFrac + 0.06), w * 0.22, 'rgba(160,195,235,0.9)', 0.045);
        }
        ctx.restore();
    },

    /* Сугроб на переднем плане: не полоса, а наметённый ветром нанос —
     * слева ниже, к правому краю нарастает. Он нужен как передний план,
     * иначе кадр плоский, а снегу некуда приземляться. */
    drawDrift(s, t) {
        const { ctx, w, h } = s;
        const steps = 44;

        /* Гребень сугроба: наметённый у нижней кромки кадра нанос —
         * слева почти уходит за кадр, к правому краю поднимается.
         * Высокий нанос закрывал бы половину пейзажа, поэтому подъём
         * ограничен: сугроб — передний план, а не ширма. */
        const crestY = (nx) => {
            const rise = Math.pow(nx, 1.9) * 0.055;
            return (0.945 - rise -
                Math.sin(nx * 4.2 + 0.6) * 0.016 -
                Math.sin(nx * 9.7 + 2.1) * 0.008) * h;
        };

        ctx.beginPath();
        ctx.moveTo(-2, h + 2);
        for (let i = 0; i <= steps; i++) {
            const nx = i / steps;
            ctx.lineTo(nx * w, crestY(nx));
        }
        ctx.lineTo(w + 2, h + 2);
        ctx.closePath();

        /* Снег не белый: в тени он сине-серый, у гребня — голубой.
         * Свет приходит от луны справа, поэтому правый склон светлее. */
        const g = ctx.createLinearGradient(0, h * 0.94, 0, h);
        g.addColorStop(0, 'rgba(198,220,244,0.95)');
        g.addColorStop(0.28, 'rgba(150,182,216,0.92)');
        g.addColorStop(0.70, 'rgba(74,104,140,0.95)');
        g.addColorStop(1, 'rgba(26,42,62,0.98)');
        ctx.fillStyle = g;
        ctx.fill();

        /* Мягкий боковой свет на правом склоне наноса */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.86, h * 0.87, w * 0.32, 'rgba(150,190,235,0.9)', 0.10);
        ctx.restore();

        /* Кромка: подсвеченный гребень отделяет сугроб от темноты за ним */
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
            const nx = i / steps;
            if (i === 0) ctx.moveTo(0, crestY(nx));
            else ctx.lineTo(nx * w, crestY(nx));
        }
        ctx.strokeStyle = 'rgba(226,240,255,0.55)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        /* Плотность снега: короткие штрихи вдоль склона — след метели */
        ctx.save();
        for (let i = 0; i < 26; i++) {
            const nx = (i + 0.5) / 26;
            const y0 = crestY(nx) + h * (0.012 + (i % 4) * 0.008);
            const len = w * (0.02 + (i % 5) * 0.008);
            ctx.beginPath();
            ctx.moveTo(nx * w - len * 0.5, y0);
            ctx.quadraticCurveTo(nx * w, y0 + h * 0.006, nx * w + len * 0.5, y0);
            ctx.strokeStyle = 'rgba(255,255,255,' + (0.05 + (i % 3) * 0.03).toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        ctx.restore();

        /* Искры: кристаллики льда ловят лунный свет в отдельные мгновения */
        for (let i = 0; i < s.sparkles.length; i++) {
            const sp = s.sparkles[i];
            const a = Math.max(0, Math.sin(t * sp.sp + sp.ph)) * 0.9;
            if (a < 0.06) continue;
            ctx.fillStyle = 'rgba(255,255,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, sp.rad, 0, SS.TAU);
            ctx.fill();
        }
    }
});
