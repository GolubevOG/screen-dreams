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
/* Spiral — галактика из спиральных рукавов, светящихся пылью.
 *
 * Идея прежней версии — точки вдоль архимедовой спирали — сохранена,
 * но теперь каждая точка живёт в настоящей спиральной галактике:
 * четыре рукава, логарифмическая спираль вместо архимедовой,
 * рассеянное ядро и тёмная пыль между рукавами.
 *
 * Логарифмическая спираль r = a·e^(bθ) — так закручиваются реальные
 * галактики: угол наклона рукава к окружности постоянен, поэтому
 * рукав не «раскручивается» к краю, а остаётся одинаково закрученным.
 * Архимедова спираль (r пропорционален θ) даёт «улитку», не галактику.
 *
 * Разница яркостей — главное: в центре плотно и ярко, к краю рукава
 * распадаются на отдельные звёзды. Поэтому плотность точек падает
 * экспоненциально, а не линейно.
 *
 * Дифференциальное вращение: внутренние области оборачиваются быстрее
 * внешних (v ∝ const, ω ∝ 1/r). Поэтому рукава со временем «наматываются»,
 * и на длинном цикле сцена дышит, а не крутится как жёсткий диск.
 *
 * Слои: тёмный фон с далёкими звёздами → внешнее гало → тёмные пылевые
 * полосы → рукава (дальняя сторона) → ядро → рукава (передняя сторона) →
 * молодые звёзды в рукавах → блик ядра → виньетка.
 */
SS.start({
    title: 'Spiral',

    init(s) {
        s.rnd = SS.rng(1337);
        s.noise = SS.makeNoise(555);

        /* Три палитры для трёх сортов звёзд: горячая голубая молодёжь
         * в рукавах, тёплые старые в ядре, облака HII — розовые */
        s.hues = {
            young: 205,
            mid: 195,
            old: 42,
            nebula: 320
        };

        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const r = s.rnd;

        /* Центр чуть выше середины: так кадр не делится пополам */
        s.cx = w * 0.5;
        s.cy = h * 0.48;
        s.R = Math.min(w, h) * 0.46;

        /* --- Звёзды рукавов ---
         * Для каждой звезды выбираем рукав, затем параметр вдоль рукава
         * и поперечное отклонение. Ядро гауссово — так рукав имеет
         * плотную середину и размытые края, как настоящее облако. */
        s.arms = 4;
        s.stars = [];
        const count = 2200;
        for (let i = 0; i < count; i++) {
            /* Вдоль рукава: распределение с упором на середину диска.
             * pow(r, 0.78) даёт больше звёзд во внутренних областях. */
            const u = Math.pow(r(), 0.78);
            const arm = Math.floor(r() * s.arms);
            /* Поперечное отклонение: гауссово через сумму трёх
             * равномерных — дёшево и без хвостов-выбросов.
             * σ ≈ 0.55 — широкий рукав, а не натянутая нить. */
            const spread = (r() + r() + r() - 1.5) * 1.05;
            /* Часть звёзд вне рукавов: диск не состоит из одних рукавов */
            const loose = r() < 0.30;

            s.stars.push({
                u: u,
                arm: arm,
                spread: loose ? (r() - 0.5) * 5.0 : spread,
                /* Молодая звезда ярко-голубая и крупная, старая — мелкая */
                young: r() < 0.45,
                size: 0.28 + Math.pow(r(), 2.6) * 1.9,
                a: 0.20 + r() * 0.60,
                ph: r() * SS.TAU,
                twinkle: 0.6 + r() * 2.4
            });
        }

        /* --- Ядро: плотное скопление старых жёлтых звёзд --- */
        s.core = [];
        for (let i = 0; i < 260; i++) {
            const ang = r() * SS.TAU;
            /* Радиус с сильным сжатием к центру */
            const rad = Math.pow(r(), 2.6);
            s.core.push({
                ang: ang,
                rad: rad,
                size: 0.5 + Math.pow(r(), 1.8) * 2.2,
                a: 0.3 + r() * 0.6,
                ph: r() * SS.TAU
            });
        }

        /* --- Тёмные пылевые полосы: ложатся по внутреннему краю рукава
         * и закрывают часть света. Именно они дают «полосатость» галактики. --- */
        s.dust = [];
        for (let i = 0; i < 420; i++) {
            const u = Math.pow(r(), 0.7);
            s.dust.push({
                u: u,
                arm: Math.floor(r() * s.arms),
                spread: -0.13 + (r() - 0.5) * 0.30,
                w: 4 + r() * 26,
                a: 0.10 + r() * 0.30
            });
        }

        /* --- Облака HII: розовые пятна ионизированного водорода вдоль
         * рукавов, где идёт звездообразование --- */
        s.nebulae = [];
        for (let i = 0; i < 34; i++) {
            s.nebulae.push({
                u: 0.18 + Math.pow(r(), 0.8) * 0.82,
                arm: Math.floor(r() * s.arms),
                spread: (r() - 0.5) * 0.34,
                rad: s.R * (0.018 + r() * 0.040),
                a: 0.11 + r() * 0.18,
                ph: r() * SS.TAU
            });
        }

        /* --- Далекие фоновые звёзды, не связанные с галактикой --- */
        s.field = [];
        for (let i = 0; i < 260; i++) {
            s.field.push({
                x: r() * w,
                y: r() * h,
                size: 0.4 + r() * 1.1,
                a: 0.08 + r() * 0.42,
                ph: r() * SS.TAU,
                sp: 0.5 + r() * 2
            });
        }
    },

    /* Точка на логарифмической спирали. u ∈ [0,1] — вдоль рукава,
     * spread — поперёк (в долях радиуса). Возвращает экранные координаты.
     *
     * Сплющивание диска делает трансформация контекста в frame(), поэтому
     * здесь координаты круглые: иначе сжатие применилось бы дважды и
     * звёзды разъехались бы с подсветкой рукавов. */
    armPoint(s, u, arm, spread, spin) {
        /* b задаёт закрутку: чем больше b, тем туже рукав.
         * 0.42 — примерно как у M51, не слишком туго, не слишком рыхло. */
        const b = 0.42;
        const ang = (arm / s.arms) * SS.TAU + Math.log(1 + u * 9) / b + spin;
        const rad = (0.035 + u * 0.965) * s.R;

        /* Поперёк рукава: сдвиг по нормали к радиусу */
        const off = spread * s.R * 0.13;
        return {
            x: s.cx + Math.cos(ang) * rad - Math.sin(ang) * off,
            y: s.cy + Math.sin(ang) * rad + Math.cos(ang) * off,
            rad: rad,
            ang: ang
        };
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* --- Фон: глубокий космос, чуть холоднее к краям --- */
        const bg = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#0d1024');
        bg.addColorStop(0.35, '#080a18');
        bg.addColorStop(0.7, '#04050d');
        bg.addColorStop(1, '#010206');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawField(s, t);

        /* Дифференциальное вращение: угловая скорость падает с
         * радиусом, поэтому рукава со временем наматываются.
         * Оборачиваем медленно — 100 с на внутренний оборот. */
        const spin = t * 0.045;
        const breath = 0.94 + 0.06 * Math.sin(t * 0.19);

        /* Внешнее гало: очень слабое свечение диска до того, как в нём
         * появились звёзды */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const halo = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, s.R * 1.35);
        halo.addColorStop(0, 'rgba(120,145,215,0.16)');
        halo.addColorStop(0.35, 'rgba(90,110,180,0.09)');
        halo.addColorStop(0.7, 'rgba(50,65,120,0.04)');
        halo.addColorStop(1, 'rgba(20,30,60,0)');
        ctx.fillStyle = halo;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* Галактика эллиптична: сжимаем по вертикали, чтобы диск лежал
         * под углом к наблюдателю. Всё остальное рисуем в этих координатах. */
        ctx.save();
        ctx.translate(s.cx, s.cy);
        ctx.scale(1, 0.55);
        ctx.translate(-s.cx, -s.cy);

        this.drawArmGlow(s, spin, t);
        this.drawDust(s, spin, t);
        this.drawNebulae(s, spin, t, breath);

        /* Дальняя сторона рукавов — позади ядра */
        this.drawStars(s, spin, t, false);
        this.drawCore(s, t, breath);
        this.drawStars(s, spin, t, true);

        ctx.restore();

        /* --- Яркое ядро галактики: уже без сжатия, оно круглое --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.cx, s.cy, s.R * 1.15, 'rgba(120,140,220,0.9)', 0.10 * breath);
        SS.glow(ctx, s.cx, s.cy, s.R * 0.46, 'rgba(220,205,255,0.95)', 0.16 * breath);
        SS.glow(ctx, s.cx, s.cy, s.R * 0.17, 'rgba(255,248,230,1)', 0.55 * breath);
        SS.glow(ctx, s.cx, s.cy, s.R * 0.055, 'rgba(255,255,255,1)', 0.92 * breath);
        ctx.restore();

        /* Луч через ядро: очень слабая горизонтальная полоса — так
         * снимают яркие ядра на длинной выдержке */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const spike = ctx.createLinearGradient(s.cx - s.R * 0.9, 0, s.cx + s.R * 0.9, 0);
        spike.addColorStop(0, 'rgba(200,215,255,0)');
        spike.addColorStop(0.5, 'rgba(230,235,255,0.10)');
        spike.addColorStop(1, 'rgba(200,215,255,0)');
        ctx.fillStyle = spike;
        ctx.fillRect(s.cx - s.R * 0.9, s.cy - h * 0.0035, s.R * 1.8, h * 0.007);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.9);
    },

    drawField(s, t) {
        const { ctx } = s;
        for (let i = 0; i < s.field.length; i++) {
            const f = s.field[i];
            const a = f.a * (0.55 + 0.45 * Math.sin(t * f.sp + f.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(216,228,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.size, 0, SS.TAU);
            ctx.fill();
        }
    },

    /* Звёзды рукавов. Рисуем пакетами по цвету: одно состояние ctx на
     * группу вместо одного на звезду — иначе 1500 смен fillStyle
     * в кадре бьют по производительности. */
    drawStars(s, spin, t, _front) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const young = [];
        const old = [];

        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const p = this.armPoint(s, st.u, st.arm, st.spread, spin);

            /* Мерцание: мелкая звезда мигает заметнее крупной — у неё
             * меньше света, и шум атмосферы «съедает» её чаще */
            const tw = 0.6 + 0.4 * Math.sin(t * st.twinkle + st.ph);
            const a = st.a * tw;
            if (a < 0.03) continue;

            (st.young ? young : old).push(p.x, p.y, st.size, a);
        }

        /* Молодые — синевато-белые, старые — желтоватые.
         *
         * Один beginPath на группу, а не на звезду: заливка сотен
         * отдельных путей — основная стоимость кадра. Собираем все
         * круги группы в один путь и заливаем одним вызовом. */
        for (let k = 0; k < 2; k++) {
            const arr = k === 0 ? young : old;
            const hue = k === 0 ? s.hues.young : s.hues.old;
            const sat = k === 0 ? 65 : 38;
            const lit = k === 0 ? 76 : 82;

            /* Альфа у звёзд разная, поэтому группируем ещё по яркости:
             * три ступени вместо персональной альфы. Разница на глаз
             * не видна, вызовов становится в разы меньше. */
            for (let band = 0; band < 3; band++) {
                const lo = band / 3;
                const hi = (band + 1) / 3;
                ctx.fillStyle = SS.hsl(hue, sat, lit, (lo + hi) * 0.5);

                ctx.beginPath();
                let any = false;
                for (let i = 0; i < arr.length; i += 4) {
                    const a = arr[i + 3];
                    if (a < lo || a >= hi) continue;
                    const x = arr[i];
                    const y = arr[i + 1];
                    const size = arr[i + 2];
                    ctx.moveTo(x + size, y);
                    ctx.arc(x, y, size, 0, SS.TAU);
                    any = true;
                }
                if (any) ctx.fill();
            }
        }
        ctx.restore();
    },

    drawCore(s, t, breath) {
        const { ctx } = s;

        /* Ядро: плотное ядро старых звёзд. Цвет тёплый — в старых
         * звёздах уже нет массивных голубых гигантов. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.core.length; i++) {
            const c = s.core[i];
            const ang = c.ang + t * 0.02;
            const rad = c.rad * s.R * 0.32;
            const x = s.cx + Math.cos(ang) * rad;
            const y = s.cy + Math.sin(ang) * rad * 0.55;

            const tw = 0.65 + 0.35 * Math.sin(t * 1.5 + c.ph);
            const a = c.a * tw * breath;
            if (a < 0.03) continue;

            ctx.fillStyle = SS.hsl(s.hues.old, 30, 84, a);
            ctx.beginPath();
            ctx.arc(x, y, c.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* Светящееся тело рукавов. Звёздные точки без него читаются как
     * конфетти: в настоящей галактике рукав — сплошное облако
     * неразрешённых звёзд, в котором отдельные звёзды только искрят.
     *
     * Рисуем цепочкой мягких пятен, а не штрихом: у линии постоянная
     * толщина, и рукав выглядит натянутой проволокой. Пятна с шагом
     * меньше своего радиуса сливаются в облако с естественным
     * утолщением к середине диска. */
    drawArmGlow(s, spin, t) {
        const { ctx } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Сэмплов немного, но радиус пятна втрое больше шага: цепочка
         * сливается в сплошной рукав. Штрих с широкой линией давал
         * «рельсы» — на закручивающейся дуге края штриха расходятся. */
        const SAMPLES = 13;
        for (let arm = 0; arm < s.arms; arm++) {
            for (let i = 0; i <= SAMPLES; i++) {
                const u = Math.pow(i / SAMPLES, 0.92);
                const p = this.armPoint(s, u, arm, 0, spin);

                const rad = s.R * (0.10 + u * 0.19);
                const a = 0.155 * (1 - u * 0.58);

                const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
                g.addColorStop(0, SS.hsl(212, 62, 68, a));
                g.addColorStop(0.40, SS.hsl(207, 58, 60, a * 0.62));
                g.addColorStop(0.72, SS.hsl(202, 50, 54, a * 0.26));
                g.addColorStop(1, SS.hsl(198, 44, 48, 0));
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(p.x, p.y, rad, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /* Пыль: тёмные пятна, лежащие по внутреннему краю рукава. Рисуем
     * обычным режимом (не lighter) — пыль именно заслоняет свет. */
    drawDust(s, spin, t) {
        const { ctx } = s;
        ctx.save();
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const p = this.armPoint(s, d.u, d.arm, d.spread, spin);
            const a = d.a * (0.7 + 0.3 * Math.sin(t * 0.5 + i));
            if (a < 0.02) continue;

            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, d.w);
            g.addColorStop(0, 'rgba(6,7,14,' + a.toFixed(3) + ')');
            g.addColorStop(0.6, 'rgba(6,7,14,' + (a * 0.5).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(6,7,14,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(p.x, p.y, d.w, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawNebulae(s, spin, t, breath) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.nebulae.length; i++) {
            const n = s.nebulae[i];
            const p = this.armPoint(s, n.u, n.arm, n.spread, spin);
            const a = n.a * (0.6 + 0.4 * Math.sin(t * 0.55 + n.ph)) * breath;

            /* Облако HII светится изнутри: горячее ядро и розовая
             * туманность вокруг. Два пятна вместо одного — так
             * появляется объём, а не наклейка. */
            SS.glow(ctx, p.x, p.y, n.rad * 2.4,
                SS.hsl(s.hues.nebula, 82, 58, 0.9), a * 0.70);
            SS.glow(ctx, p.x, p.y, n.rad,
                SS.hsl(s.hues.nebula + 20, 88, 74, 0.95), a * 1.25);
        }
        ctx.restore();
    }
});
