/* Moiré — интерференция концентрических решёток.
 *
 * Три радиальные решётки (кольца с разным шагом) заранее нарисованы в
 * offscreen-канвасы и окрашены в свои цвета. Каждый кадр решётки накладываются
 * друг на друга аддитивно, каждая со своим смещением центра, поворотом и
 * масштабом. Крупные интерференционные полосы возникают сами, из наложения —
 * никакой покадровой математики не нужно.
 *
 * Слои: тёмный фон с градиентом → три решётки → их общий ореол → зерно →
 * виньетка.
 */
SS.start({
    title: 'Moiré',

    init(s) {
        s.random = SS.rng(20260101);
        s.grain = makeGrain(256);

        // Радиус решётки: с запасом, чтобы при сдвигах не было пустых краёв
        s.rad = Math.round(Math.hypot(s.w, s.h) * 0.62);
        s.big = s.rad * 2;

        // Три решётки: похожий, но не одинаковый шаг колец — именно разница
        // шагов и даёт крупные интерференционные «лепестки»
        s.gratings = [
            { cv: makeRadialGrating(s.big, 30.0, 'rgba(70,190,245,1)'), tilt: 0.0, scale: 1.0, alpha: 0.30 },
            { cv: makeRadialGrating(s.big, 31.8, 'rgba(255,186,72,1)'), tilt: 0.9, scale: 1.045, alpha: 0.26 },
            { cv: makeRadialGrating(s.big, 33.9, 'rgba(126,104,235,1)'), tilt: 1.8, scale: 0.955, alpha: 0.22 }
        ];

        // Орбиты центров: разнесены далеко друг от друга — именно смещение
        // центров даёт классические «лепестки» муара, а не просто мишень
        s.orbits = [
            { r: 0.16, sp: 0.062, ph: 0.0 },
            { r: 0.20, sp: -0.041, ph: 2.1 },
            { r: 0.13, sp: 0.030, ph: 4.3 }
        ];

        s.off = document.createElement('canvas');
        s.off.width = Math.max(2, Math.round(s.w / 2));
        s.off.height = Math.max(2, Math.round(s.h / 2));
        s.offCtx = s.off.getContext('2d');
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* ---- Фон: почти чёрная сталь с холодным градиентом ---- */
        const bg = ctx.createRadialGradient(w * 0.42, h * 0.4, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#0d1430');
        bg.addColorStop(0.5, '#050813');
        bg.addColorStop(1, '#010206');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* ---- Общее дыхание: масштаб всей сцены 5% ---- */
        const breath = 1 + 0.05 * Math.sin(t * 0.19);
        const half = Math.max(w, h) * 0.5;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.gratings.length; i++) {
            const g = s.gratings[i];
            const o = s.orbits[i];
            const cx = w * 0.5 + Math.cos(t * o.sp + o.ph) * w * o.r;
            const cy = h * 0.5 + Math.sin(t * o.sp * 1.3 + o.ph) * h * o.r;

            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(t * 0.012 * (i % 2 ? -1 : 1) + g.tilt);
            const k = (g.scale * breath * half * 2) / s.big;
            ctx.scale(k, k);
            ctx.globalAlpha = g.alpha;
            ctx.drawImage(g.cv, -s.big * 0.5, -s.big * 0.5);
            ctx.restore();
        }
        ctx.restore();

        /* ---- Ореол: размытая копия всей картины даёт сияние полосам ---- */
        const octx = s.offCtx;
        octx.clearRect(0, 0, s.off.width, s.off.height);
        octx.drawImage(s.canvas, 0, 0, s.canvas.width, s.canvas.height, 0, 0, s.off.width, s.off.height);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(20 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(s.off, 0, 0, s.off.width, s.off.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.restore();

        /* ---- Центральный свет: тёплое пятно, «источник» картины ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.5 + 0.5 * Math.sin(t * 0.23 + 1.2);
        SS.glow(ctx, w * 0.5, h * 0.5, Math.min(w, h) * 0.5, 'rgba(255,214,140,0.45)', 0.05 + pulse * 0.05);
        ctx.restore();

        /* ---- Зерно ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.028;
        ctx.drawImage(s.grain, 0, 0, s.grain.width, s.grain.height, 0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.70);
    }
});

/**
 * Радиальная решётка: кольца с постоянным шагом, скважность ~50%.
 * Такая «прямоугольная» радиальная волна даёт самый контрастный муар.
 */
function makeRadialGrating(size, step, color) {
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const c = size * 0.5;
    g.translate(c, c);

    const R = c * 1.02;
    // Полутон-прозрачность у самого центра гасим, иначе там белое пятно
    for (let r = step * 0.5; r < R; r += step) {
        const fade = Math.min(1, r / (step * 6));
        g.globalAlpha = fade;
        g.strokeStyle = color;
        g.lineWidth = step * 0.42;
        g.beginPath();
        g.arc(0, 0, r, 0, SS.TAU);
        g.stroke();
    }
    return cv;
}

/** Квадратный тайл шума — вуаль зерна поверх градиентов. */
function makeGrain(size) {
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const img = g.createImageData(size, size);
    const d = img.data;
    const rnd = SS.rng(31337);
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
