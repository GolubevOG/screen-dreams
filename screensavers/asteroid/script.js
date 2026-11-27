/* Asteroid — полёт сквозь пояс астероидов.
 *
 * Слои: звёздное поле в трёх глубинах → туманность и боковой свет →
 * пыль, летящая навстречу → камни (дальние мелкие, ближние крупные
 * с кратерами и подсветкой от верхнего левого источника) → виньетка.
 * Ближние камни быстрее и контрастнее — отсюда ощущение глубины.
 */
SS.start({
    title: 'Asteroid',

    init(s) {
        s.random = SS.rng(20240501);
        const rnd = s.random;

        s.stars = [];
        const layers = [
            { count: 190, r: [0.4, 0.9], speed: [5, 12], alpha: [0.18, 0.42] },
            { count: 105, r: [0.8, 1.5], speed: [14, 27], alpha: [0.34, 0.66] },
            { count: 45, r: [1.3, 2.5], speed: [32, 55], alpha: [0.55, 0.95] }
        ];
        for (let l = 0; l < layers.length; l++) {
            const L = layers[l];
            for (let i = 0; i < L.count; i++) {
                s.stars.push({
                    x: rnd() * s.w,
                    y: rnd() * s.h,
                    r: SS.lerp(L.r[0], L.r[1], rnd()),
                    v: SS.lerp(L.speed[0], L.speed[1], rnd()),
                    a: SS.lerp(L.alpha[0], L.alpha[1], rnd()),
                    ph: rnd() * SS.TAU,
                    tw: 0.6 + rnd() * 1.6,
                    color: starTint(rnd)
                });
            }
        }

        // Камни: глубина d (0 — далеко, 1 — у камеры) задаёт размер и скорость
        s.rocks = [];
        for (let i = 0; i < 18; i++) s.rocks.push(makeRock(s, rnd, true));
        s.rocks.sort((a, b) => a.d - b.d);

        // Пыль — короткие штрихи по потоку движения
        s.dust = [];
        for (let i = 0; i < 80; i++) {
            s.dust.push({
                x: rnd() * s.w,
                y: rnd() * s.h,
                len: 5 + rnd() * 24,
                v: 110 + rnd() * 190,
                a: 0.04 + rnd() * 0.12
            });
        }

        // Облачный слой рисуем один раз в низком разрешении:
        s.cloudW = Math.max(60, Math.round(s.w / 10));
        s.cloudH = Math.max(40, Math.round(s.h / 10));
        s.cloud = document.createElement('canvas');
        s.cloud.width = s.cloudW;
        s.cloud.height = s.cloudH;
        const cctx = s.cloud.getContext('2d');
        const tints = [
            [215, 45, 62],
            [265, 40, 60],
            [195, 50, 58],
            [230, 20, 66]
        ];
        for (let i = 0; i < 34; i++) {
            const t = tints[Math.floor(rnd() * tints.length)];
            const cx = rnd() * s.cloudW;
            const cy = rnd() * s.cloudH;
            const cr = 4 + rnd() * 16;
            const g = cctx.createRadialGradient(cx, cy, 0, cx, cy, cr);
            g.addColorStop(0, 'hsla(' + t[0] + ',' + t[1] + '%,' + t[2] + '%,' + (0.14 + rnd() * 0.26) + ')');
            g.addColorStop(1, 'hsla(' + t[0] + ',' + t[1] + '%,' + t[2] + '%,0)');
            cctx.fillStyle = g;
            cctx.beginPath();
            cctx.arc(cx, cy, cr, 0, SS.TAU);
            cctx.fill();
        }
    },

    frame(s) {
        const breath = 0.86 + 0.14 * Math.sin(s.t * 0.26);

        drawSpace(s, breath);
        drawStars(s, breath);

        // Дальние камни и пыль — до ближних
        for (let i = 0; i < s.rocks.length; i++) {
            const rock = s.rocks[i];
            if (rock.d > 0.62) continue;
            updateRock(s, rock);
            drawRock(s, rock, breath);
        }

        drawDust(s);

        for (let i = 0; i < s.rocks.length; i++) {
            const rock = s.rocks[i];
            if (rock.d <= 0.62) continue;
            updateRock(s, rock);
            drawRock(s, rock, breath);
        }

        // Атмосферная дымка у краёв кадра
        SS.vignette(s.ctx, s.w, s.h, 0.82);
    }
});

/** Оттенок звезды: холодный, белый или тёплый — редко и мало, чтобы не было радуги. */
function starTint(rnd) {
    const k = rnd();
    if (k < 0.62) return '#ffffff';
    if (k < 0.85) return '#d8e6ff';
    return '#ffe6c4';
}

/** Камень: неправильный многоугольник, кратеры и параметры движения. */function makeRock(s, rnd, initial) {
    const d = Math.pow(rnd(), 1.4);
    const size = 7 + d * 52;
    const count = 7 + Math.floor(rnd() * 4);
    const verts = [];
    for (let i = 0; i < count; i++) {
        verts.push({
            a: (i / count) * SS.TAU,
            r: 0.68 + rnd() * 0.34
        });
    }
    const craters = [];
    const cr = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < cr; i++) {
        craters.push({
            x: (rnd() - 0.5) * 0.9,
            y: (rnd() - 0.5) * 0.9,
            r: 0.08 + rnd() * 0.16
        });
    }
    return {
        d: d,
        x: rnd() * s.w,
        y: initial ? rnd() * s.h : -size * 2,
        size: size,
        speed: 24 + d * 96,
        drift: (rnd() - 0.5) * 26 * (0.4 + d),
        rot: rnd() * SS.TAU,
        rotSpeed: (rnd() - 0.5) * 0.5,
        verts: verts,
        craters: craters,
        hue: 24 + rnd() * 18
    };
}

function updateRock(s, rock) {
    rock.y += rock.speed * s.dt;
    rock.x += rock.drift * s.dt;
    rock.rot += rock.rotSpeed * s.dt;
    if (rock.y - rock.size > s.h) {
        rock.y = -rock.size * 2;
        rock.x = s.random() * s.w;
    }
    if (rock.x < -rock.size * 2) rock.x = s.w + rock.size;
    if (rock.x > s.w + rock.size * 2) rock.x = -rock.size;
}

function drawSpace(s, breath) {
    const { ctx, w, h } = s;
    const bg = ctx.createLinearGradient(w * 0.2, 0, w * 0.8, h);
    bg.addColorStop(0, '#121832');
    bg.addColorStop(0.45, '#0a0e1e');
    bg.addColorStop(1, '#03040b');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Туманность: несколько холодных сгустков, дышат в противофазе
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const R = Math.max(w, h);
    SS.glow(ctx, w * 0.22, h * 0.26, R * 0.7, 'rgba(56,126,235,0.42)', 0.30 * breath);
    SS.glow(ctx, w * 0.46, h * 0.10, R * 0.45, 'rgba(120,90,220,0.40)', 0.22 * breath);
    SS.glow(ctx, w * 0.80, h * 0.74, R * 0.66, 'rgba(178,72,196,0.42)', 0.22 * (1.7 - breath));
    SS.glow(ctx, w * 0.62, h * 0.94, R * 0.5, 'rgba(36,150,190,0.40)', 0.16 * (1.7 - breath));
    // источник света слева сверху — им подсвечены камни
    SS.glow(ctx, w * 0.05, 0, R * 0.5, 'rgba(255,236,198,0.6)', 0.20);
    ctx.restore();

    // Млечная полоса — мягкое диагональное пятно без жёстких краёв
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(w * 0.45, h * 0.5);
    ctx.rotate(-0.62);
    const bandH = h * 0.34;
    const band = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.62);
    band.addColorStop(0, 'rgba(150,175,235,0.13)');
    band.addColorStop(0.55, 'rgba(120,140,215,0.06)');
    band.addColorStop(1, 'rgba(90,120,200,0)');
    ctx.save();
    ctx.scale(1, bandH / (w * 0.62));
    ctx.fillStyle = band;
    ctx.beginPath();
    ctx.arc(0, 0, w * 0.62, 0, SS.TAU);
    ctx.fill();
    ctx.restore();
    ctx.restore();

    // Облачный слой: низкое разрешение + blur при растягивании = мягкая дымка
    const dx = Math.sin(s.t * 0.03) * s.w * 0.02;
    const dy = Math.cos(s.t * 0.021) * s.h * 0.02;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.6 + 0.16 * Math.sin(s.t * 0.22);
    ctx.filter = 'blur(' + Math.round(14 * s.quality) + 'px)';
    ctx.drawImage(s.cloud, dx - s.w * 0.06, dy - s.h * 0.06, s.w * 1.12, s.h * 1.12);
    ctx.filter = 'none';
    ctx.restore();
}

function drawStars(s, breath) {
    const { ctx } = s;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < s.stars.length; i++) {
        const st = s.stars[i];
        st.y += st.v * s.dt;
        if (st.y > s.h + 2) {
            st.y = -2;
            st.x = s.random() * s.w;
        }
        const tw = 0.65 + 0.35 * Math.sin(s.t * st.tw + st.ph);
        ctx.globalAlpha = st.a * tw * breath;
        ctx.fillStyle = st.color;
        ctx.beginPath();
        ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
        ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.restore();
}

function drawDust(s) {
    const { ctx } = s;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (let i = 0; i < s.dust.length; i++) {
        const p = s.dust[i];
        p.y += p.v * s.dt;
        if (p.y - p.len > s.h) {
            p.y = -p.len;
            p.x = s.random() * s.w;
        }
        ctx.strokeStyle = 'rgba(178,205,255,' + p.a.toFixed(3) + ')';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x, p.y - p.len);
        ctx.stroke();
    }
    ctx.restore();
}

function drawRock(s, rock, breath) {
    const { ctx } = s;
    ctx.save();
    ctx.translate(rock.x, rock.y);
    ctx.rotate(rock.rot);

    ctx.beginPath();
    for (let i = 0; i < rock.verts.length; i++) {
        const v = rock.verts[i];
        const x = Math.cos(v.a) * v.r * rock.size;
        const y = Math.sin(v.a) * v.r * rock.size;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.closePath();

    // Освещённая сторона — верхний левый край; светлеет с приближением
    const light = (0.35 + rock.d * 0.5) * breath;
    const grad = ctx.createRadialGradient(
        -rock.size * 0.38, -rock.size * 0.42, rock.size * 0.08,
        0, 0, rock.size * 1.15
    );
    grad.addColorStop(0, 'hsl(' + rock.hue + ',26%,' + (34 + rock.d * 22) * light + '%)');
    grad.addColorStop(0.55, 'hsl(' + (rock.hue - 4) + ',20%,' + (17 + rock.d * 12) * light + '%)');
    grad.addColorStop(1, 'hsl(' + (rock.hue - 8) + ',18%,' + (6 + rock.d * 5) * light + '%)');
    ctx.fillStyle = grad;
    ctx.fill();

    // Кратеры — тёмные впадины с подсвеченной кромкой
    for (let i = 0; i < rock.craters.length; i++) {
        const c = rock.craters[i];
        const cx = c.x * rock.size * 0.85;
        const cy = c.y * rock.size * 0.85;
        const cr = c.r * rock.size;
        ctx.beginPath();
        ctx.ellipse(cx, cy, cr, cr * 0.82, 0.4, 0, SS.TAU);
        ctx.fillStyle = 'rgba(6,7,12,' + (0.32 + rock.d * 0.2).toFixed(3) + ')';
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(cx - cr * 0.1, cy - cr * 0.14, cr * 0.92, cr * 0.72, 0.4, Math.PI * 1.02, Math.PI * 1.96);
        ctx.strokeStyle = 'rgba(255,228,190,' + (0.07 + rock.d * 0.12).toFixed(3) + ')';
        ctx.lineWidth = 1 + rock.d;
        ctx.stroke();
    }

    // Тонкий контровой свет по кромке
    ctx.beginPath();
    for (let i = 0; i < rock.verts.length; i++) {
        const v = rock.verts[i];
        const x = Math.cos(v.a) * v.r * rock.size;
        const y = Math.sin(v.a) * v.r * rock.size;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(214,228,255,' + (0.05 + rock.d * 0.12).toFixed(3) + ')';
    ctx.lineWidth = 0.8;
    ctx.stroke();

    ctx.restore();
}
