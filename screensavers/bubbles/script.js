/* Bubbles — мыльные пузыри в толще воды.
 *
 * Слои: глубокий вертикальный градиент воды → лучи света сверху →
 * дальние мелкие пузыри (размытые, тусклые) → ближние крупные с
 * радужной плёнкой, ободком и двойным бликом → всплывающие искры → виньетка.
 * Пузырь дышит: ободок переливается по hue, размер слегка пульсирует.
 */
SS.start({
    title: 'Bubbles',

    init(s) {
        s.random = SS.rng(90210);
        const rnd = s.random;

        s.bubbles = [];
        const count = 64;
        for (let i = 0; i < count; i++) {
            const d = rnd(); // 0 — далеко, 1 — у стекла
            s.bubbles.push({
                d: d,
                x: rnd() * s.w,
                y: rnd() * s.h,
                r: 4 + d * d * 46 + rnd() * 6,
                v: 16 + d * 52 + rnd() * 14,
                wob: rnd() * SS.TAU,
                wobSpeed: 0.3 + rnd() * 0.9,
                wobAmp: 4 + rnd() * 18,
                hue: 168 + rnd() * 92,
                alpha: 0.14 + d * 0.5,
                ph: rnd() * SS.TAU
            });
        }
        s.bubbles.sort((a, b) => a.d - b.d);

        // Искры — мельчайшие пузырьки, тянутся вверх
        s.sparks = [];
        for (let i = 0; i < 140; i++) {
            s.sparks.push({
                x: rnd() * s.w,
                y: rnd() * s.h,
                r: 0.7 + rnd() * 1.6,
                v: 20 + rnd() * 70,
                a: 0.12 + rnd() * 0.32,
                ph: rnd() * SS.TAU
            });
        }

        // Лучи света из верхней точки: рисуем один раз в низком разрешении,
        // при растягивании с blur края перестают быть геометрическими
        s.rayW = Math.max(60, Math.round(s.w / 5));
        s.rayH = Math.max(40, Math.round(s.h / 5));
        s.rayCanvas = document.createElement('canvas');
        s.rayCanvas.width = s.rayW;
        s.rayCanvas.height = s.rayH;
        const rctx = s.rayCanvas.getContext('2d');
        const rays = [];
        for (let i = 0; i < 7; i++) {
            rays.push({
                x: s.rayW * (0.08 + rnd() * 0.86),
                w: 6 + rnd() * 20,
                tilt: (rnd() - 0.5) * 0.5,
                a: 0.10 + rnd() * 0.20
            });
        }
        for (let i = 0; i < rays.length; i++) {
            const r = rays[i];
            const g = rctx.createLinearGradient(r.x - r.w * 0.5, 0, r.x + r.w * 0.5, 0);
            g.addColorStop(0, 'rgba(160,235,245,0)');
            g.addColorStop(0.5, 'rgba(175,242,252,' + r.a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(160,235,245,0)');
            rctx.beginPath();
            rctx.moveTo(r.x - r.w * 0.5, 0);
            rctx.lineTo(r.x + r.w * 0.5, 0);
            rctx.lineTo(r.x + s.rayH * r.tilt + r.w * 1.6, s.rayH);
            rctx.lineTo(r.x + s.rayH * r.tilt - r.w * 1.6, s.rayH);
            rctx.closePath();
            rctx.fillStyle = g;
            rctx.fill();
        }
        // Вертикальное затухание: снизу луч гаснет
        rctx.globalCompositeOperation = 'destination-out';
        const fade = rctx.createLinearGradient(0, 0, 0, s.rayH);
        fade.addColorStop(0, 'rgba(0,0,0,0.35)');
        fade.addColorStop(0.55, 'rgba(0,0,0,0.7)');
        fade.addColorStop(1, 'rgba(0,0,0,1)');
        rctx.fillStyle = fade;
        rctx.fillRect(0, 0, s.rayW, s.rayH);
    },

    frame(s) {
        const { ctx, w, h } = s;
        const breath = 0.9 + 0.1 * Math.sin(s.t * 0.34);

        // Вода: сверху светлее, ко дну почти чернота
        const bg = ctx.createLinearGradient(0, 0, 0, h);
        bg.addColorStop(0, '#0d3348');
        bg.addColorStop(0.38, '#082131');
        bg.addColorStop(0.75, '#04121d');
        bg.addColorStop(1, '#01070c');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Пятно света на поверхности
        SS.glow(ctx, w * 0.42, -h * 0.06, Math.max(w, h) * 0.62, 'rgba(120,220,235,0.55)', 0.16 * breath);
        SS.glow(ctx, w * 0.78, h * 0.05, Math.max(w, h) * 0.4, 'rgba(90,180,225,0.45)', 0.10 * breath);

        // Лучи: готовый слой, только яркость плавает
        ctx.globalAlpha = (0.55 + 0.35 * Math.sin(s.t * 0.24)) * breath;
        ctx.drawImage(s.rayCanvas, 0, 0, s.w, s.h);
        ctx.globalAlpha = 1;
        ctx.restore();

        // Искры дальнего плана
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const p = s.sparks[i];
            p.y -= p.v * s.dt;
            p.x += Math.sin(s.t * 0.7 + p.ph) * 6 * s.dt;
            if (p.y < -4) {
                p.y = s.h + 4;
                p.x = s.random() * s.w;
            }
            ctx.globalAlpha = p.a * (0.6 + 0.4 * Math.sin(s.t * 1.6 + p.ph));
            ctx.fillStyle = '#c8f2ff';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.restore();

        // Пузыри: дальние в дымке, ближние с плёнкой и бликами
        for (let i = 0; i < s.bubbles.length; i++) {
            const b = s.bubbles[i];
            b.wob += b.wobSpeed * s.dt;
            b.y -= b.v * s.dt;
            const x = b.x + Math.sin(b.wob) * b.wobAmp;
            if (b.y + b.r < -10) {
                b.y = s.h + b.r + s.random() * s.h * 0.2;
                b.x = s.random() * s.w;
            }
            drawBubble(ctx, b, x, b.y, s.t, breath);
        }

        SS.vignette(ctx, w, h, 0.78);
    }
});

function drawBubble(ctx, b, x, y, t, breath) {
    const r = b.r * (1 + 0.04 * Math.sin(t * 0.9 + b.ph)) * breath;
    const d = b.d;

    ctx.save();

    // Тело: едва заметная заливка, у крупных — радужная плёнка по краю
    const body = ctx.createRadialGradient(x - r * 0.32, y - r * 0.36, r * 0.1, x, y, r);
    body.addColorStop(0, 'hsla(' + b.hue + ',70%,88%,' + (b.alpha * 0.5).toFixed(3) + ')');
    body.addColorStop(0.55, 'hsla(' + (b.hue + 18) + ',65%,66%,' + (b.alpha * 0.16).toFixed(3) + ')');
    body.addColorStop(0.92, 'hsla(' + (b.hue + 42) + ',80%,72%,' + (b.alpha * 0.42).toFixed(3) + ')');
    body.addColorStop(1, 'hsla(' + (b.hue + 60) + ',85%,78%,0)');
    ctx.beginPath();
    ctx.arc(x, y, r, 0, SS.TAU);
    ctx.fillStyle = body;
    ctx.fill();

    // Ободок: тонкая переливчатая кромка
    ctx.globalCompositeOperation = 'lighter';
    const hue = b.hue + 26 * Math.sin(t * 0.5 + b.ph);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.97, 0, SS.TAU);
    ctx.strokeStyle = 'hsla(' + hue + ',85%,80%,' + (0.10 + d * 0.4).toFixed(3) + ')';
    ctx.lineWidth = Math.max(0.7, r * 0.055);
    ctx.stroke();

    // Верхний блик — короткая светлая дуга
    if (r > 6) {
        ctx.beginPath();
        ctx.arc(x, y, r * 0.72, Math.PI * 1.08, Math.PI * 1.52);
        ctx.strokeStyle = 'rgba(235,252,255,' + (0.16 + d * 0.5).toFixed(3) + ')';
        ctx.lineWidth = Math.max(0.8, r * 0.075);
        ctx.lineCap = 'round';
        ctx.stroke();
    }

    // Точечный блик — маленькая «лампочка» в левом верхнем секторе
    if (d > 0.35) {
        const br = r * (0.09 + 0.07 * Math.sin(t * 1.1 + b.ph));
        SS.glow(ctx, x - r * 0.36, y - r * 0.4, br * 4, 'rgba(255,255,255,0.85)', 0.5 * d);
        ctx.beginPath();
        ctx.arc(x - r * 0.36, y - r * 0.4, Math.max(0.7, br), 0, SS.TAU);
        ctx.fillStyle = 'rgba(255,255,255,' + (0.55 + 0.3 * d).toFixed(3) + ')';
        ctx.fill();
    }

    ctx.restore();
}
