/* Gradient — живой цветовой туман.
 *
 * Несколько крупных светящихся сфер плавают в тёмном поле. Их свечения
 * складываются аддитивно, поэтому на пересечениях возникают новые оттенки.
 * Поверх — тонкий слой шума (зернистость) и виньетка, чтобы не было
 * «пластикового» вида.
 *
 * Всё рисуется в половинном разрешении и растягивается: градиенты мягкие,
 * детализация не нужна, экономия большая.
 */
SS.start({
    title: 'Gradient',

    init(s) {
        s.random = SS.rng(4242);
        s.noise = SS.makeNoise(888);

        // Слой половинного разрешения
        s.low = document.createElement('canvas');
        s.lw = Math.max(2, Math.round(s.w / 2));
        s.lh = Math.max(2, Math.round(s.h / 2));
        s.low.width = s.lw;
        s.low.height = s.lh;
        s.lowCtx = s.low.getContext('2d');

        // Сферы: каждая со своей орбитой и цветом из благородной палитры
        s.orbs = [
            { hue: 255, sat: 72, light: 62, r: 0.34, ox: 0.28, oy: 0.30, ax: 0.22, ay: 0.16, sx: 0.11, sy: 0.077, ph: 0.0 },
            { hue: 285, sat: 68, light: 58, r: 0.28, ox: 0.66, oy: 0.58, ax: 0.18, ay: 0.20, sx: 0.083, sy: 0.121, ph: 2.1 },
            { hue: 210, sat: 76, light: 60, r: 0.30, ox: 0.46, oy: 0.74, ax: 0.24, ay: 0.13, sx: 0.091, sy: 0.062, ph: 4.3 },
            { hue: 330, sat: 64, light: 66, r: 0.20, ox: 0.74, oy: 0.28, ax: 0.14, ay: 0.18, sx: 0.074, sy: 0.104, ph: 1.2 },
            { hue: 190, sat: 70, light: 64, r: 0.16, ox: 0.22, oy: 0.66, ax: 0.12, ay: 0.10, sx: 0.108, sy: 0.088, ph: 3.4 }
        ];

        // Звёздная пыль поверх — мелкие точки
        s.specks = [];
        for (let i = 0; i < 260; i++) {
            s.specks.push({
                x: s.random(),
                y: s.random(),
                r: 0.3 + s.random() * 1.1,
                a: 0.1 + s.random() * 0.4,
                ph: s.random() * SS.TAU,
                sp: 0.2 + s.random() * 0.7
            });
        }

        // Тайл шума для зернистости
        s.grain = document.createElement('canvas');
        s.grain.width = 128;
        s.grain.height = 128;
        const g = s.grain.getContext('2d');
        const img = g.createImageData(128, 128);
        for (let i = 0; i < img.data.length; i += 4) {
            const v = 128 + (s.random() - 0.5) * 90;
            img.data[i] = v;
            img.data[i + 1] = v;
            img.data[i + 2] = v;
            img.data[i + 3] = 255;
        }
        g.putImageData(img, 0, 0);
        s.grainPattern = null;
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const lc = s.lowCtx;
        const lw = s.lw;
        const lh = s.lh;

        /* База: глубокий тёмно-синий с медленной пульсацией */
        const baseHue = 250 + Math.sin(t * 0.05) * 18;
        const base = lc.createLinearGradient(0, 0, lw, lh);
        base.addColorStop(0, SS.hsl(baseHue, 45, 6, 1));
        base.addColorStop(0.5, SS.hsl(baseHue + 18, 48, 9, 1));
        base.addColorStop(1, SS.hsl(baseHue - 12, 42, 4, 1));
        lc.globalCompositeOperation = 'source-over';
        lc.fillStyle = base;
        lc.fillRect(0, 0, lw, lh);

        /* Сферы — аддитивно, в половинном разрешении */
        lc.globalCompositeOperation = 'lighter';
        const breath = 0.88 + 0.12 * Math.sin(t * 0.22);

        for (let i = 0; i < s.orbs.length; i++) {
            const o = s.orbs[i];
            const cx = (o.ox + Math.sin(t * o.sx + o.ph) * o.ax) * lw;
            const cy = (o.oy + Math.cos(t * o.sy + o.ph * 1.7) * o.ay) * lh;
            const r = o.r * Math.min(lw, lh) * (1 + 0.08 * Math.sin(t * 0.3 + o.ph)) * breath;

            const grad = lc.createRadialGradient(cx, cy, 0, cx, cy, r);
            grad.addColorStop(0, SS.hsl(o.hue, o.sat, o.light, 0.85));
            grad.addColorStop(0.35, SS.hsl(o.hue, o.sat, o.light - 8, 0.45));
            grad.addColorStop(0.7, SS.hsl(o.hue + 12, o.sat - 8, o.light - 22, 0.14));
            grad.addColorStop(1, SS.hsl(o.hue + 20, o.sat - 14, o.light - 30, 0));
            lc.fillStyle = grad;
            lc.beginPath();
            lc.arc(cx, cy, r, 0, SS.TAU);
            lc.fill();
        }

        /* Размытие сфер: размываем копию самого себя — бесплатный bloom */
        lc.globalCompositeOperation = 'source-over';

        /* Перенос на экран */
        ctx.drawImage(s.low, 0, 0, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(24 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(s.low, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* Звёздная пыль */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.specks.length; i++) {
            const sp = s.specks[i];
            const a = sp.a * (0.45 + 0.55 * Math.sin(t * sp.sp + sp.ph));
            if (a <= 0.01) continue;
            ctx.fillStyle = 'rgba(225,235,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(sp.x * w, sp.y * h, sp.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Зернистость: тайл шума с низкой прозрачностью, медленно дрейфует */
        if (!s.grainPattern) s.grainPattern = ctx.createPattern(s.grain, 'repeat');
        if (s.grainPattern) {
            ctx.save();
            ctx.globalCompositeOperation = 'overlay';
            ctx.globalAlpha = 0.045;
            const off = (t * 9) % 128;
            ctx.translate(-off, -off);
            ctx.fillStyle = s.grainPattern;
            ctx.fillRect(0, 0, w + 128, h + 128);
            ctx.restore();
        }

        /* Виньетка и мягкая рамка */
        SS.vignette(ctx, w, h, 0.7);

        // Тёплый край снизу — как отражение света
        const warm = ctx.createLinearGradient(0, h * 0.75, 0, h);
        warm.addColorStop(0, 'rgba(255,140,90,0)');
        warm.addColorStop(1, 'rgba(255,120,70,0.055)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = warm;
        ctx.fillRect(0, h * 0.75, w, h * 0.25);
        ctx.restore();
    }
});
