/* Thunder — гроза над долиной.
 *
 * Идея прежней версии — дождь и молнии — цела. Но грозе нужно место,
 * и оно здесь есть: тяжёлые клубящиеся тучи, последний свет заката
 * у горизонта, силуэт холмов с лесом и тёмная вода внизу, где
 * вспышка оставляет мутное отражение. Вспышка вытаскивает из
 * темноты то, чего в кадре не было видно — в этом вся суть грозы.
 *
 * Тучи не полосами, а клубами: каждый слой собран из десятков
 * мягких радиальных пятен разного размера. Полосы-градиенты сразу
 * выдают «нарисованность», клубы — нет.
 *
 * Молния:
 *  - основной канал идёт вниз шагами, боковое смещение — сумма
 *    крупного и мелкого шума, поэтому линия дрожит неравномерно;
 *  - от случайных узлов отходят короткие ветви;
 *  - дерево перестраивается только на удар, рисование — полилиния.
 *
 * Вспышка двойная: быстрый основной импульс плюс долгий хвост.
 * Между ударами в тучах всё равно тлеет зарево — благодаря ему кадр
 * живой в любой момент, а не только в кадре удара.
 */
SS.start({
    title: 'Thunder',

    init(s) {
        s.random = SS.rng(4141);
        s.noise = SS.makeNoise(9137);
        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.rain.length) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Клубы туч. Три слоя: высокий тяжёлый, средний и низкий.
         * Оттенок у всех один — холодный сине-серый. Тёплым нижние
         * клубы делает не сдвиг hue (HSL-переход 228→20 идёт через
         * зелёный), а отдельный аддитивный подсвет снизу. */
        s.puffs = [];
        const layers = [
            { y: [0.02, 0.30], l: 8, s: 24, count: 22, size: [0.20, 0.40], warm: 0 },
            { y: [0.12, 0.40], l: 12, s: 22, count: 22, size: [0.16, 0.32], warm: 0.15 },
            { y: [0.24, 0.50], l: 16, s: 20, count: 18, size: [0.12, 0.26], warm: 0.45 }
        ];
        for (let li = 0; li < layers.length; li++) {
            const L = layers[li];
            for (let i = 0; i < L.count; i++) {
                s.puffs.push({
                    x: r(),
                    y: L.y[0] + r() * (L.y[1] - L.y[0]),
                    r: (L.size[0] + r() * (L.size[1] - L.size[0])) * Math.max(w, h) * 0.5,
                    l: L.l * (0.7 + r() * 0.7),
                    sat: L.s,
                    a: 0.60 + r() * 0.35,
                    warm: L.warm * (0.6 + r() * 0.6),
                    drift: (r() - 0.5) * 0.012,
                    ph: r() * SS.TAU
                });
            }
        }
        /* Порядок: сначала крупные дальние (они сверху), потом мелкие */
        s.puffs.sort((a, b) => b.r - a.r);

        /* Дождь: у каждой капли есть z (глубина) */
        s.rain = [];
        const drops = Math.round(SS.clamp((w * h) / 1600, 280, 560));
        for (let i = 0; i < drops; i++) {
            s.rain.push(this.newDrop(s, true));
        }

        /* Холмы и лес по гребню */
        s.hills = [
            this.buildRidge(s, 0.735, 0.048, 1.2, 7.1),
            this.buildRidge(s, 0.800, 0.040, 1.9, 23.4)
        ];

        /* Лес: тонкие силуэты на гребне. Небольшие — это дальний план,
         * у горизонта, поэтому деревья мельче, чем кажется руке. */
        s.trees = [];
        for (let i = 0; i < 90; i++) {
            s.trees.push({
                x: r() * w,
                hh: h * (0.010 + Math.pow(r(), 1.6) * 0.028),
                ww: w * (0.0016 + r() * 0.0026),
                lean: (r() - 0.5) * 0.4,
                ph: r() * SS.TAU,
                depth: r()
            });
        }
        s.trees.sort((a, b) => a.depth - b.depth);

        /* Состояние грозы */
        s.bolt = null;
        s.boltLife = 0;
        s.boltMax = 1;
        s.nextStrike = 0.5;
        s.flash = 0;
        s.sheet = 0.35;
        s.sheetPhase = 0;
        s.thunder = 0;
        s.strikeX = w * 0.5;
    },

    newDrop(s, initial) {
        const { w, h } = s;
        const r = s.random;
        const z = 0.25 + Math.pow(r(), 0.8) * 0.9;
        return {
            x: r() * (w + w * 0.3) - w * 0.15,
            y: initial ? r() * h : -h * (0.1 + r() * 0.5),
            z: z,
            /* Ближние капли летят быстрее — перспектива */
            v: h * (0.55 + z * 1.35),
            len: h * (0.018 + z * 0.055)
        };
    },

    buildRidge(s, baseY, amp, freq, seed) {
        const { w, h } = s;
        const n = s.noise;
        const steps = 56;
        const pts = [];
        for (let i = 0; i <= steps; i++) {
            const u = i / steps;
            const big = n(seed + u * freq * 2.1, seed * 0.6);
            const small = n(seed * 2.7 + u * freq * 7.3, seed + 4);
            pts.push({
                x: u * w,
                y: h * (baseY - (big - 0.5) * amp * 2 - (small - 0.5) * amp * 0.5)
            });
        }
        return pts;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        this.updateStorm(s, dt, t);
        this.drawSky(s, t);
        this.drawClouds(s, t);
        this.drawHills(s, t);
        this.drawBolt(s, t);
        this.drawRain(s, dt, t);
        this.drawWater(s, t);
        SS.vignette(ctx, w, h, 0.78);
    },

    /* ---------------------------------------------------------------- */
    /* Логика грозы                                                      */
    /* ---------------------------------------------------------------- */

    updateStorm(s, dt, t) {
        /* Зарево внутри туч: медленно гуляет, никогда не гаснет до нуля.
         * Именно оно держит кадр живым между ударами. */
        s.sheetPhase += dt * 0.45;
        s.sheet = 0.22 + 0.20 * (0.5 + 0.5 * Math.sin(s.sheetPhase * 1.7))
            + 0.12 * (0.5 + 0.5 * Math.sin(s.sheetPhase * 4.3 + 2.1));

        s.nextStrike -= dt;
        if (s.nextStrike <= 0) this.strike(s);

        if (s.boltLife > 0) {
            s.boltLife -= dt;
            if (s.boltLife <= 0) {
                s.bolt = null;
                s.boltLife = 0;
            }
        }

        s.flash = Math.max(0, s.flash - dt * 3.2);
        s.thunder = Math.max(0, s.thunder - dt * 1.2);
    },

    strike(s) {
        const { w, h } = s;
        const r = s.random;
        const n = s.noise;

        /* Точка выхода из тучи — где-то в верхней трети */
        const startX = w * (0.16 + r() * 0.68);
        const startY = h * (0.06 + r() * 0.18);
        const groundY = h * (0.72 + r() * 0.06);

        /* Основной канал: вниз шагами, смещение — сумма крупного и
         * мелкого шума, чтобы линия дрожала неравномерно. */
        const main = [{ x: startX, y: startY }];
        let x = startX;
        const steps = 26;
        for (let i = 1; i <= steps; i++) {
            const k = i / steps;
            const drift = (n(startX * 0.004 + i * 0.9, 3.3) - 0.5) * w * 0.10;
            const jitter = (n(startX * 0.02 + i * 3.1, 8.8) - 0.5) * w * 0.026;
            x += drift * (1 - k * 0.55) + jitter;
            main.push({ x: x, y: startY + (groundY - startY) * k });
        }

        /* Ветви от случайных узлов канала */
        const branches = [];
        const bcount = 3 + Math.floor(r() * 4);
        for (let b = 0; b < bcount; b++) {
            const idx = 3 + Math.floor(r() * (main.length - 7));
            const from = main[idx];
            const dir = r() < 0.5 ? -1 : 1;
            const bpts = [{ x: from.x, y: from.y }];
            let bx = from.x;
            let by = from.y;
            const blen = 3 + Math.floor(r() * 6);
            for (let i = 1; i <= blen; i++) {
                bx += dir * w * (0.006 + r() * 0.020);
                by += h * (0.007 + r() * 0.018);
                bpts.push({ x: bx, y: by });
            }
            branches.push(bpts);
        }

        s.bolt = { main: main, branches: branches };
        s.boltMax = 3.4 + r() * 1.2;
        s.boltLife = s.boltMax;
        s.flash = 1;
        s.thunder = 1;
        s.strikeX = startX;
        /* Разряд длится дольше паузы между ними: для заставки это
         * верно — экран должен читаться с любого кадра, а не ждать
         * редкого события. */
        s.nextStrike = 0.5 + r() * 0.9;
    },

    /* ---------------------------------------------------------------- */
    /* Небо                                                              */
    /* ---------------------------------------------------------------- */

    drawSky(s, t) {
        const { ctx, w, h } = s;

        /* Тяжёлое небо: у горизонта остаток заката, выше — почти
         * чёрная синева. Фон здесь — главный источник цвета. */
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.82);
        sky.addColorStop(0, 'hsl(230, 30%, 6%)');
        sky.addColorStop(0.30, 'hsl(228, 28%, 9%)');
        sky.addColorStop(0.55, 'hsl(232, 24%, 14%)');
        sky.addColorStop(0.78, 'hsl(22, 30%, 20%)');
        sky.addColorStop(1, 'hsl(30, 38%, 26%)');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Закат: широкое тёплое свечение у горизонта справа.
         * Тёплое и холодное в одном кадре — картинка сразу перестаёт
         * быть просто «ночной синевой». */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const duskX = w * 0.72;
        const duskY = h * 0.755;
        SS.glow(ctx, duskX, duskY, Math.max(w, h) * 0.62, 'rgba(255,146,86,0.95)', 0.16);
        SS.glow(ctx, duskX, duskY, Math.max(w, h) * 0.28, 'rgba(255,190,130,0.95)', 0.14);
        ctx.restore();

        /* Свет молнии: холодная заливка. Плюс постоянное зарево
         * клубящихся туч. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const sheetX = w * (0.5 + 0.28 * Math.sin(t * 0.19));
        SS.glow(ctx, sheetX, h * 0.16, Math.max(w, h) * 0.72, 'rgba(120,155,215,0.95)', s.sheet * 0.12);
        if (s.flash > 0.01) {
            const flX = s.strikeX;
            SS.glow(ctx, flX, h * 0.10, Math.max(w, h) * 1.0, 'rgba(170,200,255,0.95)', s.flash * 0.24);
            SS.glow(ctx, flX, h * 0.10, Math.max(w, h) * 0.38, 'rgba(210,225,255,0.95)', s.flash * 0.22);
        }
        ctx.restore();
    },

    drawClouds(s, t) {
        const { ctx, w, h } = s;

        /* Свет вспышки и зарево — общий множитель для всех клубов */
        const lift = 0.55 + s.sheet * 1.5 + s.flash * 2.6;

        ctx.save();
        for (let i = 0; i < s.puffs.length; i++) {
            const p = s.puffs[i];
            /* Клубы медленно ползут — гроза дышит */
            const px = ((p.x + p.drift * t * 0.1) % 1.2 - 0.1) * w;
            const py = (p.y + 0.006 * Math.sin(t * 0.13 + p.ph)) * h;
            const r = p.r;

            /* Цвет держим в холодной синеве. Тепло добавляет не hue,
             * а отдельный слой подсветки в drawCloudGlow. */
            const hue = 226 + p.warm * 4;
            const light = Math.min(48, p.l * lift * (0.8 + p.warm * 0.25));
            const a = SS.clamp(p.a * (0.55 + s.sheet * 0.45 + s.flash * 0.35), 0, 1);

            const g = ctx.createRadialGradient(px, py, 0, px, py, r);
            g.addColorStop(0, SS.hsl(hue, p.sat, light, a));
            g.addColorStop(0.45, SS.hsl(hue, p.sat, light * 0.78, a * 0.78));
            g.addColorStop(0.78, SS.hsl(hue + 2, p.sat * 0.9, light * 0.48, a * 0.32));
            g.addColorStop(1, SS.hsl(hue + 4, p.sat * 0.8, light * 0.3, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(px, py, r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Нижняя кромка туч: подсвечена закатом снизу. Рисуем не
         * линией, а мягким горизонтальным градиентом в узкой полосе —
         * линия дала бы жёсткий контур «нарисованного облака». */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Тёплый подсвет снизу: закат бьёт в нижние клубы туч.
         * Здесь hue честно смещается в оранжевый — на аддитивном
         * слое это даёт оранжевый, а не зелёный. */
        const warmY = h * 0.44;
        const wg = ctx.createRadialGradient(
            w * 0.72, warmY, 0,
            w * 0.72, warmY, Math.max(w, h) * 0.66
        );
        wg.addColorStop(0, 'rgba(255,140,80,' + (0.075 + s.flash * 0.10).toFixed(3) + ')');
        wg.addColorStop(0.4, 'rgba(230,110,70,' + (0.035 + s.flash * 0.06).toFixed(3) + ')');
        wg.addColorStop(1, 'rgba(200,90,60,0)');
        ctx.fillStyle = wg;
        /* Заливаем весь кадр: узкий прямоугольник дал бы видимую
         * границу там, где градиент ещё не догорел до нуля. */
        ctx.fillRect(0, 0, w, h);

        const edge = h * 0.50;
        const eg = ctx.createLinearGradient(0, edge - h * 0.14, 0, edge + h * 0.16);
        eg.addColorStop(0, 'rgba(255,150,90,0)');
        eg.addColorStop(0.5, 'rgba(255,165,105,' + (0.020 + s.flash * 0.07).toFixed(3) + ')');
        eg.addColorStop(1, 'rgba(255,170,110,0)');
        ctx.fillStyle = eg;
        ctx.fillRect(0, edge - h * 0.14, w, h * 0.30);
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Земля                                                             */
    /* ---------------------------------------------------------------- */

    drawHills(s, t) {
        const { ctx, w, h } = s;

        /* Дальний хребет светлее, ближний почти чёрный */
        for (let i = 0; i < s.hills.length; i++) {
            const pts = s.hills[i];
            ctx.beginPath();
            ctx.moveTo(0, h);
            ctx.lineTo(pts[0].x, pts[0].y);
            for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
            ctx.lineTo(w, h);
            ctx.closePath();
            ctx.fillStyle = i === 0
                ? SS.hsl(228, 26, 13 + s.flash * 10 + s.sheet * 3, 1)
                : SS.hsl(232, 30, 6 + s.flash * 8 + s.sheet * 2, 1);
            ctx.fill();
        }

        /* Лес на гребне: ствол плюс крона из трёх ярусов. Крона узкая
         * и слегка наклонена — ель, а не осколок. */
        ctx.save();
        ctx.fillStyle = SS.hsl(232, 32, 4 + s.flash * 7, 0.96);
        for (let i = 0; i < s.trees.length; i++) {
            const tr = s.trees[i];
            const sway = Math.sin(t * 0.9 + tr.ph) * tr.ww * 3 + s.thunder * tr.ww * 3;
            /* Деревья растут по профилю дальнего хребта: берём высоту
             * гребня в этой точке, а не плоскую линию. */
            const idx = Math.min(s.hills[0].length - 1, Math.round((tr.x / w) * (s.hills[0].length - 1)));
            const baseY = s.hills[0][idx].y + h * 0.004;

            /* Ствол */
            ctx.fillRect(tr.x - tr.ww * 0.22, baseY - tr.hh, tr.ww * 0.44, tr.hh);

            /* Крона: три наложенных треугольника, каждый уже и выше
             * предыдущего — так силуэт читается как ель. */
            for (let tier = 0; tier < 3; tier++) {
                const k = tier / 3;
                const yBot = baseY - tr.hh * k * 0.62;
                const yTop = baseY - tr.hh * (0.55 + k * 0.45);
                const half = tr.ww * (2.6 - k * 1.3);
                ctx.beginPath();
                ctx.moveTo(tr.x - half, yBot);
                ctx.lineTo(tr.x + half, yBot);
                ctx.lineTo(tr.x + sway * (1 - k), yTop);
                ctx.closePath();
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Молния                                                            */
    /* ---------------------------------------------------------------- */

    drawBolt(s, t) {
        if (!s.bolt || s.boltLife <= 0) return;
        const { ctx, w, h } = s;

        /* Форма вспышки: основной импульс рвётся в начале, дальше
         * тянется хвост. Внутри хвоста — мерцание, как у настоящего
         * разряда, где импульсов несколько подряд. */
        const k = SS.clamp(s.boltLife / s.boltMax, 0, 1);
        const main = Math.pow(k, 0.40);
        const flick = 0.74 + 0.26 * Math.sin(t * 58);
        const a = main * flick;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const drawPath = (pts) => {
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        };

        /* Три слоя: широкий туманный, средний голубой, тонкий белый.
         * Слои дают свечение без ctx.filter — тот в кадре слишком дорог. */
        const widths = [13, 5.0, 1.6];
        const alphas = [0.06, 0.34, 0.95];
        const colors = ['hsla(210,90%,72%,', 'hsla(200,95%,82%,', 'hsla(195,100%,97%,'];

        for (let layer = 0; layer < 3; layer++) {
            const alpha = alphas[layer] * a;
            if (alpha < 0.004) continue;
            ctx.strokeStyle = colors[layer] + alpha.toFixed(3) + ')';
            ctx.lineWidth = widths[layer];

            drawPath(s.bolt.main);
            ctx.stroke();

            ctx.lineWidth = widths[layer] * 0.5;
            for (let b = 0; b < s.bolt.branches.length; b++) {
                drawPath(s.bolt.branches[b]);
                ctx.stroke();
            }
        }
        ctx.restore();

        /* Свет у земли: точка удара светится ярче всего */
        const tip = s.bolt.main[s.bolt.main.length - 1];
        SS.glow(ctx, tip.x, tip.y, Math.min(w, h) * 0.34 * (0.4 + a),
            'rgba(180,210,255,0.95)', a * 0.36);
    },

    /* ---------------------------------------------------------------- */
    /* Дождь                                                             */
    /* ---------------------------------------------------------------- */

    drawRain(s, dt, t) {
        const { ctx, w, h } = s;

        ctx.save();
        ctx.lineCap = 'round';
        /* Две корзины по глубине: один стиль на корзину дешевле, чем
         * смена цвета на каждую каплю. */
        for (let bucket = 0; bucket < 2; bucket++) {
            ctx.beginPath();
            for (let i = 0; i < s.rain.length; i++) {
                const d = s.rain[i];
                if ((d.z > 0.72) !== (bucket === 1)) continue;

                /* Косой дождь: ветер сносит каплю влево-вниз */
                d.y += d.v * dt;
                d.x -= d.v * 0.24 * dt;

                if (d.y > h + d.len || d.x < -w * 0.25) {
                    s.rain[i] = this.newDrop(s, false);
                    continue;
                }

                const slant = d.len * 0.24;
                ctx.moveTo(d.x, d.y);
                ctx.lineTo(d.x + slant, d.y - d.len);
            }
            ctx.strokeStyle = bucket === 1
                ? 'hsla(198, 70%, 88%, ' + (0.20 + s.flash * 0.34).toFixed(3) + ')'
                : 'hsla(202, 62%, 82%, ' + (0.085 + s.flash * 0.18).toFixed(3) + ')';
            ctx.lineWidth = bucket === 1 ? 1.25 : 0.7;
            ctx.stroke();
        }
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Вода внизу: отражение и рябь                                       */
    /* ---------------------------------------------------------------- */

    drawWater(s, t) {
        const { ctx, w, h } = s;
        const waterY = h * 0.845;

        /* Вода темнее неба, но не чёрная: там живёт отражение */
        const g = ctx.createLinearGradient(0, waterY, 0, h);
        g.addColorStop(0, SS.hsl(228, 30, 12 + s.flash * 12 + s.sheet * 3, 0.94));
        g.addColorStop(0.45, SS.hsl(232, 34, 6 + s.flash * 7, 0.97));
        g.addColorStop(1, 'hsl(236, 38%, 2%)');
        ctx.fillStyle = g;
        ctx.fillRect(0, waterY, w, h - waterY);

        /* Отражение вспышки: мутная вертикальная колонна под молнией.
         * Не зеркало — вода её рвёт. Края гасим радиальным пятном:
         * прямоугольная заливка дала бы видимые вертикальные границы. */
        if (s.flash > 0.02) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const rx = s.strikeX;
            const colH = h - waterY;
            ctx.translate(rx, waterY);
            ctx.scale(0.42, 1);
            const rg = ctx.createRadialGradient(0, colH * 0.35, 0, 0, colH * 0.35, colH * 0.95);
            rg.addColorStop(0, 'rgba(180,210,255,' + (s.flash * 0.30).toFixed(3) + ')');
            rg.addColorStop(0.45, 'rgba(140,180,240,' + (s.flash * 0.10).toFixed(3) + ')');
            rg.addColorStop(1, 'rgba(120,160,220,0)');
            ctx.fillStyle = rg;
            ctx.beginPath();
            ctx.arc(0, colH * 0.35, colH * 0.95, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }

        /* Тёплое отражение заката на воде — второе пятно света
         * в нижней части кадра, чтобы низ не был провалом. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.72, waterY + h * 0.02, w * 0.30, 'rgba(255,150,90,0.95)', 0.055);
        ctx.restore();

        /* Рябь: редкие светлые штрихи, дрожащие во времени. Именно
         * штрихи, а не сплошные линии через весь кадр: непрерывные
         * линии читаются как сканлайны, а не как вода. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let i = 0; i < 54; i++) {
            /* Псевдослучайное, но постоянное размещение */
            const sx = ((i * 173.3) % w);
            const depth = Math.abs(Math.sin(i * 21.7));
            const yy = waterY + (h - waterY) * (0.06 + depth * 0.86);
            const len = w * (0.012 + depth * 0.055);
            const ph = i * 1.93;
            const drift = Math.sin(t * 0.8 + ph) * w * 0.012;
            const a = (0.06 + s.flash * 0.20) * (1 - depth * 0.35);

            ctx.beginPath();
            ctx.moveTo(sx + drift, yy);
            ctx.lineTo(sx + drift + len, yy + Math.sin(t * 1.6 + ph) * 2);
            ctx.strokeStyle = 'hsla(200, 58%, 84%, ' + a.toFixed(3) + ')';
            ctx.lineWidth = 0.8 + depth * 1.4;
            ctx.stroke();
        }
        ctx.restore();

        /* Отражение леса и берега: тёмные штрихи у кромки воды.
         * Без них вода — просто градиентная плашка. */
        ctx.save();
        ctx.globalAlpha = 0.26;
        ctx.strokeStyle = 'hsla(232, 34%, 5%, 0.9)';
        for (let i = 0; i < 60; i++) {
            const x = (i / 60) * w + Math.sin(i * 3.7) * w * 0.008;
            const len = (h - waterY) * (0.05 + 0.16 * Math.abs(Math.sin(i * 2.3)));
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(x, waterY + 2);
            ctx.lineTo(x + Math.sin(t * 0.6 + i) * w * 0.004, waterY + 2 + len);
            ctx.stroke();
        }
        ctx.restore();
    }
});
