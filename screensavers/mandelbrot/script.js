/* Mandelbrot — бесконечное погружение в фрактал.
 *
 * Изображение считается на сетке ~400×225 (не на полном разрешении) и
 * растягивается на экран. Расчёт идёт построчно с бюджетом итераций на кадр:
 * пока новый буфер дорисовывается, на экран выводится предыдущий, спроецированный
 * аффинно (сдвиг + масштаб) под текущую камеру. Поэтому погружение непрерывное.
 *
 * Цикл: камера стартует уже внутри выбранной «достопримечательности»
 * (спираль, морской конёк, долина слоников), уходит на 1.5–2 порядка глубже,
 * гаснет и переезжает в следующую точку.
 *
 * Слои: тёмно-синий фон → тело фрактала → аддитивное свечение кромок →
 * зерно → виньетка → затемнение на стыке циклов.
 */
SS.start({
    title: 'Mandelbrot',

    init(s) {
        // Сетка расчёта: фиксированная высота, ширина по аспекту экрана
        const base = s.isPreview ? 440 : 560;
        s.gh = base;
        s.gw = Math.max(120, Math.round((base * s.w) / s.h));

        s.bufs = [];
        for (let i = 0; i < 2; i++) {
            const cv = document.createElement('canvas');
            cv.width = s.gw;
            cv.height = s.gh;
            const cx = cv.getContext('2d');
            s.bufs.push({
                canvas: cv,
                ctx: cx,
                image: cx.createImageData(s.gw, s.gh),
                ready: false,
                cx: 0,
                cy: 0,
                spanY: 2.6
            });
        }
        s.curBuf = 0;   // откуда берём картинку для экрана
        s.wrkBuf = 1;   // куда пишем следующую
        s.row = 0;      // до какой строки долит рабочий буфер
        s.wrkValid = false;

        s.palette = buildPalette();
        s.paletteShift = 0;
        s.grain = makeGrain(256);

        // Точки погружения: [cx, cy, целевой лог-зум]
        s.spots = [
            [-0.743643887037151, 0.131825904205330, 2.9],
            [-0.1011, 0.9563, 2.6],
            [-1.25066, 0.02012, 2.7],
            [-0.7453, 0.1127, 3.1],
            [-0.1592, -1.0317, 2.4],
            [0.2926, 0.0149, 2.8]
        ];
        s.cycleLen = 84;
        s.cycle = -1;
    },

    frame(s) {
        const { ctx, w, h } = s;

        const phase = (s.t % s.cycleLen) / s.cycleLen;
        const view = viewAt(s, phase);
        s.paletteShift = s.t * 0.012;

        // Новый цикл — другая точка, буферы сбрасываем
        const cycleIndex = Math.floor(s.t / s.cycleLen);
        if (cycleIndex !== s.cycle) {
            s.cycle = cycleIndex;
            s.curBuf = 0;
            s.wrkBuf = 1;
            s.bufs[0].ready = false;
            s.bufs[1].ready = false;
            s.row = 0;
            s.wrkValid = false;
        }

        const cur = s.bufs[s.curBuf];
        // Показанный буфер устарел, если камера ушла вперёд по масштабу
        const stale = !cur.ready || view.spanY < cur.spanY * 0.88 || view.spanY > cur.spanY * 1.03;

        if (stale && !s.wrkValid) {
            const wrk = s.bufs[s.wrkBuf];
            wrk.cx = view.cx;
            wrk.cy = view.cy;
            wrk.spanY = view.spanY;
            s.row = 0;
            s.wrkValid = true;
        }

        if (s.wrkValid) {
            // Первый кадр считаем целиком, чтобы экран сразу был полон
            const budget = s.frameCount <= 1 ? Infinity : 2.8e6 * s.quality * (s.isPreview ? 0.6 : 1);
            this.fillRows(s, view, s.bufs[s.wrkBuf], budget);

            if (s.row >= s.gh) {
                const wrk = s.bufs[s.wrkBuf];
                wrk.ctx.putImageData(wrk.image, 0, 0);
                wrk.ready = true;
                s.wrkValid = false;
                s.curBuf = s.wrkBuf;
                s.wrkBuf = 1 - s.wrkBuf;
            }
        }

        /* ---- Фон: глубокий синий, темнее к краям ---- */
        const bg = ctx.createLinearGradient(0, 0, w * 0.35, h);
        bg.addColorStop(0, '#040a1c');
        bg.addColorStop(0.45, '#071027');
        bg.addColorStop(1, '#020409');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* ---- Тело фрактала с аффинной проекцией буфера ---- */
        const shown = s.bufs[s.curBuf];
        if (shown.ready) {
            const spanX = view.spanY * (w / h);
            const k = shown.spanY / view.spanY;
            const ox = w * 0.5 + ((shown.cx - view.cx) / spanX) * w;
            const oy = h * 0.5 - ((shown.cy - view.cy) / view.spanY) * h;

            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.translate(ox, oy);
            ctx.scale(k, k);
            ctx.drawImage(shown.canvas, -w * 0.5, -h * 0.5, w, h);
            ctx.restore();

            // Свечение: тот же кадр размытым поверх, аддитивно
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.filter = 'blur(' + Math.round(12 * s.quality) + 'px)';
            ctx.globalAlpha = 0.22;
            ctx.translate(ox, oy);
            ctx.scale(k, k);
            ctx.drawImage(shown.canvas, -w * 0.5, -h * 0.5, w, h);
            ctx.restore();
        }

        /* ---- Дыхание света ---- */
        const breath = 0.5 + 0.5 * Math.sin(s.t * 0.26);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.48, Math.min(w, h) * 0.55, 'rgba(96,138,225,0.4)', 0.04 + breath * 0.04);
        ctx.restore();

        /* ---- Зерно: снимает ступени после растяжения ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.035;
        ctx.drawImage(s.grain, 0, 0, s.grain.width, s.grain.height, 0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.66);

        // На стыке циклов кадр уходит в темноту и возвращается
        const env = SS.smoothstep(Math.min(phase, 1 - phase) / 0.016);
        if (env < 1) {
            ctx.fillStyle = 'rgba(2,4,11,' + (1 - env).toFixed(3) + ')';
            ctx.fillRect(0, 0, w, h);
        }
    },

    /** Доливает строки рабочего буфера в пределах бюджета итераций. */
    fillRows(s, view, buf, budget) {
        const { gw, gh, palette } = s;
        const spanY = buf.spanY;
        const spanX = spanY * (gw / gh);
        const maxIter = view.maxIter;
        const data = buf.image.data;
        const shift = s.paletteShift;
        const pn = palette.n;
        const rgbTab = palette.rgb;

        let work = budget;

        while (s.row < gh) {
            const gy = s.row;
            const cyv = buf.cy - ((gy + 0.5) / gh - 0.5) * spanY;
            let idx = gy * gw * 4;
            let used = 0;

            for (let gx = 0; gx < gw; gx++) {
                const cxv = buf.cx + ((gx + 0.5) / gw - 0.5) * spanX;

                let zx = 0;
                let zy = 0;
                let zx2 = 0;
                let zy2 = 0;
                let i = 0;

                // Классическая итерация z ← z² + c с ранним выходом
                while (i < maxIter && zx2 + zy2 <= 4) {
                    zy = 2 * zx * zy + cyv;
                    zx = zx2 - zy2 + cxv;
                    zx2 = zx * zx;
                    zy2 = zy * zy;
                    i++;
                }
                used += i;

                if (i >= maxIter) {
                    // Внутренность: тёмно-синяя бездна с мягким светом снизу
                    const shade = 5 + 22 * Math.pow(gy / gh, 0.7);
                    data[idx] = shade * 0.55;
                    data[idx + 1] = shade * 1.05;
                    data[idx + 2] = shade * 2.45;
                } else {
                    // Непрерывная (smooth) раскраска: m непрерывно по времени выхода
                    const m = i + 1 - Math.log(0.5 * Math.log(zx2 + zy2)) / Math.LN2;
                    // Полосы циклической палитры: синие долины, золотые пики
                    let u = m * 0.085 + shift;
                    u -= Math.floor(u);
                    const pi = ((u * pn) | 0) * 3;
                    // Внутри колец (у кромки) цвет раскрывается, снаружи притушен
                    const near = Math.pow(SS.clamp(m / (maxIter * 0.55), 0, 1), 0.75);
                    const wgt = 0.30 + 0.70 * near;
                    data[idx] = 3 + rgbTab[pi] * wgt;
                    data[idx + 1] = 8 + rgbTab[pi + 1] * wgt;
                    data[idx + 2] = 24 + rgbTab[pi + 2] * wgt;
                }
                data[idx + 3] = 255;
                idx += 4;
            }

            s.row++;
            work -= used;
            if (work <= 0) break;
        }
    }
});

/** Положение камеры для фазы цикла 0..1. */
function viewAt(s, phase) {
    const spot = s.spots[s.cycle < 0 ? 0 : s.cycle % s.spots.length];
    // Зум идёт линейно в логарифме: постоянная скорость «полёта» вглубь
    const logZoom = spot[2] - 0.9 + 1.75 * phase;    // Дрейф: камера чуть сдвигается, чтобы кадр «дышал»
    const drift = 0.4 / Math.pow(10, logZoom);
    return {
        logZoom: logZoom,
        spanY: 2.55 / Math.pow(10, logZoom),
        cx: spot[0] + Math.sin(phase * 3.1) * drift,
        cy: spot[1] + Math.cos(phase * 2.3) * drift * 0.7,
        maxIter: Math.round(Math.min(420, 130 + 52 * logZoom))
    };
}

/** Палитра-кольцо: тёмно-синий → бирюза → узкое золото → снова синий. */
function buildPalette() {
    const stops = [
        [0.00, 3, 6, 18],
        [0.22, 5, 14, 44],
        [0.40, 8, 28, 74],
        [0.54, 12, 50, 102],
        [0.65, 22, 82, 130],
        [0.73, 46, 116, 148],
        [0.79, 100, 152, 154],
        [0.84, 172, 182, 144],
        [0.88, 236, 206, 136],
        [0.92, 252, 232, 178],
        [0.95, 172, 144, 104],
        [0.98, 34, 34, 46],
        [1.00, 3, 6, 18]
    ];
    const size = 512;
    const rgb = new Uint8ClampedArray(size * 3);
    for (let i = 0; i < size; i++) {
        const t = i / size;
        let a = stops[0];
        let b = stops[stops.length - 1];
        for (let k = 0; k < stops.length - 1; k++) {
            if (t >= stops[k][0] && t <= stops[k + 1][0]) {
                a = stops[k];
                b = stops[k + 1];
                break;
            }
        }
        const f = SS.smoothstep((t - a[0]) / Math.max(1e-6, b[0] - a[0]));
        rgb[i * 3] = SS.lerp(a[1], b[1], f);
        rgb[i * 3 + 1] = SS.lerp(a[2], b[2], f);
        rgb[i * 3 + 2] = SS.lerp(a[3], b[3], f);
    }
    return { rgb: rgb, n: size };
}

/** Квадратный тайл мягкого шума — растягивается на экран как вуаль зерна. */
function makeGrain(size) {
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const img = g.createImageData(size, size);
    const d = img.data;
    const rnd = SS.rng(9182);
    for (let i = 0; i < d.length; i += 4) {
        const v = rnd() * 255;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return cv;
}
