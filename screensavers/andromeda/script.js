/* Andromeda — пролёт мимо спиральной галактики.
 *
 * Галактика наклонена и медленно вращается, камера облетает её по дуге.
 * Звёзды хранятся в 3D (x, y, z) и проецируются перспективой, поэтому
 * при облёте рукава естественно перекрывают друг друга и дают параллакс.
 *
 * Слои: далёкие фоновые галактики → звёздная пыль рукавов (offscreen,
 * blur) → розовые облака HII → ядро с балджем → отдельные яркие звёзды →
 * пылевые прожилки → виньетка.
 */
SS.start({
    title: 'Andromeda',

    init(s) {
        s.random = SS.rng(20240611);

        const arms = 3;
        const perArm = 7500;
        /* Межрукавный диск: звёзды, размазанные по всему диску между
         * рукавами. Без него галактика — это три светящихся жгута в
         * пустоте. Настоящий диск заполнен старыми звёздами, и именно
         * он держит форму и даёт краю мягкое затухание. */
        const disc = 9000;
        const total = arms * perArm + disc;
        const R = 1.0;

        s.px = new Float32Array(total);
        s.py = new Float32Array(total);
        s.pz = new Float32Array(total);
        s.dist = new Float32Array(total);
        s.size = new Float32Array(total);
        s.kind = new Uint8Array(total);   // 0 — рукав, 1 — диск
        s.total = total;

        for (let a = 0; a < arms; a++) {
            const armAngle = (a / arms) * SS.TAU;
            for (let i = 0; i < perArm; i++) {
                const idx = a * perArm + i;
                // Плотнее к центру: t^0.6 тянет точки внутрь
                const t = Math.pow(s.random(), 0.62);
                const d = t * R;
                // Логарифмическая спираль — классическая форма рукава
                const spiral = armAngle + Math.log(1 + d * 10) * 1.42;
                // Чем дальше от центра, тем шире разброс точек
                const spread = (s.random() - 0.5) * 0.46 * (0.35 + t * 1.0);
                const ang = spiral + spread;

                s.px[idx] = Math.cos(ang) * d;
                s.py[idx] = Math.sin(ang) * d;
                // Толщина диска: у центра балдж толще, на краях плоско
                s.pz[idx] = (s.random() - 0.5) * (0.045 + (1 - t) * 0.16);
                s.dist[idx] = d;
                s.size[idx] = 0.5 + Math.pow(s.random(), 3) * 1.7;
                s.kind[idx] = 0;
            }
        }

        /* Диск: экспоненциальный профиль по радиусу, изотропно по углу.
         *
         * Равномерная выборка по площади даёт резкую границу: точек у
         * края столько же, сколько внутри, и видно кольцо-обрыв.
         * Поэтому берём точку равномерно по площади и принимаем её с
         * вероятностью exp(-d/h): плотность плавно гаснет, у границы
         * почти нулевая, обрыва не видно. */
        const hold = 0.34;
        for (let i = 0; i < disc; i++) {
            const idx = arms * perArm + i;

            let dn = 0;
            for (let attempt = 0; attempt < 24; attempt++) {
                const d = Math.sqrt(s.random()) * 1.04;
                if (s.random() < Math.exp(-d / hold)) {
                    dn = d;
                    break;
                }
            }

            const ang = s.random() * SS.TAU;
            s.px[idx] = Math.cos(ang) * dn;
            s.py[idx] = Math.sin(ang) * dn;
            s.pz[idx] = (s.random() - 0.5) * (0.05 + (1 - Math.min(1, dn)) * 0.20);
            s.dist[idx] = dn;
            s.size[idx] = 0.4 + Math.pow(s.random(), 3) * 1.1;
            s.kind[idx] = 1;
        }

        /* Облака ионизированного водорода — розовые пятна вдоль рукавов */
        s.hii = [];
        for (let i = 0; i < 30; i++) {
            const arm = Math.floor(s.random() * arms);
            const armAngle = (arm / arms) * SS.TAU;
            const d = 0.2 + s.random() * 0.68;
            const spiral = armAngle + Math.log(1 + d * 10) * 1.42;
            const ang = spiral + (s.random() - 0.5) * 0.14;
            s.hii.push({
                x: Math.cos(ang) * d,
                y: Math.sin(ang) * d,
                z: (s.random() - 0.5) * 0.03,
                r: 0.022 + s.random() * 0.05,
                a: 0.3 + s.random() * 0.4
            });
        }

        /* Далёкие галактики фона */
        s.far = [];
        for (let i = 0; i < 130; i++) {
            s.far.push({
                x: s.random(),
                y: s.random(),
                r: 0.5 + s.random() * 1.6,
                a: 0.10 + s.random() * 0.26,
                rot: s.random() * SS.TAU,
                elong: 0.3 + s.random() * 0.6
            });
        }

        /* Пылевые прожилки — тёмные полосы вдоль рукавов */
        s.lanes = [];
        for (let i = 0; i < 46; i++) {
            const arm = i % arms;
            const armAngle = (arm / arms) * SS.TAU;
            const d = 0.13 + s.random() * 0.6;
            s.lanes.push({
                ang: armAngle + Math.log(1 + d * 10) * 1.42 + (s.random() - 0.5) * 0.07,
                dist: d,
                len: 0.1 + s.random() * 0.17,
                width: 0.006 + s.random() * 0.013,
                a: 0.3 + s.random() * 0.4
            });
        }

        /* Слой пыли половинного разрешения — для мягкого свечения */
        s.dust = document.createElement('canvas');
        s.dust.width = Math.max(2, Math.round(s.w / 2));
        s.dust.height = Math.max(2, Math.round(s.h / 2));
        s.dustCtx = s.dust.getContext('2d');

        s.sx = new Float32Array(total);
        s.sy = new Float32Array(total);
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* Фон: глубокий сине-чёрный с холодным свечением справа */
        const bg = ctx.createRadialGradient(w * 0.62, h * 0.44, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#0a0e1e');
        bg.addColorStop(0.45, '#05070f');
        bg.addColorStop(1, '#010103');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawFar(s);

        /* Облёт камеры: угол растёт, наклон покачивается — сцена «дышит» */
        const orbit = t * 0.05 + 0.4;
        const tiltX = -0.52 + Math.sin(t * 0.11) * 0.14;
        const scale = Math.min(w, h) * 0.33;
        const cx = w * 0.5 + Math.sin(t * 0.07) * w * 0.03;
        const cy = h * 0.5 + Math.cos(t * 0.09) * h * 0.025;

        const cosO = Math.cos(orbit);
        const sinO = Math.sin(orbit);
        const cosT = Math.cos(tiltX);
        const sinT = Math.sin(tiltX);
        const focal = 2.4;

        /* Проекция всех звёзд — один проход */
        for (let i = 0; i < s.total; i++) {
            const x0 = s.px[i];
            const y0 = s.py[i];
            // Поворот галактики в её плоскости
            const x1 = x0 * cosO - y0 * sinO;
            const y1 = x0 * sinO + y0 * cosO;
            // Наклон камеры
            const y2 = y1 * cosT - s.pz[i] * sinT;
            const z2 = y1 * sinT + s.pz[i] * cosT;

            const depth = z2 + focal;
            if (depth <= 0.15) {
                s.sx[i] = -1e5;
                continue;
            }
            const k = (scale * focal) / depth;
            s.sx[i] = cx + x1 * k;
            s.sy[i] = cy + y2 * k;
        }

        this.drawDust(s);
        this.drawHII(s, cx, cy, scale, cosO, sinO, cosT, sinT, focal);
        this.drawLanes(s, cx, cy, scale, cosO, sinO, cosT, sinT, focal);
        this.drawCore(s, cx, cy, scale, t);
        this.drawBright(s, t);

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Далёкие галактики: маленькие размытые эллипсы. */
    drawFar(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.far.length; i++) {
            const f = s.far[i];
            ctx.save();
            ctx.translate(f.x * w, f.y * h);
            ctx.rotate(f.rot);
            ctx.fillStyle = 'rgba(178,200,255,' + f.a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(0, 0, f.r * 2.0, f.r * f.elong, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();
    },

    /** Звёздная пыль: рисуем в половинный слой и растягиваем с blur. */
    drawDust(s) {
        const dctx = s.dustCtx;
        const dw = s.dust.width;
        const dh = s.dust.height;
        const kx = dw / s.w;
        const ky = dh / s.h;

        dctx.clearRect(0, 0, dw, dh);
        dctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.total; i++) {
            if (s.sx[i] < -9999) continue;
            const px = s.sx[i] * kx;
            const py = s.sy[i] * ky;
            if (px < -8 || px > dw + 8 || py < -8 || py > dh + 8) continue;

            const d = s.dist[i];
            // Ядро тёплое, рукава холодные — так галактика читается объёмной
            let hue, sat;
            if (d < 0.16) {
                hue = 42;
                sat = 70;
            } else if (s.kind[i] === 1) {
                /* Межрукавный диск — старые звёзды: тёплый жёлтый,
                 * заметно тусклее рукавов */
                hue = 38;
                sat = 30;
            } else if (d < 0.45) {
                hue = 205;
                sat = 20;
            } else {
                hue = 224;
                sat = 60;
            }
            let a = 0.10 + (1 - Math.min(1, d) * 0.5) * 0.24;
            if (s.kind[i] === 1) a *= 0.34;
            dctx.fillStyle = SS.hsl(hue, sat, 80, a.toFixed(3));
            const r = Math.max(0.9, s.size[i] * 0.8);
            dctx.fillRect(px, py, r, r);
        }

        dctx.globalCompositeOperation = 'source-over';

        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Два прохода вместо одного. Первый — широкий и мягкий: он
         * заполняет разрывы между квадратиками пыли и делает рукав
         * сплошным. Второй — узкий: возвращает структуру, иначе
         * рукав превращается в ровное светящееся поле.
         *
         * Без широкого прохода половинный слой при растяжении даёт
         * блочные рваные края — видно отдельные квадраты. */
        const wide = Math.max(2, Math.round(7 * s.quality));
        ctx.filter = 'blur(' + wide + 'px)';
        ctx.globalAlpha = 0.40;
        ctx.drawImage(s.dust, 0, 0, w, h);

        ctx.filter = 'blur(' + Math.round(2 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(s.dust, 0, 0, w, h);

        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Розовые облака водорода — там, где в галактике рождаются звёзды. */
    drawHII(s, cx, cy, scale, cosO, sinO, cosT, sinT, focal) {
        const { ctx, t } = s;
        const breath = 0.85 + 0.15 * Math.sin(t * 0.26);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.hii.length; i++) {
            const c = s.hii[i];
            const x0 = c.x * cosO - c.y * sinO;
            const y0 = c.x * sinO + c.y * cosO;
            const y1 = y0 * cosT - c.z * sinT;
            const z1 = y0 * sinT + c.z * cosT;
            const depth = z1 + focal;
            if (depth <= 0.15) continue;

            const k = (scale * focal) / depth;
            const px = cx + x0 * k;
            const py = cy + y1 * k;
            const r = c.r * k;
            // Работает и «изнутри» рукава, и снаружи — цвет один
            SS.glow(ctx, px, py, r * 1.7, 'rgba(255,120,175,0.9)', c.a * 0.4 * breath);
            SS.glow(ctx, px, py, r * 0.8, 'rgba(255,200,225,0.95)', c.a * 0.35 * breath);
        }
        ctx.restore();
    },

    /** Тёмные пылевые прожилки: гасят звёзды, создавая рельеф диска. */
    drawLanes(s, cx, cy, scale, cosO, sinO, cosT, sinT, focal) {
        const { ctx, t } = s;
        ctx.save();
        for (let i = 0; i < s.lanes.length; i++) {
            const L = s.lanes[i];
            for (let k = 0; k < 5; k++) {
                const p = k / 4;
                const d = L.dist + p * L.len;
                const spiral = L.ang + Math.log(1 + d * 10) * 0.42;
                const x0 = Math.cos(spiral) * d;
                const y0 = Math.sin(spiral) * d;
                const z0 = (p - 0.5) * 0.01;

                const x1 = x0 * cosO - y0 * sinO;
                const y1 = x0 * sinO + y0 * cosO;
                const y2 = y1 * cosT - z0 * sinT;
                const z2 = y1 * sinT + z0 * cosT;
                const depth = z2 + focal;
                if (depth <= 0.15) continue;

                const kk = (scale * focal) / depth;
                const px = cx + x1 * kk;
                const py = cy + y2 * kk;
                const r = L.width * kk * 2.2;
                const a = L.a * (0.6 + 0.4 * Math.sin(t * 0.4 + i));

                const grad = ctx.createRadialGradient(px, py, 0, px, py, r);
                grad.addColorStop(0, 'rgba(10,7,14,' + (a * 0.8).toFixed(3) + ')');
                grad.addColorStop(1, 'rgba(10,7,14,0)');
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(px, py, r, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /** Ядро: балдж тёплого света, поверх — точечный блик. */
    drawCore(s, cx, cy, scale, t) {
        const { ctx } = s;
        const breath = 0.9 + 0.1 * Math.sin(t * 0.32);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, scale * 0.5 * breath, 'rgba(255,212,150,0.9)', 0.28);
        SS.glow(ctx, cx, cy, scale * 0.14 * breath, 'rgba(255,248,228,1)', 0.72);
        SS.glow(ctx, cx, cy, scale * 0.035, 'rgba(255,255,255,1)', 0.95);
        ctx.restore();
    },

    /** Крупные яркие звёзды поверх пыли — резкость на полном разрешении. */
    drawBright(s, t) {
        const { ctx, w, h } = s;
        for (let i = 0; i < s.total; i++) {
            if (s.sx[i] < -9999) continue;
            if (s.size[i] < 1.85) continue;
            const px = s.sx[i];
            const py = s.sy[i];
            if (px < -4 || px > w + 4 || py < -4 || py > h + 4) continue;

            const warm = s.dist[i] < 0.22;
            const a = 0.34 + 0.4 * Math.sin(t * 1.2 + i * 0.7);
            ctx.fillStyle = warm
                ? 'rgba(255,242,212,' + a.toFixed(3) + ')'
                : 'rgba(216,234,255,' + a.toFixed(3) + ')';
            const r = s.size[i] * 0.36;
            ctx.fillRect(px, py, r, r);
        }
    }
});
