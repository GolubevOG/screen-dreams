/* Meteor — метеорный поток над ночным лесом.
 *
 * Небо держится на трёх опорах. Первое — Млечный Путь: полоса плотного
 * звёздного тумана по диагонали. Второе — слои звёзд разной яркости:
 * тысячи слабых точек, сотни средних, десяток ярких с перекрестьем.
 * Третье — сами метеоры: они не «летят точка с хвостом», а вспыхивают
 * при входе в атмосферу, ярче всего в середине пути, и гаснут.
 *
 * Метеор живёт по параметру prog 0..1: голова движется по прямой с
 * ускорением, хвост — затухающий след из прошлых позиций. Яркость
 * считается по кривой вспышки, поэтому метеор не просто «едет», а
 * именно сгорает.
 *
 * Слои: градиент неба → Млечный Путь → звёзды → метеоры → силуэт леса →
 * виньетка.
 */
SS.start({
    title: 'Meteor',

    init(s) {
        s.random = SS.rng(20320);
        s.noise = SS.makeNoise(451);

        s.stars = [];
        s.brightStars = [];
        s.meteors = [];
        s.spawnTimer = 0.4;

        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.stars.length) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Млечный Путь: полоса по диагонали. Плотность звёзд резко
         * возрастает у её центральной линии. */
        s.milky = {
            ax: -w * 0.15, ay: h * 0.92,
            bx: w * 1.15, by: h * 0.06,
            width: Math.min(w, h) * 0.30
        };

        /* Слабые звёзды: много, они дают фактуру неба */
        s.stars = [];
        const faintCount = Math.round((w * h) / 2200);
        for (let i = 0; i < faintCount; i++) {
            const x = r() * w;
            const y = r() * h * 0.96;
            /* Насколько точка близка к оси Млечного Пути (0..1) */
            const d = this.milkyDist(s, x, y);
            const inBand = Math.exp(-d * d * 3.2);
            /* В полосе звёзд больше, вне её — реже */
            if (r() > 0.24 + inBand * 0.76) continue;
            s.stars.push({
                x: x,
                y: y,
                r: 0.4 + r() * 0.8,
                base: 0.18 + r() * 0.45 + inBand * 0.22,
                phase: r() * SS.TAU,
                speed: 0.25 + r() * 1.1,
                hue: 205 + r() * 40
            });
        }

        /* Яркие звёзды: их немного, каждая с перекрестьем */
        s.brightStars = [];
        for (let i = 0; i < 26; i++) {
            const x = r() * w;
            const y = r() * h * 0.92;
            s.brightStars.push({
                x: x,
                y: y,
                r: 0.9 + r() * 1.5,
                base: 0.55 + r() * 0.4,
                phase: r() * SS.TAU,
                speed: 0.4 + r() * 0.9,
                hue: 200 + r() * 45
            });
        }

        /* Лес: два ряда елей. Дальний — мелкий и светлее, ближний —
         * крупный и чёрный. Два ряда дают глубину. */
        s.trees = [];
        const rows = [
            { yOff: 0.030, scale: 0.55, seed: 0.60 },
            { yOff: 0.0, scale: 1.0, seed: 0.35 }
        ];
        for (let ri = 0; ri < rows.length; ri++) {
            const row = rows[ri];
            let x = -w * 0.03;
            while (x < w * 1.03) {
                const baseH = h * (ri === 0 ? 0.085 : 0.15);
                const treeH = baseH * (0.72 + r() * 0.62);
                s.trees.push({
                    x: x,
                    h: treeH,
                    w: treeH * (0.30 + r() * 0.20),
                    tiers: 3 + Math.floor(r() * 2),
                    lean: (r() - 0.5) * 0.09,
                    row: ri,
                    yOff: h * row.yOff
                });
                x += treeH * (ri === 0 ? 0.26 + r() * 0.20 : 0.20 + r() * 0.22);
            }
        }

        /* Кэш неба: Млечный Путь рисуем один раз в offscreen и только
         * переносим. Раньше полоса собиралась из линий за кадр и её края
         * резались в прямоугольник. */
        s.skyLayer = null;
        this.buildSky(s);
    },

    /** Мягкая полоса Млечного Пути: пятна в низком разрешении + растяжка. */
    buildSky(s) {
        const { w, h } = s;
        const m = s.milky;

        /* Рисуем в уменьшенном масштабе, затем растягиваем на полный.
         * Двумерная интерполяция при растяжении размывает градиенты и
         * убирает сетку ступенек, которая появлялась при наложении
         * сотен полупрозрачных пятен в полном разрешении. */
        const small = document.createElement('canvas');
        small.width = Math.max(2, Math.round(w * 0.34));
        small.height = Math.max(2, Math.round(h * 0.34));
        const g = small.getContext('2d');
        const sc = small.width / w;
        g.scale(sc, sc);

        const cv = document.createElement('canvas');
        cv.width = Math.max(2, Math.round(w));
        cv.height = Math.max(2, Math.round(h));
        const out = cv.getContext('2d');

        const r = s.random;
        const dx = m.bx - m.ax;
        const dy = m.by - m.ay;
        const ang = Math.atan2(dy, dx);

        g.save();
        g.globalCompositeOperation = 'lighter';

        /* Пятна вдоль оси: каждое — мягкий эллипс, растянутый вдоль
         * полосы. Сумма сотни пятен даёт клочковатую, неровную полосу
         * без видимых границ. */
        const blobs = 240;
        for (let i = 0; i < blobs; i++) {
            const tt = r();
            const cx = m.ax + dx * tt + (r() - 0.5) * m.width * 0.9;
            const cy = m.ay + dy * tt + (r() - 0.5) * m.width * 0.9;

            /* Ближе к оси — плотнее */
            const dist = this.milkyDist(s, cx, cy);
            const wgt = Math.exp(-dist * dist * 2.6);

            const radius = m.width * (0.22 + r() * 0.45);
            const a = (0.012 + r() * 0.020) * (0.25 + wgt);

            const grad = g.createRadialGradient(cx, cy, 0, cx, cy, radius);
            grad.addColorStop(0, 'rgba(150,180,235,' + a.toFixed(4) + ')');
            grad.addColorStop(0.45, 'rgba(120,150,215,' + (a * 0.55).toFixed(4) + ')');
            grad.addColorStop(1, 'rgba(90,120,190,0)');
            g.fillStyle = grad;
            g.beginPath();
            g.ellipse(cx, cy, radius * 1.6, radius * 0.8, ang, 0, SS.TAU);
            g.fill();
        }

        /* Тёмные пылевые прожилки — короткие штрихи с растушёвкой.
         * Толстые чёрные палки выглядели как доски, поэтому здесь
         * мягкие вытянутые пятна с малой альфой. */
        g.globalCompositeOperation = 'source-over';
        for (let i = 0; i < 90; i++) {
            const tt = r();
            const perp = ang + Math.PI * 0.5;
            const off = (r() - 0.5) * m.width * 1.1;
            const cx = m.ax + dx * tt + Math.cos(perp) * off;
            const cy = m.ay + dy * tt + Math.sin(perp) * off;
            const rad = m.width * (0.05 + r() * 0.12);
            const a = 0.05 + r() * 0.10;

            const grad = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
            grad.addColorStop(0, 'rgba(4,7,15,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(4,7,15,0)');
            g.fillStyle = grad;
            g.beginPath();
            g.ellipse(cx, cy, rad * 2.4, rad * 0.5, ang, 0, SS.TAU);
            g.fill();
        }

        g.restore();

        /* Растягиваем в два приёма с размытием: первый проход гасит
         * блочность от низкого разрешения, второй — остаточные ступеньки
         * квантования. Один filter на кадр — не в горячем цикле. */
        const mid = document.createElement('canvas');
        mid.width = Math.max(2, Math.round(w * 0.7));
        mid.height = Math.max(2, Math.round(h * 0.7));
        const mg = mid.getContext('2d');
        mg.imageSmoothingEnabled = true;
        mg.imageSmoothingQuality = 'high';
        mg.filter = 'blur(' + Math.max(1, Math.round(w * 0.004)) + 'px)';
        mg.drawImage(small, 0, 0, mid.width, mid.height);

        out.imageSmoothingEnabled = true;
        out.imageSmoothingQuality = 'high';
        out.filter = 'blur(' + Math.max(1, Math.round(w * 0.003)) + 'px)';
        out.drawImage(mid, 0, 0, w, h);
        out.filter = 'none';

        /* Зерно поверх: canvas в 8 битах, и без шума на плавных
         * градиентах видны полосы. Шум на два-три уровня их рвёт. */
        const img = out.getImageData(0, 0, cv.width, cv.height);
        const data = img.data;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] === 0) continue;
            const n = (r() - 0.5) * 7;
            data[i] = Math.max(0, Math.min(255, data[i] + n));
            data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n));
            data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n));
        }
        out.putImageData(img, 0, 0);

        s.skyLayer = cv;
    },

    /** Нормированное расстояние от точки до оси полосы Млечного Пути. */
    milkyDist(s, x, y) {
        const m = s.milky;
        const dx = m.bx - m.ax;
        const dy = m.by - m.ay;
        const len2 = dx * dx + dy * dy;
        const t = SS.clamp(((x - m.ax) * dx + (y - m.ay) * dy) / len2, 0, 1);
        const px = m.ax + dx * t;
        const py = m.ay + dy * t;
        return Math.hypot(x - px, y - py) / m.width;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Небо --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#050914');
        sky.addColorStop(0.45, '#07101f');
        sky.addColorStop(0.78, '#0b1526');
        sky.addColorStop(1, '#04070d');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* --- Млечный Путь: свечение вдоль полосы --- */
        this.drawMilkyWay(s, t);

        /* --- Звёзды --- */
        this.drawStars(s, t);

        /* --- Метеоры --- */
        this.updateMeteors(s, dt);
        this.drawMeteors(s);

        /* --- Лес --- */
        this.drawForest(s);

        SS.vignette(ctx, w, h, 0.82);
    },

    drawMilkyWay(s, t) {
        const { ctx, w, h } = s;

        if (!s.skyLayer) return;

        /* Слой уже нарисован: только переносим с лёгким дыханием яркости */
        const breathe = 0.92 + 0.08 * Math.sin(t * 0.13);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = breathe;
        ctx.drawImage(s.skyLayer, 0, 0, w, h);
        ctx.restore();
    },

    drawStars(s, t) {
        const { ctx } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Слабые */
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.75 + 0.25 * Math.sin(t * st.speed + st.phase);
            const a = st.base * tw;
            if (a < 0.03) continue;
            ctx.fillStyle = SS.hsl(st.hue, 30, 92, a);
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }

        /* Яркие: точка, ореол, перекрестье */
        for (let i = 0; i < s.brightStars.length; i++) {
            const st = s.brightStars[i];
            const tw = 0.7 + 0.3 * Math.sin(t * st.speed + st.phase);
            const a = st.base * tw;

            SS.glow(ctx, st.x, st.y, st.r * 9, SS.hsl(st.hue, 45, 85, 0.9), a * 0.35);
            ctx.fillStyle = SS.hsl(st.hue, 30, 97, a);
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();

            /* Перекрестье — только у самых ярких моментов */
            if (a > 0.7) {
                const len = st.r * 5.5 * (a - 0.7) / 0.3;
                ctx.strokeStyle = SS.hsl(st.hue, 40, 92, a * 0.35);
                ctx.lineWidth = 0.8;
                ctx.beginPath();
                ctx.moveTo(st.x - len, st.y);
                ctx.lineTo(st.x + len, st.y);
                ctx.moveTo(st.x, st.y - len);
                ctx.lineTo(st.x, st.y + len);
                ctx.stroke();
            }
        }

        ctx.restore();
    },

    spawn(s) {
        const { w, h } = s;
        const r = s.random;

        /* Метеоры влетают сверху-слева и сверху-справа, летят вниз.
         * Угол в пределах 55°..80° от горизонтали — круто, как настоящие. */
        const fromLeft = r() < 0.55;
        const ang = (fromLeft ? 1 : Math.PI - 1) + (r() - 0.5) * 0.55;
        const speed = Math.min(w, h) * (0.55 + r() * 0.55);

        s.meteors.push({
            x: fromLeft ? r() * w * 0.65 - w * 0.1 : w * 0.35 + r() * w * 0.75,
            y: -h * 0.08,
            vx: Math.cos(ang) * speed,
            vy: Math.sin(ang) * speed,
            /* Яркость: у больших метеоров длинный хвост */
            mag: 0.35 + Math.pow(r(), 2.2) * 1.9,
            hue: r() < 0.6 ? 32 : 200,
            prog: 0,
            /* Доживает до низа кадра, но гаснет раньше */
            life: 0.55 + r() * 0.4,
            trail: []
        });
    },

    updateMeteors(s, dt) {
        const { h } = s;

        /* Спавн: пауза между метеорами случайна, иногда двойной залп */
        s.spawnTimer -= dt;
        if (s.spawnTimer <= 0) {
            this.spawn(s);
            if (s.random() < 0.18) this.spawn(s);
            s.spawnTimer = 0.55 + s.random() * 1.9;
        }

        for (let i = s.meteors.length - 1; i >= 0; i--) {
            const m = s.meteors[i];
            m.prog += dt * 0.55;
            m.x += m.vx * dt;
            m.y += m.vy * dt;

            /* След: храним позиции с шагом по времени */
            m.trail.push({ x: m.x, y: m.y });
            const maxTrail = 22;
            if (m.trail.length > maxTrail) m.trail.shift();

            if (m.prog > 1 || m.y > h * 1.05 || m.x < -s.w * 0.2 || m.x > s.w * 1.2) {
                s.meteors.splice(i, 1);
            }
        }
    },

    drawMeteors(s) {
        const { ctx, w } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        for (let i = 0; i < s.meteors.length; i++) {
            const m = s.meteors[i];

            /* Кривая вспышки: разгорается к prog=0.25, гаснет к life */
            const p = m.prog;
            let flash;
            if (p < 0.18) flash = p / 0.18;
            else flash = Math.max(0, 1 - (p - 0.18) / (m.life - 0.18));

            if (flash <= 0.01) continue;

            const hue = m.hue;
            const headA = Math.min(1, flash) * 0.95;

            /* Хвост: ломаная с затуханием по длине */
            const tr = m.trail;
            if (tr.length >= 2) {
                for (let k = 1; k < tr.length; k++) {
                    const f = k / tr.length;
                    const a = flash * f * f * 0.55 * Math.min(1, m.mag);
                    if (a < 0.01) continue;
                    ctx.strokeStyle = SS.hsl(hue + (1 - f) * 20, 90, 60 + f * 25, a);
                    ctx.lineWidth = Math.max(0.8, m.mag * 2.6 * f);
                    ctx.beginPath();
                    ctx.moveTo(tr[k - 1].x, tr[k - 1].y);
                    ctx.lineTo(tr[k].x, tr[k].y);
                    ctx.stroke();
                }
            }

            /* Голова: ореол + ядро */
            const rHead = Math.max(1.6, m.mag * 3.0 * flash);
            SS.glow(ctx, m.x, m.y, rHead * 7, SS.hsl(hue, 95, 65, 0.9), headA * 0.55);
            ctx.fillStyle = SS.hsl(hue + 12, 55, 96, headA);
            ctx.beginPath();
            ctx.arc(m.x, m.y, rHead, 0, SS.TAU);
            ctx.fill();

            /* Искры по бокам головы — метеор крошится */
            if (flash > 0.35) {
                for (let k = 0; k < 3; k++) {
                    const ang = s.noise(i * 7 + k, 3) * SS.TAU;
                    const dist = rHead * (2 + s.noise(i * 3 + k, 11) * 6);
                    const sx = m.x + Math.cos(ang) * dist;
                    const sy = m.y + Math.sin(ang) * dist;
                    const sa = flash * 0.30 * (1 - dist / (rHead * 8));
                    if (sa > 0.02) {
                        ctx.fillStyle = SS.hsl(hue + 20, 70, 80, sa);
                        ctx.beginPath();
                        ctx.arc(sx, sy, Math.max(0.6, rHead * 0.35), 0, SS.TAU);
                        ctx.fill();
                    }
                }
            }
        }

        ctx.restore();
    },

    /** Силуэт елового леса по нижнему краю: два ряда для глубины. */
    drawForest(s) {
        const { ctx, w, h } = s;

        for (let row = 0; row < 2; row++) {
            ctx.save();
            ctx.fillStyle = row === 0 ? '#050a12' : '#010306';
            ctx.beginPath();
            ctx.moveTo(-2, h + 2);

            for (let i = 0; i < s.trees.length; i++) {
                const tr = s.trees[i];
                if (tr.row !== row) continue;

                const baseY = h + 2 - tr.yOff;
                const halfW = tr.w * 0.5;

                /* Каждая ель — три-четыре яруса треугольников, от широкого
                 * нижнего к узкому верхнему. Так силуэт читается как хвойный. */
                const tiers = tr.tiers;
                for (let k = 0; k < tiers; k++) {
                    const f = k / tiers;
                    const tierY = baseY - tr.h * (0.20 + f * 0.78);
                    const tierW = halfW * (1 - f * 0.72);
                    const tierH = tr.h * (0.34 - f * 0.10);
                    const lean = tr.lean * tr.h * f;

                    ctx.lineTo(tr.x + lean + tierW, tierY + tierH);
                    ctx.lineTo(tr.x + lean, tierY);
                    ctx.lineTo(tr.x + lean - tierW, tierY + tierH);
                }
                ctx.lineTo(tr.x, baseY - tr.h);
            }

            ctx.lineTo(w + 2, h + 2);
            ctx.closePath();

            if (row === 1) {
                const grad = ctx.createLinearGradient(0, h * 0.80, 0, h);
                grad.addColorStop(0, '#04080f');
                grad.addColorStop(0.55, '#02050a');
                grad.addColorStop(1, '#000102');
                ctx.fillStyle = grad;
            }
            ctx.fill();
            ctx.restore();
        }
    }
});
