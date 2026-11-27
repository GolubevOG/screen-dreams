/* Sakura — ветка сакуры и лепестки в вечернем свете.
 *
 * Главное, чего не хватало прежней версии: сцены. Были только лепестки
 * на пустом фоне. Здесь есть ветка — она не декоративная рамка, а
 * источник лепестков и опора композиции.
 *
 * Ветка строится рекурсивно: ствол, от него сучья, от них веточки.
 * Каждая следующая ветвь тоньше и короче. Углы разветвления случайны,
 * но с ограничением — дерево не должно выглядеть как паук.
 *
 * На ветках сидят цветы: пять лепестков с округлым краем, светлое
 * ядро, тычинки. Часть цветов раскрыта не полностью.
 *
 * Лепестки падают по-настоящему: каждый — плоская пластинка, которая
 * качается вокруг своей оси, поэтому его ширина на экране периодически
 * сжимается в ноль — лепесток переворачивается. Плюс снос ветром и
 * медленное вращение.
 *
 * Слои: градиент неба → солнце и дымка → дальние ветки → цветы →
 * падающие лепестки → передние ветки → виньетка.
 */
SS.start({
    title: 'Sakura',

    init(s) {
        s.random = SS.rng(4242);

        s.branches = [];
        s.flowers = [];
        s.petals = [];

        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.branches.length) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Одна крупная ветка входит сверху-слева и уходит вправо.
         * Вторая помельче — снизу, для баланса. */
        s.branches = [];
        s.flowers = [];

        this.growBranch(s, w * 0.02, h * 0.10, 0.30, -0.18, Math.min(w, h) * 0.40, 0, 6);
        s.branches.sort((a, b) => a.depth - b.depth);

        /* Падающие лепестки */
        s.petals = [];
        const petalCount = 46;
        for (let i = 0; i < petalCount; i++) {
            s.petals.push(this.newPetal(s, true));
        }
    },

    /**
     * Рекурсивное построение ветви. Возвращает ничего, но добавляет
     * сегменты в s.branches и цветы в s.flowers.
     *
     * x, y — начало; ang — направление; len — длина; depth — уровень.
     */
    growBranch(s, x, y, ang, curl, len, depth, maxDepth) {
        const r = s.random;

        /* Сегмент рисуем ломаной из нескольких точек: ветка не прямая,
         * она изгибается. Поэтому храним массив точек. */
        const steps = 5;
        const pts = [{ x: x, y: y }];
        let px = x;
        let py = y;
        let a = ang;

        for (let i = 0; i < steps; i++) {
            a += curl * 0.16;
            px += Math.cos(a) * (len / steps);
            py += Math.sin(a) * (len / steps);
            pts.push({ x: px, y: py });
        }

        const width = Math.max(1.2, (maxDepth - depth + 1) * Math.min(s.w, s.h) * 0.0055);
        s.branches.push({
            pts: pts,
            w: width,
            depth: depth,
            /* Передние (глубокие) ветки темнее */
            dark: depth / maxDepth
        });

        /* Цветы на ветке: ближе к концу больше */
        const flowerCount = depth >= maxDepth - 3 ? 2 + Math.floor(r() * 3) : Math.floor(r() * 2);
        for (let i = 0; i < flowerCount; i++) {
            const t = 0.45 + r() * 0.55;
            const fpt = this.pointOn(pts, t);
            /* Цветы висят по обе стороны ветки */
            const perp = a + Math.PI * 0.5;
            const off = (r() - 0.5) * width * 2.4;
            s.flowers.push({
                x: fpt.x + Math.cos(perp) * off,
                y: fpt.y + Math.sin(perp) * off,
                size: Math.min(s.w, s.h) * (0.012 + r() * 0.011) * (1 + depth / maxDepth * 0.5),
                rot: r() * SS.TAU,
                /* Не все цветы раскрыты полностью */
                open: 0.55 + r() * 0.45,
                hue: 330 + r() * 22,
                depth: depth,
                phase: r() * SS.TAU
            });
        }

        if (depth >= maxDepth) return;

        /* Разветвление: 2-3 потомка, углы в стороны */
        const kids = r() < 0.35 ? 3 : 2;
        for (let i = 0; i < kids; i++) {
            const spread = (i - (kids - 1) * 0.5) * (0.55 + r() * 0.45);
            const childAng = a + spread + (r() - 0.5) * 0.25;
            const childLen = len * (0.62 + r() * 0.18);
            const childCurl = curl * 0.7 + (r() - 0.5) * 0.5;
            this.growBranch(s, px, py, childAng, childCurl, childLen, depth + 1, maxDepth);
        }
    },

    /** Точка вдоль ломаной по параметру t ∈ [0,1]. */
    pointOn(pts, t) {
        const total = pts.length - 1;
        const f = t * total;
        const i0 = Math.min(total - 1, Math.floor(f));
        const frac = f - i0;
        const a = pts[i0];
        const b = pts[i0 + 1];
        return {
            x: a.x + (b.x - a.x) * frac,
            y: a.y + (b.y - a.y) * frac
        };
    },

    newPetal(s, initial) {
        const r = s.random;
        const { w, h } = s;
        return {
            x: r() * w * 1.2 - w * 0.1,
            y: initial ? r() * h : -h * 0.04 - r() * h * 0.1,
            size: Math.min(w, h) * (0.009 + r() * 0.010),
            /* Угол поворота лепестка в плоскости экрана */
            rot: r() * SS.TAU,
            rotSpeed: (r() - 0.5) * 1.4,
            /* Фаза «переворота»: ширина лепестка = cos этого угла */
            flip: r() * SS.TAU,
            flipSpeed: 1.6 + r() * 2.4,
            /* Скорость падения и сноса */
            vy: Math.min(w, h) * (0.030 + r() * 0.035),
            vx: Math.min(w, h) * (0.012 + r() * 0.030),
            sway: r() * SS.TAU,
            swaySpeed: 0.5 + r() * 1.2,
            swayAmp: Math.min(w, h) * (0.010 + r() * 0.020),
            hue: 332 + r() * 20,
            sat: 62 + r() * 26,
            light: 78 + r() * 12,
            alpha: 0.55 + r() * 0.40,
            /* Мелкая точка-тень на лепестке */
            notch: r()
        };
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Небо: тёплый вечерний градиент --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#1b1024');
        sky.addColorStop(0.35, '#2e1728');
        sky.addColorStop(0.62, '#4a2033');
        sky.addColorStop(0.82, '#6d3038');
        sky.addColorStop(1, '#3a1a24');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* --- Солнце низко над горизонтом: тёплое свечение справа --- */
        const sunX = w * 0.78;
        const sunY = h * 0.58;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, sunX, sunY, Math.max(w, h) * 0.55, 'rgba(255,170,120,0.95)', 0.14);
        SS.glow(ctx, sunX, sunY, Math.max(w, h) * 0.22, 'rgba(255,200,150,0.95)', 0.20);
        ctx.restore();

        /* --- Дальняя дымка: размытые силуэты --- */
        ctx.save();
        ctx.globalAlpha = 0.16;
        for (let i = 0; i < 5; i++) {
            const bx = w * (0.18 + i * 0.17);
            const by = h * (0.78 + Math.sin(i * 2.1) * 0.02);
            const bw = w * (0.28 + s.random() * 0.0);
            const grad = ctx.createRadialGradient(bx, by, 0, bx, by, w * 0.16);
            grad.addColorStop(0, 'rgba(120,60,90,0.9)');
            grad.addColorStop(1, 'rgba(120,60,90,0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(bx, by, w * 0.16, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* --- Ветки: дальние сначала (они светлее и тоньше) --- */
        this.drawBranches(s, t, false);
        this.drawFlowers(s, t, false);

        /* --- Падающие лепестки --- */
        this.updatePetals(s, dt);
        this.drawPetals(s);

        /* --- Передние ветки поверх лепестков: глубина --- */
        this.drawBranches(s, t, true);
        this.drawFlowers(s, t, true);

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Ветки. front=false — дальние (лёгкие), front=true — ближние (тёмные). */
    drawBranches(s, t, front) {
        const { ctx } = s;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (let i = 0; i < s.branches.length; i++) {
            const br = s.branches[i];
            const isFront = br.depth > 3;
            if (isFront !== front) continue;

            const pts = br.pts;
            const wobble = Math.sin(t * 0.4 + i) * 0.6;

            /* Три слоя: мягкая тень, тело, светлая кромка сверху —
             * ветка выглядит цилиндрической. */
            const bodyL = front ? 10 : 22;
            const bodyHue = front ? 340 : 350;

            ctx.strokeStyle = SS.hsl(bodyHue, 22, bodyL * 0.7, 0.95);
            ctx.lineWidth = br.w * 1.5;
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x + wobble, pts[k].y);
            ctx.stroke();

            ctx.strokeStyle = SS.hsl(bodyHue, 20, bodyL, 0.95);
            ctx.lineWidth = br.w;
            ctx.stroke();

            /* Кромка: тонкая светлая полоса по верхнему краю ветки */
            if (br.w > 2) {
                ctx.strokeStyle = SS.hsl(bodyHue + 15, 35, bodyL + 26, 0.30);
                ctx.lineWidth = Math.max(0.6, br.w * 0.28);
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y - br.w * 0.3);
                for (let k = 1; k < pts.length; k++) {
                    ctx.lineTo(pts[k].x + wobble, pts[k].y - br.w * 0.3);
                }
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    /** Цветы: пять лепестков, ядро с тычинками. */
    drawFlowers(s, t, front) {
        const { ctx } = s;
        ctx.save();

        for (let i = 0; i < s.flowers.length; i++) {
            const fl = s.flowers[i];
            const isFront = fl.depth > 3;
            if (isFront !== front) continue;

            const size = fl.size * fl.open;
            const breath = 0.96 + 0.04 * Math.sin(t * 0.8 + fl.phase);

            ctx.save();
            ctx.translate(fl.x, fl.y);
            ctx.rotate(fl.rot);
            ctx.scale(breath, breath);

            /* Пять лепестков с узким основанием и округлым краем */
            for (let k = 0; k < 5; k++) {
                const a = (k / 5) * SS.TAU;
                ctx.save();
                ctx.rotate(a);

                const L = size;
                const Wd = size * 0.62;

                ctx.beginPath();
                /* Основание у центра, ширина расходится к концу */
                ctx.moveTo(0, 0);
                ctx.bezierCurveTo(Wd * 0.5, -L * 0.32, Wd * 0.62, -L * 0.90, 0, -L);
                ctx.bezierCurveTo(-Wd * 0.62, -L * 0.90, -Wd * 0.5, -L * 0.32, 0, 0);
                ctx.closePath();

                const grad = ctx.createLinearGradient(0, 0, 0, -L);
                grad.addColorStop(0, SS.hsl(fl.hue - 4, 70, 68, 0.92));
                grad.addColorStop(0.55, SS.hsl(fl.hue, 78, 84, 0.95));
                grad.addColorStop(1, SS.hsl(fl.hue + 8, 88, 93, 0.98));
                ctx.fillStyle = grad;
                ctx.fill();

                /* Жилка по центру лепестка */
                ctx.strokeStyle = SS.hsl(fl.hue - 6, 55, 62, 0.30);
                ctx.lineWidth = Math.max(0.4, size * 0.025);
                ctx.beginPath();
                ctx.moveTo(0, -size * 0.08);
                ctx.lineTo(0, -L * 0.82);
                ctx.stroke();

                /* Мелкая выемка на конце лепестка — сакура, не ромашка */
                ctx.fillStyle = SS.hsl(fl.hue + 4, 65, 96, 0.75);
                ctx.beginPath();
                ctx.arc(0, -L * 0.94, size * 0.10, 0, SS.TAU);
                ctx.fill();

                ctx.restore();
            }

            /* Ядро: тёмно-розовый центр с тычинками */
            const coreR = size * 0.26;
            const coreGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, coreR);
            coreGrad.addColorStop(0, SS.hsl(fl.hue + 12, 78, 48, 0.9));
            coreGrad.addColorStop(1, SS.hsl(fl.hue, 70, 62, 0.35));
            ctx.fillStyle = coreGrad;
            ctx.beginPath();
            ctx.arc(0, 0, coreR, 0, SS.TAU);
            ctx.fill();

            /* Тычинки: короткие штрихи с точками */
            for (let k = 0; k < 6; k++) {
                const a = (k / 6) * SS.TAU + fl.phase;
                const len = size * 0.30;
                const ex = Math.cos(a) * len;
                const ey = Math.sin(a) * len;
                ctx.strokeStyle = SS.hsl(fl.hue + 20, 50, 72, 0.5);
                ctx.lineWidth = Math.max(0.4, size * 0.02);
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(ex, ey);
                ctx.stroke();

                ctx.fillStyle = SS.hsl(45, 80, 70, 0.75);
                ctx.beginPath();
                ctx.arc(ex, ey, Math.max(0.5, size * 0.035), 0, SS.TAU);
                ctx.fill();
            }

            ctx.restore();
        }

        ctx.restore();
    },

    updatePetals(s, dt) {
        const { w, h } = s;

        for (let i = 0; i < s.petals.length; i++) {
            const p = s.petals[i];

            p.y += p.vy * dt;
            p.sway += p.swaySpeed * dt;
            p.x += (p.vx + Math.sin(p.sway) * p.swayAmp) * dt;
            p.rot += p.rotSpeed * dt;
            p.flip += p.flipSpeed * dt;

            /* Улетел за низ или вправо — рождаем новый сверху */
            if (p.y > h + p.size * 4 || p.x > w + p.size * 6) {
                s.petals[i] = this.newPetal(s, false);
            }
        }
    },

    /** Лепесток: пластинка, видимая ширина которой зависит от переворота. */
    drawPetals(s) {
        const { ctx } = s;

        ctx.save();
        for (let i = 0; i < s.petals.length; i++) {
            const p = s.petals[i];

            /* Ширина = косинус фазы переворота: в нуле лепесток виден
             * с ребра, в единице — плоско. Это и даёт ощущение, что он
             * кувыркается в воздухе. */
            const flatness = Math.cos(p.flip);
            const widthScale = Math.abs(flatness);
            if (widthScale < 0.06) continue;

            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.scale(widthScale, 1);

            const size = p.size;

            ctx.beginPath();
            /* Форма лепестка: основание узкое, конец округлый с выемкой */
            ctx.moveTo(0, 0);
            ctx.bezierCurveTo(size * 0.62, -size * 0.30, size * 0.66, -size * 0.92, size * 0.16, -size);
            ctx.bezierCurveTo(size * 0.06, -size * 1.05, -size * 0.06, -size * 1.05, -size * 0.16, -size);
            ctx.bezierCurveTo(-size * 0.66, -size * 0.92, -size * 0.62, -size * 0.30, 0, 0);
            ctx.closePath();

            /* Цвет: у плоского лепестка ярче, у повёрнутого ребром — тусклее */
            const lit = 0.55 + 0.45 * widthScale;
            const grad = ctx.createLinearGradient(0, 0, 0, -size);
            grad.addColorStop(0, SS.hsl(p.hue - 6, p.sat * 0.9, p.light * 0.74, p.alpha * lit));
            grad.addColorStop(0.5, SS.hsl(p.hue, p.sat, p.light, p.alpha * lit));
            grad.addColorStop(1, SS.hsl(p.hue + 8, p.sat * 0.8, Math.min(98, p.light + 12), p.alpha * lit));
            ctx.fillStyle = grad;
            ctx.fill();

            /* Тонкая тёмная кромка — лепесток отделяется от фона */
            ctx.strokeStyle = SS.hsl(p.hue - 10, p.sat * 0.7, 55, p.alpha * lit * 0.35);
            ctx.lineWidth = Math.max(0.4, size * 0.05);
            ctx.stroke();

            /* Жилка */
            ctx.strokeStyle = SS.hsl(p.hue - 8, p.sat * 0.5, 62, p.alpha * lit * 0.35);
            ctx.lineWidth = Math.max(0.3, size * 0.035);
            ctx.beginPath();
            ctx.moveTo(0, -size * 0.10);
            ctx.lineTo(0, -size * 0.80);
            ctx.stroke();

            ctx.restore();
        }
        ctx.restore();
    }
});
