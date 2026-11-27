/* Piano — пианино-ролл, который играет сам.
 *
 * Слои (сзади вперёд):
 *   1. фон: тёмно-фиолетовый градиент с дышащим свечением и боке
 *   2. пианино-ролл: ноты падают сверху вниз, каждая — вытянутая светящаяся плашка
 *   3. линия удара: горизонтальная светящаяся полоса над клавишами
 *   4. клавиши: белые и чёрные, вспыхивают при попадании ноты
 *   5. волны-круги над нажатой клавишей
 *   6. нотная пыль и виньетка
 *
 * Музыка: пентатоника ля-минор (A C D E G) с октавами. Мелодия строится
 * марковским блужданием по ступеням с шагом преимущественно ±1..2, поэтому
 * звучит связно. Аккорды — трезвучия из той же пентатоники (без полутонов),
 * бас играет на сильных долях.
 *
 * Интерактив: клик по клавише «играет» её — вспышка, волна, пачка нот.
 */
SS.start({
    title: 'Piano',

    init(s) {
        s.random = SS.rng(20260126);

        // Раскладка: 15 белых клавиш пентатоники на экран
        s.whiteCount = 15;
        s.keyTop = s.h * 0.815;
        s.keyH = s.h - s.keyTop;
        s.keyW = s.w / s.whiteCount;

        // Ступени пентатоники в полутонах от A: A C D E G
        s.scale = [0, 3, 5, 7, 10];
        s.baseMidi = 57; // A3

        // Клавиши: каждая белая — одна ступень, сдвинутая по октавам
        s.keys = [];
        for (let i = 0; i < s.whiteCount; i++) {
            const step = i % 5;
            const oct = Math.floor(i / 5);
            const midi = s.baseMidi + s.scale[step] + oct * 12;
            s.keys.push({
                x: i * s.keyW,
                w: s.keyW,
                midi: midi,
                // Высота тона → оттенок: низкие синие, высокие бирюзовые
                hue: 198 + (i / s.whiteCount) * 96,
                lit: 0,
                wave: 0
            });
        }

        // Падающие ноты
        s.notes = [];
        s.waves = [];
        s.sparks = [];
        s.spawnTimer = 0.5;
        s.melodyIndex = 7;
        s.chordEvery = 4;
        s.noteCount = 0;

        // Скорость падения: нота проходит экран примерно за 2.6 секунды
        s.fallTime = 2.6;
        s.wellTop = -s.h * 0.10;

        // Боке и пыль фона
        s.bokeh = [];
        for (let i = 0; i < 16; i++) {
            s.bokeh.push({
                x: s.random() * s.w,
                y: s.random() * s.h * 0.85,
                r: s.h * (0.05 + s.random() * 0.14),
                hue: 210 + s.random() * 120,
                a: 0.04 + s.random() * 0.07,
                phase: s.random() * SS.TAU,
                vx: (s.random() - 0.5) * 7,
                vy: (s.random() - 0.5) * 5
            });
        }
        s.motes = [];
        for (let i = 0; i < 70; i++) {
            s.motes.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.5 + s.random() * 1.6,
                a: 0.05 + s.random() * 0.16,
                vy: -6 - s.random() * 18,
                phase: s.random() * SS.TAU
            });
        }

        // Прогрев: ролл уже полон нотами, часть клавиш светится
        this.warmUp(s);
    },

    /** Заполняет ролл нотами в разных точках падения. */
    warmUp(s) {
        for (let i = 0; i < 26; i++) {
            const idx = Math.floor(s.random() * s.whiteCount);
            const note = this.makeNote(s, idx, 1);
            // Раскидываем по всей высоте падения
            note.progress = 0.05 + (i / 26) * 0.88 + s.random() * 0.03;
            note.y = s.wellTop + note.progress * (s.keyTop - s.wellTop);
            s.notes.push(note);
        }
        // Несколько клавиш уже «звучат»
        for (let i = 0; i < s.keys.length; i++) {
            const k = s.keys[i];
            if (s.random() < 0.26) {
                k.lit = 0.35 + s.random() * 0.5;
                k.wave = 0.3 + s.random() * 0.35;
            }
        }
        // Пара волн в воздухе
        for (let i = 0; i < 5; i++) {
            const k = s.keys[Math.floor(s.random() * s.whiteCount)];
            s.waves.push({
                x: k.x + k.w * 0.5,
                y: s.keyTop,
                r: k.w * 0.4,
                life: 0.35 + s.random() * 0.5,
                hue: k.hue
            });
        }
    },

    /** Нота для клавиши keyIndex. */
    makeNote(s, keyIndex, vel) {
        const key = s.keys[keyIndex];
        return {
            keyIndex: keyIndex,
            x: key.x + key.w * 0.5,
            y: s.wellTop,
            w: key.w * 0.46,
            vel: vel,
            hue: key.hue,
            progress: 0,
            len: s.h * (0.045 + s.random() * 0.085)
        };
    },

    /** Очередная нота в мелодии: марковское блуждание по пентатонике. */
    spawnNote(s) {
        const r = s.random();
        let delta;
        if (r < 0.42) delta = s.random() < 0.5 ? 1 : -1;
        else if (r < 0.72) delta = s.random() < 0.5 ? 2 : -2;
        else if (r < 0.88) delta = 0;
        else delta = s.random() < 0.5 ? 4 : -4;

        s.melodyIndex = SS.clamp(s.melodyIndex + delta, 0, s.whiteCount - 1);
        s.notes.push(this.makeNote(s, s.melodyIndex, 1));
        s.noteCount++;

        // Аккорд: две ноты выше на сильной доле, плюс бас
        if (s.noteCount % s.chordEvery === 0) {
            const third = Math.min(s.whiteCount - 1, s.melodyIndex + 2);
            const fifth = Math.min(s.whiteCount - 1, s.melodyIndex + 4);
            const noteB = this.makeNote(s, third, 0.62);
            noteB.progress = -0.012;
            s.notes.push(noteB);
            const noteC = this.makeNote(s, fifth, 0.55);
            noteC.progress = -0.024;
            s.notes.push(noteC);

            if (s.random() < 0.75) {
                const bass = Math.floor(s.random() * 4);
                const bn = this.makeNote(s, bass, 0.85);
                bn.len = s.h * 0.13;
                s.notes.push(bn);
            }
        }
    },

    onPointerDown(p, s) {
        // Определяем клавишу по X
        const idx = SS.clamp(Math.floor(p.x / s.keyW), 0, s.whiteCount - 1);
        const key = s.keys[idx];
        key.lit = 1;
        key.wave = 1;
        s.waves.push({
            x: key.x + key.w * 0.5,
            y: s.keyTop,
            r: key.w * 0.4,
            life: 1,
            hue: key.hue
        });

        // Отклик: три ноты аккордом в этой области
        s.notes.push(this.makeNote(s, idx, 1));
        const up = Math.min(s.whiteCount - 1, idx + 2);
        const up2 = Math.min(s.whiteCount - 1, idx + 4);
        s.notes.push(this.makeNote(s, up, 0.7));
        s.notes.push(this.makeNote(s, up2, 0.6));

        for (let i = 0; i < 18; i++) {
            const a = -Math.PI / 2 + (s.random() - 0.5) * 2.4;
            const sp = s.h * (0.15 + s.random() * 0.45);
            s.sparks.push({
                x: key.x + key.w * 0.5 + (s.random() - 0.5) * key.w * 0.6,
                y: s.keyTop,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 0.5 + s.random() * 0.5,
                max: 1,
                hue: key.hue + (s.random() - 0.5) * 30
            });
        }
    },

    frame(s) {
        const dt = s.dt;

        // Спавн нот: интервал плавает, чтобы ритм не был метрономом
        s.spawnTimer -= dt;
        if (s.spawnTimer <= 0) {
            this.spawnNote(s);
            s.spawnTimer = 0.13 + s.random() * 0.20;
        }

        this.stepNotes(s, dt);
        this.stepVisuals(s, dt);
        this.draw(s);
    },

    stepNotes(s, dt) {
        const span = s.keyTop - s.wellTop;
        for (let i = s.notes.length - 1; i >= 0; i--) {
            const n = s.notes[i];
            n.progress += dt / s.fallTime;
            n.y = s.wellTop + n.progress * span;

            // Нижняя кромка ноты дошла до линии удара
            const hitY = s.keyTop - n.len * 0.5;
            if (n.y >= hitY) {
                this.hit(s, n);
                s.notes.splice(i, 1);
                continue;
            }
            if (n.progress > 1.4) s.notes.splice(i, 1);
        }
    },

    hit(s, n) {
        const key = s.keys[n.keyIndex];
        if (!key) return;
        key.lit = Math.min(1, key.lit + n.vel);
        key.wave = Math.min(1, key.wave + n.vel * 0.8);

        s.waves.push({
            x: key.x + key.w * 0.5,
            y: s.keyTop,
            r: key.w * 0.35,
            life: 1,
            hue: key.hue
        });

        const nsparks = n.vel > 0.9 ? 7 : 4;
        for (let i = 0; i < nsparks; i++) {
            const a = -Math.PI / 2 + (s.random() - 0.5) * 2.0;
            const sp = s.h * (0.10 + s.random() * 0.28);
            s.sparks.push({
                x: n.x + (s.random() - 0.5) * n.w,
                y: s.keyTop,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 0.35 + s.random() * 0.4,
                max: 0.75,
                hue: key.hue + (s.random() - 0.5) * 24
            });
        }
    },

    stepVisuals(s, dt) {
        for (let i = 0; i < s.keys.length; i++) {
            const k = s.keys[i];
            k.lit = Math.max(0, k.lit - dt * 2.2);
            k.wave = Math.max(0, k.wave - dt * 1.5);
        }
        for (let i = s.waves.length - 1; i >= 0; i--) {
            const w = s.waves[i];
            w.life -= dt * 1.5;
            if (w.life <= 0) s.waves.splice(i, 1);
        }
        for (let i = s.sparks.length - 1; i >= 0; i--) {
            const p = s.sparks[i];
            p.life -= dt;
            if (p.life <= 0) {
                s.sparks.splice(i, 1);
                continue;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vy += s.h * 0.55 * dt;
            p.vx *= 1 - 1.4 * dt;
        }
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            m.y += m.vy * dt;
            if (m.y < -8) {
                m.y = s.h + 8;
                m.x = s.random() * s.w;
            }
        }
        for (let i = 0; i < s.bokeh.length; i++) {
            const b = s.bokeh[i];
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            if (b.x < -b.r) b.x = s.w + b.r;
            else if (b.x > s.w + b.r) b.x = -b.r;
            if (b.y < -b.r) b.y = s.h + b.r;
            else if (b.y > s.h + b.r) b.y = -b.r;
        }
    },

    /* ---------------- отрисовка ---------------- */

    draw(s) {
        const { ctx, w, h, t } = s;

        // 1. Фон
        const bg = ctx.createLinearGradient(0, 0, w * 0.25, h);
        bg.addColorStop(0, '#100a26');
        bg.addColorStop(0.28, '#0c0a24');
        bg.addColorStop(0.55, '#080a1c');
        bg.addColorStop(1, '#03040c');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const breathe = 0.5 + 0.5 * Math.sin(t * 0.21);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.30, w * 0.60, 'rgba(80,60,190,0.55)', 0.11 + breathe * 0.06);
        SS.glow(ctx, w * 0.20, h * 0.72, w * 0.36, 'rgba(30,110,180,0.5)', 0.06 + breathe * 0.04);
        SS.glow(ctx, w * 0.84, h * 0.62, w * 0.34, 'rgba(150,60,170,0.45)', 0.05 + breathe * 0.035);
        ctx.restore();

        // Боке
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.bokeh.length; i++) {
            const b = s.bokeh[i];
            const a = b.a * (0.55 + 0.45 * Math.sin(t * 0.5 + b.phase));
            SS.glow(ctx, b.x, b.y, b.r, SS.hsl(b.hue, 85, 66), a);
        }
        ctx.restore();

        // Пыль
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            const a = m.a * (0.5 + 0.5 * Math.sin(t * 1.5 + m.phase));
            ctx.fillStyle = 'rgba(190,200,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(m.x, m.y, m.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // 2. Вертикальные направляющие каналов
        this.drawLanes(s);

        // 3. Ноты
        this.drawNotes(s);

        // 4. Линия удара
        this.drawHitLine(s);

        // 5. Волны над клавишами
        this.drawWaves(s);

        // 6. Клавиши
        this.drawKeys(s);

        // 7. Искры
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const p = s.sparks[i];
            const a = Math.max(0, p.life / p.max);
            ctx.fillStyle = SS.hsl(p.hue, 95, 72, a);
            ctx.beginPath();
            ctx.arc(p.x, p.y, 1.8 * (0.4 + a), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // 8. Свечение над клавиатурой — «зал»
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const hall = ctx.createLinearGradient(0, s.keyTop - h * 0.22, 0, s.keyTop);
        hall.addColorStop(0, 'rgba(120,90,255,0)');
        hall.addColorStop(1, 'rgba(140,110,255,0.09)');
        ctx.fillStyle = hall;
        ctx.fillRect(0, s.keyTop - h * 0.22, w, h * 0.22);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.62);
    },

    drawLanes(s) {
        const ctx = s.ctx;
        ctx.save();
        // Едва заметные вертикальные полосы по каналам клавиш
        for (let i = 0; i < s.keys.length; i++) {
            const k = s.keys[i];
            if (i % 2 === 0) {
                ctx.fillStyle = 'rgba(140,160,255,0.014)';
                ctx.fillRect(k.x, 0, k.w, s.keyTop);
            }
            ctx.strokeStyle = 'rgba(150,170,255,0.045)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(k.x) + 0.5, s.h * 0.10);
            ctx.lineTo(Math.round(k.x) + 0.5, s.keyTop);
            ctx.stroke();
        }
        ctx.restore();
    },

    drawNotes(s) {
        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.notes.length; i++) {
            const n = s.notes[i];
            // Чем ближе к клавиатуре, тем ярче — нота «разгорается»
            const near = SS.clamp(n.progress, 0, 1);
            const alpha = (0.30 + near * 0.62) * (0.75 + n.vel * 0.25);
            const wd = n.w * (0.85 + near * 0.25);
            const hh = n.len * (0.6 + near * 0.7);
            const x = n.x - wd * 0.5;
            const y = n.y - hh * 0.5;
            const r = wd * 0.42;

            // Мягкий ореол
            ctx.save();
            ctx.globalAlpha = alpha * 0.30;
            SS.glow(ctx, n.x, n.y, wd * 1.5, SS.hsl(n.hue, 95, 62), 0.55);
            ctx.restore();

            // Тело ноты
            const grad = ctx.createLinearGradient(x, y, x, y + hh);
            grad.addColorStop(0, SS.hsl(n.hue, 95, 74, alpha * 0.55));
            grad.addColorStop(0.45, SS.hsl(n.hue, 92, 62, alpha * 0.85));
            grad.addColorStop(1, SS.hsl(n.hue, 95, 80, alpha));
            ctx.fillStyle = grad;
            ctx.beginPath();
            this.roundRect(ctx, x, y, wd, hh, r);
            ctx.fill();

            // Яркая кромка снизу — «голова» ноты
            ctx.fillStyle = SS.hsl(n.hue + 10, 100, 92, alpha * 0.9);
            ctx.beginPath();
            this.roundRect(ctx, x + wd * 0.12, y + hh * 0.80, wd * 0.76, hh * 0.18, r * 0.6);
            ctx.fill();
        }
        ctx.restore();
    },

    drawHitLine(s) {
        const ctx = s.ctx;
        const y = s.keyTop;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.5 + 0.5 * Math.sin(s.t * 1.6);
        const g = ctx.createLinearGradient(0, 0, s.w, 0);
        g.addColorStop(0, 'rgba(120,160,255,0.05)');
        g.addColorStop(0.5, 'rgba(190,210,255,' + (0.30 + pulse * 0.18).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(180,140,255,0.05)');
        ctx.fillStyle = g;
        ctx.fillRect(0, y - 1.5, s.w, 3);
        ctx.restore();
    },

    drawWaves(s) {
        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.waves.length; i++) {
            const w = s.waves[i];
            const a = w.life * w.life;
            const rr = w.r * (1 + (1 - w.life) * 3.4);
            ctx.strokeStyle = SS.hsl(w.hue, 95, 82, a * 0.44);
            ctx.lineWidth = Math.max(1, 2.2 * w.life);
            ctx.beginPath();
            ctx.arc(w.x, w.y, rr, 0, SS.TAU);
            ctx.stroke();
        }
        ctx.restore();
    },

    drawKeys(s) {
        const ctx = s.ctx;
        const top = s.keyTop;
        const kh = s.keyH;

        // Подложка клавиатуры
        const base = ctx.createLinearGradient(0, top, 0, s.h);
        base.addColorStop(0, 'rgba(16,18,38,0.96)');
        base.addColorStop(0.35, 'rgba(10,11,26,0.98)');
        base.addColorStop(1, 'rgba(4,5,12,1)');
        ctx.fillStyle = base;
        ctx.fillRect(0, top, s.w, kh);

        // Светлая кромка сверху — «корпус»
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(150,180,255,0.22)';
        ctx.fillRect(0, top, s.w, 1.5);
        ctx.restore();

        for (let i = 0; i < s.keys.length; i++) {
            const k = s.keys[i];
            const lit = k.lit;
            const gap = Math.max(1, s.keyW * 0.055);
            const x = k.x + gap;
            const wd = s.keyW - gap * 2;
            const pressed = lit * kh * 0.06;

            // Корпус белой клавиши: тёплый светлый тон с цветным подмесом
            const g = ctx.createLinearGradient(0, top, 0, top + kh);
            g.addColorStop(0, SS.hsl(k.hue, 55, 82));
            g.addColorStop(0.18, SS.hsl(k.hue, 42, 72));
            g.addColorStop(0.55, SS.hsl(k.hue, 34, 54));
            g.addColorStop(1, SS.hsl(k.hue, 30, 30));
            ctx.fillStyle = g;
            ctx.beginPath();
            this.roundRect(ctx, x, top + 2, wd, kh - 6 - pressed, wd * 0.16);
            ctx.fill();

            // Светлый блик вдоль левой кромки — «фарфор»
            ctx.fillStyle = SS.hsl(k.hue, 60, 94, 0.55);
            ctx.fillRect(x + wd * 0.06, top + kh * 0.06, Math.max(1, wd * 0.05), kh * 0.62);

            // Внутренняя тень по краю — объём
            ctx.fillStyle = 'rgba(0,0,0,0.34)';
            ctx.beginPath();
            this.roundRect(ctx, x + wd * 0.84, top + 4, wd * 0.11, kh - 10 - pressed, wd * 0.05);
            ctx.fill();

            // Свечение нажатой клавиши
            if (lit > 0.02) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                SS.glow(ctx, x + wd * 0.5, top + kh * 0.35, wd * 2.2, SS.hsl(k.hue, 100, 70), lit * 0.42);

                // Цветная подсветка самой клавиши
                const lg = ctx.createLinearGradient(0, top, 0, top + kh);
                lg.addColorStop(0, SS.hsl(k.hue, 100, 92, lit * 0.85));
                lg.addColorStop(0.5, SS.hsl(k.hue, 95, 68, lit * 0.62));
                lg.addColorStop(1, SS.hsl(k.hue, 90, 50, lit * 0.30));
                ctx.fillStyle = lg;
                ctx.beginPath();
                this.roundRect(ctx, x, top + 2, wd, kh - 6 - pressed, wd * 0.16);
                ctx.fill();
                ctx.restore();
            }

            // Полоска-«струна» внизу клавиши
            ctx.fillStyle = SS.hsl(k.hue, 70, 26 + lit * 50, 0.55 + lit * 0.4);
            ctx.fillRect(x + wd * 0.30, top + kh - 6 - pressed, wd * 0.40, Math.max(1, kh * 0.03));

            // Расширяющийся блик у пола клавиши
            if (k.wave > 0.02) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                const wg = ctx.createLinearGradient(0, s.h - kh * 0.55, 0, s.h);
                wg.addColorStop(0, SS.hsl(k.hue, 100, 80, k.wave * 0.20));
                wg.addColorStop(1, SS.hsl(k.hue, 100, 60, 0));
                ctx.fillStyle = wg;
                ctx.fillRect(k.x, s.h - kh * 0.55, s.keyW, kh * 0.55);
                ctx.restore();
            }
        }

        // Чёрные клавиши: узкие плашки между белыми, с бликом и тенью
        for (let i = 0; i < s.keys.length - 1; i++) {
            const cw = s.keyW * 0.40;
            const cx = (i + 1) * s.keyW - cw * 0.5;
            const ch = kh * 0.54;

            // Тень под клавишей
            ctx.fillStyle = 'rgba(0,0,0,0.55)';
            ctx.beginPath();
            this.roundRect(ctx, cx + cw * 0.06, top + ch * 0.10, cw, ch, cw * 0.18);
            ctx.fill();

            const cg = ctx.createLinearGradient(cx, top, cx + cw, top + ch);
            cg.addColorStop(0, 'rgba(26,28,48,1)');
            cg.addColorStop(0.45, 'rgba(12,13,26,1)');
            cg.addColorStop(1, 'rgba(30,32,58,1)');
            ctx.fillStyle = cg;
            ctx.beginPath();
            this.roundRect(ctx, cx, top, cw, ch, cw * 0.18);
            ctx.fill();

            // Блик по верхней грани
            ctx.fillStyle = 'rgba(140,170,255,0.20)';
            ctx.fillRect(cx + cw * 0.22, top + ch * 0.06, cw * 0.56, Math.max(1, ch * 0.03));
            // Грань у основания
            ctx.fillStyle = 'rgba(120,150,240,0.13)';
            ctx.fillRect(cx + cw * 0.14, top + ch * 0.90, cw * 0.72, Math.max(1, ch * 0.04));
        }
    },

    roundRect(ctx, x, y, w, h, r) {
        const rr = Math.min(r, w * 0.5, h * 0.5);
        ctx.moveTo(x + rr, y);
        ctx.lineTo(x + w - rr, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
        ctx.lineTo(x + w, y + h - rr);
        ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
        ctx.lineTo(x + rr, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
        ctx.lineTo(x, y + rr);
        ctx.quadraticCurveTo(x, y, x + rr, y);
    }
});
