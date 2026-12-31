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
/* Word Clock 24 — те же часы словами, но сутки целиком, без полудня.
 *
 * Отличие от wordclock: часы идут от НОЛЬ до ДВАДЦАТЬ ТРИ, а не по кругу
 * 1..12. Это меняет и словарь (нужны ДВАДЦАТЬ ОДИН / ДВА / ТРИ и слово
 * «НОЛЬ»), и раскладку: сетка шире, полос больше.
 *
 * Слои: холодная ночь → сетка тусклых букв → ореол активных → резкие
 * активные буквы → звёздная пыль → подпись с датой.
 *
 * Падежи: ЧАС / ЧАСА / ЧАСОВ и МИНУТА / МИНУТЫ / МИНУТ.
 */
SS.start({
    title: 'Word Clock 24',

    init(s) {
        s.random = SS.rng(240102);
        s.noise = SS.makeNoise(24011);

        // Часы 0..19 — одним словом каждое.
        const hourWords = [
            ['НОЛЬ', 'h0'], ['ОДИН', 'h1'], ['ДВА', 'h2'], ['ТРИ', 'h3'],
            ['ЧЕТЫРЕ', 'h4'], ['ПЯТЬ', 'h5'], ['ШЕСТЬ', 'h6'], ['СЕМЬ', 'h7'],
            ['ВОСЕМЬ', 'h8'], ['ДЕВЯТЬ', 'h9'], ['ДЕСЯТЬ', 'h10'],
            ['ОДИННАДЦАТЬ', 'h11'], ['ДВЕНАДЦАТЬ', 'h12'], ['ТРИНАДЦАТЬ', 'h13'],
            ['ЧЕТЫРНАДЦАТЬ', 'h14'], ['ПЯТНАДЦАТЬ', 'h15'], ['ШЕСТНАДЦАТЬ', 'h16'],
            ['СЕМНАДЦАТЬ', 'h17'], ['ВОСЕМНАДЦАТЬ', 'h18'], ['ДЕВЯТНАДЦАТЬ', 'h19']
        ];
        // Двадцать — отдельная ячейка часа: она не должна сливаться с
        // «ДВАДЦАТЬ» из минут, иначе на доске светится одно слово на два случая.
        const hourTens = [['ДВАДЦАТЬ', 'h20']];
        // Хвост 21..23: мужской род, поэтому ОДИН / ДВА / ТРИ, а не ОДНА / ДВЕ.
        const hourAdd = [['ОДИН', 'ha1'], ['ДВА', 'ha2'], ['ТРИ', 'ha3']];
        const hourPlural = [['ЧАСОВ', 'hp3'], ['ЧАСА', 'hp2'], ['ЧАС', 'hp1']];

        const tens = [
            ['ПЯТЬДЕСЯТ', 't5'], ['СОРОК', 't4'], ['ТРИДЦАТЬ', 't3'], ['ДВАДЦАТЬ', 't2']
        ];
        const teens = [
            ['ДЕСЯТЬ', 'm10'], ['ОДИННАДЦАТЬ', 'm11'], ['ДВЕНАДЦАТЬ', 'm12'],
            ['ТРИНАДЦАТЬ', 'm13'], ['ЧЕТЫРНАДЦАТЬ', 'm14'], ['ПЯТНАДЦАТЬ', 'm15'],
            ['ШЕСТНАДЦАТЬ', 'm16'], ['СЕМНАДЦАТЬ', 'm17'], ['ВОСЕМНАДЦАТЬ', 'm18'],
            ['ДЕВЯТНАДЦАТЬ', 'm19']
        ];
        const units = [
            ['ДЕВЯТЬ', 'u9'], ['ВОСЕМЬ', 'u8'], ['СЕМЬ', 'u7'], ['ШЕСТЬ', 'u6'],
            ['ПЯТЬ', 'u5'], ['ЧЕТЫРЕ', 'u4'], ['ТРИ', 'u3'], ['ДВЕ', 'u2'], ['ОДНА', 'u1']
        ];
        const minPlural = [['МИНУТ', 'mp3'], ['МИНУТЫ', 'mp2'], ['МИНУТА', 'mp1']];

        // Порядок полос = порядок чтения фразы сверху вниз.
        const bands = [
            { items: [['СЕЙЧАС', 'prefix']] },
            { items: hourWords },
            { items: hourTens },
            { items: hourAdd },
            { items: hourPlural },
            { items: tens },
            { items: teens },
            { items: units },
            { items: minPlural }
        ];

        this.buildBoard(s, bands, 28);

        // Пыль: медленный дрейф вверх, как пылинки в луче
        s.dust = [];
        for (let i = 0; i < 80; i++) {
            s.dust.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.4 + s.random() * 1.6,
                speed: 2 + s.random() * 9,
                phase: s.random() * SS.TAU
            });
        }

        // Слой свечения — половина разрешения, дешевле и мягче
        s.glowCv = document.createElement('canvas');
        s.glowW = Math.max(2, Math.round(s.w / 2));
        s.glowH = Math.max(2, Math.round(s.h / 2));
        s.glowCv.width = s.glowW;
        s.glowCv.height = s.glowH;
        s.glowCtx = s.glowCv.getContext('2d');

        // Туманность: холодные узлы вместо тёплых из оригинала
        const tw = 320;
        const th = 180;
        s.grain = document.createElement('canvas');
        s.grain.width = tw;
        s.grain.height = th;
        const gc = s.grain.getContext('2d');
        const gimg = gc.createImageData(tw, th);
        const nodes = [
            { x: 0.22, y: 0.26, hue: 214, r: 0.66, p: 1.0 },
            { x: 0.82, y: 0.20, hue: 190, r: 0.50, p: 0.80 },
            { x: 0.66, y: 0.84, hue: 262, r: 0.58, p: 0.88 },
            { x: 0.12, y: 0.86, hue: 200, r: 0.48, p: 0.72 }
        ];
        for (let y = 0; y < th; y++) {
            for (let x = 0; x < tw; x++) {
                const u = x / tw;
                const v = y / th;
                const n = s.noise.fbm(u * 5.2, v * 4.4, 4, 2.2, 0.56);
                const m = s.noise(u * 38, v * 34);
                let sr = 0;
                let sg = 0;
                let sb = 0;
                let wsum = 0;
                for (let k = 0; k < nodes.length; k++) {
                    const nd = nodes[k];
                    const dx = u - nd.x;
                    const dy = v - nd.y;
                    const d2 = (dx * dx + dy * dy) / (nd.r * nd.r);
                    const wt = Math.exp(-d2 * 2.1) * nd.p;
                    const hue = (nd.hue * Math.PI) / 180;
                    sr += Math.cos(hue) * wt;
                    sg += Math.cos(hue - 2.094) * wt;
                    sb += Math.cos(hue - 4.188) * wt;
                    wsum += wt;
                }
                if (wsum < 1e-4) wsum = 1;
                const cr = 0.5 + 0.5 * (sr / wsum);
                const cg = 0.5 + 0.5 * (sg / wsum);
                const cb = 0.5 + 0.5 * (sb / wsum);
                const lum = Math.pow(n, 1.55) * 62 + m * 22 + 2;
                const i = (y * tw + x) * 4;
                gimg.data[i] = Math.min(255, lum * cr * 1.06);
                gimg.data[i + 1] = Math.min(255, lum * cg * 1.04);
                gimg.data[i + 2] = Math.min(255, lum * cb * 1.08);
                gimg.data[i + 3] = 255;
            }
        }
        gc.putImageData(gimg, 0, 0);

        // Дизеринг: мелкое зерно против бандинга на градиентах
        const dw = Math.max(64, Math.round(s.w / 2));
        const dh = Math.max(36, Math.round(s.h / 2));
        s.dither = document.createElement('canvas');
        s.dither.width = dw;
        s.dither.height = dh;
        const dc = s.dither.getContext('2d');
        const dimg = dc.createImageData(dw, dh);
        for (let i = 0; i < dimg.data.length; i += 4) {
            dimg.data[i] = Math.floor(s.random() * 256);
            dimg.data[i + 1] = Math.floor(s.random() * 256);
            dimg.data[i + 2] = Math.floor(s.random() * 256);
            dimg.data[i + 3] = 255;
        }
        dc.putImageData(dimg, 0, 0);
    },

    /* Раскладка доски: слова полосами, каждая полоса с новой строки. */
    buildBoard(s, bands, cols) {
        const COLS = cols;
        const pool = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЭЮЯ';

        const rows = [];
        const placements = [];

        for (let b = 0; b < bands.length; b++) {
            const items = bands[b].items;
            let line = [];
            let linePlace = [];

            const flush = () => {
                if (line.length === 0) return;
                while (line.length < COLS) {
                    line.push(pool[Math.floor(s.random() * pool.length)]);
                    linePlace.push(-1);
                }
                rows.push({ chars: line, place: linePlace });
                line = [];
                linePlace = [];
            };

            for (let i = 0; i < items.length; i++) {
                const text = items[i][0];
                const key = items[i][1];

                if (line.length + text.length + 1 > COLS && line.length > 0) flush();

                const idx = placements.length;
                placements.push({
                    key: key, row: rows.length, start: line.length,
                    len: text.length, text: text, band: b
                });

                for (let c = 0; c < text.length; c++) {
                    line.push(text[c]);
                    linePlace.push(idx);
                }
                if (line.length < COLS) {
                    line.push(pool[Math.floor(s.random() * pool.length)]);
                    linePlace.push(-1);
                }
            }
            flush();
        }

        s.rows = rows;
        s.placements = placements;
        s.cols = COLS;
        s.alphas = new Float32Array(placements.length);

        s.byKey = {};
        for (let i = 0; i < placements.length; i++) s.byKey[placements[i].key] = i;

        // Сетка держится в кадре: клетка — минимум из ширины и высоты
        const cellW = (s.w * 0.92) / COLS;
        const cellH = (s.h * 0.88) / rows.length;
        s.cell = Math.min(cellW, cellH);
        s.gridW = s.cell * COLS;
        s.gridH = s.cell * rows.length;
        s.gridX = (s.w - s.gridW) * 0.5;
        s.gridY = (s.h - s.gridH) * 0.5 - s.h * 0.010;
        s.fontSize = s.cell * 0.76;
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const now = new Date();
        const breath = 0.5 + 0.5 * Math.sin(t * 0.21);

        const hours = now.getHours();
        const minutes = now.getMinutes();

        this.drawBackground(s, breath);

        const active = this.activeKeys(s, hours, minutes);

        const k = Math.min(1, s.dt * 6);
        for (let i = 0; i < s.placements.length; i++) {
            const target = active[i] ? 1 : 0;
            s.alphas[i] += (target - s.alphas[i]) * k;
        }

        this.drawGrid(s, breath);
        this.drawDust(s, breath);

        // Дата под доской
        const df = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' });
        let dateText = df.format(now);
        dateText = dateText.charAt(0).toUpperCase() + dateText.slice(1);
        ctx.font = '400 ' + (s.cell * 0.34).toFixed(1) + 'px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(150,190,235,' + (0.22 + 0.09 * breath).toFixed(3) + ')';
        ctx.fillText(dateText, w * 0.5, s.gridY + s.gridH + s.cell * 1.20);

        SS.vignette(ctx, w, h, 0.66);
    },

    /* 24-часовой набор: час 0..23 плюс хвост 21..23 из отдельных слов. */
    activeKeys(s, hours, minutes) {
        const flags = new Uint8Array(s.placements.length);
        const mark = (key) => {
            const idx = s.byKey[key];
            if (idx !== undefined) flags[idx] = 1;
        };

        mark('prefix');

        if (hours < 20) {
            mark('h' + hours);
        } else {
            mark('h20');
            mark('ha' + (hours - 20));
        }
        mark('hp' + this.pluralForm(hours));

        if (minutes > 0) {
            if (minutes <= 9) {
                mark('u' + minutes);
            } else if (minutes <= 19) {
                /* 10..19 — свой блок, не заимствуем слова часов: иначе
                 * в 10:10 светилось одно ДЕСЯТЬ на два смысла */
                mark('m' + minutes);
            } else if (minutes >= 20) {
                mark('t' + Math.floor(minutes / 10));
                const rem = minutes % 10;
                if (rem > 0) mark('u' + rem);
            }
            mark('mp' + this.pluralForm(minutes));
        }
        return flags;
    },

    pluralForm(n) {
        const a = Math.abs(n) % 100;
        const b = a % 10;
        if (a > 10 && a < 20) return 3;
        if (b === 1) return 1;
        if (b >= 2 && b <= 4) return 2;
        return 3;
    },

    drawBackground(s, breath) {
        const { ctx, w, h, t } = s;

        // Ночное небо: синий у горизонта, почти чёрный по краям
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.40, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#121a2e');
        bg.addColorStop(0.38, '#0b1220');
        bg.addColorStop(0.72, '#060a14');
        bg.addColorStop(1, '#020309');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.66 + 0.14 * breath;
        const ox = Math.sin(t * 0.017) * w * 0.05;
        const oy = Math.cos(t * 0.013) * h * 0.04;
        ctx.drawImage(s.grain, ox - w * 0.02, oy - h * 0.02, w * 1.04, h * 1.04);

        const cx = w * (0.5 + 0.03 * Math.sin(t * 0.051));
        const cy = h * (0.46 + 0.02 * Math.cos(t * 0.043));
        SS.glow(ctx, cx, cy, Math.max(w, h) * 0.58, 'rgba(70,120,215,1)', 0.14 + 0.05 * breath);
        SS.glow(ctx, w * 0.86, h * 0.12, Math.max(w, h) * 0.30, 'rgba(120,90,200,1)', 0.10);

        ctx.globalAlpha = 0.10;
        ctx.drawImage(s.dither, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawGrid(s, breath) {
        const { ctx, w } = s;
        const cell = s.cell;
        const fs = s.fontSize;
        const font = '600 ' + fs.toFixed(1) + 'px ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace';

        // 1. Тусклые буквы
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const dimA = 0.10 + 0.03 * breath;
        for (let r = 0; r < s.rows.length; r++) {
            const row = s.rows[r];
            const y = s.gridY + (r + 0.5) * cell;
            for (let c = 0; c < s.cols; c++) {
                const pi = row.place[c];
                if (pi >= 0 && s.alphas[pi] > 0.55) continue;
                ctx.fillStyle = 'rgba(150,185,230,' + dimA.toFixed(3) + ')';
                ctx.fillText(row.chars[c], s.gridX + (c + 0.5) * cell, y);
            }
        }

        // 2. Свечение активных — половинный слой
        const gc = s.glowCtx;
        gc.clearRect(0, 0, s.glowW, s.glowH);
        gc.save();
        gc.scale(0.5, 0.5);
        gc.font = font;
        gc.textAlign = 'center';
        gc.textBaseline = 'middle';
        for (let pi = 0; pi < s.placements.length; pi++) {
            const a = s.alphas[pi];
            if (a < 0.01) continue;
            const p = s.placements[pi];
            const y = s.gridY + (p.row + 0.5) * cell;
            gc.fillStyle = 'rgba(150,205,255,' + a.toFixed(3) + ')';
            for (let c = 0; c < p.len; c++) {
                gc.fillText(p.text[c], s.gridX + (p.start + c + 0.5) * cell, y);
            }
        }
        gc.restore();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(16 * s.quality).toFixed(0) + 'px)';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(s.glowCv, 0, 0, w, s.h);
        ctx.filter = 'blur(' + Math.round(5 * s.quality).toFixed(0) + 'px)';
        ctx.globalAlpha = 0.42;
        ctx.drawImage(s.glowCv, 0, 0, w, s.h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        // 3. Резкие активные буквы
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let pi = 0; pi < s.placements.length; pi++) {
            const a = s.alphas[pi];
            if (a < 0.01) continue;
            const p = s.placements[pi];
            const y = s.gridY + (p.row + 0.5) * cell;
            const l = 0.60 + 0.34 * a;
            ctx.fillStyle = 'rgba(' + Math.round(200 + 45 * a) + ',' +
                Math.round(225 + 28 * a) + ',255,' + l.toFixed(3) + ')';
            for (let c = 0; c < p.len; c++) {
                ctx.fillText(p.text[c], s.gridX + (p.start + c + 0.5) * cell, y);
            }
        }
    },

    drawDust(s, breath) {
        const { ctx, w, h, t, dt } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            d.y -= d.speed * dt;
            d.x += Math.sin(t * 0.26 + d.phase) * 5 * dt;
            if (d.y < -8) {
                d.y = h + 8;
                d.x = s.random() * w;
            }
            const a = 0.05 + 0.10 * (0.5 + 0.5 * Math.sin(t * 0.58 + d.phase));
            ctx.fillStyle = 'rgba(170,205,255,' + (a * (0.6 + 0.4 * breath)).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
