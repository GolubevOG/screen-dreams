/* Snow — снегопад над заснеженной долиной в лунную ночь.
 * Прежняя версия была просто точками на чёрном фоне. Здесь появилась
 * сцена, в которой снегу есть куда падать: две гряды холмов, ельник на
 * них, луна с ореолом и мгла у горизонта.
 *
 * Снежинки живут в трёхмерном объёме: у каждой есть «глубина» z. Чем
 * ближе к зрителю, тем она крупнее, быстрее и ярче — это и создаёт
 * ощущение толщи воздуха. Ближние размыты в боке: глаз так и видит
 * снежинку в полуметре от лица.
 *
 * Ветер не константа, а медленная волна с двумя периодами. Поэтому
 * снег идёт то почти вертикально, то косо, и вся масса одновременно
 * сносит в сторону — как в реальную метель.
 *
 * Слои: небо → луна и звёзды → дальний снег → дальний холм и лес →
 * мгла → средний снег → ближний холм и лес → ближний снегбоке →
 * сугроб с искрами → виньетка.
 */

/** '#rrggbb' → [r, g, b]: нужно, чтобы подмешивать дизеринг к градиенту. */
function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

SS.start({
    title: 'Snow',

    init(s) {
        s.rnd = SS.rng(7311);
        s.noise = SS.makeNoise(20240);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const r = s.rnd;

        /* Звёзды — только в верхней половине: ниже небо затянуто мглой */
        s.stars = [];
        for (let i = 0; i < 140; i++) {
            s.stars.push({
                x: r() * w,
                y: r() * h * 0.5,
                rad: 0.4 + r() * 1.3,
                a: 0.12 + r() * 0.6,
                ph: r() * SS.TAU,
                sp: 0.4 + r() * 1.7
            });
        }

        /* Луна висит справа: она задаёт направление света в сцене */
        s.moon = {
            x: w * (0.70 + r() * 0.08),
            y: h * (0.15 + r() * 0.05),
            rad: Math.min(w, h) * 0.048
        };

        /* Два яруса ельника: дальний мельче и бледнее (воздушная
         * перспектива), ближний крупнее и почти чёрный */
        s.forestFar = this.makeForest(s, 36, 0.038, 0.13);
        s.forestNear = this.makeForest(s, 20, 0.062, 0.27);
        s.forestMid = this.makeForest(s, 14, 0.085, 0.17);

        /* Снег: z тянем степенной функцией, чтобы дальних было больше */
        s.flakes = [];
        const count = 440;
        for (let i = 0; i < count; i++) s.flakes.push(this.newFlake(s, true));

        /* Искры на сугробе */
        s.sparkles = [];
        for (let i = 0; i < 110; i++) {
            s.sparkles.push({
                x: r() * w,
                y: h * (0.88 + r() * 0.11),
                rad: 0.5 + r() * 1.4,
                ph: r() * SS.TAU,
                sp: 1.2 + r() * 2.6
            });
        }
    },

    /* Ельник расставляем вдоль холма; размер и наклон случайны, чтобы
     * ряд не выглядел линейкой. */
    makeForest(s, count, sizeFrac, shade) {
        const r = s.rnd;
        const trees = [];
        for (let i = 0; i < count; i++) {
            const nx = (i + 0.5 + (r() - 0.5) * 0.9) / count;
            trees.push({
                nx: nx,
                x: nx * s.w,
                size: s.h * sizeFrac * (0.55 + r() * 0.95),
                lean: (r() - 0.5) * 0.09,
                tiers: 4 + Math.floor(r() * 3),
                phase: r() * SS.TAU,
                shade: shade * (0.8 + r() * 0.35)
            });
        }
        trees.sort((a, b) => a.size - b.size);
        return trees;
    },

    newFlake(s, initial) {
        const r = s.rnd;
        const z = Math.pow(r(), 2.1);            // 0 далеко, 1 у самого стекла
        return {
            x: r() * s.w,
            y: initial ? r() * s.h : -r() * s.h * 0.15 - 10,
            z: z,
            rad: 0.5 + z * 3.4,
            /* Скорость падения: крупная снежинка падает быстрее (drag
             * пропорционален площади, но масса растёт быстрее) */
            vy: 16 + z * 74,
            drift: (r() - 0.5) * 6,
            wind: 0.4 + z * 1.2,
            sway: r() * SS.TAU,
            swaySpeed: 0.6 + r() * 1.8,
            swayAmp: 5 + z * 22,
            a: 0.30 + z * 0.62
        };
    },

    /* Профиль холма: крупная волна задаёт сам холм, две октавы шума —
     * неровности склона. Без крупной волны гребень выходит почти прямой
     * линией, и пейзаж читается как поставленный друг на друга ящики. */
    hillY(s, base, amp, nx) {
        const n = s.noise;
        const swell = Math.sin(nx * 3.4 + base * 37) * 0.55 +
            Math.sin(nx * 6.1 + base * 71) * 0.25;
        return (base -
            (n(nx * 2.6, base * 8.0) - 0.5) * amp * 1.5 -
            (n(nx * 7.3 + 17, base * 11) - 0.5) * amp * 0.5 -
            swell * amp * 0.9) * s.h;
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.updateFlakes(s, t, s.dt);

        /* --- Небо: холодный градиент, у горизонта светлее от луны --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#04070f');
        sky.addColorStop(0.32, '#0a1526');
        sky.addColorStop(0.58, '#122b40');
        sky.addColorStop(0.78, '#1b3a52');
        sky.addColorStop(1, '#0a1622');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Мягкое сияние вокруг луны — рассеянный свет в морозном воздухе */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.moon.x, s.moon.y, Math.max(w, h) * 0.55, 'rgba(150,190,240,0.85)', 0.10);
        SS.glow(ctx, s.moon.x, s.moon.y, Math.min(w, h) * 0.22, 'rgba(200,220,255,0.9)', 0.20);
        ctx.restore();

        this.drawMoon(s, t);
        this.drawStars(s, t);

        /* Дальний слой снега идёт за холмами — глубина */
        this.drawFlakes(s, -1, 0.55);

        /* --- Дальний холм: снег под луной, светлее и холоднее --- */
        this.drawHill(s, 0.612, 0.048, '#2c4a66', '#21374f', 0.26, 0.735, 0.2);
        this.drawForest(s, s.forestFar, 0.612, 0.048, t, '#0b1727', 0.92);

        /* Мгла у горизонта: воздух между ярусами холмов */
        this.drawMist(s, t, 0.62, 0.14, 'rgba(140,175,215,0.12)');

        /* Средний снег: уже за ближним хребтом, но перед зрителем */
        this.drawFlakes(s, 0.55, 0.92);

        /* --- Ближний холм: в тени, но не чёрный — снег отражает луну --- */
        this.drawHill(s, 0.792, 0.070, '#20374e', '#080f1a', 0.16, 0.90, 1);
        this.drawForest(s, s.forestNear, 0.792, 0.070, t, '#04080f', 1);

        /* --- Средний ярус ельника на склоне ближнего холма ---
         * Он закрывает пустую тёмную полосу и добавляет третий план:
         * без него между рядами деревьев зияет провал. */
        this.drawForest(s, s.forestMid, 0.860, 0.030, t, '#03070d', 1);

        /* Крупный снег у самого стекла: боке */
        this.drawFlakes(s, 0.92, 2);

        /* --- Сугроб на переднем плане --- */
        this.drawDrift(s, t);

        SS.vignette(ctx, w, h, 0.72);
    },

    drawMoon(s, t) {
        const { ctx } = s;
        const m = s.moon;

        /* Диск: не плоский круг, а шар — светлее к верхнему левому краю */
        const disc = ctx.createRadialGradient(
            m.x - m.rad * 0.3, m.y - m.rad * 0.35, m.rad * 0.1,
            m.x, m.y, m.rad
        );
        disc.addColorStop(0, '#fdfbf2');
        disc.addColorStop(0.65, '#e6ecf4');
        disc.addColorStop(1, '#b9c8dc');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.rad, 0, SS.TAU);
        ctx.fill();

        /* Морозные прожилки — намёк на рельеф, а не белый блин */
        ctx.save();
        ctx.globalAlpha = 0.16;
        for (let i = 0; i < 5; i++) {
            const a = i * 1.31;
            ctx.fillStyle = '#8c9fb8';
            ctx.beginPath();
            ctx.ellipse(
                m.x + Math.cos(a) * m.rad * 0.45,
                m.y + Math.sin(a) * m.rad * 0.42,
                m.rad * (0.10 + (i % 3) * 0.06),
                m.rad * (0.07 + (i % 2) * 0.06),
                a, 0, SS.TAU
            );
            ctx.fill();
        }
        ctx.restore();

        /* Тонкая дымка, наползающая на диск снизу: луна «смотрит сквозь»
         * морозную мглу. Слабые широкие эллипсы, не полосы. */
        ctx.save();
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.rad, 0, SS.TAU);
        ctx.clip();
        ctx.globalCompositeOperation = 'source-atop';
        for (let i = 0; i < 2; i++) {
            const yy = m.y + m.rad * (0.30 + i * 0.34) + Math.sin(t * 0.11 + i) * m.rad * 0.05;
            const g2 = ctx.createRadialGradient(
                m.x - m.rad * 0.2, yy, 0,
                m.x - m.rad * 0.2, yy, m.rad * 1.15
            );
            g2.addColorStop(0, 'rgba(96,118,150,0.22)');
            g2.addColorStop(1, 'rgba(96,118,150,0)');
            ctx.fillStyle = g2;
            ctx.beginPath();
            ctx.ellipse(m.x - m.rad * 0.2, yy, m.rad * 1.4, m.rad * 0.55, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawStars(s, t) {
        const { ctx } = s;
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            /* Мерцание: звёзды «дышат» из-за турбулентности атмосферы */
            const a = st.a * (0.55 + 0.45 * Math.sin(t * st.sp + st.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(214,230,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.rad, 0, SS.TAU);
            ctx.fill();
        }
    },

    drawFlakes(s, zMin, zMax) {
        const { ctx } = s;
        for (let i = 0; i < s.flakes.length; i++) {
            const f = s.flakes[i];
            if (f.z < zMin || f.z >= zMax) continue;

            if (f.z > 0.92) {
                /* Ближняя снежинка расфокусирована: объектив не может
                 * держать в фокусе и пейзаж, и точку в 20 см от лица */
                const rad = f.rad * 3.4;
                const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
                g.addColorStop(0, 'rgba(240,248,255,' + (f.a * 0.5).toFixed(3) + ')');
                g.addColorStop(0.45, 'rgba(198,222,255,' + (f.a * 0.17).toFixed(3) + ')');
                g.addColorStop(1, 'rgba(180,214,255,0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(f.x, f.y, rad, 0, SS.TAU);
                ctx.fill();

                ctx.fillStyle = 'rgba(255,255,255,' + (f.a * 0.8).toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(f.x, f.y, f.rad * 0.5, 0, SS.TAU);
                ctx.fill();
            } else {
                ctx.fillStyle = 'rgba(230,242,255,' + f.a.toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(f.x, f.y, f.rad, 0, SS.TAU);
                ctx.fill();
            }
        }
    },

    updateFlakes(s, t, dt) {
        const { w, h } = s;
        /* Порыв: сумма двух медленных волн с несоизмеримыми периодами —
         * поэтому ветер никогда не повторяется точно */
        const gust = Math.sin(t * 0.23) * 0.62 + Math.sin(t * 0.71 + 1.7) * 0.38;

        for (let i = 0; i < s.flakes.length; i++) {
            const f = s.flakes[i];
            f.y += f.vy * dt;
            f.sway += f.swaySpeed * dt;
            f.x += (f.drift + gust * 46 * f.wind + Math.sin(f.sway) * f.swayAmp) * dt;

            if (f.y > h + f.rad * 6) {
                s.flakes[i] = this.newFlake(s, false);
                continue;
            }
            /* Завернул за край — вернулся с другой стороны: снегопад
             * бесконечен по горизонтали */
            if (f.x < -50) f.x += w + 100;
            else if (f.x > w + 50) f.x -= w + 100;
        }
    },

    /* Один холм. yEnd — до какой доли высоты холм виден (его перекрывает
     * следующая гряда): градиент привязываем к видимой полосе, иначе у
     * дальней гряды на экран попадает только светлая верхушка градиента
     * и склон превращается в ровную ленту. */
    drawHill(s, base, amp, top, bottom, crestA, yEnd, depth) {
        const { ctx, w, h } = s;
        const steps = 52;
        const y0 = (base - amp * 1.7) * h;
        const y1 = yEnd * h;

        const traceCrest = () => {
            for (let i = 0; i <= steps; i++) {
                const nx = i / steps;
                const y = this.hillY(s, base, amp, nx);
                if (i === 0) ctx.moveTo(0, y);
                else ctx.lineTo(nx * w, y);
            }
        };

        ctx.beginPath();
        ctx.moveTo(-2, h + 2);
        traceCrest();
        ctx.lineTo(w + 2, h + 2);
        ctx.closePath();

        /* Ступенчатый градиент: плавный переход двух тёмных цветов на
         * большом участке даёт бандинг — полосы. Промежуточные стопы с
         * противоположным смещением по каналам его размывают. */
        const g = ctx.createLinearGradient(0, y0, 0, y1);
        const cT = hexToRgb(top);
        const cB = hexToRgb(bottom);
        const STOPS = 12;
        for (let i = 0; i <= STOPS; i++) {
            const p = i / STOPS;
            const j = i === 0 || i === STOPS ? 0 : (i % 2 ? 1.5 : -1.5);
            g.addColorStop(p, 'rgb(' +
                Math.round(SS.clamp(SS.lerp(cT[0], cB[0], p) + j, 0, 255)) + ',' +
                Math.round(SS.clamp(SS.lerp(cT[1], cB[1], p) + j * 0.5, 0, 255)) + ',' +
                Math.round(SS.clamp(SS.lerp(cT[2], cB[2], p) - j * 0.5, 0, 255)) + ')');
        }
        ctx.fillStyle = g;
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(-2, h + 2);
        traceCrest();
        ctx.lineTo(w + 2, h + 2);
        ctx.closePath();
        ctx.clip();

        /* Свет слева-справа: луна одна, поэтому склон не может быть
         * равномерным. Горизонтальная тень от левого края убирает
         * «ленточность» и разворачивает склон в объём. */
        const side = ctx.createLinearGradient(0, 0, w, 0);
        side.addColorStop(0, 'rgba(3,8,16,0.5)');
        side.addColorStop(0.42, 'rgba(3,8,16,0.08)');
        side.addColorStop(0.75, 'rgba(3,8,16,0)');
        side.addColorStop(1, 'rgba(3,8,16,0.3)');
        ctx.fillStyle = side;
        ctx.fillRect(0, y0, w, y1 - y0);

        /* Рельеф склона: мягкие пятна света и тени. Снег никогда не
         * бывает ровной заливкой — ветер наметает его волнами, а луна
         * подсвечивает выпуклости. Пятна рисуем радиальными
         * градиентами: они дают объём и не читаются как штриховка. */
        const span = y1 - y0;
        for (let i = 0; i < 7; i++) {
            const nx = (i + 0.35) / 7 + Math.sin(i * 2.1) * 0.04;
            const cxp = nx * w;
            const cyp = this.hillY(s, base, amp, nx) + span * (0.25 + (i % 3) * 0.22);
            const rad = w * (0.13 + (i % 4) * 0.045);

            const dark = i % 2 === 0;
            const g2 = ctx.createRadialGradient(cxp, cyp, 0, cxp, cyp, rad);
            if (dark) {
                g2.addColorStop(0, 'rgba(4,9,18,' + (0.26 + depth * 0.08).toFixed(3) + ')');
                g2.addColorStop(1, 'rgba(4,9,18,0)');
            } else {
                g2.addColorStop(0, 'rgba(158,196,240,' + (0.09 - depth * 0.03).toFixed(3) + ')');
                g2.addColorStop(1, 'rgba(158,196,240,0)');
            }
            ctx.fillStyle = g2;
            ctx.fillRect(cxp - rad, cyp - rad, rad * 2, rad * 2);
        }
        ctx.restore();

        /* Кромка: подсветка гребня. Очень мягкая — резкая линия
         * превращала холм в натянутую проволоку. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        traceCrest();
        ctx.strokeStyle = 'rgba(170,202,240,' + (crestA * 0.35).toFixed(3) + ')';
        ctx.lineWidth = 7;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(202,226,252,' + (crestA * 0.55).toFixed(3) + ')';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
    },

    drawForest(s, trees, base, amp, t, color, alpha) {
        const { ctx } = s;
        for (let i = 0; i < trees.length; i++) {
            const tr = trees[i];
            const baseY = this.hillY(s, base, amp, tr.nx) + tr.size * 0.06;
            this.drawPine(s, tr, baseY, t, color, alpha);
        }
    },

    /* Ель: ствол и ярусы-треугольники. Верхние ярусы уже, поэтому
     * силуэт сужается к макушке. Снег лежит на ветвях — светлая
     * линия по нижней кромке каждого яруса. */
    drawPine(s, tr, baseY, t, color, alpha) {
        const { ctx } = s;
        const size = tr.size;
        const sway = Math.sin(t * 0.5 + tr.phase) * size * 0.012;

        ctx.save();
        ctx.translate(tr.x + sway, baseY);
        ctx.rotate(tr.lean);

        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fillRect(-size * 0.012, -size * 0.16, size * 0.024, size * 0.18);

        for (let k = 0; k < tr.tiers; k++) {
            const p = k / (tr.tiers - 1);
            const y0 = -size * (0.12 + p * 0.80);
            const halfW = size * (0.30 - p * 0.22);
            const hTier = size * 0.26;

            ctx.beginPath();
            ctx.moveTo(0, y0 - hTier);
            ctx.lineTo(halfW, y0);
            ctx.lineTo(-halfW, y0);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();

            /* Снежная шапка на ветви */
            ctx.beginPath();
            ctx.moveTo(-halfW * 0.86, y0 - hTier * 0.10);
            ctx.quadraticCurveTo(0, y0 + hTier * 0.16, halfW * 0.86, y0 - hTier * 0.10);
            ctx.strokeStyle = 'rgba(176,206,240,' + (0.20 * tr.shade).toFixed(3) + ')';
            ctx.lineWidth = Math.max(0.5, size * 0.014);
            ctx.stroke();
        }

        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawMist(s, t, yFrac, heightFrac, color) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createLinearGradient(0, h * yFrac, 0, h * (yFrac + heightFrac));
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(0.45, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, h * yFrac, w, h * heightFrac);

        /* Две медленно ползущие дымки — мгла не стоит на месте */
        for (let i = 0; i < 3; i++) {
            const x = w * ((i * 0.37 + t * 0.004) % 1.3 - 0.15);
            SS.glow(ctx, x, h * (yFrac + 0.06), w * 0.22, 'rgba(160,195,235,0.9)', 0.045);
        }
        ctx.restore();
    },

    /* Сугроб на переднем плане: не полоса, а наметённый ветром нанос —
     * слева ниже, к правому краю нарастает. Он нужен как передний план,
     * иначе кадр плоский, а снегу некуда приземляться. */
    drawDrift(s, t) {
        const { ctx, w, h } = s;
        const steps = 44;

        /* Гребень сугроба: наметённый у нижней кромки кадра нанос —
         * слева почти уходит за кадр, к правому краю поднимается.
         * Высокий нанос закрывал бы половину пейзажа, поэтому подъём
         * ограничен: сугроб — передний план, а не ширма. */
        const crestY = (nx) => {
            const rise = Math.pow(nx, 1.9) * 0.055;
            return (0.945 - rise -
                Math.sin(nx * 4.2 + 0.6) * 0.016 -
                Math.sin(nx * 9.7 + 2.1) * 0.008) * h;
        };

        ctx.beginPath();
        ctx.moveTo(-2, h + 2);
        for (let i = 0; i <= steps; i++) {
            const nx = i / steps;
            ctx.lineTo(nx * w, crestY(nx));
        }
        ctx.lineTo(w + 2, h + 2);
        ctx.closePath();

        /* Снег не белый: в тени он сине-серый, у гребня — голубой.
         * Свет приходит от луны справа, поэтому правый склон светлее. */
        const g = ctx.createLinearGradient(0, h * 0.94, 0, h);
        g.addColorStop(0, 'rgba(198,220,244,0.95)');
        g.addColorStop(0.28, 'rgba(150,182,216,0.92)');
        g.addColorStop(0.70, 'rgba(74,104,140,0.95)');
        g.addColorStop(1, 'rgba(26,42,62,0.98)');
        ctx.fillStyle = g;
        ctx.fill();

        /* Мягкий боковой свет на правом склоне наноса */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.86, h * 0.87, w * 0.32, 'rgba(150,190,235,0.9)', 0.10);
        ctx.restore();

        /* Кромка: подсвеченный гребень отделяет сугроб от темноты за ним */
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
            const nx = i / steps;
            if (i === 0) ctx.moveTo(0, crestY(nx));
            else ctx.lineTo(nx * w, crestY(nx));
        }
        ctx.strokeStyle = 'rgba(226,240,255,0.55)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        /* Плотность снега: короткие штрихи вдоль склона — след метели */
        ctx.save();
        for (let i = 0; i < 26; i++) {
            const nx = (i + 0.5) / 26;
            const y0 = crestY(nx) + h * (0.012 + (i % 4) * 0.008);
            const len = w * (0.02 + (i % 5) * 0.008);
            ctx.beginPath();
            ctx.moveTo(nx * w - len * 0.5, y0);
            ctx.quadraticCurveTo(nx * w, y0 + h * 0.006, nx * w + len * 0.5, y0);
            ctx.strokeStyle = 'rgba(255,255,255,' + (0.05 + (i % 3) * 0.03).toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        ctx.restore();

        /* Искры: кристаллики льда ловят лунный свет в отдельные мгновения */
        for (let i = 0; i < s.sparkles.length; i++) {
            const sp = s.sparkles[i];
            const a = Math.max(0, Math.sin(t * sp.sp + sp.ph)) * 0.9;
            if (a < 0.06) continue;
            ctx.fillStyle = 'rgba(255,255,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, sp.rad, 0, SS.TAU);
            ctx.fill();
        }
    }
});
