/* Galaxy — спиральная галактика без Three.js.
 *
 * 14 000 звёзд в четырёх рукавах. Каждая хранится в 3D (x, y, z) и
 * проецируется перспективой. Галактика наклонена, медленно вращается,
 * камера чуть покачивается от курсора.
 *
 * Слои: фон с далёкими галактиками → звёздная пыль рукавов (половинное
 * разрешение, blur) → ядро с балджем → отдельные яркие звёзды → вуаль и виньетка.
 */
SS.start({
    title: 'Galaxy',

    init(s) {
        s.random = SS.rng(1969);
        s.noise = SS.makeNoise(4711);

        const arms = 4;
        const perArm = 8000;
        const total = arms * perArm;
        const R = 1.0;

        // Плоские массивы быстрее объектов
        s.px = new Float32Array(total);
        s.py = new Float32Array(total);
        s.pz = new Float32Array(total);
        s.pr = new Float32Array(total);      // радиус в галактике
        s.pang = new Float32Array(total);    // угол
        s.psize = new Float32Array(total);
        s.pcol = new Float32Array(total);    // 0..1 — цветовое смещение
        s.total = total;

        for (let a = 0; a < arms; a++) {
            const armAngle = (a / arms) * SS.TAU;
            for (let i = 0; i < perArm; i++) {
                const idx = a * perArm + i;
                // Распределение радиуса: плотнее к центру
                const t = Math.pow(s.random(), 0.62);
                const dist = t * R;
                // Логарифмическая спираль
                const spiral = armAngle + Math.log(1 + dist * 9) * 1.55;
                // Разброс: чем дальше, тем шире рукав
                const spread = (s.random() - 0.5) * 0.46 * (0.35 + t * 1.15);
                const angle = spiral + spread;

                s.pang[idx] = angle;
                s.pr[idx] = dist;
                s.px[idx] = Math.cos(angle) * dist + (s.random() - 0.5) * 0.05;
                s.py[idx] = Math.sin(angle) * dist + (s.random() - 0.5) * 0.05;
                // Толщина диска: тоньше на краях, толще у центра (балдж)
                s.pz[idx] = (s.random() - 0.5) * (0.05 + (1 - t) * 0.18);

                s.psize[idx] = 0.45 + Math.pow(s.random(), 3) * 1.8;
                // Цвет: ядро тёплое, рукава голубые
                s.pcol[idx] = dist;
            }
        }

        // Области ионизированного водорода — розовые пятна в рукавах
        s.hii = [];
        for (let i = 0; i < 26; i++) {
            const armIdx = Math.floor(s.random() * arms);
            const armAngle = (armIdx / arms) * SS.TAU;
            const dist = 0.22 + s.random() * 0.66;
            const spiral = armAngle + Math.log(1 + dist * 9) * 1.55;
            const angle = spiral + (s.random() - 0.5) * 0.22;
            s.hii.push({
                x: Math.cos(angle) * dist,
                y: Math.sin(angle) * dist,
                z: (s.random() - 0.5) * 0.04,
                r: 0.022 + s.random() * 0.045,
                a: 0.35 + s.random() * 0.4
            });
        }

        // Далёкие галактики фона
        s.far = [];
        for (let i = 0; i < 160; i++) {
            s.far.push({
                x: s.random(),
                y: s.random(),
                r: 0.4 + s.random() * 1.4,
                a: 0.12 + s.random() * 0.30,
                rot: s.random() * SS.TAU,
                elong: 0.35 + s.random() * 0.5
            });
        }

        // Offscreen-слой для звёздной пыли
        s.dust = document.createElement('canvas');
        s.dust.width = Math.max(2, Math.round(s.w / 2));
        s.dust.height = Math.max(2, Math.round(s.h / 2));
        s.dustCtx = s.dust.getContext('2d');

        s.mouseX = 0;
        s.mouseY = 0;
        s.viewX = 0;
        s.viewY = 0;
    },

    onPointerMove(p, s) {
        s.mouseX = p.nx * 2 - 1;
        s.mouseY = p.ny * 2 - 1;
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Плавное следование за курсором
        s.viewX += (s.mouseX - s.viewX) * Math.min(1, s.dt * 1.2);
        s.viewY += (s.mouseY - s.viewY) * Math.min(1, s.dt * 1.2);

        /* Фон */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#0a0d1e');
        bg.addColorStop(0.45, '#05070f');
        bg.addColorStop(1, '#010104');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawFar(s);

        /* Проекция */
        const scale = Math.min(w, h) * 0.42;
        const tiltX = -0.42 + s.viewY * 0.18;
        const rot = t * 0.055;

        const cosT = Math.cos(tiltX);
        const sinT = Math.sin(tiltX);
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);

        const cx = w * 0.5 + s.viewX * w * 0.05;
        const cy = h * 0.5 + s.viewY * h * 0.04;
        const focal = 2.2;

        // Пересчитываем экранные координаты один раз
        const sx = s.sx || (s.sx = new Float32Array(s.total));
        const sy = s.sy || (s.sy = new Float32Array(s.total));
        const sz = s.sz || (s.sz = new Float32Array(s.total));

        for (let i = 0; i < s.total; i++) {
            // Вращение вокруг оси Z галактики
            const x0 = s.px[i];
            const y0 = s.py[i];
            const x1 = x0 * cosR - y0 * sinR;
            const y1 = x0 * sinR + y0 * cosR;
            const z1 = s.pz[i];

            // Наклон камеры
            const y2 = y1 * cosT - z1 * sinT;
            const z2 = y1 * sinT + z1 * cosT;

            const depth = z2 + focal;
            if (depth <= 0.1) {
                sx[i] = -99999;
                continue;
            }
            const k = (scale * focal) / depth;
            sx[i] = cx + x1 * k;
            sy[i] = cy + y2 * k;
            sz[i] = depth;
        }

        /* Звёздная пыль: рисуем в половинный слой (для свечения) */
        const dctx = s.dustCtx;
        const dw = s.dust.width;
        const dh = s.dust.height;
        dctx.clearRect(0, 0, dw, dh);
        dctx.globalCompositeOperation = 'lighter';

        const halfScaleX = dw / w;
        const halfScaleY = dh / h;

        for (let i = 0; i < s.total; i++) {
            if (sx[i] < -9999) continue;
            const px = sx[i] * halfScaleX;
            const py = sy[i] * halfScaleY;
            if (px < -10 || px > dw + 10 || py < -10 || py > dh + 10) continue;

            const dist = s.pcol[i];
            const brightness = 1 - Math.min(1, dist) * 0.6;
            const a = 0.10 + brightness * 0.30;

            // Цвет: ядро тёпло-жёлтое, рукава голубовато-белые
            let hue;
            let sat;
            if (dist < 0.18) {
                hue = 45;
                sat = 72;
            } else if (dist < 0.5) {
                hue = 205;
                sat = 22;
            } else {
                hue = 222;
                sat = 62;
            }
            dctx.fillStyle = SS.hsl(hue, sat, 80, a.toFixed(3));
            const r = Math.max(0.9, s.psize[i] * 0.75);
            dctx.fillRect(px, py, r, r);
        }

        dctx.globalCompositeOperation = 'source-over';

        /* Композит пыли: мягкое свечение поверх */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(2.5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.60;
        ctx.drawImage(s.dust, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* Пылевые полосы: тёмные прожилки поверх диска — признак настоящей галактики */
        this.drawDustLanes(s, cx, cy, scale, cosT, sinT, cosR, sinR, focal);

        /* Отдельные звёзды на полном разрешении — резкость */
        for (let i = 0; i < s.total; i++) {
            if (sx[i] < -9999) continue;
            const px = sx[i];
            const py = sy[i];
            if (px < -4 || px > w + 4 || py < -4 || py > h + 4) continue;

            const dist = s.pcol[i];
            const brightness = 1 - Math.min(1, dist) * 0.55;
            const a = 0.22 + brightness * 0.5;

            let hue;
            let sat;
            if (dist < 0.18) {
                hue = 45;
                sat = 62;
            } else if (dist < 0.5) {
                hue = 205;
                sat = 16;
            } else {
                hue = 222;
                sat = 55;
            }
            ctx.fillStyle = SS.hsl(hue, sat, 86, a.toFixed(3));
            const r = s.psize[i] * 0.38;
            ctx.fillRect(px, py, r, r);
        }

        /* Ядро */
        this.drawCore(s, cx, cy, scale);

        /* Облака HII — розовые, в той же проекции */
        this.drawHII(s, cx, cy, scale, cosT, sinT, cosR, sinR, focal);

        /* Яркие звёзды поверх */
        for (let i = 0; i < s.total; i++) {
            if (sx[i] < -9999) continue;
            if (s.psize[i] < 2.3) continue;
            const px = sx[i];
            const py = sy[i];
            if (px < -20 || px > w + 20 || py < -20 || py > h + 20) continue;
            const dist = s.pcol[i];
            const warm = dist < 0.25;
            const a = 0.55 + 0.45 * Math.sin(t * 1.4 + i * 0.7);
            ctx.fillStyle = warm
                ? 'rgba(255,240,205,' + a.toFixed(3) + ')'
                : 'rgba(215,235,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(px, py, s.psize[i] * 0.55, 0, SS.TAU);
            ctx.fill();
        }

        /* Ближние звёзды — крупные, изредка */
        this.drawNearStars(s, t);

        /* Вуаль и виньетка */
        SS.vignette(ctx, w, h, 0.9);
    },

    drawFar(s) {
        const { ctx, w, h } = s;
        for (let i = 0; i < s.far.length; i++) {
            const f = s.far[i];
            ctx.save();
            ctx.translate(f.x * w, f.y * h);
            ctx.rotate(f.rot);
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = 'rgba(180,205,255,' + f.a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(0, 0, f.r * 2.2, f.r * f.elong, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
    },

    /** Тёмные пылевые прожилки, идущие вдоль рукавов ближе к ядру. */
    drawDustLanes(s, cx, cy, scale, cosT, sinT, cosR, sinR, focal) {
        const { ctx, t } = s;
        if (!s.lanes) {
            s.lanes = [];
            for (let i = 0; i < 42; i++) {
                const armIdx = i % 4;
                const armAngle = (armIdx / 4) * SS.TAU;
                const dist = 0.14 + s.random() * 0.62;
                const spiral = armAngle + Math.log(1 + dist * 9) * 1.55;
                s.lanes.push({
                    ang: spiral + (s.random() - 0.5) * 0.06,
                    dist: dist,
                    len: 0.10 + s.random() * 0.18,
                    width: 0.006 + s.random() * 0.012,
                    a: 0.35 + s.random() * 0.4
                });
            }
        }

        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        for (let i = 0; i < s.lanes.length; i++) {
            const L = s.lanes[i];
            // Строим отрезок вдоль спирали: несколько точек
            for (let k = 0; k < 5; k++) {
                const p = k / 4;
                const dist = L.dist + p * L.len;
                const spiral = L.ang + Math.log(1 + dist * 9) * 0.4;
                const x0 = Math.cos(spiral) * dist;
                const y0 = Math.sin(spiral) * dist;
                const z0 = (p - 0.5) * 0.012;

                const x1 = x0 * cosR - y0 * sinR;
                const y1 = x0 * sinR + y0 * cosR;
                const y2 = y1 * cosT - z0 * sinT;
                const z2 = y1 * sinT + z0 * cosT;
                const depth = z2 + focal;
                if (depth <= 0.1) continue;
                const kk = (scale * focal) / depth;
                const px = cx + x1 * kk;
                const py = cy + y2 * kk;
                const r = L.width * kk;

                const grad = ctx.createRadialGradient(px, py, 0, px, py, r * 2);
                const a = L.a * (0.55 + 0.45 * Math.sin(t * 0.4 + i));
                grad.addColorStop(0, 'rgba(12,8,16,' + (a * 0.75).toFixed(3) + ')');
                grad.addColorStop(1, 'rgba(12,8,16,0)');
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(px, py, r * 2, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /** Розовые облака ионизированного водорода — оживляют рукава. */
    drawHII(s, cx, cy, scale, cosT, sinT, cosR, sinR, focal) {
        const { ctx, t } = s;
        const breath = 0.85 + 0.15 * Math.sin(t * 0.24);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.hii.length; i++) {
            const c = s.hii[i];
            // Вращение
            const x1 = c.x * cosR - c.y * sinR;
            const y1 = c.x * sinR + c.y * cosR;
            const z1 = c.z;
            // Наклон
            const y2 = y1 * cosT - z1 * sinT;
            const z2 = y1 * sinT + z1 * cosT;
            const depth = z2 + focal;
            if (depth <= 0.1) continue;

            const k = (scale * focal) / depth;
            const px = cx + x1 * k;
            const py = cy + y2 * k;
            const r = c.r * k;

            SS.glow(ctx, px, py, r * 1.6, 'rgba(255,110,170,0.85)', c.a * 0.55 * breath);
            SS.glow(ctx, px, py, r * 0.7, 'rgba(255,190,220,0.9)', c.a * 0.5 * breath);
        }
        ctx.restore();
    },

    drawCore(s, cx, cy, scale) {
        const { ctx, t } = s;
        const breath = 0.9 + 0.1 * Math.sin(t * 0.3);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        // Широкое гало
        SS.glow(ctx, cx, cy, scale * 0.55 * breath, 'rgba(255,205,130,0.85)', 0.30);
        // Яркое ядро
        SS.glow(ctx, cx, cy, scale * 0.16 * breath, 'rgba(255,246,220,1)', 0.75);
        // Точечный блик
        SS.glow(ctx, cx, cy, scale * 0.045, 'rgba(255,255,255,1)', 0.95);
        ctx.restore();
    },

    drawNearStars(s, t) {
        const { ctx, w, h } = s;
        const random = s.random;
        const count = 40;
        if (!s.near) {
            s.near = [];
            for (let i = 0; i < count; i++) {
                s.near.push({
                    x: random(),
                    y: random(),
                    r: 0.8 + random() * 1.8,
                    phase: random() * SS.TAU,
                    speed: 0.3 + random() * 1.1
                });
            }
        }
        for (let i = 0; i < count; i++) {
            const st = s.near[i];
            const a = 0.35 + 0.5 * Math.sin(t * st.speed + st.phase);
            ctx.fillStyle = 'rgba(225,238,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x * w, st.y * h, st.r, 0, SS.TAU);
            ctx.fill();
        }
    }
});
