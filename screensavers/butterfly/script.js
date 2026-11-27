/* Butterfly — бабочки в ночном саду.
 *
 * Слои: ночной градиент → кроны сверху и трава снизу (тёмные силуэты с
 * обводкой от луны) → тёплое световое пятно и пыльца → соцветия на земле,
 * каждое с мягким ореолом → бабочки (дальние мелкие и тусклые, ближние
 * крупные с прожилками, глазчатыми пятнами и свечением по кромке) → виньетка.
 * Крыло сжимается по горизонтали в такт взмаху — читается силуэт.
 */
SS.start({
    title: 'Butterfly',

    init(s) {
        s.random = SS.rng(31415);
        const rnd = s.random;

        // Кроны сверху: крупные тёмные кляксы с обводкой
        s.canopy = [];
        for (let i = 0; i < 22; i++) {
            s.canopy.push({
                x: rnd() * s.w,
                y: -s.h * 0.16 + rnd() * s.h * 0.14,
                r: s.h * (0.05 + rnd() * 0.11),
                ph: rnd() * SS.TAU,
                sp: 0.1 + rnd() * 0.2
            });
        }

        // Трава внизу: изогнутые стебли
        s.grass = [];
        for (let i = 0; i < 130; i++) {
            s.grass.push({
                x: rnd() * s.w,
                h: s.h * (0.06 + rnd() * 0.2),
                lean: (rnd() - 0.5) * 0.6,
                w: 1 + rnd() * 2.4,
                ph: rnd() * SS.TAU,
                lit: 0.2 + rnd() * 0.5
            });
        }

        // Соцветия: тёплые огоньки у земли
        s.blooms = [];
        for (let i = 0; i < 9; i++) {
            s.blooms.push({
                x: s.w * (0.04 + rnd() * 0.92),
                y: s.h * (0.78 + rnd() * 0.18),
                r: 10 + rnd() * 26,
                hue: rnd() < 0.6 ? 38 + rnd() * 16 : 330 + rnd() * 20,
                ph: rnd() * SS.TAU,
                sp: 0.3 + rnd() * 0.6
            });
        }

        // Бабочки — тёплые медные и розовые, без радуги
        const wings = [
            [24, 94, 68],
            [338, 88, 72],
            [14, 92, 70],
            [312, 84, 74],
            [40, 96, 72]
        ];
        s.flies = [];
        for (let i = 0; i < 20; i++) {
            const d = Math.pow(rnd(), 1.3);
            const c = wings[Math.floor(rnd() * wings.length)];
            // Больше половины летают в средней полосе кадра
            s.flies.push({
                d: d,
                x: s.w * (0.08 + rnd() * 0.84),
                y: s.h * (0.18 + rnd() * 0.62),
                size: 5 + d * d * 26,
                vx: (rnd() - 0.5) * 22 * (0.4 + d),
                vy: (rnd() - 0.5) * 18 * (0.4 + d),
                flap: rnd() * SS.TAU,
                flapSpeed: 4.4 + rnd() * 5,
                wob: rnd() * SS.TAU,
                wobSpeed: 0.4 + rnd() * 1.2,
                hue: c[0],
                sat: c[1],
                lit: c[2]
            });
        }
        s.flies.sort((a, b) => a.d - b.d);

        // Пыльца
        s.pollen = [];
        for (let i = 0; i < 150; i++) {
            s.pollen.push({
                x: rnd() * s.w,
                y: rnd() * s.h,
                r: 0.6 + rnd() * 1.8,
                vy: -3 - rnd() * 12,
                vx: (rnd() - 0.5) * 10,
                a: 0.08 + rnd() * 0.30,
                ph: rnd() * SS.TAU
            });
        }

        // Цветной туман в глубине: низкое разрешение, растягиваем с blur
        s.hazeW = Math.max(48, Math.round(s.w / 12));
        s.hazeH = Math.max(32, Math.round(s.h / 12));
        s.haze = document.createElement('canvas');
        s.haze.width = s.hazeW;
        s.haze.height = s.hazeH;
        const hctx = s.haze.getContext('2d');
        const hazeTints = [
            [205, 55, 58],
            [168, 50, 54],
            [32, 70, 62],
            [320, 45, 58]
        ];
        for (let i = 0; i < 40; i++) {
            const c = hazeTints[Math.floor(rnd() * hazeTints.length)];
            const hx = rnd() * s.hazeW;
            const hy = rnd() * s.hazeH;
            const hr = 4 + rnd() * 14;
            const g = hctx.createRadialGradient(hx, hy, 0, hx, hy, hr);
            g.addColorStop(0, 'hsla(' + c[0] + ',' + c[1] + '%,' + c[2] + '%,' + (0.16 + rnd() * 0.3) + ')');
            g.addColorStop(1, 'hsla(' + c[0] + ',' + c[1] + '%,' + c[2] + '%,0)');
            hctx.fillStyle = g;
            hctx.beginPath();
            hctx.arc(hx, hy, hr, 0, SS.TAU);
            hctx.fill();
        }
    },

    frame(s) {
        const { ctx, w, h } = s;
        const breath = 0.92 + 0.08 * Math.sin(s.t * 0.23);

        // Ночь: сверху сине-зелёное свечение, к земле глубже
        const bg = ctx.createLinearGradient(w * 0.3, 0, w * 0.7, h);
        bg.addColorStop(0, '#152a33');
        bg.addColorStop(0.35, '#0e1e28');
        bg.addColorStop(0.72, '#081219');
        bg.addColorStop(1, '#03080c');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Луна: сильное холодное пятно вверху слева
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.2, h * 0.06, Math.min(w, h) * 0.55, 'rgba(150,210,225,0.5)', 0.18 * breath);
        SS.glow(ctx, w * 0.78, h * 0.22, Math.min(w, h) * 0.42, 'rgba(255,176,110,0.42)', 0.10 * breath);

        // Туман глубины: облачный слой, мягкий за счёт растягивания и blur
        ctx.globalAlpha = 0.62 + 0.14 * Math.sin(s.t * 0.17);
        ctx.filter = 'blur(' + Math.round(10 * s.quality) + 'px)';
        ctx.drawImage(s.haze, -s.w * 0.03, -s.h * 0.03, s.w * 1.06, s.h * 1.06);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        drawCanopy(s, breath);
        drawBlooms(s, breath);

        // Пыльца
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.pollen.length; i++) {
            const p = s.pollen[i];
            p.y += p.vy * s.dt;
            p.x += (p.vx + Math.sin(s.t * 0.8 + p.ph) * 8) * s.dt;
            if (p.y < -4) {
                p.y = s.h + 4;
                p.x = s.random() * s.w;
            }
            ctx.globalAlpha = p.a * (0.55 + 0.45 * Math.sin(s.t * 1.7 + p.ph));
            ctx.fillStyle = '#ffe6b8';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.restore();

        for (let i = 0; i < s.flies.length; i++) {
            updateFly(s, s.flies[i]);
            drawFly(s, s.flies[i], breath);
        }

        drawGrass(s, breath);
        SS.vignette(ctx, w, h, 0.82);
    }
});

function drawCanopy(s, breath) {
    const { ctx } = s;
    ctx.save();
    for (let i = 0; i < s.canopy.length; i++) {
        const c = s.canopy[i];
        ctx.beginPath();
        ctx.arc(c.x, c.y + Math.sin(s.t * c.sp + c.ph) * 4, c.r, 0, SS.TAU);
        ctx.fillStyle = '#050d11';
        ctx.fill();
        // Луна подсвечивает нижнюю кромку листвы
        ctx.beginPath();
        ctx.arc(c.x, c.y + Math.sin(s.t * c.sp + c.ph) * 4, c.r * 0.97, Math.PI * 0.15, Math.PI * 0.85);
        ctx.strokeStyle = 'rgba(120,180,195,0.10)';
        ctx.lineWidth = 2;
        ctx.stroke();
    }
    ctx.restore();
}

function drawBlooms(s, breath) {
    const { ctx } = s;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < s.blooms.length; i++) {
        const b = s.blooms[i];
        const pulse = 0.55 + 0.45 * Math.sin(s.t * b.sp + b.ph);
        SS.glow(ctx, b.x, b.y, b.r * 3.6, 'hsla(' + b.hue + ',95%,68%,0.55)', 0.16 * pulse * breath);
        // Сердцевина цветка — три точки
        for (let k = -1; k <= 1; k++) {
            ctx.beginPath();
            ctx.arc(b.x + k * b.r * 0.32, b.y + Math.abs(k) * b.r * 0.16, b.r * 0.17, 0, SS.TAU);
            ctx.fillStyle = 'hsla(' + b.hue + ',100%,' + (74 + pulse * 14) + '%,' + (0.5 + pulse * 0.35).toFixed(3) + ')';
            ctx.fill();
        }
    }
    ctx.restore();
}

function drawGrass(s, breath) {
    const { ctx } = s;
    const baseY = s.h + 2;
    ctx.save();

    // Земля: тёмная полоса с тёплым краем, чтобы трава не висела в воздухе
    const groundY = s.h * 0.94;
    const gg = ctx.createLinearGradient(0, groundY - s.h * 0.05, 0, s.h);
    gg.addColorStop(0, 'rgba(2,7,8,0)');
    gg.addColorStop(0.5, 'rgba(2,7,8,0.75)');
    gg.addColorStop(1, 'rgba(1,4,5,0.98)');
    ctx.fillStyle = gg;
    ctx.fillRect(0, groundY - s.h * 0.05, s.w, s.h);

    ctx.lineCap = 'round';
    for (let i = 0; i < s.grass.length; i++) {
        const g = s.grass[i];
        const sway = Math.sin(s.t * 0.7 + g.ph) * g.h * 0.10;
        const tipX = g.x + g.lean * g.h * 0.4 + sway;
        const tipY = baseY - g.h;
        ctx.beginPath();
        ctx.moveTo(g.x, baseY);
        ctx.quadraticCurveTo(g.x + g.lean * g.h * 0.1, baseY - g.h * 0.55, tipX, tipY);
        ctx.strokeStyle = 'rgba(6,16,14,0.95)';
        ctx.lineWidth = g.w * 1.8;
        ctx.stroke();
        // Тёплая кромка от соцветий
        ctx.strokeStyle = 'hsla(38,90%,60%,' + (0.07 * g.lit * breath).toFixed(3) + ')';
        ctx.lineWidth = g.w * 0.6;
        ctx.stroke();
    }
    ctx.restore();
}

function updateFly(s, f) {
    const t = s.t;
    f.x += (f.vx + Math.sin(t * f.wobSpeed + f.wob) * 26 * (0.4 + f.d)) * s.dt;
    f.y += (f.vy + Math.cos(t * f.wobSpeed * 0.8 + f.wob) * 20 * (0.4 + f.d)) * s.dt;
    f.flap += f.flapSpeed * s.dt;

    const m = f.size * 2;
    if (f.x < -m) f.x = s.w + m;
    if (f.x > s.w + m) f.x = -m;
    if (f.y < -m) f.y = s.h * 0.75;
    if (f.y > s.h * 0.86) f.y = s.h * 0.12;
}

function drawFly(s, f, breath) {
    const { ctx } = s;
    const flap = Math.sin(f.flap);
    // Крыло складывается: спред 0.34..1
    const spread = 0.34 + 0.66 * Math.abs(Math.cos(f.flap));
    const size = f.size * breath;
    const alpha = 0.4 + f.d * 0.58;

    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(Math.atan2(f.vy, f.vx) * 0.16 + Math.sin(f.flap * 0.5) * 0.1);

    const bodyL = f.lit * (0.62 + f.d * 0.38);

    if (f.d > 0.4) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, 0, 0, size * 2.8, 'hsla(' + f.hue + ',' + f.sat + '%,' + f.lit + '%,0.6)', 0.18 * f.d * breath);
        ctx.restore();
    }

    const up = ctx.createLinearGradient(0, -size, 0, size * 0.4);
    up.addColorStop(0, 'hsla(' + f.hue + ',' + f.sat + '%,' + Math.min(92, bodyL + 24) + '%,' + alpha.toFixed(3) + ')');
    up.addColorStop(0.62, 'hsla(' + (f.hue - 8) + ',' + f.sat + '%,' + bodyL + '%,' + (alpha * 0.94).toFixed(3) + ')');
    up.addColorStop(1, 'hsla(' + (f.hue - 16) + ',' + Math.round(f.sat * 0.8) + '%,' + Math.round(bodyL * 0.5) + '%,' + (alpha * 0.6).toFixed(3) + ')');

    for (let w = -1; w <= 1; w += 2) {
        // Большое крыло
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(
            w * size * 0.55 * spread, -size * 1.2,
            w * size * 1.55 * spread, -size * 0.8,
            w * size * 1.14 * spread, size * 0.02
        );
        ctx.bezierCurveTo(
            w * size * 1.38 * spread, size * 0.36,
            w * size * 0.5 * spread, size * 0.42,
            0, size * 0.1
        );
        ctx.closePath();
        ctx.fillStyle = up;
        ctx.fill();

        // Нижнее малое крыло
        ctx.beginPath();
        ctx.moveTo(0, size * 0.08);
        ctx.bezierCurveTo(
            w * size * 0.76 * spread, size * 0.3,
            w * size * 1.06 * spread, size * 0.74,
            w * size * 0.5 * spread, size * 0.94
        );
        ctx.bezierCurveTo(
            w * size * 0.24 * spread, size * 0.82,
            w * size * 0.1 * spread, size * 0.46,
            0, size * 0.3
        );
        ctx.closePath();
        ctx.fillStyle = up;
        ctx.fill();

        // Прожилки и светлая кромка
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'hsla(' + (f.hue + 22) + ',95%,84%,' + (0.10 + f.d * 0.32).toFixed(3) + ')';
        ctx.lineWidth = Math.max(0.6, size * 0.028);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(w * size * 1.1 * spread, -size * 0.62);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, size * 0.16);
        ctx.lineTo(w * size * 0.64 * spread, size * 0.76);
        ctx.stroke();
        ctx.restore();

        // Глазчатое пятно
        if (f.d > 0.28) {
            const ex = w * size * 0.94 * spread;
            const ey = -size * 0.44;
            ctx.beginPath();
            ctx.ellipse(ex, ey, size * 0.17, size * 0.14, 0, 0, SS.TAU);
            ctx.fillStyle = 'rgba(18,8,16,' + (0.4 + f.d * 0.3).toFixed(3) + ')';
            ctx.fill();
            ctx.beginPath();
            ctx.arc(ex, ey, size * 0.065, 0, SS.TAU);
            ctx.fillStyle = 'hsla(48,100%,80%,' + (0.45 + f.d * 0.5).toFixed(3) + ')';
            ctx.fill();
        }
    }

    // Тельце
    ctx.beginPath();
    ctx.ellipse(0, size * 0.12, size * 0.075, size * 0.5, 0, 0, SS.TAU);
    ctx.fillStyle = 'hsla(28,32%,' + Math.round(10 + f.d * 18) + '%,0.95)';
    ctx.fill();

    // Усики
    ctx.strokeStyle = 'hsla(30,42%,' + Math.round(22 + f.d * 30) + '%,0.8)';
    ctx.lineWidth = Math.max(0.5, size * 0.032);
    ctx.lineCap = 'round';
    for (let w = -1; w <= 1; w += 2) {
        ctx.beginPath();
        ctx.moveTo(0, -size * 0.32);
        ctx.quadraticCurveTo(w * size * 0.22, -size * 0.78, w * size * 0.36, -size * 1.0);
        ctx.stroke();
    }

    ctx.restore();
}
