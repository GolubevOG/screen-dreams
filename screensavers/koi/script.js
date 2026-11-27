/* Koi — пруд с карпами, вид сверху.
 *
 * Вода рисуется как тёмная поверхность с медленными круговыми волнами
 * (две сетки синусоид дают муар), поверх — блики солнца и кувшинки.
 * Карпы плавают по кривым, оставляя круги на воде, и периодически
 * поднимаются к поверхности, показывая спину.
 *
 * Слои: глубина пруда → волны на воде → круги от рыб → кувшинки →
 * карпы → блики на поверхности → виньетка.
 */
SS.start({
    title: 'Koi',

    init(s) {
        s.random = SS.rng(1717);
        s.noise = SS.makeNoise(3131);

        /* Карпы: цвет, размер, скорость, орбита */
        const palette = [
            { body: [18, 88, 58], patch: [0, 0, 96] },    // оранжевый с белым
            { body: [0, 0, 88], patch: [8, 85, 55] },     // белый с красным
            { body: [38, 80, 52], patch: [45, 20, 30] },  // золотой с чёрным
            { body: [0, 70, 62], patch: [0, 0, 94] },     // красный
            { body: [30, 25, 82], patch: [200, 30, 30] }  // серебристый
        ];

        s.fish = [];
        for (let i = 0; i < 7; i++) {
            const p = palette[i % palette.length];
            // Свободное плавание: каждая рыба идёт своим путём по шумовому полю,
            // а не по общей орбите — иначе все сбиваются в один угол.
            s.fish.push({
                x: 0.16 + s.random() * 0.68,
                y: 0.16 + s.random() * 0.68,
                angle: s.random() * SS.TAU,
                turn: (s.random() - 0.5) * 0.9,
                turnSpeed: 0.25 + s.random() * 0.35,
                speed: 0.012 + s.random() * 0.014,
                noiseSeed: s.random() * 100,
                size: 0.055 + s.random() * 0.05,
                hue: p.body[0], sat: p.body[1], light: p.body[2],
                patchHue: p.patch[0], patchSat: p.patch[1], patchLight: p.patch[2],
                phase: s.random() * SS.TAU
            });
        }

        /* Кувшинки: листья с вырезом, медленно дрейфуют */
        s.lilies = [];
        for (let i = 0; i < 11; i++) {
            s.lilies.push({
                x: s.random(),
                y: s.random(),
                r: 0.028 + s.random() * 0.032,
                rot: s.random() * SS.TAU,
                drift: 0.008 + s.random() * 0.02,
                phase: s.random() * SS.TAU,
                tone: 0.5 + s.random() * 0.5,
                // Сплюснутость: лист лежит на воде, а не висит шаром
                squash: 0.42 + s.random() * 0.2
            });
        }

        /* Пузырьки и пылинки в воде */
        s.motes = [];
        for (let i = 0; i < 90; i++) {
            s.motes.push({
                x: s.random(),
                y: s.random(),
                r: 0.3 + s.random() * 1.4,
                a: 0.08 + s.random() * 0.25,
                sp: 0.02 + s.random() * 0.06,
                ph: s.random() * SS.TAU
            });
        }

        /* Круги от рыб — кольца с затуханием */
        s.rings = [];
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* Вода: тёмно-зелёно-синяя глубина, светлее к центру */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#1a4048');
        bg.addColorStop(0.4, '#0e2630');
        bg.addColorStop(1, '#03080b');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Глубина: неоднородный «рельеф дна» — пятна разной освещённости
        const depthNoise = s.noise;
        for (let gy = 0; gy < 9; gy++) {
            for (let gx = 0; gx < 14; gx++) {
                const n = depthNoise(gx * 0.35 + t * 0.02, gy * 0.35 - t * 0.014);
                if (n < 0.55) continue;
                const px = (gx + 0.5) / 14 * w;
                const py = (gy + 0.5) / 9 * h;
                const rad = Math.min(w, h) * (0.08 + n * 0.14);
                SS.glow(ctx, px, py, rad, 'rgba(60,130,120,0.9)', (n - 0.55) * 0.09);
            }
        }

        // Медленное «дыхание» воды — общий сдвиг волн
        const breath = Math.sin(t * 0.13) * 0.5 + 0.5;

        this.drawWaves(s, breath);
        this.updateFish(s, dt, t);
        this.drawRings(s, dt);
        this.drawLilies(s, t);
        this.drawFish(s, t);
        this.drawMotes(s, t);

        /* Солнечные блики на поверхности: рваные полосы света */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 5; i++) {
            const bx = w * (0.2 + i * 0.16) + Math.sin(t * 0.21 + i) * w * 0.05;
            const by = h * (0.3 + Math.sin(t * 0.17 + i * 2) * 0.12);
            SS.glow(ctx, bx, by, Math.min(w, h) * 0.13, 'rgba(190,235,215,0.9)', 0.045 + breath * 0.02);
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.82);
    },

    /** Волны: две пересекающиеся системы синусоид, рисуем линиями. */
    drawWaves(s, breath) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.lineWidth = 1.4;

        // Только редкая крупная рябь — сетка из линий выглядела как милиметровка
        const rows = 9;
        for (let i = 0; i < rows; i++) {
            const p = i / rows;
            const y0 = p * h;
            const alpha = 0.03 + (1 - Math.abs(p - 0.5) * 2) * 0.035;
            ctx.strokeStyle = 'rgba(130,200,195,' + (alpha * (0.6 + breath * 0.4)).toFixed(3) + ')';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            for (let x = 0; x <= w; x += 24) {
                const u = x / w;
                const y = y0 +
                    Math.sin(u * 5.5 + t * 0.32 + p * 4) * h * 0.012 +
                    Math.sin(u * 3.1 - t * 0.21 + p * 1.8) * h * 0.016;
                if (x === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.stroke();
        }

        ctx.restore();
    },

    /** Карпы плывут по шумовому полю, плавно поворачивая; оставляют круги. */
    updateFish(s, dt, t) {
        const { w, h } = s;

        for (let i = 0; i < s.fish.length; i++) {
            const f = s.fish[i];

            // Угол плавно тянется к значению шумового поля в текущей точке —
            // получается естественный извилистый путь без резких разворотов
            const field = s.noise(f.x * 2.4 + f.noiseSeed, f.y * 2.4 - t * 0.06);
            const target = (field - 0.5) * SS.TAU * 1.6 + f.turn;
            let diff = target - f.angle;
            // Нормализуем разницу в (-π, π], иначе рыба дёргается на переходе
            while (diff > Math.PI) diff -= SS.TAU;
            while (diff < -Math.PI) diff += SS.TAU;
            f.angle += diff * Math.min(1, dt * f.turnSpeed * 2.2);

            const prevX = f.x;
            const prevY = f.y;
            f.x += Math.cos(f.angle) * f.speed * (w / h) * dt * 8;
            f.y += Math.sin(f.angle) * f.speed * dt * 8;

            // Мягкое отражение от берегов
            const margin = 0.10;
            if (f.x < margin) { f.x = margin; f.angle = Math.PI - f.angle; }
            if (f.x > 1 - margin) { f.x = 1 - margin; f.angle = Math.PI - f.angle; }
            if (f.y < margin) { f.y = margin; f.angle = -f.angle; }
            if (f.y > 1 - margin) { f.y = 1 - margin; f.angle = -f.angle; }

            f.x = SS.clamp(f.x, margin, 1 - margin);
            f.y = SS.clamp(f.y, margin, 1 - margin);
            f.dir = Math.atan2(f.y - prevY, (f.x - prevX) * (h / w));

            f.ringTimer = (f.ringTimer || 0) - dt;
            if (f.ringTimer <= 0) {
                f.ringTimer = 1.4 + s.random() * 1.8;
                s.rings.push({
                    x: f.x * w,
                    y: f.y * h,
                    r: f.size * Math.min(w, h) * 0.5,
                    a: 0.24
                });
            }
        }
    },

    /** Круги на воде: расходятся и гаснут. */
    drawRings(s, dt) {
        const { ctx } = s;
        ctx.save();
        for (let i = s.rings.length - 1; i >= 0; i--) {
            const ring = s.rings[i];
            ring.r += dt * 26;
            ring.a -= dt * 0.16;
            if (ring.a <= 0) {
                s.rings.splice(i, 1);
                continue;
            }
            ctx.strokeStyle = 'rgba(160,225,215,' + ring.a.toFixed(3) + ')';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.ellipse(ring.x, ring.y, ring.r, ring.r * 0.82, 0, 0, SS.TAU);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Кувшинки: тёмно-зелёные листья с характерным вырезом. */
    drawLilies(s, t) {
        const { ctx, w, h } = s;
        const m = Math.min(w, h);

        for (let i = 0; i < s.lilies.length; i++) {
            const L = s.lilies[i];
            // Медленный дрейф по кругу
            const x = L.x * w + Math.cos(t * L.drift + L.phase) * 14;
            const y = L.y * h + Math.sin(t * L.drift * 0.8 + L.phase) * 11;
            const r = L.r * m;
            const rot = L.rot + t * L.drift * 0.5;

            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(rot);
            // Сплющиваем по вертикали: лист лежит на воде в перспективе
            ctx.scale(1, L.squash);

            // Тень под листом — отрывает его от воды
            ctx.fillStyle = 'rgba(2,10,10,0.5)';
            ctx.beginPath();
            ctx.arc(4, 6, r, 0, SS.TAU);
            ctx.fill();

            // Лист с вырезом: дуга почти полного круга
            const grad = ctx.createRadialGradient(-r * 0.3, -r * 0.3, 0, 0, 0, r);
            grad.addColorStop(0, SS.hsl(112, 42, 20 + L.tone * 8, 0.92));
            grad.addColorStop(1, SS.hsl(130, 38, 9, 0.94));
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(0, 0, r, 0.28, SS.TAU - 0.28);
            ctx.closePath();
            ctx.fill();

            // Прожилки
            ctx.strokeStyle = 'rgba(140,195,130,0.12)';
            ctx.lineWidth = 1;
            for (let k = 0; k < 7; k++) {
                const a = 0.4 + (k / 6) * (SS.TAU - 0.8);
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9);
                ctx.stroke();
            }
            ctx.restore();
        }
    },

    /** Карп сверху: тело, хвост, плавники, пятна, блик на спине. */
    drawFish(s, t) {
        const { ctx, w, h } = s;
        const m = Math.min(w, h);

        for (let i = 0; i < s.fish.length; i++) {
            const f = s.fish[i];
            const len = f.size * m;
            const wid = len * 0.31;
            ctx.save();
            ctx.translate(f.x * w, f.y * h);
            ctx.rotate(f.dir + Math.PI / 2);

            // Тень на дне — карп под поверхностью воды
            ctx.save();
            ctx.globalAlpha = 0.3;
            ctx.fillStyle = 'rgba(0,8,8,0.9)';
            ctx.beginPath();
            ctx.ellipse(3, 5, wid * 1.05, len * 0.62, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();

            // Хвост: два плавника, машут
            const tailSwing = Math.sin(t * 3.4 + f.phase) * 0.34;
            ctx.save();
            ctx.rotate(tailSwing);
            ctx.fillStyle = SS.hsl(f.hue, f.sat * 0.8, f.light * 0.85, 0.78);
            ctx.beginPath();
            ctx.moveTo(0, len * 0.4);
            ctx.quadraticCurveTo(-wid * 1.2, len * 0.85, -wid * 0.45, len * 1.12);
            ctx.quadraticCurveTo(0, len * 0.92, wid * 0.45, len * 1.12);
            ctx.quadraticCurveTo(wid * 1.2, len * 0.85, 0, len * 0.4);
            ctx.fill();
            ctx.restore();

            // Боковые плавники
            ctx.fillStyle = SS.hsl(f.hue, f.sat * 0.7, f.light * 0.9, 0.5);
            for (const side of [-1, 1]) {
                ctx.beginPath();
                ctx.ellipse(side * wid * 0.92, len * 0.05, wid * 0.42, len * 0.16,
                    side * 0.5 + Math.sin(t * 3 + f.phase) * 0.1, 0, SS.TAU);
                ctx.fill();
            }

            // Тело
            const bodyGrad = ctx.createLinearGradient(0, -len * 0.6, 0, len * 0.5);
            bodyGrad.addColorStop(0, SS.hsl(f.hue, f.sat, f.light + 12, 0.95));
            bodyGrad.addColorStop(0.5, SS.hsl(f.hue, f.sat, f.light, 0.95));
            bodyGrad.addColorStop(1, SS.hsl(f.hue, f.sat * 0.9, f.light - 14, 0.95));
            ctx.fillStyle = bodyGrad;
            ctx.beginPath();
            ctx.ellipse(0, 0, wid, len * 0.72, 0, 0, SS.TAU);
            ctx.fill();

            // Пятно — характерная окраска кои
            ctx.save();
            ctx.beginPath();
            ctx.ellipse(0, 0, wid, len * 0.72, 0, 0, SS.TAU);
            ctx.clip();
            ctx.fillStyle = SS.hsl(f.patchHue, f.patchSat, f.patchLight, 0.9);
            ctx.beginPath();
            ctx.ellipse(-wid * 0.18, -len * 0.16, wid * 0.66, len * 0.34, 0.5, 0, SS.TAU);
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(wid * 0.32, len * 0.3, wid * 0.38, len * 0.2, -0.3, 0, SS.TAU);
            ctx.fill();
            ctx.restore();

            // Блик на спине — мокрая чешуя
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const spec = ctx.createRadialGradient(-wid * 0.25, -len * 0.2, 0, -wid * 0.25, -len * 0.2, wid * 0.9);
            spec.addColorStop(0, 'rgba(255,255,240,0.42)');
            spec.addColorStop(1, 'rgba(255,255,240,0)');
            ctx.fillStyle = spec;
            ctx.beginPath();
            ctx.ellipse(0, 0, wid, len * 0.72, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();

            ctx.restore();
        }
    },

    /** Пылинки в толще воды — медленно всплывают. */
    drawMotes(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const mo = s.motes[i];
            const y = ((mo.y + t * mo.sp) % 1) * h;
            const x = mo.x * w + Math.sin(t * 0.4 + mo.ph) * 12;
            const a = mo.a * (0.4 + 0.6 * Math.sin(t * 0.8 + mo.ph));
            if (a < 0.015) continue;
            ctx.fillStyle = 'rgba(180,230,220,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, mo.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
