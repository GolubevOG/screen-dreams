/* Orbit Clock — солнечная система как часы.
 *
 * В центре солнце, вокруг — планеты на орбитах. Каждая планета отвечает
 * за свой разряд времени: секунды, минуты, часы, день года. Положение на
 * орбите = доля прошедшего периода, поэтому один оборот секундной планеты
 * занимает 60 секунд, минутной — час и так далее.
 *
 * Орбиты эллиптические (наклон камеры), поэтому сцена выглядит как вид
 * на планетную систему сбоку, а не как плоская диаграмма.
 *
 * Слои: звёзды → орбиты → следы планет → солнце с короной → планеты →
 * подписи → цифровое время → виньетка.
 */
SS.start({
    title: 'Orbit Clock',

    init(s) {
        s.random = SS.rng(1610);
        s.noise = SS.makeNoise(8080);

        /* Звёзды */
        s.stars = [];
        for (let i = 0; i < 380; i++) {
            s.stars.push({
                x: s.random(),
                y: s.random(),
                r: 0.3 + s.random() * 1.2,
                a: 0.12 + s.random() * 0.55,
                ph: s.random() * SS.TAU,
                sp: 0.2 + s.random() * 1.1
            });
        }

        /* Планеты: орбита, размер, цвет, имя, наклон орбиты.
         * Периоды: 60 с — секунды, час — минуты, 12 ч — часы, год — дни. */
        s.planets = [
            { orbit: 0.13, size: 0.011, hue: 28, sat: 75, light: 68, name: 'СЕК', tiltY: 0.42, frac: 0 },
            { orbit: 0.21, size: 0.016, hue: 205, sat: 70, light: 66, name: 'МИН', tiltY: 0.47, frac: 0 },
            { orbit: 0.30, size: 0.021, hue: 155, sat: 60, light: 60, name: 'ЧАС', tiltY: 0.52, frac: 0 },
            { orbit: 0.40, size: 0.016, hue: 325, sat: 65, light: 68, name: 'ДЕНЬ', tiltY: 0.57, frac: 0 }
        ];

        /* След планеты: массив прошлых точек (короткий хвост) */
        for (let i = 0; i < s.planets.length; i++) {
            s.planets[i].trail = [];
        }

        s.spin = 0;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        const m = Math.min(w, h);
        const cx = w * 0.5;
        const cy = h * 0.5;

        const now = new Date();
        const secs = now.getSeconds() + now.getMilliseconds() / 1000;
        const mins = now.getMinutes() + secs / 60;
        const hours = now.getHours() % 12 + mins / 60;
        const dayOfYear = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 86400000);

        /* Значения для планет: доля периода 0..1 */
        const fractions = [
            secs / 60,
            mins / 60,
            hours / 12,
            dayOfYear / 365
        ];

        /* Фон */
        const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 1.0);
        bg.addColorStop(0, '#101a33');
        bg.addColorStop(0.4, '#070c1a');
        bg.addColorStop(1, '#010206');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Туманности на фоне: два цветных пятна, чтобы небо не было монотонным */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.18, h * 0.22, m * 0.55, 'rgba(90,70,190,0.9)', 0.055);
        SS.glow(ctx, w * 0.82, h * 0.78, m * 0.50, 'rgba(40,120,160,0.9)', 0.045);
        ctx.restore();

        /* Звёзды с лёгким параллаксом — общий поворот очень медленный */
        this.drawStars(s, t, w, h);

        /* Масштаб системы: чуть дышит */
        const scale = m * 1.28;
        const breath = 0.98 + 0.02 * Math.sin(t * 0.22);

        /* Орбиты */
        ctx.save();
        for (let i = 0; i < s.planets.length; i++) {
            const p = s.planets[i];
            const r = p.orbit * scale * breath;
            ctx.strokeStyle = SS.hsl(p.hue, 40, 60, 0.10);
            ctx.lineWidth = 1;
            ctx.beginPath();
            // Эллипс: наклон камеры
            ctx.ellipse(cx, cy, r, r * p.tiltY, 0, 0, SS.TAU);
            ctx.stroke();

            // Второй, более яркий пунктир — «освещённая» часть орбиты
            ctx.strokeStyle = SS.hsl(p.hue, 60, 65, 0.05);
            ctx.setLineDash([2, 8]);
            ctx.beginPath();
            ctx.ellipse(cx, cy, r, r * p.tiltY, 0, 0, SS.TAU);
            ctx.stroke();
            ctx.setLineDash([]);
        }
        ctx.restore();

        this.drawSun(s, cx, cy, scale, t);

        /* Планеты и следы */
        for (let i = 0; i < s.planets.length; i++) {
            this.drawPlanet(s, s.planets[i], fractions[i], cx, cy, scale * breath, t, dt, i);
        }

        this.drawClockText(s, now, cx, cy, m);

        SS.vignette(ctx, w, h, 0.88);
    },

    drawStars(s, t, w, h) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = st.a * (0.3 + 0.7 * Math.sin(t * st.sp + st.ph));
            if (a < 0.02) continue;
            ctx.fillStyle = 'rgba(210,225,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x * w, st.y * h, st.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Солнце: ядро, корона, протуберанцы, лучи. */
    drawSun(s, cx, cy, scale, t) {
        const { ctx } = s;
        const R = scale * 0.042;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Корона: широкое тёплое свечение */
        const corona = 0.9 + 0.1 * Math.sin(t * 0.7);
        SS.glow(ctx, cx, cy, R * 7.0 * corona, 'rgba(255,170,60,0.9)', 0.16);
        SS.glow(ctx, cx, cy, R * 3.2 * corona, 'rgba(255,210,110,0.9)', 0.30);
        SS.glow(ctx, cx, cy, R * 1.7, 'rgba(255,240,190,0.95)', 0.55);

        /* Лучи: медленно вращающиеся клинья */
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * 0.06);
        for (let i = 0; i < 16; i++) {
            const a = (i / 16) * SS.TAU;
            const len = R * (2.4 + 1.6 * Math.abs(Math.sin(i * 2.1 + t * 0.5)));
            const grad = ctx.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
            grad.addColorStop(0, 'rgba(255,225,150,0.20)');
            grad.addColorStop(1, 'rgba(255,190,90,0)');
            ctx.strokeStyle = grad;
            ctx.lineWidth = Math.max(1, R * 0.12);
            ctx.beginPath();
            ctx.moveTo(Math.cos(a) * R, Math.sin(a) * R);
            ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
            ctx.stroke();
        }
        ctx.restore();

        /* Ядро */
        const core = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, 0, cx, cy, R);
        core.addColorStop(0, '#ffffff');
        core.addColorStop(0.35, '#fff5cf');
        core.addColorStop(0.7, '#ffd166');
        core.addColorStop(1, '#f08a1e');
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.fill();

        ctx.restore();
    },

    /** Планета: след по орбите, тело с терминатором, подпись. */
    drawPlanet(s, p, frac, cx, cy, scale, t, dt, index) {
        const { ctx, w, h } = s;
        const r = p.orbit * scale;

        // Угол: 0 сверху, движение по часовой стрелке
        const ang = frac * SS.TAU - Math.PI / 2;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r * p.tiltY;

        /* След: последние точки, затухают */
        p.trail.push({ x: px, y: py });
        if (p.trail.length > 30) p.trail.shift();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < p.trail.length - 1; i++) {
            const q = p.trail[i];
            const a = (i / p.trail.length) * 0.22;
            ctx.strokeStyle = SS.hsl(p.hue, p.sat, p.light + 10, a);
            ctx.lineWidth = Math.max(1, p.size * scale * 0.9 * (i / p.trail.length));
            ctx.beginPath();
            ctx.moveTo(q.x, q.y);
            ctx.lineTo(p.trail[i + 1].x, p.trail[i + 1].y);
            ctx.stroke();
        }
        ctx.restore();

        const R = p.size * scale;

        /* Свечение планеты */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, px, py, R * 5, SS.hsl(p.hue, p.sat, p.light, 0.9), 0.20);
        ctx.restore();

        /* Тело: свет со стороны солнца */
        const toSunX = cx - px;
        const toSunY = cy - py;
        const len = Math.max(1, Math.hypot(toSunX, toSunY));
        const lx = toSunX / len;
        const ly = toSunY / len;

        const body = ctx.createRadialGradient(
            px + lx * R * 0.45, py + ly * R * 0.45, R * 0.05,
            px, py, R * 1.05
        );
        body.addColorStop(0, SS.hsl(p.hue, p.sat * 0.5, p.light + 28, 1));
        body.addColorStop(0.45, SS.hsl(p.hue, p.sat, p.light, 1));
        body.addColorStop(1, SS.hsl(p.hue, p.sat + 10, Math.max(8, p.light - 42), 1));
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.arc(px, py, R, 0, SS.TAU);
        ctx.fill();

        /* Кольцо-подпись: тонкая дуга вокруг планеты, длина = доля периода */
        ctx.save();
        ctx.strokeStyle = SS.hsl(p.hue, p.sat, p.light + 20, 0.35);
        ctx.lineWidth = Math.max(1, R * 0.22);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(px, py, R * 1.9, -Math.PI / 2, -Math.PI / 2 + frac * SS.TAU);
        ctx.stroke();
        ctx.restore();

        /* Подпись — только у крупных планет и не мешает */
        if (index >= 1) {
            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = '600 ' + Math.max(9, R * 0.8) + 'px "Segoe UI", system-ui, sans-serif';
            ctx.fillStyle = SS.hsl(p.hue, 45, 78, 0.6);
            ctx.fillText(p.name, px, py - R * 3.2);
            ctx.restore();
        }
    },

    /** Цифровое время — в правом верхнем углу, приглушённо. */
    drawClockText(s, now, cx, cy, m) {
        const { ctx, w, h } = s;
        const pad = (n) => (n < 10 ? '0' + n : '' + n);

        ctx.save();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '200 ' + Math.max(18, m * 0.045) + 'px "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(230,238,255,0.62)';
        ctx.fillText(pad(now.getHours()) + ':' + pad(now.getMinutes()), w - m * 0.055 - m * 0.16, h - m * 0.12);

        ctx.font = '300 ' + Math.max(10, m * 0.017) + 'px "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(170,190,225,0.34)';
        const days = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
        const months = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
        ctx.fillText(days[now.getDay()] + ', ' + now.getDate() + ' ' + months[now.getMonth()],
            w - m * 0.055 - m * 0.16, h - m * 0.12 + m * 0.038);
        ctx.restore();
    }
});
