/* Spiral — галактика из спиральных рукавов, светящихся пылью.
 *
 * Идея прежней версии — точки вдоль архимедовой спирали — сохранена,
 * но теперь каждая точка живёт в настоящей спиральной галактике:
 * четыре рукава, логарифмическая спираль вместо архимедовой,
 * рассеянное ядро и тёмная пыль между рукавами.
 *
 * Логарифмическая спираль r = a·e^(bθ) — так закручиваются реальные
 * галактики: угол наклона рукава к окружности постоянен, поэтому
 * рукав не «раскручивается» к краю, а остаётся одинаково закрученным.
 * Архимедова спираль (r пропорционален θ) даёт «улитку», не галактику.
 *
 * Разница яркостей — главное: в центре плотно и ярко, к краю рукава
 * распадаются на отдельные звёзды. Поэтому плотность точек падает
 * экспоненциально, а не линейно.
 *
 * Дифференциальное вращение: внутренние области оборачиваются быстрее
 * внешних (v ∝ const, ω ∝ 1/r). Поэтому рукава со временем «наматываются»,
 * и на длинном цикле сцена дышит, а не крутится как жёсткий диск.
 *
 * Слои: тёмный фон с далёкими звёздами → внешнее гало → тёмные пылевые
 * полосы → рукава (дальняя сторона) → ядро → рукава (передняя сторона) →
 * молодые звёзды в рукавах → блик ядра → виньетка.
 */
SS.start({
    title: 'Spiral',

    init(s) {
        s.rnd = SS.rng(1337);
        s.noise = SS.makeNoise(555);

        /* Три палитры для трёх сортов звёзд: горячая голубая молодёжь
         * в рукавах, тёплые старые в ядре, облака HII — розовые */
        s.hues = {
            young: 205,
            mid: 195,
            old: 42,
            nebula: 320
        };

        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const r = s.rnd;

        /* Центр чуть выше середины: так кадр не делится пополам */
        s.cx = w * 0.5;
        s.cy = h * 0.48;
        s.R = Math.min(w, h) * 0.46;

        /* --- Звёзды рукавов ---
         * Для каждой звезды выбираем рукав, затем параметр вдоль рукава
         * и поперечное отклонение. Ядро гауссово — так рукав имеет
         * плотную середину и размытые края, как настоящее облако. */
        s.arms = 4;
        s.stars = [];
        const count = 2200;
        for (let i = 0; i < count; i++) {
            /* Вдоль рукава: распределение с упором на середину диска.
             * pow(r, 0.78) даёт больше звёзд во внутренних областях. */
            const u = Math.pow(r(), 0.78);
            const arm = Math.floor(r() * s.arms);
            /* Поперечное отклонение: гауссово через сумму трёх
             * равномерных — дёшево и без хвостов-выбросов.
             * σ ≈ 0.55 — широкий рукав, а не натянутая нить. */
            const spread = (r() + r() + r() - 1.5) * 1.05;
            /* Часть звёзд вне рукавов: диск не состоит из одних рукавов */
            const loose = r() < 0.30;

            s.stars.push({
                u: u,
                arm: arm,
                spread: loose ? (r() - 0.5) * 5.0 : spread,
                /* Молодая звезда ярко-голубая и крупная, старая — мелкая */
                young: r() < 0.45,
                size: 0.28 + Math.pow(r(), 2.6) * 1.9,
                a: 0.20 + r() * 0.60,
                ph: r() * SS.TAU,
                twinkle: 0.6 + r() * 2.4
            });
        }

        /* --- Ядро: плотное скопление старых жёлтых звёзд --- */
        s.core = [];
        for (let i = 0; i < 260; i++) {
            const ang = r() * SS.TAU;
            /* Радиус с сильным сжатием к центру */
            const rad = Math.pow(r(), 2.6);
            s.core.push({
                ang: ang,
                rad: rad,
                size: 0.5 + Math.pow(r(), 1.8) * 2.2,
                a: 0.3 + r() * 0.6,
                ph: r() * SS.TAU
            });
        }

        /* --- Тёмные пылевые полосы: ложатся по внутреннему краю рукава
         * и закрывают часть света. Именно они дают «полосатость» галактики. --- */
        s.dust = [];
        for (let i = 0; i < 420; i++) {
            const u = Math.pow(r(), 0.7);
            s.dust.push({
                u: u,
                arm: Math.floor(r() * s.arms),
                spread: -0.13 + (r() - 0.5) * 0.30,
                w: 4 + r() * 26,
                a: 0.10 + r() * 0.30
            });
        }

        /* --- Облака HII: розовые пятна ионизированного водорода вдоль
         * рукавов, где идёт звездообразование --- */
        s.nebulae = [];
        for (let i = 0; i < 34; i++) {
            s.nebulae.push({
                u: 0.18 + Math.pow(r(), 0.8) * 0.82,
                arm: Math.floor(r() * s.arms),
                spread: (r() - 0.5) * 0.34,
                rad: s.R * (0.018 + r() * 0.040),
                a: 0.11 + r() * 0.18,
                ph: r() * SS.TAU
            });
        }

        /* --- Далекие фоновые звёзды, не связанные с галактикой --- */
        s.field = [];
        for (let i = 0; i < 260; i++) {
            s.field.push({
                x: r() * w,
                y: r() * h,
                size: 0.4 + r() * 1.1,
                a: 0.08 + r() * 0.42,
                ph: r() * SS.TAU,
                sp: 0.5 + r() * 2
            });
        }
    },

    /* Точка на логарифмической спирали. u ∈ [0,1] — вдоль рукава,
     * spread — поперёк (в долях радиуса). Возвращает экранные координаты.
     *
     * Сплющивание диска делает трансформация контекста в frame(), поэтому
     * здесь координаты круглые: иначе сжатие применилось бы дважды и
     * звёзды разъехались бы с подсветкой рукавов. */
    armPoint(s, u, arm, spread, spin) {
        /* b задаёт закрутку: чем больше b, тем туже рукав.
         * 0.42 — примерно как у M51, не слишком туго, не слишком рыхло. */
        const b = 0.42;
        const ang = (arm / s.arms) * SS.TAU + Math.log(1 + u * 9) / b + spin;
        const rad = (0.035 + u * 0.965) * s.R;

        /* Поперёк рукава: сдвиг по нормали к радиусу */
        const off = spread * s.R * 0.13;
        return {
            x: s.cx + Math.cos(ang) * rad - Math.sin(ang) * off,
            y: s.cy + Math.sin(ang) * rad + Math.cos(ang) * off,
            rad: rad,
            ang: ang
        };
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* --- Фон: глубокий космос, чуть холоднее к краям --- */
        const bg = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#0d1024');
        bg.addColorStop(0.35, '#080a18');
        bg.addColorStop(0.7, '#04050d');
        bg.addColorStop(1, '#010206');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawField(s, t);

        /* Дифференциальное вращение: угловая скорость падает с
         * радиусом, поэтому рукава со временем наматываются.
         * Оборачиваем медленно — 100 с на внутренний оборот. */
        const spin = t * 0.045;
        const breath = 0.94 + 0.06 * Math.sin(t * 0.19);

        /* Внешнее гало: очень слабое свечение диска до того, как в нём
         * появились звёзды */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const halo = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, s.R * 1.35);
        halo.addColorStop(0, 'rgba(120,145,215,0.16)');
        halo.addColorStop(0.35, 'rgba(90,110,180,0.09)');
        halo.addColorStop(0.7, 'rgba(50,65,120,0.04)');
        halo.addColorStop(1, 'rgba(20,30,60,0)');
        ctx.fillStyle = halo;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* Галактика эллиптична: сжимаем по вертикали, чтобы диск лежал
         * под углом к наблюдателю. Всё остальное рисуем в этих координатах. */
        ctx.save();
        ctx.translate(s.cx, s.cy);
        ctx.scale(1, 0.55);
        ctx.translate(-s.cx, -s.cy);

        this.drawArmGlow(s, spin, t);
        this.drawDust(s, spin, t);
        this.drawNebulae(s, spin, t, breath);

        /* Дальняя сторона рукавов — позади ядра */
        this.drawStars(s, spin, t, false);
        this.drawCore(s, t, breath);
        this.drawStars(s, spin, t, true);

        ctx.restore();

        /* --- Яркое ядро галактики: уже без сжатия, оно круглое --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.cx, s.cy, s.R * 1.15, 'rgba(120,140,220,0.9)', 0.10 * breath);
        SS.glow(ctx, s.cx, s.cy, s.R * 0.46, 'rgba(220,205,255,0.95)', 0.16 * breath);
        SS.glow(ctx, s.cx, s.cy, s.R * 0.17, 'rgba(255,248,230,1)', 0.55 * breath);
        SS.glow(ctx, s.cx, s.cy, s.R * 0.055, 'rgba(255,255,255,1)', 0.92 * breath);
        ctx.restore();

        /* Луч через ядро: очень слабая горизонтальная полоса — так
         * снимают яркие ядра на длинной выдержке */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const spike = ctx.createLinearGradient(s.cx - s.R * 0.9, 0, s.cx + s.R * 0.9, 0);
        spike.addColorStop(0, 'rgba(200,215,255,0)');
        spike.addColorStop(0.5, 'rgba(230,235,255,0.10)');
        spike.addColorStop(1, 'rgba(200,215,255,0)');
        ctx.fillStyle = spike;
        ctx.fillRect(s.cx - s.R * 0.9, s.cy - h * 0.0035, s.R * 1.8, h * 0.007);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.9);
    },

    drawField(s, t) {
        const { ctx } = s;
        for (let i = 0; i < s.field.length; i++) {
            const f = s.field[i];
            const a = f.a * (0.55 + 0.45 * Math.sin(t * f.sp + f.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(216,228,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.size, 0, SS.TAU);
            ctx.fill();
        }
    },

    /* Звёзды рукавов. Рисуем пакетами по цвету: одно состояние ctx на
     * группу вместо одного на звезду — иначе 1500 смен fillStyle
     * в кадре бьют по производительности. */
    drawStars(s, spin, t, _front) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const young = [];
        const old = [];

        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const p = this.armPoint(s, st.u, st.arm, st.spread, spin);

            /* Мерцание: мелкая звезда мигает заметнее крупной — у неё
             * меньше света, и шум атмосферы «съедает» её чаще */
            const tw = 0.6 + 0.4 * Math.sin(t * st.twinkle + st.ph);
            const a = st.a * tw;
            if (a < 0.03) continue;

            (st.young ? young : old).push(p.x, p.y, st.size, a);
        }

        /* Молодые — синевато-белые, старые — желтоватые.
         *
         * Один beginPath на группу, а не на звезду: заливка сотен
         * отдельных путей — основная стоимость кадра. Собираем все
         * круги группы в один путь и заливаем одним вызовом. */
        for (let k = 0; k < 2; k++) {
            const arr = k === 0 ? young : old;
            const hue = k === 0 ? s.hues.young : s.hues.old;
            const sat = k === 0 ? 65 : 38;
            const lit = k === 0 ? 76 : 82;

            /* Альфа у звёзд разная, поэтому группируем ещё по яркости:
             * три ступени вместо персональной альфы. Разница на глаз
             * не видна, вызовов становится в разы меньше. */
            for (let band = 0; band < 3; band++) {
                const lo = band / 3;
                const hi = (band + 1) / 3;
                ctx.fillStyle = SS.hsl(hue, sat, lit, (lo + hi) * 0.5);

                ctx.beginPath();
                let any = false;
                for (let i = 0; i < arr.length; i += 4) {
                    const a = arr[i + 3];
                    if (a < lo || a >= hi) continue;
                    const x = arr[i];
                    const y = arr[i + 1];
                    const size = arr[i + 2];
                    ctx.moveTo(x + size, y);
                    ctx.arc(x, y, size, 0, SS.TAU);
                    any = true;
                }
                if (any) ctx.fill();
            }
        }
        ctx.restore();
    },

    drawCore(s, t, breath) {
        const { ctx } = s;

        /* Ядро: плотное ядро старых звёзд. Цвет тёплый — в старых
         * звёздах уже нет массивных голубых гигантов. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.core.length; i++) {
            const c = s.core[i];
            const ang = c.ang + t * 0.02;
            const rad = c.rad * s.R * 0.32;
            const x = s.cx + Math.cos(ang) * rad;
            const y = s.cy + Math.sin(ang) * rad * 0.55;

            const tw = 0.65 + 0.35 * Math.sin(t * 1.5 + c.ph);
            const a = c.a * tw * breath;
            if (a < 0.03) continue;

            ctx.fillStyle = SS.hsl(s.hues.old, 30, 84, a);
            ctx.beginPath();
            ctx.arc(x, y, c.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* Светящееся тело рукавов. Звёздные точки без него читаются как
     * конфетти: в настоящей галактике рукав — сплошное облако
     * неразрешённых звёзд, в котором отдельные звёзды только искрят.
     *
     * Рисуем цепочкой мягких пятен, а не штрихом: у линии постоянная
     * толщина, и рукав выглядит натянутой проволокой. Пятна с шагом
     * меньше своего радиуса сливаются в облако с естественным
     * утолщением к середине диска. */
    drawArmGlow(s, spin, t) {
        const { ctx } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Сэмплов немного, но радиус пятна втрое больше шага: цепочка
         * сливается в сплошной рукав. Штрих с широкой линией давал
         * «рельсы» — на закручивающейся дуге края штриха расходятся. */
        const SAMPLES = 13;
        for (let arm = 0; arm < s.arms; arm++) {
            for (let i = 0; i <= SAMPLES; i++) {
                const u = Math.pow(i / SAMPLES, 0.92);
                const p = this.armPoint(s, u, arm, 0, spin);

                const rad = s.R * (0.10 + u * 0.19);
                const a = 0.155 * (1 - u * 0.58);

                const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
                g.addColorStop(0, SS.hsl(212, 62, 68, a));
                g.addColorStop(0.40, SS.hsl(207, 58, 60, a * 0.62));
                g.addColorStop(0.72, SS.hsl(202, 50, 54, a * 0.26));
                g.addColorStop(1, SS.hsl(198, 44, 48, 0));
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(p.x, p.y, rad, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /* Пыль: тёмные пятна, лежащие по внутреннему краю рукава. Рисуем
     * обычным режимом (не lighter) — пыль именно заслоняет свет. */
    drawDust(s, spin, t) {
        const { ctx } = s;
        ctx.save();
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const p = this.armPoint(s, d.u, d.arm, d.spread, spin);
            const a = d.a * (0.7 + 0.3 * Math.sin(t * 0.5 + i));
            if (a < 0.02) continue;

            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, d.w);
            g.addColorStop(0, 'rgba(6,7,14,' + a.toFixed(3) + ')');
            g.addColorStop(0.6, 'rgba(6,7,14,' + (a * 0.5).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(6,7,14,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(p.x, p.y, d.w, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawNebulae(s, spin, t, breath) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.nebulae.length; i++) {
            const n = s.nebulae[i];
            const p = this.armPoint(s, n.u, n.arm, n.spread, spin);
            const a = n.a * (0.6 + 0.4 * Math.sin(t * 0.55 + n.ph)) * breath;

            /* Облако HII светится изнутри: горячее ядро и розовая
             * туманность вокруг. Два пятна вместо одного — так
             * появляется объём, а не наклейка. */
            SS.glow(ctx, p.x, p.y, n.rad * 2.4,
                SS.hsl(s.hues.nebula, 82, 58, 0.9), a * 0.70);
            SS.glow(ctx, p.x, p.y, n.rad,
                SS.hsl(s.hues.nebula + 20, 88, 74, 0.95), a * 1.25);
        }
        ctx.restore();
    }
});
