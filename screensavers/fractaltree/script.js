/* Fractal Tree — дерево, растущее по одному правилу.
 *
 * Смысл фрактала в том, что крона описана одной строкой: ветвь длиной L
 * делится на две, каждая короче в k раз и повёрнута на угол a. Дальше
 * правило просто повторяется. Поэтому ветви строятся рекурсией.
 *
 * Но одного правила мало. Если пустить рекурсию от земли, все ветви
 * выходят из одной точки, и дерево превращается в веер или зонт.
 * Настоящее дерево устроено иначе: есть ствол, и от него на разной
 * высоте отходят ветви — нижние длинные и почти горизонтальные, верхние
 * короткие и крутые. Поэтому ствол рисуется отдельно, а рекурсия
 * запускается из точек крепления вдоль него.
 *
 * Что делает картинку живой:
 *  - ветер накапливается по глубине: кончик седьмого порядка качается
 *    в разы сильнее ствола. Так ведёт себя настоящая древесина —
 *    жёсткая у корня, гибкая у листа.
 *  - цвет по глубине. Ствол почти чёрный, середина — медь, кончики
 *    раскалены. Это не декор: тонкая ветвь просвечивает насквозь.
 *  - свет на кончиках. Каждый лист — точка с ореолом, они дышат
 *    вразнобой, поэтому крона мерцает.
 *
 * Слои: небо с зарёй → ореол за кроной → дальние стволы → вода →
 * отражение → круги на воде → дерево → споры → виньетка.
 */
SS.start({
    title: 'Fractal Tree',

    init(s) {
        s.random = SS.rng(9001);
        s.MAXD = 8;
        this.grow(s);
        this.layout(s);
    },

    /** Форма дерева фиксируется один раз: углы и длины случайны, но
     *  постоянны — иначе крона «кипела» бы на каждом кадре. */
    grow(s) {
        const r = s.random;

        /* Ветвь: угол раскрытия, отношение длин, перекос. */
        const build = (depth) => {
            const node = {
                /* Угол раскрытия. У комля шире, к концу уже: тонкие
                 * веточки не расходятся так сильно, как толстые. */
                spread: 0.40 + (depth / s.MAXD) * 0.16 + r() * 0.10,
                ratio: 0.70 + r() * 0.08,
                curl: (r() - 0.5) * 0.14,
                /* Асимметрия: одна ветвь всегда сильнее другой. Без неё
                 * крона — правильный веер, и это видно сразу. */
                bias: (r() - 0.5) * 0.20,
                skew: 0.80 + r() * 0.40,
                phase: r() * SS.TAU,
                kids: []
            };
            if (depth > 1) {
                /* К концу ветвление плотнее: тонких веточек много,
                 * толстых — единицы */
                const n = depth <= 2 ? 2 : (r() < 0.35 ? 3 : 2);
                for (let i = 0; i < n; i++) node.kids.push(build(depth - 1));
            }
            return node;
        };

        /* Точки крепления ветвей вдоль ствола: p — доля высоты ствола,
         * side — в какую сторону, tilt — насколько ветвь «вверх». */
        s.limbs = [];
        const starts = [0.40, 0.53, 0.64, 0.74, 0.83, 0.90, 0.96];
        for (let i = 0; i < starts.length; i++) {
            const p = starts[i];
            s.limbs.push({
                p: p,
                side: i % 2 === 0 ? -1 : 1,
                /* Нижние ветви отходят почти горизонтально, верхние круто */
                tilt: 0.95 - p * 0.72 + (r() - 0.5) * 0.14,
                /* Нижние длиннее верхних — снова как у настоящего дерева */
                len: (0.30 - p * 0.13) * (0.82 + r() * 0.36),
                node: build(s.MAXD - 2)
            });
            /* Парная ветвь с другой стороны, но слабее и короче:
             * полная симметрия выглядит как ёлка из проволоки */
            if (p < 0.82) {
                s.limbs.push({
                    p: p + 0.025,
                    side: -s.limbs[s.limbs.length - 1].side,
                    tilt: 1.05 - p * 0.70 + (r() - 0.5) * 0.14,
                    len: (0.23 - p * 0.11) * (0.70 + r() * 0.34),
                    node: build(s.MAXD - 3)
                });
            }
        }

        /* Верхушка: главная ветвь продолжает ствол вверх */
        s.top = { node: build(s.MAXD - 1), tilt: (r() - 0.5) * 0.12 };
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Корень ниже центра: сверху воздух для кроны, снизу вода */
        s.rootX = w * 0.5;
        s.rootY = h * 0.800;
        /* Ствол 0.41 кадра: верхушка должна остаться в кадре с запасом */
        s.trunkHeight = h * 0.405;
        s.trunkWidth = Math.min(w, h) * 0.023;

        /* Круги на воде: расходятся от ствола, как от брошенного камня */
        s.rings = [];
        for (let i = 0; i < 9; i++) {
            s.rings.push({
                r: 0,
                max: Math.min(w, h) * (0.10 + i * 0.035),
                speed: 0.055 + r() * 0.03
            });
        }

        /* Споры: мелкие светящиеся точки, медленно опускаются */
        s.spores = [];
        for (let i = 0; i < 70; i++) {
            s.spores.push({
                x: r(),
                y: r(),
                size: 0.5 + r() * 1.8,
                vy: 0.008 + r() * 0.020,
                phase: r() * SS.TAU,
                speed: 0.4 + r() * 1.3
            });
        }

        /* Дальние стволы: лес вокруг, еле видный в дымке. Без них
         * главное дерево висело бы в пустоте. */
        s.far = [];
        for (let i = 0; i < 7; i++) {
            s.far.push({
                x: r() * w,
                h: h * (0.14 + r() * 0.20),
                w: w * (0.004 + r() * 0.006),
                phase: r() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Небо: от почти чёрного зенита к медному горизонту --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#06080f');
        sky.addColorStop(0.28, '#0c1020');
        sky.addColorStop(0.52, '#1a1a2e');
        sky.addColorStop(0.68, '#3a2333');
        sky.addColorStop(0.80, '#5c2f2c');
        sky.addColorStop(1, '#160d14');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* --- Ореол за кроной: дерево растёт из света --- */
        const glowY = s.rootY - s.trunkHeight * 0.62;
        ctx.save();
        SS.glow(ctx, w * 0.5, glowY, Math.min(w, h) * 1.05,
            'rgba(255,140,90,0.9)', 0.13);
        SS.glow(ctx, w * 0.5, glowY, Math.min(w, h) * 0.42,
            'rgba(255,180,110,0.9)', 0.15);
        ctx.restore();

        /* --- Дальние стволы, затем вода --- */
        this.drawFar(s, t);

        const waterY = s.rootY + Math.min(w, h) * 0.014;
        const water = ctx.createLinearGradient(0, waterY, 0, h);
        water.addColorStop(0, 'rgba(34,20,26,0.60)');
        water.addColorStop(0.35, 'rgba(14,12,20,0.94)');
        water.addColorStop(1, 'rgba(4,4,9,1)');
        ctx.fillStyle = water;
        ctx.fillRect(0, waterY, w, h - waterY);

        /* Кромка воды: тонкая светлая линия, иначе горизонт
         * сливается с землёй в сплошное пятно */
        ctx.strokeStyle = 'rgba(255,190,140,0.18)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, waterY);
        ctx.lineTo(w, waterY);
        ctx.stroke();

        /* --- Отражение: то же дерево, перевёрнутое и притушенное.
         * В воде видны только освещённые ветви, поэтому альфа падает
         * сильнее к низу — дальние части тонут во тьме. --- */
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, waterY, w, h - waterY);
        ctx.clip();
        ctx.globalAlpha = 0.62;
        ctx.translate(0, waterY * 2);
        ctx.scale(1, -1);
        this.drawTree(s, t, true);
        ctx.restore();

        /* Рябь: тёмные горизонтальные полосы поверх отражения, чтобы
         * оно не выглядело зеркалом, а лежало в воде */
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        for (let i = 0; i < 14; i++) {
            const yy = waterY + (i / 14) * (h - waterY);
            const a = 0.05 + (i / 14) * 0.16;
            ctx.fillStyle = 'rgba(4,4,9,' + a.toFixed(3) + ')';
            ctx.fillRect(0, yy, w, (h - waterY) / 22);
        }
        ctx.restore();

        this.drawRings(s, dt);

        /* --- Главное дерево --- */
        this.drawTree(s, t, false);
        this.drawSpores(s, t);

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Лес на заднем плане: тонкие силуэты в тёплой дымке. */
    drawFar(s, t) {
        const { ctx, w } = s;
        const baseY = s.rootY + Math.min(s.w, s.h) * 0.012;

        ctx.save();
        for (let i = 0; i < s.far.length; i++) {
            const f = s.far[i];
            const sway = Math.sin(t * 0.35 + f.phase) * w * 0.004;

            ctx.fillStyle = 'rgba(34,20,26,0.62)';
            ctx.beginPath();
            ctx.moveTo(f.x - f.w * 0.5, baseY);
            ctx.lineTo(f.x - f.w * 0.22 + sway, baseY - f.h);
            ctx.lineTo(f.x + f.w * 0.22 + sway, baseY - f.h);
            ctx.lineTo(f.x + f.w * 0.5, baseY);
            ctx.closePath();
            ctx.fill();

            /* Пара косых веточек — силуэт перестаёт быть палкой */
            ctx.strokeStyle = 'rgba(42,26,30,0.55)';
            ctx.lineWidth = Math.max(1, f.w * 0.35);
            for (let k = 0; k < 3; k++) {
                const p = 0.42 + k * 0.19;
                const y = baseY - f.h * p;
                const dir = k % 2 ? 1 : -1;
                ctx.beginPath();
                ctx.moveTo(f.x + sway * p, y);
                ctx.lineTo(f.x + sway * p + dir * f.h * 0.20, y - f.h * 0.14);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    /** Ствол, ветви вдоль него, крона. Всё в экранных координатах. */
    drawTree(s, t, isReflection) {
        const { ctx } = s;
        const wind = Math.sin(t * 0.55) * 0.9 + Math.sin(t * 1.37 + 1.1) * 0.35;
        const breath = 1 + Math.sin(t * 0.9) * 0.008;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        /* --- Ствол: сужающийся клин с расширением у комля --- */
        const topY = s.rootY - s.trunkHeight * breath;
        const lean = Math.sin(t * 0.31) * s.trunkHeight * 0.010
            + Math.sin(t * 0.17 + 2) * s.trunkHeight * 0.006;
        const wBase = s.trunkWidth;
        const wTop = s.trunkWidth * 0.34;
        const midY = (s.rootY + topY) * 0.5;

        const tg = ctx.createLinearGradient(s.rootX - wBase, 0, s.rootX + wBase, 0);
        if (isReflection) {
            tg.addColorStop(0, SS.hsl(18, 14, 3, 0.85));
            tg.addColorStop(0.6, SS.hsl(22, 18, 6, 0.85));
            tg.addColorStop(1, SS.hsl(26, 22, 8, 0.85));
        } else {
            /* Боковой свет: одна сторона ствола ловит зарю */
            tg.addColorStop(0, SS.hsl(12, 26, 4, 1));
            tg.addColorStop(0.55, SS.hsl(18, 34, 9, 1));
            tg.addColorStop(1, SS.hsl(26, 48, 19, 1));
        }

        /* Ствол строится кривой, а не прямой: ровная линия сразу
         * выдаёт рисунок, живой ствол всегда чуть изогнут */
        const axisX = (p) => s.rootX + lean * p * p;

        ctx.fillStyle = tg;
        ctx.beginPath();
        ctx.moveTo(s.rootX - wBase * 1.55, s.rootY + wBase * 0.25);
        /* Комель: расширение в обе стороны, как у настоящего дерева */
        ctx.quadraticCurveTo(s.rootX - wBase * 0.90, s.rootY - wBase * 0.60,
            axisX(0.22) - wBase * 0.62, midY - s.trunkHeight * 0.22);
        ctx.lineTo(axisX(0.78) - wTop * 0.62, topY + s.trunkHeight * 0.18);
        ctx.lineTo(axisX(1) - wTop * 0.30, topY);
        ctx.lineTo(axisX(1) + wTop * 0.30, topY);
        ctx.lineTo(axisX(0.78) + wTop * 0.62, topY + s.trunkHeight * 0.18);
        ctx.quadraticCurveTo(axisX(0.22) + wBase * 0.90, midY - s.trunkHeight * 0.22,
            s.rootX + wBase * 1.55, s.rootY + wBase * 0.25);
        ctx.closePath();
        ctx.fill();

        /* Кора: продольные прожилки. Без них ствол — плоский силуэт. */
        ctx.strokeStyle = isReflection ? 'rgba(0,0,0,0.22)' : 'rgba(0,0,0,0.38)';
        for (let k = -2; k <= 1; k++) {
            ctx.lineWidth = Math.max(0.7, wBase * 0.075);
            const off = k * wBase * 0.30;
            ctx.beginPath();
            ctx.moveTo(s.rootX + off * 1.4, s.rootY);
            ctx.quadraticCurveTo(s.rootX + off * 1.1 + lean * 0.3, midY,
                axisX(1) + off * 0.28, topY);
            ctx.stroke();
        }
        if (!isReflection) {
            /* Светлая кромка с освещённой стороны */
            ctx.strokeStyle = 'rgba(255,196,140,0.22)';
            ctx.lineWidth = Math.max(0.9, wBase * 0.10);
            ctx.beginPath();
            ctx.moveTo(s.rootX + wBase * 1.20, s.rootY);
            ctx.quadraticCurveTo(s.rootX + wBase * 0.70, midY,
                axisX(1) + wTop * 0.30, topY);
            ctx.stroke();
        }

        /* --- Ветви вдоль ствола --- */
        for (let i = 0; i < s.limbs.length; i++) {
            const L = s.limbs[i];
            const p = L.p;
            const bx = axisX(p);
            const by = s.rootY - s.trunkHeight * p * breath;
            const len = s.trunkHeight * L.len;
            /* Ветвь отклоняется от вертикали на tilt в свою сторону;
             * у комля смещения по горизонтали почти нет */
            const ang = -Math.PI / 2 + L.side * L.tilt;
            this.walk(s, L.node, bx, by, ang, len, s.MAXD - 2,
                wind, t, isReflection, p);
        }

        /* --- Верхушка: ствол продолжается главной ветвью --- */
        const tx = axisX(1);
        this.walk(s, s.top.node, tx, topY, -Math.PI / 2 + s.top.tilt,
            s.trunkHeight * 0.19, s.MAXD - 1, wind, t, isReflection, 1);

        ctx.restore();
    },

    /**
     * Обход ветви. depth — сколько порядков осталось.
     * pBase — высота крепления: верхние ветви качаются сильнее нижних,
     * потому что у них длиннее рычаг до корня.
     */
    walk(s, node, x, y, ang, len, depth, wind, t, isReflection, pBase) {
        const { ctx } = s;

        const p = depth / s.MAXD;
        const lever = 0.35 + (pBase === undefined ? 0.5 : pBase) * 0.65;
        const sway = wind * 0.024 * lever * (1 - p) * Math.sin(t * 0.8 + node.phase);
        const a = ang + node.curl * 0.4 + sway;

        const nx = x + Math.cos(a) * len;
        const ny = y + Math.sin(a) * len;

        /* Толщина: сходит на нет к концу. Тонкие ветви почти невидимы
         * по отдельности, но их много — вместе они дают объём. */
        const width = Math.max(0.45, s.trunkWidth * 0.62 * Math.pow(p, 1.15));

        /* Цвет по удалённости от комля: тёмное дерево → раскалённая медь */
        const q = 1 - p;
        let hue;
        let sat;
        let light;
        if (isReflection) {
            hue = 16 + q * 16;
            sat = 14 + q * 16;
            light = 3 + Math.pow(q, 1.6) * 10;
        } else {
            hue = 10 + q * 32;
            sat = 24 + q * 46;
            /* Свет растёт нелинейно: светятся только тонкие ветви */
            light = 4 + Math.pow(q, 1.9) * 62;
        }

        ctx.strokeStyle = SS.hsl(hue, sat, light, isReflection ? 0.65 : 1);
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x, y);
        /* Ветвь не прямая: квадратичная кривая даёт естественный изгиб */
        const mx = (x + nx) * 0.5 - Math.sin(a) * len * 0.11;
        const my = (y + ny) * 0.5 + Math.cos(a) * len * 0.11;
        ctx.quadraticCurveTo(mx, my, nx, ny);
        ctx.stroke();

        /* Кончик: светящаяся точка. В отражении свечения нет —
         * в воде остаётся тусклое пятно. */
        if (depth <= 1) {
            if (isReflection) {
                ctx.fillStyle = 'rgba(255,170,110,0.18)';
                ctx.beginPath();
                ctx.arc(nx, ny, 1.5, 0, SS.TAU);
                ctx.fill();
            } else {
                const pulse = 0.55 + 0.45 * Math.sin(t * 1.6 + node.phase * 3.1);
                SS.glow(ctx, nx, ny, 7 + pulse * 4, 'rgba(255,190,120,1)', 0.16 + pulse * 0.16);
                ctx.fillStyle = 'rgba(255,242,210,' + (0.45 + pulse * 0.45).toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(nx, ny, 1.5 + pulse * 0.8, 0, SS.TAU);
                ctx.fill();
            }
            return;
        }

        const k = node.kids.length;
        for (let i = 0; i < k; i++) {
            const kid = node.kids[i];
            const side = k === 1 ? 1 : i - (k - 1) * 0.5;
            /* Дочерняя ветвь: к родительскому направлению добавляется
             * раскрытие. Тропизм мягкий — тянет к свету, но не выпрямляет
             * ветвь в спицу. */
            let childAng = a + side * node.spread + node.bias * side;
            const up = -Math.PI / 2;
            let dev = childAng - up;
            while (dev > Math.PI) dev -= SS.TAU;
            while (dev < -Math.PI) dev += SS.TAU;
            childAng = up + dev * 0.93;

            const childLen = len * node.ratio
                * (side < 0 ? kid.skew : 2 - kid.skew)
                * (0.97 + Math.sin(t * 0.7 + kid.phase) * 0.02);
            this.walk(s, kid, nx, ny, childAng, childLen, depth - 1,
                wind, t, isReflection, pBase);
        }
    },

    /** Круги на воде: расходятся от ствола, гаснут к берегу. */
    drawRings(s, dt) {
        const { ctx, w, h } = s;
        const waterY = s.rootY + Math.min(w, h) * 0.014;

        ctx.save();
        for (let i = 0; i < s.rings.length; i++) {
            const ring = s.rings[i];
            ring.r += ring.speed * Math.min(w, h) * dt;
            if (ring.r > ring.max) ring.r = 0;

            const p = ring.r / ring.max;
            const alpha = Math.sin(Math.PI * p) * 0.22;
            if (alpha < 0.01) continue;

            ctx.strokeStyle = 'rgba(255,205,165,' + alpha.toFixed(3) + ')';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            /* Круг на воде в перспективе — эллипс */
            ctx.ellipse(s.rootX, waterY + Math.min(w, h) * 0.034 * p,
                ring.r, ring.r * 0.072, 0, 0, SS.TAU);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Споры: точки света, опускаются и мерцают. */
    drawSpores(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.spores.length; i++) {
            const sp = s.spores[i];
            const y = ((sp.y + t * sp.vy) % 1) * h;
            const x = sp.x * w + Math.sin(t * 0.4 + sp.phase) * w * 0.02;
            const a = 0.16 + 0.40 * (0.5 + 0.5 * Math.sin(t * sp.speed + sp.phase));

            ctx.fillStyle = 'rgba(255,208,150,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, sp.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
