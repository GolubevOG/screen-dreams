/* Waves — океан на закате, вид с самой воды.
 *
 * Вода нарисована не линиями, а слоями. Каждая волна — силуэт: верхняя
 * кромка из трёх синусоид разной частоты (одна выглядит как провод,
 * три — как вода), а заливка — градиент от светлого гребня вниз, до
 * гребня следующей волны. Дальняя вода светлая, в ней отражается небо.
 * Ближняя почти чёрная: смотрим в неё сверху, отражения нет, видна
 * только толща. Эта разница и создаёт глубину.
 *
 * Гребень не обводится линией. Обводка превращала волну в натянутую
 * светлую нить через весь кадр. Свет на гребне — это верхняя ступень
 * градиента плюс отдельные короткие блики там, где поверхность
 * действительно плоская и повёрнута к солнцу.
 *
 * Солнце низко и стоит на горизонте. Оно даёт три вещи: ореол в небе,
 * тёплый оттенок в градиентах и дорожку искр на воде.
 *
 * Слои: небо → солнце → облака → толща воды → волны от дальней
 * к ближней → солнечная дорожка → брызги → дымка → виньетка.
 */
SS.start({
    title: 'Waves',

    init(s) {
        s.random = SS.rng(8642);
        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    /** Геометрия волн и частиц. Пересобирается при resize. */
    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.waves) return;
        s._w = w;
        s._h = h;

        s.horizon = h * 0.505;
        s.sunX = w * 0.5;
        s.sunY = s.horizon;

        const r = s.random;

        /* Четырнадцать рядов частой ряби. Частота гребней высокая:
         * длинные пологие валы давали ровные линии через кадр, а
         * настоящая вода на закате — это частая мелкая рябь. */
        s.waves = [];
        const count = 14;
        for (let i = 0; i < count; i++) {
            const p = i / (count - 1);
            s.waves.push({
                depth: p,
                baseY: 0.508 + Math.pow(p, 1.50) * 0.540,
                amp: 0.0030 + Math.pow(p, 1.60) * 0.026,
                f1: 3.0 + p * 2.6,
                f2: 7.5 + p * 6.0,
                f3: 16.0 + p * 13.0,
                s1: 0.30 + p * 0.36,
                s2: 0.62 + p * 0.54,
                s3: 1.10 + p * 0.74,
                ph1: r() * SS.TAU,
                ph2: r() * SS.TAU,
                ph3: r() * SS.TAU,
                /* Собственная фаза мерцания: без неё блики у всех волн
                 * вспыхивают синхронно и складываются в непрерывную
                 * цепочку — по экрану идёт «позвоночник» из искр. */
                flick: r() * SS.TAU,
                hue: 202 - p * 12,
                topLight: 30 - p * 14,
                botLight: 17 - p * 11,
                sat: 26 + p * 34
            });
        }

        /* Искры солнечной дорожки */
        s.glints = [];
        for (let i = 0; i < 140; i++) {
            s.glints.push({
                u: (r() - 0.5) * 1.3,
                v: r(),
                size: 0.7 + r() * 2.4,
                phase: r() * SS.TAU,
                speed: 1.2 + r() * 2.8,
                len: 0.6 + r() * 2.0
            });
        }

        /* Брызги над ближними гребнями */
        s.spray = [];
        for (let i = 0; i < 50; i++) {
            s.spray.push({
                x: r(),
                y: 0.75,
                vy: 0.012 + r() * 0.030,
                vx: (r() - 0.5) * 0.02,
                size: 0.5 + r() * 1.4,
                life: r(),
                band: 5 + ((r() * 4) | 0)
            });
        }
    },

    /** Сумма трёх синусоид: длинная зыбь, средняя рябь, мелкая чешуя. */
    surfaceY(wv, x, t) {
        return Math.sin(x * wv.f1 * SS.TAU + t * wv.s1 + wv.ph1) * 0.55
            + Math.sin(x * wv.f2 * SS.TAU - t * wv.s2 + wv.ph2) * 0.30
            + Math.sin(x * wv.f3 * SS.TAU + t * wv.s3 + wv.ph3) * 0.15;
    },

    /** Абсолютная высота кромки волны i в точке x (0..1). */
    crestY(s, i, x, t) {
        const wv = s.waves[i];
        return (wv.baseY + this.surfaceY(wv, x, t) * wv.amp) * s.h;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        const sunX = s.sunX;
        const sunY = s.sunY;
        const sunR = Math.min(w, h) * 0.046;

        /* --- Небо --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.52);
        sky.addColorStop(0, '#060917');
        sky.addColorStop(0.24, '#131632');
        sky.addColorStop(0.46, '#31234a');
        sky.addColorStop(0.64, '#653a4e');
        sky.addColorStop(0.80, '#a5553f');
        sky.addColorStop(0.92, '#cf8853');
        sky.addColorStop(1, '#e6a869');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h * 0.52);

        /* --- Ореол --- */
        ctx.save();
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.92, 'rgba(255,136,58,0.95)', 0.25);
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.32, 'rgba(255,184,102,0.95)', 0.30);
        ctx.restore();

        /* --- Диск, наполовину за горизонтом --- */
        const disc = ctx.createRadialGradient(
            sunX, sunY - sunR * 0.22, sunR * 0.05, sunX, sunY, sunR
        );
        disc.addColorStop(0, '#fffcef');
        disc.addColorStop(0.42, '#ffe2ab');
        disc.addColorStop(0.82, '#ffb273');
        disc.addColorStop(1, '#ef9a5c');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(sunX, sunY, sunR, 0, SS.TAU);
        ctx.fill();

        this.drawClouds(s, t, sunX, sunY);

        /* --- Толща воды: единый градиент по абсолютной высоте кадра.
         * Он же заливает все волны. Это ключевой приём: цвет зависит
         * только от y, поэтому на стыке двух волн он совпадает
         * пиксель в пиксель, и шва не возникает физически. Волны
         * читаются не цветом, а кромкой и тенью под ней. --- */
        const sea = ctx.createLinearGradient(0, s.horizon, 0, h);
        sea.addColorStop(0, '#d09a72');
        sea.addColorStop(0.022, '#9c7468');
        sea.addColorStop(0.055, '#6b5668');
        sea.addColorStop(0.11, '#414260');
        sea.addColorStop(0.20, '#2c3854');
        sea.addColorStop(0.38, '#1f2b42');
        sea.addColorStop(0.60, '#182234');
        sea.addColorStop(0.80, '#131c2c');
        sea.addColorStop(1, '#0e1626');
        s.seaGrad = sea;
        ctx.fillStyle = sea;
        ctx.fillRect(0, s.horizon, w, h - s.horizon);

        /* --- Волны от дальней к ближней --- */
        for (let i = 0; i < s.waves.length; i++) {
            this.drawWave(s, i, t, sunX);
        }

        /* --- Дымка на стыке неба и воды --- */
        ctx.save();
        const haze = ctx.createLinearGradient(0, s.horizon - h * 0.02, 0, s.horizon + h * 0.07);
        haze.addColorStop(0, 'rgba(226,158,120,0)');
        haze.addColorStop(0.35, 'rgba(226,158,120,0.30)');
        haze.addColorStop(1, 'rgba(200,140,130,0)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, s.horizon - h * 0.02, w, h * 0.09);
        ctx.restore();

        /* --- Солнечная дорожка --- */
        this.drawGlitter(s, t, sunX);

        /* --- Брызги --- */
        this.drawSpray(s, dt);

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Облака: мягкие мазки. Радиальный градиент в сплющенной системе
     *  координат не даёт резкой кромки; эллипс с линейной заливкой
     *  читался как летающая тарелка. */
    drawClouds(s, t, sunX, sunY) {
        const { ctx, w, h } = s;

        for (let i = 0; i < 6; i++) {
            const p = i / 5;
            const y = h * (0.08 + p * 0.33);
            const drift = ((t * 0.0032 + i * 0.24) % 1.7 - 0.35) * w;
            const cw = w * (0.20 + Math.sin(i * 2.3) * 0.09);
            const ch = h * (0.012 + (1 - p) * 0.020);
            const near = 1 - Math.min(1, Math.abs(y - sunY) / (h * 0.38));
            const a = 0.13 + (1 - p) * 0.16;

            ctx.save();
            ctx.translate(drift, y);
            ctx.scale(1, ch / cw);

            for (let k = 0; k < 3; k++) {
                const cx = (k - 1) * cw * 0.36;
                const rr = cw * (0.44 - Math.abs(k - 1) * 0.10);
                const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rr);
                g.addColorStop(0, 'rgba(' + (146 + near * 105 | 0) + ','
                    + (116 + near * 66 | 0) + ','
                    + (128 - near * 24 | 0) + ',' + (a * 0.6).toFixed(3) + ')');
                g.addColorStop(0.5, 'rgba(' + (118 + near * 84 | 0) + ','
                    + (94 + near * 50 | 0) + ','
                    + (122 - near * 28 | 0) + ',' + (a * 0.3).toFixed(3) + ')');
                g.addColorStop(1, 'rgba(88,78,118,0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(cx, 0, rr, 0, SS.TAU);
                ctx.fill();
            }
            ctx.restore();
        }
    },

    /**
     * Волна: свет ложится не линией, а искрами.
     *
     * На закате вода сверкает точками: каждая микрогрань, повёрнутая
     * к солнцу, вспыхивает отдельно. Поэтому свет на гребне — набор
     * коротких мягких бликов в створе солнца, а не полоса.
     *
     * Что не работало раньше и почему:
     *   • обводка по профилю — сплошная светлая нить через кадр;
     *   • светлая заливка полосы под кромкой — лента вместо воды;
     *   • деление на корзины по яркости — рваные куски (конфетти).
     * Точки работают, потому что их плотность и размер меняются вместе
     * с наклоном поверхности: на плоской верхушке их много, на крутом
     * склоне нет.
     */
    drawWave(s, i, t, sunX) {
        const { ctx, w, h } = s;
        const wv = s.waves[i];
        /* Шаг сетки примерно 16 px: на 1280 это 80 узлов. Было 128 —
         * вместе с четырнадцатью волнами выходило больше трёх тысяч
         * эллипсов за кадр, а разницы в картинке не видно. */
        const steps = Math.max(40, Math.round(w / 16));

        const px = new Float32Array(steps + 1);
        const py = new Float32Array(steps + 1);
        const ps = new Float32Array(steps + 1);

        for (let k = 0; k <= steps; k++) {
            const u = k / steps;
            ps[k] = this.surfaceY(wv, u, t);
            px[k] = u * w;
            py[k] = (wv.baseY + ps[k] * wv.amp) * h;
        }

        /* Створ солнца очень узкий: на закате сверкает только дорожка
         * под светилом, а вся остальная вода тёмная. Раньше створ был
         * в четверть ширины кадра, и каждая волна получала длинную
         * светлую засветку — море распадалось на полосы. */
        const axis = w * (0.030 + wv.depth * 0.055);
        const lo = sunX - axis;
        const hi = sunX + axis;

        /* --- Искры на гребне --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let k = 1; k < steps; k++) {
            /* Наклон поверхности в этой точке */
            const d = (ps[k + 1] - ps[k - 1]) * 0.5;
            /* Плоская верхушка отражает небо — там искра */
            const face = Math.max(0, 1 - Math.abs(d) * 2.2);
            if (face < 0.12) continue;

            /* Только в створе солнца */
            const dx = (px[k] - sunX) / axis;
            const near = Math.exp(-dx * dx);
            if (near < 0.10) continue;

            const a = face * face * near
                * (0.22 + wv.depth * 0.42)
                * (0.45 + 0.55 * Math.sin(t * 1.7 + k * 0.9 + wv.flick));
            if (a <= 0.012) continue;

            /* Размер искры — по масштабу волны, но искра мелкая:
             * крупное пятно сразу читается как мазок краски */
            const sw = (1.1 + wv.depth * 4.2) * (0.55 + face * 0.7);
            const sh = (0.45 + wv.depth * 0.95) * (0.5 + face * 0.7);

            ctx.fillStyle = 'rgba(255,' + (228 - wv.depth * 16 | 0) + ',196,'
                + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(px[k], py[k] - sh * 0.4, sw, sh, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* --- Небесный свет на гребне (по всей ширине).
         * Даже вдали от солнца вода ловит свет неба: гребни видны как
         * бледные холодные полоски. Раньше этот свет был тёплым и
         * ярким, и море распадалось на кремовые ленты. Здесь он
         * холодный и очень слабый — почти незаметный по отдельности,
         * но вместе он и даёт фактуру воды. --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let k = 1; k < steps; k++) {
            const d = (ps[k + 1] - ps[k - 1]) * 0.5;
            const face = Math.max(0, 1 - Math.abs(d) * 2.2);
            if (face < 0.25) continue;

            /* Рваная маска: без неё отдельные блики выстраиваются в
             * сплошную линию вдоль гребня. Два несоизмеримых периода
             * дают неровный, «дышащий» рисунок. */
            const mask = Math.sin(k * 0.21 + wv.flick) * Math.sin(k * 0.53 + wv.ph3);
            if (mask < 0.05) continue;

            const al = face * face * mask * (0.14 + wv.depth * 0.20);
            if (al <= 0.008) continue;
            ctx.fillStyle = 'rgba(176,200,232,' + al.toFixed(3) + ')';
            const sw = (3.2 + wv.depth * 7.0) * (0.6 + face * 0.7) * (0.6 + mask * 0.6);
            ctx.beginPath();
            ctx.ellipse(px[k], py[k] + 0.5, sw, 0.9 + wv.depth * 1.3, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* --- Мягкий отсвет на гребне: очень тонкий и очень бледный.
         * Это влажный блеск между искрами. Рисуем его кусками с
         * пропусками: сплошная линия на ближней волне вытягивалась
         * в длинную белёсую верёвку поперёк нижней трети кадра. --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let pass = 0; pass < 2; pass++) {
            ctx.beginPath();
            let started = false;
            for (let k = 0; k <= steps; k++) {
                if (px[k] < lo || px[k] > hi) { started = false; continue; }
                const d = (ps[Math.min(steps, k + 1)] - ps[Math.max(0, k - 1)]) * 0.5;
                const face = Math.max(0, 1 - Math.abs(d) * 2.2);
                if (face < 0.15) { started = false; continue; }
                /* Пропуски: блеск рвётся на отдельные язычки */
                const gap = Math.sin(k * 0.42 + pass * 1.7 + wv.ph2);
                if (gap < 0.15) { started = false; continue; }
                const yy = py[k] + (pass === 0 ? 1 : 2.5);
                if (!started) { ctx.moveTo(px[k], yy); started = true; }
                else ctx.lineTo(px[k], yy);
            }
            ctx.strokeStyle = 'rgba(255,216,182,' + (0.045 + wv.depth * 0.045).toFixed(3) + ')';
            ctx.lineWidth = (1.2 + wv.depth * 3.2) * (1 + pass * 0.7);
            ctx.stroke();
        }
        ctx.restore();

        /* --- Тень под гребнем: очень мягкая, гасит переход от света
         * к воде. Только у ближних волн и только в створе: тень по
         * всей ширине давала те самые горизонтальные полосы. --- */
        if (wv.depth > 0.5) {
            const kk = (wv.depth - 0.5) / 0.5;
            const off = h * (0.006 + wv.depth * 0.010);
            ctx.save();
            ctx.beginPath();
            let started = false;
            for (let k = 0; k <= steps; k++) {
                if (px[k] < lo || px[k] > hi) { started = false; continue; }
                if (!started) { ctx.moveTo(px[k], py[k] + off); started = true; }
                else ctx.lineTo(px[k], py[k] + off);
            }
            ctx.strokeStyle = 'rgba(4,9,20,' + (0.10 * kk).toFixed(3) + ')';
            ctx.lineWidth = h * 0.014 * kk;
            ctx.lineCap = 'round';
            ctx.stroke();
            ctx.restore();
        }

        /* --- Пена: самые высокие точки ближних гребней --- */
        if (wv.depth > 0.62) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            for (let k = 1; k < steps; k++) {
                if (ps[k] < 0.84) continue;
                const rise = ps[k] - 0.84;
                const dx = (px[k] - sunX) / (axis * 1.4);
                const near = Math.exp(-dx * dx);
                if (near < 0.2) continue;
                const al = (0.05 + rise * 0.32) * near * (wv.depth - 0.62) * 2.4;
                if (al <= 0.014) continue;
                ctx.fillStyle = 'rgba(240,248,255,' + al.toFixed(3) + ')';
                ctx.beginPath();
                ctx.ellipse(px[k], py[k] - 1,
                    (6 + rise * 18) * (0.6 + wv.depth), (1.2 + rise * 2.6), 0, 0, SS.TAU);
                ctx.fill();
            }
            ctx.restore();
        }
    },


    /** Солнечная дорожка: тёплый веер на воде и искры в нём. */
    drawGlitter(s, t, sunX) {
        const { ctx, w, h } = s;
        const horizon = s.horizon;

        /* Веер — радиальный градиент, сплющенный по горизонтали.
         * Края тают сами; плоский клин давал световую доску. Коэффициент
         * сжатия большой (0.55): широкая доска на воде сразу читается
         * как нарисованный треугольник, а не как отражение. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.rect(0, horizon, w, h - horizon);
        ctx.clip();

        ctx.translate(sunX, horizon);
        ctx.scale(0.55, 1);
        const shaftR = (h - horizon) * 1.7;
        const col = ctx.createRadialGradient(0, 0, shaftR * 0.03, 0, 0, shaftR);
        col.addColorStop(0, 'rgba(255,200,150,0.20)');
        col.addColorStop(0.20, 'rgba(255,184,128,0.10)');
        col.addColorStop(0.52, 'rgba(255,170,110,0.04)');
        col.addColorStop(1, 'rgba(255,158,98,0)');
        ctx.fillStyle = col;
        ctx.fillRect(-w * 2, 0, w * 4, h);
        ctx.restore();

        /* Искры: вспыхивают, когда грань повернулась к солнцу */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.glints.length; i++) {
            const gl = s.glints[i];
            const v = (gl.v + t * 0.011) % 1;
            const y = horizon + Math.pow(v, 1.6) * (h - horizon) * 1.02;
            /* Дорожка расширяется медленно: при широком конусе искры
             * разлетались к краям кадра и вода превращалась в светлую
             * доску с клином в центре. */
            const spread = w * (0.012 + v * 0.10);
            const x = sunX + gl.u * spread;

            const tw = Math.sin(t * gl.speed + gl.phase);
            if (tw < 0.30) continue;
            const a = (tw - 0.30) / 0.70;

            /* Искра — тонкая чёрточка. Крупная и широкая читалась как
             * белый лист, плавающий на воде. */
            const size = gl.size * (0.25 + v * 1.15);
            ctx.fillStyle = 'rgba(255,230,190,' + (a * 0.30).toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(x, y, size * gl.len * 1.3, size * 0.26, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Брызги: капля взлетает над гребнем, тормозит под собственной
     *  тяжестью и падает обратно. */
    drawSpray(s, dt) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.spray.length; i++) {
            const sp = s.spray[i];
            sp.life -= dt * 0.60;

            if (sp.life <= 0) {
                sp.life = 1;
                sp.x = s.random();
                const wv = s.waves[Math.min(s.waves.length - 1, sp.band)];
                sp.y = wv.baseY - wv.amp * (0.2 + s.random() * 0.8);
                sp.vx = (s.random() - 0.5) * 0.02;
                sp.vy = 0.012 + s.random() * 0.028;
                continue;
            }

            sp.x += sp.vx * dt;
            sp.y -= sp.vy * dt;
            sp.vy -= 0.024 * dt;

            if (sp.y < 0.54) continue;      /* в небе брызг нет */

            const a = Math.sin(sp.life * Math.PI) * 0.34;
            if (a <= 0.02) continue;

            ctx.fillStyle = 'rgba(214,236,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(sp.x * w, sp.y * h, sp.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
