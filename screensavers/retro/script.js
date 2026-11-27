/* Retro — 8-bit закатный пейзаж на экране старого компьютера.
 *
 * Сцена рисуется в маленький буфер (~360×200 «пикселей») и растягивается
 * на экран без сглаживания — так получается настоящая пиксельная графика.
 * Поверх — CRT: скан-линии, апертурная решётка, свечение люминофора,
 * затемнение по краям трубки.
 *
 * Содержание: полосатое закатное небо, крупное полосатое солнце у горизонта,
 * звёзды, два ряда гор, тёмная земля с уходящей вдаль дорогой и бегущими
 * полосами разметки, силуэты деревьев по краям, птица.
 *
 * Слои: небо → звёзды → солнце → дальние горы → ближние горы → земля →
 * дорога → деревья → трава → CRT.
 */

/** Расширенная 8-bit палитра: тёмный индиго → маджента → закатное золото. */
const RETRO_PALETTE = [
    '#05030f', '#0d0a22', '#171238', '#241a56',
    '#3a2470', '#5a2d88', '#7c3695', '#a03f96',
    '#c2497f', '#dd5b64', '#f07a4e', '#ff9c3e',
    '#ffbe45', '#ffe07a', '#fff3b8', '#ffffff',
    '#062e2e', '#0d4f42', '#166b52', '#2f9c74',
    '#0c2a44', '#14456b', '#1e6a8c', '#8fd8e8'
];

SS.start({
    title: 'Retro',

    init(s) {
        s.random = SS.rng(1985);
        s.noise = SS.makeNoise(64);

        // Буфер низкого разрешения: пиксель = 3-6 экранных пикселей
        s.px = Math.max(2, Math.round(Math.min(s.w, s.h) / 200));
        s.bw = Math.ceil(s.w / s.px);
        s.bh = Math.ceil(s.h / s.px);

        s.buf = document.createElement('canvas');
        s.buf.width = s.bw;
        s.buf.height = s.bh;
        s.bctx = s.buf.getContext('2d');
        s.bctx.imageSmoothingEnabled = false;

        // Горизонт в пикселях буфера
        s.horizon = Math.round(s.bh * 0.60);

        // Звёзды — только в верхней половине неба
        s.stars = [];
        const starCount = Math.round(s.bw * 0.42);
        for (let i = 0; i < starCount; i++) {
            s.stars.push({
                x: Math.floor(s.random() * s.bw),
                y: Math.floor(s.random() * s.horizon * 0.62),
                big: s.random() > 0.87,
                phase: s.random() * SS.TAU,
                speed: 0.6 + s.random() * 2.0
            });
        }

        // Профили гор
        s.farRidge = [];
        for (let x = 0; x <= s.bw; x += 2) {
            const n = s.noise.fbm(x * 0.016, 5.3, 4, 2.1, 0.55);
            s.farRidge.push(Math.round(s.horizon - 3 - Math.pow(n, 1.4) * s.bh * 0.20));
        }
        s.nearRidge = [];
        for (let x = 0; x <= s.bw; x += 2) {
            const n = s.noise.fbm(x * 0.032, 17.7, 4, 2.3, 0.5);
            const n2 = s.noise.fbm(x * 0.09, 3.1, 3, 2.4, 0.5);
            s.nearRidge.push(Math.round(s.horizon - 1 - Math.pow(n * 0.7 + n2 * 0.3, 1.7) * s.bh * 0.11));
        }

        // Деревья:
        //  - дальний ряд мелких силуэтов вдоль горизонта (глубина)
        //  - крупные ели по краям кадра (передний план)
        s.farTrees = [];
        const farCount = Math.max(10, Math.round(s.bw / 14));
        for (let i = 0; i < farCount; i++) {
            s.farTrees.push({
                x: s.random() * s.bw,
                h: 4 + s.random() * 7,
                type: s.random() > 0.4 ? 0 : 1
            });
        }
        s.fgTrees = [
            { x: -0.02, h: 0.52, type: 0 },
            { x: 0.055, h: 0.36, type: 1 },
            { x: 0.145, h: 0.24, type: 0 },
            { x: 1.02, h: 0.58, type: 0 },
            { x: 0.945, h: 0.38, type: 0 },
            { x: 0.855, h: 0.26, type: 1 }
        ];

        s.scroll = 0;
        s.scrollSpeed = 20;

        // Птица
        s.birdX = -12;
        s.birdY = s.horizon * 0.42;

        this.buildCrt(s);
    },

    /** Слой CRT: скан-линии, апертурная решётка, винъетка. */
    buildCrt(s) {
        s.crt = document.createElement('canvas');
        s.crt.width = Math.max(2, Math.round(s.w));
        s.crt.height = Math.max(2, Math.round(s.h));
        const g = s.crt.getContext('2d');
        g.clearRect(0, 0, s.crt.width, s.crt.height);

        const step = Math.max(2, Math.round(s.px));
        g.fillStyle = 'rgba(0,0,0,0.30)';
        for (let y = 0; y < s.crt.height; y += step) {
            g.fillRect(0, y, s.crt.width, Math.max(1, step * 0.45));
        }

        // Апертурная решётка: чередование цветных субпикселей
        for (let x = 0; x < s.crt.width; x += 3) {
            g.fillStyle = 'rgba(255,90,140,0.040)';
            g.fillRect(x, 0, 1, s.crt.height);
            g.fillStyle = 'rgba(90,255,160,0.034)';
            g.fillRect(x + 1, 0, 1, s.crt.height);
            g.fillStyle = 'rgba(120,150,255,0.040)';
            g.fillRect(x + 2, 0, 1, s.crt.height);
        }

        const vg = g.createRadialGradient(
            s.crt.width * 0.5, s.crt.height * 0.5, Math.min(s.crt.width, s.crt.height) * 0.32,
            s.crt.width * 0.5, s.crt.height * 0.5, Math.hypot(s.crt.width, s.crt.height) * 0.60
        );
        vg.addColorStop(0, 'rgba(0,0,0,0)');
        vg.addColorStop(1, 'rgba(0,0,0,0.70)');
        g.fillStyle = vg;
        g.fillRect(0, 0, s.crt.width, s.crt.height);

        const topBottom = g.createLinearGradient(0, 0, 0, s.crt.height);
        topBottom.addColorStop(0, 'rgba(0,0,0,0.30)');
        topBottom.addColorStop(0.18, 'rgba(0,0,0,0)');
        topBottom.addColorStop(0.82, 'rgba(0,0,0,0)');
        topBottom.addColorStop(1, 'rgba(0,0,0,0.36)');
        g.fillStyle = topBottom;
        g.fillRect(0, 0, s.crt.width, s.crt.height);
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        const b = s.bctx;

        /* ---- Небо: явные полосы от тёмного индиго к золоту у горизонта ---- */
        const skyStops = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
        const bands = skyStops.length;
        for (let i = 0; i < bands; i++) {
            const y0 = Math.floor((i / bands) * s.horizon);
            const y1 = Math.floor(((i + 1) / bands) * s.horizon);
            b.fillStyle = RETRO_PALETTE[skyStops[i]];
            b.fillRect(0, y0, s.bw, Math.max(1, y1 - y0));
        }

        /* ---- Звёзды ---- */
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            if (tw < 0.30) continue;
            b.fillStyle = tw > 0.8 ? RETRO_PALETTE[15] : RETRO_PALETTE[13];
            b.fillRect(st.x, st.y, 1, 1);
            if (st.big) {
                b.fillStyle = RETRO_PALETTE[13];
                b.fillRect(st.x - 1, st.y, 1, 1);
                b.fillRect(st.x + 1, st.y, 1, 1);
                b.fillRect(st.x, st.y - 1, 1, 1);
                b.fillRect(st.x, st.y + 1, 1, 1);
            }
        }

        /* ---- Солнце: крупный диск с горизонтальными вырезами ---- */
        const sunX = Math.round(s.bw * 0.5);
        const sunY = Math.round(s.horizon - s.bh * 0.035);
        const sunR = Math.max(10, Math.round(s.bh * 0.20));
        for (let dy = -sunR; dy <= sunR; dy++) {
            const y = sunY + dy;
            if (y > s.horizon) continue;
            const half = Math.sqrt(Math.max(0, sunR * sunR - dy * dy));
            if (half < 0.5) continue;
            // Вырезы: чем ниже, тем толще тёмная полоса (стиль synthwave)
            const bandPhase = (dy + sunR) % 7;
            const cutDepth = 1 + Math.round(Math.max(0, dy / sunR) * 3.2);
            if (dy > 0 && bandPhase < cutDepth) continue;

            // Вертикальный градиент солнца: жёлтое сверху, оранжевое снизу
            const p = SS.clamp((dy + sunR) / (sunR * 2), 0, 1);
            b.fillStyle = p < 0.32 ? RETRO_PALETTE[13] : p < 0.58 ? RETRO_PALETTE[12] : p < 0.82 ? RETRO_PALETTE[11] : RETRO_PALETTE[10];
            b.fillRect(Math.round(sunX - half), y, Math.max(1, Math.round(half * 2)), 1);
        }

        /* ---- Птица ---- */
        s.birdX -= dt * 8;
        if (s.birdX < -14) {
            s.birdX = s.bw + 10;
            s.birdY = s.horizon * (0.18 + s.random() * 0.30);
        }
        const flap = Math.sin(t * 7) > 0 ? 1 : 0;
        b.fillStyle = RETRO_PALETTE[1];
        const bx = Math.round(s.birdX);
        const by = Math.round(s.birdY + Math.sin(t * 1.4) * 2);
        b.fillRect(bx, by, 3, 1);
        b.fillRect(bx - 1, by - flap, 1, 1);
        b.fillRect(bx + 3, by - flap, 1, 1);

        /* ---- Горы ---- */
        this.fillRidge(b, s.farRidge, s.horizon, RETRO_PALETTE[4], RETRO_PALETTE[8]);
        this.fillRidge(b, s.nearRidge, s.horizon, RETRO_PALETTE[2], RETRO_PALETTE[6]);

        /* ---- Земля: грунт у горизонта светлее, к низу уходит в темноту ---- */
        const groundY = s.horizon;
        const groundBands = 6;
        for (let i = 0; i < groundBands; i++) {
            const y0 = groundY + Math.floor((i / groundBands) * (s.bh - groundY));
            const y1 = groundY + Math.floor(((i + 1) / groundBands) * (s.bh - groundY));
            // Светлая кромка у горизонта → тёмный передний план: читается глубина
            b.fillStyle = i === 0 ? RETRO_PALETTE[8]
                : i === 1 ? RETRO_PALETTE[5]
                : i === 2 ? RETRO_PALETTE[4]
                : i === 3 ? RETRO_PALETTE[3]
                : i === 4 ? RETRO_PALETTE[2]
                : RETRO_PALETTE[1];
            b.fillRect(0, y0, s.bw, Math.max(1, y1 - y0));
        }

        /* ---- Дорога: узкая лента от горизонта к низу кадра ---- */
        s.scroll += s.scrollSpeed * dt;
        const roadTop = groundY;
        const roadBot = s.bh;
        const roadSpan = roadBot - roadTop;

        // Тело дороги: трапеция, расширяющаяся книзу. Рисуем столбиками.
        for (let y = roadTop; y < roadBot; y++) {
            const p = (y - roadTop) / roadSpan;          // 0 у горизонта, 1 внизу
            const halfW = (0.008 + Math.pow(p, 2.1) * 0.30) * s.bw;
            b.fillStyle = RETRO_PALETTE[1];
            b.fillRect(Math.round(s.bw * 0.5 - halfW), y, Math.max(1, Math.round(halfW * 2)), 1);
            // Кромки дороги — светлее, очерчивают перспективу
            b.fillStyle = RETRO_PALETTE[9];
            b.fillRect(Math.round(s.bw * 0.5 - halfW), y, 1, 1);
            b.fillRect(Math.round(s.bw * 0.5 + halfW) - 1, y, 1, 1);
        }

        // Разметка по центру: штрихи уменьшаются к горизонту и бегут навстречу
        for (let i = 0; i < 14; i++) {
            // Фаза прокрутки: p уменьшается во времени → штрихи едут вниз
            const phase = (i / 14 + s.scroll * 0.055) % 1;
            const p = phase * phase;                      // сгущение к горизонту
            const y = roadTop + p * roadSpan;
            const len = Math.max(1, Math.round(1 + p * 7));
            const halfW = Math.max(0.6, (0.008 + Math.pow(p, 2.1) * 0.30) * s.bw * 0.055);
            b.fillStyle = p > 0.45 ? RETRO_PALETTE[12] : RETRO_PALETTE[11];
            b.fillRect(Math.round(s.bw * 0.5 - halfW), Math.round(y), Math.max(1, Math.round(halfW * 2)), len);
        }

        /* ---- Деревья: дальний ряд у горизонта + крупный передний план ---- */
        for (let i = 0; i < s.farTrees.length; i++) {
            const tr = s.farTrees[i];
            const tx = (((tr.x - s.scroll * 0.10) % (s.bw + 16)) + s.bw + 16) % (s.bw + 16) - 8;
            // Дальние сидят чуть ниже горизонта, почти на линии земли
            const baseY = groundY + 1 + (tr.h * 0.35);
            this.drawTree(b, Math.round(tx), Math.round(baseY), tr.type, Math.round(tr.h), RETRO_PALETTE[2], null);
        }

        // Крупные ели по краям: растут от нижней кромки, обрамляют кадр
        for (let i = 0; i < s.fgTrees.length; i++) {
            const tr = s.fgTrees[i];
            const hgt = Math.round(tr.h * s.bh);
            const baseY = s.bh + Math.round(hgt * 0.02);
            this.drawTree(b, Math.round(tr.x * s.bw), baseY, tr.type, hgt, RETRO_PALETTE[0], null);
        }

        /* ---- Крупная трава на самом переднем плане ---- */
        b.fillStyle = RETRO_PALETTE[0];
        for (let i = 0; i < 60; i++) {
            const fx = (((i * 71.1 - s.scroll * 2.4) % (s.bw + 20)) + s.bw + 20) % (s.bw + 20) - 10;
            const fy = s.bh - 1 - (i % 2);
            const fh = 2 + (i % 3);
            b.fillRect(Math.round(fx), fy - fh, 1, fh);
            b.fillRect(Math.round(fx) + 1, fy - fh + 1, 1, Math.max(1, fh - 1));
        }

        /* ---- Композит на экран без сглаживания ---- */
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(s.buf, 0, 0, s.bw, s.bh, 0, 0, w, h);

        /* ---- Свечение люминофора ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(12 * s.quality) + 'px)';
        ctx.globalAlpha = 0.30 + 0.05 * Math.sin(t * 0.5);
        ctx.drawImage(s.buf, 0, 0, s.bw, s.bh, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(3 * s.quality) + 'px)';
        ctx.globalAlpha = 0.16;
        ctx.drawImage(s.buf, 0, 0, s.bw, s.bh, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- CRT ---- */
        ctx.drawImage(s.crt, 0, 0, w, h);

        // Медленная волна яркости по трубке
        const sweep = ((t * 0.10) % 1.3 - 0.15) * h;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const band = ctx.createLinearGradient(0, sweep - h * 0.10, 0, sweep + h * 0.10);
        band.addColorStop(0, 'rgba(180,220,255,0)');
        band.addColorStop(0.5, 'rgba(170,210,255,0.032)');
        band.addColorStop(1, 'rgba(180,220,255,0)');
        ctx.fillStyle = band;
        ctx.fillRect(0, sweep - h * 0.10, w, h * 0.20);
        ctx.restore();
    },

    /** Заливает гряду гор и рисует светлую кромку — пиксельными столбиками. */
    fillRidge(b, ridge, horizon, fill, edge) {
        const step = 2;
        for (let i = 0; i < ridge.length; i++) {
            const x = i * step;
            const y = ridge[i];
            b.fillStyle = fill;
            b.fillRect(x, y, step, horizon - y + 1);
            b.fillStyle = edge;
            b.fillRect(x, y, step, 1);
        }
    },

    /** Дерево-силуэт заданной высоты: ёлка (0) или лиственное (1). */
    drawTree(b, x, baseY, type, hgt, dark, edge) {
        // dark — тело силуэта, edge — подсвеченная кромка (null — без кромки)
        if (type === 0) {
            // Ёлка: ярусы-треугольники, каждый шире предыдущего
            const tiers = hgt > 20 ? 5 : hgt > 10 ? 4 : 3;
            for (let i = 0; i < tiers; i++) {
                const p = i / tiers;
                const tierH = Math.max(1, Math.round(hgt / tiers));
                const wHalf = Math.max(1, Math.round(0.7 + p * (hgt * 0.22)));
                const yTop = baseY - hgt + Math.round(i * tierH * 0.86);
                // Треугольник яруса строка за строкой
                for (let r = 0; r < tierH; r++) {
                    const ww = Math.max(1, Math.round((wHalf * (r + 1)) / tierH));
                    b.fillStyle = dark;
                    b.fillRect(x - ww, yTop + r, ww * 2 + 1, 1);
                    if (edge) {
                        b.fillStyle = edge;
                        b.fillRect(x + ww, yTop + r, 1, 1);
                    }
                }
            }
            b.fillStyle = dark;
            b.fillRect(x, baseY - 1, 1, 2);
        } else {
            // Лиственное: ствол и округлая крона
            const trunkH = Math.max(1, Math.round(hgt * 0.30));
            b.fillStyle = dark;
            b.fillRect(x, baseY - trunkH, 1, trunkH);
            const crownR = Math.max(1, Math.round(hgt * 0.26));
            const cy = baseY - trunkH - crownR;
            for (let dy = -crownR; dy <= crownR; dy++) {
                const half = Math.round(Math.sqrt(Math.max(0, crownR * crownR - dy * dy)));
                b.fillStyle = dark;
                b.fillRect(x - half, cy + dy, half * 2 + 1, 1);
                if (edge) {
                    b.fillStyle = edge;
                    b.fillRect(x + half, cy + dy, 1, 1);
                }
            }
        }
    }
});
