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
/* Waves — океан на закате, вид с самой воды.
 *
 * Вода нарисована не линиями, а слоями. Каждая волна — силуэт: верхняя
 * кромка из трёх синусоид разной частоты (одна выглядит как провод,
 * три — как вода), а заливка — градиент от светлого гребня вниз, до
 * гребня следующей волны. Дальняя вода светлая, в ней отражается небо.
 * Ближняя почти чёрная: смотрим в неё сверху, отражения нет, видна
 * только толща. Эта разница и создаёт глубину.
 *
 * Гребень не обводится линией. Обводка превращала волну в натянутую
 * светлую нить через весь кадр. Свет на гребне — это верхняя ступень
 * градиента плюс отдельные короткие блики там, где поверхность
 * действительно плоская и повёрнута к солнцу.
 *
 * Солнце низко и стоит на горизонте. Оно даёт три вещи: ореол в небе,
 * тёплый оттенок в градиентах и дорожку искр на воде.
 *
 * Слои: небо → солнце → облака → толща воды → волны от дальней
 * к ближней → солнечная дорожка → брызги → дымка → виньетка.
 */
SS.start({
    title: 'Waves',

    init(s) {
        s.random = SS.rng(8642);
        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    /** Геометрия волн и частиц. Пересобирается при resize. */
    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.waves) return;
        s._w = w;
        s._h = h;

        s.horizon = h * 0.505;
        s.sunX = w * 0.5;
        s.sunY = s.horizon;

        const r = s.random;

        /* Одиннадцать рядов. Волны крупные: у горизонта мелкая зыбь,
         * к зрителю валы растут и по амплитуде, и по длине. Частая
         * мелкая рябь (14–19 рядов) давала поверхность, похожую на
         * ткань, а не на море. */
        s.waves = [];
        const count = 11;
        for (let i = 0; i < count; i++) {
            const p = i / (count - 1);
            s.waves.push({
                depth: p,
                baseY: 0.512 + Math.pow(p, 1.60) * 0.520,
                amp: 0.0035 + Math.pow(p, 1.75) * 0.042,
                f1: 1.5 + p * 1.5,
                f2: 3.4 + p * 2.6,
                f3: 7.0 + p * 4.6,
                s1: 0.22 + p * 0.22,
                s2: 0.46 + p * 0.34,
                s3: 0.86 + p * 0.48,
                ph1: r() * SS.TAU,
                ph2: r() * SS.TAU,
                ph3: r() * SS.TAU,
                /* Собственная фаза мерцания: без неё блики у всех волн
                 * вспыхивают синхронно и складываются в непрерывную
                 * цепочку — по экрану идёт «позвоночник» из искр. */
                flick: r() * SS.TAU
            });
        }

        /* Искры солнечной дорожки */
        s.glints = [];
        for (let i = 0; i < 140; i++) {
            s.glints.push({
                u: (r() - 0.5) * 1.3,
                v: r(),
                size: 0.7 + r() * 2.4,
                phase: r() * SS.TAU,
                speed: 1.2 + r() * 2.8,
                len: 0.6 + r() * 2.0
            });
        }

        /* Брызги над ближними гребнями */
        s.spray = [];
        for (let i = 0; i < 50; i++) {
            s.spray.push({
                x: r(),
                y: 0.75,
                vy: 0.012 + r() * 0.030,
                vx: (r() - 0.5) * 0.02,
                size: 0.5 + r() * 1.4,
                life: r(),
                band: 5 + ((r() * 4) | 0)
            });
        }
    },

    /** Сумма трёх синусоид: длинная зыбь, средняя рябь, мелкая чешуя. */
    surfaceY(wv, x, t) {
        return Math.sin(x * wv.f1 * SS.TAU + t * wv.s1 + wv.ph1) * 0.55
            + Math.sin(x * wv.f2 * SS.TAU - t * wv.s2 + wv.ph2) * 0.30
            + Math.sin(x * wv.f3 * SS.TAU + t * wv.s3 + wv.ph3) * 0.15;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        const sunX = s.sunX;
        const sunY = s.sunY;
        const sunR = Math.min(w, h) * 0.046;

        /* --- Небо --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.52);
        sky.addColorStop(0, '#060917');
        sky.addColorStop(0.24, '#131632');
        sky.addColorStop(0.46, '#31234a');
        sky.addColorStop(0.64, '#653a4e');
        sky.addColorStop(0.80, '#a5553f');
        sky.addColorStop(0.92, '#cf8853');
        sky.addColorStop(1, '#e6a869');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h * 0.52);

        /* --- Ореол --- */
        ctx.save();
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.92, 'rgba(255,136,58,0.95)', 0.25);
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.32, 'rgba(255,184,102,0.95)', 0.30);
        ctx.restore();

        /* --- Диск, наполовину за горизонтом --- */
        const disc = ctx.createRadialGradient(
            sunX, sunY - sunR * 0.22, sunR * 0.05, sunX, sunY, sunR
        );
        disc.addColorStop(0, '#fffcef');
        disc.addColorStop(0.42, '#ffe2ab');
        disc.addColorStop(0.82, '#ffb273');
        disc.addColorStop(1, '#ef9a5c');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(sunX, sunY, sunR, 0, SS.TAU);
        ctx.fill();

        this.drawClouds(s, t, sunX, sunY);

        /* --- Толща воды: единый градиент по абсолютной высоте кадра.
         * Это ключевой приём: цвет зависит только от y, поэтому на
         * стыке двух волн он совпадает пиксель в пиксель, и шва не
         * возникает физически. Волны читаются не цветом, а светом
         * на склоне и тенью под гребнем. --- */
        const sea = ctx.createLinearGradient(0, s.horizon, 0, h);
        sea.addColorStop(0, '#d09a72');
        sea.addColorStop(0.022, '#9c7468');
        sea.addColorStop(0.055, '#6b5668');
        sea.addColorStop(0.11, '#414260');
        sea.addColorStop(0.20, '#2c3854');
        sea.addColorStop(0.38, '#1f2b42');
        sea.addColorStop(0.60, '#182234');
        sea.addColorStop(0.80, '#131c2c');
        sea.addColorStop(1, '#0e1626');
        ctx.fillStyle = sea;
        ctx.fillRect(0, s.horizon, w, h - s.horizon);

        /* --- Волны от дальней к ближней --- */
        for (let i = 0; i < s.waves.length; i++) {
            this.drawWave(s, i, t, sunX);
        }

        /* --- Дымка на стыке неба и воды --- */
        ctx.save();
        const haze = ctx.createLinearGradient(0, s.horizon - h * 0.02, 0, s.horizon + h * 0.07);
        haze.addColorStop(0, 'rgba(226,158,120,0)');
        haze.addColorStop(0.35, 'rgba(226,158,120,0.30)');
        haze.addColorStop(1, 'rgba(200,140,130,0)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, s.horizon - h * 0.02, w, h * 0.09);
        ctx.restore();

        /* --- Солнечная дорожка --- */
        this.drawGlitter(s, t, sunX);

        /* --- Брызги --- */
        this.drawSpray(s, dt);

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Облака: мягкие мазки. Радиальный градиент в сплющенной системе
     *  координат не даёт резкой кромки; эллипс с линейной заливкой
     *  читался как летающая тарелка. */
    drawClouds(s, t, sunX, sunY) {
        const { ctx, w, h } = s;

        for (let i = 0; i < 6; i++) {
            const p = i / 5;
            const y = h * (0.08 + p * 0.33);
            const drift = ((t * 0.0032 + i * 0.24) % 1.7 - 0.35) * w;
            const cw = w * (0.20 + Math.sin(i * 2.3) * 0.09);
            const ch = h * (0.012 + (1 - p) * 0.020);
            const near = 1 - Math.min(1, Math.abs(y - sunY) / (h * 0.38));
            const a = 0.13 + (1 - p) * 0.16;

            ctx.save();
            ctx.translate(drift, y);
            ctx.scale(1, ch / cw);

            for (let k = 0; k < 3; k++) {
                const cx = (k - 1) * cw * 0.36;
                const rr = cw * (0.44 - Math.abs(k - 1) * 0.10);
                const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rr);
                g.addColorStop(0, 'rgba(' + (146 + near * 105 | 0) + ','
                    + (116 + near * 66 | 0) + ','
                    + (128 - near * 24 | 0) + ',' + (a * 0.6).toFixed(3) + ')');
                g.addColorStop(0.5, 'rgba(' + (118 + near * 84 | 0) + ','
                    + (94 + near * 50 | 0) + ','
                    + (122 - near * 28 | 0) + ',' + (a * 0.3).toFixed(3) + ')');
                g.addColorStop(1, 'rgba(88,78,118,0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(cx, 0, rr, 0, SS.TAU);
                ctx.fill();
            }
            ctx.restore();
        }
    },

    /**
     * Волна: объём из света, ограниченного телом волны.
     *
     * Приём. Море залито единым градиентом по высоте кадра, поэтому
     * цвет между волнами совпадает и швов нет. Каждая волна затем
     * получает СВОЙ свет: полосу вдоль кромки, залитую вертикальным
     * градиентом в аддитивном режиме. Всё это обрезано по телу волны,
     * поэтому свет не выходит за гребень и не ложится на небо.
     *
     * Почему свет читается как форма: градиент отсчитывается от самой
     * высокой точки волны. Высокая часть гребня получает полную
     * яркость, низкая — почти ничего. Волна сама «подсвечивает» свои
     * вершины, и рисунок света повторяет её рельеф без единой линии.
     *
     * Что не работало раньше:
     *   • обводка по профилю — сплошная нить через кадр;
     *   • заливка полосы под кромкой — лента вместо воды;
     *   • корзины по яркости — рваные куски;
     *   • блики-эллипсы — мусор на воде;
     *   • квады по столбцам — кирпичная кладка.
     * Полоса с градиентом внутри клипа даёт непрерывный склон.
     */
    drawWave(s, i, t, sunX) {
        const { ctx, w, h } = s;
        const wv = s.waves[i];
        const steps = Math.max(40, Math.round(w / 14));

        const px = new Float32Array(steps + 1);
        const py = new Float32Array(steps + 1);
        const ps = new Float32Array(steps + 1);

        let topY = h;
        for (let k = 0; k <= steps; k++) {
            const u = k / steps;
            ps[k] = this.surfaceY(wv, u, t);
            px[k] = u * w;
            py[k] = (wv.baseY + ps[k] * wv.amp) * h;
            if (py[k] < topY) topY = py[k];
        }

        /* Глубина светлой полосы: у ближних волн свет уходит глубже,
         * потому что склон перед зрителем крупнее. */
        const deep = h * (0.012 + wv.depth * 0.070);

        /* --- Тело волны: от кромки вниз --- */
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(px[0], py[0]);
        for (let k = 1; k <= steps; k++) ctx.lineTo(px[k], py[k]);
        for (let k = steps; k >= 0; k--) ctx.lineTo(px[k], py[k] + deep * 2.6);
        ctx.closePath();
        ctx.clip();

        /* --- Свет неба на склоне: холодный, по всей ширине --- */
        const cool = ctx.createLinearGradient(0, topY, 0, topY + deep * 2.2);
        const ck = 0.10 + wv.depth * 0.16;
        cool.addColorStop(0, 'rgba(150,180,222,' + (ck * 1.5).toFixed(3) + ')');
        cool.addColorStop(0.22, 'rgba(140,170,214,' + (ck * 0.85).toFixed(3) + ')');
        cool.addColorStop(0.55, 'rgba(130,160,205,' + (ck * 0.30).toFixed(3) + ')');
        cool.addColorStop(1, 'rgba(120,150,200,0)');
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = cool;
        ctx.fillRect(0, topY, w, deep * 2.6);

        /* --- Тёплый свет солнца: пятно у кромки в створе --- */
        let kSun = 0;
        let best = 1e9;
        for (let k = 0; k <= steps; k++) {
            const d = Math.abs(px[k] - sunX);
            if (d < best) { best = d; kSun = k; }
        }
        const cut = py[kSun];

        ctx.save();
        ctx.translate(sunX, cut);
        /* Сжатие по X: свет на воде вытянут вдоль луча зрения, то есть
         * по вертикали. Без него пятно расползается по горизонту. */
        ctx.scale(0.42, 1);
        const wr = h * (0.055 + wv.depth * 0.150);
        const warm = ctx.createRadialGradient(0, 0, 0, 0, 0, wr);
        const wk = 0.20 + wv.depth * 0.26;
        warm.addColorStop(0, 'rgba(255,206,158,' + wk.toFixed(3) + ')');
        warm.addColorStop(0.35, 'rgba(255,186,132,' + (wk * 0.55).toFixed(3) + ')');
        warm.addColorStop(0.70, 'rgba(248,166,112,' + (wk * 0.18).toFixed(3) + ')');
        warm.addColorStop(1, 'rgba(240,150,100,0)');
        ctx.fillStyle = warm;
        ctx.fillRect(-w, -h, w * 2, h * 2);
        ctx.restore();
        ctx.restore();

        /* --- Пена: только на самых высоких точках ближних гребней --- */
        if (wv.depth > 0.70) {
            const axis = w * (0.06 + wv.depth * 0.10);
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            for (let k = 1; k < steps; k++) {
                if (ps[k] < 0.88) continue;
                const rise = ps[k] - 0.88;
                const dx = (px[k] - sunX) / axis;
                const near = Math.exp(-dx * dx);
                if (near < 0.25) continue;
                const al = (0.04 + rise * 0.34) * near * (wv.depth - 0.70) * 2.8;
                if (al <= 0.012) continue;
                ctx.fillStyle = 'rgba(248,251,255,' + al.toFixed(3) + ')';
                ctx.beginPath();
                ctx.ellipse(px[k], py[k] - 1,
                    (4 + rise * 14) * (0.6 + wv.depth), (0.9 + rise * 2.0), 0, 0, SS.TAU);
                ctx.fill();
            }
            ctx.restore();
        }
    },

    /** Солнечная дорожка: тёплый веер на воде и искры в нём. */
    drawGlitter(s, t, sunX) {
        const { ctx, w, h } = s;
        const horizon = s.horizon;

        /* Веер — радиальный градиент, сплющенный по горизонтали.
         * Края тают сами; плоский клин давал световую доску. Коэффициент
         * сжатия большой (0.55): широкая доска на воде сразу читается
         * как нарисованный треугольник, а не как отражение. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.rect(0, horizon, w, h - horizon);
        ctx.clip();

        ctx.translate(sunX, horizon);
        ctx.scale(0.55, 1);
        const shaftR = (h - horizon) * 1.7;
        const col = ctx.createRadialGradient(0, 0, shaftR * 0.03, 0, 0, shaftR);
        col.addColorStop(0, 'rgba(255,200,150,0.20)');
        col.addColorStop(0.20, 'rgba(255,184,128,0.10)');
        col.addColorStop(0.52, 'rgba(255,170,110,0.04)');
        col.addColorStop(1, 'rgba(255,158,98,0)');
        ctx.fillStyle = col;
        ctx.fillRect(-w * 2, 0, w * 4, h);
        ctx.restore();

        /* Искры: вспыхивают, когда грань повернулась к солнцу */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.glints.length; i++) {
            const gl = s.glints[i];
            const v = (gl.v + t * 0.011) % 1;
            const y = horizon + Math.pow(v, 1.6) * (h - horizon) * 1.02;
            /* Дорожка расширяется медленно: при широком конусе искры
             * разлетались к краям кадра и вода превращалась в светлую
             * доску с клином в центре. */
            const spread = w * (0.012 + v * 0.10);
            const x = sunX + gl.u * spread;

            const tw = Math.sin(t * gl.speed + gl.phase);
            if (tw < 0.30) continue;
            const a = (tw - 0.30) / 0.70;

            /* Искра — тонкая чёрточка. Крупная и широкая читалась как
             * белый лист, плавающий на воде. */
            const size = gl.size * (0.25 + v * 1.15);
            ctx.fillStyle = 'rgba(255,230,190,' + (a * 0.30).toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(x, y, size * gl.len * 1.3, size * 0.26, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Брызги: капля взлетает над гребнем, тормозит под собственной
     *  тяжестью и падает обратно. */
    drawSpray(s, dt) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.spray.length; i++) {
            const sp = s.spray[i];
            sp.life -= dt * 0.60;

            if (sp.life <= 0) {
                sp.life = 1;
                sp.x = s.random();
                const wv = s.waves[Math.min(s.waves.length - 1, sp.band)];
                sp.y = wv.baseY - wv.amp * (0.2 + s.random() * 0.8);
                sp.vx = (s.random() - 0.5) * 0.02;
                sp.vy = 0.012 + s.random() * 0.028;
                continue;
            }

            sp.x += sp.vx * dt;
            sp.y -= sp.vy * dt;
            sp.vy -= 0.024 * dt;

            if (sp.y < 0.54) continue;      /* в небе брызг нет */

            const a = Math.sin(sp.life * Math.PI) * 0.34;
            if (a <= 0.02) continue;

            ctx.fillStyle = 'rgba(214,236,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(sp.x * w, sp.y * h, sp.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
