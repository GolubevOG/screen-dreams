/* Lava — лавовая лампа.
 *
 * Поле метаболов считается на сетке 1/6 разрешения в «квадратных» координатах
 * (ось X нормирована по высоте, чтобы капли остались круглыми), затем
 * раскрашивается палитрой «бордовая корка → оранжевый → жёлтое ядро»,
 * обрезается силуэтом колбы и растягивается на экран.
 *
 * Слои: комната → ореол → жидкость → блик стекла → пузырьки → отсвет на полу.
 */
SS.start({
    title: 'Lava',

    init(s) {
        s.noise = SS.makeNoise(777);
        s.random = SS.rng(555);

        // Поле: разрешение по высоте фиксировано, по ширине — по аспекту
        s.gh = 300;
        s.gw = Math.max(160, Math.round((300 * s.w) / s.h));
        s.canvasLow = document.createElement('canvas');
        s.canvasLow.width = s.gw;
        s.canvasLow.height = s.gh;
        s.lowCtx = s.canvasLow.getContext('2d');
        s.image = s.lowCtx.createImageData(s.gw, s.gh);

        // Капли. Позиции в долях колбы: x 0..1, y 0..1
        s.blobs = [];
        const defs = [
            { x: 0.50, amp: 0.42, period: 22, phase: 0.00, r: 0.105 },
            { x: 0.34, amp: 0.30, period: 29, phase: 0.31, r: 0.078 },
            { x: 0.66, amp: 0.33, period: 34, phase: 0.62, r: 0.086 },
            { x: 0.44, amp: 0.20, period: 17, phase: 0.83, r: 0.058 },
            { x: 0.58, amp: 0.26, period: 25, phase: 0.44, r: 0.068 },
            { x: 0.50, amp: 0.14, period: 13, phase: 0.70, r: 0.048 },
            { x: 0.28, amp: 0.36, period: 31, phase: 0.15, r: 0.062 },
            { x: 0.72, amp: 0.22, period: 19, phase: 0.55, r: 0.055 }
        ];
        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            s.blobs.push({
                x0: d.x,
                amp: d.amp,
                period: d.period,
                phase: d.phase,
                r: d.r,
                wobble: 0.05 + s.random() * 0.07,
                wobbleSpeed: 0.2 + s.random() * 0.45
            });
        }

        // Пузырьки
        s.bubbles = [];
        for (let i = 0; i < 55; i++) {
            s.bubbles.push({
                x: 0.12 + s.random() * 0.76,
                r: 0.6 + s.random() * 2.4,
                speed: 0.018 + s.random() * 0.05,
                phase: s.random()
            });
        }
    },

    frame(s) {
        const flask = this.geometry(s);
        this.drawRoom(s, flask);
        this.renderFluid(s, flask);
        this.drawGlass(s, flask);
        this.drawBubbles(s, flask);
        this.drawFloorLight(s, flask);
        SS.vignette(s.ctx, s.w, s.h, 0.92);
    },

    /** Узкая колба-«капля» по центру экрана. */
    geometry(s) {
        const { w, h } = s;
        const bodyW = Math.min(w * 0.20, h * 0.26);
        const topY = h * 0.13;
        const baseY = h * 0.86;
        return {
            cx: w * 0.5,
            topY: topY,
            baseY: baseY,
            bodyW: bodyW,
            neckW: bodyW * 0.42,
            height: baseY - topY
        };
    },

    drawRoom(s, flask) {
        const { ctx, w, h } = s;

        const bg = ctx.createRadialGradient(flask.cx, flask.baseY, 0, flask.cx, flask.baseY, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#170a05');
        bg.addColorStop(0.30, '#0c0604');
        bg.addColorStop(1, '#030202');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Ореол вокруг колбы
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, flask.cx, flask.baseY - flask.height * 0.5, flask.bodyW * 3.0, 'rgba(255,110,30,0.55)', 0.24);
        SS.glow(ctx, flask.cx, flask.baseY - flask.height * 0.22, flask.bodyW * 1.7, 'rgba(255,155,55,0.55)', 0.22);
        ctx.restore();
    },

    renderFluid(s, flask) {
        const { gw, gh, image, noise, ctx } = s;
        const data = image.data;
        const W = s.w;
        const H = s.h;

        // Работаем в пикселях экрана: капли остаются круглыми при любом аспекте
        const blobs = [];
        for (let i = 0; i < s.blobs.length; i++) {
            const b = s.blobs[i];
            const cycle = (s.t / b.period + b.phase) % 1;
            const tri = Math.abs(cycle * 2 - 1);
            const eased = SS.smoothstep(tri);
            const speed = Math.abs(1 - tri * 2);
            const cx = flask.cx + (b.x0 - 0.5) * flask.bodyW * 1.5 + Math.sin(s.t * b.wobbleSpeed + i * 2.1) * b.wobble * flask.bodyW * 1.2;
            // Жидкость ходит от верха горлышка к основанию
            const cy = flask.topY + flask.height * 0.10 + eased * flask.height * 0.72;
            blobs.push({
                cx: cx,
                cy: cy,
                r: b.r * flask.height * 1.05 * (1 + speed * 0.12)
            });
        }

        for (let gy = 0; gy < gh; gy++) {
            const py = gy / (gh - 1);
            const sy = py * H;
            for (let gx = 0; gx < gw; gx++) {
                const px = gx / (gw - 1);
                const sx = px * W;

                // n: 1 в центре капли, 0 на границе; суммируется с плавным слиянием
                let n = 0;
                for (let i = 0; i < blobs.length; i++) {
                    const b = blobs[i];
                    const dx = sx - b.cx;
                    const dy = sy - b.cy;
                    const d2 = (dx * dx + dy * dy) / (b.r * b.r);
                    if (d2 >= 1) continue;
                    const v = 1 - d2 * d2;
                    n += v * v * v;
                }

                const idx = (gy * gw + gx) * 4;
                const grain = noise.fbm(px * 9, py * 7 + s.t * 0.03, 4, 2.1, 0.55);
                const grain2 = noise(px * 30 + s.t * 0.01, py * 26, 2);
                const v = n + (grain - 0.5) * 0.14;

                if (v < 0.10) {
                    const base = 7 + grain * 4;
                    const lightY = 1 - py * 0.45;
                    data[idx] = base * 2.1 * lightY + 5;
                    data[idx + 1] = base * 0.78 * lightY + 2;
                    data[idx + 2] = base * 0.42 * lightY + 1;
                    data[idx + 3] = 255;
                    continue;
                }

                // 0 — кромка корки, 1 — раскалённое ядро (плавно, без ступеней)
                const q = Math.min(1, Math.max(0, (v - 0.10) / 0.95));
                const core = q * q * (3 - 2 * q);

                // Непрерывная палитра: бордовая корка → оранжевое тело → жёлтое ядро
                const h1 = 348 + core * 48;
                const sat = 84 + core * 16;
                let l = 14 + Math.pow(core, 0.85) * 68;
                l += (grain - 0.5) * 9 + (grain2 - 0.5) * 4;

                // Мягкая кромка: пиксель плавно входит в массу, а не «включается»
                const edgeA = Math.min(1, Math.max(0, (v - 0.10) / 0.18));
                const bgR = 9 + grain * 6;
                const bgG = bgR * 0.42;
                const bgB = bgR * 0.22;

                const rgb = hslToRgb(h1, sat, Math.max(6, Math.min(96, l)) / 100);
                data[idx] = rgb[0] * edgeA + bgR * (1 - edgeA);
                data[idx + 1] = rgb[1] * edgeA + bgG * (1 - edgeA);
                data[idx + 2] = rgb[2] * edgeA + bgB * (1 - edgeA);
                data[idx + 3] = 255;
                data[idx] = rgb[0];
                data[idx + 1] = rgb[1];
                data[idx + 2] = rgb[2];
                data[idx + 3] = 255;
            }
        }

        s.lowCtx.putImageData(image, 0, 0);

        ctx.save();
        this.clipFlask(s, flask);
        ctx.drawImage(s.canvasLow, 0, 0, gw, gh, 0, 0, s.w, s.h);
        // Мягкое свечение самой жидкости
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(22 * s.quality) + 'px)';
        ctx.globalAlpha = 0.30;
        ctx.drawImage(s.canvasLow, 0, 0, gw, gh, 0, 0, s.w, s.h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Силуэт колбы: узкое горлышко и пузатое тело. */
    clipFlask(s, flask) {
        const ctx = s.ctx;
        const cx = flask.cx;
        const top = flask.topY;
        const base = flask.baseY;
        const bodyW = flask.bodyW;
        const neckW = flask.neckW;
        const H = flask.height;

        ctx.beginPath();
        ctx.moveTo(cx - neckW * 0.5, top);
        ctx.bezierCurveTo(cx - neckW * 1.5, top + H * 0.12, cx - bodyW * 0.96, top + H * 0.40, cx - bodyW, base - H * 0.11);
        ctx.quadraticCurveTo(cx - bodyW * 0.97, base, cx - bodyW * 0.50, base);
        ctx.lineTo(cx + bodyW * 0.50, base);
        ctx.quadraticCurveTo(cx + bodyW * 0.97, base, cx + bodyW, base - H * 0.11);
        ctx.bezierCurveTo(cx + bodyW * 0.96, top + H * 0.40, cx + neckW * 1.5, top + H * 0.12, cx + neckW * 0.5, top);
        ctx.closePath();
        ctx.clip();
    },

    drawGlass(s, flask) {
        const { ctx } = s;
        const cx = flask.cx;
        const bodyW = flask.bodyW;
        const H = flask.height;

        // Широкий блик по левой кромке
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.moveTo(cx - bodyW * 0.62, flask.topY + H * 0.20);
        ctx.quadraticCurveTo(cx - bodyW * 0.80, flask.topY + H * 0.55, cx - bodyW * 0.60, flask.baseY - H * 0.14);
        ctx.strokeStyle = 'rgba(255,215,185,0.13)';
        ctx.lineWidth = bodyW * 0.14;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cx - bodyW * 0.60, flask.topY + H * 0.26);
        ctx.quadraticCurveTo(cx - bodyW * 0.74, flask.topY + H * 0.55, cx - bodyW * 0.57, flask.baseY - H * 0.20);
        ctx.strokeStyle = 'rgba(255,250,235,0.28)';
        ctx.lineWidth = bodyW * 0.022;
        ctx.stroke();

        // Ответный тонкий блик справа
        ctx.beginPath();
        ctx.moveTo(cx + bodyW * 0.74, flask.topY + H * 0.34);
        ctx.quadraticCurveTo(cx + bodyW * 0.86, flask.topY + H * 0.58, cx + bodyW * 0.70, flask.baseY - H * 0.22);
        ctx.strokeStyle = 'rgba(255,190,140,0.10)';
        ctx.lineWidth = bodyW * 0.03;
        ctx.stroke();
        ctx.restore();

        // Металлическое основание
        const baseTop = flask.baseY;
        const baseH = s.h * 0.045;
        const g = ctx.createLinearGradient(cx - bodyW, baseTop, cx + bodyW, baseTop + baseH);
        g.addColorStop(0, '#0e0607');
        g.addColorStop(0.16, '#3a2320');
        g.addColorStop(0.45, '#1d100e');
        g.addColorStop(0.80, '#341d1a');
        g.addColorStop(1, '#080405');
        ctx.beginPath();
        ctx.moveTo(cx - bodyW * 0.90, baseTop);
        ctx.lineTo(cx + bodyW * 0.90, baseTop);
        ctx.lineTo(cx + bodyW * 1.06, baseTop + baseH);
        ctx.lineTo(cx - bodyW * 1.06, baseTop + baseH);
        ctx.closePath();
        ctx.fillStyle = g;
        ctx.fill();

        // Тёплая кромка базы
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rim = ctx.createLinearGradient(cx - bodyW, baseTop, cx + bodyW, baseTop);
        rim.addColorStop(0, 'rgba(255,140,60,0)');
        rim.addColorStop(0.30, 'rgba(255,175,95,0.50)');
        rim.addColorStop(0.70, 'rgba(255,140,60,0.40)');
        rim.addColorStop(1, 'rgba(255,140,60,0)');
        ctx.fillStyle = rim;
        ctx.fillRect(cx - bodyW, baseTop - 2, bodyW * 2, 2.5);
        ctx.restore();

        // Крышка горлышка
        ctx.beginPath();
        ctx.ellipse(cx, flask.topY, flask.neckW * 0.55, flask.neckW * 0.16, 0, 0, SS.TAU);
        ctx.fillStyle = '#26150f';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,150,80,0.30)';
        ctx.lineWidth = 1.1;
        ctx.stroke();
    },

    drawBubbles(s, flask) {
        const { ctx } = s;
        const cx = flask.cx;
        const bodyW = flask.bodyW;
        const H = flask.height;

        ctx.save();
        this.clipFlask(s, flask);
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.bubbles.length; i++) {
            const b = s.bubbles[i];
            const cycle = (s.t * b.speed + b.phase) % 1;
            const y = flask.baseY - H * 0.06 - cycle * H * 0.88;
            const narrow = 1 - Math.pow(cycle, 2.0) * 0.78;
            const x = cx + (b.x - 0.5) * bodyW * 2 * narrow;
            if (Math.abs(x - cx) > bodyW * 1.05) continue;

            const a = 0.12 + 0.30 * Math.sin(cycle * Math.PI);
            const r = b.r * (1 + cycle * 0.6);
            const grad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, 0, x, y, r);
            grad.addColorStop(0, 'rgba(255,235,180,' + a.toFixed(3) + ')');
            grad.addColorStop(0.6, 'rgba(255,150,60,' + (a * 0.45).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(255,90,20,0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawFloorLight(s, flask) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const pulse = 0.75 + 0.25 * Math.sin(s.t * 0.35);
        SS.glow(ctx, flask.cx, flask.baseY + h * 0.03, flask.bodyW * 2.4, 'rgba(255,120,40,0.5)', 0.12 * pulse);

        // Пятно отсвета на полу
        ctx.save();
        ctx.translate(flask.cx, flask.baseY + h * 0.045);
        ctx.scale(1, 0.18);
        const refl = ctx.createRadialGradient(0, 0, 0, 0, 0, flask.bodyW * 2.8);
        refl.addColorStop(0, 'rgba(255,140,60,0.22)');
        refl.addColorStop(1, 'rgba(255,80,10,0)');
        ctx.fillStyle = refl;
        ctx.beginPath();
        ctx.arc(0, 0, flask.bodyW * 2.8, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        ctx.restore();
    }
});

/** HSL(0..360, 0..100, 0..1) → [r, g, b] 0..255. */
function hslToRgb(hDeg, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = (((hDeg % 360) + 360) % 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let r = 0;
    let g = 0;
    let b = 0;
    if (hp < 1) { r = c; g = x; }
    else if (hp < 2) { r = x; g = c; }
    else if (hp < 3) { g = c; b = x; }
    else if (hp < 4) { g = x; b = c; }
    else if (hp < 5) { r = x; b = c; }
    else { r = c; b = x; }
    const m = l - c / 2;
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
