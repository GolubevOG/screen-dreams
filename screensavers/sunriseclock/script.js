/* Sunrise Clock — небо, живущее по реальному времени суток.
 *
 * Время дня (0..24 ч) превращается в фазу 0..1. От фазы зависят:
 *   • цвет неба — интерполяция между опорными палитрами
 *     (ночь → предрассветные сумерки → рассвет → день → закат → сумерки)
 *   • положение солнца и луны: солнце ходит по дуге над горизонтом с 6 до 18,
 *     луна — по той же дуге в остальные часы
 *   • плотность звёзд: ночью полная, днём ноль
 *   • цвет и высота облаков, освещённость воды внизу
 *
 * Слои (сзади вперёд):
 *   1. градиент неба, собранный из опорных цветов
 *   2. звёзды (гаснут днём)
 *   3. гало и диск солнца/луны, лучи
 *   4. дальние и ближние облака с подсветкой от светила
 *   5. силуэт холмов и вода с отражением светила
 *   6. мелкие цифры времени в углу, виньетка
 */
SS.start({
    title: 'Sunrise Clock',

    init(s) {
        s.random = SS.rng(606060);
        s.noise = SS.makeNoise(1234567);

        // Опорные точки суток: час → цвета неба сверху вниз и цвет светила
        s.stops = [
            { h: 0.0, sky: ['#04060f', '#070b1a', '#0c1226', '#111a30'], sun: '#9fc4f0', glow: 'rgba(80,120,200,1)' },
            { h: 4.6, sky: ['#050914', '#0a1024', '#141a34', '#232a48'], sun: '#9fc4f0', glow: 'rgba(96,124,190,1)' },
            { h: 6.0, sky: ['#141a3a', '#38306a', '#7a4a6a', '#c0705a'], sun: '#ffd0a0', glow: 'rgba(240,140,90,1)' },
            { h: 7.2, sky: ['#2a3560', '#6a6a92', '#c48898', '#f0b088'], sun: '#fff0d0', glow: 'rgba(255,180,120,1)' },
            { h: 9.5, sky: ['#1d4a74', '#3a72a0', '#6fa0c4', '#a8c8dc'], sun: '#fdfbe8', glow: 'rgba(255,236,190,1)' },
            { h: 13.0, sky: ['#14599a', '#2c7cbe', '#62a4d4', '#9ccce8'], sun: '#ffffff', glow: 'rgba(255,248,215,1)' },
            { h: 17.0, sky: ['#1d5288', '#4178a8', '#8fa8b8', '#d8c0a0'], sun: '#fff6d8', glow: 'rgba(255,214,150,1)' },
            { h: 19.2, sky: ['#2a2a62', '#6a3c66', '#c05a50', '#f09050'], sun: '#ffcc88', glow: 'rgba(255,140,80,1)' },
            { h: 20.6, sky: ['#101430', '#2a2348', '#5a2d48', '#8a4040'], sun: '#ffb070', glow: 'rgba(220,110,80,1)' },
            { h: 22.0, sky: ['#060a18', '#0a1028', '#121a36', '#1a2340'], sun: '#a8c6ee', glow: 'rgba(90,120,190,1)' },
            { h: 24.0, sky: ['#04060f', '#070b1a', '#0c1226', '#111a30'], sun: '#9fc4f0', glow: 'rgba(80,120,200,1)' }
        ];

        // Звёзды
        s.stars = [];
        const count = Math.round((s.w * s.h) / 3400);
        for (let i = 0; i < count; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.h * 0.66,
                r: 0.3 + s.random() * 1.5,
                phase: s.random() * SS.TAU,
                speed: 0.4 + s.random() * 1.9,
                warm: s.random() > 0.8
            });
        }

        // Облака: два слоя с разной глубиной
        s.clouds = [];
        for (let i = 0; i < 16; i++) {
            const far = i < 9;
            s.clouds.push({
                x: s.random(),
                y: (far ? 0.12 : 0.20) + s.random() * (far ? 0.24 : 0.30),
                w: (far ? 0.18 : 0.26) + s.random() * (far ? 0.16 : 0.30),
                h: (far ? 0.028 : 0.042) + s.random() * 0.030,
                depth: far ? 0.3 : 1,
                speed: (far ? 0.0016 : 0.0042) * (0.6 + s.random() * 0.9),
                phase: s.random() * SS.TAU,
                puffs: 4 + Math.floor(s.random() * 4)
            });
        }

        // Линия горизонта и профиль холмов
        s.horizon = s.h * 0.68;
        const step = 6;
        const far = [];
        const near = [];
        for (let x = 0; x <= s.w + step; x += step) {
            const n1 = s.noise.fbm(x * 0.00090, 5.1, 4, 2.1, 0.55);
            const n2 = s.noise.fbm(x * 0.0028, 17.7, 3, 2.3, 0.5);
            far.push({ x: x, y: s.horizon + s.h * 0.012 - (n1 * 0.72 + n2 * 0.28) * s.h * 0.10 });
            const m1 = s.noise.fbm(x * 0.0017, 31.3, 4, 2.2, 0.52);
            const m2 = s.noise.fbm(x * 0.0062, 3.9, 3, 2.4, 0.46);
            near.push({ x: x, y: s.horizon + s.h * 0.040 - (m1 * 0.72 + m2 * 0.28) * s.h * 0.075 });
        }
        s.farHill = far;
        s.nearHill = near;

        // Рябь на воде
        s.ripples = [];
        for (let i = 0; i < 80; i++) {
            s.ripples.push({
                x: s.random() * s.w,
                y: s.horizon + 6 + s.random() * (s.h - s.horizon),
                len: 14 + s.random() * 110,
                phase: s.random() * SS.TAU,
                speed: 0.3 + s.random() * 0.9
            });
        }

        // Дымка неба: многоцветная туманность + мелкое зерно.
        // Она даёт градиенту цветовое богатство и снимает бандинг.
        this.buildAtmosphere(s);
    },

    /* ------------------------------------------------------------------ */
    /* Атмосферная текстура                                                */
    /* ------------------------------------------------------------------ */

    buildAtmosphere(s) {
        const tw = 340;
        const th = 200;
        s.atmol = document.createElement('canvas');
        s.atmol.width = tw;
        s.atmol.height = th;
        const ac = s.atmol.getContext('2d');
        const img = ac.createImageData(tw, th);
        // Узлы оттенков: небо тянет к синему/фиолетовому/тёплому
        const nodes = [
            { x: 0.18, y: 0.18, hue: 218, r: 0.60, p: 1.0 },
            { x: 0.78, y: 0.12, hue: 254, r: 0.52, p: 0.85 },
            { x: 0.50, y: 0.92, hue: 34, r: 0.62, p: 0.95 },
            { x: 0.06, y: 0.72, hue: 190, r: 0.46, p: 0.70 }
        ];
        for (let y = 0; y < th; y++) {
            for (let x = 0; x < tw; x++) {
                const u = x / tw;
                const v = y / th;
                const n = s.noise.fbm(u * 4.6, v * 4.0, 4, 2.2, 0.56);
                const m = s.noise(u * 32, v * 30);
                let sr = 0;
                let sg = 0;
                let sb = 0;
                let wsum = 0;
                for (let k = 0; k < nodes.length; k++) {
                    const nd = nodes[k];
                    const dx = u - nd.x;
                    const dy = v - nd.y;
                    const d2 = (dx * dx + dy * dy) / (nd.r * nd.r);
                    const wt = Math.exp(-d2 * 2.2) * nd.p;
                    const hue = (nd.hue * Math.PI) / 180;
                    sr += Math.cos(hue) * wt;
                    sg += Math.cos(hue - 2.094) * wt;
                    sb += Math.cos(hue - 4.188) * wt;
                    wsum += wt;
                }
                if (wsum < 1e-4) wsum = 1;
                const cr = 0.5 + 0.5 * (sr / wsum);
                const cg = 0.5 + 0.5 * (sg / wsum);
                const cb = 0.5 + 0.5 * (sb / wsum);
                const lum = Math.pow(n, 1.5) * 84 + m * 26 + 2;
                const i = (y * tw + x) * 4;
                img.data[i] = Math.min(255, lum * cr * 1.06);
                img.data[i + 1] = Math.min(255, lum * cg * 1.02);
                img.data[i + 2] = Math.min(255, lum * cb * 1.02);
                img.data[i + 3] = 255;
            }
        }
        ac.putImageData(img, 0, 0);

        // Дизеринг
        const dw = Math.max(64, Math.round(s.w / 2));
        const dh = Math.max(36, Math.round(s.h / 2));
        s.dither = document.createElement('canvas');
        s.dither.width = dw;
        s.dither.height = dh;
        const dc = s.dither.getContext('2d');
        const di = dc.createImageData(dw, dh);
        for (let i = 0; i < di.data.length; i += 4) {
            di.data[i] = Math.floor(s.random() * 256);
            di.data[i + 1] = Math.floor(s.random() * 256);
            di.data[i + 2] = Math.floor(s.random() * 256);
            di.data[i + 3] = 255;
        }
        dc.putImageData(di, 0, 0);
    },

    /* ------------------------------------------------------------------ */
    /* Время дня                                                           */
    /* ------------------------------------------------------------------ */

    /** Доля суток и интерполяция опорных цветов в текущий момент. */
    timeOfDay(s, now) {
        const hNow = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
        const stops = s.stops;
        let a = stops[0];
        let b = stops[stops.length - 1];
        for (let i = 0; i < stops.length - 1; i++) {
            if (hNow >= stops[i].h && hNow <= stops[i + 1].h) {
                a = stops[i];
                b = stops[i + 1];
                break;
            }
        }
        const span = Math.max(0.001, b.h - a.h);
        const t = SS.clamp((hNow - a.h) / span, 0, 1);
        const e = SS.smoothstep(t);

        const sky = [];
        for (let i = 0; i < 4; i++) sky.push(mixHex(a.sky[i], b.sky[i], e));

        const skyMid = hexToRgb(sky[2]);

        return {
            hours: hNow,
            sky: sky,
            sun: mixHex(a.sun, b.sun, e),
            glow: mixGlow(a.glow, b.glow, e),
            // 0 — глубокая ночь, 1 — полдень: управляет звёздами и яркостью
            daylight: SS.clamp((skyMid[0] * 0.30 + skyMid[1] * 0.59 + skyMid[2] * 0.11) / 190, 0, 1),
            // 0 — ночь, 1 — день (по высоте солнца)
            sunUp: SS.clamp((hNow - 6) / 12, 0, 1),
            isDay: hNow >= 6 && hNow <= 18
        };
    },

    /* ------------------------------------------------------------------ */
    /* Кадр                                                                */
    /* ------------------------------------------------------------------ */

    frame(s) {
        const { ctx, w, h, t } = s;
        const now = new Date();
        const tod = this.timeOfDay(s, now);
        const breath = 0.5 + 0.5 * Math.sin(t * 0.21);

        // Камера «дышит»: лёгкий подъём-опускание горизонта
        const camY = Math.sin(t * 0.09) * h * 0.006;

        this.drawSky(s, tod, breath, camY);
        this.drawStars(s, tod, breath, camY);
        this.drawSunMoon(s, tod, breath, camY);
        this.drawClouds(s, tod, breath, camY);
        this.drawHills(s, tod, camY);
        this.drawWater(s, tod, breath);
        this.drawClock(s, tod, breath);

        SS.vignette(ctx, w, h, 0.60);
    },

    drawSky(s, tod, breath, camY) {
        const { ctx, w, h } = s;
        const horizon = s.horizon + camY;

        const grad = ctx.createLinearGradient(0, -h * 0.05, 0, horizon);
        grad.addColorStop(0, tod.sky[0]);
        grad.addColorStop(0.34, tod.sky[1]);
        grad.addColorStop(0.68, tod.sky[2]);
        grad.addColorStop(1.0, tod.sky[3]);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, horizon + 2);

        // Тёплое свечение у горизонта со стороны светила
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const sunX = this.sunX(s, tod);
        const glowA = 0.10 + 0.10 * (1 - tod.sunUp) + 0.04 * breath;
        SS.glow(ctx, sunX, horizon - h * 0.03, w * 0.55, tod.glow, glowA);
        ctx.restore();

        // Многоцветная дымка: медленно перетекает, обогащает градиент
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const driftX = Math.sin(s.t * 0.016) * w * 0.06;
        const driftY = Math.cos(s.t * 0.012) * h * 0.03;
        // Ночью дымка тусклее, днём почти не видна — небо не должно мутнеть
        ctx.globalAlpha = (0.52 + 0.22 * (1 - tod.daylight)) * (0.75 + 0.25 * breath);
        ctx.drawImage(s.atmol, driftX - w * 0.03, driftY - h * 0.05, w * 1.06, horizon * 1.12);

        // Мелкий дизеринг: обогащает цвет и убирает полосы на градиенте
        ctx.globalAlpha = 0.055;
        ctx.drawImage(s.dither, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** X-координата светила: дуга слева направо за световой день. */
    sunX(s, tod) {
        const hNow = tod.hours;
        // Днём солнце идёт 6→18, ночью луна — 18→6
        if (tod.isDay) {
            return s.w * (0.06 + 0.88 * ((hNow - 6) / 12));
        }
        const nightProgress = hNow > 18 ? (hNow - 18) / 12 : (hNow + 6) / 12;
        return s.w * (0.10 + 0.80 * nightProgress);
    },

    /** Y-координата: полукруг над горизонтом, максимум в полдень/полночь. */
    sunY(s, tod, camY) {
        const horizon = s.horizon + camY;
        const hNow = tod.hours;
        let u;
        if (tod.isDay) u = (hNow - 6) / 12;
        else u = hNow > 18 ? (hNow - 18) / 12 : (hNow + 6) / 12;
        // sin-дуга: u=0 и u=1 у горизонта, u=0.5 в зените
        const arc = Math.sin(SS.clamp(u, 0, 1) * Math.PI);
        return horizon - arc * s.h * 0.50;
    },

    drawStars(s, tod, breath, camY) {
        const { ctx, w, t } = s;
        const vis = SS.clamp(1 - tod.daylight * 2.6, 0, 1);
        if (vis < 0.01) return;

        const horizon = s.horizon + camY;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            if (st.y > horizon - 10) continue;
            const tw = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            const fade = SS.clamp((horizon - st.y) / (s.h * 0.25), 0, 1);
            const a = tw * vis * fade * 0.95;
            if (a < 0.02) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,234,206,' + a.toFixed(3) + ')'
                : 'rgba(208,228,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
            if (st.r > 1.25) SS.glow(ctx, st.x, st.y, st.r * 6, 'rgba(180,210,255,1)', a * 0.35);
        }
        ctx.restore();
    },

    drawSunMoon(s, tod, breath, camY) {
        const { ctx, w, h } = s;
        const x = this.sunX(s, tod);
        const y = this.sunY(s, tod, camY);
        const R = Math.min(w, h) * (tod.isDay ? 0.052 : 0.036);

        // На рассвете/закате солнце касается горизонта — приглушаем гало
        const edgeLight = SS.clamp(Math.abs(tod.sunUp - 0.5) * 2, 0, 1);
        const haloK = 0.55 + 0.45 * (1 - edgeLight);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        SS.glow(ctx, x, y, R * 9, tod.glow, (0.13 + 0.05 * breath) * haloK);
        SS.glow(ctx, x, y, R * 4, tod.glow, (0.20 + 0.06 * breath) * haloK);
        ctx.restore();

        if (tod.isDay) {
            // Солнце: плотный диск с ярким ядром
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.beginPath();
            ctx.arc(x, y, R, 0, SS.TAU);
            ctx.fillStyle = tod.sun;
            ctx.fill();
            SS.glow(ctx, x, y, R * 1.7, tod.sun, 0.50);
            ctx.restore();
        } else {
            // Луна: полный диск с притенённым краем и слабыми кратерами.
            // Серп здесь не годится: гало за диском просвечивает в вырез
            // и на превью читается как «два круга».
            ctx.save();
            const mg = ctx.createRadialGradient(
                x - R * 0.30, y - R * 0.34, R * 0.10,
                x, y, R * 1.05
            );
            mg.addColorStop(0, '#ffffff');
            mg.addColorStop(0.55, tod.sun);
            mg.addColorStop(1, 'rgba(170,188,224,1)');
            ctx.beginPath();
            ctx.arc(x, y, R, 0, SS.TAU);
            ctx.fillStyle = mg;
            ctx.fill();

            // Кратеры — приглушённые пятна внутри диска
            ctx.beginPath();
            ctx.arc(x, y, R, 0, SS.TAU);
            ctx.clip();
            const craters = [[0.34, -0.16, 0.22], [0.10, 0.34, 0.15], [0.48, 0.30, 0.12], [-0.30, 0.10, 0.10]];
            for (let i = 0; i < craters.length; i++) {
                const cr = craters[i];
                ctx.beginPath();
                ctx.arc(x + R * cr[0], y + R * cr[1], R * cr[2], 0, SS.TAU);
                ctx.fillStyle = 'rgba(150,168,204,0.30)';
                ctx.fill();
            }
            ctx.restore();

            // Пепельный ореол вокруг диска
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, x, y, R * 2.4, 'rgba(150,178,230,1)', 0.10);
            ctx.restore();
        }
    },

    drawClouds(s, tod, breath, camY) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon + camY;

        // Цвет облаков зависит от времени: днём белые, ночью тёмно-синие
        // с еле заметной подсветкой, на рассвете/закате — тёплые.
        const day = tod.daylight;
        const warm = 1 - Math.abs(tod.sunUp - 0.5) * 2;   // пик на горизонте
        const sunX = this.sunX(s, tod);

        for (let i = 0; i < s.clouds.length; i++) {
            const c = s.clouds[i];
            const drift = (c.x + t * c.speed * c.depth) % 1.15;
            const cx = (drift - 0.06) * w;
            const cy = c.y * horizon + Math.sin(t * 0.10 + c.phase) * h * 0.006;
            const cw = c.w * w;
            const ch = c.h * h;

            // Близость к светилу — облако подсвечено с его стороны
            const near = SS.clamp(1 - Math.abs(cx - sunX) / (w * 0.60), 0, 1);

            // Тёмная основа — из цвета неба
            const litR = Math.round(SS.lerp(150, 255, day) + warm * 26);
            const litG = Math.round(SS.lerp(168, 242, day) + warm * 14);
            const litB = Math.round(SS.lerp(205, 234, day) - warm * 26);
            const bodyA = (0.075 + 0.215 * day) * c.depth;

            ctx.save();

            // Тело облака: мягкие перекрывающиеся эллипсы без жёстких кромок
            for (let k = 0; k < c.puffs; k++) {
                const pk = c.puffs > 1 ? k / (c.puffs - 1) : 0.5;
                const px = cx + (pk - 0.5) * cw;
                const py = cy + Math.sin(pk * Math.PI * 2.1 + c.phase) * ch * 0.30;
                const pr = cw * (0.16 + 0.16 * Math.sin(pk * Math.PI + 0.2));
                const r = Math.max(3, pr);
                const g = ctx.createRadialGradient(px, py - r * 0.20, 0, px, py, r);
                // Ядро светлее, к краю уходит в прозрачность — облако мягкое
                const coreA = bodyA * (0.75 + 0.45 * near);
                g.addColorStop(0, 'rgba(' + litR + ',' + litG + ',' + litB + ',' + coreA.toFixed(3) + ')');
                g.addColorStop(0.35, 'rgba(' + litR + ',' + litG + ',' + litB + ',' + (coreA * 0.62).toFixed(3) + ')');
                g.addColorStop(0.72, 'rgba(' + litR + ',' + litG + ',' + litB + ',' + (coreA * 0.20).toFixed(3) + ')');
                g.addColorStop(1, 'rgba(' + litR + ',' + litG + ',' + litB + ',0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.ellipse(px, py, r, r * 0.56, 0, 0, SS.TAU);
                ctx.fill();
            }
            ctx.restore();
        }
    },

    drawHills(s, tod, camY) {
        const { ctx, h } = s;
        const horizon = s.horizon + camY;
        // Силуэты темнее днём, почти чёрные ночью
        const dark = 1 - tod.daylight * 0.35;

        this.fillHill(s, s.farHill, horizon + h * 0.01, mixHex('#0e1420', '#243044', tod.daylight), 0.55, dark);
        this.fillHill(s, s.nearHill, horizon + h * 0.03, mixHex('#070a10', '#131a24', tod.daylight), 1, dark);
    },

    fillHill(s, hill, bottomY, color, alpha, dark) {
        const { ctx, w } = s;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.moveTo(0, bottomY + s.h);
        for (let i = 0; i < hill.length; i++) ctx.lineTo(hill[i].x, hill[i].y);
        ctx.lineTo(w, bottomY + s.h);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, bottomY - s.h * 0.10, 0, bottomY + s.h * 0.10);
        grad.addColorStop(0, color);
        grad.addColorStop(1, shadeHex(color, 0.45 * dark));
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
    },

    drawWater(s, tod, breath) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon;

        const water = ctx.createLinearGradient(0, horizon, 0, h);
        // Вода отражает небо: у горизонта почти цвет неба, к зрителю темнеет.
        water.addColorStop(0, mixHex(shadeHex(tod.sky[3], 0.78), shadeHex(tod.sky[2], 0.60), 0.45));
        water.addColorStop(0.28, mixHex(shadeHex(tod.sky[2], 0.52), '#0a1220', 0.45));
        water.addColorStop(0.68, mixHex(shadeHex(tod.sky[1], 0.30), '#060a12', 0.55));
        water.addColorStop(1, '#050a14');
        ctx.fillStyle = water;
        ctx.fillRect(0, horizon, w, h - horizon);

        // Отражение светящейся полосы неба — второй по яркости слой после неба
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const refl = ctx.createLinearGradient(0, horizon, 0, h);
        refl.addColorStop(0, 'rgba(150,190,235,' + (0.10 + 0.06 * (1 - tod.daylight)).toFixed(3) + ')');
        refl.addColorStop(0.35, 'rgba(110,150,200,' + (0.05 + 0.03 * (1 - tod.daylight)).toFixed(3) + ')');
        refl.addColorStop(1, 'rgba(80,110,170,0)');
        ctx.fillStyle = refl;
        ctx.fillRect(0, horizon, w, h - horizon);
        ctx.restore();

        // Солнечная дорожка на воде
        const sunX = this.sunX(s, tod);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 26; i++) {
            const p = i / 26;
            const y = horizon + Math.pow(p, 1.5) * (h - horizon);
            const spread = w * (0.012 + p * 0.075);
            const a = (0.16 + 0.10 * Math.sin(t * 1.05 + i * 0.8)) * (1 - p) * (0.35 + 0.65 * (1 - tod.sunUp * 0.4));
            const g = ctx.createLinearGradient(sunX - spread, y, sunX + spread, y);
            g.addColorStop(0, 'rgba(255,226,170,0)');
            g.addColorStop(0.5, 'rgba(255,232,180,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(255,226,170,0)');
            ctx.fillStyle = g;
            ctx.fillRect(sunX - spread, y, spread * 2, 1.4 + p * 2.0);
        }

        // Рябь
        for (let i = 0; i < s.ripples.length; i++) {
            const rp = s.ripples[i];
            const a = 0.03 + 0.05 * (0.5 + 0.5 * Math.sin(t * rp.speed + rp.phase));
            ctx.strokeStyle = 'rgba(190,216,240,' + a.toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(rp.x, rp.y);
            ctx.lineTo(rp.x + rp.len, rp.y + Math.sin(t * 0.55 + rp.phase) * 1.6);
            ctx.stroke();
        }

        // Кромка воды
        const edge = ctx.createLinearGradient(0, horizon - 2, 0, horizon + 3);
        edge.addColorStop(0, 'rgba(255,240,214,0)');
        edge.addColorStop(0.5, 'rgba(255,244,222,' + (0.20 + 0.10 * breath).toFixed(3) + ')');
        edge.addColorStop(1, 'rgba(255,240,214,0)');
        ctx.fillStyle = edge;
        ctx.fillRect(0, horizon - 2, w, 5);
        ctx.restore();

        // Вода тоже получает дизеринг — иначе на градиенте видны полосы
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.16;
        ctx.drawImage(s.dither, 0, horizon, w, h - horizon, 0, horizon, w, h - horizon);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Мелкие цифры времени и дата в углу. */
    drawClock(s, tod, breath) {
        const { ctx, w, h } = s;
        const now = new Date();
        const pad = (n) => (n < 10 ? '0' : '') + n;
        const time = pad(now.getHours()) + ':' + pad(now.getMinutes());

        const fs = Math.min(w, h) * 0.030;
        ctx.font = '300 ' + fs.toFixed(1) + 'px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = 'rgba(255,252,245,' + (0.30 + 0.12 * breath).toFixed(3) + ')';
        ctx.fillText(time, w - fs * 1.4, h - fs * 1.5);

        const df = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', weekday: 'short' });
        let dateText = df.format(now);
        dateText = dateText.charAt(0).toUpperCase() + dateText.slice(1);
        ctx.font = '300 ' + (fs * 0.52).toFixed(1) + 'px ui-monospace, Menlo, Consolas, monospace';
        ctx.fillStyle = 'rgba(255,252,245,' + (0.18 + 0.08 * breath).toFixed(3) + ')';
        ctx.fillText(dateText, w - fs * 1.4, h - fs * 0.75);
    }
});

/* ---------------------------------------------------------------------- */
/* Цветовые утилиты                                                        */
/* ---------------------------------------------------------------------- */

/** '#rrggbb' → [r, g, b]. */
function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** [r, g, b] → '#rrggbb'. */
function rgbToHex(c) {
    const h = (n) => {
        const v = Math.round(SS.clamp(n, 0, 255));
        return (v < 16 ? '0' : '') + v.toString(16);
    };
    return '#' + h(c[0]) + h(c[1]) + h(c[2]);
}

/** Линейная интерполяция двух hex-цветов. */
function mixHex(a, b, t) {
    const ca = hexToRgb(a);
    const cb = hexToRgb(b);
    return rgbToHex([
        SS.lerp(ca[0], cb[0], t),
        SS.lerp(ca[1], cb[1], t),
        SS.lerp(ca[2], cb[2], t)
    ]);
}

/** Затемнение/осветление hex-цвета множителем. */
function shadeHex(hex, k) {
    const c = hexToRgb(hex);
    return rgbToHex([c[0] * k, c[1] * k, c[2] * k]);
}

/** Интерполяция двух rgba-строк через их числовые каналы. */
function mixGlow(a, b, t) {
    const pa = a.match(/[\d.]+/g).map(Number);
    const pb = b.match(/[\d.]+/g).map(Number);
    const r = Math.round(SS.lerp(pa[0], pb[0], t));
    const g = Math.round(SS.lerp(pa[1], pb[1], t));
    const bl = Math.round(SS.lerp(pa[2], pb[2], t));
    const al = SS.lerp(pa[3], pb[3], t);
    return 'rgba(' + r + ',' + g + ',' + bl + ',' + al + ')';
}

