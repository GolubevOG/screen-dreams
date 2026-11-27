/* Boids — стая скворцов над закатным полем.
 *
 * Идея прежней версии (рой птиц по трём правилам Рейнольдса) осталась,
 * но теперь у стаи есть сцена: вечернее небо, солнце у горизонта,
 * два хребта холмов в дымке и пыль в косом свете.
 *
 * Физика стаи:
 *  - разделение — птица отталкивается от ближних, чтобы не слипнуться;
 *  - выравнивание — подхватывает средний вектор соседей;
 *  - сцепление — тянется к центру масс соседей.
 *  Плюс слабое притяжение к блуждающей точке: без него мюрмюрейшн
 *  распадается на несколько независимых пятен и перестаёт читаться.
 *  И «хищник» — невидимая точка, которую стая обходит. Он выедает
 *  в плотной массе дыру, а дыра живёт и дышит: это главный признак
 *  настоящей мюрмюрейшн.
 *
 * Крыло птицы — силуэт из двух дуг; фаза взмаха у каждой своя,
 * поэтому масса не машет синхронно, а «кипит».
 */
SS.start({
    title: 'Boids — стая',

    init(s) {
        s.random = SS.rng(20250823);
        s.noise = SS.makeNoise(5551);
        s._w = 0;
        s._h = 0;
        s.flock = [];
        s.dust = [];
        this.layout(s);
    },

    /** Геометрия сцены под текущее окно. Тяжёлое — здесь, не в кадре. */
    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.flock.length) return;
        s._w = w;
        s._h = h;

        /* Два хребта холмов. Профиль считаем один раз: если гонять шум
         * каждый кадр, линия горизонта начинает мелко дрожать. */
        s.ridges = [
            this.buildRidge(s, 0.735, 0.040, 1.5, 11.3),
            this.buildRidge(s, 0.815, 0.075, 1.0, 31.7)
        ];

        /* Облачные полосы у горизонта: длинные сплюснутые пятна тепла. */
        s.clouds = [];
        for (let i = 0; i < 7; i++) {
            s.clouds.push({
                x: s.random() * w,
                y: h * (0.58 + s.random() * 0.16),
                rx: w * (0.10 + s.random() * 0.18),
                ry: h * (0.012 + s.random() * 0.022),
                a: 0.10 + s.random() * 0.16,
                v: (0.6 + s.random() * 1.4) * (s.random() < 0.5 ? -1 : 1),
                warm: s.random()
            });
        }

        /* Стая: плотность зависит от площади экрана. На ноутбучном
         * окне 230 птиц уже дают сплошную массу. */
        const n = Math.round(SS.clamp((w * h) / 3400, 190, 320));
        while (s.flock.length < n) s.flock.push(this.newBoid(s, true));
        s.flock.length = n;
        /* Порядок рисования фиксирован по глубине: дальние первыми. */
        s.flock.sort((a, b) => b.depth - a.depth);

        /* Пыль в луче света: мелкие тёплые точки, поднимаются вверх. */
        if (!s.dust.length) {
            for (let i = 0; i < 80; i++) {
                s.dust.push({
                    x: s.random(),
                    y: s.random(),
                    z: 0.3 + s.random() * 0.9,
                    ph: s.random() * SS.TAU,
                    a: 0.10 + s.random() * 0.22
                });
            }
        }
    },

    /** Ломаная линии горизонта от x=0 до x=w. */
    buildRidge(s, baseY, amp, freq, seed) {
        const { w, h } = s;
        const n = s.noise;
        const pts = [];
        const steps = 64;
        for (let i = 0; i <= steps; i++) {
            const x = (i / steps) * w;
            const u = (i / steps) * freq;
            /* Крупные волны плюс мелкая рябь — холм, а не синусоида */
            const big = n(seed + u * 1.7, seed * 0.5);
            const small = n(seed * 2.3 + u * 6.1, seed + 9);
            pts.push({ x: x, y: h * (baseY - (big - 0.5) * amp * 2 - (small - 0.5) * amp * 0.45) });
        }
        return pts;
    },

    /** Новая птица. Глубина 0.55..1.2 — только для масштаба и дымки. */
    newBoid(s, initial) {
        const { w, h } = s;
        const r = s.random;
        const depth = 0.55 + r() * 0.65;
        const ang = r() * SS.TAU;
        const size = Math.min(w, h) * 0.0085 * depth;
        return {
            x: initial ? w * (0.15 + r() * 0.7) : w * 0.5 + (r() - 0.5) * w * 0.2,
            y: initial ? h * (0.12 + r() * 0.5) : h * 0.35 + (r() - 0.5) * h * 0.2,
            vx: Math.cos(ang) * Math.min(w, h) * 0.09,
            vy: Math.sin(ang) * Math.min(w, h) * 0.09,
            depth: depth,
            size: size,
            phase: r() * SS.TAU,
            flapRate: 5.5 + r() * 4.5,
            /* Тонкая разница в окраске: одни чуть теплее, другие холоднее */
            tint: r()
        };
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        this.drawSky(s, t);
        this.drawHills(s);
        this.updateFlock(s, dt, t);
        this.drawFlock(s, t);
        this.drawDust(s, t);
        SS.vignette(ctx, w, h, 0.82);
    },

    /* ---------------------------------------------------------------- */
    /* Небо                                                              */
    /* ---------------------------------------------------------------- */

    drawSky(s, t) {
        const { ctx, w, h } = s;

        /* Закат: глубокая синева сверху, охристый горизонт снизу.
         * Три слоя градиента, чтобы переход был «живым», а не плоским. */
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.85);
        sky.addColorStop(0, 'hsl(252, 46%, 8%)');
        sky.addColorStop(0.30, 'hsl(262, 44%, 15%)');
        sky.addColorStop(0.55, 'hsl(285, 38%, 22%)');
        sky.addColorStop(0.76, 'hsl(15, 62%, 34%)');
        sky.addColorStop(0.90, 'hsl(33, 78%, 47%)');
        sky.addColorStop(1, 'hsl(38, 70%, 40%)');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Солнце: уже за кромкой холмов, поэтому только свет, без диска */
        const sx = w * 0.70;
        const sy = h * 0.775;
        const breathe = 1 + 0.04 * Math.sin(t * 0.35);
        SS.glow(ctx, sx, sy, Math.max(w, h) * 0.62 * breathe, 'rgba(255,190,120,0.95)', 0.20);
        SS.glow(ctx, sx, sy, Math.max(w, h) * 0.24 * breathe, 'rgba(255,236,190,1)', 0.30);
        SS.glow(ctx, sx, sy, Math.max(w, h) * 0.06, 'rgba(255,250,230,1)', 0.45);

        /* Облачные полосы: их подсвечивает солнце снизу.
         * Сплюснутое радиальное пятно читается как размытая облачная гряда. */
        for (let i = 0; i < s.clouds.length; i++) {
            const c = s.clouds[i];
            const x = ((c.x + c.v * t * 6) % (w + c.rx * 2)) - c.rx;
            const hue = 20 + c.warm * 22;
            ctx.save();
            ctx.translate(x, c.y);
            ctx.scale(1, c.ry / c.rx);
            const g = ctx.createRadialGradient(0, 0, 0, 0, 0, c.rx);
            g.addColorStop(0, SS.hsl(hue, 62, 58, c.a));
            g.addColorStop(0.55, SS.hsl(hue + 6, 55, 44, c.a * 0.55));
            g.addColorStop(1, SS.hsl(hue + 10, 50, 30, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(0, 0, c.rx, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }

        /* Дымка над горизонтом — воздушная перспектива */
        const haze = ctx.createLinearGradient(0, h * 0.52, 0, h * 0.80);
        haze.addColorStop(0, 'rgba(255,180,120,0)');
        haze.addColorStop(1, 'rgba(255,196,140,0.22)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, h * 0.52, w, h * 0.3);
    },

    /* ---------------------------------------------------------------- */
    /* Холмы                                                             */
    /* ---------------------------------------------------------------- */

    drawHills(s) {
        const { ctx, w, h } = s;

        const layers = [
            /* Дальний: сиреневая дымка, сливается с небом */
            { color: 'hsl(268, 26%, 24%)', alpha: 0.85 },
            /* Ближний: почти чёрный, только кромка теплится на солнце */
            { color: 'hsl(255, 34%, 9%)', alpha: 1 }
        ];

        for (let li = 0; li < s.ridges.length; li++) {
            const pts = s.ridges[li];
            const L = layers[li];

            ctx.beginPath();
            ctx.moveTo(0, h);
            ctx.lineTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
            ctx.lineTo(w, h);
            ctx.closePath();
            ctx.globalAlpha = L.alpha;
            ctx.fillStyle = L.color;
            ctx.fill();
            ctx.globalAlpha = 1;

            /* Тёплая кромка по гребню: свет солнца скользит по холму */
            if (li === 0) {
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y);
                for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
                ctx.strokeStyle = 'hsla(30,85%,62%,0.30)';
                ctx.lineWidth = 1.4;
                ctx.stroke();
            }
        }
    },

    /* ---------------------------------------------------------------- */
    /* Стая                                                              */
    /* ---------------------------------------------------------------- */

    updateFlock(s, dt, t) {
        const { w, h } = s;
        const list = s.flock;
        const n = list.length;
        const unit = Math.min(w, h);

        const perception = unit * 0.15;
        const percSq = perception * perception;
        const sepR = unit * 0.038;
        const sepSq = sepR * sepR;
        const minSpeed = unit * 0.055;
        const maxSpeed = unit * 0.16;
        const maxAccel = maxSpeed * 6.0;

        /* Точка притяжения стаи — медленно блуждает по небу */
        const tx = w * (0.5 + 0.20 * Math.sin(t * 0.13));
        const ty = h * (0.36 + 0.13 * Math.sin(t * 0.19 + 1.7));

        /* «Хищник» — невидимая точка, от которой шарахается масса */
        const px = w * (0.5 + 0.31 * Math.sin(t * 0.29 + 2.1));
        const py = h * (0.40 + 0.19 * Math.cos(t * 0.23));
        const fearR = unit * 0.15;

        for (let i = 0; i < n; i++) {
            const b = list[i];
            let cx = 0;
            let cy = 0;
            let avx = 0;
            let avy = 0;
            let sx = 0;
            let sy = 0;
            let cnt = 0;

            /* Прямой перебор соседей: при n ≤ 260 это 33 тыс. сравнений
             * на кадр — дешевле, чем поддерживать сетку. */
            for (let j = 0; j < n; j++) {
                if (j === i) continue;
                const o = list[j];
                const dx = o.x - b.x;
                const dy = o.y - b.y;
                const d2 = dx * dx + dy * dy;
                if (d2 > percSq || d2 < 0.0001) continue;

                cnt++;
                cx += o.x;
                cy += o.y;
                avx += o.vx;
                avy += o.vy;

                if (d2 < sepSq) {
                    const d = Math.sqrt(d2);
                    /* Сила растёт по мере сближения: мягкий толчок издали,
                     * жёсткий вплотную. */
                    const k = (1 - d / sepR) / d;
                    sx -= dx * k;
                    sy -= dy * k;
                }
            }

            let fx = 0;
            let fy = 0;

            if (cnt > 0) {
                /* Сцепление: к центру масс соседей. Чем оно сильнее,
                 * тем плотнее и «текучее» читается масса. */
                fx += (cx / cnt - b.x) * 1.7;
                fy += (cy / cnt - b.y) * 1.7;
                /* Выравнивание: подхватить средний вектор */
                fx += (avx / cnt - b.vx) * 2.8;
                fy += (avy / cnt - b.vy) * 2.8;
                /* Разделение — ровно столько, чтобы не слипались насмерть */
                fx += sx * 110;
                fy += sy * 110;
            }

            /* Притяжение к блуждающей точке стаи */
            fx += (tx - b.x) * 0.34;
            fy += (ty - b.y) * 0.34;

            /* Паника от хищника */
            const fdx = b.x - px;
            const fdy = b.y - py;
            const fd = Math.sqrt(fdx * fdx + fdy * fdy) + 0.001;
            if (fd < fearR) {
                const k = 1 - fd / fearR;
                fx += (fdx / fd) * k * k * 900;
                fy += (fdy / fd) * k * k * 900;
            }

            /* Личный шум: птица никогда не летит идеально ровно */
            fx += Math.sin(t * 1.9 + b.phase) * 26;
            fy += Math.cos(t * 1.5 + b.phase * 1.3) * 26;

            /* Мягкие границы: у края разворачиваем, а не рвём телепортом */
            const m = unit * 0.12;
            if (b.x < m) fx += (m - b.x) * 5;
            else if (b.x > w - m) fx += (w - m - b.x) * 5;
            if (b.y < m) fy += (m - b.y) * 5;
            else if (b.y > h * 0.62) fy += (h * 0.62 - b.y) * 5;

            /* Ограничение ускорения — иначе на плотной стае физика взрывается */
            const fa = Math.sqrt(fx * fx + fy * fy);
            if (fa > maxAccel) {
                fx = (fx / fa) * maxAccel;
                fy = (fy / fa) * maxAccel;
            }

            b.vx += fx * dt;
            b.vy += fy * dt;

            const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy) + 0.001;
            const want = SS.clamp(sp, minSpeed, maxSpeed);
            if (Math.abs(want - sp) > 0.01) {
                b.vx = (b.vx / sp) * want;
                b.vy = (b.vy / sp) * want;
            }

            b.x += b.vx * dt;
            b.y += b.vy * dt;
        }
    },

    drawFlock(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.lineJoin = 'round';

        for (let i = 0; i < s.flock.length; i++) {
            const b = s.flock[i];
            const ang = Math.atan2(b.vy, b.vx);
            const L = b.size * 2.8;

            /* Взмах: кончики крыльев ходят вверх-вниз относительно корпуса.
             * Когда фаза у нуля — птица в планировании, силуэт узкий. */
            const flap = Math.sin(t * b.flapRate + b.phase);
            const wingY = -L * 0.62 * flap;
            const wingX = L * (0.85 + 0.15 * Math.abs(flap));

            ctx.save();
            ctx.translate(b.x, b.y);
            ctx.rotate(ang);

            ctx.beginPath();
            ctx.moveTo(-wingX, wingY);
            ctx.quadraticCurveTo(-wingX * 0.34, wingY * 0.22, 0, 0);
            ctx.quadraticCurveTo(wingX * 0.34, wingY * 0.22, wingX, wingY);
            ctx.quadraticCurveTo(wingX * 0.30, L * 0.44, 0, L * 0.26);
            ctx.quadraticCurveTo(-wingX * 0.30, L * 0.44, -wingX, wingY);

            /* Дальние птицы светлее — их съедает дымка, ближние почти чёрные */
            const far = (b.depth - 0.55) / 0.65;
            const lum = 10 + (1 - far) * 20;
            ctx.fillStyle = SS.hsl(252 + b.tint * 14, 30 - far * 8, lum, 0.62 + far * 0.32);
            ctx.fill();

            /* Тёплый отблеск на крыле у тех, кто повёрнут к солнцу */
            if (L > 5 && b.vx > 0) {
                ctx.strokeStyle = SS.hsl(32, 85, 66, 0.16 + far * 0.14);
                ctx.lineWidth = Math.max(0.5, L * 0.10);
                ctx.beginPath();
                ctx.moveTo(-wingX * 0.9, wingY * 0.9 + L * 0.12);
                ctx.quadraticCurveTo(0, L * 0.1, wingX * 0.9, wingY * 0.9 + L * 0.12);
                ctx.stroke();
            }

            ctx.restore();
        }
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Пыль в косом свете                                                */
    /* ---------------------------------------------------------------- */

    drawDust(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            /* Медленный подъём с покачиванием */
            const y = ((d.y - t * 0.012 * d.z) % 1 + 1) % 1;
            const x = d.x + Math.sin(t * 0.6 + d.ph) * 0.02;
            const size = 0.7 + d.z * 2.0;
            const a = d.a * (0.6 + 0.4 * Math.sin(t * 1.4 + d.ph));
            ctx.fillStyle = 'rgba(255,214,160,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x * w, y * h * 0.78, size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
