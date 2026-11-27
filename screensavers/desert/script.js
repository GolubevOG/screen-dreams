/* Desert — дюны на закате.
 *
 * Несколько гряд дюн уходят к горизонту. Каждая — своя кривая из
 * многослойного шума: гребень подсвечен солнцем, склон уходит в тень.
 * Между грядами — песчаная дымка, воздушная перспектива делает дальние
 * дюны светлее и холоднее. По гребням ползёт позёмка.
 *
 * Слои: небо с солнцем → 6 гряд дюн (от дальней к ближней) → дымка →
 * позёмка из частиц → виньетка.
 */
SS.start({
    title: 'Desert',

    init(s) {
        s.random = SS.rng(1212);
        s.noise = SS.makeNoise(9494);

        /* Гряды дюн: от горизонта к зрителю */
        s.ridges = [];
        const count = 6;
        for (let i = 0; i < count; i++) {
            const p = i / (count - 1);           // 0 далеко, 1 близко
            s.ridges.push({
                depth: p,
                // Базовая линия гребня опускается к зрителю
                baseY: 0.46 + p * 0.50,
                amp: 0.018 + p * 0.115,          // амплитуда растёт вблизи
                freq: 1.3 + p * 1.1,
                seed: s.random() * 40,
                speed: 0.010 + p * 0.016,
                // Дальние дюны светлее — воздушная перспектива
                light: 56 - p * 32,
                sat: 24 + p * 20,
                crests: null
            });
        }

        // Форму гребней фиксируем один раз — иначе шум сдвигал бы её каждый кадр
        for (let i = 0; i < s.ridges.length; i++) {
            s.ridges[i].crests = this.buildCrests(s, s.ridges[i]);
        }

        /* Позёмка: мелкие песчинки, летящие вдоль гребней */
        s.sand = [];
        for (let i = 0; i < 220; i++) {
            const z = 0.25 + s.random() * 0.8;
            s.sand.push({
                x: s.random(),
                y: 0.5 + s.random() * 0.5,
                z: z,
                size: 0.3 + z * 1.5,
                vx: 0.02 + s.random() * 0.055 * z,
                wobble: s.random() * SS.TAU,
                a: 0.06 + s.random() * 0.16
            });
        }
    },

    /** Профиль гребня дюны в точке x (0..1) для гряды r. */
    ridgeAt(s, r, x, t) {
        const n = s.noise;
        // Две октавы шума дают плавные крупные волны плюс мелкую рябь
        const big = n(r.seed + x * r.freq + t * r.speed, r.seed * 0.7);
        const small = n(r.seed * 2 + x * r.freq * 3.4 - t * r.speed * 1.7, r.seed + 5);
        return r.baseY - (big - 0.5) * r.amp * 2 - (small - 0.5) * r.amp * 0.5;
    },

    /**
     * Силуэт дюны: набор гребней, каждый с пологим наветренным склоном
     * и крутым подветренным. Строим по кадрам, поэтому кэшируем в init
     * один раз — форма не должна дёргаться от шума на каждом кадре.
     */
    buildCrests(s, r) {
        const crests = [];
        const count = 2 + Math.round(r.depth * 2);
        for (let i = 0; i < count; i++) {
            const base = (i + 0.4 + s.random() * 0.3) / count;
            crests.push({
                x: base,
                h: (0.55 + s.random() * 0.45) * r.amp,
                // Склоны широкие: узкие гауссианы давали острые пики, как у гор
                windward: 0.22 + s.random() * 0.12,
                slip: 0.13 + s.random() * 0.08
            });
        }
        return crests;
    },

    /** Высота силуэта над базовой линией в точке x. */
    crestHeight(s, r, crests, x) {
        // Сумма гауссианов вместо жёсткого max: max давал изломы на стыках
        // склонов, и дюны выглядели как горы из многоугольников.
        let sum = 0;
        for (let i = 0; i < crests.length; i++) {
            const c = crests[i];
            const d = x - c.x;
            // Пологий склон к «ветру» (влево), крутой — к «подветру» (вправо)
            const spread = d < 0 ? c.windward : c.slip;
            sum += c.h * Math.exp(-(d * d) / (spread * spread));
        }
        return sum;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* Небо: раскалённый закат. Солнце у горизонта, чуть левее центра */
        const sunX = w * 0.42;
        const sunY = h * 0.44;
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
        sky.addColorStop(0, '#1d1020');
        sky.addColorStop(0.35, '#5a2233');
        sky.addColorStop(0.62, '#b0523a');
        sky.addColorStop(0.85, '#e08a44');
        sky.addColorStop(1, '#f0b060');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h * 0.66);
        // Низ экрана — песок, закрасим позже дюнами
        ctx.fillStyle = '#2a1a12';
        ctx.fillRect(0, h * 0.6, w, h * 0.4);

        const breath = 0.92 + 0.08 * Math.sin(t * 0.1);

        /* Солнце: диск у горизонта и широкий ореол */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.85 * breath, 'rgba(255,140,60,0.95)', 0.26);
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.30, 'rgba(255,190,110,1)', 0.45);
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.075, 'rgba(255,250,225,1)', 0.85);
        ctx.restore();

        /* Тонкие облачные полосы — вытянуты по горизонтали */
        this.drawClouds(s, t, sunX, sunY);

        /* Дюны: от дальней к ближней */
        for (let i = 0; i < s.ridges.length; i++) {
            this.drawRidge(s, s.ridges[i], t, sunX, sunY, w, h);
        }

        /* Позёмка */
        this.drawSand(s, dt, t);

        /* Тёплая дымка у горизонта — склеивает небо и песок */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haze = ctx.createLinearGradient(0, h * 0.38, 0, h * 0.62);
        haze.addColorStop(0, 'rgba(255,170,90,0)');
        haze.addColorStop(0.5, 'rgba(255,175,95,0.16)');
        haze.addColorStop(1, 'rgba(255,150,80,0)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, h * 0.38, w, h * 0.24);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Перистые облака: длинные горизонтальные мазки в тёплом свете. */
    drawClouds(s, t, sunX, sunY) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 9; i++) {
            const p = i / 9;
            const y = h * (0.08 + p * 0.34);
            const drift = ((t * 0.006 + i * 0.17) % 1.4 - 0.2) * w;
            const cw = w * (0.22 + Math.sin(i * 2.3) * 0.12);
            const ch = h * 0.012;
            const a = 0.05 + (1 - p) * 0.09;

            const grad = ctx.createLinearGradient(drift, y, drift + cw, y);
            grad.addColorStop(0, 'rgba(255,160,95,0)');
            grad.addColorStop(0.4, 'rgba(255,175,115,' + a.toFixed(3) + ')');
            grad.addColorStop(0.7, 'rgba(255,205,150,' + (a * 0.7).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(255,160,95,0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.ellipse(drift + cw * 0.5, y, cw * 0.5, ch, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /**
     * Одна гряда дюн: заполняем от гребня до низа экрана.
     * Освещённый склон — светлый градиент, теневой — холодный.
     */
    drawRidge(s, r, t, sunX, sunY, w, h) {
        const { ctx } = s;
        const steps = 110;

        // Собираем точки силуэта: гребни с разными склонами дают
        // характерный для дюн асимметричный профиль
        const pts = [];
        for (let i = 0; i <= steps; i++) {
            const x = i / steps;
            const ch = this.crestHeight(s, r, r.crests, x);
            // Медленный дрейф формы — песок «перекатывается» за минуты
            const drift = Math.sin(t * r.speed * 3 + x * 4 + r.seed) * r.amp * 0.10;
            pts.push({ x: x * w, y: (r.baseY - ch + drift) * h });
        }

        ctx.save();

        /* Тело дюны: от гребня вниз */
        const bodyGrad = ctx.createLinearGradient(0, r.baseY * h - r.amp * h, 0, h);
        // Верх гребня — под солнцем, ниже уходит в глубокую тень
        bodyGrad.addColorStop(0, SS.hsl(30, r.sat, r.light + 20, 1));
        bodyGrad.addColorStop(0.3, SS.hsl(26, r.sat, r.light, 1));
        bodyGrad.addColorStop(0.65, SS.hsl(19, r.sat - 6, r.light - 18, 1));
        bodyGrad.addColorStop(1, SS.hsl(14, r.sat - 10, Math.max(4, r.light - 30), 1));

        ctx.beginPath();
        ctx.moveTo(0, h + 4);
        for (let i = 0; i < pts.length; i++) {
            ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.lineTo(w, h + 4);
        ctx.closePath();
        ctx.fillStyle = bodyGrad;
        ctx.fill();

        /* Теневые склоны: у каждого гребня правая сторона в тени.
         * Тень мягкая — размываем её радиальным градиентом, иначе
         * получаются резкие клинья, похожие на горы, а не на песок. */
        for (let c = 0; c < r.crests.length; c++) {
            const crest = r.crests[c];
            const cxp = crest.x * w;
            const cyp = (r.baseY - crest.h) * h;
            const slipW = crest.slip * w * 2.6;

            ctx.save();
            ctx.globalCompositeOperation = 'source-over';
            const slip = ctx.createLinearGradient(cxp - slipW * 0.15, cyp, cxp + slipW, cyp + h * 0.04);
            slip.addColorStop(0, 'rgba(26,13,8,0)');
            slip.addColorStop(0.35, 'rgba(26,13,8,0.34)');
            slip.addColorStop(1, 'rgba(26,13,8,0)');
            ctx.fillStyle = slip;
            ctx.beginPath();
            // Расширяющийся книзу язык тени вдоль подветренного склона
            ctx.moveTo(cxp - slipW * 0.15, cyp);
            ctx.quadraticCurveTo(cxp + slipW * 0.55, cyp + h * 0.06, cxp + slipW, cyp + h * 0.10);
            ctx.lineTo(cxp + slipW * 0.75, h);
            ctx.lineTo(cxp - slipW * 0.05, h);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }

        /* Подсвеченный гребень — узкая линия по верхнему краю */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
            if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
            else ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.strokeStyle = SS.hsl(38, 74, Math.min(90, r.light + 46), 0.65 - r.depth * 0.22);
        ctx.lineWidth = Math.max(1.5, (2 + r.depth * 5) * (1 + r.depth * 0.6));
        ctx.stroke();
        ctx.restore();

        /* Рябь на песке: тонкие линии вдоль склона */
        const ripples = 3 + Math.floor(r.depth * 5);
        for (let i = 0; i < ripples; i++) {
            const off = (i + 1) * (h * 0.02 + r.depth * h * 0.045);
            ctx.beginPath();
            for (let k = 0; k < pts.length; k++) {
                const x = pts[k].x;
                const y = pts[k].y + off;
                if (y > h) break;
                // Волна ряби чуть смещена по фазе от гребня
                const wave = Math.sin(k * 0.35 + i * 2.1 + t * 0.18) * off * 0.10;
                if (k === 0) ctx.moveTo(x, y + wave);
                else ctx.lineTo(x, y + wave);
            }
            ctx.strokeStyle = 'rgba(0,0,0,' + (0.07 + i * 0.014).toFixed(3) + ')';
            ctx.lineWidth = Math.max(1, r.depth * 3);
            ctx.stroke();
        }

        ctx.restore();
    },

    /** Позёмка: песчинки летят вдоль нижней части кадра. */
    drawSand(s, dt, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sand.length; i++) {
            const p = s.sand[i];
            p.x += p.vx * dt * 6;
            if (p.x > 1.06) p.x = -0.06;

            const y = p.y * h + Math.sin(t * 2.2 + p.wobble) * 4;
            const a = p.a * (0.5 + 0.5 * Math.sin(t * 1.7 + p.wobble));
            if (a < 0.01) continue;

            ctx.fillStyle = 'rgba(255,205,150,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(p.x * w, y, p.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
