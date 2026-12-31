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
/* Volcano — извержение вулкана ночью.
 *
 * Слои (сзади вперёд):
 *   1. ночное небо: градиент + звёзды + низкие пепловые облака
 *   2. зарево, жерло, бомбы и потоки лавы — на offscreen-слое половинного разрешения
 *   3. дальний хребет (размытый, приглушённый) — глубина
 *   4. главный конус с кратером и раскалённой кромкой
 *   5. столб пепла: пыхи, подсвеченные снизу кратером
 *   6. бомбы с хвостами, потоки по склону
 *   7. искры и оседающий пепел на переднем плане
 *   8. земля с зерном и виньетка
 *
 * Свет: единственный источник — кратер. Всё остальное его отражает.
 */
SS.start({
    title: 'Volcano',

    init(s) {
        s.noise = SS.makeNoise(9081);
        s.random = SS.rng(4711);

        // Offscreen-слой свечения: половинное разрешение
        s.gw = Math.max(2, Math.round(s.w / 2));
        s.gh = Math.max(2, Math.round(s.h / 2));
        s.glowCv = document.createElement('canvas');
        s.glowCv.width = s.gw;
        s.glowCv.height = s.gh;
        s.glowCtx = s.glowCv.getContext('2d');

        s.groundY = s.h * 0.86;
        s.cx = s.w * 0.44;
        s.peakY = s.h * 0.36;
        s.craterW = Math.min(s.w * 0.072, s.h * 0.12);

        // Профиль главного конуса: куски с контрфорсами, а не гладкий треугольник
        s.ridge = [];
        const step = 4;
        for (let x = -step; x <= s.w + step; x += step) {
            const dx = Math.abs(x - s.cx);
            let y;
            if (dx < s.craterW) {
                const k = dx / s.craterW;
                y = s.peakY + (1 - k * k) * s.h * 0.03;
            } else {
                const t = (dx - s.craterW) / (s.w * 0.58);
                const base = s.peakY + Math.pow(t, 0.78) * (s.groundY - s.peakY) * 1.04;
                const rough = (s.noise.fbm(x * 0.0055, 5.5, 5, 2.15, 0.52) - 0.5) * s.h * 0.09;
                const spur = Math.sin(x * 0.0075 + 0.9) * s.h * 0.026;
                const notch = Math.pow(Math.abs(Math.sin(x * 0.0125)), 6) * s.h * 0.012;
                y = base + (rough + spur) * Math.pow(t, 0.7) - notch * t;
            }
            s.ridge.push({ x: x, y: Math.min(y, s.groundY) });
        }

        // Дальний хребет — вторая гряда за конусом
        s.farRidge = [];
        for (let x = -step; x <= s.w + step; x += step) {
            const n = s.noise.fbm(x * 0.0022, 31.7, 4, 2.1, 0.52);
            const n2 = s.noise.fbm(x * 0.008, 71.3, 3, 2.3, 0.4);
            const y = s.groundY - Math.pow(n * 0.7 + n2 * 0.3, 1.5) * s.h * 0.26 - s.h * 0.02;
            s.farRidge.push({ x: x, y: y });
        }

        // Бомбы лавы
        s.bombs = [];
        for (let i = 0; i < 190; i++) {
            s.bombs.push(this.spawnBomb(s, s.random() * 1.8));
        }

        // Пыхи пепла
        s.puffs = [];
        for (let i = 0; i < 110; i++) {
            s.puffs.push({
                life: s.random(),
                speed: 0.05 + s.random() * 0.11,
                dx: (s.random() - 0.5) * 1.6,
                drift: (s.random() - 0.5) * 0.7,
                size: 0.55 + s.random() * 1.6,
                shade: s.random(),
                wobble: s.random() * SS.TAU
            });
        }

        // Искры, вылетающие вверх из жерла
        s.sparks = [];
        for (let i = 0; i < 260; i++) {
            s.sparks.push(this.spawnSpark(s, s.random()));
        }

        // Пепел, медленно оседающий в воздухе
        s.ash = [];
        for (let i = 0; i < 420; i++) {
            s.ash.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.4 + s.random() * 1.6,
                vy: 8 + s.random() * 26,
                vx: -10 - s.random() * 22,
                phase: s.random() * SS.TAU
            });
        }

        // Потоки лавы: сползают по видимой грани конуса, от жерла вниз
        s.flows = [];
        const branches = [
            { dir: -1, reach: 0.20, drop: 0.62, wob: 1.0 },
            { dir: 1, reach: 0.17, drop: 0.50, wob: 1.5 },
            { dir: -1, reach: 0.09, drop: 0.34, wob: 2.3 },
            { dir: 1, reach: 0.11, drop: 0.40, wob: 0.6 }
        ];
        for (let k = 0; k < branches.length; k++) {
            const br = branches[k];
            const pts = [];
            const startX = s.cx + br.dir * s.craterW * (0.5 + k * 0.14);
            const N = 26;
            for (let i = 0; i <= N; i++) {
                const p = i / N;
                // x уходит вбок медленнее, y падает быстрее — поток стекает по грани
                const x = startX + br.dir * Math.pow(p, 1.15) * s.w * br.reach;
                const y = s.peakY + Math.pow(p, 0.78) * (s.groundY - s.peakY) * br.drop;
                pts.push({
                    x: x + Math.sin(p * 9 + br.wob * 4) * s.w * 0.005 * p,
                    y: y,
                    p: p
                });
            }
            s.flows.push({ pts: pts, phase: k * 1.7, width: 1 - k * 0.1 });
        }
    },

    spawnBomb(s, delay) {
        const r = s.random;
        return {
            x: s.cx + (r() - 0.5) * s.craterW * 1.6,
            y: s.peakY + s.h * 0.008,
            vx: (r() - 0.5) * s.w * 0.26,
            vy: -s.h * (0.40 + r() * 0.62),
            r: 1.4 + r() * 4.2,
            life: -delay * 0.22,
            maxLife: 1.5 + r() * 1.6,
            hot: r()
        };
    },

    spawnSpark(s, life) {
        return {
            x: s.cx + (s.random() - 0.5) * s.craterW * 1.9,
            y: s.peakY + s.random() * s.h * 0.01,
            vx: (s.random() - 0.5) * 70,
            vy: -70 - s.random() * 190,
            r: 0.5 + s.random() * 2.2,
            life: life,
            rate: 0.16 + s.random() * 0.4
        };
    },

    frame(s) {
        const { ctx, w, h } = s;

        this.drawSky(s);
        this.drawFarRidge(s);
        this.buildGlow(s);
        this.blitGlow(s);
        this.drawMountain(s);
        this.drawFlows(s);
        this.drawPuffs(s);
        this.drawBombs(s);
        this.drawSparks(s);
        this.drawAsh(s);
        SS.vignette(ctx, w, h, 0.82);
    },

    drawSky(s) {
        const { ctx, w, h } = s;
        const sky = ctx.createLinearGradient(0, 0, 0, s.groundY);
        sky.addColorStop(0, '#05060f');
        sky.addColorStop(0.18, '#0a0b1c');
        sky.addColorStop(0.36, '#101021');
        sky.addColorStop(0.54, '#1a1022');
        sky.addColorStop(0.72, '#2a1520');
        sky.addColorStop(0.88, '#3a1b16');
        sky.addColorStop(1, '#48200f');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, s.groundY);

        // Холодная дымка справа — там воздух не подсвечен кратером
        const cool = ctx.createRadialGradient(w * 0.92, h * 0.12, 0, w * 0.92, h * 0.12, w * 0.55);
        cool.addColorStop(0, 'rgba(46,62,104,0.22)');
        cool.addColorStop(0.55, 'rgba(32,40,72,0.10)');
        cool.addColorStop(1, 'rgba(20,24,48,0)');
        ctx.fillStyle = cool;
        ctx.fillRect(0, 0, w, s.groundY);

        // Звёзды в верхней трети — там воздух ещё чистый
        ctx.save();
        const starN = 90;
        for (let i = 0; i < starN; i++) {
            const sx = ((i * 197.3) % 1) * 0 + (i * 79.7) % w;
            const sy = ((i * 37.1) % (h * 0.34));
            const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(s.t * 0.9 + i));
            const a = tw * 0.5 * (1 - sy / (h * 0.4));
            if (a <= 0.02) continue;
            ctx.fillStyle = 'rgba(206,214,240,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(sx, sy, 0.6 + (i % 3) * 0.35, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // Низкие пепловые облака, подсвеченные от кратера снизу
        ctx.save();
        for (let i = 0; i < 22; i++) {
            const ny = 0.03 + (i / 22) * 0.72;
            const y = h * ny;
            const cw = w * (0.30 + Math.sin(i * 2.1) * 0.2);
            const x = ((i * 173 + s.t * (2 + (i % 3))) % (w + cw)) - cw * 0.5;
            const lit = Math.pow(ny, 2.2);
            const a = 0.05 + lit * 0.11 + 0.02 * Math.sin(i * 1.7 + s.t * 0.24);
            const g = ctx.createLinearGradient(0, y - h * 0.05, 0, y + h * 0.08);
            g.addColorStop(0, 'rgba(48,30,46,0)');
            g.addColorStop(0.55, 'rgba(' + Math.round(56 + lit * 70) + ',' + Math.round(30 + lit * 24) + ',' + Math.round(44 + lit * 8) + ',' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(' + Math.round(120 + lit * 90) + ',' + Math.round(46 + lit * 22) + ',26,' + (a * 0.9).toFixed(3) + ')');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.ellipse(x, y, cw * 0.5, h * 0.05, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawFarRidge(s) {
        const { ctx, w, h } = s;
        ctx.beginPath();
        ctx.moveTo(-10, s.groundY + 4);
        for (let i = 0; i < s.farRidge.length; i++) ctx.lineTo(s.farRidge[i].x, s.farRidge[i].y);
        ctx.lineTo(w + 10, s.groundY + 4);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, h * 0.45, 0, s.groundY);
        g.addColorStop(0, 'rgba(34,22,34,0.92)');
        g.addColorStop(1, 'rgba(14,9,16,0.96)');
        ctx.fillStyle = g;
        ctx.fill();
    },

    /** Всё свечение рисуется на половинном слое: зарево, жерло, бомбы, потоки. */
    buildGlow(s) {
        const { glowCtx, gw, gh, w, h, t } = s;
        const kx = gw / w;
        const ky = gh / h;
        const breathe = 0.70 + 0.30 * Math.sin(t * 0.40) + 0.10 * Math.sin(t * 1.11);

        glowCtx.clearRect(0, 0, gw, gh);
        glowCtx.globalCompositeOperation = 'lighter';

        // Общее зарево за горой
        const z = glowCtx.createRadialGradient(
            s.cx * kx, (s.peakY + h * 0.05) * ky, 0,
            s.cx * kx, (s.peakY + h * 0.05) * ky, w * 0.55 * kx
        );
        z.addColorStop(0, 'rgba(255,138,48,' + (0.44 * breathe).toFixed(3) + ')');
        z.addColorStop(0.30, 'rgba(226,76,26,' + (0.22 * breathe).toFixed(3) + ')');
        z.addColorStop(0.62, 'rgba(140,38,26,' + (0.10 * breathe).toFixed(3) + ')');
        z.addColorStop(1, 'rgba(60,16,14,0)');
        glowCtx.fillStyle = z;
        glowCtx.fillRect(0, 0, gw, gh);

        // Раскалённое жерло
        SS.glow(glowCtx, s.cx * kx, s.peakY * ky, s.craterW * 2.6 * kx,
            'rgba(255,150,60,' + (0.75 * breathe).toFixed(3) + ')', 0.9);
        SS.glow(glowCtx, s.cx * kx, (s.peakY - h * 0.006) * ky, s.craterW * 1.15 * kx,
            'rgba(255,250,220,' + (0.95 * breathe).toFixed(3) + ')', 0.9);

        // Бомбы
        for (let i = 0; i < s.bombs.length; i++) {
            const b = s.bombs[i];
            if (b.life <= 0 || b.life > b.maxLife) continue;
            const fade = 1 - b.life / b.maxLife;
            const heat = 0.45 + b.hot * 0.55;
            const r = b.r * (3.0 + heat * 4.2);
            SS.glow(glowCtx, b.x * kx, b.y * ky, r * kx,
                'rgba(255,' + Math.round(126 + heat * 96) + ',64,' + (0.60 * heat * fade).toFixed(3) + ')', 1);
        }

        // Потоки по склону
        for (let f = 0; f < s.flows.length; f++) {
            const fl = s.flows[f];
            for (let i = 0; i < fl.pts.length; i++) {
                const p = fl.pts[i];
                const a = 0.34 * (1 - p.p * 0.5) * (0.6 + 0.4 * Math.sin(t * 1.6 + p.p * 9 + fl.phase));
                SS.glow(glowCtx, p.x * kx, p.y * ky, (16 + p.p * 10) * kx,
                    'rgba(255,' + Math.round(124 + p.p * 44) + ',44,' + a.toFixed(3) + ')', 1);
            }
        }

        glowCtx.globalCompositeOperation = 'source-over';
    },

    blitGlow(s) {
        const { ctx, w, h, gw, gh } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(26 * s.quality) + 'px)';
        ctx.globalAlpha = 0.52;
        ctx.drawImage(s.glowCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(7 * s.quality) + 'px)';
        ctx.globalAlpha = 0.44;
        ctx.drawImage(s.glowCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawMountain(s) {
        const { ctx, w, h } = s;
        const ridge = s.ridge;

        ctx.beginPath();
        ctx.moveTo(-10, s.groundY + 4);
        for (let i = 0; i < ridge.length; i++) ctx.lineTo(ridge[i].x, ridge[i].y);
        ctx.lineTo(w + 10, s.groundY + 4);
        ctx.closePath();

        const g = ctx.createLinearGradient(0, s.peakY - h * 0.05, 0, s.groundY);
        g.addColorStop(0, '#1e1017');
        g.addColorStop(0.30, '#170c13');
        g.addColorStop(0.70, '#0d0710');
        g.addColorStop(1, '#06040b');
        ctx.fillStyle = g;
        ctx.fill();

        // Тёплая подсветка склона со стороны кратера + борозды
        ctx.save();
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';
        const lg = ctx.createRadialGradient(s.cx, s.peakY, s.craterW * 0.3, s.cx, s.peakY, Math.max(w, h) * 0.6);
        lg.addColorStop(0, 'rgba(206,82,30,0.38)');
        lg.addColorStop(0.35, 'rgba(132,44,18,0.14)');
        lg.addColorStop(1, 'rgba(40,10,6,0)');
        ctx.fillStyle = lg;
        ctx.fillRect(0, 0, w, h);

        // Борозды — тёмные прожилки от кратера вниз
        for (let i = 0; i < 26; i++) {
            const side = i % 2 === 0 ? -1 : 1;
            const seed = s.noise(i * 3.7, 12.1);
            const x0 = s.cx + side * s.craterW * (0.5 + seed * 0.5);
            const spread = s.w * (0.10 + seed * 0.34);
            ctx.beginPath();
            ctx.moveTo(x0, s.peakY + h * 0.01);
            for (let k = 1; k <= 8; k++) {
                const p = k / 8;
                const x = x0 + side * Math.pow(p, 0.9) * spread;
                const y = s.peakY + p * (s.groundY - s.peakY) * 1.02;
                ctx.lineTo(x + Math.sin(p * 5 + seed * 9) * w * 0.008, y);
            }
            ctx.strokeStyle = 'rgba(0,0,0,' + (0.16 + seed * 0.16).toFixed(3) + ')';
            ctx.lineWidth = 1 + seed * 5;
            ctx.stroke();
        }
        ctx.restore();

        // Раскалённая кромка кратера
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        for (let i = 0; i < ridge.length - 1; i++) {
            const dx = Math.abs(ridge[i].x - s.cx);
            if (dx > s.craterW * 2.2) continue;
            const a = Math.max(0, 1 - dx / (s.craterW * 2.2));
            ctx.strokeStyle = 'rgba(255,' + Math.round(140 + a * 84) + ',66,' + (a * 0.55).toFixed(3) + ')';
            ctx.beginPath();
            ctx.moveTo(ridge[i].x, ridge[i].y);
            ctx.lineTo(ridge[i + 1].x, ridge[i + 1].y);
            ctx.stroke();
        }
        ctx.restore();

        // Земля переднего плана с зерном
        const fgTop = s.groundY - h * 0.015;
        const fg = ctx.createLinearGradient(0, fgTop, 0, h);
        fg.addColorStop(0, '#120a12');
        fg.addColorStop(0.35, '#0a0610');
        fg.addColorStop(1, '#030206');
        ctx.fillStyle = fg;
        ctx.fillRect(0, fgTop, w, h - fgTop);

        // Отсвет лавы на земле у подножия — тёплые пятна
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 7; i++) {
            const px = s.cx + (s.noise(i * 9.1, 2.2) - 0.5) * w * 0.7;
            const pn = s.noise(i * 4.3, 7.7);
            const py = fgTop + (h - fgTop) * (0.10 + pn * 0.55);
            const pr = (w * 0.12) * (0.5 + pn);
            const pa = 0.10 * (0.6 + 0.4 * Math.sin(s.t * 0.8 + i * 2.1));
            const rg = ctx.createRadialGradient(px, py, 0, px, py, pr);
            rg.addColorStop(0, 'rgba(255,120,40,' + pa.toFixed(3) + ')');
            rg.addColorStop(0.5, 'rgba(180,64,26,' + (pa * 0.4).toFixed(3) + ')');
            rg.addColorStop(1, 'rgba(60,18,10,0)');
            ctx.fillStyle = rg;
            ctx.beginPath();
            ctx.ellipse(px, py, pr, pr * 0.35, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // Зерно земли: пятна пепла и камни
        ctx.save();
        for (let i = 0; i < 260; i++) {
            const gx = s.noise(i * 1.7, 3.3) * w;
            const gp = s.noise(i * 2.9, 8.1);
            const gy = fgTop + Math.pow(gp, 1.5) * (h - fgTop);
            const r = 1 + s.noise(i * 5.1, 1.9) * 4;
            const a = 0.03 + s.noise(i * 7.3, 4.4) * 0.09;
            const warm = Math.max(0, 1 - (gy - fgTop) / (h - fgTop)) * 0.5;
            ctx.fillStyle = 'rgba(' + Math.round(60 + warm * 70) + ',' + Math.round(48 + warm * 26) + ',' + Math.round(52) + ',' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(gx, gy, r * 2.2, r, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawFlows(s) {
        const { ctx, t } = s;
        ctx.save();
        // Лава не должна вылезать за силуэт конуса
        ctx.beginPath();
        ctx.moveTo(s.ridge[0].x, s.h);
        for (let i = 0; i < s.ridge.length; i++) ctx.lineTo(s.ridge[i].x, s.ridge[i].y);
        ctx.lineTo(s.ridge[s.ridge.length - 1].x, s.h);
        ctx.closePath();
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let f = 0; f < s.flows.length; f++) {
            const fl = s.flows[f];
            for (let i = 1; i < fl.pts.length; i++) {
                const a0 = fl.pts[i - 1];
                const a1 = fl.pts[i];
                const pulse = 0.5 + 0.5 * Math.sin(t * 1.5 - a1.p * 11 + fl.phase);
                const alpha = (0.42 - a1.p * 0.30) * (0.55 + pulse * 0.7);
                ctx.strokeStyle = 'rgba(255,' + Math.round(152 - a1.p * 62) + ',52,' + alpha.toFixed(3) + ')';
                ctx.lineWidth = (4.2 - a1.p * 2.6) * fl.width * (0.8 + pulse * 0.45);
                ctx.beginPath();
                ctx.moveTo(a0.x, a0.y);
                ctx.lineTo(a1.x, a1.y);
                ctx.stroke();
            }
            for (let i = 1; i < fl.pts.length; i += 2) {
                const p = fl.pts[i];
                const pulse = 0.5 + 0.5 * Math.sin(t * 2.1 - p.p * 10 + fl.phase);
                ctx.strokeStyle = 'rgba(255,240,180,' + (0.34 * (1 - p.p) * pulse).toFixed(3) + ')';
                ctx.lineWidth = 1.7;
                ctx.beginPath();
                ctx.moveTo(fl.pts[i - 1].x, fl.pts[i - 1].y);
                ctx.lineTo(p.x, p.y);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    drawPuffs(s) {
        const { ctx, h, t } = s;
        for (let i = 0; i < s.puffs.length; i++) {
            const p = s.puffs[i];
            const life = (p.life + t * p.speed) % 1;
            const y = s.peakY - life * h * 0.82;
            const spread = s.w * (0.02 + life * 0.30 * p.size);
            const x = s.cx + p.dx * s.craterW * (0.8 + life * 5) + Math.sin(life * 3 + p.wobble) * spread * 0.5
                + p.drift * life * s.w * 0.16;
            const r = s.h * (0.028 + life * 0.15 * p.size);
            const fade = Math.sin(Math.min(1, life * 1.1) * Math.PI) * (1 - life * 0.2);
            if (fade <= 0.02) continue;

            // Внизу пых подсвечен кратером, вверху — серый пепел на фоне неба
            const lit = Math.max(0, 1 - life * 1.6);
            const base = 62 + p.shade * 40 + life * 18;
            const g = ctx.createRadialGradient(x, y + r * 0.22, 0, x, y, r);
            g.addColorStop(0, 'rgba(' + Math.round(base + lit * 150) + ',' +
                Math.round(base * 0.78 + lit * 76) + ',' + Math.round(base * 0.9 + lit * 26) + ',' +
                (fade * (0.42 + lit * 0.26)).toFixed(3) + ')');
            g.addColorStop(0.45, 'rgba(' + Math.round(base * 0.92) + ',' + Math.round(base * 0.66) + ',' +
                Math.round(base * 0.84) + ',' + (fade * 0.26).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(26,18,26,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.ellipse(x, y, r * 0.95, r * 1.08, 0, 0, SS.TAU);
            ctx.fill();
        }
    },

    drawBombs(s) {
        const { ctx, h } = s;
        const grav = h * 1.05;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let i = 0; i < s.bombs.length; i++) {
            const b = s.bombs[i];
            b.life += s.dt;
            b.vy += grav * s.dt;
            b.x += b.vx * s.dt;
            b.y += b.vy * s.dt;

            if (b.life > b.maxLife || b.y > s.groundY + 20) {
                s.bombs[i] = this.spawnBomb(s, 0);
                continue;
            }
            if (b.life < 0) continue;

            const fade = 1 - b.life / b.maxLife;
            const heat = 0.5 + b.hot * 0.5;

            // Хвост: короткий отрезок против вектора скорости
            const tx = b.x - b.vx * 0.028;
            const ty = b.y - b.vy * 0.028;
            const tg = ctx.createLinearGradient(b.x, b.y, tx, ty);
            tg.addColorStop(0, 'rgba(255,' + Math.round(190 * heat) + ',96,' + (0.60 * fade).toFixed(3) + ')');
            tg.addColorStop(1, 'rgba(190,40,10,0)');
            ctx.strokeStyle = tg;
            ctx.lineWidth = b.r * 1.6;
            ctx.beginPath();
            ctx.moveTo(b.x, b.y);
            ctx.lineTo(tx, ty);
            ctx.stroke();

            // Тело
            ctx.fillStyle = 'rgba(255,' + Math.round(202 + heat * 50) + ',' + Math.round(146 + heat * 70) + ',' + (0.92 * fade).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(b.x, b.y, b.r * (0.55 + fade * 0.55), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawSparks(s) {
        const { ctx, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const p = s.sparks[i];
            p.life += s.dt * p.rate;
            if (p.life >= 1) {
                s.sparks[i] = this.spawnSpark(s, 0);
                continue;
            }
            p.vy += 42 * s.dt;
            p.x += (p.vx + Math.sin(t * 1.5 + i) * 16) * s.dt;
            p.y += p.vy * s.dt;
            const a = Math.sin(p.life * Math.PI) * 0.8;
            if (a <= 0.02) continue;
            ctx.fillStyle = 'rgba(255,' + Math.round(152 + p.life * 76) + ',96,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawAsh(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        for (let i = 0; i < s.ash.length; i++) {
            const p = s.ash[i];
            p.y += p.vy * s.dt;
            p.x += (p.vx + Math.sin(t * 0.6 + p.phase) * 12) * s.dt;
            if (p.y > h + 4) { p.y = -6; p.x = s.random() * w; }
            if (p.x < -6) p.x = w + 6;
            const a = 0.10 + 0.16 * (0.5 + 0.5 * Math.sin(t * 1.1 + p.phase));
            ctx.fillStyle = 'rgba(200,176,158,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
