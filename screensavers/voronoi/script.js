/* Voronoi — диаграмма Вороного из плавающих точек.
 *
 * Поле «расстояние до ближайшей точки» считается на сетке ~1/5 разрешения
 * в Float32Array, затем раскрашивается: тонкая светлая кромка на границе
 * клеток, мягкая заливка внутри по индексу точки, и «гребни» второго порядка.
 * Точки медленно дрейфуют по синусоидам, поэтому рисунок клеток непрерывно
 * перестраивается, а границы вспыхивают и гаснут.
 *
 * Слои: тёмный фон → поле Вороного → свечение кромок → точки-огоньки →
 * зерно → виньетка.
 */
SS.start({
    title: 'Voronoi',

    init(s) {
        const base = s.isPreview ? 330 : 440;
        s.gh = base;
        s.gw = Math.max(120, Math.round((base * s.w) / s.h));

        s.cv = document.createElement('canvas');
        s.cv.width = s.gw;
        s.cv.height = s.gh;
        s.cvCtx = s.cv.getContext('2d');
        s.image = s.cvCtx.createImageData(s.gw, s.gh);

        // Точки в нормированных координатах: x по ширине, y по высоте
        s.pts = [];
        const rnd = SS.rng(88231);
        const n = 78;
        for (let i = 0; i < n; i++) {
            s.pts.push({
                x: rnd(),
                y: rnd(),
                ax: 0.02 + rnd() * 0.06,
                ay: 0.02 + rnd() * 0.06,
                fx: 0.05 + rnd() * 0.13,
                fy: 0.05 + rnd() * 0.13,
                px: rnd() * SS.TAU,
                py: rnd() * SS.TAU,
                hue: rnd()
            });
        }

        s.grain = makeGrain(256);
        s.depth = buildDepth(s.gw, s.gh);
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const pts = s.pts;

        // Позиции точек на этот кадр: медленный дрейф по синусоидам
        const px = new Float32Array(pts.length * 2);
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            px[i * 2] = p.x + Math.sin(t * p.fx + p.px) * p.ax;
            px[i * 2 + 1] = p.y + Math.cos(t * p.fy + p.py) * p.ay;
        }

        this.renderField(s, px);

        /* ---- Фон: тёмная сталь ---- */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.46, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#0b1424');
        bg.addColorStop(0.55, '#060b15');
        bg.addColorStop(1, '#010307');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* ---- Поле ---- */
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(s.cv, 0, 0, s.gw, s.gh, 0, 0, w, h);
        ctx.restore();

        /* ---- Свечение кромок: размытая копия аддитивно ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(8 * s.quality) + 'px)';
        ctx.globalAlpha = 0.40;
        ctx.drawImage(s.cv, 0, 0, s.gw, s.gh, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.restore();

        /* ---- Огоньки в точках-ядрах ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            const x = px[i * 2] * w;
            const y = px[i * 2 + 1] * h;
            const pulse = 0.5 + 0.5 * Math.sin(t * 0.9 + p.px * 3);
            SS.glow(ctx, x, y, 26 + pulse * 12, 'rgba(140,220,255,0.55)', 0.10 + pulse * 0.10);
        }
        ctx.restore();

        /* ---- Зерно ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.05;
        ctx.drawImage(s.grain, 0, 0, s.grain.width, s.grain.height, 0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.72);
    },

    /**
     * Поле Вороного: для каждого пикселя ищем две ближайшие точки.
     * d1 — расстояние до ближайшей, d2 — до второй. Разница d2 − d1 мала
     * ровно на границе клеток — оттуда берём светящуюся кромку.
     */
    renderField(s, px) {
        const { gw, gh, image } = s;
        const data = image.data;
        const depth = s.depth;
        const pts = s.pts;
        const n = pts.length;
        const shift = s.t * 0.06;
        // Медленно плывущая фаза оттенка: цвет клеток «переливается» во времени
        const huePhase = s.t * 0.05;

        for (let gy = 0; gy < gh; gy++) {
            const ny = (gy + 0.5) / gh;
            let idx = gy * gw * 4;

            for (let gx = 0; gx < gw; gx++) {
                const nx = (gx + 0.5) / gw;

                let d1 = 1e9;
                let d2 = 1e9;
                let i1 = 0;
                let i2 = 0;

                for (let i = 0; i < n; i++) {
                    const dx = (nx - px[i * 2]) * 1.7778;  // компенсируем аспект
                    const dy = ny - px[i * 2 + 1];
                    const d = dx * dx + dy * dy;
                    if (d < d1) {
                        d2 = d1;
                        i2 = i1;
                        d1 = d;
                        i1 = i;
                    } else if (d < d2) {
                        d2 = d;
                        i2 = i;
                    }
                }

                const edge = Math.sqrt(d2) - Math.sqrt(d1);
                // 0 на границе, 1 в глубине клетки
                const fill = SS.clamp(edge / 0.030, 0, 1);
                const core = 1 - fill;

                // Цвет клетки: смесь двух ближайших точек даёт мягкий перелив.
                // Большинство клеток холодные, часть — золотые.
                const warmA = Math.sin((pts[i1].hue + huePhase) * SS.TAU) > 0.55 ? 1 : 0;
                const warmB = Math.sin((pts[i2].hue + huePhase) * SS.TAU) > 0.55 ? 1 : 0;
                const mixB = 1 - SS.smoothstep(fill * 1.4);
                const warm = warmA + (warmB - warmA) * mixB;
                const gold = 0.5 + 0.5 * Math.sin(s.t * 0.18 + pts[i1].hue * 9);

                // Заливка: тёмная, чуть светлее к центру клетки
                const base = 5 + fill * 13;
                let r = base * 0.62 + warm * gold * 34;
                let g = base * 1.10 + warm * gold * 21;
                let b = base * 2.0 - warm * gold * 8;

                // Волна цвета внутри клетки: медленный перелив холодного света
                const ripple = Math.sin(nx * 5 + ny * 4 + s.t * 0.4) * 0.5 + 0.5;
                r += ripple * 2;
                g += ripple * 5;
                b += ripple * 11;

                // Кромка: тонкая яркая линия, вспыхивает волной по полю
                const glow = Math.pow(core, 3.2) * (0.62 + 0.38 * Math.sin(s.t * 0.45 + nx * 9 + ny * 6));
                r += glow * (132 + warm * 123);
                g += glow * (198 + warm * 12);
                b += glow * (250 - warm * 120);

                // Дальняя дымка по вертикали
                const dz = depth[gy * gw + gx];
                r += dz * 4;
                g += dz * 7;
                b += dz * 12;

                data[idx] = r;
                data[idx + 1] = g;
                data[idx + 2] = b;
                data[idx + 3] = 255;
                idx += 4;
            }
        }
        s.cvCtx.putImageData(image, 0, 0);
    }
});

/** Вертикальный градиент «глубины»: снизу темнее, сверху чуть светлее. */
function buildDepth(gw, gh) {
    const arr = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) {
        const v = 1 - gy / gh;
        for (let gx = 0; gx < gw; gx++) arr[gy * gw + gx] = v * v;
    }
    return arr;
}

/** Квадратный тайл шума — вуаль зерна поверх градиентов. */
function makeGrain(size) {
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const img = g.createImageData(size, size);
    const d = img.data;
    const rnd = SS.rng(6053);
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
