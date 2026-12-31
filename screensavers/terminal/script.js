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
/* Terminal — старый терминал, печатающий сам себя.
 *
 * Зелёный люминофор на чёрном, лёгкое свечение строк, скан-линии и
 * мерцание. Текст печатается посимвольно с неровным ритмом — как на
 * медленном модеме. Когда экран заполняется, содержимое сдвигается вверх.
 *
 * Строки — синтетический «лог»: команды, ответы, дампы адресов. Ничего
 * внешнего, всё генерируется из сида, поэтому картинка всегда разная,
 * но правдоподобная.
 *
 * Слои: чёрный фон → скан-линии → текст → курсор → свечение люминофора →
 * виньетка → шум.
 */
SS.start({
    title: 'Terminal',

    init(s) {
        s.random = SS.rng(1971);

        /* Шрифт и метрики */
        s.fontSize = 0;
        s.lineH = 0;
        s.cols = 0;
        s.rows = 0;

        /* Состояние печати */
        s.lines = [];          // готовые строки
        s.current = '';        // строка в наборе
        s.cursorOn = true;
        s.cursorTimer = 0;
        s.typeDelay = 0;
        s.scrollOffset = 0;

        /* Счётчик прогресса: генератор сценария */
        s.step = 0;
        s.bootDone = false;

        this.layout(s);
        this.reset(s);
    },

    layout(s) {
        const m = Math.min(s.w, s.h);
        s.fontSize = Math.max(11, Math.round(m * 0.024));
        s.lineH = s.fontSize * 1.42;
        s.padX = Math.round(s.w * 0.045);
        s.padY = Math.round(s.h * 0.075);
        // Правая треть отдана панели статуса — текст не должен в неё заезжать
        const textW = s.w * 0.66;
        s.cols = Math.floor((textW - s.padX * 2) / (s.fontSize * 0.60));
        s.rows = Math.floor((s.h - s.padY * 2) / s.lineH);
    },

    reset(s) {
        s.lines = [];
        s.current = '';
        s.step = 0;
        s.bootDone = false;
        s.typeDelay = 0.15;
        s.pending = [];
        // Приветствие и старт
        this.queue(s, [
            { text: 'sd-terminal 1.4.2  (c) Screen Dreams', tone: 'dim' },
            { text: '', tone: 'dim' },
            { text: 'boot: проверка памяти ............ ok', tone: 'ok' },
            { text: 'boot: инициализация canvas ....... ok', tone: 'ok' },
            { text: 'boot: загрузка палитры ........... ok', tone: 'ok' },
            { text: '', tone: 'dim' },
            { text: 'Сессия открыта. Добро пожаловать.', tone: 'bright' },
            { text: '', tone: 'dim' }
        ]);
        // Предзаполняем экран историей — иначе первые секунды кадр пустой
        const want = Math.max(6, Math.floor(s.rows * 0.75));
        let guard = 0;
        while (s.pending.length + s.lines.length < want && guard++ < 40) {
            const before = s.pending.length;
            this.generate(s);
            if (s.pending.length === before) break;
        }
        while (s.pending.length) {
            const item = s.pending.shift();
            s.lines.push({ text: item.text, tone: item.tone || 'normal' });
        }
        if (s.lines.length > s.rows) s.lines.splice(0, s.lines.length - s.rows);
        s.pending = [];
    },

    queue(s, items) {
        for (let i = 0; i < items.length; i++) {
            s.pending = s.pending || [];
            s.pending.push(items[i]);
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        if (s.fontSize === 0 || Math.abs(s._lastW - w) > 1 || Math.abs(s._lastH - h) > 1) {
            s._lastW = w;
            s._lastH = h;
            this.layout(s);
        }

        /* Фон: чёрный с очень слабым зелёным свечением в центре */
        ctx.fillStyle = '#010402';
        ctx.fillRect(0, 0, w, h);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.45, Math.max(w, h) * 0.75, 'rgba(30,90,45,0.9)', 0.16);
        ctx.restore();

        /* Печать */
        this.updateTyping(s, dt);

        /* Текст */
        const m = Math.min(w, h);
        ctx.save();
        ctx.font = '400 ' + s.fontSize + 'px "Cascadia Mono", "Consolas", "Courier New", monospace';
        ctx.textBaseline = 'top';

        const total = s.lines.length + (s.current !== '' || s.typing ? 1 : 0);
        // Прокрутка: держим последние строки в кадре
        const visible = Math.min(total, s.rows);
        const startIdx = Math.max(0, total - visible);
        const scrollShift = s.scrollOffset * s.lineH;

        for (let i = startIdx; i < total; i++) {
            const row = i - startIdx;
            const y = s.padY + row * s.lineH - scrollShift;
            if (y < s.padY - s.lineH || y > h - s.padY) continue;

            let text, tone;
            if (i < s.lines.length) {
                text = s.lines[i].text;
                tone = s.lines[i].tone;
            } else {
                text = s.current;
                tone = 'active';
            }

            const color = this.toneColor(tone, text);
            // Свечение люминофора: слабая копия под текстом
            ctx.fillStyle = color.glow;
            ctx.fillText(text, s.padX + 1, y + 1);

            ctx.fillStyle = color.main;
            ctx.fillText(text, s.padX, y);

            // Курсор в конце активной строки
            if (i === total - 1 && s.cursorOn) {
                const cw = ctx.measureText(text).width;
                ctx.fillStyle = 'rgba(140,255,170,0.85)';
                ctx.fillRect(s.padX + cw + s.fontSize * 0.06, y, s.fontSize * 0.52, s.fontSize * 1.02);
            }
        }
        ctx.restore();

        /* Скан-линии: горизонтальные полосы через каждые 3 px */
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        for (let y = 0; y < h; y += 3) {
            ctx.fillRect(0, y, w, 1);
        }
        ctx.restore();

        /* Мерцание всего экрана — как нестабильное питание */
        const flicker = 0.965 + 0.035 * Math.sin(t * 21.3) * Math.sin(t * 7.1);
        if (flicker < 0.99) {
            ctx.fillStyle = 'rgba(0,10,4,' + ((1 - flicker) * 0.5).toFixed(3) + ')';
            ctx.fillRect(0, 0, w, h);
        }

        /* Тонкая рамка экрана */
        ctx.strokeStyle = 'rgba(90,220,130,0.06)';
        ctx.lineWidth = 1;
        ctx.strokeRect(s.padX * 0.45, s.padY * 0.45, w - s.padX * 0.9, h - s.padY * 0.9);

        /* Панель статуса справа: заполняет пустоту и добавляет «пульт» */
        this.drawStatusPanel(s, t, 0);

        SS.vignette(ctx, w, h, 0.72);
    },

    /** Панель статуса в правой трети: живые графики и счётчики. */
    drawStatusPanel(s, t) {
        const { ctx, w, h } = s;
        const panelW = Math.min(w * 0.26, 320);
        const px = w - panelW - s.padX * 0.8;
        const py = s.padY;
        const ph = h - s.padY * 2;

        ctx.save();
        ctx.font = '400 ' + Math.max(9, Math.round(s.fontSize * 0.72)) + 'px "Cascadia Mono", "Consolas", monospace';
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';

        const label = (text, y, color) => {
            ctx.fillStyle = color || 'rgba(95,215,135,0.62)';
            ctx.fillText(text, px, y);
        };
        const value = (text, y, color) => {
            ctx.fillStyle = color || 'rgba(170,255,195,0.92)';
            ctx.fillText(text, px + panelW - ctx.measureText(text).width, y);
        };

        // Заголовок панели
        let y = py;
        label('─ СИСТЕМА ─────────────', y);
        y += s.lineH * 0.9;

        // Метрики с псевдослучайным дрейфом
        const fps = 57 + Math.round(Math.sin(t * 0.7) * 2);
        const ms = (1000 / fps).toFixed(2);
        const mem = 180 + Math.round(Math.sin(t * 0.21) * 40 + Math.sin(t * 1.3) * 8);
        const temp = 42 + Math.round(Math.sin(t * 0.11) * 4);

        const rows = [
            ['fps', String(fps)],
            ['кадр', ms + ' ms'],
            ['память', mem + ' MB'],
            ['темп', temp + '°C']
        ];
        for (let i = 0; i < rows.length; i++) {
            label(rows[i][0], y);
            value(rows[i][1], y);
            y += s.lineH * 0.82;
        }

        y += s.lineH * 0.6;
        label('─ НАГРУЗКА ────────────', y);
        y += s.lineH * 0.9;

        // Гистограмма нагрузки: 24 столбца, бегущая волна
        const bars = 22;
        const barW = panelW / bars - 1.5;
        const barMaxH = s.lineH * 3.4;
        for (let i = 0; i < bars; i++) {
            const v = 0.35 + 0.45 * Math.abs(Math.sin(t * 0.9 + i * 0.42)) +
                0.15 * Math.sin(t * 2.3 + i * 1.7);
            const bh = Math.max(1, v * barMaxH);
            const bx = px + i * (barW + 1.5);
            const by = y + barMaxH - bh;
            // Градиент по высоте: снизу тусклее
            ctx.fillStyle = 'rgba(80,220,120,' + (0.22 + v * 0.5).toFixed(3) + ')';
            ctx.fillRect(bx, by, barW, bh);
        }
        y += barMaxH + s.lineH * 0.7;

        // Строка состояния: время и аптайм
        const now = new Date();
        const pad = (n) => (n < 10 ? '0' + n : '' + n);
        label('чат', y);
        value(pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()), y);
        y += s.lineH * 0.82;
        label('аптайм', y);
        const upSec = Math.floor(t);
        const upH = Math.floor(upSec / 3600);
        const upM = Math.floor((upSec % 3600) / 60);
        const upS = upSec % 60;
        value(upH + ':' + pad(upM) + ':' + pad(upS), y);
        y += s.lineH * 0.82;

        y += s.lineH * 0.6;
        label('─ КАНАЛЫ ──────────────', y);
        y += s.lineH * 0.9;

        // Список каналов с индикаторами
        const chans = ['рендер', 'синхрон', 'кэш', 'шрифты'];
        for (let i = 0; i < chans.length; i++) {
            const live = Math.sin(t * 0.6 + i * 2.1) > -0.6;
            ctx.fillStyle = live ? 'rgba(150,255,180,0.95)' : 'rgba(110,150,110,0.55)';
            ctx.beginPath();
            ctx.arc(px + 2, y + s.fontSize * 0.36, 2.2, 0, SS.TAU);
            ctx.fill();
            ctx.fillStyle = 'rgba(95,215,135,0.65)';
            ctx.fillText(chans[i], px + 12, y);
            // Сдвигаем текст, чтобы кружок не лежал на букве
            ctx.save();
            ctx.fillStyle = live ? 'rgba(150,255,180,0.9)' : 'rgba(110,150,110,0.55)';
            ctx.fillText(live ? 'активен' : 'ожидание',
                px + panelW - ctx.measureText(live ? 'активен' : 'ожидание').width, y);
            ctx.restore();
            y += s.lineH * 0.8;        }

        ctx.restore();
    },

    /** Цвет по типу строки: обычный, яркий, дим, успех, ошибка. */
    toneColor(tone, text) {
        switch (tone) {
            case 'dim':
                return { main: 'rgba(70,190,105,0.45)', glow: 'rgba(40,140,70,0.12)' };
            case 'bright':
                return { main: 'rgba(190,255,205,0.95)', glow: 'rgba(90,230,130,0.25)' };
            case 'ok':
                return { main: 'rgba(120,235,150,0.85)', glow: 'rgba(60,190,100,0.20)' };
            case 'warn':
                return { main: 'rgba(235,225,120,0.9)', glow: 'rgba(190,170,60,0.18)' };
            case 'err':
                return { main: 'rgba(255,140,130,0.9)', glow: 'rgba(190,70,60,0.20)' };
            case 'active':
                return { main: 'rgba(150,255,175,0.95)', glow: 'rgba(70,210,110,0.24)' };
            default:
                return { main: 'rgba(105,215,135,0.78)', glow: 'rgba(50,160,85,0.16)' };
        }
    },

    updateTyping(s, dt) {
        /* Курсор */
        s.cursorTimer -= dt;
        if (s.cursorTimer <= 0) {
            s.cursorTimer = 0.5;
            s.cursorOn = !s.cursorOn;
        }

        /* Плавное докручивание прокрутки */
        s.scrollOffset += (0 - s.scrollOffset) * Math.min(1, dt * 10);

        /* Очередь: если пуста — генерируем новой порции */
        if (!s.pending || s.pending.length === 0) {
            this.generate(s);
        }

        /* Печать посимвольно */
        s.typeDelay -= dt;
        if (s.typeDelay > 0) return;

        const next = s.pending[0];
        if (s.current.length < next.text.length) {
            // Печатаем пачками: терминал должен заполняться в темпе, а не
            // по букве в секунду, иначе экран полминуты остаётся пустым
            const burst = 1 + Math.floor(s.random() * 4);
            s.current = next.text.slice(0, s.current.length + burst);
            s.typeDelay = 0.004 + s.random() * 0.012;
            return;
        }

        /* Строка напечатана — в список */
        s.lines.push({ text: next.text, tone: next.tone || 'normal' });
        s.current = '';
        s.pending.shift();
        s.typeDelay = 0.045 + s.random() * 0.09;

        /* Переполнение — прокрутка */
        if (s.lines.length > s.rows + 2) {
            s.lines.shift();
            s.scrollOffset = 1;
        }

        s.step++;
    },

    /** Генерирует следующую порцию «активности» терминала. */
    generate(s) {
        const r = s.random;
        const pick = (arr) => arr[Math.floor(r() * arr.length)];
        const hex = () => {
            let h = '';
            for (let i = 0; i < 4; i++) {
                let v = Math.floor(r() * 65536).toString(16).toUpperCase();
                while (v.length < 4) v = '0' + v;
                h += v;
            }
            return h;
        };
        const addr = () => '0x' + Math.floor(r() * 0xFFFFFF).toString(16).toUpperCase().padStart(6, '0');

        const kind = Math.floor(r() * 10);

        if (kind === 0) {
            // Команда и её вывод
            const cmds = ['status', 'sync --all', 'render --verbose', 'cache show', 'net check',
                'metrics dump', 'session info', 'config print', 'queue list'];
            this.queue(s, [
                { text: 'sd@dreams:~$ ' + pick(cmds), tone: 'bright' },
                { text: '  ' + pick(['готово', 'ok: 0 ошибок', 'синхронизировано', 'кэш чист']), tone: 'ok' }
            ]);
        } else if (kind === 1) {
            // Дамп памяти
            const rows = 2 + Math.floor(r() * 4);
            const arr = [{ text: 'sd@dreams:~$ mem dump ' + addr(), tone: 'bright' }];
            for (let i = 0; i < rows; i++) {
                arr.push({ text: '  ' + addr() + '  ' + hex(), tone: 'dim' });
            }
            this.queue(s, arr);
        } else if (kind === 2) {
            // Прогресс
            const pct = Math.floor(r() * 100);
            const barLen = 28;
            const filled = Math.round((barLen * pct) / 100);
            let bar = '';
            for (let i = 0; i < barLen; i++) bar += i < filled ? '#' : '.';
            this.queue(s, [
                { text: 'sd@dreams:~$ build --release', tone: 'bright' },
                { text: '  [' + bar + '] ' + pct + '%', tone: pct === 100 ? 'ok' : 'normal' }
            ]);
        } else if (kind === 3) {
            // Метрики
            this.queue(s, [
                { text: 'sd@dreams:~$ metrics', tone: 'bright' },
                { text: '  fps        ' + (55 + Math.floor(r() * 5)), tone: 'normal' },
                { text: '  frame      ' + (6 + r() * 6).toFixed(2) + ' ms', tone: 'normal' },
                { text: '  memory     ' + (120 + Math.floor(r() * 300)) + ' MB', tone: 'normal' },
                { text: '  uptime     ' + Math.floor(r() * 900) + ' s', tone: 'dim' }
            ]);
        } else if (kind === 4) {
            // Предупреждение
            this.queue(s, [
                { text: 'warn: ' + pick([
                    'медленный кадр 34 ms, снижаю качество',
                    'кэш шрифтов устарел, пересборка',
                    'буфер глубины переполнен',
                    'слишком много слоёв, оптимизация'
                ]), tone: 'warn' }
            ]);
        } else if (kind === 5) {
            // Ошибка (изредка) и восстановление
            this.queue(s, [
                { text: 'err: ' + pick([
                    'таймаут связи с рендерером',
                    'не найдена текстура #' + Math.floor(r() * 999),
                    'сбой кадра, пропуск'
                ]), tone: 'err' },
                { text: '  retry: ' + pick(['ok', 'успешно', 'восстановлено']), tone: 'ok' }
            ]);
        } else if (kind === 6) {
            // Пустая строка и короткая заметка
            this.queue(s, [
                { text: '', tone: 'dim' },
                { text: '# ' + pick([
                    'кадр ' + (1000 + Math.floor(r() * 9000)),
                    'слой ' + Math.floor(r() * 12) + ' активен',
                    'палитра загружена',
                    'рендер идёт ровно'
                ]), tone: 'dim' }
            ]);
        } else if (kind === 7) {
            // Псевдо-компиляция — без повторов, каждая строка уникальна
            const stages = ['компиляция шейдера', 'загрузка частиц', 'построение сетки',
                'расчёт градиентов', 'сборка слоёв', 'подготовка палитры'];
            const n = 2 + Math.floor(r() * 3);
            const used = {};
            const arr = [{ text: 'sd@dreams:~$ render --scene ' + pick(['stars', 'aurora', 'matrix', 'lava']), tone: 'bright' }];
            for (let i = 0; i < n; i++) {
                let stage = pick(stages);
                let guard = 0;
                while (used[stage] && guard++ < 10) stage = pick(stages);
                used[stage] = 1;
                arr.push({ text: '  ' + stage + ' ...... ok', tone: 'ok' });
            }
            arr.push({ text: '  готово за ' + (12 + Math.floor(r() * 90)) + ' ms', tone: 'normal' });
            this.queue(s, arr);
        } else if (kind === 8) {
            // Дамп сетевого статуса
            this.queue(s, [
                { text: 'sd@dreams:~$ net status', tone: 'bright' },
                { text: '  link        up', tone: 'ok' },
                { text: '  latency     ' + (8 + Math.floor(r() * 40)) + ' ms', tone: 'normal' },
                { text: '  packets     ' + Math.floor(r() * 100000), tone: 'dim' }
            ]);
        } else {
            // Просто строка приглашения
            this.queue(s, [{ text: 'sd@dreams:~$ ' + pick(['ls', 'pwd', 'date', 'whoami', 'echo ok']), tone: 'bright' }]);
        }
    }
});
