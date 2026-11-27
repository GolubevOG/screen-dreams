/* Metaballs — ртутные капли, которые сливаются и расходятся.
 *
 * Скалярное поле считается на сетке ~1/3.5 разрешения в Float32Array:
 * для каждой ячейки суммируется вклад капель 1/(1 + d²/r²)². Затем поле
 * раскрашивается в три зоны: тело (металл), кромка (светящийся контур) и
 * фон. По градиенту поля строится нормаль — от неё идёт блик, поэтому капли
 * выглядят объёмными, а не плоскими пятнами.
 *
 * Слои: тёмный фон с туманностью → поле капель → блики-спекуляры по нормали →
 * мягкое внешнее свечение → зерно → виньетка.
 */
SS.start({
    title: 'Metaballs',

    init(s) {
        s.random = SS.rng(778899);

        const base = s.isPreview ? 260 : 340;
        s.gh = base;
        s.gw = Math.max(120, Math.round((base * s.w) / s.h));

        s.field = new Float32Array(s.gw * s.gh);
        s.cv = document.createElement('canvas');
        s.cv.width = s.gw;
        s.cv.height = s.gh;
        s.cvCtx = s.cv.getContext('2d');
        s.image = s.cvCtx.createImageData(s.gw, s.gh);

        // Капли: центр в долях экрана, свои частоты покачивания
        s.blobs = [];
        const defs = [
            { x: 0.30, y: 0.42, r: 0.17, ax: 0.16, ay: 0.13, fx: 0.19, fy: 0.23 },
            { x: 0.62, y: 0.38, r: 0.19, ax: 0.17, ay: 0.15, fx: 0.15, fy: 0.21 },
            { x: 0.48, y: 0.62, r: 0.20, ax: 0.20, ay: 0.14, fx: 0.22, fy: 0.17 },
            { x: 0.78, y: 0.66, r: 0.13, ax: 0.12, ay: 0.13, fx: 0.27, fy: 0.19 },
            { x: 0.20, y: 0.72, r: 0.12, ax: 0.13, ay: 0.11, fx: 0.18, fy: 0.29 },
            { x: 0.86, y: 0.26, r: 0.10, ax: 0.10, ay: 0.12, fx: 0.31, fy: 0.16 },
            { x: 0.14, y: 0.24, r: 0.09, ax: 0.11, ay: 0.10, fx: 0.24, fy: 0.26 },
            { x: 0.50, y: 0.20, r: 0.11, ax: 0.15, ay: 0.12, fx: 0.20, fy: 0.24 },
            { x: 0.36, y: 0.86, r: 0.10, ax: 0.14, ay: 0.09, fx: 0.26, fy: 0.22 },
            { x: 0.68, y: 0.86, r: 0.09, ax: 0.11, ay: 0.10, fx: 0.29, fy: 0.18 },
            { x: 0.92, y: 0.50, r: 0.08, ax: 0.09, ay: 0.13, fx: 0.33, fy: 0.21 },
            { x: 0.06, y: 0.50, r: 0.08, ax: 0.08, ay: 0.12, fx: 0.21, fy: 0.30 }
        ];
        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            s.blobs.push({
                x: d.x,
                y: d.y,
                r: d.r,
                ax: d.ax,
                ay: d.ay,
                fx: d.fx,
                fy: d.fy,
                ph: s.random() * SS.TAU,
                ph2: s.random() * SS.TAU
            });
        }

        s.grain = makeGrain(256);
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Позиции капель на этот кадр (в долях экрана)
        const bx = new Float32Array(s.blobs.length);
        const by = new Float32Array(s.blobs.length);
        const br = new Float32Array(s.blobs.length);
        const breathe = 1 + 0.07 * Math.sin(t * 0.24);
        for (let i = 0; i < s.blobs.length; i++) {
            const b = s.blobs[i];
            bx[i] = b.x + Math.sin(t * b.fx + b.ph) * b.ax;
            by[i] = b.y + Math.cos(t * b.fy + b.ph2) * b.ay;
            br[i] = b.r * breathe * (1 + 0.12 * Math.sin(t * 0.7 + b.ph * 2));
        }

        this.renderField(s, bx, by, br);

        /* ---- Фон: тёмная бездна с холодной туманностью ---- */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.82);
        bg.addColorStop(0, '#081426');
        bg.addColorStop(0.5, '#040a14');
        bg.addColorStop(1, '#010205');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* ---- Поле ---- */
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(s.cv, 0, 0, s.gw, s.gh, 0, 0, w, h);
        ctx.restore();

        /* ---- Внешнее свечение: размытая копия аддитивно ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(16 * s.quality) + 'px)';
        ctx.globalAlpha = 0.34;
        ctx.drawImage(s.cv, 0, 0, s.gw, s.gh, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.restore();

        /* ---- Зерно ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.030;
        ctx.drawImage(s.grain, 0, 0, s.grain.width, s.grain.height, 0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.78);
    },

    /**
     * Считает поле и раскрашивает. Нормаль берётся из разностей поля в
     * соседних ячейках — по ней строится блик, дающий металлический объём.
     */
    renderField(s, bx, by, br) {
        const { gw, gh, field, image } = s;
        const data = image.data;
        const n = bx.length;

        // --- 1. Скалярное поле: сумма ядер 1/(1 + d²/r²)² ---
        // Считаем в единицах сетки: ячейки квадратные, так что капли остаются
        // круглыми при любом аспекте экрана.
        field.fill(0);
        for (let i = 0; i < n; i++) {
            const cxg = bx[i] * gw;
            const cyg = by[i] * gh;
            const rg = br[i] * gh;
            const invR2 = 1 / (rg * rg);

            // Ограничиваем проход рамкой капли: остальное даёт ноль
            const gx0 = Math.max(0, Math.floor(cxg - rg * 2.6));
            const gx1 = Math.min(gw - 1, Math.ceil(cxg + rg * 2.6));
            const gy0 = Math.max(0, Math.floor(cyg - rg * 2.6));
            const gy1 = Math.min(gh - 1, Math.ceil(cyg + rg * 2.6));

            for (let gy = gy0; gy <= gy1; gy++) {
                const dy = gy + 0.5 - cyg;
                const dy2 = dy * dy;
                let idx = gy * gw + gx0;
                for (let gx = gx0; gx <= gx1; gx++, idx++) {
                    const dx = gx + 0.5 - cxg;
                    const q = 1 + (dx * dx + dy2) * invR2;
                    field[idx] += 1 / (q * q);
                }
            }
        }

        // --- 2. Раскраска по порогу с нормалью для блика ---
        const TH = 0.55;      // порог «тела»
        for (let gy = 0; gy < gh; gy++) {
            const ny = (gy + 0.5) / gh;
            let idx = gy * gw * 4;
            for (let gx = 0; gx < gw; gx++) {
                const fi = gy * gw + gx;
                const v = field[fi];

                if (v < TH * 0.62) {
                    // Фон: очень тёмная холодная дымка
                    const haze = Math.min(1, v / TH);
                    data[idx] = 4 + haze * 7;
                    data[idx + 1] = 9 + haze * 14;
                    data[idx + 2] = 20 + haze * 28;
                    data[idx + 3] = 255;
                    idx += 4;
                    continue;
                }

                // Нормаль из градиента поля (центральные разности).
                // Для скорости берём соседей с шагом 1 только если поле здесь крутое.
                const xl = field[fi - (gx > 0 ? 1 : 0)];
                const xr = field[fi + (gx < gw - 1 ? 1 : 0)];
                const yu = field[fi - (gy > 0 ? gw : 0)];
                const yd = field[fi + (gy < gh - 1 ? gw : 0)];
                let nx = xl - xr;
                let nyv = yu - yd;
                const gmag = Math.hypot(nx, nyv);
                // На плоской вершине капли градиент ~0: нормировать нельзя,
                // иначе получаются случайные «кометы» вместо ровного блика.
                const flat = SS.smoothstep(gmag * 42);
                const inv = 1 / (gmag || 1);
                nx *= inv;
                nyv *= inv;

                // Твёрдость: 0 у порога, 1 в глубине капли
                const solid = SS.clamp((v - TH) / (TH * 2.4), 0, 1);
                // Кромка: узкая зона сразу над порогом
                const rim = SS.clamp((v - TH * 0.80) / (TH * 0.55), 0, 1);
                const edge = Math.pow(rim, 3.0) * (1 - solid * 0.85);

                // Освещение: свет сверху-слева, отражение по нормали
                const lambert = SS.clamp(-nx * 0.42 - nyv * 0.80 + 0.30, 0, 1);
                const spec = Math.pow(SS.clamp(-nx * 0.44 - nyv * 0.88, 0, 1), 30) * flat;

                // Тело — ртуть: тёмная сталь с синевой, светлеет к вершине
                const bodyL = 0.10 + lambert * 0.26 + solid * 0.20;
                let r = 30 * bodyL * 2.3;
                let g = 38 * bodyL * 2.5;
                let b = 54 * bodyL * 2.7;

                // Голубое свечение кромки: цветной контур по силуэту
                r += edge * 110;
                g += edge * 200;
                b += edge * 255;

                // Спекуляр — белый блик по нормали
                r += spec * 250;
                g += spec * 252;
                b += spec * 255;

                // Тёплый подсвет снизу: золотое отражение у нижней кромки
                const warm = SS.clamp((nyv - 0.28) * 2.4, 0, 1) * (1 - solid * 0.6) * flat;
                r += warm * 120;
                g += warm * 76;
                b += warm * 16;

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

/** Квадратный тайл шума — вуаль зерна поверх градиентов. */
function makeGrain(size) {
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const img = g.createImageData(size, size);
    const d = img.data;
    const rnd = SS.rng(2468);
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
