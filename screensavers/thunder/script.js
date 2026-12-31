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
/* Thunder — гроза над долиной.
 *
 * Идея прежней версии — дождь и молнии — цела. Но грозе нужно место,
 * и оно здесь есть: тяжёлые клубящиеся тучи, последний свет заката
 * у горизонта, силуэт холмов с лесом и тёмная вода внизу, где
 * вспышка оставляет мутное отражение. Вспышка вытаскивает из
 * темноты то, чего в кадре не было видно — в этом вся суть грозы.
 *
 * Тучи не полосами, а клубами: каждый слой собран из десятков
 * мягких радиальных пятен разного размера. Полосы-градиенты сразу
 * выдают «нарисованность», клубы — нет.
 *
 * Молния:
 *  - основной канал идёт вниз шагами, боковое смещение — сумма
 *    крупного и мелкого шума, поэтому линия дрожит неравномерно;
 *  - от случайных узлов отходят короткие ветви;
 *  - дерево перестраивается только на удар, рисование — полилиния.
 *
 * Вспышка двойная: быстрый основной импульс плюс долгий хвост.
 * Между ударами в тучах всё равно тлеет зарево — благодаря ему кадр
 * живой в любой момент, а не только в кадре удара.
 */
SS.start({
    title: 'Thunder',

    init(s) {
        s.random = SS.rng(4141);
        s.noise = SS.makeNoise(9137);
        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.rain.length) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Клубы туч. Три слоя: высокий тяжёлый, средний и низкий.
         * Оттенок у всех один — холодный сине-серый. Тёплым нижние
         * клубы делает не сдвиг hue (HSL-переход 228→20 идёт через
         * зелёный), а отдельный аддитивный подсвет снизу. */
        s.puffs = [];
        const layers = [
            { y: [0.02, 0.30], l: 8, s: 24, count: 22, size: [0.20, 0.40], warm: 0 },
            { y: [0.12, 0.40], l: 12, s: 22, count: 22, size: [0.16, 0.32], warm: 0.15 },
            { y: [0.24, 0.50], l: 16, s: 20, count: 18, size: [0.12, 0.26], warm: 0.45 }
        ];
        for (let li = 0; li < layers.length; li++) {
            const L = layers[li];
            for (let i = 0; i < L.count; i++) {
                s.puffs.push({
                    x: r(),
                    y: L.y[0] + r() * (L.y[1] - L.y[0]),
                    r: (L.size[0] + r() * (L.size[1] - L.size[0])) * Math.max(w, h) * 0.5,
                    l: L.l * (0.7 + r() * 0.7),
                    sat: L.s,
                    a: 0.60 + r() * 0.35,
                    warm: L.warm * (0.6 + r() * 0.6),
                    drift: (r() - 0.5) * 0.012,
                    ph: r() * SS.TAU
                });
            }
        }
        /* Порядок: сначала крупные дальние (они сверху), потом мелкие */
        s.puffs.sort((a, b) => b.r - a.r);

        /* Дождь: у каждой капли есть z (глубина) */
        s.rain = [];
        const drops = Math.round(SS.clamp((w * h) / 1600, 280, 560));
        for (let i = 0; i < drops; i++) {
            s.rain.push(this.newDrop(s, true));
        }

        /* Холмы и лес по гребню */
        s.hills = [
            this.buildRidge(s, 0.735, 0.048, 1.2, 7.1),
            this.buildRidge(s, 0.800, 0.040, 1.9, 23.4)
        ];

        /* Лес: тонкие силуэты на гребне. Небольшие — это дальний план,
         * у горизонта, поэтому деревья мельче, чем кажется руке. */
        s.trees = [];
        for (let i = 0; i < 90; i++) {
            s.trees.push({
                x: r() * w,
                hh: h * (0.010 + Math.pow(r(), 1.6) * 0.028),
                ww: w * (0.0016 + r() * 0.0026),
                lean: (r() - 0.5) * 0.4,
                ph: r() * SS.TAU,
                depth: r()
            });
        }
        s.trees.sort((a, b) => a.depth - b.depth);

        /* Состояние грозы */
        s.bolt = null;
        s.boltLife = 0;
        s.boltMax = 1;
        s.nextStrike = 0.5;
        s.flash = 0;
        s.sheet = 0.35;
        s.sheetPhase = 0;
        s.thunder = 0;
        s.strikeX = w * 0.5;
    },

    newDrop(s, initial) {
        const { w, h } = s;
        const r = s.random;
        const z = 0.25 + Math.pow(r(), 0.8) * 0.9;
        return {
            x: r() * (w + w * 0.3) - w * 0.15,
            y: initial ? r() * h : -h * (0.1 + r() * 0.5),
            z: z,
            /* Ближние капли летят быстрее — перспектива */
            v: h * (0.55 + z * 1.35),
            len: h * (0.018 + z * 0.055)
        };
    },

    buildRidge(s, baseY, amp, freq, seed) {
        const { w, h } = s;
        const n = s.noise;
        const steps = 56;
        const pts = [];
        for (let i = 0; i <= steps; i++) {
            const u = i / steps;
            const big = n(seed + u * freq * 2.1, seed * 0.6);
            const small = n(seed * 2.7 + u * freq * 7.3, seed + 4);
            pts.push({
                x: u * w,
                y: h * (baseY - (big - 0.5) * amp * 2 - (small - 0.5) * amp * 0.5)
            });
        }
        return pts;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        this.updateStorm(s, dt, t);
        this.drawSky(s, t);
        this.drawClouds(s, t);
        this.drawHills(s, t);
        this.drawBolt(s, t);
        this.drawRain(s, dt, t);
        this.drawWater(s, t);
        SS.vignette(ctx, w, h, 0.78);
    },

    /* ---------------------------------------------------------------- */
    /* Логика грозы                                                      */
    /* ---------------------------------------------------------------- */

    updateStorm(s, dt, t) {
        /* Зарево внутри туч: медленно гуляет, никогда не гаснет до нуля.
         * Именно оно держит кадр живым между ударами. */
        s.sheetPhase += dt * 0.45;
        s.sheet = 0.22 + 0.20 * (0.5 + 0.5 * Math.sin(s.sheetPhase * 1.7))
            + 0.12 * (0.5 + 0.5 * Math.sin(s.sheetPhase * 4.3 + 2.1));

        s.nextStrike -= dt;
        if (s.nextStrike <= 0) this.strike(s);

        if (s.boltLife > 0) {
            s.boltLife -= dt;
            if (s.boltLife <= 0) {
                s.bolt = null;
                s.boltLife = 0;
            }
        }

        s.flash = Math.max(0, s.flash - dt * 3.2);
        s.thunder = Math.max(0, s.thunder - dt * 1.2);
    },

    strike(s) {
        const { w, h } = s;
        const r = s.random;
        const n = s.noise;

        /* Точка выхода из тучи — где-то в верхней трети */
        const startX = w * (0.16 + r() * 0.68);
        const startY = h * (0.06 + r() * 0.18);
        const groundY = h * (0.72 + r() * 0.06);

        /* Основной канал: вниз шагами, смещение — сумма крупного и
         * мелкого шума, чтобы линия дрожала неравномерно. */
        const main = [{ x: startX, y: startY }];
        let x = startX;
        const steps = 26;
        for (let i = 1; i <= steps; i++) {
            const k = i / steps;
            const drift = (n(startX * 0.004 + i * 0.9, 3.3) - 0.5) * w * 0.10;
            const jitter = (n(startX * 0.02 + i * 3.1, 8.8) - 0.5) * w * 0.026;
            x += drift * (1 - k * 0.55) + jitter;
            main.push({ x: x, y: startY + (groundY - startY) * k });
        }

        /* Ветви от случайных узлов канала */
        const branches = [];
        const bcount = 3 + Math.floor(r() * 4);
        for (let b = 0; b < bcount; b++) {
            const idx = 3 + Math.floor(r() * (main.length - 7));
            const from = main[idx];
            const dir = r() < 0.5 ? -1 : 1;
            const bpts = [{ x: from.x, y: from.y }];
            let bx = from.x;
            let by = from.y;
            const blen = 3 + Math.floor(r() * 6);
            for (let i = 1; i <= blen; i++) {
                bx += dir * w * (0.006 + r() * 0.020);
                by += h * (0.007 + r() * 0.018);
                bpts.push({ x: bx, y: by });
            }
            branches.push(bpts);
        }

        s.bolt = { main: main, branches: branches };
        s.boltMax = 3.4 + r() * 1.2;
        s.boltLife = s.boltMax;
        s.flash = 1;
        s.thunder = 1;
        s.strikeX = startX;
        /* Разряд длится дольше паузы между ними: для заставки это
         * верно — экран должен читаться с любого кадра, а не ждать
         * редкого события. */
        s.nextStrike = 0.5 + r() * 0.9;
    },

    /* ---------------------------------------------------------------- */
    /* Небо                                                              */
    /* ---------------------------------------------------------------- */

    drawSky(s, t) {
        const { ctx, w, h } = s;

        /* Тяжёлое небо: у горизонта остаток заката, выше — почти
         * чёрная синева. Фон здесь — главный источник цвета. */
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.82);
        sky.addColorStop(0, 'hsl(230, 30%, 6%)');
        sky.addColorStop(0.30, 'hsl(228, 28%, 9%)');
        sky.addColorStop(0.55, 'hsl(232, 24%, 14%)');
        sky.addColorStop(0.78, 'hsl(22, 30%, 20%)');
        sky.addColorStop(1, 'hsl(30, 38%, 26%)');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Закат: широкое тёплое свечение у горизонта справа.
         * Тёплое и холодное в одном кадре — картинка сразу перестаёт
         * быть просто «ночной синевой». */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const duskX = w * 0.72;
        const duskY = h * 0.755;
        SS.glow(ctx, duskX, duskY, Math.max(w, h) * 0.62, 'rgba(255,146,86,0.95)', 0.16);
        SS.glow(ctx, duskX, duskY, Math.max(w, h) * 0.28, 'rgba(255,190,130,0.95)', 0.14);
        ctx.restore();

        /* Свет молнии: холодная заливка. Плюс постоянное зарево
         * клубящихся туч. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const sheetX = w * (0.5 + 0.28 * Math.sin(t * 0.19));
        SS.glow(ctx, sheetX, h * 0.16, Math.max(w, h) * 0.72, 'rgba(120,155,215,0.95)', s.sheet * 0.12);
        if (s.flash > 0.01) {
            const flX = s.strikeX;
            SS.glow(ctx, flX, h * 0.10, Math.max(w, h) * 1.0, 'rgba(170,200,255,0.95)', s.flash * 0.24);
            SS.glow(ctx, flX, h * 0.10, Math.max(w, h) * 0.38, 'rgba(210,225,255,0.95)', s.flash * 0.22);
        }
        ctx.restore();
    },

    drawClouds(s, t) {
        const { ctx, w, h } = s;

        /* Свет вспышки и зарево — общий множитель для всех клубов */
        const lift = 0.55 + s.sheet * 1.5 + s.flash * 2.6;

        ctx.save();
        for (let i = 0; i < s.puffs.length; i++) {
            const p = s.puffs[i];
            /* Клубы медленно ползут — гроза дышит */
            const px = ((p.x + p.drift * t * 0.1) % 1.2 - 0.1) * w;
            const py = (p.y + 0.006 * Math.sin(t * 0.13 + p.ph)) * h;
            const r = p.r;

            /* Цвет держим в холодной синеве. Тепло добавляет не hue,
             * а отдельный слой подсветки в drawCloudGlow. */
            const hue = 226 + p.warm * 4;
            const light = Math.min(48, p.l * lift * (0.8 + p.warm * 0.25));
            const a = SS.clamp(p.a * (0.55 + s.sheet * 0.45 + s.flash * 0.35), 0, 1);

            const g = ctx.createRadialGradient(px, py, 0, px, py, r);
            g.addColorStop(0, SS.hsl(hue, p.sat, light, a));
            g.addColorStop(0.45, SS.hsl(hue, p.sat, light * 0.78, a * 0.78));
            g.addColorStop(0.78, SS.hsl(hue + 2, p.sat * 0.9, light * 0.48, a * 0.32));
            g.addColorStop(1, SS.hsl(hue + 4, p.sat * 0.8, light * 0.3, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(px, py, r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Нижняя кромка туч: подсвечена закатом снизу. Рисуем не
         * линией, а мягким горизонтальным градиентом в узкой полосе —
         * линия дала бы жёсткий контур «нарисованного облака». */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Тёплый подсвет снизу: закат бьёт в нижние клубы туч.
         * Здесь hue честно смещается в оранжевый — на аддитивном
         * слое это даёт оранжевый, а не зелёный. */
        const warmY = h * 0.44;
        const wg = ctx.createRadialGradient(
            w * 0.72, warmY, 0,
            w * 0.72, warmY, Math.max(w, h) * 0.66
        );
        wg.addColorStop(0, 'rgba(255,140,80,' + (0.075 + s.flash * 0.10).toFixed(3) + ')');
        wg.addColorStop(0.4, 'rgba(230,110,70,' + (0.035 + s.flash * 0.06).toFixed(3) + ')');
        wg.addColorStop(1, 'rgba(200,90,60,0)');
        ctx.fillStyle = wg;
        /* Заливаем весь кадр: узкий прямоугольник дал бы видимую
         * границу там, где градиент ещё не догорел до нуля. */
        ctx.fillRect(0, 0, w, h);

        const edge = h * 0.50;
        const eg = ctx.createLinearGradient(0, edge - h * 0.14, 0, edge + h * 0.16);
        eg.addColorStop(0, 'rgba(255,150,90,0)');
        eg.addColorStop(0.5, 'rgba(255,165,105,' + (0.020 + s.flash * 0.07).toFixed(3) + ')');
        eg.addColorStop(1, 'rgba(255,170,110,0)');
        ctx.fillStyle = eg;
        ctx.fillRect(0, edge - h * 0.14, w, h * 0.30);
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Земля                                                             */
    /* ---------------------------------------------------------------- */

    drawHills(s, t) {
        const { ctx, w, h } = s;

        /* Дальний хребет светлее, ближний почти чёрный */
        for (let i = 0; i < s.hills.length; i++) {
            const pts = s.hills[i];
            ctx.beginPath();
            ctx.moveTo(0, h);
            ctx.lineTo(pts[0].x, pts[0].y);
            for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
            ctx.lineTo(w, h);
            ctx.closePath();
            ctx.fillStyle = i === 0
                ? SS.hsl(228, 26, 13 + s.flash * 10 + s.sheet * 3, 1)
                : SS.hsl(232, 30, 6 + s.flash * 8 + s.sheet * 2, 1);
            ctx.fill();
        }

        /* Лес на гребне: ствол плюс крона из трёх ярусов. Крона узкая
         * и слегка наклонена — ель, а не осколок. */
        ctx.save();
        ctx.fillStyle = SS.hsl(232, 32, 4 + s.flash * 7, 0.96);
        for (let i = 0; i < s.trees.length; i++) {
            const tr = s.trees[i];
            const sway = Math.sin(t * 0.9 + tr.ph) * tr.ww * 3 + s.thunder * tr.ww * 3;
            /* Деревья растут по профилю дальнего хребта: берём высоту
             * гребня в этой точке, а не плоскую линию. */
            const idx = Math.min(s.hills[0].length - 1, Math.round((tr.x / w) * (s.hills[0].length - 1)));
            const baseY = s.hills[0][idx].y + h * 0.004;

            /* Ствол */
            ctx.fillRect(tr.x - tr.ww * 0.22, baseY - tr.hh, tr.ww * 0.44, tr.hh);

            /* Крона: три наложенных треугольника, каждый уже и выше
             * предыдущего — так силуэт читается как ель. */
            for (let tier = 0; tier < 3; tier++) {
                const k = tier / 3;
                const yBot = baseY - tr.hh * k * 0.62;
                const yTop = baseY - tr.hh * (0.55 + k * 0.45);
                const half = tr.ww * (2.6 - k * 1.3);
                ctx.beginPath();
                ctx.moveTo(tr.x - half, yBot);
                ctx.lineTo(tr.x + half, yBot);
                ctx.lineTo(tr.x + sway * (1 - k), yTop);
                ctx.closePath();
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Молния                                                            */
    /* ---------------------------------------------------------------- */

    drawBolt(s, t) {
        if (!s.bolt || s.boltLife <= 0) return;
        const { ctx, w, h } = s;

        /* Форма вспышки: основной импульс рвётся в начале, дальше
         * тянется хвост. Внутри хвоста — мерцание, как у настоящего
         * разряда, где импульсов несколько подряд. */
        const k = SS.clamp(s.boltLife / s.boltMax, 0, 1);
        const main = Math.pow(k, 0.40);
        const flick = 0.74 + 0.26 * Math.sin(t * 58);
        const a = main * flick;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const drawPath = (pts) => {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        };

        /* Три слоя: широкий туманный, средний голубой, тонкий белый.
         * Слои дают свечение без ctx.filter — тот в кадре слишком дорог. */
        const widths = [13, 5.0, 1.6];
        const alphas = [0.06, 0.34, 0.95];
        const colors = ['hsla(210,90%,72%,', 'hsla(200,95%,82%,', 'hsla(195,100%,97%,'];

        for (let layer = 0; layer < 3; layer++) {
            const alpha = alphas[layer] * a;
            if (alpha < 0.004) continue;
            ctx.strokeStyle = colors[layer] + alpha.toFixed(3) + ')';
            ctx.lineWidth = widths[layer];

            drawPath(s.bolt.main);
            ctx.stroke();

            ctx.lineWidth = widths[layer] * 0.5;
            for (let b = 0; b < s.bolt.branches.length; b++) {
                drawPath(s.bolt.branches[b]);
                ctx.stroke();
            }
        }
        ctx.restore();

        /* Свет у земли: точка удара светится ярче всего */
        const tip = s.bolt.main[s.bolt.main.length - 1];
        SS.glow(ctx, tip.x, tip.y, Math.min(w, h) * 0.34 * (0.4 + a),
            'rgba(180,210,255,0.95)', a * 0.36);
    },

    /* ---------------------------------------------------------------- */
    /* Дождь                                                             */
    /* ---------------------------------------------------------------- */

    drawRain(s, dt, t) {
        const { ctx, w, h } = s;

        ctx.save();
        ctx.lineCap = 'round';
        /* Две корзины по глубине: один стиль на корзину дешевле, чем
         * смена цвета на каждую каплю. */
        for (let bucket = 0; bucket < 2; bucket++) {
            ctx.beginPath();
            for (let i = 0; i < s.rain.length; i++) {
                const d = s.rain[i];
                if ((d.z > 0.72) !== (bucket === 1)) continue;

                /* Косой дождь: ветер сносит каплю влево-вниз */
                d.y += d.v * dt;
                d.x -= d.v * 0.24 * dt;

                if (d.y > h + d.len || d.x < -w * 0.25) {
                    s.rain[i] = this.newDrop(s, false);
                    continue;
                }

                const slant = d.len * 0.24;
                ctx.moveTo(d.x, d.y);
                ctx.lineTo(d.x + slant, d.y - d.len);
            }
            ctx.strokeStyle = bucket === 1
                ? 'hsla(198, 70%, 88%, ' + (0.20 + s.flash * 0.34).toFixed(3) + ')'
                : 'hsla(202, 62%, 82%, ' + (0.085 + s.flash * 0.18).toFixed(3) + ')';
            ctx.lineWidth = bucket === 1 ? 1.25 : 0.7;
            ctx.stroke();
        }
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Вода внизу: отражение и рябь                                       */
    /* ---------------------------------------------------------------- */

    drawWater(s, t) {
        const { ctx, w, h } = s;
        const waterY = h * 0.845;

        /* Вода темнее неба, но не чёрная: там живёт отражение */
        const g = ctx.createLinearGradient(0, waterY, 0, h);
        g.addColorStop(0, SS.hsl(228, 30, 12 + s.flash * 12 + s.sheet * 3, 0.94));
        g.addColorStop(0.45, SS.hsl(232, 34, 6 + s.flash * 7, 0.97));
        g.addColorStop(1, 'hsl(236, 38%, 2%)');
        ctx.fillStyle = g;
        ctx.fillRect(0, waterY, w, h - waterY);

        /* Отражение вспышки: мутная вертикальная колонна под молнией.
         * Не зеркало — вода её рвёт. Края гасим радиальным пятном:
         * прямоугольная заливка дала бы видимые вертикальные границы. */
        if (s.flash > 0.02) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const rx = s.strikeX;
            const colH = h - waterY;
            ctx.translate(rx, waterY);
            ctx.scale(0.42, 1);
            const rg = ctx.createRadialGradient(0, colH * 0.35, 0, 0, colH * 0.35, colH * 0.95);
            rg.addColorStop(0, 'rgba(180,210,255,' + (s.flash * 0.30).toFixed(3) + ')');
            rg.addColorStop(0.45, 'rgba(140,180,240,' + (s.flash * 0.10).toFixed(3) + ')');
            rg.addColorStop(1, 'rgba(120,160,220,0)');
            ctx.fillStyle = rg;
            ctx.beginPath();
            ctx.arc(0, colH * 0.35, colH * 0.95, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }

        /* Тёплое отражение заката на воде — второе пятно света
         * в нижней части кадра, чтобы низ не был провалом. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.72, waterY + h * 0.02, w * 0.30, 'rgba(255,150,90,0.95)', 0.055);
        ctx.restore();

        /* Рябь: редкие светлые штрихи, дрожащие во времени. Именно
         * штрихи, а не сплошные линии через весь кадр: непрерывные
         * линии читаются как сканлайны, а не как вода. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let i = 0; i < 54; i++) {
            /* Псевдослучайное, но постоянное размещение */
            const sx = ((i * 173.3) % w);
            const depth = Math.abs(Math.sin(i * 21.7));
            const yy = waterY + (h - waterY) * (0.06 + depth * 0.86);
            const len = w * (0.012 + depth * 0.055);
            const ph = i * 1.93;
            const drift = Math.sin(t * 0.8 + ph) * w * 0.012;
            const a = (0.06 + s.flash * 0.20) * (1 - depth * 0.35);

            ctx.beginPath();
            ctx.moveTo(sx + drift, yy);
            ctx.lineTo(sx + drift + len, yy + Math.sin(t * 1.6 + ph) * 2);
            ctx.strokeStyle = 'hsla(200, 58%, 84%, ' + a.toFixed(3) + ')';
            ctx.lineWidth = 0.8 + depth * 1.4;
            ctx.stroke();
        }
        ctx.restore();

        /* Отражение леса и берега: тёмные штрихи у кромки воды.
         * Без них вода — просто градиентная плашка. */
        ctx.save();
        ctx.globalAlpha = 0.26;
        ctx.strokeStyle = 'hsla(232, 34%, 5%, 0.9)';
        for (let i = 0; i < 60; i++) {
            const x = (i / 60) * w + Math.sin(i * 3.7) * w * 0.008;
            const len = (h - waterY) * (0.05 + 0.16 * Math.abs(Math.sin(i * 2.3)));
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(x, waterY + 2);
            ctx.lineTo(x + Math.sin(t * 0.6 + i) * w * 0.004, waterY + 2 + len);
            ctx.stroke();
        }
        ctx.restore();
    }
});
