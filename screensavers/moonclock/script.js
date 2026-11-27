/* Moon Clock — часы с реальной фазой Луны.
 *
 * Фаза считается по юлианской дате: возраст лунного цикла 0..29.53 суток
 * переводится в долю освещённого диска и угол терминатора. Терминатор
 * рисуется эллипсом — так фаза выглядит физически правильно, а не как
 * сдвинутый круг.
 *
 * Кратеры: набор пятен с постоянными координатами, сдвигаются вместе с
 * диском (Луна всегда повёрнута одной стороной), подсвечиваются по фазе.
 *
 * Слои: звёздное небо → ореол → диск с рельефом → терминатор → цифры
 * времени → подпись фазы → виньетка.
 */
SS.start({
    title: 'Moon Clock',

    init(s) {
        s.random = SS.rng(1969);
        s.noise = SS.makeNoise(3563);

        /* Звёзды */
        s.stars = [];
        for (let i = 0; i < 320; i++) {
            s.stars.push({
                x: s.random(),
                y: s.random(),
                r: 0.3 + s.random() * 1.4,
                a: 0.15 + s.random() * 0.6,
                ph: s.random() * SS.TAU,
                sp: 0.2 + s.random() * 1.0
            });
        }

        /* Кратеры в полярных координатах диска: [угол, радиус, размер, глубина] */
        s.craters = [];
        const craterSpec = [
            [0.4, 0.22, 0.10, 0.55], [1.9, 0.48, 0.075, 0.7], [3.1, 0.16, 0.06, 0.45],
            [4.2, 0.55, 0.085, 0.6], [5.4, 0.30, 0.055, 0.4], [2.5, 0.62, 0.065, 0.5],
            [0.9, 0.70, 0.045, 0.35], [3.8, 0.72, 0.05, 0.4], [5.9, 0.66, 0.04, 0.3],
            [1.3, 0.34, 0.035, 0.3], [4.7, 0.12, 0.04, 0.32], [2.0, 0.20, 0.03, 0.25]
        ];
        for (let i = 0; i < craterSpec.length; i++) {
            const c = craterSpec[i];
            s.craters.push({
                ang: c[0],
                rad: c[1],
                size: c[2],
                depth: c[3],
                // Мелкая россыпь вокруг крупных кратеров
                specks: (function (rnd, n) {
                    const arr = [];
                    for (let k = 0; k < n; k++) {
                        const a = rnd() * SS.TAU;
                        const rr = rnd() * 0.9;
                        arr.push({ a: a, r: rr, s: 0.12 + rnd() * 0.25 });
                    }
                    return arr;
                })(s.random, 6)
            });
        }

        s.moonInfo = null;
        s.infoTimer = 0;
    },

    /** Возраст Луны в сутках по юлианской дате. */
    moonAge(now) {
        const year = now.getFullYear();
        const month = now.getMonth() + 1;
        const day = now.getDate() + (now.getHours() + now.getMinutes() / 60) / 24;

        let c, e;
        if (month < 3) { c = year - 1; e = month + 12; } else { c = year; e = month; }
        const jd = Math.floor(365.25 * (c + 4716)) + Math.floor(30.6001 * (e + 1)) + day - 1524.5;
        const daysSinceNew = jd - 2451550.1;
        const lunation = daysSinceNew / 29.530588853;
        return (lunation - Math.floor(lunation)) * 29.530588853;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        const m = Math.min(w, h);
        const cx = w * 0.5;
        const cy = h * 0.42;

        /* Фазу и дату пересчитываем раз в секунду, не каждый кадр */
        s.infoTimer -= dt;
        if (!s.moonInfo || s.infoTimer <= 0) {
            s.infoTimer = 1;
            const now = new Date();
            let age = this.moonAge(now);
            // Отладка фазы: ?phase=0.25 — первая четверть, 0.5 — полнолуние
            const forced = new URLSearchParams(location.search).get('phase');
            if (forced !== null) age = parseFloat(forced) * 29.530588853;
            const cycle = age / 29.530588853;
            // Освещённая доля: 0 в новолуние, 0.5 в четверти, 1 в полнолуние
            const illum = 0.5 * (1 - Math.cos(cycle * SS.TAU));
            s.moonInfo = {
                now: now,
                age: age,
                cycle: cycle,
                illum: illum,
                /** 0 — новолуние, 1 — полнолуние, дальше 0 — снова новолуние */
                waxing: cycle < 0.5,
                phaseIndex: Math.floor(cycle * 8 + 0.5) % 8
            };
        }

        const info = s.moonInfo;

        /* Небо */
        const sky = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 1.1);
        sky.addColorStop(0, '#111a33');
        sky.addColorStop(0.4, '#080d1c');
        sky.addColorStop(1, '#010206');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        this.drawStars(s, t, w, h);

        /* Луна */
        const R = m * 0.16;
        this.drawMoon(s, cx, cy, R, info, t);

        /* Время под луной */
        const pad = (n) => (n < 10 ? '0' + n : '' + n);
        const timeStr = pad(info.now.getHours()) + ':' + pad(info.now.getMinutes());
        const fs1 = Math.min(w * 0.10, h * 0.14);
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '200 ' + fs1 + 'px "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
        ctx.shadowColor = 'rgba(255,235,190,0.28)';
        ctx.shadowBlur = fs1 * 0.25;
        ctx.fillStyle = 'rgba(255,248,232,0.95)';
        ctx.fillText(timeStr, cx, cy + R + m * 0.17);
        ctx.restore();

        /* Название фазы и возраст */
        const phaseNames = [
            'новолуние', 'растущий серп', 'первая четверть', 'растущая луна',
            'полнолуние', 'убывающая луна', 'последняя четверть', 'убывающий серп'
        ];
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '300 ' + Math.max(11, m * 0.020) + 'px "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(190,205,235,0.55)';
        ctx.fillText(phaseNames[info.phaseIndex].toUpperCase(), cx, cy + R + m * 0.255);
        ctx.fillStyle = 'rgba(150,165,200,0.35)';
        ctx.font = '300 ' + Math.max(10, m * 0.016) + 'px "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
        ctx.fillText(Math.round(info.age) + ' день лунного цикла', cx, cy + R + m * 0.295);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.85);
    },

    drawStars(s, t, w, h) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = st.a * (0.35 + 0.65 * Math.sin(t * st.sp + st.ph));
            if (a < 0.02) continue;
            ctx.fillStyle = 'rgba(215,228,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x * w, st.y * h, st.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /**
     * Диск Луны: рельеф, затем терминатор как эллипс.
     * Терминатор — полуэллипс с горизонтальной полуосью R*|cos(2π·cycle)|:
     * так форма тени соответствует реальной фазе.
     */
    drawMoon(s, cx, cy, R, info, t) {
        const { ctx } = s;

        /* Ореол: сильнее к полнолунию */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haloStrength = 0.18 + info.illum * 0.35;
        SS.glow(ctx, cx, cy, R * 3.4, 'rgba(255,238,200,0.85)', haloStrength * 0.35);
        SS.glow(ctx, cx, cy, R * 1.9, 'rgba(255,245,215,0.9)', haloStrength * 0.55);
        ctx.restore();

        /* Диск с текстурой рельефа */
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.clip();

        const base = ctx.createRadialGradient(
            cx - R * 0.3, cy - R * 0.35, R * 0.1,
            cx, cy, R * 1.15
        );
        base.addColorStop(0, '#fffaf0');
        base.addColorStop(0.55, '#efe5d2');
        base.addColorStop(1, '#b8ab93');
        ctx.fillStyle = base;
        ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

        /* Моря — крупные тёмные области */
        for (let i = 0; i < 4; i++) {
            const ma = i * 1.7 + 0.6;
            const mr = R * (0.30 + i * 0.12);
            const mx = cx + Math.cos(ma) * mr;
            const my = cy + Math.sin(ma) * mr * 0.8;
            const seaGrad = ctx.createRadialGradient(mx, my, 0, mx, my, R * (0.30 - i * 0.04));
            seaGrad.addColorStop(0, 'rgba(150,140,125,0.42)');
            seaGrad.addColorStop(1, 'rgba(150,140,125,0)');
            ctx.fillStyle = seaGrad;
            ctx.beginPath();
            ctx.arc(mx, my, R * (0.30 - i * 0.04), 0, SS.TAU);
            ctx.fill();
        }

        /* Кратеры: тёмное дно и светлый вал со стороны света */
        for (let i = 0; i < s.craters.length; i++) {
            const c = s.craters[i];
            const px = cx + Math.cos(c.ang) * c.rad * R;
            const py = cy + Math.sin(c.ang) * c.rad * R;
            const cr = c.size * R;

            const pit = ctx.createRadialGradient(
                px - cr * 0.3, py - cr * 0.3, 0,
                px, py, cr
            );
            pit.addColorStop(0, 'rgba(120,112,98,' + (0.34 * c.depth).toFixed(2) + ')');
            pit.addColorStop(0.65, 'rgba(140,132,116,' + (0.22 * c.depth).toFixed(2) + ')');
            pit.addColorStop(1, 'rgba(230,222,205,0.10)');
            ctx.fillStyle = pit;
            ctx.beginPath();
            ctx.arc(px, py, cr, 0, SS.TAU);
            ctx.fill();

            // Светлый вал сверху — кратер «выпуклый» на свету
            ctx.strokeStyle = 'rgba(255,252,242,0.20)';
            ctx.lineWidth = Math.max(0.6, cr * 0.18);
            ctx.beginPath();
            ctx.arc(px, py, cr * 0.92, Math.PI * 0.9, Math.PI * 2.05);
            ctx.stroke();

            // Мелкие кратеры-спутники
            for (let k = 0; k < c.specks.length; k++) {
                const sp = c.specks[k];
                const sx = px + Math.cos(sp.a) * cr * 2.2 * sp.r;
                const sy = py + Math.sin(sp.a) * cr * 2.2 * sp.r;
                ctx.fillStyle = 'rgba(128,120,106,0.16)';
                ctx.beginPath();
                ctx.arc(sx, sy, Math.max(0.8, cr * sp.s * 0.6), 0, SS.TAU);
                ctx.fill();
            }
        }

        /* Терминатор. Считаем не «тень эллипсом», а напрямую строим контур
         * тени: правый край тени в точке y равен x_t(y) = cx + R·cosθ·s(y),
         * где s(y)=sqrt(1−((y−cy)/R)²). При θ<π/2 (растущий серп) cosθ > 0,
         * тень занимает почти весь диск и остаётся тонкая полоса справа;
         * при θ>π/2 (растущая горбатая) cosθ < 0 и тень — узкий серп слева.
         * Убывающая фаза — та же формула, отражённая по горизонтали. */
        const theta = info.cycle * SS.TAU;
        const waxing = info.cycle < 0.5;
        const cosT = Math.cos(theta);
        const steps = 96;

        ctx.save();
        // Тень не должна вылезать за лимб — держим её внутри диска
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.clip();
        if (!waxing) {
            // Зеркалим тень по вертикальной оси диска — но путь строим
            // уже внутри трансформа, иначе отражение не применится
            ctx.translate(cx * 2, 0);
            ctx.scale(-1, 1);
        }

        ctx.beginPath();
        ctx.moveTo(cx - R, cy - R);
        ctx.lineTo(cx - R, cy + R);
        for (let i = 0; i <= steps; i++) {
            const y = cy + R - (2 * R * i) / steps;
            const v = (y - cy) / R;
            const s = Math.sqrt(Math.max(0, 1 - v * v));
            ctx.lineTo(cx + R * cosT * s, y);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(3,5,12,0.93)';
        ctx.fill();
        ctx.restore();

        /* Пепельный свет: тёмная сторона не чёрная — её подсвечивает Земля.
         * Без него в новолуние на экране было бы просто чёрное пятно. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const ash = ctx.createRadialGradient(
            cx - R * 0.2, cy - R * 0.2, 0,
            cx, cy, R
        );
        ash.addColorStop(0, 'rgba(120,150,210,0.10)');
        ash.addColorStop(0.7, 'rgba(90,120,180,0.06)');
        ash.addColorStop(1, 'rgba(60,90,150,0.02)');
        ctx.fillStyle = ash;
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        /* Даже в новолуние виден тонкий ободок — Луна не исчезает совсем */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(150,180,235,' + (0.10 + (1 - info.illum) * 0.16).toFixed(3) + ')';
        ctx.lineWidth = Math.max(1, R * 0.010);
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.995, 0, SS.TAU);
        ctx.stroke();
        ctx.restore();

        /* Внутренняя тень у края — объём шара */
        const limbus = ctx.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
        limbus.addColorStop(0, 'rgba(0,0,0,0)');
        limbus.addColorStop(1, 'rgba(0,0,0,0.38)');
        ctx.fillStyle = limbus;
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.fill();

        ctx.restore();

        /* Тонкий светлый лимб — Луна не отрезана от неба */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(255,245,220,' + (0.10 + info.illum * 0.20).toFixed(3) + ')';
        ctx.lineWidth = Math.max(1, R * 0.008);
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.995, 0, SS.TAU);
        ctx.stroke();
        ctx.restore();
    }
});
