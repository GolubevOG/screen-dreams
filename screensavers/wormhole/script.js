/* Wormhole — полёт внутри изогнутого туннеля.
 *
 * Проекция честная перспективная: кольцо туннеля на расстоянии d видно
 * как эллипс радиуса f/d. Расстояния распределены логарифмически
 * (d = dMin * (dMax/dMin)^u), поэтому кольца на экране идут ровным шагом
 * и сгущаются к центру. u уменьшается со временем — кольца летят на камеру,
 * самое близкое уходит за край и возвращается далёким у точки схода.
 * Ось туннеля вдали изгибается: смещение растёт с d, поэтому вход и выход
 * не совпадают — это и делает туннель «червоточиной».
 *
 * Слои (сзади вперёд):
 *   1. фон: вертикальный градиент + две туманности
 *   2. звёздная пыль за стенками с параллаксом
 *   3. стенки на offscreen-слое половинного разрешения, растянутые с blur
 *   4. резкие кольца и продольные волокна
 *   5. стрики пыли, летящие на камеру
 *   6. яркое ядро у точки схода и виньетка
 */
SS.start({
    title: 'Wormhole',

    init(s) {
        s.rng = SS.rng(90210);

        s.low = document.createElement('canvas');
        s.low.width = Math.max(2, Math.round(s.w / 2));
        s.low.height = Math.max(2, Math.round(s.h / 2));
        s.lowCtx = s.low.getContext('2d');

        s.cx = s.w * 0.5;
        s.cy = s.h * 0.5;
        s.focal = Math.min(s.w, s.h) * 0.92;

        s.dMin = 0.52;   // у самой камеры — кольцо во весь кадр
        s.dMax = 17.0;   // точка схода
        s.ratio = s.dMax / s.dMin;

        s.rings = 56;
        s.speed = 0.055;   // долей шкалы в секунду
        s.viewTilt = 0.74; // наклон камеры: эллипсы сжаты по вертикали
        s.roll = 0.12;     // поворот кадра вокруг оси
        s.lightAngle = -2.2; // откуда падает свет на стенки

        // Стрики пыли: угол в туннеле и расстояние
        s.dust = [];
        for (let i = 0; i < 240; i++) {
            s.dust.push({
                a: s.rng() * SS.TAU,
                u: s.rng(),
                speed: 0.6 + s.rng() * 2.2,
                len: 0.010 + s.rng() * 0.028,
                w: 0.5 + s.rng() * 1.1,
                warm: s.rng() > 0.87
            });
        }

        s.stars = [];
        const n = Math.round((s.w * s.h) / 4600);
        for (let i = 0; i < n; i++) {
            s.stars.push({
                x: s.rng() * s.w,
                y: s.rng() * s.h,
                r: 0.3 + s.rng() * 1.3,
                phase: s.rng() * SS.TAU,
                sp: 0.3 + s.rng() * 1.5,
                depth: 0.3 + s.rng() * 0.7
            });
        }
    },

    frame(s) {
        const { w, h, t } = s;
        const breathe = 0.5 + 0.5 * Math.sin(t * 0.25);

        this.drawDepth(s, breathe);
        this.drawStars(s, t);
        this.buildWalls(s, t, breathe);
        this.compositeWalls(s);
        this.drawRings(s, t, breathe);
        this.drawDust(s, t);
        this.drawCore(s, breathe);
        SS.vignette(s.ctx, w, h, 0.85);
    },

    drawDepth(s, breathe) {
        const { ctx, w, h } = s;

        const bg = ctx.createLinearGradient(0, 0, w * 0.25, h);
        bg.addColorStop(0, '#040714');
        bg.addColorStop(0.40, '#070e24');
        bg.addColorStop(0.74, '#050a19');
        bg.addColorStop(1, '#02030a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Куда смотрит туннель — туда и смещён свет
        const far = this.axis(s, s.dMax);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, far.x, far.y, Math.max(w, h) * 0.52, 'rgba(38,64,146,0.55)', 0.30 + breathe * 0.09);
        SS.glow(ctx, w * 0.16, h * 0.82, Math.max(w, h) * 0.50, 'rgba(74,36,120,0.55)', 0.22 + breathe * 0.07);
        SS.glow(ctx, w * 0.86, h * 0.14, Math.max(w, h) * 0.42, 'rgba(20,72,128,0.55)', 0.20 + breathe * 0.06);
        ctx.restore();
    },

    drawStars(s, t) {
        const { ctx } = s;
        const far = this.axis(s, s.dMax);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.45 + 0.55 * Math.sin(t * st.sp + st.phase);
            const a = tw * st.depth * 0.7;
            if (a < 0.03) continue;
            const px = st.x + (far.x - s.cx) * st.depth * 0.28;
            const py = st.y + (far.y - s.cy) * st.depth * 0.28;
            ctx.fillStyle = st.depth > 0.7
                ? 'rgba(208,228,255,' + a.toFixed(3) + ')'
                : 'rgba(138,170,232,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(px, py, st.r * st.depth, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Центр туннеля на расстоянии d. Близко — в центре кадра, вдали — уводит вбок. */
    axis(s, d) {
        const k = 1 - Math.exp(-d * 0.16);
        const ampX = s.w * (0.045 + 0.012 * Math.sin(s.t * 0.09));
        const ampY = s.h * (0.028 + 0.008 * Math.cos(s.t * 0.07));
        return {
            x: s.cx + Math.sin(d * 0.52 + s.t * 0.10) * ampX * k,
            y: s.cy + Math.cos(d * 0.41 + s.t * 0.08) * ampY * k
        };
    },

    /** Точка на кольце: расстояние d, угол a. Возвращает экранные координаты. */
    point(s, d, a) {
        const o = this.axis(s, d);
        const r = s.focal / d;
        const ang = a + s.roll + d * 0.035; // лёгкая закрутка с глубиной
        // Стенка дышит: каждая глубина искажена своей фазой шума
        const wob = 1 + 0.11 * Math.sin(ang * 3 + d * 1.7 + s.t * 0.42)
                      + 0.05 * Math.sin(ang * 5 - d * 2.4 - s.t * 0.31);
        const px = Math.cos(ang) * r * wob;
        const py = Math.sin(ang) * r * s.viewTilt * wob;
        return { x: o.x + px, y: o.y + py, r: r, ox: o.x, oy: o.y, ang: ang };
    },

    buildWalls(s, t, breathe) {
        const { lowCtx, w } = s;
        const sc = s.low.width / w;
        const N = s.rings;

        lowCtx.setTransform(1, 0, 0, 1, 0, 0);
        lowCtx.clearRect(0, 0, s.low.width, s.low.height);
        lowCtx.save();
        lowCtx.scale(sc, sc);
        lowCtx.globalCompositeOperation = 'lighter';

        // Пояса между соседними кольцами — тело стенок
        for (let i = 0; i < N; i++) {
            const u = ((i / N - t * s.speed) % 1 + 1) % 1;
            const dA = s.dMin * Math.pow(s.ratio, u);
            const dB = s.dMin * Math.pow(s.ratio, Math.min(1, u + 1.6 / N));
            const depth = u;
            const alpha = (0.15 * Math.pow(1 - depth, 1.2) + 0.018) * (0.6 + breathe * 0.8);
            if (alpha < 0.004) continue;

            const steps = 34;
            lowCtx.beginPath();
            for (let p = 0; p <= steps; p++) {
                const a = (p / steps) * SS.TAU;
                const q = this.point(s, dA, a);
                if (p === 0) lowCtx.moveTo(q.x, q.y);
                else lowCtx.lineTo(q.x, q.y);
            }
            for (let p = steps; p >= 0; p--) {
                const a = (p / steps) * SS.TAU;
                const q = this.point(s, dB, a);
                lowCtx.lineTo(q.x, q.y);
            }
            lowCtx.closePath();
            // Цвет пояса зависит от того, освещена ли эта сторона стенки
            const litWave = 0.5 + 0.5 * Math.cos(s.lightAngle - (depth * 2.2));
            lowCtx.fillStyle = SS.hsl(246 - depth * 52 + litWave * 22, 86, 30 + litWave * 26 + (1 - depth) * 14, alpha);
            lowCtx.fill();
        }

        lowCtx.restore();
    },

    compositeWalls(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(18 * s.quality) + 'px)';
        ctx.globalAlpha = 0.9;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.5;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawRings(s, t, breathe) {
        const { ctx } = s;
        const N = s.rings;

        // Продольные волокна — прямые образующие цилиндра
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        const strands = 34;
        for (let k = 0; k < strands; k++) {
            const a0 = (k / strands) * SS.TAU;
            const bright = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(k * 2.3), 2);
            ctx.beginPath();
            for (let j = 0; j <= 24; j++) {
                const u = 0.02 + (j / 24) * 0.96;
                const d = s.dMin * Math.pow(s.ratio, u);
                const q = this.point(s, d, a0);
                if (j === 0) ctx.moveTo(q.x, q.y);
                else ctx.lineTo(q.x, q.y);
            }
            ctx.strokeStyle = 'rgba(104,158,244,' + (0.045 * bright * (0.7 + breathe * 0.6)).toFixed(3) + ')';
            ctx.lineWidth = 1.1;
            ctx.stroke();
        }
        ctx.restore();

        // Кольца
        for (let i = 0; i < N; i++) {
            const u = ((i / N - t * s.speed) % 1 + 1) % 1;
            const depth = u;
            if (depth < 0.004) continue;
            const d = s.dMin * Math.pow(s.ratio, u);
            const hue = 246 - depth * 56;
            const alpha = Math.pow(1 - depth, 1.5) * 0.82 + 0.02;
            const lw = 0.5 + Math.pow(1 - depth, 2.4) * 4.2;

            ctx.beginPath();
            const steps = 60;
            for (let p = 0; p <= steps; p++) {
                const a = (p / steps) * SS.TAU;
                const q = this.point(s, d, a);
                if (p === 0) ctx.moveTo(q.x, q.y);
                else ctx.lineTo(q.x, q.y);
            }
            ctx.closePath();
            ctx.strokeStyle = SS.hsl(hue, 84 + depth * 14, 44 + (1 - depth) * 18, Math.min(1, alpha));
            ctx.lineWidth = lw;
            ctx.stroke();

            // Освещённая дуга: стенка ловит свет с одной стороны и становится теплее
            ctx.beginPath();
            const arcFrom = s.lightAngle - 1.15;
            const arcTo = s.lightAngle + 1.15;
            for (let p = 0; p <= 22; p++) {
                const a = arcFrom + (p / 22) * (arcTo - arcFrom);
                const q = this.point(s, d, a);
                if (p === 0) ctx.moveTo(q.x, q.y);
                else ctx.lineTo(q.x, q.y);
            }
            const lit = Math.pow(1 - depth, 0.8) * 0.85;
            ctx.strokeStyle = SS.hsl(hue + 26, 92, 68, Math.min(1, lit));
            ctx.lineWidth = Math.max(0.7, lw * 1.7);
            ctx.stroke();

            // Тонкая бликующая нить по кромке кольца
            if (depth < 0.4) {
                ctx.strokeStyle = 'rgba(214,238,255,' + ((1 - depth * 2.5) * 0.30).toFixed(3) + ')';
                ctx.lineWidth = Math.max(0.7, lw * 0.8);
                ctx.stroke();
            }
        }
    },

    drawDust(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let i = 0; i < s.dust.length; i++) {
            const p = s.dust[i];
            const u = ((p.u - t * s.speed * p.speed) % 1 + 1) % 1;
            const u2 = Math.min(0.999, u + p.len);
            const d1 = s.dMin * Math.pow(s.ratio, u);
            const d2 = s.dMin * Math.pow(s.ratio, u2);
            const q1 = this.point(s, d1, p.a);
            const q2 = this.point(s, d2, p.a);
            const alpha = Math.pow(1 - u, 1.2) * 0.8;
            if (alpha < 0.02) continue;
            ctx.strokeStyle = p.warm
                ? 'rgba(255,226,192,' + alpha.toFixed(3) + ')'
                : 'rgba(198,230,255,' + alpha.toFixed(3) + ')';
            ctx.lineWidth = p.w * (0.5 + (1 - u) * 2.2);
            ctx.beginPath();
            ctx.moveTo(q1.x, q1.y);
            ctx.lineTo(q2.x, q2.y);
            ctx.stroke();
        }
        ctx.restore();
    },

    drawCore(s, breathe) {
        const { ctx } = s;
        const far = this.axis(s, s.dMax);
        const R = Math.min(s.w, s.h) * 0.030;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.85 + 0.15 * Math.sin(s.t * 0.52);
        SS.glow(ctx, far.x, far.y, R * 11, 'rgba(88,150,255,0.5)', 0.34 * pulse);
        SS.glow(ctx, far.x, far.y, R * 4.4, 'rgba(162,206,255,0.7)', 0.50 * pulse);
        SS.glow(ctx, far.x, far.y, R * 1.7, 'rgba(255,255,255,0.95)', 0.85 * pulse * (0.88 + breathe * 0.24));
        ctx.restore();
    }
});
