/* Paint Splat — краска, растекающаяся по бумаге.
 *
 * Каждая капля — не круг, а «клякса»: контур строится из замкнутой кривой
 * с радиальной модуляцией по шуму. По краю кляксы расходятся мелкие
 * брызги. Цвета берутся из ограниченной палитры, слои накладываются
 * в режиме multiply — как акварель по мокрой бумаге.
 *
 * Капля появляется, растёт, затем медленно выцветает, и на её месте
 * появляется новая. Так картина всё время меняется, но не мусорит.
 *
 * Слои: фактура бумаги → кляксы старые → клякса текущая → брызги → зерно.
 */
SS.start({
    title: 'Paint Splat',

    init(s) {
        s.random = SS.rng(7747);
        s.noise = SS.makeNoise(3311);

        /* Палитра: тёплые и холодные, но приглушённые — акварель, не гуашь */
        s.palette = [
            { h: 6, s: 82, l: 45 },
            { h: 34, s: 88, l: 48 },
            { h: 205, s: 70, l: 42 },
            { h: 268, s: 55, l: 46 },
            { h: 158, s: 52, l: 38 },
            { h: 342, s: 70, l: 48 }
        ];

        s.blots = [];
        s.bursts = [];
        s.timer = 0.3;
        s.active = null;

        /* Предзаполняем холст: иначе первые секунды — чистый лист */
        const pre = 5 + Math.floor(s.random() * 3);
        for (let i = 0; i < pre; i++) {
            this.spawn(s);
            const b = s.blots[s.blots.length - 1];
            // Ставим сразу «высохшими» и с разной степенью выцветания
            b.grow = 1;
            b.alpha = 1;
            b.settled = true;
            b.fade = 0.45 + s.random() * 0.55;
        }
        s.active = null;

        /* Фактура бумаги — один раз в offscreen */
        s.paper = document.createElement('canvas');
        s.paper.width = Math.max(2, Math.round(s.w / 2));
        s.paper.height = Math.max(2, Math.round(s.h / 2));
        this.buildPaper(s);
    },

    /** Волокна и зерно бумаги: мелкий шум плюс редкие длинные волокна. */
    buildPaper(s) {
        const g = s.paper.getContext('2d');
        const bw = s.paper.width;
        const bh = s.paper.height;
        g.clearRect(0, 0, bw, bh);

        // Мягкая неровность тона — бумага не белая, а чуть кремовая с пятнами
        const base = g.createLinearGradient(0, 0, bw, bh);
        base.addColorStop(0, '#f6f2e9');
        base.addColorStop(1, '#eee8dc');
        g.fillStyle = base;
        g.fillRect(0, 0, bw, bh);

        // Крупные пятна влаги
        for (let i = 0; i < 40; i++) {
            const x = s.random() * bw;
            const y = s.random() * bh;
            const r = (0.04 + s.random() * 0.14) * bw;
            const a = 0.012 + s.random() * 0.022;
            const grad = g.createRadialGradient(x, y, 0, x, y, r);
            grad.addColorStop(0, 'rgba(190,178,155,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(190,178,155,0)');
            g.fillStyle = grad;
            g.beginPath();
            g.arc(x, y, r, 0, SS.TAU);
            g.fill();
        }

        // Зерно: мелкие точки
        const dots = Math.round(bw * bh * 0.004);
        for (let i = 0; i < dots; i++) {
            const x = s.random() * bw;
            const y = s.random() * bh;
            const dark = s.random() > 0.5;
            g.fillStyle = dark
                ? 'rgba(150,140,120,' + (0.02 + s.random() * 0.05).toFixed(3) + ')'
                : 'rgba(255,255,250,' + (0.05 + s.random() * 0.10).toFixed(3) + ')';
            g.fillRect(x, y, 1, 1);
        }

        // Волокна: короткие штрихи под случайным углом
        for (let i = 0; i < Math.round(bw * bh * 0.0006); i++) {
            const x = s.random() * bw;
            const y = s.random() * bh;
            const ang = s.random() * SS.TAU;
            const len = 2 + s.random() * 9;
            g.strokeStyle = 'rgba(160,150,132,' + (0.03 + s.random() * 0.06).toFixed(3) + ')';
            g.lineWidth = 1;
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
            g.stroke();
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* Бумага: рисуем один раз за кадр */
        ctx.fillStyle = '#f2ede2';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(s.paper, 0, 0, w, h);

        /* Спавн: следующая капля */
        s.timer -= dt;
        if (!s.active && s.timer <= 0) {
            this.spawn(s);
        }

        /* Активная капля: растёт */
        if (s.active) {
            const b = s.active;
            b.grow = Math.min(1, b.grow + dt * b.growSpeed);
            b.alpha = Math.min(1, b.alpha + dt * 1.6);
            // Впиталась в бумагу — фиксируем и убираем из активных
            if (b.grow >= 1 && b.alpha >= 1) {
                b.settled = true;
                s.active = null;
                s.timer = 0.45 + s.random() * 0.85;
            }
        }

        /* Все капли, от старых к новым */
        for (let i = 0; i < s.blots.length; i++) {
            const b = s.blots[i];
            b.life -= dt;
            if (b.life <= 0) {
                // Выцветает до конца — дальше удалим
                b.fade = Math.max(0, b.fade - dt * 0.14);
            }
            this.drawBlot(s, b);
        }

        /* Уборка выцветших */
        for (let i = s.blots.length - 1; i >= 0; i--) {
            if (s.blots[i].fade <= 0.01) s.blots.splice(i, 1);
        }

        /* Брызги */
        this.updateBursts(s, dt);

        /* Лёгкая виньетка — края листа темнее */
        const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.35,
            w * 0.5, h * 0.5, Math.hypot(w, h) * 0.72);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, 'rgba(90,76,56,0.22)');
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, w, h);
    },

    /** Новая капля в случайном месте, с параметрами. */
    spawn(s) {
        const { w, h } = s;
        const col = s.palette[Math.floor(s.random() * s.palette.length)];
        // Размер сильно варьируется: мелкие капли рядом с крупными
        const big = s.random() < 0.45;
        const size = Math.min(w, h) * (big ? 0.10 + s.random() * 0.14 : 0.035 + s.random() * 0.055);

        /* Не ставим каплю поверх чужой — иначе multiply даёт грязный цвет.
         * Пять попыток найти свободное место, потом соглашаемся. */
        let px = 0.5;
        let py = 0.5;
        for (let attempt = 0; attempt < 6; attempt++) {
            px = 0.08 + s.random() * 0.84;
            py = 0.10 + s.random() * 0.80;
            let ok = true;
            for (let i = 0; i < s.blots.length; i++) {
                const o = s.blots[i];
                const dx = (px * w - o.x) / w;
                const dy = (py * h - o.y) / h;
                const minDist = (size + o.r) * 1.35;
                if (Math.hypot(dx * w, dy * h) < minDist) { ok = false; break; }
            }
            if (ok) break;
        }

        const b = {
            x: px * w,
            y: py * h,
            r: size,
            hue: col.h + (s.random() - 0.5) * 10,
            sat: col.s,
            light: col.l,
            grow: 0,
            growSpeed: 0.7 + s.random() * 0.9,
            alpha: 0,
            fade: 1,
            life: 9 + s.random() * 9,
            // Мало лепестков и слабая неровность — край растекается, а не звездится
            lobes: 2 + Math.floor(s.random() * 3),
            irregular: 0.05 + s.random() * 0.07,
            seed: s.random() * 100,
            rot: s.random() * SS.TAU,
            washAlpha: 0.34 + s.random() * 0.24
        };

        s.blots.push(b);
        s.active = b;
        if (s.blots.length > 9) {
            // Слишком много — самую старую пора гасить
            s.blots[0].life = Math.min(s.blots[0].life, 0.9);
        }

        /* Брызги вокруг новой капли */
        const count = 6 + Math.floor(s.random() * 10);
        for (let i = 0; i < count; i++) {
            const ang = s.random() * SS.TAU;
            const dist = b.r * (1.05 + s.random() * 0.9);
            s.bursts.push({
                x: b.x + Math.cos(ang) * dist,
                y: b.y + Math.sin(ang) * dist,
                r: Math.max(1.2, b.r * (0.02 + s.random() * 0.07)),
                hue: b.hue,
                sat: b.sat,
                light: b.light,
                a: 0.55 + s.random() * 0.4,
                vx: Math.cos(ang) * (0.2 + s.random() * 0.5),
                vy: Math.sin(ang) * (0.2 + s.random() * 0.5),
                life: 1
            });
        }
    },

    /**
     * Клякса: контур из радиальной модуляции шума.
     * r(θ) = R · (1 + Σ a·cos(kθ + φ)) — даёт неровный, «живой» край.
     */
    drawBlot(s, b) {
        const { ctx } = s;
        const R = b.r * (0.35 + 0.65 * b.grow);
        const alpha = b.alpha * b.fade;

        ctx.save();
        ctx.globalCompositeOperation = 'multiply';

        /* Тело кляксы: градиент от центра к краю, край темнее */
        ctx.beginPath();
        const steps = 72;
        for (let i = 0; i <= steps; i++) {
            const a = (i / steps) * SS.TAU;
            // Модуляция: главная гармоника низкая, шум даёт мягкие наросты
            let mod = 1;
            mod += Math.sin(a * b.lobes + b.rot) * b.irregular;
            mod += Math.sin(a * (b.lobes + 2) + b.seed) * b.irregular * 0.5;
            // Шум с низкой частотой — крупные «языки» растекания
            mod += (s.noise(Math.cos(a) * 0.9 + b.seed, Math.sin(a) * 0.9) - 0.5) * 0.34;
            mod += (s.noise(Math.cos(a) * 2.6 + b.seed + 3, Math.sin(a) * 2.6) - 0.5) * 0.12;

            const rr = R * mod;
            const px = b.x + Math.cos(a) * rr;
            const py = b.y + Math.sin(a) * rr;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();

        const grad = ctx.createRadialGradient(
            b.x - R * 0.25, b.y - R * 0.25, R * 0.05,
            b.x, b.y, R * 1.05
        );
        grad.addColorStop(0, SS.hsl(b.hue, b.sat + 4, b.light - 8, b.washAlpha * 1.35 * alpha));
        grad.addColorStop(0.72, SS.hsl(b.hue, b.sat + 6, b.light - 10, b.washAlpha * 1.55 * alpha));
        grad.addColorStop(1, SS.hsl(b.hue, b.sat + 12, Math.max(18, b.light - 30), b.washAlpha * 2.1 * alpha));
        ctx.fillStyle = grad;
        ctx.fill();

        /* Грануляция: мелкие тёмные точки внутри — как пигмент, осевший в бумаге */
        ctx.save();
        ctx.clip();
        const grains = Math.round(R * 1.4);
        for (let i = 0; i < grains; i++) {
            const ga = s.random() * SS.TAU;
            const gr = Math.sqrt(s.random()) * R;
            const gx = b.x + Math.cos(ga) * gr;
            const gy = b.y + Math.sin(ga) * gr;
            const gs = Math.max(0.8, R * (0.006 + s.random() * 0.014));
            ctx.fillStyle = SS.hsl(b.hue, b.sat + 10, Math.max(15, b.light - 26), alpha * (0.10 + s.random() * 0.16));
            ctx.beginPath();
            ctx.arc(gx, gy, gs, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Тёмный ободок — краска скапливается по краю */
        ctx.strokeStyle = SS.hsl(b.hue, b.sat + 12, Math.max(16, b.light - 28), alpha * 0.72);
        ctx.lineWidth = Math.max(1.4, R * 0.026);
        ctx.stroke();

        /* Второй контур, чуть меньше — эффект «высохшего кольца» */
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
            const a = (i / steps) * SS.TAU;
            let mod = 0.86;
            mod += Math.sin(a * b.lobes + b.rot + 0.4) * b.irregular * 0.7;
            mod += (s.noise(Math.cos(a) * 2.1 + b.seed + 7, Math.sin(a) * 2.1) - 0.5) * 0.18;
            const rr = R * mod;
            const px = b.x + Math.cos(a) * rr;
            const py = b.y + Math.sin(a) * rr;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.strokeStyle = SS.hsl(b.hue, b.sat, b.light - 6, alpha * 0.16);
        ctx.lineWidth = Math.max(1, R * 0.010);
        ctx.stroke();

        /* Внутренняя «лужица» убрана: акварель плоская, блик делал каплю
         * похожей на мармелад. Вместо этого — неоднородность заливки:
         * несколько мягких пятен другого тона внутри контура. */
        for (let i = 0; i < 4; i++) {
            const wa = s.random() * SS.TAU;
            const wr = Math.sqrt(s.random()) * R * 0.55;
            const wx = b.x + Math.cos(wa) * wr;
            const wy = b.y + Math.sin(wa) * wr;
            const wrr = R * (0.18 + s.random() * 0.26);
            const patch = ctx.createRadialGradient(wx, wy, 0, wx, wy, wrr);
            const lighter = s.random() > 0.5;
            patch.addColorStop(0, SS.hsl(
                b.hue + (lighter ? 8 : -8),
                b.sat - (lighter ? 18 : 0),
                lighter ? b.light + 14 : Math.max(14, b.light - 18),
                alpha * 0.16
            ));
            patch.addColorStop(1, SS.hsl(b.hue, b.sat, b.light, 0));
            ctx.fillStyle = patch;
            ctx.beginPath();
            ctx.arc(wx, wy, wrr, 0, SS.TAU);
            ctx.fill();
        }

        ctx.restore();
    },

    updateBursts(s, dt) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        for (let i = s.bursts.length - 1; i >= 0; i--) {
            const p = s.bursts[i];
            p.x += p.vx * dt * 6;
            p.y += p.vy * dt * 6;
            p.vx *= Math.max(0, 1 - dt * 3.4);
            p.vy *= Math.max(0, 1 - dt * 3.4);
            p.life -= dt * 0.12;
            if (p.life <= 0) {
                s.bursts.splice(i, 1);
                continue;
            }
            const a = p.a * Math.min(1, p.life * 2.2);
            ctx.fillStyle = SS.hsl(p.hue, p.sat, p.light, a * 0.55);
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
