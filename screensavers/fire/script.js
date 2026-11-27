/* Fire — костёр в ночном лесу.
 *
 * Прежняя версия пускала частицы снизу вверх и у каждого кадра
 * затухала весь экран. Получалась стена искр без источника.
 *
 * Здесь огонь привязан к очагу. Поленница лежит на земле: брёвна,
 * угли между ними, зола. Пламя растёт из углей — не из ниоткуда.
 *
 * Три физических вещи делают огонь огнём.
 *
 * Первое: пламя — конвективный столб. Нагретый газ легче холодного,
 * поэтому он поднимается, а на его место приходит воздух с боков.
 * Отсюда узкое основание и расширение вверх: язык пламени сужается
 * к низу, а не к верху. Если рисовать конус остриём вверх — получается
 * ёлка, а не огонь.
 *
 * Второе: вихревое движение. Поднимающийся газ закручивается в
 * вихри — их видно как завитки на краю пламени. Поэтому каждая
 * частица пламени качается по синусоиде, у которой амплитуда растёт
 * с высотой: у основания пламя стоит ровно, вверху его треплет.
 *
 * Третье: цвет по температуре, а не по случайности. Внизу пламени
 * самое горячее — бело-жёлтое; выше газ остывает и краснеет; на самом
 * верху — тёмно-красный дым. Плюс в основании синеватое ядро: туда
 * приходит кислород, и там горит самое жаркое.
 *
 * Слои: ночное небо → луна и звёзды → дальний лес → земля и зола →
 * очаг с углями → пламя → искры и угольки → дым → световой ореол →
 * отблеск на земле → виньетка.
 */
SS.start({
    title: 'Fire',

    init(s) {
        s.rnd = SS.rng(9001);
        s.noise = SS.makeNoise(3141);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const r = s.rnd;

        /* Очаг: чуть левее центра — симметрия скучна */
        s.heart = {
            x: w * (0.46 + r() * 0.06),
            y: h * 0.815
        };

        /* Поленница: брёвна лежат под углом друг к другу, как их
         * действительно кладут — два внизу, два поперёк сверху.
         * Лучше — шалашом: брёвна сходятся к центру костра, поэтому
         * огонь горит в их средоточии, а не над плоским настилом. */
        s.logs = [
            { ang: -0.30, len: 0.19, th: 0.021, y: 0.014, shade: 0 },
            { ang: 0.29, len: 0.18, th: 0.020, y: 0.014, shade: 1 },
            { ang: -0.10, len: 0.16, th: 0.018, y: 0.000, shade: 2 },
            { ang: 0.13, len: 0.155, th: 0.017, y: -0.004, shade: 3 },
            { ang: -0.52, len: 0.15, th: 0.015, y: -0.016, shade: 1 },
            { ang: 0.50, len: 0.145, th: 0.015, y: -0.016, shade: 0 }
        ];

        /* Угли: раскалённые точки между брёвнами, каждая дышит своим
         * ритмом — угли тлеют неравномерно */
        s.embers = [];
        for (let i = 0; i < 40; i++) {
            const spread = Math.min(w, h) * 0.10;
            s.embers.push({
                x: s.heart.x + (r() - 0.5) * spread * 2.0,
                y: s.heart.y + (r() - 0.3) * spread * 0.35,
                rad: 1.5 + r() * 5.5,
                ph: r() * SS.TAU,
                sp: 0.5 + r() * 1.8,
                base: 0.35 + r() * 0.5
            });
        }

        /* Искры: то, что реально летит вверх. Отдельная популяция
         * с собственными жизнями — иначе огонь и искры сливаются
         * в одно пятно. */
        s.sparks = [];
        for (let i = 0; i < 90; i++) {
            s.sparks.push(this.newSpark(s, true));
        }

        /* Дым: крупные медленные клубы над огнём */
        s.smoke = [];
        for (let i = 0; i < 26; i++) {
            s.smoke.push({
                x: s.heart.x + (r() - 0.5) * w * 0.10,
                y: s.heart.y - h * (0.12 + r() * 0.40),
                rad: Math.min(w, h) * (0.05 + r() * 0.10),
                a: 0.03 + r() * 0.055,
                vy: -Math.min(w, h) * (0.008 + r() * 0.020),
                vx: (r() - 0.5) * Math.min(w, h) * 0.005,
                ph: r() * SS.TAU,
                sp: 0.2 + r() * 0.5
            });
        }

        /* Дальний лес: силуэты елей на фоне неба */
        s.trees = [];
        for (let i = 0; i < 26; i++) {
            s.trees.push({
                x: (i + 0.5 + (r() - 0.5) * 0.8) / 26 * w * 1.1 - w * 0.05,
                size: h * (0.10 + r() * 0.16),
                lean: (r() - 0.5) * 0.08,
                tiers: 4 + Math.floor(r() * 3),
                phase: r() * SS.TAU
            });
        }

        /* Звёзды */
        s.stars = [];
        for (let i = 0; i < 110; i++) {
            s.stars.push({
                x: r() * w,
                y: r() * h * 0.5,
                rad: 0.4 + r() * 1.2,
                a: 0.10 + r() * 0.5,
                ph: r() * SS.TAU,
                sp: 0.4 + r() * 1.6
            });
        }

        /* Дизеринг. Восемь бит на канал — это 256 ступеней, и на
         * плавном градиенте по тёмному фону каждая ступень видна как
         * кольцо или полоса. Мелкий шум поверх кадра разбивает
         * границы между ступенями, и глаз видит плавный переход.
         *
         * Шум только положительный и очень слабый (0..7 уровней):
         * в аддитивном режиме он подмешивает ровно столько, чтобы
         * сбить порог округления, но не поднимать чёрное. */
        const TILE = 128;
        const tile = document.createElement('canvas');
        tile.width = TILE;
        tile.height = TILE;
        const tctx = tile.getContext('2d');
        const img = tctx.createImageData(TILE, TILE);
        for (let i = 0; i < img.data.length; i += 4) {
            const v = Math.random() * 7;
            img.data[i] = v;
            img.data[i + 1] = v;
            img.data[i + 2] = v;
            img.data[i + 3] = 255;
        }
        tctx.putImageData(img, 0, 0);
        s.grain = s.ctx.createPattern(tile, 'repeat');
    },

    newSpark(s, initial) {
        const r = s.rnd;
        const spread = Math.min(s.w, s.h) * 0.075;
        return {
            x: s.heart.x + (r() - 0.5) * spread * 2,
            y: initial ? s.heart.y - r() * s.h * 0.45 : s.heart.y - r() * s.h * 0.03,
            /* Скорость вверх: восходящий поток подхватывает искру */
            vy: -Math.min(s.w, s.h) * (0.10 + r() * 0.28),
            vx: (r() - 0.5) * Math.min(s.w, s.h) * 0.05,
            size: 0.6 + Math.pow(r(), 2) * 2.2,
            life: 1,
            /* Искра гаснет за счёт теплоотдачи: чем меньше, тем быстрее */
            decay: 0.22 + r() * 0.55,
            ph: r() * SS.TAU,
            swayAmp: Math.min(s.w, s.h) * (0.006 + r() * 0.020),
            swaySp: 1.2 + r() * 2.6
        };
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* --- Небо: от почти чёрного сверху к тёплому у земли от огня --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#05060d');
        sky.addColorStop(0.30, '#0a0d1a');
        sky.addColorStop(0.58, '#141422');
        sky.addColorStop(0.76, '#241a1e');
        sky.addColorStop(1, '#0c0a0c');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        this.drawStars(s, t);

        /* --- Луна: тусклая, за лесом. Даёт холодный контрапункт
         * тёплому огню — без него кадр монохромный --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.80, h * 0.18, Math.min(w, h) * 0.28, 'rgba(150,180,240,0.85)', 0.09);
        ctx.restore();
        ctx.fillStyle = 'rgba(222,232,250,0.55)';
        ctx.beginPath();
        ctx.arc(w * 0.80, h * 0.18, Math.min(w, h) * 0.026, 0, SS.TAU);
        ctx.fill();

        /* --- Дальний лес --- */
        this.drawTrees(s, t);

        /* --- Земля: тёмная, но не чёрная — её подсвечивает очаг --- */
        this.drawGround(s, t);

        /* --- Поленница, потом угли поверх неё: угли лежат МЕЖДУ
         * брёвнами, поэтому рисуются после, а не до. --- */
        this.drawLogs(s, t);
        this.drawEmbers(s, t);

        /* --- Пламя: столб, растущий из углей --- */
        this.drawFlame(s, t);

        /* --- Искры --- */
        this.updateSparks(s, t, s.dt);

        /* --- Дым поверх пламени, но под светом --- */
        this.drawSmoke(s, t, s.dt);

        /* --- Световой ореол: главный источник тепла в кадре --- */
        this.drawFirelight(s, t);

        this.drawSparks(s, t);

        SS.vignette(ctx, w, h, 0.86);

        /* Дизеринг последним слоем: только так он разбивает ступени
         * во ВСЕХ градиентах кадра, включая пламя и ореол. Режим
         * lighter с почти чёрным шумом подмешивает по чуть-чуть. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = s.grain;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    },

    drawStars(s, t) {
        const { ctx } = s;
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = st.a * (0.5 + 0.5 * Math.sin(t * st.sp + st.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(210,225,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.rad, 0, SS.TAU);
            ctx.fill();
        }
    },

    drawTrees(s, t) {
        const { ctx, w, h } = s;
        const baseY = h * 0.72;

        for (let i = 0; i < s.trees.length; i++) {
            const tr = s.trees[i];
            const size = tr.size;
            const sway = Math.sin(t * 0.4 + tr.phase) * size * 0.008;

            ctx.save();
            ctx.translate(tr.x + sway, baseY);
            ctx.rotate(tr.lean);

            /* Деревья не чёрные: огонь подсвечивает их снизу. Чем
             * ближе к очагу по горизонтали, тем сильнее подсветка.
             * Подсвечиваем сами ярусы, а не прямоугольник за ними:
             * прямоугольник светил мимо силуэта и выдавал себя. */
            const dx = Math.abs(tr.x - s.heart.x) / w;
            const lit = Math.max(0, 1 - dx * 2.6);

            ctx.fillStyle = 'rgba(3,4,8,0.96)';
            for (let k = 0; k < tr.tiers; k++) {
                const p = k / (tr.tiers - 1);
                const y0 = -size * (0.10 + p * 0.82);
                const halfW = size * (0.26 - p * 0.19);
                const hTier = size * 0.26;

                ctx.beginPath();
                ctx.moveTo(0, y0 - hTier);
                ctx.lineTo(halfW, y0);
                ctx.lineTo(-halfW, y0);
                ctx.closePath();
                ctx.fill();

                /* Тёплая кромка на нижнем срезе яруса от огня */
                if (lit > 0.05) {
                    ctx.strokeStyle = 'rgba(255,140,55,' + (0.18 * lit).toFixed(3) + ')';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(-halfW, y0);
                    ctx.lineTo(halfW, y0);
                    ctx.stroke();
                }
            }
            ctx.restore();
        }
    },

    drawGround(s, t) {
        const { ctx, w, h } = s;
        const g = ctx.createLinearGradient(0, h * 0.70, 0, h);
        g.addColorStop(0, '#1a1410');
        g.addColorStop(0.35, '#120e0a');
        g.addColorStop(1, '#070505');
        ctx.fillStyle = g;
        ctx.fillRect(0, h * 0.70, w, h * 0.30);

        /* Кромка земли: трава и мелкий сор, освещённые снизу огнём.
         * Рисуем короткими штрихами по неровной линии. */
        ctx.save();
        const steps = 60;
        for (let i = 0; i < steps; i++) {
            const nx = i / steps;
            const x = nx * w;
            /* Огибающая: у очага земля выше, к краям уходит вниз */
            const dx = (nx - s.heart.x / w);
            const bump = Math.exp(-dx * dx * 9) * h * 0.010;
            const y = h * 0.722 - bump + Math.sin(nx * 31) * h * 0.002;

            const dxh = Math.abs(nx - s.heart.x / w);
            const lit = Math.max(0, 1 - dxh * 3.4);
            const bladeH = h * (0.006 + (i % 4) * 0.004);

            ctx.strokeStyle = lit > 0.02
                ? 'rgba(' + Math.round(120 + lit * 110) + ',' + Math.round(60 + lit * 60) + ',' + Math.round(25 + lit * 20) + ',' + (0.25 + lit * 0.5).toFixed(3) + ')'
                : 'rgba(30,26,22,0.6)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + Math.sin(i * 2.3) * 3, y - bladeH);
            ctx.stroke();
        }
        ctx.restore();
    },

    /* Поленница: брёвна тёмные сверху и раскалённые снизу. Именно
     * переход от горящего низа к холодному верху читается как «дрова». */
    drawLogs(s, t) {
        const { ctx, w, h } = s;
        const sc = Math.min(w, h);

        for (let i = 0; i < s.logs.length; i++) {
            const lg = s.logs[i];
            const len = lg.len * sc * 1.5;
            const th = lg.th * sc;
            const cx = s.heart.x;
            const cy = s.heart.y + lg.y * sc;

            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(lg.ang);
            ctx.translate(-len * 0.5, 0);

            /* Тело бревна: цилиндр. Верх — тёмный, низ — раскалён.
             * Линейный градиент по толщине даёт объём без фильтров. */
            const g = ctx.createLinearGradient(0, -th * 0.5, 0, th * 0.5);
            g.addColorStop(0, '#2a1e16');
            g.addColorStop(0.35, '#3a2418');
            g.addColorStop(0.62, '#7a2f0d');
            g.addColorStop(0.85, '#c05a12');
            g.addColorStop(1, '#e89018');
            ctx.fillStyle = g;
            /* Бревно — не цилиндр с плоскими торцами, а сужающийся к
             * концам обрубок: у настоящего полена tapered ствол. */
            ctx.beginPath();
            ctx.moveTo(0, -th * 0.36);
            ctx.quadraticCurveTo(len * 0.5, -th * 0.62, len, -th * 0.30);
            ctx.lineTo(len, th * 0.30);
            ctx.quadraticCurveTo(len * 0.5, th * 0.62, 0, th * 0.36);
            ctx.closePath();
            ctx.fill();

            /* Трещины: уголь растрескивается, из щелей идёт жар */
            const cracks = 3 + (lg.shade % 2);
            for (let k = 0; k < cracks; k++) {
                const p = (k + 0.5) / cracks;
                const cx2 = len * p + Math.sin(k * 4.1) * len * 0.03;
                ctx.strokeStyle = 'rgba(255,' + (150 + (k % 2) * 60) + ',60,' +
                    (0.35 + 0.35 * Math.sin(t * 2.4 + k + i * 2)).toFixed(3) + ')';
                ctx.lineWidth = Math.max(0.8, th * 0.09);
                ctx.beginPath();
                ctx.moveTo(cx2, -th * 0.15);
                ctx.lineTo(cx2 + th * 0.3, th * 0.25);
                ctx.stroke();
            }

            /* Торцы: срез бревна светлее и с годовыми кольцами */
            ctx.fillStyle = '#4a3324';
            ctx.beginPath();
            ctx.ellipse(len, 0, th * 0.22, th * 0.30, 0, 0, SS.TAU);
            ctx.fill();
            ctx.fillStyle = 'rgba(20,14,10,0.55)';
            for (let k = 1; k <= 2; k++) {
                ctx.beginPath();
                ctx.ellipse(len, 0, th * 0.22 * (k / 3), th * 0.30 * (k / 3), 0, 0, SS.TAU);
                ctx.fill();
            }

            ctx.restore();
        }
    },

    /* Угли: тлеющие точки между брёвнами. Каждый уголь дышит — тление
     * неравномерно, где-то прорвался воздух, где-то зола осела. */
    drawEmbers(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.embers.length; i++) {
            const e = s.embers[i];
            const pulse = 0.45 + 0.55 * Math.sin(t * e.sp + e.ph);
            const a = e.base * pulse;
            if (a < 0.05) continue;

            /* Два слоя: ореол и ядро. Ядро белое — раскалённый уголь
             * не красный, он жёлто-белый в точке горения. */
            SS.glow(ctx, e.x, e.y, e.rad * 4.5, 'rgba(255,110,30,0.9)', a * 0.30);
            ctx.fillStyle = 'rgba(255,' + Math.round(180 + pulse * 60) + ',' + Math.round(90 + pulse * 100) + ',' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(e.x, e.y, e.rad * (0.8 + pulse * 0.3), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* Пламя: конвективный столб. Основание узкое, кверху расширяется.
     *
     * Рисуем слоями от холодного к горячему: внешнее тёмно-красное
     * облако, внутри оранжевое, в сердцевине жёлто-белое, у самого
     * основания — синеватое ядро (там больше кислорода).
     *
     * Каждый слой — цепочка кругов, поднимающихся вдоль центральной
     * оси. Смещение по синусоиде с растущей кверху амплитудой даёт
     * завихрения: пламя не стоит, его треплет. */
    drawFlame(s, t) {
        const { ctx, w, h } = s;
        const sc = Math.min(w, h);
        const fh = h * 0.44;              // полная высота пламени
        const baseR = sc * 0.155;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Слои: от внешнего холодного к внутреннему горячему.
         * k — доля высоты, на которую достаёт слой (внутренние короче). */
        const layers = [
            { w: 1.50, k: 1.00, hue: 14, sat: 92, lit: 40, a: 0.085 },
            { w: 1.12, k: 0.84, hue: 24, sat: 95, lit: 52, a: 0.095 },
            { w: 0.78, k: 0.66, hue: 36, sat: 100, lit: 64, a: 0.10 },
            { w: 0.48, k: 0.48, hue: 48, sat: 100, lit: 78, a: 0.095 },
            { w: 0.25, k: 0.31, hue: 55, sat: 95, lit: 91, a: 0.10 }
        ];

        for (let L = 0; L < layers.length; L++) {
            const ly = layers[L];

            /* Число пятен в цепочке: мелкий шаг нужен, чтобы края
             * соседних пятен перекрывались и не читались отдельными
             * дугами (16 пятен давали видимые кольца на тёмном небе). */
            const N = 26;
            for (let i = 0; i < N; i++) {
                const p = i / (N - 1);
                /* Высота вдоль пламени: доля слоя */
                const t01 = Math.pow(p, 0.92);

                /* Ширина: у костра пламя широкое в основании и сужается
                 * к языкам. Обратный конус (узко внизу, широко вверху)
                 * даёт ёлку, а не огонь.
                 *
                 * Модуляция двумя долями: живое пламя распадается на
                 * отдельные языки, а не идёт сплошным яйцом. Каждый
                 * язык колеблется в своей фазе. */
                const narrow = Math.pow(1 - t01 * 0.94, 0.62);
                const tongue = 0.62 + 0.38 * Math.abs(
                    Math.sin(t01 * 5.4 - t * 1.9 + L * 1.3) *
                    Math.sin(t01 * 2.7 + t * 0.7 + L * 2.1)
                );
                const widthHere = baseR * ly.w * narrow * tongue;

                /* Горизонтальное смещение: турбулентность растёт с
                 * высотой — снизу пламя стоит ровно */
                const turb = Math.sin(t * 2.1 + t01 * 6.2 + L * 1.7) * 0.55 +
                    Math.sin(t * 3.7 - t01 * 9.1 + L * 3.3) * 0.30;
                const dx = turb * baseR * 0.60 * t01 * t01;

                /* Вертикальное «дыхание» — пламя то вытягивается,
                 * то приседает целиком */
                const breathe = 1 + Math.sin(t * 0.9 + L * 0.6) * 0.045;

                const y = s.heart.y - h * 0.02 - t01 * ly.k * fh * breathe;
                const x = s.heart.x + dx;

                /* Пятна перекрываются, поэтому альфу делим на корень
                 * из числа пятен — иначе сумма выжигает всё в белое */
                const a = ly.a * (1 - t01 * 0.55);
                const rad = widthHere * (1.02 + t01 * 0.42);
                if (rad < 0.5) continue;

                const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
                /* Профиль близок к гауссову: шесть стопов по кривой
                 * exp(-x²). У двух-трёх стопов край пятна обрывается
                 * ступенью, и в аддитивном режиме ступени соседних
                 * пятен складываются в кольца. */
                g.addColorStop(0.00, SS.hsl(ly.hue, ly.sat, ly.lit, a));
                g.addColorStop(0.22, SS.hsl(ly.hue + 2, ly.sat, ly.lit - 3, a * 0.93));
                g.addColorStop(0.42, SS.hsl(ly.hue + 3, ly.sat, ly.lit - 6, a * 0.74));
                g.addColorStop(0.62, SS.hsl(ly.hue + 5, ly.sat, ly.lit - 9, a * 0.47));
                g.addColorStop(0.82, SS.hsl(ly.hue + 7, ly.sat, ly.lit - 12, a * 0.20));
                g.addColorStop(1.00, SS.hsl(ly.hue + 9, ly.sat, ly.lit - 16, 0));
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(x, y, rad, 0, SS.TAU);
                ctx.fill();
            }
        }

        /* Синее ядро у основания: сюда приходит кислород, здесь самое
         * жаркое горение. Оно маленькое и не спорит с жёлтым пламенем. */
        for (let i = 0; i < 8; i++) {
            const p = i / 7;
            const y = s.heart.y - h * 0.005 - p * fh * 0.13;
            const rad = baseR * 0.34 * (1 - p * 0.5);
            const a = 0.10 * (1 - p * 0.7);
            const g = ctx.createRadialGradient(s.heart.x, y, 0, s.heart.x, y, rad);
            g.addColorStop(0, 'rgba(120,190,255,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(60,120,255,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(s.heart.x, y, rad, 0, SS.TAU);
            ctx.fill();
        }

        ctx.restore();
    },

    updateSparks(s, t, dt) {
        const { w, h } = s;
        for (let i = 0; i < s.sparks.length; i++) {
            const sp = s.sparks[i];

            /* Восходящий поток ослабевает с высотой — искра замедляется */
            sp.vy += h * 0.05 * dt;

            /* Вихрь: искру сносит вбок тем сильнее, чем выше она поднялась */
            const height01 = Math.max(0, (s.heart.y - sp.y) / (h * 0.6));
            sp.x += (sp.vx + Math.sin(t * sp.swaySp + sp.ph) * sp.swayAmp * height01 * 6) * dt;
            sp.y += sp.vy * dt;

            /* Теплоотдача: искра гаснет тем быстрее, чем она меньше */
            sp.life -= sp.decay * dt;

            /* Погасла или ушла за верх — новый уголь отправил искру */
            if (sp.life <= 0 || sp.y < -h * 0.05) {
                s.sparks[i] = this.newSpark(s, false);
            }
        }
    },

    drawSparks(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const sp = s.sparks[i];
            if (sp.life <= 0.02) continue;

            /* Остывающая искра меняет цвет: бело-жёлтая → оранжевая →
             * тёмно-красная. Это и есть «гаснет», а не «исчезает». */
            const heat = sp.life;
            const hue = 18 + heat * 34;
            const lit = 40 + heat * 50;
            const a = Math.min(1, heat * 1.6);

            ctx.fillStyle = SS.hsl(hue, 100, lit, a);
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, sp.size * (0.6 + heat * 0.6), 0, SS.TAU);
            ctx.fill();

            /* У яркой искры есть короткий хвост по направлению движения */
            if (heat > 0.55) {
                ctx.strokeStyle = SS.hsl(hue, 100, lit, a * 0.35);
                ctx.lineWidth = sp.size * 0.9;
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(sp.x, sp.y);
                ctx.lineTo(sp.x - sp.vx * 0.05, sp.y - sp.vy * 0.05);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    drawSmoke(s, t, dt) {
        const { ctx, h } = s;
        ctx.save();
        for (let i = 0; i < s.smoke.length; i++) {
            const sm = s.smoke[i];
            sm.x += (sm.vx + Math.sin(t * sm.sp + sm.ph) * 2) * dt;
            sm.y += sm.vy * dt;
            /* Клуб поднимается и расширяется: газ расходится в воздухе.
             * vy отрицательный, поэтому модуль: без него радиус
             * уходил в минус и createRadialGradient падал. */
            sm.rad += Math.abs(sm.vy) * dt * 1.6;

            /* Ушёл высоко — рождается заново у огня */
            if (sm.y < -sm.rad || sm.y < h * 0.10) {
                sm.y = s.heart.y - h * (0.10 + Math.random() * 0.05);
                sm.x = s.heart.x + (Math.random() - 0.5) * s.w * 0.06;
                sm.rad = Math.min(s.w, s.h) * (0.04 + Math.random() * 0.05);
            }

            /* Дым светится снизу: у огня он тёплый, выше — холодный серый.
             *
             * Градиент с ГЛАДКИМ профилем и без ровной середины: резкая
             * граница между стопами давала в кадре муар из концентрических
             * колец на каждой сфере. */
            const warm = Math.max(0, Math.min(1, (s.heart.y - sm.y) / (h * 0.45)));
            const g = ctx.createRadialGradient(sm.x, sm.y, 0, sm.x, sm.y, sm.rad);
            const c0 = warm > 0.45 ? 'rgba(120,72,44,' : 'rgba(74,64,70,';
            const a0 = sm.a * (warm > 0.45 ? 0.55 : 0.85);
            g.addColorStop(0, c0 + (a0 * 0.45).toFixed(3) + ')');
            g.addColorStop(0.35, c0 + (a0 * 0.30).toFixed(3) + ')');
            g.addColorStop(0.7, c0 + (a0 * 0.09).toFixed(3) + ')');
            g.addColorStop(1, c0 + '0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(sm.x, sm.y, sm.rad, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* Световой ореол. Главное в огне — не сам огонь, а то, как он
     * освещает всё вокруг: землю, воздух, стволы. */
    drawFirelight(s, t) {
        const { ctx, w, h } = s;
        const sc = Math.min(w, h);
        const breath = 0.88 + 0.12 * Math.sin(t * 1.5) + 0.04 * Math.sin(t * 3.9);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Воздух: широкая тёплая дымка вокруг очага.
         * Ореол слабый и очень широкий: яркий близкий круг читался
         * как нимб, а не как свечение воздуха. */
        SS.glow(ctx, s.heart.x, s.heart.y - sc * 0.16, sc * 1.05,
            'rgba(255,120,30,0.95)', 0.075 * breath);
        SS.glow(ctx, s.heart.x, s.heart.y - sc * 0.08, sc * 0.46,
            'rgba(255,158,55,1)', 0.10 * breath);

        /* Отблеск на земле: свет ложится пятном, вытянутым к зрителю —
         * так падает свет от низкого источника */
        const g = ctx.createRadialGradient(
            s.heart.x, s.heart.y, 0,
            s.heart.x, s.heart.y, sc * 0.55
        );
        g.addColorStop(0, 'rgba(255,140,45,' + (0.26 * breath).toFixed(3) + ')');
        g.addColorStop(0.35, 'rgba(220,100,30,' + (0.12 * breath).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(180,70,20,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(s.heart.x, s.heart.y + sc * 0.02,
            sc * 0.55, sc * 0.16, 0, 0, SS.TAU);
        ctx.fill();

        ctx.restore();
    }
});
