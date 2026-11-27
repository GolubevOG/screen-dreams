/* Crystal — кристаллы в темноте, освещённые изнутри.
 *
 * Каждый кристалл — не многоугольник, а настоящая призма с гранями.
 * Грань — четырёхугольник от вершины к двум соседним точкам основания;
 * для каждой грани считаем нормаль и по ней освещённость. Свет идёт
 * изнутри кристалла (светящееся ядро) плюс слабый внешний источник
 * слева-сверху. Поэтому грани различаются по яркости, и кристалл
 * читается как объёмное тело, а не как плоский силуэт.
 *
 * Дополнительно: преломление. Внутри каждого кристалла видно смещённую
 * копию фона — так стекло выглядит стеклом. Кристаллы медленно
 * вращаются, и грани вспыхивают по очереди.
 *
 * Слои: градиент фона → звёздная пыль → ореолы кристаллов → грани
 * (сортировка по глубине) → блики → виньетка.
 */
SS.start({
    title: 'Crystal',

    init(s) {
        s.random = SS.rng(6161);
        s.noise = SS.makeNoise(303);

        s.crystals = [];
        s.stars = [];

        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.crystals.length) return;
        s._w = w;
        s._h = h;

        const r = s.random;
        const m = Math.min(w, h);

        /* Кристаллы: крупные ближние и мелкие дальние. z задаёт и
         * размер, и яркость, и порядок отрисовки. */
        s.crystals = [];
        const count = 9;
        for (let i = 0; i < count; i++) {
            const z = 0.35 + (i / count) * 0.9 + r() * 0.12;
            const size = m * (0.055 + r() * 0.055) / z;

            s.crystals.push({
                x: w * (0.10 + r() * 0.80),
                y: h * (0.14 + r() * 0.72),
                z: z,
                size: size,
                /* Наклон оси: кристалл не стоит строго вертикально */
                tilt: (r() - 0.5) * 0.5,
                rot: r() * SS.TAU,
                rotSpeed: (r() - 0.5) * 0.28,
                hue: 195 + r() * 55,
                /* Сколько боковых граней */
                sides: 5 + Math.floor(r() * 3),
                /* Высота верхней пирамидки относительно радиуса */
                tipH: 1.15 + r() * 0.85,
                /* Яркость ядра */
                core: 0.45 + r() * 0.55,
                phase: r() * SS.TAU
            });
        }
        /* Дальние рисуем первыми */
        s.crystals.sort((a, b) => b.z - a.z);

        /* Осколки: мелкие обломки, медленно плывущие вокруг. Они
         * заполняют пустоту и подчёркивают масштаб крупных кристаллов. */
        s.shards = [];
        for (let i = 0; i < 26; i++) {
            s.shards.push({
                x: r() * w,
                y: r() * h,
                size: m * (0.006 + r() * 0.014),
                rot: r() * SS.TAU,
                rotSpeed: (r() - 0.5) * 0.9,
                vx: (r() - 0.5) * 6,
                vy: (r() - 0.5) * 6,
                hue: 195 + r() * 55,
                sides: 3 + Math.floor(r() * 3),
                a: 0.25 + r() * 0.45
            });
        }

        /* Пыль на фоне: мелкие точки, дают глубину пустоты */
        s.stars = [];
        const starCount = Math.round((w * h) / 9000);
        for (let i = 0; i < starCount; i++) {
            s.stars.push({
                x: r() * w,
                y: r() * h,
                r: 0.4 + r() * 1.0,
                a: 0.10 + r() * 0.35,
                ph: r() * SS.TAU,
                sp: 0.3 + r() * 1.2
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Фон: глубокий синий с очень слабым свечением --- */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#0a1526');
        bg.addColorStop(0.42, '#060c17');
        bg.addColorStop(1, '#010204');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* --- Пыль --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = st.a * (0.6 + 0.4 * Math.sin(t * st.sp + st.ph));
            if (a < 0.02) continue;
            ctx.fillStyle = 'rgba(190,215,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* --- Кристаллы, от дальних к ближним --- */
        for (let i = 0; i < s.crystals.length; i++) {
            const cr = s.crystals[i];
            cr.rot += cr.rotSpeed * dt;
            this.drawCrystal(s, cr, t);
        }

        /* --- Осколки: поверх кристаллов, они мелкие и близко --- */
        this.drawShards(s, t, dt);

        /* --- Общий луч света из центра: сцена не в вакууме --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const shaft = ctx.createLinearGradient(w * 0.5, 0, w * 0.5, h);
        shaft.addColorStop(0, 'rgba(120,170,230,0.06)');
        shaft.addColorStop(0.45, 'rgba(90,140,210,0.025)');
        shaft.addColorStop(1, 'rgba(60,100,170,0)');
        ctx.fillStyle = shaft;
        ctx.beginPath();
        ctx.moveTo(w * 0.34, 0);
        ctx.lineTo(w * 0.66, 0);
        ctx.lineTo(w * 0.86, h);
        ctx.lineTo(w * 0.14, h);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        SS.vignette(ctx, w, h, 0.84);
    },

    /** Осколки: мелкие многогранники, дрейфующие по кадру. */
    drawShards(s, t, dt) {
        const { ctx, w, h } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.shards.length; i++) {
            const sh = s.shards[i];
            sh.x += sh.vx * dt;
            sh.y += sh.vy * dt;
            sh.rot += sh.rotSpeed * dt;

            /* Заворачиваем на другую сторону — бесконечный поток */
            if (sh.x < -20) sh.x = w + 20;
            if (sh.x > w + 20) sh.x = -20;
            if (sh.y < -20) sh.y = h + 20;
            if (sh.y > h + 20) sh.y = -20;

            const n = sh.sides;
            ctx.beginPath();
            for (let k = 0; k < n; k++) {
                const a = (k / n) * SS.TAU + sh.rot;
                const px = sh.x + Math.cos(a) * sh.size;
                const py = sh.y + Math.sin(a) * sh.size;
                if (k === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.fillStyle = SS.hsl(sh.hue, 65, 55, sh.a * 0.35);
            ctx.fill();
            ctx.strokeStyle = SS.hsl(sh.hue + 15, 45, 82, sh.a * 0.55);
            ctx.lineWidth = 0.8;
            ctx.stroke();
        }
        ctx.restore();
    },

    /**
     * Один кристалл: призма с пирамидальной вершиной.
     *
     * Строим точки основания (эллипс от поворота), вершину-остриё и
     * нижнюю точку. Для каждой боковой грани считаем нормаль через
     * векторное произведение — по ней и освещаем.
     */
    drawCrystal(s, cr, t) {
        const { ctx } = s;
        const R = cr.size;
        const n = cr.sides;

        /* Точки "экватора": эллипс, сжатый по вертикали — ракурс сверху */
        const pts = [];
        for (let i = 0; i < n; i++) {
            const a = (i / n) * SS.TAU + cr.rot;
            /* Сжатие 0.42 — смотрим на кристалл чуть сверху */
            const ex = Math.cos(a) * R;
            const ey = Math.sin(a) * R * 0.42;
            /* Наклон всей фигуры */
            const ct = Math.cos(cr.tilt);
            const st = Math.sin(cr.tilt);
            pts.push({
                x: cr.x + ex * ct - ey * st,
                y: cr.y + ex * st + ey * ct,
                /* "Глубина" точки по оси Z для сортировки граней */
                dz: Math.sin(a)
            });
        }

        const topY = cr.y - R * cr.tipH;
        /* Нижняя пирамидка: короче верхней, но не плоский срез —
         * без неё кристалл висел «обрубком». */
        const botY = cr.y + R * (0.55 + cr.tipH * 0.22);
        const botX = cr.x + Math.cos(cr.rot) * R * 0.06;

        /* --- Ореол вокруг кристалла: светится ядро --- */
        const pulse = 0.75 + 0.25 * Math.sin(t * 0.9 + cr.phase);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cr.x, cr.y - R * 0.25, R * 2.6, SS.hsl(cr.hue, 85, 62, 0.9),
            0.13 * cr.core * pulse);
        ctx.restore();

        /* --- Грани: собираем список с глубиной и сортируем --- */
        const faces = [];

        for (let i = 0; i < n; i++) {
            const a = pts[i];
            const b = pts[(i + 1) % n];

            /* Боковая грань: a → b → верхушка */
            const midX = (a.x + b.x) * 0.5;
            /* Нормаль: примерно наружу от оси. Берём 2D-нормаль к хорде. */
            const ex = b.x - a.x;
            const ey = b.y - a.y;
            const len = Math.hypot(ex, ey) || 1;
            let nx = ey / len;
            let ny = -ex / len;
            /* Направляем наружу от центра */
            if ((midX - cr.x) * nx + ((a.y + b.y) * 0.5 - cr.y) * ny < 0) {
                nx = -nx;
                ny = -ny;
            }

            /* Освещение: свет изнутри (снизу-в центр) + внешний сверху-слева */
            const inner = 0.35 + 0.65 * Math.max(0, -ny * 0.4 + 0.6);
            const outer = Math.max(0, -nx * 0.55 - ny * 0.75);
            const lum = SS.clamp(inner * 0.62 + outer * 0.75, 0.05, 1.4);

            faces.push({
                type: 'side',
                a: a, b: b,
                lum: lum,
                dz: (a.dz + b.dz) * 0.5,
                hue: cr.hue + (nx * 18)
            });
        }

        /* Верхняя пирамида: треугольники от вершины к каждой хорде */
        for (let i = 0; i < n; i++) {
            const a = pts[i];
            const b = pts[(i + 1) % n];
            const ex = b.x - a.x;
            const ey = b.y - a.y;
            const len = Math.hypot(ex, ey) || 1;
            let nx = ey / len;
            let ny = -ex / len;
            if (((a.x + b.x) * 0.5 - cr.x) * nx < 0) { nx = -nx; ny = -ny; }

            /* Верхние грани смотрят вверх — они ловят внешний свет */
            const outer = Math.max(0, -nx * 0.5 - ny * 0.86);
            const lum = SS.clamp(0.35 + outer * 0.95, 0.1, 1.5);

            faces.push({
                type: 'top',
                a: a, b: b,
                topX: cr.x, topY: topY,
                lum: lum,
                dz: (a.dz + b.dz) * 0.5 - 0.4,
                hue: cr.hue + 10 + nx * 22
            });
        }

        /* Сортировка: сначала дальние грани (dz < 0 — сзади) */
        faces.sort((p, q) => p.dz - q.dz);

        /* --- Отрисовка граней --- */
        for (let i = 0; i < faces.length; i++) {
            const fc = faces[i];
            const lum = fc.lum;
            const hue = ((fc.hue % 360) + 360) % 360;

            /* Цвет грани: тёмно-синий в тени, яркий голубой на свету */
            const light = 12 + lum * 52;
            const sat = 45 + lum * 40;
            const alpha = 0.55 + lum * 0.42;

            ctx.beginPath();
            ctx.moveTo(fc.a.x, fc.a.y);
            ctx.lineTo(fc.b.x, fc.b.y);
            if (fc.type === 'top') {
                ctx.lineTo(fc.topX, fc.topY);
            } else {
                /* Боковая грань идёт к нижней точке — призма сходится
                 * вниз, как настоящий кристалл */
                ctx.lineTo(botX, botY);
            }
            ctx.closePath();

            /* Градиент вдоль грани: к верхушке светлее */
            const gx = (fc.a.x + fc.b.x) * 0.5;
            const gy = (fc.a.y + fc.b.y + (fc.type === 'top' ? fc.topY : botY)) / 3;
            const grad = ctx.createLinearGradient(gx, fc.type === 'top' ? fc.topY : fc.a.y, gx, gy);
            grad.addColorStop(0, SS.hsl(hue + 8, sat, Math.min(92, light + 22), alpha));
            grad.addColorStop(1, SS.hsl(hue, sat * 0.85, Math.max(4, light * 0.62), alpha));
            ctx.fillStyle = grad;
            ctx.fill();

            /* Кромка грани: тонкая светлая линия. Она и создаёт
             * ощущение полированного стекла. */
            ctx.strokeStyle = SS.hsl(hue + 18, 40, Math.min(96, light + 46), 0.16 + lum * 0.34);
            ctx.lineWidth = Math.max(0.6, R * 0.008);
            ctx.stroke();

            /* Внутреннее преломление: на ярких гранях добавляем светлую
             * полосу, смещённую к краю — как блик на стекле. */
            if (lum > 0.85) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                ctx.beginPath();
                ctx.moveTo(fc.a.x, fc.a.y);
                ctx.lineTo(fc.b.x, fc.b.y);
                if (fc.type === 'top') ctx.lineTo(fc.topX, fc.topY);
                else ctx.lineTo(botX, botY);
                ctx.closePath();
                ctx.clip();
                const shine = ctx.createLinearGradient(fc.a.x, fc.a.y, fc.b.x, fc.b.y);
                shine.addColorStop(0, 'rgba(255,255,255,0)');
                shine.addColorStop(0.55, 'rgba(200,235,255,' + ((lum - 0.85) * 0.5).toFixed(3) + ')');
                shine.addColorStop(1, 'rgba(255,255,255,0)');
                ctx.fillStyle = shine;
                ctx.fillRect(cr.x - R * 1.4, topY - R * 0.3, R * 2.8, botY - topY + R * 0.6);
                ctx.restore();
            }
        }

        /* --- Нижние грани: треугольники к нижней точке --- */
        for (let i = 0; i < n; i++) {
            const a = pts[i];
            const b = pts[(i + 1) % n];
            /* Смотрим только на передние грани: задние закрыты телом */
            if ((a.dz + b.dz) * 0.5 < -0.1) continue;

            const lum = 0.30 + 0.45 * Math.max(0, (a.dz + b.dz) * 0.5);
            const hue = cr.hue + 4;

            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.lineTo(botX, botY);
            ctx.closePath();
            const grad = ctx.createLinearGradient(a.x, a.y, botX, botY);
            grad.addColorStop(0, SS.hsl(hue, 50, 10 + lum * 34, 0.92));
            grad.addColorStop(1, SS.hsl(hue + 10, 40, 5 + lum * 16, 0.92));
            ctx.fillStyle = grad;
            ctx.fill();
            ctx.strokeStyle = SS.hsl(hue + 16, 38, 26 + lum * 34, 0.26);
            ctx.lineWidth = Math.max(0.5, R * 0.006);
            ctx.stroke();
        }

        /* --- Светящееся ядро: точка внутри кристалла --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const coreY = cr.y - R * 0.15;
        SS.glow(ctx, cr.x, coreY, R * 1.1, SS.hsl(cr.hue + 12, 90, 72, 0.95),
            0.28 * cr.core * pulse);
        ctx.fillStyle = SS.hsl(cr.hue + 20, 55, 96, 0.55 * cr.core);
        ctx.beginPath();
        ctx.arc(cr.x, coreY, Math.max(1, R * 0.035), 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        /* --- Остриё: маленькая яркая вспышка на вершине --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const tipGlow = 0.3 + 0.7 * Math.pow(0.5 + 0.5 * Math.sin(t * 1.6 + cr.phase), 3);
        SS.glow(ctx, cr.x, topY, R * 0.34, SS.hsl(cr.hue + 25, 55, 96, 0.95),
            tipGlow * 0.5 * cr.core);
        ctx.restore();
    }
});
