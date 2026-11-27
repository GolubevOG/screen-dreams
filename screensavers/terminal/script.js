/* Terminal — старый терминал, печатающий сам себя.
 *
 * Зелёный люминофор на чёрном, лёгкое свечение строк, скан-линии и
 * мерцание. Текст печатается посимвольно с неровным ритмом — как на
 * медленном модеме. Когда экран заполняется, содержимое сдвигается вверх.
 *
 * Строки — синтетический «лог»: команды, ответы, дампы адресов. Ничего
 * внешнего, всё генерируется из сида, поэтому картинка всегда разная,
 * но правдоподобная.
 *
 * Слои: чёрный фон → скан-линии → текст → курсор → свечение люминофора →
 * виньетка → шум.
 */
SS.start({
    title: 'Terminal',

    init(s) {
        s.random = SS.rng(1971);

        /* Шрифт и метрики */
        s.fontSize = 0;
        s.lineH = 0;
        s.cols = 0;
        s.rows = 0;

        /* Состояние печати */
        s.lines = [];          // готовые строки
        s.current = '';        // строка в наборе
        s.cursorOn = true;
        s.cursorTimer = 0;
        s.typeDelay = 0;
        s.scrollOffset = 0;

        /* Счётчик прогресса: генератор сценария */
        s.step = 0;
        s.bootDone = false;

        this.layout(s);
        this.reset(s);
    },

    layout(s) {
        const m = Math.min(s.w, s.h);
        s.fontSize = Math.max(11, Math.round(m * 0.024));
        s.lineH = s.fontSize * 1.42;
        s.padX = Math.round(s.w * 0.045);
        s.padY = Math.round(s.h * 0.075);
        // Правая треть отдана панели статуса — текст не должен в неё заезжать
        const textW = s.w * 0.66;
        s.cols = Math.floor((textW - s.padX * 2) / (s.fontSize * 0.60));
        s.rows = Math.floor((s.h - s.padY * 2) / s.lineH);
    },

    reset(s) {
        s.lines = [];
        s.current = '';
        s.step = 0;
        s.bootDone = false;
        s.typeDelay = 0.15;
        s.pending = [];
        // Приветствие и старт
        this.queue(s, [
            { text: 'sd-terminal 1.4.2  (c) Screen Dreams', tone: 'dim' },
            { text: '', tone: 'dim' },
            { text: 'boot: проверка памяти ............ ok', tone: 'ok' },
            { text: 'boot: инициализация canvas ....... ok', tone: 'ok' },
            { text: 'boot: загрузка палитры ........... ok', tone: 'ok' },
            { text: '', tone: 'dim' },
            { text: 'Сессия открыта. Добро пожаловать.', tone: 'bright' },
            { text: '', tone: 'dim' }
        ]);
        // Предзаполняем экран историей — иначе первые секунды кадр пустой
        const want = Math.max(6, Math.floor(s.rows * 0.75));
        let guard = 0;
        while (s.pending.length + s.lines.length < want && guard++ < 40) {
            const before = s.pending.length;
            this.generate(s);
            if (s.pending.length === before) break;
        }
        while (s.pending.length) {
            const item = s.pending.shift();
            s.lines.push({ text: item.text, tone: item.tone || 'normal' });
        }
        if (s.lines.length > s.rows) s.lines.splice(0, s.lines.length - s.rows);
        s.pending = [];
    },

    queue(s, items) {
        for (let i = 0; i < items.length; i++) {
            s.pending = s.pending || [];
            s.pending.push(items[i]);
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        if (s.fontSize === 0 || Math.abs(s._lastW - w) > 1 || Math.abs(s._lastH - h) > 1) {
            s._lastW = w;
            s._lastH = h;
            this.layout(s);
        }

        /* Фон: чёрный с очень слабым зелёным свечением в центре */
        ctx.fillStyle = '#010402';
        ctx.fillRect(0, 0, w, h);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.45, Math.max(w, h) * 0.75, 'rgba(30,90,45,0.9)', 0.16);
        ctx.restore();

        /* Печать */
        this.updateTyping(s, dt);

        /* Текст */
        const m = Math.min(w, h);
        ctx.save();
        ctx.font = '400 ' + s.fontSize + 'px "Cascadia Mono", "Consolas", "Courier New", monospace';
        ctx.textBaseline = 'top';

        const total = s.lines.length + (s.current !== '' || s.typing ? 1 : 0);
        // Прокрутка: держим последние строки в кадре
        const visible = Math.min(total, s.rows);
        const startIdx = Math.max(0, total - visible);
        const scrollShift = s.scrollOffset * s.lineH;

        for (let i = startIdx; i < total; i++) {
            const row = i - startIdx;
            const y = s.padY + row * s.lineH - scrollShift;
            if (y < s.padY - s.lineH || y > h - s.padY) continue;

            let text, tone;
            if (i < s.lines.length) {
                text = s.lines[i].text;
                tone = s.lines[i].tone;
            } else {
                text = s.current;
                tone = 'active';
            }

            const color = this.toneColor(tone, text);
            // Свечение люминофора: слабая копия под текстом
            ctx.fillStyle = color.glow;
            ctx.fillText(text, s.padX + 1, y + 1);

            ctx.fillStyle = color.main;
            ctx.fillText(text, s.padX, y);

            // Курсор в конце активной строки
            if (i === total - 1 && s.cursorOn) {
                const cw = ctx.measureText(text).width;
                ctx.fillStyle = 'rgba(140,255,170,0.85)';
                ctx.fillRect(s.padX + cw + s.fontSize * 0.06, y, s.fontSize * 0.52, s.fontSize * 1.02);
            }
        }
        ctx.restore();

        /* Скан-линии: горизонтальные полосы через каждые 3 px */
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        for (let y = 0; y < h; y += 3) {
            ctx.fillRect(0, y, w, 1);
        }
        ctx.restore();

        /* Мерцание всего экрана — как нестабильное питание */
        const flicker = 0.965 + 0.035 * Math.sin(t * 21.3) * Math.sin(t * 7.1);
        if (flicker < 0.99) {
            ctx.fillStyle = 'rgba(0,10,4,' + ((1 - flicker) * 0.5).toFixed(3) + ')';
            ctx.fillRect(0, 0, w, h);
        }

        /* Тонкая рамка экрана */
        ctx.strokeStyle = 'rgba(90,220,130,0.06)';
        ctx.lineWidth = 1;
        ctx.strokeRect(s.padX * 0.45, s.padY * 0.45, w - s.padX * 0.9, h - s.padY * 0.9);

        /* Панель статуса справа: заполняет пустоту и добавляет «пульт» */
        this.drawStatusPanel(s, t, 0);

        SS.vignette(ctx, w, h, 0.72);
    },

    /** Панель статуса в правой трети: живые графики и счётчики. */
    drawStatusPanel(s, t) {
        const { ctx, w, h } = s;
        const panelW = Math.min(w * 0.26, 320);
        const px = w - panelW - s.padX * 0.8;
        const py = s.padY;
        const ph = h - s.padY * 2;

        ctx.save();
        ctx.font = '400 ' + Math.max(9, Math.round(s.fontSize * 0.72)) + 'px "Cascadia Mono", "Consolas", monospace';
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';

        const label = (text, y, color) => {
            ctx.fillStyle = color || 'rgba(95,215,135,0.62)';
            ctx.fillText(text, px, y);
        };
        const value = (text, y, color) => {
            ctx.fillStyle = color || 'rgba(170,255,195,0.92)';
            ctx.fillText(text, px + panelW - ctx.measureText(text).width, y);
        };

        // Заголовок панели
        let y = py;
        label('─ СИСТЕМА ─────────────', y);
        y += s.lineH * 0.9;

        // Метрики с псевдослучайным дрейфом
        const fps = 57 + Math.round(Math.sin(t * 0.7) * 2);
        const ms = (1000 / fps).toFixed(2);
        const mem = 180 + Math.round(Math.sin(t * 0.21) * 40 + Math.sin(t * 1.3) * 8);
        const temp = 42 + Math.round(Math.sin(t * 0.11) * 4);

        const rows = [
            ['fps', String(fps)],
            ['кадр', ms + ' ms'],
            ['память', mem + ' MB'],
            ['темп', temp + '°C']
        ];
        for (let i = 0; i < rows.length; i++) {
            label(rows[i][0], y);
            value(rows[i][1], y);
            y += s.lineH * 0.82;
        }

        y += s.lineH * 0.6;
        label('─ НАГРУЗКА ────────────', y);
        y += s.lineH * 0.9;

        // Гистограмма нагрузки: 24 столбца, бегущая волна
        const bars = 22;
        const barW = panelW / bars - 1.5;
        const barMaxH = s.lineH * 3.4;
        for (let i = 0; i < bars; i++) {
            const v = 0.35 + 0.45 * Math.abs(Math.sin(t * 0.9 + i * 0.42)) +
                0.15 * Math.sin(t * 2.3 + i * 1.7);
            const bh = Math.max(1, v * barMaxH);
            const bx = px + i * (barW + 1.5);
            const by = y + barMaxH - bh;
            // Градиент по высоте: снизу тусклее
            ctx.fillStyle = 'rgba(80,220,120,' + (0.22 + v * 0.5).toFixed(3) + ')';
            ctx.fillRect(bx, by, barW, bh);
        }
        y += barMaxH + s.lineH * 0.7;

        // Строка состояния: время и аптайм
        const now = new Date();
        const pad = (n) => (n < 10 ? '0' + n : '' + n);
        label('чат', y);
        value(pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()), y);
        y += s.lineH * 0.82;
        label('аптайм', y);
        const upSec = Math.floor(t);
        const upH = Math.floor(upSec / 3600);
        const upM = Math.floor((upSec % 3600) / 60);
        const upS = upSec % 60;
        value(upH + ':' + pad(upM) + ':' + pad(upS), y);
        y += s.lineH * 0.82;

        y += s.lineH * 0.6;
        label('─ КАНАЛЫ ──────────────', y);
        y += s.lineH * 0.9;

        // Список каналов с индикаторами
        const chans = ['рендер', 'синхрон', 'кэш', 'шрифты'];
        for (let i = 0; i < chans.length; i++) {
            const live = Math.sin(t * 0.6 + i * 2.1) > -0.6;
            ctx.fillStyle = live ? 'rgba(150,255,180,0.95)' : 'rgba(110,150,110,0.55)';
            ctx.beginPath();
            ctx.arc(px + 2, y + s.fontSize * 0.36, 2.2, 0, SS.TAU);
            ctx.fill();
            ctx.fillStyle = 'rgba(95,215,135,0.65)';
            ctx.fillText(chans[i], px + 12, y);
            // Сдвигаем текст, чтобы кружок не лежал на букве
            ctx.save();
            ctx.fillStyle = live ? 'rgba(150,255,180,0.9)' : 'rgba(110,150,110,0.55)';
            ctx.fillText(live ? 'активен' : 'ожидание',
                px + panelW - ctx.measureText(live ? 'активен' : 'ожидание').width, y);
            ctx.restore();
            y += s.lineH * 0.8;        }

        ctx.restore();
    },

    /** Цвет по типу строки: обычный, яркий, дим, успех, ошибка. */
    toneColor(tone, text) {
        switch (tone) {
            case 'dim':
                return { main: 'rgba(70,190,105,0.45)', glow: 'rgba(40,140,70,0.12)' };
            case 'bright':
                return { main: 'rgba(190,255,205,0.95)', glow: 'rgba(90,230,130,0.25)' };
            case 'ok':
                return { main: 'rgba(120,235,150,0.85)', glow: 'rgba(60,190,100,0.20)' };
            case 'warn':
                return { main: 'rgba(235,225,120,0.9)', glow: 'rgba(190,170,60,0.18)' };
            case 'err':
                return { main: 'rgba(255,140,130,0.9)', glow: 'rgba(190,70,60,0.20)' };
            case 'active':
                return { main: 'rgba(150,255,175,0.95)', glow: 'rgba(70,210,110,0.24)' };
            default:
                return { main: 'rgba(105,215,135,0.78)', glow: 'rgba(50,160,85,0.16)' };
        }
    },

    updateTyping(s, dt) {
        /* Курсор */
        s.cursorTimer -= dt;
        if (s.cursorTimer <= 0) {
            s.cursorTimer = 0.5;
            s.cursorOn = !s.cursorOn;
        }

        /* Плавное докручивание прокрутки */
        s.scrollOffset += (0 - s.scrollOffset) * Math.min(1, dt * 10);

        /* Очередь: если пуста — генерируем новой порции */
        if (!s.pending || s.pending.length === 0) {
            this.generate(s);
        }

        /* Печать посимвольно */
        s.typeDelay -= dt;
        if (s.typeDelay > 0) return;

        const next = s.pending[0];
        if (s.current.length < next.text.length) {
            // Печатаем пачками: терминал должен заполняться в темпе, а не
            // по букве в секунду, иначе экран полминуты остаётся пустым
            const burst = 1 + Math.floor(s.random() * 4);
            s.current = next.text.slice(0, s.current.length + burst);
            s.typeDelay = 0.004 + s.random() * 0.012;
            return;
        }

        /* Строка напечатана — в список */
        s.lines.push({ text: next.text, tone: next.tone || 'normal' });
        s.current = '';
        s.pending.shift();
        s.typeDelay = 0.045 + s.random() * 0.09;

        /* Переполнение — прокрутка */
        if (s.lines.length > s.rows + 2) {
            s.lines.shift();
            s.scrollOffset = 1;
        }

        s.step++;
    },

    /** Генерирует следующую порцию «активности» терминала. */
    generate(s) {
        const r = s.random;
        const pick = (arr) => arr[Math.floor(r() * arr.length)];
        const hex = () => {
            let h = '';
            for (let i = 0; i < 4; i++) {
                let v = Math.floor(r() * 65536).toString(16).toUpperCase();
                while (v.length < 4) v = '0' + v;
                h += v;
            }
            return h;
        };
        const addr = () => '0x' + Math.floor(r() * 0xFFFFFF).toString(16).toUpperCase().padStart(6, '0');

        const kind = Math.floor(r() * 10);

        if (kind === 0) {
            // Команда и её вывод
            const cmds = ['status', 'sync --all', 'render --verbose', 'cache show', 'net check',
                'metrics dump', 'session info', 'config print', 'queue list'];
            this.queue(s, [
                { text: 'sd@dreams:~$ ' + pick(cmds), tone: 'bright' },
                { text: '  ' + pick(['готово', 'ok: 0 ошибок', 'синхронизировано', 'кэш чист']), tone: 'ok' }
            ]);
        } else if (kind === 1) {
            // Дамп памяти
            const rows = 2 + Math.floor(r() * 4);
            const arr = [{ text: 'sd@dreams:~$ mem dump ' + addr(), tone: 'bright' }];
            for (let i = 0; i < rows; i++) {
                arr.push({ text: '  ' + addr() + '  ' + hex(), tone: 'dim' });
            }
            this.queue(s, arr);
        } else if (kind === 2) {
            // Прогресс
            const pct = Math.floor(r() * 100);
            const barLen = 28;
            const filled = Math.round((barLen * pct) / 100);
            let bar = '';
            for (let i = 0; i < barLen; i++) bar += i < filled ? '#' : '.';
            this.queue(s, [
                { text: 'sd@dreams:~$ build --release', tone: 'bright' },
                { text: '  [' + bar + '] ' + pct + '%', tone: pct === 100 ? 'ok' : 'normal' }
            ]);
        } else if (kind === 3) {
            // Метрики
            this.queue(s, [
                { text: 'sd@dreams:~$ metrics', tone: 'bright' },
                { text: '  fps        ' + (55 + Math.floor(r() * 5)), tone: 'normal' },
                { text: '  frame      ' + (6 + r() * 6).toFixed(2) + ' ms', tone: 'normal' },
                { text: '  memory     ' + (120 + Math.floor(r() * 300)) + ' MB', tone: 'normal' },
                { text: '  uptime     ' + Math.floor(r() * 900) + ' s', tone: 'dim' }
            ]);
        } else if (kind === 4) {
            // Предупреждение
            this.queue(s, [
                { text: 'warn: ' + pick([
                    'медленный кадр 34 ms, снижаю качество',
                    'кэш шрифтов устарел, пересборка',
                    'буфер глубины переполнен',
                    'слишком много слоёв, оптимизация'
                ]), tone: 'warn' }
            ]);
        } else if (kind === 5) {
            // Ошибка (изредка) и восстановление
            this.queue(s, [
                { text: 'err: ' + pick([
                    'таймаут связи с рендерером',
                    'не найдена текстура #' + Math.floor(r() * 999),
                    'сбой кадра, пропуск'
                ]), tone: 'err' },
                { text: '  retry: ' + pick(['ok', 'успешно', 'восстановлено']), tone: 'ok' }
            ]);
        } else if (kind === 6) {
            // Пустая строка и короткая заметка
            this.queue(s, [
                { text: '', tone: 'dim' },
                { text: '# ' + pick([
                    'кадр ' + (1000 + Math.floor(r() * 9000)),
                    'слой ' + Math.floor(r() * 12) + ' активен',
                    'палитра загружена',
                    'рендер идёт ровно'
                ]), tone: 'dim' }
            ]);
        } else if (kind === 7) {
            // Псевдо-компиляция — без повторов, каждая строка уникальна
            const stages = ['компиляция шейдера', 'загрузка частиц', 'построение сетки',
                'расчёт градиентов', 'сборка слоёв', 'подготовка палитры'];
            const n = 2 + Math.floor(r() * 3);
            const used = {};
            const arr = [{ text: 'sd@dreams:~$ render --scene ' + pick(['stars', 'aurora', 'matrix', 'lava']), tone: 'bright' }];
            for (let i = 0; i < n; i++) {
                let stage = pick(stages);
                let guard = 0;
                while (used[stage] && guard++ < 10) stage = pick(stages);
                used[stage] = 1;
                arr.push({ text: '  ' + stage + ' ...... ok', tone: 'ok' });
            }
            arr.push({ text: '  готово за ' + (12 + Math.floor(r() * 90)) + ' ms', tone: 'normal' });
            this.queue(s, arr);
        } else if (kind === 8) {
            // Дамп сетевого статуса
            this.queue(s, [
                { text: 'sd@dreams:~$ net status', tone: 'bright' },
                { text: '  link        up', tone: 'ok' },
                { text: '  latency     ' + (8 + Math.floor(r() * 40)) + ' ms', tone: 'normal' },
                { text: '  packets     ' + Math.floor(r() * 100000), tone: 'dim' }
            ]);
        } else {
            // Просто строка приглашения
            this.queue(s, [{ text: 'sd@dreams:~$ ' + pick(['ls', 'pwd', 'date', 'whoami', 'echo ok']), tone: 'bright' }]);
        }
    }
});
