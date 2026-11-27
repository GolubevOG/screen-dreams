/* Saturn — планета крупным планом.
 *
 * Сатурн наклонён, вращается вокруг оси (полосы атмосферы сдвигаются),
 * кольца нарисованы как серия эллипсов с делением Кассини и тенью планеты.
 * Кольца рисуются дважды: дальняя половина под планетой, ближняя — над,
 * чтобы планета корректно перекрывала их.
 *
 * Слои: звёздный фон → дальняя половина колец → диск планеты с полосами и
 * терминатором → тень на кольцах → ближняя половина колец → спутники →
 * ореол рассеянного света.
 */
SS.start({
    title: 'Saturn',

    init(s) {
        s.random = SS.rng(1610);
        s.noise = SS.makeNoise(7788);

        /* Звёзды фона */
        s.stars = [];
        for (let i = 0; i < 420; i++) {
            s.stars.push({
                x: s.random(),
                y: s.random(),
                r: 0.3 + s.random() * 1.3,
                a: 0.15 + s.random() * 0.6,
                ph: s.random() * SS.TAU,
                sp: 0.3 + s.random() * 1.2
            });
        }

        /* Спутники: орбитальный радиус в долях радиуса планеты */
        s.moons = [
            { orbit: 3.1, angle: 0.6, speed: 0.034, r: 0.028, hue: 42, sat: 12 },
            { orbit: 3.9, angle: 2.4, speed: 0.021, r: 0.019, hue: 30, sat: 8 },
            { orbit: 4.7, angle: 4.1, speed: 0.014, r: 0.034, hue: 200, sat: 6 }
        ];
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* Фон: глубокая тьма с едва тёплым свечением справа */
        const bg = ctx.createRadialGradient(w * 0.7, h * 0.35, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.95);
        bg.addColorStop(0, '#0b0d16');
        bg.addColorStop(0.4, '#05060c');
        bg.addColorStop(1, '#010102');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawStars(s);

        /* Геометрия сцены */
        const R = Math.min(w, h) * 0.19;
        const cx = w * 0.5;
        const cy = h * 0.52;
        // Наклон колец: сжимаем эллипс по вертикали
        const tilt = 0.34;
        const breath = 1 + 0.015 * Math.sin(t * 0.16);

        /* Ореол планеты — рассеянный свет в атмосфере */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, R * 2.3 * breath, 'rgba(240,212,160,0.85)', 0.13);
        SS.glow(ctx, cx, cy, R * 1.35, 'rgba(255,228,180,0.95)', 0.16);
        ctx.restore();

        /* Свет идёт слева-сверху: терминатор справа */
        const lightX = -0.62;
        const lightY = -0.55;

        this.drawRings(s, cx, cy, R, tilt, true);
        this.drawPlanet(s, cx, cy, R, t, lightX, lightY);
        this.drawShadowOnRings(s, cx, cy, R, tilt);
        this.drawRings(s, cx, cy, R, tilt, false);
        this.drawMoons(s, cx, cy, R, tilt, t);

        SS.vignette(ctx, w, h, 0.9);
    },

    drawStars(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = st.a * (0.5 + 0.5 * Math.sin(t * st.sp + st.ph));
            if (a < 0.02) continue;
            ctx.fillStyle = 'rgba(226,236,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x * w, st.y * h, st.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /**
     * Кольца. far = true — дальняя половина (за планетой),
     * false — ближняя (перед планетой).
     * Деление Кассини — тёмный промежуток на 0.72 ширины колец.
     */
    drawRings(s, cx, cy, R, tilt, far) {
        const { ctx, t } = s;

        // Структура колец: [внутренний радиус, внешний, яркость, оттенок]
        const bands = [
            [1.28, 1.52, 0.55, 38],
            [1.53, 1.74, 0.88, 44],
            [1.75, 1.94, 1.00, 48],
            [1.95, 2.02, 0.36, 40],   // деление Кассини
            [2.03, 2.20, 0.82, 46],
            [2.21, 2.32, 0.44, 36]
        ];

        ctx.save();
        // Дальняя половина: от π до 2π в экранных координатах — верх эллипса
        const start = far ? Math.PI : 0;
        const end = far ? SS.TAU : Math.PI;

        for (let b = 0; b < bands.length; b++) {
            const band = bands[b];
            const rIn = R * band[0];
            const rOut = R * band[1];

            // Много тонких колечек внутри полосы — кольца не сплошные
            const steps = 14;
            for (let k = 0; k < steps; k++) {
                const p = k / (steps - 1);
                const rr = rIn + (rOut - rIn) * p;
                // Тонкая модуляция яркости по радиусу даёт «текстуру» колец
                const mod = 0.72 + 0.28 * Math.sin(p * 9.5 + b * 2.1 + t * 0.05);
                const alpha = band[2] * mod * (far ? 0.62 : 0.95);
                if (alpha < 0.03) continue;

                ctx.strokeStyle = SS.hsl(band[3], 38, 76, alpha.toFixed(3));
                ctx.lineWidth = Math.max(1, R * 0.016);
                ctx.beginPath();
                ctx.ellipse(cx, cy, rr, rr * tilt, 0, start, end);
                ctx.stroke();
            }
        }

        /* Яркая внешняя кромка — линия горизонта колец */
        ctx.strokeStyle = 'rgba(255,238,200,0.28)';
        ctx.lineWidth = Math.max(1, R * 0.008);
        ctx.beginPath();
        ctx.ellipse(cx, cy, R * 2.33, R * 2.33 * tilt, 0, start, end);
        ctx.stroke();

        ctx.restore();
    },

    /** Диск планеты: полосы атмосферы, терминатор, шторм в южном полушарии. */
    drawPlanet(s, cx, cy, R, t, lightX, lightY) {
        const { ctx } = s;

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.clip();

        /* База: тёплый беж с градиентом к полюсам */
        const base = ctx.createLinearGradient(cx, cy - R, cx, cy + R);
        base.addColorStop(0, '#6d6250');
        base.addColorStop(0.22, '#c9b48c');
        base.addColorStop(0.5, '#e8d7b2');
        base.addColorStop(0.78, '#c2ab84');
        base.addColorStop(1, '#645a49');
        ctx.fillStyle = base;
        ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

        /* Полосы: медленно смещаются — планета вращается */
        const drift = t * 0.028;
        for (let i = 0; i < 26; i++) {
            const p = i / 25;
            // Синусоида по широте + шум — неровные границы полос
            const y = cy - R + p * R * 2;
            const wob = s.noise(p * 7 + drift, 0.5) * 0.5 + 0.5;
            const thickness = R * (0.02 + wob * 0.05);
            const tone = 0.45 + 0.55 * Math.sin(p * 13 + drift * 3);

            ctx.fillStyle = SS.hsl(42 + tone * 12, 26 + tone * 16, 58 + tone * 20, (0.14 + tone * 0.26).toFixed(3));
            ctx.fillRect(cx - R, y - thickness * 0.5, R * 2, thickness);
        }

        /* Большое светлое пятно — как Большое белое пятно Сатурна */
        const stormX = cx + Math.cos(t * 0.05) * R * 0.35;
        const stormY = cy + R * 0.38;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, stormX, stormY, R * 0.28, 'rgba(255,248,225,0.9)', 0.30);
        ctx.restore();

        /* Терминатор: свет слева-сверху, справа — ночь */
        const shade = ctx.createRadialGradient(
            cx + lightX * R * 0.62, cy + lightY * R * 0.62, R * 0.1,
            cx + lightX * R * 0.2, cy + lightY * R * 0.2, R * 1.55
        );
        shade.addColorStop(0, 'rgba(255,250,235,0.0)');
        shade.addColorStop(0.38, 'rgba(0,0,0,0.16)');
        shade.addColorStop(0.66, 'rgba(0,0,0,0.72)');
        shade.addColorStop(1, 'rgba(0,0,0,0.94)');
        ctx.fillStyle = shade;
        ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

        ctx.restore();

        /* Атмосферное свечение по лимбу — узкий яркий ободок */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(255,238,205,0.42)';
        ctx.lineWidth = Math.max(1.5, R * 0.016);
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.995, Math.PI * 0.62, Math.PI * 1.62);
        ctx.stroke();
        ctx.restore();
    },

    /** Тень планеты на кольцах: тёмный клин справа от диска. */
    drawShadowOnRings(s, cx, cy, R, tilt) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        for (let i = 0; i < 26; i++) {
            const p = i / 25;
            const rr = R * (1.3 + p * 1.03);
            const alpha = 0.30 * (1 - p * 0.55);
            ctx.strokeStyle = 'rgba(4,4,8,' + alpha.toFixed(3) + ')';
            ctx.lineWidth = Math.max(1, R * 0.02);
            ctx.beginPath();
            // Тень падает на правую часть колец
            ctx.ellipse(cx, cy, rr, rr * tilt, 0, -0.42, 0.42);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Спутники на почти тех же кольцах, что и у планеты. */
    drawMoons(s, cx, cy, R, tilt, t) {
        const { ctx } = s;
        ctx.save();
        for (let i = 0; i < s.moons.length; i++) {
            const m = s.moons[i];
            const ang = m.angle + t * m.speed;
            const rr = R * m.orbit;
            const px = cx + Math.cos(ang) * rr;
            const py = cy + Math.sin(ang) * rr * tilt;

            const r = R * m.r;
            // Малые спутники не должны спорить с планетой — приглушаем
            const body = ctx.createRadialGradient(px - r * 0.3, py - r * 0.3, 0, px, py, r);
            body.addColorStop(0, SS.hsl(m.hue, m.sat, 88, 1));
            body.addColorStop(1, SS.hsl(m.hue, m.sat, 42, 1));
            ctx.fillStyle = body;
            ctx.beginPath();
            ctx.arc(px, py, r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
