/* Ocean — ночной океан до горизонта под луной.
 *
 * Волны считаются в экранных координатах с перспективным сжатием: фаза волны
 * растёт как p^0.3, где p — прогресс строки от горизонта к зрителю. Так гребни
 * густеют к горизонту сами, без ручной подгонки, а ближний вал растягивается
 * в широкую зыбь. Три системы волн дают зыбь, среднюю волну и рябь.
 *
 * Слои (сзади вперёд):
 *   1. небо: ночной градиент с дымкой у горизонта
 *   2. звёзды, гаснущие к горизонту
 *   3. луна: диск, ореол, воздушное сияние
 *   4. вода в буфере пониженного разрешения: высота волн, затенение по
 *      склону, лунная дорожка по нормали, пена на гребнях
 *   5. мягкое отражение луны поверх воды (аддитивно, с блюром)
 *   6. ближние брызги и кромка горизонта
 *   7. виньетка
 */
SS.start({
    title: 'Ocean',

    init(s) {
        s.noise = SS.makeNoise(8123);
        s.random = SS.rng(1971);

        s.horizon = s.h * 0.44;
        s.waterH = s.h - s.horizon;

        // Буфер воды: один пиксель на ~1.7 экранных — гребни остаются резкими
        s.gw = Math.round(SS.clamp(s.w / 1.7, 340, 760));
        s.gh = Math.round(SS.clamp(s.waterH / 1.7, 180, 440));
        s.buf = document.createElement('canvas');
        s.buf.width = s.gw;
        s.buf.height = s.gh;
        s.bufCtx = s.buf.getContext('2d');
        s.img = s.bufCtx.createImageData(s.gw, s.gh);

        // Предрасчёт строк: прогресс и дымка у горизонта
        s.rows = new Float32Array(s.gh * 2);
        for (let j = 0; j < s.gh; j++) {
            const p = (j + 0.5) / s.gh;
            s.rows[j * 2] = p;
            // Дымка: у горизонта вода сливается с небом
            s.rows[j * 2 + 1] = Math.pow(1 - p, 3.4);
        }

        // Луна: правее центра, над горизонтом
        s.moon = { x: s.w * 0.63, y: s.horizon - s.h * 0.185, r: Math.min(s.w, s.h) * 0.040 };
        s.moonCol = (s.moon.x / s.w) * s.gw;

        // Звёзды над водой
        s.stars = [];
        const count = Math.round((s.w * s.horizon) / 4200);
        for (let i = 0; i < count; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.horizon * 0.95,
                r: 0.4 + s.random() * 1.5,
                a: 0.18 + s.random() * 0.58,
                phase: s.random() * SS.TAU,
                speed: 0.4 + s.random() * 1.6,
                warm: s.random() > 0.85
            });
        }

        // Брызги ближнего плана: точки над гребнями
        s.spray = [];
        for (let i = 0; i < 220; i++) {
            s.spray.push({
                u: s.random(),
                p: 0.30 + s.random() * 0.70,
                r: 0.6 + s.random() * 1.8,
                a: 0.10 + s.random() * 0.35,
                phase: s.random() * SS.TAU,
                speed: 0.6 + s.random() * 1.8
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon;

        // Дыхание сцены: яркость, период ~40 с
        const breath = 0.5 + 0.5 * Math.sin(t * 0.10);
        const gain = 0.86 + breath * 0.22;

        /* ---- 1. Небо ---- */
        const sky = ctx.createLinearGradient(0, 0, 0, horizon);
        sky.addColorStop(0, '#01030a');
        sky.addColorStop(0.30, '#05101f');
        sky.addColorStop(0.62, '#0a1e2f');
        sky.addColorStop(0.85, '#123245');
        sky.addColorStop(1, '#1b4557');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, horizon + 1);

        /* ---- 2. Звёзды ---- */
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            // У горизонта звёзды тонут в дымке
            const fade = 1 - Math.pow(st.y / horizon, 2.6) * 0.92;
            const a = st.a * (0.45 + tw * 0.65) * fade;
            if (a < 0.02) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,228,196,' + a.toFixed(3) + ')'
                : 'rgba(206,226,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }

        /* ---- 3. Луна ---- */
        const mx = s.moon.x;
        const my = s.moon.y - breath * h * 0.005;
        const mr = s.moon.r;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, mx, my, mr * 16, 'rgba(96,150,210,0.5)', 0.13 * gain);
        SS.glow(ctx, mx, my, mr * 6.2, 'rgba(150,192,238,0.5)', 0.19 * gain);
        SS.glow(ctx, mx, my, mr * 2.8, 'rgba(208,230,255,0.5)', 0.21 * gain);
        ctx.restore();

        const disc = ctx.createRadialGradient(mx - mr * 0.28, my - mr * 0.32, mr * 0.1, mx, my, mr);
        disc.addColorStop(0, '#ffffff');
        disc.addColorStop(0.52, '#f4f8ff');
        disc.addColorStop(1, '#ccddf3');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(mx, my, mr, 0, SS.TAU);
        ctx.fill();

        /* ---- 4. Вода ---- */
        this.renderWater(s, t, gain);
        ctx.drawImage(s.buf, 0, 0, s.gw, s.gh, 0, horizon, w, s.waterH);

        /* ---- 5. Отражение луны поверх воды: мягкий столб бликов ---- */
        this.drawMoonPath(s, t, gain);

        /* ---- 6. Брызги ---- */
        this.drawSpray(s, t, gain);

        /* ---- 7. Кромка горизонта ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const edge = ctx.createLinearGradient(0, horizon - 4, 0, horizon + 8);
        edge.addColorStop(0, 'rgba(120,180,210,0)');
        edge.addColorStop(0.34, 'rgba(150,208,232,' + (0.22 * gain).toFixed(3) + ')');
        edge.addColorStop(1, 'rgba(60,120,160,0)');
        ctx.fillStyle = edge;
        ctx.fillRect(0, horizon - 4, w, 12);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.66);
    },

    /**
     * Высота волн в точке (p — прогресс строки, du — поперёк).
     * Фаза ~ p^0.3: гребни густеют к горизонту, как при реальной перспективе.
     * Поперечная модуляция волнит гребни — иначе они выглядят прямыми полосами.
     */
    heightAt(p, du, t) {
        const lateral = du * (2.2 + p * 3.4);
        const p1 = 42 * Math.pow(p, 0.30) + lateral * 1.05 + t * 1.05;
        const p2 = 79 * Math.pow(p, 0.285) - lateral * 1.95 + t * 1.55;
        const p3 = 148 * Math.pow(p, 0.27) + lateral * 3.30 + t * 2.15;

        // Рябь и средняя волна гаснут у горизонта: иначе даль «кипит»
        const fadeMid = SS.smoothstep(p * 2.4);
        const fadeNear = SS.smoothstep(p * 3.2);

        // Крупные «зыби» поперёк экрана: гребни изгибаются, а не идут линейкой
        const swell = Math.sin(du * 3.1 + p * 4.2 - t * 0.42) * 0.34 * (0.4 + p);

        return Math.sin(p1) +
            0.52 * Math.sin(p2) * fadeMid +
            0.24 * Math.sin(p3) * fadeNear +
            swell;
    },

    /** Пер-пиксельный расчёт воды в буфер пониженного разрешения. */
    renderWater(s, t, gain) {
        const gw = s.gw;
        const gh = s.gh;
        const d = s.img.data;
        const rows = s.rows;
        const moonCol = s.moonCol;
        const n = s.noise;
        const dp = 0.5 / gh;

        for (let j = 0; j < gh; j++) {
            const p = rows[j * 2];
            const mist = rows[j * 2 + 1];

            // Глубина воды: почти чёрная вблизи, сине-стальная у горизонта
            const lin = Math.pow(p, 0.5);
            const baseR = SS.lerp(2, 18, lin);
            const baseG = SS.lerp(8, 48, lin);
            const baseB = SS.lerp(18, 70, lin);

            // Лунная дорожка расширяется к зрителю — отражение «разбивается»
            const pathHalf = 0.018 + p * 0.24;

            for (let i = 0; i < gw; i++) {
                const du = (i - moonCol) / gw;

                const h = this.heightAt(p, du, t);
                const h2 = this.heightAt(p + dp, du, t);
                // Склон по вертикали экрана: положительный — вал к зрителю
                const slope = SS.clamp((h2 - h) / dp * 0.055, -1.4, 1.4);

                // Затенение: вал к луне светлый, обратный склон в тени
                const lum = 0.32 + (0.5 + slope * 0.5) * 1.35;

                // Зеркальный блик: нормаль волны разворачивается к луне
                const pathFall = Math.exp(-(du * du) / (pathHalf * pathHalf));
                const mirror = SS.clamp(0.5 + slope * 0.55, 0, 1);
                const spec = Math.pow(mirror, 9) * pathFall;

                // Пена: только высокие гребни, и только вблизи
                const crest = SS.clamp((h - 0.85) / 0.55, 0, 1);
                const foam = crest * crest * SS.smoothstep(p * 2.0) * 0.55;

                // Зерно: широкие тона дают мало различимых цветов
                const grain = n(i * 0.55, j * 0.55 + t * 0.35) - 0.5;

                const idx = (j * gw + i) * 4;
                let r = baseR * lum + spec * 158 + foam * 104 + grain * 11;
                let g = baseG * lum + spec * 180 + foam * 120 + grain * 13;
                let b = baseB * lum + spec * 212 + foam * 138 + grain * 16;

                // Дымка: у горизонта вода сливается с небом по цвету
                if (mist > 0.01) {
                    r = SS.lerp(r, 33, mist * 0.76);
                    g = SS.lerp(g, 76, mist * 0.76);
                    b = SS.lerp(b, 98, mist * 0.76);
                }

                d[idx] = r > 255 ? 255 : r;
                d[idx + 1] = g > 255 ? 255 : g;
                d[idx + 2] = b > 255 ? 255 : b;
                d[idx + 3] = 255;
            }
        }

        s.bufCtx.putImageData(s.img, 0, 0);
    },

    /** Столб лунных бликов: пятна света, разбросанные по дорожке. */
    drawMoonPath(s, t, gain) {
        const { ctx, w } = s;
        const horizon = s.horizon;
        const waterH = s.waterH;
        const mx = s.moon.x;
        const n = s.noise;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Мягкая общая подсветка дорожки
        const halo = ctx.createLinearGradient(0, horizon, 0, horizon + waterH * 0.85);
        halo.addColorStop(0, 'rgba(176,210,240,' + (0.03 * gain).toFixed(3) + ')');
        halo.addColorStop(0.5, 'rgba(150,190,228,' + (0.05 * gain).toFixed(3) + ')');
        halo.addColorStop(1, 'rgba(120,160,200,0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.moveTo(mx - w * 0.012, horizon);
        ctx.lineTo(mx + w * 0.012, horizon);
        ctx.lineTo(mx + w * 0.13, horizon + waterH * 0.85);
        ctx.lineTo(mx - w * 0.13, horizon + waterH * 0.85);
        ctx.closePath();
        ctx.fill();

        // Блики: 90 коротких штрихов, положение — по шуму и фазе волны
        const N = 110;
        for (let i = 0; i < N; i++) {
            const r1 = n(i * 1.7, t * 0.35 + 3.1);
            const r2 = n(i * 2.9 + 11.3, t * 0.28);
            // Дорожка: расходится от луны к зрителю
            const p = 0.06 + r1 * 0.92;
            const spread = 0.014 + p * 0.115;
            const du = (r2 - 0.5) * 2 * spread;
            const y = horizon + p * waterH;
            const x = mx + du * w;

            const h = this.heightAt(p, du * 2, t);
            // Блик живёт на гребне: на впадине его нет
            const onCrest = SS.clamp((h - 0.15) / 1.5, 0, 1);
            const a = onCrest * (0.30 + p * 0.30) * gain * 0.55;
            if (a < 0.02) continue;

            const len = (3 + p * 26) * (0.5 + onCrest);
            ctx.strokeStyle = 'rgba(226,240,255,' + a.toFixed(3) + ')';
            ctx.lineWidth = 0.8 + p * 2.0;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(x - len * 0.5, y);
            ctx.lineTo(x + len * 0.5, y);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Брызги над гребнями ближнего плана. */
    drawSpray(s, t, gain) {
        const { ctx, w } = s;
        const horizon = s.horizon;
        const waterH = s.waterH;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.spray.length; i++) {
            const b = s.spray[i];
            const du = (b.u - 0.5) * (0.25 + b.p * 0.9);
            const h = this.heightAt(b.p, du * 2, t);
            // Капля появляется только над гребнем
            const onCrest = SS.clamp((h - 0.55) / 0.9, 0, 1);
            if (onCrest < 0.05) continue;

            const tw = 0.5 + 0.5 * Math.sin(t * b.speed + b.phase);
            const a = b.a * onCrest * tw * gain * SS.smoothstep(b.p * 2.2);
            if (a < 0.015) continue;

            const x = s.moon.x + du * w;
            const y = horizon + b.p * waterH - onCrest * 3;
            ctx.fillStyle = 'rgba(216,236,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, b.r * (0.5 + b.p), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
