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

        /* Девять волн. baseY идёт по степенной: у горизонта волны
         * жмутся друг к другу, к зрителю расходятся. */
        s.waves = [];
        const count = 9;
        for (let i = 0; i < count; i++) {
            const p = i / (count - 1);
            s.waves.push({
                depth: p,
                baseY: 0.505 + Math.pow(p, 1.42) * 0.560,
                amp: 0.004 + Math.pow(p, 1.80) * 0.062,
                f1: 1.1 + p * 1.3,
                f2: 2.7 + p * 2.6,
                f3: 5.8 + p * 5.0,
                s1: 0.22 + p * 0.30,
                s2: 0.48 + p * 0.42,
                s3: 0.86 + p * 0.58,
                ph1: r() * SS.TAU,
                ph2: r() * SS.TAU,
                ph3: r() * SS.TAU,
                /* Верхняя ступень градиента (гребень) и нижняя (подошва).
                 * Дальние волны холоднее и светлее, ближние темнее. */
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
        sea.addColorStop(0.11, '#3f3d5c');
        sea.addColorStop(0.20, '#28324e');
        sea.addColorStop(0.38, '#1a2338');
        sea.addColorStop(0.60, '#121a2c');
        sea.addColorStop(0.80, '#0c1322');
        sea.addColorStop(1, '#070c18');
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
     * Волна: силуэт от кромки до низа кадра, залитый градиентом.
     * Градиент идёт от гребня (светлый, ловит небо) к подошве
     * (тёмная). Низ кадра, а не кромка следующей волны: иначе между
     * полосами появляется шов. Следующая волна просто закрывает часть
     * предыдущей — так и набегают волны в настоящем море.
     */
    drawWave(s, i, t, sunX) {
        const { ctx, w, h } = s;
        const wv = s.waves[i];
        const steps = Math.max(36, Math.round(w / 20));

        const xs = new Float32Array(steps + 1);
        const ys = new Float32Array(steps + 1);
        for (let k = 0; k <= steps; k++) {
            xs[k] = (k / steps) * w;
            ys[k] = this.crestY(s, i, k / steps, t);
        }

        const yTop = Math.min(ys[0], ys[steps]);
        const span = Math.max(h * 0.06, h - yTop);

        /* --- Тело ---
         * Волна — не светлая лента, а тёмная масса. Настоящая волна
         * видна как затемнение на воде: смотрим на неё снизу, сквозь
         * гребень свет не проходит. Поэтому тело только затемняет
         * общую воду, а свет остаётся единственным — узкий блик на
         * самой верхушке. Светлый верх у каждой полосы превращал море
         * в стопку лент. */
        ctx.beginPath();
        ctx.moveTo(xs[0], ys[0]);
        for (let k = 1; k <= steps; k++) ctx.lineTo(xs[k], ys[k]);
        ctx.lineTo(w, h + 4);
        ctx.lineTo(0, h + 4);
        ctx.closePath();

        const body = ctx.createLinearGradient(0, yTop, 0, yTop + span);
        /* Тонкая подсветка у самой кромки: гребень поймал небо. Затем
         * быстро в тень — склон отворачивается от света. Ширина
         * подсветки задана в пикселях через вторую остановку, а не в
         * долях кадра: иначе у дальних волн светлая полоса растягивалась
         * на четверть моря и читалась как лента. */
        body.addColorStop(0, 'rgba(196,222,246,' + (0.13 + wv.depth * 0.10).toFixed(3) + ')');
        body.addColorStop(0.014, 'rgba(150,182,214,' + (0.05 + wv.depth * 0.04).toFixed(3) + ')');
        body.addColorStop(0.045, 'rgba(10,17,34,' + (0.16 + wv.depth * 0.12).toFixed(3) + ')');
        body.addColorStop(0.55, 'rgba(5,10,24,' + (0.34 + wv.depth * 0.18).toFixed(3) + ')');
        body.addColorStop(1, 'rgba(2,5,14,' + (0.44 + wv.depth * 0.20).toFixed(3) + ')');
        ctx.fillStyle = body;
        ctx.fill();

        /* --- Тёплый отсвет в створе солнца: вода под светилом
         * отражает больше тепла, чем по краям кадра --- */
        const beamW = w * (0.06 + wv.depth * 0.20);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const beam = ctx.createLinearGradient(sunX - beamW, 0, sunX + beamW, 0);
        beam.addColorStop(0, 'rgba(255,155,90,0)');
        beam.addColorStop(0.5, 'rgba(255,168,105,' + (0.10 + wv.depth * 0.06).toFixed(3) + ')');
        beam.addColorStop(1, 'rgba(255,155,90,0)');
        ctx.fillStyle = beam;
        ctx.beginPath();
        ctx.moveTo(xs[0], ys[0]);
        for (let k = 1; k <= steps; k++) ctx.lineTo(xs[k], ys[k]);
        ctx.lineTo(w, h + 4);
        ctx.lineTo(0, h + 4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        /* --- Тень под кромкой. Обводка смещённого профиля повторяет
         * изгиб гребня; прямоугольная заливка давала ровную
         * горизонтальную ступеньку поперёк кадра. --- */
        for (let pass = 0; pass < 2; pass++) {
            const off = h * (0.003 + pass * 0.011) * (1 + wv.depth * 1.4);
            ctx.beginPath();
            for (let k = 0; k <= steps; k++) {
                if (k === 0) ctx.moveTo(xs[k], ys[k] + off);
                else ctx.lineTo(xs[k], ys[k] + off);
            }
            ctx.strokeStyle = 'rgba(2,4,12,' + (0.20 - pass * 0.09 + wv.depth * 0.10).toFixed(3) + ')';
            ctx.lineWidth = h * (0.010 + pass * 0.012) * (1 + wv.depth * 1.5);
            ctx.stroke();
        }

        /* --- Блик: только там, где поверхность плоская, повёрнута к
         * солнцу и попадает в узкий створ. Три ограничения сразу:
         * наклон (плоские верхушки блестят, склоны нет), гауссово
         * затухание от оси солнца и мерцание по x — блик должен быть
         * рваным, а не сплошной нитью через кадр. Раньше зона была
         * слишком широкой, и каждая волна получала светлую обводку. --- */
        const axis = w * 0.055 + wv.depth * w * 0.075;
        const cope = 0.85 + wv.depth * 1.35;
        const flickF = 3.5 + wv.depth * 5.0;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        const lw = 0.8 + wv.depth * 1.7;

        for (let lv = 0; lv < 3; lv++) {
            const thr = lv === 0 ? 0.22 : (lv === 1 ? 0.42 : 0.66);
            ctx.beginPath();
            let any = false;
            for (let k = 1; k < steps; k++) {
                const d = (ys[k + 1] - ys[k - 1]) / (2 * (w / steps));
                let face = 1 - Math.min(1, Math.abs(d) * 2.0);
                if (face <= 0.02) continue;

                const dx = (xs[k] - sunX) / axis;
                face *= Math.exp(-dx * dx) * cope;

                /* Мерцание: волна ловит свет пятнами, а не целиком */
                const u = k / steps;
                const flick = Math.sin(u * flickF * SS.TAU + t * 0.8 + wv.ph1);
                if (flick < 0.15) continue;
                face *= 0.35 + flick * 0.85;

                if (face < thr) continue;
                ctx.moveTo(xs[k - 1], ys[k - 1] + 1);
                ctx.lineTo(xs[k], ys[k] + 1);
                any = true;
            }
            if (!any) continue;
            ctx.strokeStyle = 'rgba(255,' + (202 + wv.depth * 48 | 0) + ',168,'
                + (0.10 + lv * 0.11).toFixed(3) + ')';
            ctx.lineWidth = lw * (1 + lv * 0.5);
            ctx.stroke();
        }
        ctx.restore();

        /* --- Пена на высоких гребнях ближних волн --- */
        if (wv.depth > 0.55) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const n = 22;
            for (let k = 1; k < n; k++) {
                const x = k / n;
                const sy = this.surfaceY(wv, x, t);
                if (sy < 0.42) continue;
                const yy = this.crestY(s, i, x, t);
                const rr = (1.4 + sy * 4.0) * (0.5 + wv.depth);
                ctx.fillStyle = 'rgba(226,240,252,'
                    + (0.035 + (sy - 0.42) * 0.10).toFixed(3) + ')';
                ctx.beginPath();
                ctx.ellipse(x * w, yy, rr * 1.9, rr * 0.42, 0, 0, SS.TAU);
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
         * Края тают сами; плоский клин давал световую доску. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.rect(0, horizon, w, h - horizon);
        ctx.clip();

        ctx.translate(sunX, horizon);
        ctx.scale(0.34, 1);
        const shaftR = (h - horizon) * 1.7;
        const col = ctx.createRadialGradient(0, 0, shaftR * 0.03, 0, 0, shaftR);
        col.addColorStop(0, 'rgba(255,200,150,0.32)');
        col.addColorStop(0.20, 'rgba(255,184,128,0.16)');
        col.addColorStop(0.52, 'rgba(255,170,110,0.06)');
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
            const spread = w * (0.02 + v * 0.26);
            const x = sunX + gl.u * spread;

            const tw = Math.sin(t * gl.speed + gl.phase);
            if (tw < 0.30) continue;
            const a = (tw - 0.30) / 0.70;

            const size = gl.size * (0.3 + v * 1.9);
            ctx.fillStyle = 'rgba(255,228,184,' + (a * 0.42).toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(x, y, size * gl.len * 2.2, size * 0.40, 0, 0, SS.TAU);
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
