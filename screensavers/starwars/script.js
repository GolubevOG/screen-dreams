/* Star Wars Crawl — жёлтый текст уползает по наклонной плоскости к звёздам.
 *
 * Слои (сзади вперёд):
 *   1. ночное небо: вертикальный градиент + слабая туманность у точки схода
 *   2. звёздное поле в три слоя глубины с мерцанием
 *   3. блок текста: растеризуется один раз в offscreen-канву
 *   4. в кадре блок режется на горизонтальные полосы; каждая полоса кладётся
 *      со своим масштабом по глубине z — так строки честно сужаются к точке схода
 *   5. маски сверху/снизу и виньетка
 */
SS.start({
    title: 'Star Wars Crawl',

    init(s) {
        s.random = SS.rng(1977);

        // Звёзды: три слоя, дальние мельче и тусклее
        s.stars = [];
        const count = Math.round((s.w * s.h) / 1900);
        for (let i = 0; i < count; i++) {
            const layer = i % 3;
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.h * 0.98,
                r: 0.35 + s.random() * (0.6 + layer * 0.85),
                a: 0.16 + s.random() * 0.5 + layer * 0.09,
                tw: 0.5 + s.random() * 2.4,
                ph: s.random() * SS.TAU,
                speed: 0.8 + layer * 1.4
            });
        }

        // Состояние прокрутки живёт между resize
        if (!s.crawl) s.crawl = { d: 0.7, fade: 1, phase: 'in', ft: 0 };

        s.textW = 1200;
        this.buildText(s);

        // Зерно: одна тайл-канва, кладётся паттерном — оживляет градиенты и даёт цвет
        s.grain = document.createElement('canvas');
        s.grain.width = 200;
        s.grain.height = 200;
        const gctx = s.grain.getContext('2d');
        const img = gctx.createImageData(200, 200);
        for (let i = 0; i < img.data.length; i += 4) {
            const v = s.random();
            const w2 = s.random();
            // Три канала с разными весами: зерно выходит чуть цветным, как на плёнке
            img.data[i] = 12 + v * 96;
            img.data[i + 1] = 10 + w2 * 92;
            img.data[i + 2] = 18 + (v * 0.5 + w2 * 0.5) * 118;
            img.data[i + 3] = 255;
        }
        gctx.putImageData(img, 0, 0);
        s.grainPattern = null;

        // Геометрия перспективы: точка схода над кадром, низ плоскости — у нижней кромки.
        // Чем ближе точка схода к экрану, тем сильнее сходятся строки.
        s.yv = -0.30 * s.h;
        s.C = 1.15 * s.h;
        s.L = 2.2;
        s.d0 = 0.95;
    },

    /** Текст и его светящаяся копия — по одной канве, чтобы не мерить строки каждый кадр. */
    buildText(s) {
        const lines = [
            'ДАВНЫМ-ДАВНО, В ГАЛАКТИКЕ,',
            'ГДЕ-ТО ЗА СТЕКЛОМ МОНИТОРА...',
            '',
            'ЭКРАНЫ ПУСТОВАЛИ.',
            'КУРСОР МИГАЛ, НО НИЧЕГО',
            'НЕ ПРОИСХОДИЛО.',
            '',
            'А ПОТОМ ПОЯВИЛИСЬ ЗАСТАВКИ —',
            'СТО МИРОВ НА НЕСКОЛЬКО',
            'СТРОК КОДА.',
            '',
            'ЗВЁЗДНЫЕ ПОЛЯ И ТУННЕЛИ,',
            'ОКЕАНЫ, ЧАСЫ, ЛАБИРИНТЫ',
            'И ЛЕТАЮЩИЕ ТОСТЕРЫ.',
            '',
            'ОНИ НЕ ПРОСЯТ НИЧЕГО.',
            'ПРОСТО СМОТРИ.'
        ];

        const srcW = s.textW;
        const lineH = 94;
        const pad = 60;
        const srcH = lines.length * lineH + pad * 2;

        const make = () => {
            const c = document.createElement('canvas');
            c.width = srcW;
            c.height = srcH;
            return c;
        };

        s.text = make();
        const tc = s.text.getContext('2d');
        tc.font = 'bold 56px Arial, Helvetica, sans-serif';
        tc.textAlign = 'center';
        tc.textBaseline = 'middle';

        for (let i = 0; i < lines.length; i++) {
            if (!lines[i]) continue;
            tc.fillStyle = '#ffd23f';
            tc.fillText(lines[i], srcW / 2, pad + i * lineH + lineH * 0.5);
        }

        // Светящаяся копия: размытие считается один раз при сборке сцены
        s.textGlow = make();
        const gc = s.textGlow.getContext('2d');
        gc.filter = 'blur(14px)';
        gc.drawImage(s.text, 0, 0);
        gc.filter = 'blur(4px)';
        gc.drawImage(s.text, 0, 0);

        s.textH = srcH;
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* ---- 1. Небо ---- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#05060f');
        sky.addColorStop(0.30, '#080c1e');
        sky.addColorStop(0.55, '#0b0f26');
        sky.addColorStop(0.78, '#0c1028');
        sky.addColorStop(1, '#060812');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        // Туманность вокруг точки схода — «дыхание» с периодом ~14 с
        const breath = 0.55 + 0.45 * Math.sin(t * 0.45);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, s.yv + h * 0.34, Math.max(w, h) * 0.55, 'rgba(52,72,168,0.55)', 0.20 + 0.09 * breath);
        SS.glow(ctx, w * 0.30, s.yv + h * 0.52, w * 0.42, 'rgba(140,58,150,0.42)', 0.09 + 0.045 * breath);
        SS.glow(ctx, w * 0.74, s.yv + h * 0.46, w * 0.36, 'rgba(30,110,170,0.40)', 0.07 + 0.035 * breath);
        ctx.restore();

        // Мелкое зерно поверх градиента
        if (!s.grainPattern) s.grainPattern = ctx.createPattern(s.grain, 'repeat');
        ctx.save();
        ctx.globalAlpha = 0.50;
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = s.grainPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* ---- 2. Звёзды ---- */
        const drift = t * 6;
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const y = (st.y + drift * (0.15 + st.speed * 0.4)) % (h + 8);
            const tw = 0.55 + 0.45 * Math.sin(t * st.tw + st.ph);
            const a = st.a * tw;
            if (a < 0.02) continue;
            ctx.fillStyle = st.r > 1.3
                ? 'rgba(255,244,214,' + a.toFixed(3) + ')'
                : 'rgba(214,228,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, y, st.r, 0, SS.TAU);
            ctx.fill();
            if (st.r > 1.5) SS.glow(ctx, st.x, y, st.r * 5, 'rgba(190,210,255,0.6)', a * 0.22);
        }

        /* ---- 3–4. Текст ---- */
        this.updateCrawl(s);
        this.drawCrawl(s);

        /* ---- 5. Маски: снизу текст рождается из темноты, сверху тает в дымке ---- */
        const bottom = ctx.createLinearGradient(0, h * 0.80, 0, h);
        bottom.addColorStop(0, 'rgba(5,6,15,0)');
        bottom.addColorStop(1, 'rgba(5,6,15,0.96)');
        ctx.fillStyle = bottom;
        ctx.fillRect(0, h * 0.80, w, h * 0.20);

        const top = ctx.createLinearGradient(0, s.yv + h * 0.02, 0, s.yv + h * 0.36);
        top.addColorStop(0, 'rgba(4,5,14,0.94)');
        top.addColorStop(1, 'rgba(4,5,14,0)');
        ctx.fillStyle = top;
        ctx.fillRect(0, 0, w, s.yv + h * 0.36);

        SS.vignette(ctx, w, h, 0.72);
    },

    /** Прокрутка: уползли — гасим, потом мягко начинаем заново. */
    updateCrawl(s) {
        const c = s.crawl;
        const speed = 0.040;

        if (c.phase === 'in') {
            c.ft += s.dt;
            c.fade = SS.clamp(c.ft / 1.6, 0, 1);
            c.d += speed * s.dt * 1.4;
            if (c.ft > 1.6) c.phase = 'crawl';
        } else if (c.phase === 'crawl') {
            c.d += speed * s.dt;
            c.fade = 1;
            if (c.d > 1.85) {
                c.phase = 'out';
                c.ft = 0;
            }
        } else {
            c.ft += s.dt;
            c.fade = SS.clamp(1 - c.ft / 2.2, 0, 1);
            c.d += speed * s.dt * 0.6;
            if (c.ft > 2.2) {
                c.d = s.d0;
                c.ft = 0;
                c.phase = 'in';
            }
        }
    },

    drawCrawl(s) {
        const { ctx, w, h } = s;
        const c = s.crawl;
        if (c.fade <= 0.01) return;

        const srcH = s.textH;
        const baseK = (w * 0.90) / s.textW;
        const step = 5;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Сначала мягкое свечение: те же полосы крупным шагом и с малой альфой
        const gStep = 20;
        for (let y = 0; y < srcH; y += gStep) {
            const d = c.d + (1 - y / srcH) * s.L;
            const sy0 = s.yv + s.C / d;
            const sy1 = s.yv + s.C / (c.d + (1 - (y + gStep) / srcH) * s.L);
            const dh = sy1 - sy0;
            if (dh < 0.5 || sy0 > h) continue;
            const k = baseK / d;
            const dw = s.textW * k;
            ctx.globalAlpha = 0.45 * c.fade * SS.clamp((s.d0 + s.L + 0.9 - d) / 1.0, 0, 1);
            ctx.drawImage(s.textGlow, 0, y, s.textW, gStep, (w - dw) / 2, sy0, dw, dh);
        }

        // Затем резкий слой
        for (let y = 0; y < srcH; y += step) {
            const d = c.d + (1 - y / srcH) * s.L;
            const sy0 = s.yv + s.C / d;
            if (sy0 > h) continue;
            const sy1 = s.yv + s.C / (c.d + (1 - (y + step) / srcH) * s.L);
            const dh = sy1 - sy0;
            if (dh < 0.35) continue;
            const k = baseK / d;
            const dw = s.textW * k;
            // Дальние строки гаснут в дымке у точки схода
            ctx.globalAlpha = c.fade * SS.clamp((s.d0 + s.L + 0.55 - d) / 1.1, 0, 1);
            ctx.drawImage(s.text, 0, y, s.textW, step, (w - dw) / 2, sy0, dw, dh);
        }

        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.restore();
    }
});
