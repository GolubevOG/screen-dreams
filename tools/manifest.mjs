/* Сборка data/screensavers.json.
 *
 *   node tools/manifest.mjs
 *
 * Источник правды — папки screensavers/<id>/ и словарь META ниже.
 * Скрипт проверяет, что у каждой папки есть описание, теги и постер,
 * и падает с ошибкой, если чего-то не хватает. Так манифест не разъедется
 * с реальным содержимым каталога.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const ssDir = path.join(root, 'screensavers');
const prevPath = path.join(root, 'data', 'screensavers.json');

/* id → [название, описание, теги] */
const META = {
    /* ---------- Космос ---------- */
    matrix: ['Matrix', "Цифровой дождь: независимые потоки символов, белая голова, зелёный хвост и вспышки глифов", ['matrix', 'green', 'text']],
    starfield: ['Starfield', "Гиперпрыжок сквозь звёздное поле: скорость дышит, цвет по температуре, штрихи и две туманности", ['space', '3d', 'stars']],
    galaxy: ['Galaxy', 'Спиральная галактика с рукавами из тысяч звёзд и пылевыми полосами', ['space', 'galaxy', 'stars', 'gpu']],
    nebula: ['Nebula', 'Туманность из многослойных облаков газа, звёзд и тёмных прожилок', ['space', 'nebula', 'cosmos']],
    asteroid: ['Asteroid', "Полёт сквозь пояс астероидов: камни с кратерами в три плана, пыль навстречу и звёздное поле", ['space', 'asteroid']],
    meteor: ['Meteor', "Метеорный поток над ночным лесом: Млечный Путь, слои звёзд и метеоры, вспыхивающие в середине пути", ['space', 'meteor', 'night']],
    wormhole: ['Wormhole', "Полёт внутри изогнутого туннеля: кольца на логарифмических глубинах с перспективой f/d летят на камеру", ['space', 'tunnel', '3d', 'cosmos']],
    blackhole: ['Black Hole', 'Чёрная дыра с аккреционным диском и гравитационной линзой', ['space', 'blackhole', 'cosmos', 'gpu']],
    solarsystem: ['Solar System', "Солнце в центре и планеты на наклонённых орбитах: дальние уходят за светило, короны и тени", ['space', 'planet', 'orbit']],
    pulsar: ['Pulsar', 'Нейтронная звезда с двумя конусами излучения и силовыми линиями', ['space', 'pulsar', 'cosmos']],
    eclipse: ['Eclipse', "Полное солнечное затмение: Луна наползает на Солнце, вспыхивает волокнистая корона из лучей", ['space', 'sun', 'cosmos']],
    deepfield: ['Deep Field', "Сверхглубокое поле галактик: сотни спиральных и эллиптических, параллакс в три слоя", ['space', 'galaxy', 'deep']],
    saturn: ['Saturn', 'Сатурн крупным планом: полосы атмосферы, кольца, деление Кассини', ['space', 'planet', 'saturn']],
    andromeda: ['Andromeda', "Пролёт камеры по дуге вокруг наклонённой спиральной галактики: рукава из 3D-звёзд и параллакс", ['space', 'galaxy', '3d']],

    /* ---------- Природа ---------- */
    stars: ['Stars', "Глубокое звёздное небо: четыре слоя звёзд с дифракционными лучиками, Млечный Путь и редкие метеоры", ['stars', 'space', 'night']],
    snow: ['Snow', "Снегопад над заснеженной долиной в лунную ночь: две гряды холмов, ельник и снежинки в 3D", ['snow', 'winter', 'calm']],
    rain: ['Rain', "Ночной город за стеклом, залитым дождём: капли ползут по стеклу, струи летят в воздухе, кварталы и фонари", ['rain', 'water', 'weather']],
    fire: ['Fire', "Костёр в ночном лесу: живое пламя из слоёв, угли, искры и тёплый отсвет на стволах", ['fire', 'warm', 'nature']],
    lava: ['Lava', 'Лавовая лампа с метаболами, пузырьками и отсветом на полу', ['lava', 'warm', 'fluid', 'gpu']],
    ocean: ['Ocean', "Ночной океан на WebGPU: суперпозиция волн, интерференция гребней и лунная дорожка аддитивным светом", ['ocean', 'water', 'night', 'gpu']],
    aurora: ['Aurora', "Северное сияние завесами над замёрзшим озером: лучи, две гряды гор со снегом и отражение в воде", ['aurora', 'night', 'sky']],
    lightning: ['Lightning', "Гроза над полем: тучи ползут и подсвечиваются изнутри, ветвистые молнии и стена дождя", ['lightning', 'storm', 'weather']],
    waves: ['Waves', "Океан на закате с самой воды: волны слоями-силуэтами из трёх синусоид, светлый гребень и тёмная ближняя", ['waves', 'water', 'abstract']],
    fireflies: ['Fireflies', "Светлячки над лесной поляной в июльскую ночь: плавные траектории, вспышки и мерцание", ['fireflies', 'night', 'nature']],
    butterfly: ['Butterfly', "Бабочки в ночном саду: тёплое световое пятно, соцветия с ореолами и крылья с прожилками", ['butterfly', 'nature', 'insects']],
    forest: ['Forest', "Ночной лес в три плана, луна за стволами: дальний план съеден дымкой, ближний почти чёрный", ['forest', 'nature', 'tree']],
    waterfall: ['Waterfall', "Водопад в каменном ущелье: световой столб, масса воды с blur, бассейн с кругами и ближние скалы", ['waterfall', 'water', 'nature']],
    sakura: ['Sakura', "Ветка сакуры и лепестки в вечернем свете: ветка — источник лепестков и опора композиции", ['sakura', 'nature', 'spring']],
    volcano: ['Volcano', "Извержение вулкана ночью: зарево, жерло, лавовые бомбы, столб подсвеченного пепла и потоки лавы", ['volcano', 'fire', 'nature']],
    jellyfish: ['Jellyfish', "Медузы в толще воды: столбы света, полупрозрачные купола, щупальца и биолюминесцентный планктон", ['jellyfish', 'water', 'nature']],
    aquarium: ['Aquarium', "Подводный сад: песчаное дно, кораллы, водоросли-ленты и стайки рыб в бирюзовой толще воды", ['aquarium', 'water', 'fish']],
    tornado: ['Tornado', "Смерч над равниной: светлое грозовое небо и почти чёрная воронка из пыли и обломков", ['tornado', 'storm', 'weather']],
    bamboo: ['Bamboo', "Бамбуковая роща в тумане: стволы с узлами качаются на ветру, сверху пробиваются солнечные пятна", ['bamboo', 'nature', 'zen']],
    koi: ['Koi', "Пруд с карпами кои, вид сверху: круговые волны, блики солнца, кувшинки и круги от рыб", ['koi', 'water', 'zen']],
    autumn: ['Autumn', "Осенний лес на опушке: стволы в несколько планов, низкое солнце в тумане и падающие листья", ['autumn', 'nature', 'leaves']],
    desert: ['Desert', "Дюны на закате: гребни в контровом свете, тени склонов, песчаная дымка и позёмка по хребтам", ['desert', 'nature', 'sand']],
    boids: ['Boids', "Стая скворцов над закатным полем: мурмурация на трёх правилах Рейнольдса в вечернем небе", ['boids', 'birds', 'nature']],
    thunder: ['Thunder', "Гроза над долиной: клубящиеся тучи, свет заката у горизонта, холмы, вода и отражения вспышек", ['thunder', 'storm', 'city']],

    /* ---------- Абстракция ---------- */
    particles: ['Particles', "Созвездие в туманности: редкие звёзды, линии между ближними и реакция на курсор", ['particles', 'interactive', 'mouse']],
    gradient: ['Gradient', "Живой цветовой туман: крупные светящиеся сферы аддитивно сливаются, поверх тонкое зерно", ['gradient', 'abstract', 'color']],
    plasma: ['Plasma', "Плазменное поле из суммы синусов: слоистый свет медленно перетекает приглушённой палитрой", ['plasma', 'abstract', 'color']],
    confetti: ['Confetti', "Праздничный зал с конфетти: два прожектора, пластинки в два яруса, серпантин и блеск на гранях", ['confetti', 'abstract', 'party']],
    pulse: ['Pulse', "Пульс по решётке узлов: волны от источников поднимают свечение и линии связи, короткое сердцебиение", ['pulse', 'abstract', 'glow']],
    dna: ['DNA', "Двойная спираль ДНК: стойки с бликами по глубине, цветные пары оснований и ядро свечения на каждой", ['dna', 'abstract', 'science']],
    bubbles: ['Bubbles', "Мыльные пузыри в толще воды: радужная плёнка, двойные блики, лучи света и искры всплывают", ['bubbles', 'abstract', 'water']],
    circle: ['Circle', "Живая мандала из вращающихся слоёв: полярная симметрия и мотивы, перестраивающиеся на ходу", ['circle', 'abstract', 'mandala']],
    ripple: ['Ripple', "Круги на воде от капель: поле высот по волновому уравнению, отражения от краёв и интерференция", ['ripple', 'water', 'abstract']],
    spiral: ['Spiral', "Спиральная галактика из светящейся пыли: четыре логарифмических рукава, ядро и тёмная пыль между ними", ['spiral', 'abstract', 'math']],
    crystal: ['Crystal', "Кристаллы в темноте, освещённые изнутри: настоящие грани с нормалями, дисперсия и светящееся ядро", ['crystal', 'abstract', 'glass']],
    geometric: ['Geometric', "Изометрический мир неоновых фигур: решётка пульсирует, фигуры крутятся и переливаются цветом", ['geometric', 'abstract', 'neon']],
    neon: ['Neon', "Киберпанк-вывеска в ночном переулке: трубки из отрезков, умирающая буква и отражение в луже", ['neon', 'abstract', 'cyberpunk']],
    flowfield: ['Flow Field', "Частицы летят по полю потока из фрактального шума: завихрения, вихри и настоящие течения", ['flowfield', 'abstract', 'generative']],
    mystify: ['Mystify', "Классические ломаные линии: вершины движутся каждая по своей траектории и оставляют затухающий след", ['mystify', 'retro', 'abstract']],
    pipes: ['Pipes', "Полёт внутри изогнутого тоннеля: кольца на логарифмических глубинах уезжают вбок и появляются впереди", ['pipes', 'retro', 'abstract']],
    donut: ['Donut', "Вращающийся неоновый тор из точек в тёмной лаборатории: ореол и отражение на глянцевом полу", ['donut', 'abstract', '3d']],
    fractaltree: ['Fractal Tree', "Дерево, растущее по одному правилу: ветвь делится на две короче и повёрнутые, рекурсия до кроны", ['fractaltree', 'fractal', 'tree']],
    mandelbrot: ['Mandelbrot', "Бесконечное погружение во фрактал Мандельброта: построчная сетка с бюджетом итераций и аффинной камерой", ['mandelbrot', 'fractal', 'math']],
    julia: ['Julia', "Фрактал Жюлиа, где параметр c плавно перетекает между красивыми точками: облако, спирали, дендрит", ['julia', 'fractal', 'math']],
    moire: ['Moiré', "Муар из трёх радиальных решёток, наложенных со сдвигом и поворотом: крупные интерференционные полосы", ['moire', 'abstract', 'math']],
    voronoi: ['Voronoi', "Диаграмма Вороного на WebGPU: compute ищет две ближайшие из 78 точек, fragment рисует кромки и перелив", ['voronoi', 'abstract', 'math', 'gpu']],
    kaleidoscope: ['Kaleidoscope', "Настоящий калейдоскоп: один клин с плавающими осколками копируется 24 раза с зеркальными парами", ['kaleidoscope', 'abstract', 'color']],
    metaballs: ['Metaballs', "Ртутные капли в скалярном поле: сливаются и расходятся, три зоны цвета и блик по градиенту", ['metaballs', 'abstract', 'fluid']],
    truchet: ['Truchet', "Бесконечный лабиринт из дуг: плитка Трюше с двумя дугами и двумя поворотами, линии стыкуются", ['truchet', 'abstract', 'math']],
    harmonograph: ['Harmonograph', "Рисунок затухающих маятников: сумма синусоид с биением — фигура раскрывается, крутится и умирает", ['harmonograph', 'abstract', 'math']],
    magnetic: ['Magnetic Field', "Силовые линии между двумя диполями: трассировка поля по закону обратных квадратов, частицы бегут", ['magnetic', 'abstract', 'science']],
    fractalterrain: ['Fractal Terrain', "Горы, уходящие в туман: хребты из фрактального шума — массивы, отроги и мелкие скалы", ['fractalterrain', 'fractal', 'landscape']],

    /* ---------- Часы ---------- */
    clock: ['Clock', "Цифровые часы с радужным свечением: ореол, циферблат с 60 делениями, стрелки и искры по кругу", ['clock', 'time']],
    flipclock: ['Flip Clock', "Механическое табло с перекидывающимися карточками: переворот половин, двоеточия и свет на полу", ['clock', 'flip', 'time']],
    moonclock: ['Moon Clock', "Часы с реальной фазой Луны: возраст цикла по юлианской дате и терминатор-эллипс на ночном небе", ['clock', 'moon', 'time']],
    pixelclock: ['Pixel Clock', "Пиксельные часы на светодиодной матрице: шрифт 3×5, скруглённые «светодиоды» и оттенок по спектру", ['clock', 'pixel', 'time']],
    gravityclock: ['Gravity Clock', "Цифры из частиц под гравитацией: изменившийся разряд осыпается, отскакивает и собирается заново", ['clock', 'gravity', 'time']],
    orbitclock: ['Orbit Clock', "Солнечная система как часы: каждая планета на орбите отвечает за свой разряд времени", ['clock', 'orbit', 'time']],
    starclock: ['Star Clock', "Время, написанное созвездиями: узлы-светила, тонкие линии и россыпь случайных звёзд вокруг", ['clock', 'star', 'time']],
    analogclock: ['Analog Clock', "Аналоговый циферблат крупным планом: золотой безель, светящиеся стрелки, пыль в тёплом свете", ['clock', 'analog', 'time']],
    binaryclock: ['Binary Clock', "Двоичные часы BCD из шести колонок точек 8-4-2-1: плывущие облака света, пылинки и цифры мелко", ['clock', 'binary', 'time']],
    wordclock: ['Word Clock', "Часы словами по-русски на «доске поиска слов»: всё поле из букв, актуальная фраза подсвечена", ['clock', 'word', 'time']],
    hourglass: ['Hourglass', "Песочные часы: нижний конус растёт, верхний пустеет, струйка в горле, стекло с бликами и дерево", ['clock', 'hourglass', 'time']],
    sunriseclock: ['Sunrise Clock', "Небо по реальному времени суток: палитры от ночи до заката, солнце и луна по дуге, облака", ['clock', 'sun', 'time']],
    minimalclock: ['Minimal Clock', "Минималистичные часы: огромное тонкое время, дата под ним, дуга-прогресс секунд по краю экрана", ['clock', 'minimal', 'time']],

    /* ---------- Интерактив ---------- */
    maze: ['Maze', "Лабиринт, который проходят на глазах: рекурсивный откат строит идеальный лабиринт и искатель бежит", ['maze', 'interactive', 'game']],
    disco: ['Disco', "Танцпол под зеркальным шаром: прожекторы, веер лучей, плитки с отражениями и ритмичные вспышки", ['disco', 'interactive', 'party']],
    firework: ['Firework', "Залпы над ночным городом у воды: силуэт с окнами, дым, отражение вспышек полосами на ряби", ['firework', 'interactive', 'party']],
    pendulum: ['Pendulum Wave', "Волновая машина из 24 маятников: чуть разные периоды дают волну, змейку, хаос и новый синхрон", ['pendulum', 'physics', 'interactive']],
    sand: ['Falling Sand', "Песочные часы с настоящей физикой песчинок: осыпающиеся склоны, угол откоса и ровная горка", ['sand', 'physics', 'interactive']],
    pong: ['Pong', "Матч двух ИИ на люминофорном мониторе: ракетки с ограничением скорости и намеренной ошибкой прицела", ['pong', 'game', 'interactive']],
    dvd: ['DVD', "Логотип DVD скачет по экрану домашнего кинозала: отскоки от краёв, смена цвета, луч проектора", ['dvd', 'interactive', 'retro']],
    breakout: ['Breakout', "Аркейдный брейкаут с автоигрой: цветные кирпичи, осколки, след мяча и счёт на тёмной арене", ['breakout', 'game', 'interactive']],
    snake: ['Snake', "Змейка играет сама: яблоко с ореолом, сегменты с градиентом по длине, искры при съедании", ['snake', 'game', 'interactive']],
    tetris: ['Tetris', "Тетрис складывает себя сам: стакан с сеткой, призрак фигуры, вспышка и искры при сборе линии", ['tetris', 'game', 'interactive']],
    gravitywells: ['Gravity Wells', "Частицы в поле тяготения массивных тел: ореолы-линзы, следы на offscreen, вспышки при рождении", ['gravitywells', 'physics', 'interactive']],
    piano: ['Piano', "Пианино-ролл, играющий сам: ноты падают на клавиши, линия удара, волны над нажатой клавишей", ['piano', 'music', 'interactive']],
    paintsplat: ['Paint Splat', "Краска растекается по бумаге: кляксы с шумовым контуром, брызги по краю и наложение multiply", ['paintsplat', 'paint', 'interactive']],

    /* ---------- Ретро ---------- */
    life: ['Game of Life', "Клеточный автомат Конвея как поселение: глайдеры, осцилляторы и пушки на клеточном поле", ['life', 'cellular', 'retro']],
    retro: ['Retro', "8-bit закатный пейзаж на старом мониторе: буфер 360×200 без сглаживания и CRT-маска с люминофором", ['retro', '8bit', 'arcade']],
    starwars: ['Star Wars Crawl', "Жёлтый текст уползает по наклонной плоскости к звёздам: полосы с масштабом, параллакс и звёздное поле", ['starwars', 'text', 'retro']],
    toasters: ['Flying Toasters', "Тостеры с крыльями летят по диагонали, как в After Dark: хром, ломти, перья и три яруса глубины", ['toasters', 'retro', 'nostalgia']],
    flyingwindows: ['Flying Windows', "Логотипы Windows летят из глубины на камеру: флаг из четырёх квадратов, следы и звёздная пыль", ['windows', 'retro', '3d']],
    pacman: ['Pac-Man', "Пакман бегает по лабиринту за призраком: генерация обходом в глубину и петли, как в аркаде", ['pacman', 'arcade', 'retro']],
    wireframe: ['Wireframe', "Каркасный ландшафт в духе ретро-CGI: сетка по u,z с горами и рябью едет на камеру по перспективе", ['wireframe', 'retro', 'neon']],
    terminal: ['Terminal', "Старый терминал печатает сам себя: зелёный люминофор, скан-линии, посимвольный набор и прокрутка", ['terminal', 'retro', 'text']],
    chladni: ['Chladni', "Фигуры Хладни: песчинки собираются в узор на вибрирующей металлической пластине", ['chladni', 'sound', 'math']],
    ferrofluid: ['Ferrofluid', 'Магнитная жидкость, шипы которой растут вдоль силовых линий', ['ferrofluid', 'magnet', 'fluid']],
    lissajous: ['Lissajous', 'Светящаяся кривая Лиссажу, которую рисует луч осциллографа', ['lissajous', 'scope', 'neon']],
    temari: ['Temari', "Японский шар-темари: дуги нитей по меридианам, обводка полюсов, блик и контровой свет", ['temari', 'culture', 'thread']],
    hexisle: ['Hex Isle', 'Остров из светящихся сот, уходящий к горизонту ночной воды', ['hexisle', 'islands', 'night']],
    fluidink: ['Fluid Ink', 'Чернила, капающие в воду и растекающиеся клубами завихрений', ['ink', 'water', 'fluid']],
    marble: ['Marble', 'Мраморная слюда с прожилками цветного стекла и золотой пылью', ['marble', 'stone', 'texture']],
    lightningsphere: ['Lightning Sphere', 'Шаровая молния с плазменной рябью и дугами в ночной комнате', ['plasma', 'energy', 'glow']],
    wingbeat: ['Wingbeat', 'Крылья бабочки крупным планом, медленно раскрывающиеся на бархате', ['butterfly', 'wings', 'macro']],
    sobel: ['Sobel', 'Контурный пейзаж: линии гор и облаков без единой сплошной заливки', ['sobel', 'edge', 'landscape']],
    stainedglass: ["Stained Glass", "Витраж со светом, гуляющим по разноцветным кускам стекла", ["stainedglass","light","mosaic"]],
    glacier: ["Glacier", "Ледниковая трещина крупным планом: голубой лёд с сетью разломов", ["ice","glacier","cold"]],
    kintsugi: ["Kintsugi", "Керамическая чаша, трещины которой склеены светящимся золотом", ["kintsugi","ceramics","gold"]],
    toucan: ["Toucan", "Клюв тукана крупным планом среди сумрачной зелени джунглей", ["toucan","birds","tropic"]],
    sandstorm: ["Sand Storm", "Песчаная буря на плато: дюны слоями, струи песка над гребнями", ["sand","desert","storm"]],
    obsidian: ["Obsidian", "Обсидиановые осколки в темноте: крутые грани с радужной иризацией, крошка в воздухе и блеск кромок", ["obsidian","glass","prism"]],
    umbra: ["Umbra", "Тень ветки с листвой качается на освещённой вечерней стене: листья пучками, их тени с ореолом и пыль", ["shadows","leaves","light"]],
    tidepool: ["Tide Pool", "Приливная лужа среди мокрых камней: видно дно, плёнка воды с небом, кольцевая рябь и блики", ["water","pool","rock"]],
    nebulacocoon: ["Nebula Cocoon", "Кокон звёздной пыли, внутри которого загорается протозвезда", ["nebula","star","dust"]],
    papercut: ["Paper Cut", "Многослойный бумажный пейзаж, как в cut-paper: луна, планы светлее к горизонту, домики и тени слоёв", ["paper","layers","landscape"]],
    sundial: ["Sundial", "Солнечные часы на камне: гномон отбрасывает тень по реальному времени, часовая шкала по кругу", ["sundial","shadow","stone"]],
    bamboorain: ["Bamboo Rain", "Бамбуковая роща под моросящим дождём, лужа с кругами от капель", ["bamboo","rain","forest"]],
    gardenlanterns: ["Garden Lanterns", "Ночной сад с бумажными фонариками на гирлянде и светлячками", ["lantern","night","garden"]],
    clockworkheart: ["Clockwork Heart", "Сердце из латунных шестерёнок с настоящими стрелками часов", ["gears","heart","brass"]],
    vhssnow: ["VHS Snow", "Экран видеомагнитофона со снегом, полосой трекинга и REC", ["vhs","snow","analog"]],
    bioluminescence: ["Bioluminescence", "Ночная река со светящимся планктоном: завитки по течению, вспышки волн и огни дальнего берега", ["plankton","river","glow"]],
    "auroraveil": ["Aurora Veil", "Полярное сияние тремя ярусами волн над заснеженным берегом: отражение на льду и снег в воздухе", ["aurora","night","snow"]],
    "coralbloom": ["Coral Bloom", "Коралловый риф крупным планом: ветвистые кораллы с полипами, мягкие кораллы, рыбки и лучи света", ["coral","reef","water"]],
    "cathedrallight": ["Cathedral Light", "Цветные лучи из витражного окна в полумраке собора: розетка, колонны и пылинки в свете", ["stainedglass","light","cathedral"]],
    "neonalley": ["Neon Alley", "Мокрый ночной переулок: неон, вывески и отражения в лужах", ["neon","city","rain"]],
    "pixelgarden": ["Pixel Garden", "Пиксельный сад на GPU: земля, трава, деревья, цветы и бабочки растут клетка за клеткой в шейдере", ["pixel","garden","retro","gpu"]],
    "tidelines": ["Tide Lines", "Следы волн на мокром песке после отлива: бороздки прилива, лужицы, камни и одна живая волна", ["tide","sand","water"]],
    "clockworksun": ["Clockwork Sun", "Механическое солнце из вращающихся колец с настоящими часами", ["sun","gears","clock"]],
    "origamibirds": ["Origami Birds", "Стая бумажных журавликов над вечерней равниной: тёплое небо, бумажные облака и три плана птиц", ["origami","birds","paper"]],
    "inkwash": ["Ink Wash", "Тушь в воде: кляксы растекаются разводами, падает капля", ["ink","water","drop"]],
    "glassrain": ["Glass Rain", "Капли дождя на стекле, за которым размытые огни города: дорожки от капель и морозные прожилки", ["rain","glass","night"]],
    "liquidchrome": ["Liquid Chrome", "Жидкий металл, свитый в тор, с бликами и стекающими каплями", ["metal","chrome","liquid"]],
    "emberfield": ["Ember Field", "Угольное поле с раскалёнными трещинами и летящими искрами", ["embers","fire","dark"]],
    "bambooclock": ["Bamboo Clock", "Часы из бамбука: циферблат-срез, маятник в такт секундам", ["bamboo","clock","nature"]],
    "tidalclock": ["Tidal Clock", "Приливные часы: колба с водой и луна, показывающие уровень прилива", ["tide","water","moon"]],
    "glassharmonica": ["Glass Harmonica", "Хрустальные бокалы с водой, над кромкой расходятся кольца звука", ["glass","sound","water"]],
    "mosswall": ["Moss Wall", "Старая каменная стена с мхом и лишайником: кладка, подушки мха, травинки из швов, капли влаги", ["moss","stone","wall"]],
    "featherfall": ["Feather Fall", "Одно большое перо медленно падает в темноте, поворачиваясь на воздушных потоках: бородки и пух", ["feather","fall","motion"]],
    "kilnglaze": ["Kiln Glaze", "Керамическая тарелка после обжига: глазурь потекла цветными узорами, кракле и блик лампы", ["ceramic","glaze","craft"]],
    "vinylspin": ["Vinyl Spin", "Пластинка на проигрывателе: диск, тонарм, пылинки в свете", ["vinyl","music","turntable"]],
    "sliderule": ["Slide Rule", "Логарифмическая линейка с ползунком, отсчитывающим сутки", ["sliderule","analog","math"]],
    "loom": ["Loom", "Ткацкий станок: основа, бегающий челнок, растущее полотно", ["weaving","thread","craft"]],
    "abacus": ["Abacus", "Деревянные счёты-часы: косточки на стержнях показывают минуты с полуночи, внизу — счётчик", ["abacus","wood","numbers"]],
    "marblerun": ["Marble Run", "Стеклянный шарик катится по желобам башни: каждый разворот открывает новый ярус, след и тень", ["marble","glass","motion"]],
    "origamicraneclock": ["Origami Crane Clock", "Часы из бумаги: циферблат из складок, стрелки и гирлянда", ["origami","paper","clock"]],
    "hackertyper": ["Hackertyper", "Кто-то печатает чужой исходник быстрее, чем это возможно", ["hackertyper","terminal","code","typing"]],
    "netwatch": ["Netwatch", "Панель мониторинга чужого трафика: графики, узлы, пакеты", ["netwatch","network","monitoring","terminal"]],
    "hexdump": ["Hexdump", "Вскрытие чужого файла: строки hex-дампа, адреса, ASCII и служебные блоки поиска ключа", ["hexdump","binary","terminal","debug"]],
    "shellops": ["Shellops", "Чужая сессия ssh: поиск файлов, копирование дампа, подбор ключа, зачистка следов и прогресс-бары", ["shell","ssh","commands","progress"]],
    "portsweep": ["Portsweep", "Радар сканирует города мира: волны, цели, журнал портов", ["ports","scan","worldmap","radar"]],
    "raccoonwalk": ["Raccoonwalk", "Енот идёт по ночному городу после дождя: мокрый асфальт, витрины и провода, камера рядом", ["raccoon","city","walk","night","rain"]],
    "desertride": ["Desertride", "Велосипед едет по пустынной дороге на закате, рядом столбы и кактусы", ["desert","sunset","bike","road","journey"]],
    "coasttrain": ["Coasttrain", "Вид из окна поезда, идущего вдоль моря: скалы, пляж, волны, чайки и закат за стеклом", ["train","sea","sunset","window","journey"]],
    "riverside": ["Riverside", "Лодка идёт вдоль камышей на рассвете: туман над водой, камера на уровне берега едет рядом", ["river","boat","morning","fog","nature"]],
    "nightmarket": ["Nightmarket", "Ночная улица с неоновыми вывесками, тележкой и спящим псом", ["city","neon","night","market","street"]],
    "dinotrail": ["Dinotrail", "Динозаврик бежит по дюнам, камера едет на уровне его пояса и покачивается в такт шагам", ["dinosaur","desert","pixel","endless","parallax"]],
    "defrag": ["Defrag", "Дефрагментация диска: блоки съезжаются в сплошные полосы", ["defrag","disk","retro","nineties","system"]],
    "tenprint": ["10 PRINT", "10 PRINT с Commodore 64: бесконечные диагонали из / и \\, сдвиг полотна и смена палитры с муаром", ["tenprint","c64","retro","generative","diagonal"]],
    "spotlight": ["Spotlight", "Узор, который виден только там, где стоит прожектор: мягкое пятно света, пылинки и виньетка", ["spotlight","light","pattern","dark","reveal"]],
    "cylon": ["Cylon", "Сканирующий глаз: красный огонёк с хвостом ходит по панели", ["cylon","scanner","red","sci-fi","panel"]],
    "camera": ["Camera", "Камера наблюдения смотрит в пустой коридор: таймкод, шум, редкий прохожий", ["camera","cctv","surveillance","corridor","mood"]],
    "attractmode": ["Attract Mode", "Экран аркадного автомата: логотип, рекорды, демо-геймплей", ["attractmode","arcade","coin","demo","retro"]],
    "flipscreen": ["Flipscreen", "Пейзаж срывается и уезжает вверх, открывая перевёрнутую копию", ["flip","landscape","spring","inversion","mood"]],
    "beachball": ["Beachball", "Разноцветный мяч катается по кадру и оставляет цветные следы", ["beachball","spinner","bounce","color","retro"]],
    "colorclock": ["Color Clock", "Экран залит цветом, который соответствует текущему времени суток", ["colorclock","color","time","minimal","ambient"]],
    "multiclock": ["MultiClock", "Двадцать четыре циферблата в сетке, стрелки которых танцуют волной", ["multiclock","grid","analog","wave","pattern"]],
    "levelbars": ["Levelbars", "Панель состояния системы: полосы, проценты и журнал событий", ["levelbars","system","monitoring","bars","terminal"]],
    "truisms": ["Truisms", "LED-табло из точечной матрицы, по которому ползут короткие фразы", ["truisms","led","matrix","text","words"]],
    "quasicrystal": ["Quasicrystal", "Плитка Пенроуза: ромбы двух типов из замещения деления, подсветка пятилучевых звёзд и поворот", ["quasicrystal","penrose","tiling","fivefold","pattern"]],
    "pointillize": ["Pointillize", "Точки оседают на холст по карте плотности: складывается пейзаж, держится, растворяется и новый сюжет", ["pointillize","dots","painting","process","landscape"]],
    "hudclock": ["HUD Clock", "Время как панель несуществующего устройства: шкалы, предупреждения, статус", ["hudclock","interface","scifi","gauges","panel"]],
    "epochclock": ["Epoch Clock", "Перекидные цифры показывают секунды с 1 января 1970 года: тёмная панель и отражение на столе", ["epochclock","unix","flip","timestamp","retro"]],
    "fractalclock": ["Fractal Clock", "От стрелок часов растут фрактальные ветви: рекурсия, светящиеся почки и секундное кольцо", ["fractalclock","recursion","branches","clock","generative"]],
    "mowingman": ["Mowing Man", "Газонокосилка едет полосами, за ней остаётся подстриженный газон", ["mowingman","lawn","riding","retro","character"]],
    "fish": ["Fish", "Аквариум, в стекле которого отражается ночной город: рыбы трёх пород, растения и пузырьки", ["fish","aquarium","glass","city","fishtank"]],
    "vibeagent": ["Vibe Agent", "Панель чужого ИИ-агента: задачи, диффы и растущий контекст", ["vibeagent","agent","code","diff","terminal"]],
    "castaway": ["Castaway", "Человек живёт на острове: рыбалка, плот, костёр и сон по часам суток", ["castaway","island","story","daily","character"]],
    "holzer": ["Holzer Light", "LED-табло с фразами, которые мигают и рассыпаются на точки", ["holzer","led","matrix","flicker","words"]],
    "clouds": ["Clouds", "Кучевые облака в три яруса плывут над долиной и грядой гор в косых солнечных лучах", ["clouds","sky","cumulus","valley","ambient"]],
    "yulelog": ["Yule Log", "Камин: поленья горят, пламя из трёх слоёв, искры вверх, отсвет на каменной кладке", ["yulelog","fireplace","fire","embers","winter"]],
    "geyser": ["Geyser", "Гейзер в ночной долине: бассейн кипит, столб пара и брызг взлетает по циклу, подсвеченный склон", ["geyser","steam","valley","night","nature"]],
    "lighthouse": ["Lighthouse", "Маяк на скале: вращающийся луч с объёмным конусом обходит море и оставляет отражение на воде", ["lighthouse","beacon","sea","night","maritime"]],
    "phyllotaxis": ["Phyllotaxis", "Цветок из точек по золотому углу 137,5°: спирали семян, свечение ядра и прорастание по краю", ["phyllotaxis","golden","spiral","seeds","generative"]],
    "comet": ["Comet", "Комета идёт мимо газового гиганта, разворачивая два хвоста", ["comet","planet","ringed","space","tail"]],
    "skilift": ["Skilift", "Подъёмник идёт вверх по склону, кабинки качаются на тросе", ["skilift","snow","mountains","sunset","winter"]],
    "harbor": ["Harbor", "Ночной порт: краны, контейнеры и отражения огней на воде", ["harbor","port","cranes","night","reflections"]],
    "glitch": ["Glitch", "Сломанный видеосигнал: рваные полосы, рассинхронизация каналов, помехи", ["glitch","vhs","signal","rgb","noise"]],
    "hilbert": ["Hilbert", "Кривая Гильберта: непрерывная линия заполняет квадрат, голова с ореолом и сетка деления", ["hilbert","curve","spacefilling","fractal","generative"]],
    "spirograph": ["Spirograph", "Узор из-под зубчатого колеса: гипотрохоиды на тёмной бумаге", ["spirograph","hypotrochoid","curve","ornament","generative"]],
    "waveform": ["Waveform", "Осциллограф: сигнал бежит по экрану, лучи складываются в фигуры", ["waveform","oscilloscope","signal","trace","instrument"]],
    "barcodeclock": ["Barcode Clock", "Время, закодированное штрихкодом: цифры перерисовываются каждую секунду", ["barcodeclock","barcode","scan","time","monochrome"]],
    "juggling": ["Juggling", "Жонглёр в воздухе: мячи летят по дугам и никогда не сталкиваются", ["juggling","balls","parabola","circus","rhythm"]],
    "dominoes": ["Dominoes", "Костяшки падают по длинной змейке и запускают следующую цепь", ["dominoes","chain","falling","spiral","physics"]],
    "gitgraph": ["Gitgraph", "История правок растёт ветками и сливается обратно в main", ["gitgraph","git","branches","merge","history"]],
    "lagrange": ["Lagrange", "Точки Лагранжа: пять островов равновесия в системе двух тел", ["lagrange","orbit","gravity","physics","diagram"]],
    "spacejunk": ["Spacejunk", "На орбите дрейфует мусор: обломки, гайки и панели над Землёй", ["spacejunk","orbit","debris","earth","satellite"]],
    "wordclock24": ["Word Clock 24", "Часы словами по 24-часовому кругу: от НОЛЬ до ДВАДЦАТЬ ТРИ", ["wordclock","clock","words","24h","night"]],
    "wordclockpaper": ["Word Clock Paper", "Часы словами на листе бумаги: тёплые волокна, серо-коричневые буквы и фраза тёмными чернилами", ["wordclock","clock","words","paper","light"]],
    "wordclockneon": ["Word Clock Neon", "Часы словами на неоновой вывеске у ночной кирпичной стены: трубки с ядрами яркости и дрожанием тока", ["wordclock","clock","words","neon","sign"]],
    "wordclockterminal": ["Word Clock Terminal", "Часы словами на зелёном ЭЛТ-терминале: матричные знаки, фосфорное проявление построчно и скан-линии", ["wordclock","clock","words","terminal","crt"]],
    "wordclockblueprint": ["Word Clock Blueprint", "Часы словами на синем чертеже с миллиметровкой и штампом", ["wordclock","clock","words","blueprint","technical"]],
    "nixieclock": ["Nixie Clock", "Газоразрядные лампы ИН-14: оранжевое тление цифр на бронзовых цоколях", ["clock","nixie","retro","orange"]],
    "vfdclock": ["VFD Clock", "Вакуумно-люминесцентный дисплей: бирюзовые сегменты с фосфорным ореолом", ["clock","vfd","display","teal"]],
    "seg7clock": ["Seven-segment Clock", "Красный LED-будильник в тёмной спальне: горящие сегменты и тлеющие розовым погасшие, глянец и сетка", ["clock","led","alarm","red"]],
    "flapclock": ["Flap Clock", "Аэропортовое сплит-флап табло: металлические лепестки переворачиваются", ["clock","flip","airport","mechanical"]],
    "polarclock": ["Polar Clock", "Время кольцами: пять концентрических дуг-прогрессов — секунды, минуты, часы, день недели и месяца", ["clock","polar","rings","minimal"]],
    "analog24": ["Analog 24", "Стрелочные часы на 24 часа: полночь внизу, полдень сверху", ["clock","analog","24hour","daynight"]],
    "orlojclock": ["Orloj", "Средневековые астрономические часы: зодиак, римские цифры, фаза луны", ["clock","astronomy","medieval","gold"]],
    "wolfeggs": ["Wolf & Eggs", "Электроника ИМ-02: волк ловит яйца на ЖК-экране, а сверху идёт время", ["clock","game","lcd","soviet"]],
    "ledmatrixclock": ["LED Matrix", "Светодиодное табло 5×7: горячие точки с линзовым ореолом и шлейфом", ["clock","led","matrix","red"]],
    "cuckooclock": ["Cuckoo Clock", "Часы с кукушкой: резной корпус, маятник, гири, птичка куёт в начале часа", ["clock","cuckoo","wood","mechanical"]],
    "braunclock": ["Braun Clock", "Часы в духе Дитера Рамса: строгая геометрия и один жёлтый акцент", ["clock","braun","minimal","design"]],
    "beatclock": ["Beat Time", "Интернет-время Swatch: 1000 битов в сутках, шкала и дробь", ["clock","swatch","internet","teal"]],
    "cistercianclock": ["Cistercian Clock", "Цистерцианские цифры: средневековые знаки на вертикальной оси, пергамент", ["clock","cistercian","medieval","parchment"]],
    "liquidclock": ["Liquid Clock", "Время из жидкого металла: ртутные сегменты дышат и капают", ["clock","liquid","metal","chrome"]],
    "shadowclock": ["Shadow Clock", "Время из теней: гвозди на бетонной стене, тени складываются в цифры", ["clock","shadow","sundial","light"]],
    "hexclock": ["Hex Clock", "Время в шестнадцатеричном коде, и тем же кодом закрашена полоса", ["clock","hex","color","code"]],
    "crtdosclock": ["DOS Clock", "Старый CRT-монитор под DOS: фосфор, скан-линии, меню и полоса помех", ["clock","dos","crt","green"]],
    "flipdotclock": ["Flip-dot Clock", "Механическое табло из двойных дисков: точка поворачивается и меняет цвет", ["clock","flipdot","mechanical","airport"]],
    "marqueeclock": ["Marquee Clock", "Ночная вывеска с бегущей строкой, лампочками по контуру и отражением в луже", ["clock","marquee","neon","night"]],
    "worldclocks": ["World Clocks", "Двадцать четыре аналоговых циферблата: все часовые пояса от UTC-11 до UTC+12", ["clock","world","zones","analog"]],
    "starsim": ["Starsim", "N-body симуляция 20 000 звёзд на WebGPU: гравитация в compute-шейдере, цвет по скорости частиц", ["webgpu","gpu","stars","space"]],
    "nebulacore": ["Nebulacore", "Ядро туманности: объёмный raymarching пыльно-газового облака на GPU", ["nebula","raymarching","space","gpu"]],
    "accretion": ["Accretion", "Аккреционный диск: 30 000 частиц по кеплеровским орбитам на compute shader", ["accretion","blackhole","orbits","gpu"]],
    "cosmicweb": ["Cosmicweb", "Крупномасштабная структура вселенной: нити галактик на compute shader", ["cosmicweb","filaments","galaxy","gpu"]],
    "pulsarwind": ["Pulsarwind", "Импульсы нейтронной звезды: расходящиеся волны частиц на compute shader", ["pulsar","neutronstar","waves","gpu"]],
    "eventhorizon": ["Eventhorizon", "Гравитационное линзирование чёрной дыры в fragment-шейдере", ["blackhole","lensing","relativity","gpu"]],
    "murmuration": ["Murmuration", "Скворединое стадо: 5 000 птиц, полный boids на compute shader", ["birds","boids","flock","gpu"]],
    "schooloffish": ["Schooloffish", "Стадо рыб: 3 000 особей, boids + каустика на compute shader", ["fish","boids","underwater","gpu"]],
    "swarm": ["Swarm", "Рой светляков с фазовой синхронизацией Куромото на compute shader", ["fireflies","kuramoto","sync","gpu"]],
    "rainstorm": ["Rainstorm", "100 000 капель дождя с ветром и тучами на compute shader", ["rain","storm","weather","gpu"]],
    "auroraborealis": ["Auroraborealis", "Северное сияние: извивающиеся ленты на fragment-шейдере с fbm-шумом", ["aurora","nebula","sky","gpu"]],
    "undercurrent": ["Undercurrent", "Подводные течения: тысячи частиц дрейфуют в curl-noise поле и оставляют лёгкий след, свет сверху", ["ocean","currents","particles","gpu"]],
    "reaction": ["Reaction", "Реакция-диффузия Gray-Scott: узоры на compute shader, сетка 512x512", ["reaction","diffusion","gray-scott","gpu"]],
    "clustering": ["Clustering", "Кластеризация частиц с фазовыми переходами на compute shader", ["clustering","particles","phase","gpu"]],
    "strangeattr": ["Strangeattr", "Странный аттрактор Лоренца: 10 000 точек на compute shader", ["lorenz","attractor","chaos","gpu"]],
    "phasing": ["Phasing", "Волновые интерференции: 5 источников, стоячие волны и биения", ["waves","interference","phases","gpu"]],
    "phasediff": ["Phasediff", "Фазовые поля и домены: осцилляторы Куромото синхронизируются локально, цвет по фазе, подсветка границ", ["kuramoto","domains","phase","gpu"]],
    "glowworms": ["Glowworms", "Светящиеся черви: 5 000 личинок с пульсацией на compute shader", ["fireflies","glowworms","dark","gpu"]],
    "crystalgrowth": ["Crystalgrowth", "Рост кристаллов: ветвящиеся структуры на compute shader", ["crystal","growth","branches","gpu"]],
    "wavefield": ["Wavefield", "Волновое поле: каждая точка колеблется по синусоиде, волны интерферируют в стоячие узоры и биения", ["waves","field","interference","gpu"]],
    "kaleido": ["Kaleido", "Калейдоскоп: центральный узор из fbm-шума и радиальных линий отражается с 8-лучевой симметрией", ["kaleidoscope","symmetry","reflection","gpu"]],
    "synthwave": ["Synthwave", "Синтвейв 80-х: перспективная неоновая сетка уезжает к горизонту, полосатое солнце садится в закат", ["synthwave","retro","neon","gpu"]],
    "crt": ["Crt", "Старый ЭЛТ-монитор: скан-линии, фосфорный отклик, barrel-искажение, глитч-полосы и бегущая полоса", ["crt","retro","phosphor","gpu"]],
    "datamosh": ["Datamosh", "Глитч-артефакты цифрового сжатия: motion vectors и DCT-блоки", ["datamosh","glitch","compression","gpu"]],
    "diffusion": ["Diffusion", "Агрегация, ограниченная диффузией: фрактальные структуры", ["dla","diffusion","fractal","gpu"]],
    "wavesim": ["Wavesim", "Волновой симулятор на сетке 256×256: два источника интерферируют, поле эволюционирует по волновому уравнению", ["waves","simulation","interference","gpu"]],
    "particleswarm": ["Particleswarm", "Оптимизация роем PSO: 10 000 частиц ищут цели, летят к pbest и gbest, траектории сходятся", ["pso","swarm","optimization","gpu"]],
    "hypnospace": ["Hypnospace", "Гипнотический туннель из инстансированных колец: вращение, пульсация радиуса и неоновый градиент", ["tunnel","rings","hypnosis","gpu"]],
    "matrixrain": ["Matrixrain", "Цифровой дождь на WebGPU: 50 000 символов, compute обновляет колонки, fragment рисует псевдоглифы", ["matrix","rain","digital","gpu"]],
    "fireworks": ["Fireworks", "Фейерверк на WebGPU: 10 000 искр с гравитацией и затуханием, ракеты, хвосты, золото и пурпур", ["fireworks","sparks","celebration","gpu"]],
};

/* Категории: id → раздел. Галерея фильтрует по этому полю,
 * а не по совпадению тегов, — иначе новые заставки выпадают из фильтров. */
const CATEGORIES = {
    'Космос': ['matrix', 'starfield', 'galaxy', 'nebula', 'asteroid', 'meteor', 'wormhole', 'blackhole',
        'solarsystem', 'pulsar', 'eclipse', 'deepfield', 'saturn', 'andromeda', 'stars', 'nebulacocoon', "comet", "lagrange", "spacejunk", "starsim", "nebulacore", "accretion", "cosmicweb", "pulsarwind", "eventhorizon"],
    'Природа': ['snow', 'rain', 'fire', 'lava', 'ocean', 'aurora', 'lightning', 'waves', 'fireflies',
        'butterfly', 'forest', 'waterfall', 'sakura', 'volcano', 'jellyfish', 'aquarium', 'tornado',
        'bamboo', 'koi', 'autumn', 'desert', 'boids', 'thunder', 'hexisle', 'wingbeat', 'glacier', 'toucan', 'sandstorm', 'umbra', 'tidepool', 'bamboorain', 'gardenlanterns', 'bioluminescence', "auroraveil", "coralbloom", "tidelines", "glassrain", "mosswall", "clouds", "yulelog", "geyser", "murmuration", "schooloffish", "swarm", "rainstorm", "auroraborealis", "undercurrent", "glowworms"],
    'Абстракция': ['particles', 'gradient', 'plasma', 'confetti', 'pulse', 'dna', 'bubbles', 'circle',
        'ripple', 'spiral', 'crystal', 'geometric', 'neon', 'flowfield', 'mystify', 'pipes', 'donut',
        'fractaltree', 'mandelbrot', 'julia', 'moire', 'voronoi', 'kaleidoscope', 'metaballs', 'truchet',
        'harmonograph', 'magnetic', 'fractalterrain', 'ferrofluid', 'chladni', 'lissajous', 'temari', 'fluidink', 'marble', 'lightningsphere', 'sobel', 'stainedglass', 'kintsugi', 'obsidian', 'papercut', "cathedrallight", "neonalley", "origamibirds", "inkwash", "liquidchrome", "emberfield", "glassharmonica", "featherfall", "kilnglaze", "loom", "marblerun", "tenprint", "spotlight", "truisms", "quasicrystal", "pointillize", "holzer", "phyllotaxis", "glitch", "hilbert", "spirograph", "reaction", "clustering", "strangeattr", "phasing", "phasediff", "crystalgrowth", "wavefield", "kaleido", "diffusion", "wavesim", "particleswarm", "hypnospace"],
    'Часы': ['clock', 'flipclock', 'moonclock', 'pixelclock', 'gravityclock', 'orbitclock', 'starclock',
        'analogclock', 'binaryclock', 'wordclock', 'hourglass', 'sunriseclock', 'minimalclock', 'sundial', 'clockworkheart', "clockworksun", "bambooclock", "tidalclock", "sliderule", "abacus", "origamicraneclock", "colorclock", "multiclock", "hudclock", "epochclock", "fractalclock", "barcodeclock", "wordclock24", "wordclockpaper", "wordclockneon", "wordclockterminal", "wordclockblueprint", "nixieclock", "vfdclock", "seg7clock", "flapclock", "polarclock", "analog24", "orlojclock", "wolfeggs", "ledmatrixclock", "cuckooclock", "braunclock", "beatclock", "cistercianclock", "liquidclock", "shadowclock", "hexclock", "crtdosclock", "flipdotclock", "marqueeclock", "worldclocks"],
    'Интерактив': ['maze', 'disco', 'firework', 'pendulum', 'sand', 'pong', 'dvd', 'breakout', 'snake',
        'tetris', 'gravitywells', 'piano', 'paintsplat', "juggling", "dominoes"],
    'Ретро': ['life', 'retro', 'starwars', 'toasters', 'flyingwindows', 'pacman', 'wireframe', 'terminal', 'vhssnow', "pixelgarden", "vinylspin", "defrag", "cylon", "camera", "attractmode", "beachball", "mowingman", "fish", "synthwave", "crt", "datamosh", "matrixrain"],
    'Код': ["hackertyper", "netwatch", "hexdump", "shellops", "portsweep", "levelbars", "vibeagent", "waveform", "gitgraph"],
    'Атмосфера': ["raccoonwalk", "desertride", "coasttrain", "riverside", "nightmarket", "dinotrail", "flipscreen", "castaway", "lighthouse", "skilift", "harbor", "fireworks"]
};

const CATEGORY_OF = {};
Object.entries(CATEGORIES).forEach(([cat, ids]) => ids.forEach((id) => { CATEGORY_OF[id] = cat; }));

/* Папки, которые не являются заставками */
const SKIP = new Set(['_shared', '_template']);

const dirs = fs
    .readdirSync(ssDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('_'))
    .map((e) => e.name)
    .sort();

const missing = [];
const entries = [];

for (const id of dirs) {
    const meta = META[id];
    if (!meta) {
        missing.push(id);
        continue;
    }
    const posterPng = path.join(root, 'images', 'previews', id + '.png');
    /* В галерее постер отдаётся WebP (в 15 раз легче PNG), если он собран
     * tools/posters.mjs; PNG остаётся запасным и мастер-файлом. */
    const webpFile = path.join(root, 'images', 'previews', id + '.webp');
    const previewFile = fs.existsSync(webpFile) ? webpFile : posterPng;
    const category = CATEGORY_OF[id];
    if (!category) {
        missing.push(id + ' (категория)');
        continue;
    }
    /* Технология: сцена на WebGPU, если в её коде есть gpu: true
     * (webgpu.js вшит только в такие сцены). Раньше поле было
     * захардкожено в canvas2d — 36 GPU-сцен числились как 2D. */
    const jsFile = path.join(ssDir, id, 'script.js');
    const js = fs.existsSync(jsFile) ? fs.readFileSync(jsFile, 'utf8') : '';
    const technology = /gpu:\s*true/.test(js) ? 'webgpu' : 'canvas2d';
    entries.push({
        id,
        name: meta[0],
        description: meta[1],
        category,
        preview: 'images/previews/' + id + (fs.existsSync(webpFile) ? '.webp' : '.png'),
        path: 'screensavers/' + id + '/',
        tags: meta[2],
        technology,
        hasPoster: fs.existsSync(previewFile)
    });
}

if (missing.length) {
    console.error('Нет описания в META для: ' + missing.join(', '));
    process.exitCode = 1;
}

const stale = Object.keys(META).filter((id) => !dirs.includes(id));
if (stale.length) {
    console.error('В META есть записи без папки: ' + stale.join(', '));
    process.exitCode = 1;
}

const noPoster = entries.filter((e) => !e.hasPoster).map((e) => e.id);
/* Поле preview попадает в манифест только если файл существует.
 * Иначе браузер грузит несуществующий PNG и сыплет ERR_FILE_NOT_FOUND. */
const out = entries.map(({ hasPoster, ...rest }) => (hasPoster ? rest : { ...rest, preview: '' }));
fs.mkdirSync(path.dirname(prevPath), { recursive: true });
fs.writeFileSync(prevPath, JSON.stringify({ screensavers: out }, null, 2) + '\n', 'utf8');

console.log('Заставок в манифесте: ' + out.length);
if (noPoster.length) console.log('Без постера (' + noPoster.length + '): ' + noPoster.join(', '));
