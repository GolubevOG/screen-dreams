/* Kaleidoscope — 12 зеркальных секторов с плавающими осколками.
 *
 * Один клин (1/24 полного круга) рисуется в offscreen-слое: внутри клина
 * плавают цветные осколки-многоугольники и искры. Затем клин 24 раза
 * копируется поворотом вокруг центра — чётные копии зеркальные. Так получается
 * настоящий калейдоскоп: шов между клином и его отражением совпадает точно.
 *
 * Композит — обычный source-over (не «lighter»): при 24 копиях аддитивное
 * смешение мгновенно выжигает центр в белое.
 *
 * Слои: тёмный фон с ореолом → 24 клина → мягкое свечение → ядро → зерно →
 * виньетка.
 */
SS.start({
    title: 'Kaleidoscope',

    init(s) {
        s.random = SS.rng(31415);
        s.grain = makeGrain(256);
        s.segments = 24;                 // 12 зеркальных пар

        // Радиус до самого дальнего угла экрана + запас на дыхание
        s.rad = Math.round(Math.hypot(s.w, s.h) * 0.55);

        // Слой клина: квадрат 2R, центр в середине
        s.cv = document.createElement('canvas');
        s.cv.width = s.rad * 2;
        s.cv.height = s.rad * 2;
        s.cvCtx = s.cv.getContext('2d');

        // Осколки в полярных координатах клина: ang в [-1..1] (доля полуклина),
        // rad в [0..1] (доля радиуса)
        s.shards = [];
        const palette = [
            [200, 96, 66],   // ледяной голубой
            [178, 92, 58],   // бирюза
            [44, 98, 64],    // золото
            [32, 96, 60],    // янтарь
            [284, 72, 68]    // сирень
        ];
        for (let i = 0; i < 20; i++) {
            const c = palette[Math.floor(s.random() * palette.length)];
            s.shards.push({
                ang: (s.random() * 2 - 1) * 0.80,
                rad: 0.14 + s.random() * 0.82,
                size: 0.07 + s.random() * 0.17,
                sides: 3 + Math.floor(s.random() * 4),
                rot: s.random() * SS.TAU,
                spin: (s.random() - 0.5) * 0.10,
                drift: 0.10 + s.random() * 0.20,
                drSp: 0.05 + s.random() * 0.11,
                ph: s.random() * SS.TAU,
                h: c[0],
                sat: c[1],
                light: c[2],
                alpha: 0.30 + s.random() * 0.34
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        this.buildWedge(s);

        /* ---- Фон: ночная синева с ореолом ---- */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
        bg.addColorStop(0, '#0a1428');
        bg.addColorStop(0.45, '#05091a');
        bg.addColorStop(1, '#010105');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* ---- 24 клина: поворот + зеркало на каждой второй копии ---- */
        const step = SS.TAU / s.segments;
        const half = step * 0.5;
        const breathe = 1 + 0.05 * Math.sin(t * 0.19);
        const scale = (s.rad * breathe) / s.rad;

        ctx.save();
        ctx.translate(w * 0.5, h * 0.5);
        ctx.rotate(t * 0.020);
        ctx.scale(scale, scale);

        for (let i = 0; i < s.segments; i++) {
            ctx.save();
            // Клин рисуется вокруг оси +X: ставим его на своё место
            ctx.rotate(i * step - half);
            if (i % 2 === 1) ctx.scale(1, -1);
            ctx.globalAlpha = 0.90;
            // Квадрат слоя ставим так, чтобы его центр совпал с центром экрана
            ctx.drawImage(s.cv, -s.rad, -s.rad);
            ctx.restore();
        }
        ctx.restore();

        /* ---- Мягкое свечение всей розетки ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(24 * s.quality) + 'px)';
        ctx.globalAlpha = 0.42;
        ctx.drawImage(s.cv, 0, 0, s.cv.width, s.cv.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.restore();

        /* ---- Ядро: светлое пятно в центре калейдоскопа ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.5 + 0.5 * Math.sin(t * 0.33);
        SS.glow(ctx, w * 0.5, h * 0.5, Math.min(w, h) * 0.20, 'rgba(170,225,255,0.5)', 0.10 + pulse * 0.09);
        ctx.restore();

        /* ---- Зерно ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.030;
        ctx.drawImage(s.grain, 0, 0, s.grain.width, s.grain.height, 0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Рисует один клин: подложка, осколки, искры — всё внутри сектора. */
    buildWedge(s) {
        const { cvCtx, rad, t } = s;
        const cx = rad;
        const cy = rad;
        const half = Math.PI / s.segments;

        cvCtx.setTransform(1, 0, 0, 1, 0, 0);
        cvCtx.clearRect(0, 0, rad * 2, rad * 2);

        cvCtx.save();
        cvCtx.translate(cx, cy);

        // Клиновидная маска: сектор от -half до +half вокруг оси +X
        cvCtx.beginPath();
        cvCtx.moveTo(0, 0);
        cvCtx.arc(0, 0, rad, -half, half);
        cvCtx.closePath();
        cvCtx.clip();

        // Подложка: светлеет к центру, у края уходит в темноту
        const under = cvCtx.createRadialGradient(0, 0, 0, 0, 0, rad);
        under.addColorStop(0, 'rgba(70,140,205,0.62)');
        under.addColorStop(0.30, 'rgba(38,80,140,0.34)');
        under.addColorStop(0.62, 'rgba(16,32,66,0.16)');
        under.addColorStop(1, 'rgba(3,6,16,0)');
        cvCtx.fillStyle = under;
        cvCtx.fillRect(-rad, -rad, rad * 2, rad * 2);

        // Осколки: плывут вдоль клина и качаются поперёк
        for (let i = 0; i < s.shards.length; i++) {
            const sh = s.shards[i];
            const ang = sh.ang + Math.sin(t * sh.drSp + sh.ph) * 0.30;
            const rr = sh.rad + Math.sin(t * sh.drSp * 0.7 + sh.ph * 1.7) * sh.drift;
            const x = Math.cos(ang) * rr * rad;
            const y = Math.sin(ang) * rr * rad;
            const size = sh.size * rad * (1 + 0.16 * Math.sin(t * 0.55 + sh.ph));
            const rot = sh.rot + t * sh.spin;

            cvCtx.save();
            cvCtx.translate(x, y);
            cvCtx.rotate(rot);

            // Тело: полупрозрачный градиент, светлый к одному краю
            const g = cvCtx.createLinearGradient(-size, -size, size, size);
            g.addColorStop(0, SS.hsl(sh.h, sh.sat, sh.light + 22, sh.alpha * 1.5));
            g.addColorStop(0.55, SS.hsl(sh.h - 10, sh.sat, sh.light, sh.alpha * 1.1));
            g.addColorStop(1, SS.hsl(sh.h - 30, sh.sat * 0.8, sh.light - 20, 0));
            cvCtx.fillStyle = g;

            cvCtx.beginPath();
            for (let k = 0; k < sh.sides; k++) {
                const a = (k / sh.sides) * SS.TAU;
                const rr2 = size * (0.70 + 0.30 * Math.sin(k * 2.3 + i));
                const vx = Math.cos(a) * rr2;
                const vy = Math.sin(a) * rr2;
                if (k === 0) cvCtx.moveTo(vx, vy);
                else cvCtx.lineTo(vx, vy);
            }
            cvCtx.closePath();
            cvCtx.fill();

            // Светлая кромка — «грань стекла»
            cvCtx.strokeStyle = SS.hsl(sh.h + 10, 95, 80, sh.alpha * 0.8);
            cvCtx.lineWidth = Math.max(1, size * 0.075);
            cvCtx.stroke();
            cvCtx.restore();
        }

        // Искры: точки у самого центра клина
        cvCtx.save();
        cvCtx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 26; i++) {
            const p = (i / 26);
            const ang = (p * 2 - 1) * half * 0.92;
            const rr = (0.12 + p * 0.86);
            const a = 0.20 + 0.55 * (0.5 + 0.5 * Math.sin(t * 0.9 + i * 2.7));
            cvCtx.fillStyle = 'rgba(220,242,255,' + a.toFixed(3) + ')';
            cvCtx.beginPath();
            cvCtx.arc(Math.cos(ang) * rr * rad, Math.sin(ang) * rr * rad, rad * 0.006, 0, SS.TAU);
            cvCtx.fill();
        }
        cvCtx.restore();

        cvCtx.restore();
    }
});

/** Квадратный тайл шума — вуаль зерна поверх градиентов. */
function makeGrain(size) {
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const img = g.createImageData(size, size);
    const d = img.data;
    const rnd = SS.rng(1993);
    for (let i = 0; i < d.length; i += 4) {
        const v = rnd() * 255;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return cv;
}
