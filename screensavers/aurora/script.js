/* Aurora — полярное сияние над замёрзшим озером.
 *
 * Слои (сзади вперёд):
 *   1. ночное небо с градиентом и млечным путём
 *   2. звёзды с мерцанием
 *   3. занавеси сияния на offscreen-слое: мягкое гало + резкие лучи
 *   4. силуэт гор в две гряды со снежной кромкой
 *   5. отражение сияния в воде с рябью
 *   6. дымка у горизонта и виньетка
 */
SS.start({
    title: 'Aurora',

    init(s) {
        s.noise = SS.makeNoise(1337);
        s.noise2 = SS.makeNoise(4242);
        s.random = SS.rng(20261125);

        // Слой сияния — половинное разрешение, растягивается на композите
        s.sky = document.createElement('canvas');
        s.offW = Math.max(2, Math.round(s.w / 2));
        s.offH = Math.max(2, Math.round(s.h / 2));
        s.sky.width = s.offW;
        s.sky.height = s.offH;
        s.skyCtx = s.sky.getContext('2d');

        // Слой отражения — отдельный, чтобы не затирать сияние
        s.refl = document.createElement('canvas');
        s.refl.width = s.offW;
        s.refl.height = s.offH;
        s.reflCtx = s.refl.getContext('2d');

        s.stars = [];
        const count = Math.round((s.w * s.h) / 3800);
        for (let i = 0; i < count; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.h * 0.7,
                r: 0.3 + s.random() * 1.6,
                phase: s.random() * SS.TAU,
                speed: 0.4 + s.random() * 1.8,
                warm: s.random() > 0.82
            });
        }

        s.horizon = s.h * 0.70;
        const step = 4;

        const far = [];
        for (let x = 0; x <= s.w + step; x += step) {
            const n = s.noise.fbm(x * 0.00075, 11.3, 5, 2.05, 0.58);
            const ridgeMod = Math.sin(x * 0.00042 + 1.2) * 0.5 + 0.5;
            far.push({ x: x, y: s.horizon - Math.pow(n, 1.35) * s.h * (0.30 + ridgeMod * 0.26) });
        }
        s.farRidge = far;

        const near = [];
        for (let x = 0; x <= s.w + step; x += step) {
            const n = s.noise.fbm(x * 0.0016, 3.7, 5, 2.2, 0.52);
            const n2 = s.noise.fbm(x * 0.007, 21.1, 3, 2.4, 0.45);
            const hgt = Math.pow(n * 0.70 + n2 * 0.30, 1.75);
            near.push({ x: x, y: s.horizon - hgt * s.h * 0.30 });
        }
        s.ridge = near;

        s.ripples = [];
        for (let i = 0; i < 120; i++) {
            s.ripples.push({
                x: s.random() * s.w,
                y: s.horizon + 8 + s.random() * (s.h - s.horizon),
                len: 14 + s.random() * 120,
                phase: s.random() * SS.TAU,
                speed: 0.3 + s.random() * 0.9
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon;

        /* ---- 1. Небо ---- */
        const sky = ctx.createLinearGradient(0, 0, 0, horizon);
        sky.addColorStop(0, '#02040b');
        sky.addColorStop(0.30, '#051223');
        sky.addColorStop(0.62, '#061c2c');
        sky.addColorStop(0.88, '#082936');
        sky.addColorStop(1, '#0a333e');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, horizon);

        // Млечный путь
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 30; i++) {
            const p = i / 29;
            const cx = w * (-0.05 + p * 1.1);
            const cy = horizon * (0.74 - p * 0.62);
            const r = w * 0.10 + Math.sin(p * Math.PI) * w * 0.06;
            SS.glow(ctx, cx, cy, r, 'rgba(74,104,180,0.55)', 0.12 * Math.sin(p * Math.PI));
        }
        ctx.restore();

        /* ---- 2. Звёзды ---- */
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            if (st.y > horizon) continue;
            const twinkle = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            const alpha = twinkle * 0.95;
            if (alpha < 0.03) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,232,200,' + alpha.toFixed(3) + ')'
                : 'rgba(206,228,255,' + alpha.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
            if (st.r > 1.3) {
                SS.glow(ctx, st.x, st.y, st.r * 6, 'rgba(170,205,255,0.5)', alpha * 0.4);
            }
        }

        /* ---- 3. Сияние ---- */
        const glowStrength = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.17));
        this.buildSky(s, horizon, glowStrength);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Мягкое гало
        ctx.filter = 'blur(' + Math.round(14 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55 * glowStrength;
        ctx.drawImage(s.sky, 0, 0, w, horizon);

        // Средняя мягкость — объём
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.40 * glowStrength;
        ctx.drawImage(s.sky, 0, 0, w, horizon);

        // Структура лучей — почти без размытия
        ctx.filter = 'blur(' + Math.round(1.5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.42 * glowStrength;
        ctx.drawImage(s.sky, 0, 0, w, horizon);

        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- 4. Горы ---- */
        this.fillRidge(s, s.farRidge, horizon, '#07161f', '#020a12', 0.55);
        this.fillRidge(s, s.ridge, horizon, '#040d14', '#01050a', 1);

        /* ---- 5. Вода ---- */
        const waterH = h - horizon;
        const water = ctx.createLinearGradient(0, horizon, 0, h);
        water.addColorStop(0, '#05171f');
        water.addColorStop(0.35, '#020c13');
        water.addColorStop(1, '#000306');
        ctx.fillStyle = water;
        ctx.fillRect(0, horizon, w, waterH);

        this.drawReflection(s, horizon, waterH, glowStrength);

        /* ---- 6. Ледяная кромка ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const edge = ctx.createLinearGradient(0, horizon - 3, 0, horizon + 4);
        edge.addColorStop(0, 'rgba(110,255,220,0)');
        edge.addColorStop(0.45, 'rgba(110,255,220,' + (0.22 + 0.14 * glowStrength).toFixed(3) + ')');
        edge.addColorStop(1, 'rgba(110,255,220,0)');
        ctx.fillStyle = edge;
        ctx.fillRect(0, horizon - 3, w, 7);
        ctx.restore();

        /* ---- 7. Дымка у горизонта ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haze = ctx.createLinearGradient(0, horizon - h * 0.22, 0, horizon + 4);
        haze.addColorStop(0, 'rgba(18,70,64,0)');
        haze.addColorStop(1, 'rgba(38,140,118,' + (0.14 * glowStrength).toFixed(3) + ')');
        ctx.fillStyle = haze;
        ctx.fillRect(0, horizon - h * 0.22, w, h * 0.22 + 4);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.78);
    },

    /** Заливает гряду гор и рисует светлую кромку по вершинам. */
    fillRidge(s, ridge, horizon, topColor, bottomColor, edgeAlpha) {
        const { ctx, w } = s;

        ctx.beginPath();
        ctx.moveTo(0, horizon + 2);
        for (let i = 0; i < ridge.length; i++) ctx.lineTo(ridge[i].x, ridge[i].y);
        ctx.lineTo(w, horizon + 2);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, horizon - s.h * 0.42, 0, horizon + 2);
        grad.addColorStop(0, topColor);
        grad.addColorStop(1, bottomColor);
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < ridge.length; i++) {
            const p = ridge[i];
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = 'rgba(130,215,210,' + (0.16 * edgeAlpha).toFixed(3) + ')';
        ctx.lineWidth = 1.1;
        ctx.stroke();
    },

    buildSky(s, horizon, glowStrength) {
        const { skyCtx, offW, offH, t } = s;
        const noise = s.noise;
        const scaleY = offH / s.h;

        skyCtx.clearRect(0, 0, offW, offH);
        skyCtx.globalCompositeOperation = 'lighter';

        const groups = [
            { yBase: 0.46, amp: 0.13, alpha: 0.42, hue: 148, speed: 0.085, rays: 100, wMul: 0.85 },
            { yBase: 0.36, amp: 0.16, alpha: 0.30, hue: 184, speed: 0.052, rays: 130, wMul: 0.70 },
            { yBase: 0.28, amp: 0.10, alpha: 0.19, hue: 290, speed: 0.125, rays: 70, wMul: 0.95 }
        ];

        for (let g = 0; g < groups.length; g++) {
            const grp = groups[g];
            const step = offW / grp.rays;

            for (let i = 0; i < grp.rays; i++) {
                const x = i * step;
                const u = i / grp.rays;

                // Пучки: низкочастотная огибающая, внутри — тонкая структура
                const bundle = noise(u * 3.2 + g * 13.7, t * grp.speed * 0.35 + g * 3.1);
                const fine = noise(u * 19 + g * 5.3, t * grp.speed * 0.9 + g * 7.7);
                const wave = Math.sin(u * 5.2 + t * 0.21 + g * 1.7) * 0.5 + 0.5;

                const envelope = Math.pow(bundle, 1.7);
                const strength = envelope * (0.45 + fine * 0.85);

                const top = horizon * (grp.yBase - bundle * grp.amp * 0.85 - fine * grp.amp * 0.2);
                const bottom = horizon * (grp.yBase + grp.amp * 1.9 + wave * grp.amp * 1.5);
                if (bottom <= top) continue;

                const hueShift = (fine - 0.5) * 46;
                const a = grp.alpha * (0.12 + strength * 1.55) * (0.5 + wave * 0.5) * glowStrength;
                if (a < 0.004) continue;

                const grad = skyCtx.createLinearGradient(0, top * scaleY, 0, bottom * scaleY);
                grad.addColorStop(0, SS.hsl(grp.hue + hueShift, 96, 78, 0));
                grad.addColorStop(0.08, SS.hsl(grp.hue + hueShift, 99, 74, Math.min(0.85, a * 1.8)));
                grad.addColorStop(0.36, SS.hsl(grp.hue + hueShift - 14, 94, 63, a));
                grad.addColorStop(0.72, SS.hsl(grp.hue + hueShift - 44, 89, 50, a * 0.30));
                grad.addColorStop(1, SS.hsl(grp.hue + hueShift - 66, 82, 42, 0));

                skyCtx.fillStyle = grad;
                const bw = step * grp.wMul * (0.8 + fine * 2.4 + envelope * 1.6);
                skyCtx.fillRect(x - bw * 0.5, top * scaleY, bw, (bottom - top) * scaleY);
            }
        }

        // Отдельные яркие «шпили» над занавесью
        for (let i = 0; i < 14; i++) {
            const u = (i + 0.5) / 14;
            const jitter = noise(u * 5.3, t * 0.2 + i * 1.7);
            if (jitter < 0.45) continue;
            const x = (u + (jitter - 0.5) * 0.06) * offW;
            const topY = horizon * (0.06 + jitter * 0.16) * scaleY;
            const botY = horizon * (0.44 + jitter * 0.12) * scaleY;
            const grad = skyCtx.createLinearGradient(0, topY, 0, botY);
            grad.addColorStop(0, SS.hsl(170, 98, 82, 0));
            grad.addColorStop(0.3, SS.hsl(172, 98, 74, 0.16 * glowStrength * jitter));
            grad.addColorStop(1, SS.hsl(180, 92, 58, 0));
            skyCtx.fillStyle = grad;
            skyCtx.fillRect(x - 1.2, topY, 2.4, botY - topY);
        }

        skyCtx.globalCompositeOperation = 'source-over';
    },

    drawReflection(s, horizon, waterH, glowStrength) {
        const { ctx, w, h, t, reflCtx, offW, offH } = s;
        const noise = s.noise2;

        // Отражение = сияние, перевёрнутое и сжатое по вертикали
        const srcH = Math.round(horizon * 0.62 * (offH / h));
        const dstH = Math.round(waterH * 0.55 * (offH / h));

        if (srcH > 2 && dstH > 2) {
            reflCtx.clearRect(0, 0, offW, offH);
            reflCtx.save();
            reflCtx.translate(0, dstH);
            reflCtx.scale(1, -1);
            reflCtx.drawImage(s.sky, 0, 0, offW, srcH, 0, 0, offW, srcH);
            reflCtx.restore();

            // Вертикальная маска: отражение угасает к низу
            reflCtx.globalCompositeOperation = 'destination-in';
            const mask = reflCtx.createLinearGradient(0, 0, 0, dstH);
            mask.addColorStop(0, 'rgba(0,0,0,0.95)');
            mask.addColorStop(0.45, 'rgba(0,0,0,0.42)');
            mask.addColorStop(1, 'rgba(0,0,0,0)');
            reflCtx.fillStyle = mask;
            reflCtx.fillRect(0, 0, offW, dstH);
            reflCtx.globalCompositeOperation = 'source-over';

            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.filter = 'blur(' + Math.round(7 * s.quality) + 'px)';
            ctx.globalAlpha = 0.34 * glowStrength;
            ctx.drawImage(s.refl, 0, 0, offW, dstH, 0, horizon, w, waterH * 0.55);
            ctx.filter = 'none';
            ctx.globalAlpha = 1;
            ctx.restore();

            // Второй слой — яркое ядро отражения у самой кромки воды
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.filter = 'blur(' + Math.round(3 * s.quality) + 'px)';
            ctx.globalAlpha = 0.26 * glowStrength;
            ctx.drawImage(s.refl, 0, 0, offW, dstH * 0.5, 0, horizon, w, waterH * 0.30);
            ctx.filter = 'none';
            ctx.globalAlpha = 1;
            ctx.restore();
        }

        // Горизонтальные блики
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 34; i++) {
            const p = i / 34;
            const y = horizon + Math.pow(p, 1.6) * waterH;
            const mag = noise(p * 3, t * 0.6);
            const a = 0.08 * (1 - p) * (0.4 + 0.6 * Math.sin(t * 0.9 + i * 0.7)) * (0.4 + mag);
            const grad = ctx.createLinearGradient(0, y, w, y);
            grad.addColorStop(0, 'rgba(60,235,195,0)');
            grad.addColorStop(0.3, 'rgba(60,235,195,' + a.toFixed(3) + ')');
            grad.addColorStop(0.7, 'rgba(60,235,195,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(60,235,195,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(0, y, w, 1 + p * 1.4);
        }

        for (let i = 0; i < s.ripples.length; i++) {
            const rp = s.ripples[i];
            const a = 0.045 + 0.075 * (0.5 + 0.5 * Math.sin(t * rp.speed + rp.phase));
            ctx.strokeStyle = 'rgba(110,215,200,' + a.toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(rp.x, rp.y);
            ctx.lineTo(rp.x + rp.len, rp.y + Math.sin(t * 0.6 + rp.phase) * 1.4);
            ctx.stroke();
        }
        ctx.restore();
    }
});
