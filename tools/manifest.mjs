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
    matrix: ['Matrix', 'Цифровой дождь из символов, как в одноимённом фильме', ['matrix', 'green', 'text']],
    starfield: ['Starfield', '3D полёт сквозь бесконечное звёздное пространство', ['space', '3d', 'stars']],
    galaxy: ['Galaxy', 'Спиральная галактика с рукавами из тысяч звёзд и пылевыми полосами', ['space', 'galaxy', 'stars']],
    nebula: ['Nebula', 'Туманность из многослойных облаков газа, звёзд и тёмных прожилок', ['space', 'nebula', 'cosmos']],
    asteroid: ['Asteroid', 'Поток астероидов на фоне звёздного неба', ['space', 'asteroid']],
    meteor: ['Meteor', 'Метеорный поток с огненными хвостами над силуэтом гор', ['space', 'meteor', 'night']],
    wormhole: ['Wormhole', 'Туннель из искажённых колец, уводящий в бесконечность', ['space', 'tunnel', '3d', 'cosmos']],
    blackhole: ['Black Hole', 'Чёрная дыра с аккреционным диском и гравитационной линзой', ['space', 'blackhole', 'cosmos']],
    solarsystem: ['Solar System', 'Солнце, планеты на орбитах и тонкие эллипсы путей', ['space', 'planet', 'orbit']],
    pulsar: ['Pulsar', 'Нейтронная звезда с двумя конусами излучения и силовыми линиями', ['space', 'pulsar', 'cosmos']],
    eclipse: ['Eclipse', 'Полное солнечное затмение с сияющей короной', ['space', 'sun', 'cosmos']],
    deepfield: ['Deep Field', 'Тысячи далёких галактик с медленным параллаксом', ['space', 'galaxy', 'deep']],
    saturn: ['Saturn', 'Сатурн крупным планом: полосы атмосферы, кольца, деление Кассини', ['space', 'planet', 'saturn']],
    andromeda: ['Andromeda', 'Пролёт камеры мимо спиральной галактики', ['space', 'galaxy', '3d']],

    /* ---------- Природа ---------- */
    stars: ['Stars', 'Глубокое звёздное небо с Млечным путём и метеорами', ['stars', 'space', 'night']],
    snow: ['Snow', 'Мягко падающие снежинки на тёмном фоне', ['snow', 'winter', 'calm']],
    rain: ['Rain', 'Струи дождя по стеклу', ['rain', 'water', 'weather']],
    fire: ['Fire', 'Живое пламя с искрами и тепловым свечением', ['fire', 'warm', 'nature']],
    lava: ['Lava', 'Лавовая лампа с метаболами, пузырьками и отсветом на полу', ['lava', 'warm', 'fluid']],
    ocean: ['Ocean', 'Ночной океан с лунной дорожкой и волнами до горизонта', ['ocean', 'water', 'night']],
    aurora: ['Aurora', 'Северное сияние над двумя грядами гор и водой', ['aurora', 'night', 'sky']],
    lightning: ['Lightning', 'Гроза с ветвистыми молниями в тяжёлых облаках', ['lightning', 'storm', 'weather']],
    waves: ['Waves', 'Объёмные светящиеся волны в ночной дымке', ['waves', 'water', 'abstract']],
    fireflies: ['Fireflies', 'Светлячки в ночном лесу', ['fireflies', 'night', 'nature']],
    butterfly: ['Butterfly', 'Порхающие бабочки', ['butterfly', 'nature', 'insects']],
    forest: ['Forest', 'Лесной пейзаж с туманом между стволами', ['forest', 'nature', 'tree']],
    waterfall: ['Waterfall', 'Водопад в скалах с пеной, брызгами и туманом', ['waterfall', 'water', 'nature']],
    sakura: ['Sakura', 'Вишнёвый сад: сотни лепестков на ветру', ['sakura', 'nature', 'spring']],
    volcano: ['Volcano', 'Извержение вулкана: лавовые бомбы, пепел, зарево', ['volcano', 'fire', 'nature']],
    jellyfish: ['Jellyfish', 'Медузы с пульсирующими куполами и биолюминесценцией', ['jellyfish', 'water', 'nature']],
    aquarium: ['Aquarium', 'Подводный сад: водоросли, кораллы, стайки рыб', ['aquarium', 'water', 'fish']],
    tornado: ['Tornado', 'Смерч из пыли и обломков под грозовым небом', ['tornado', 'storm', 'weather']],
    bamboo: ['Bamboo', 'Бамбуковая роща в тумане с солнечными пятнами', ['bamboo', 'nature', 'zen']],
    koi: ['Koi', 'Пруд с карпами кои, кувшинками и бликами на воде', ['koi', 'water', 'zen']],
    autumn: ['Autumn', 'Осенний лес с падающими листьями и низким солнцем', ['autumn', 'nature', 'leaves']],
    desert: ['Desert', 'Дюны с длинными тенями и песчаной дымкой', ['desert', 'nature', 'sand']],
    boids: ['Boids', 'Стая птиц, переливающаяся волнами мурмурации', ['boids', 'birds', 'nature']],
    thunder: ['Thunder', 'Гроза над городом: молнии, дождь, отражения в лужах', ['thunder', 'storm', 'city']],

    /* ---------- Абстракция ---------- */
    particles: ['Particles', 'Интерактивные частицы, следующие за курсором', ['particles', 'interactive', 'mouse']],
    gradient: ['Gradient', 'Живой цветовой туман из плавающих светящихся сфер', ['gradient', 'abstract', 'color']],
    plasma: ['Plasma', 'Классическая плазма с плавными переливами', ['plasma', 'abstract', 'color']],
    confetti: ['Confetti', 'Праздничное конфетти', ['confetti', 'abstract', 'party']],
    pulse: ['Pulse', 'Пульсирующее ядро с расходящимися волнами', ['pulse', 'abstract', 'glow']],
    dna: ['DNA', 'Двойная спираль ДНК', ['dna', 'abstract', 'science']],
    bubbles: ['Bubbles', 'Прозрачные пузыри с бликами', ['bubbles', 'abstract', 'water']],
    circle: ['Circle', 'Круговая мандала из вращающихся дуг', ['circle', 'abstract', 'mandala']],
    ripple: ['Ripple', 'Волны на воде с интерференцией кругов', ['ripple', 'water', 'abstract']],
    spiral: ['Spiral', 'Вращающиеся спирали', ['spiral', 'abstract', 'math']],
    crystal: ['Crystal', 'Кристаллический мир с гранями и дисперсией', ['crystal', 'abstract', 'glass']],
    geometric: ['Geometric', 'Изометрическая сетка пульсирующих фигур', ['geometric', 'abstract', 'neon']],
    neon: ['Neon', 'Неоновая вывеска на мокрой стене в ночном городе', ['neon', 'abstract', 'cyberpunk']],
    flowfield: ['Flow Field', 'Частицы, рисующие узор по шумовому полю потоков', ['flowfield', 'abstract', 'generative']],
    mystify: ['Mystify', 'Классические ломаные линии, отражающиеся от краёв', ['mystify', 'retro', 'abstract']],
    pipes: ['Pipes', 'Металлические трубы растут и заполняют экран', ['pipes', 'retro', 'abstract']],
    donut: ['Donut', 'Вращающийся тор из точек', ['donut', 'abstract', '3d']],
    fractaltree: ['Fractal Tree', 'Рекурсивное дерево, растущее ветвями', ['fractaltree', 'fractal', 'tree']],
    mandelbrot: ['Mandelbrot', 'Бесконечное погружение во фрактал Мандельброта', ['mandelbrot', 'fractal', 'math']],
    julia: ['Julia', 'Фрактал Жюлиа с плавно меняющимся параметром', ['julia', 'fractal', 'math']],
    moire: ['Moiré', 'Муар из наложенных вращающихся сеток', ['moire', 'abstract', 'math']],
    voronoi: ['Voronoi', 'Диаграмма Вороного из сотен плывущих точек', ['voronoi', 'abstract', 'math']],
    kaleidoscope: ['Kaleidoscope', 'Калейдоскоп из зеркальных секторов', ['kaleidoscope', 'abstract', 'color']],
    metaballs: ['Metaballs', 'Цветные капли, сливающиеся как ртуть', ['metaballs', 'abstract', 'fluid']],
    truchet: ['Truchet', 'Тайлы с дугами, собирающиеся в бесконечный лабиринт', ['truchet', 'abstract', 'math']],
    harmonograph: ['Harmonograph', 'Затухающие кривые Лиссажу от двух маятников', ['harmonograph', 'abstract', 'math']],
    magnetic: ['Magnetic Field', 'Силовые линии магнитного поля с бегущими частицами', ['magnetic', 'abstract', 'science']],
    fractalterrain: ['Fractal Terrain', 'Генеративный горный ландшафт в тумане', ['fractalterrain', 'fractal', 'landscape']],

    /* ---------- Часы ---------- */
    clock: ['Clock', 'Цифровые часы', ['clock', 'time']],
    flipclock: ['Flip Clock', 'Часы с перекидывающимися карточками цифр', ['clock', 'flip', 'time']],
    moonclock: ['Moon Clock', 'Время на фоне ночного неба с луной', ['clock', 'moon', 'time']],
    pixelclock: ['Pixel Clock', 'Время крупными пикселями с ретро-глоу', ['clock', 'pixel', 'time']],
    gravityclock: ['Gravity Clock', 'Цифры из частиц, падающих под действием гравитации', ['clock', 'gravity', 'time']],
    orbitclock: ['Orbit Clock', 'Время, показанное орбитами планет', ['clock', 'orbit', 'time']],
    starclock: ['Star Clock', 'Часы из мерцающих звёзд', ['clock', 'star', 'time']],
    analogclock: ['Analog Clock', 'Аналоговый циферблат с люминесцентными стрелками', ['clock', 'analog', 'time']],
    binaryclock: ['Binary Clock', 'Двоичные часы из колонок точек BCD', ['clock', 'binary', 'time']],
    wordclock: ['Word Clock', 'Время, сложенное словами из сетки букв', ['clock', 'word', 'time']],
    hourglass: ['Hourglass', 'Песочные часы с пересыпающимся песком', ['clock', 'hourglass', 'time']],
    sunriseclock: ['Sunrise Clock', 'Небо и солнце по текущему времени суток', ['clock', 'sun', 'time']],
    minimalclock: ['Minimal Clock', 'Только тонкие стрелки на едва заметной сетке', ['clock', 'minimal', 'time']],

    /* ---------- Интерактив ---------- */
    maze: ['Maze', 'Лабиринт с бегущим искателем', ['maze', 'interactive', 'game']],
    disco: ['Disco', 'Дискотека с прожекторами и вращающимся шаром', ['disco', 'interactive', 'party']],
    firework: ['Firework', 'Фейерверк над водой: залпы, искры, дым', ['firework', 'interactive', 'party']],
    pendulum: ['Pendulum Wave', 'Волновая машина из 24 маятников', ['pendulum', 'physics', 'interactive']],
    sand: ['Falling Sand', 'Падающий песок с физикой частиц', ['sand', 'physics', 'interactive']],
    pong: ['Pong', 'Классический пинг-понг с автоигрой', ['pong', 'game', 'interactive']],
    dvd: ['DVD', 'Логотипы DVD скачут по экрану и меняют цвет', ['dvd', 'interactive', 'retro']],
    breakout: ['Breakout', 'Аркейдный брейкаут с автоигрой', ['breakout', 'game', 'interactive']],
    snake: ['Snake', 'Змейка, играющая сама себя', ['snake', 'game', 'interactive']],
    tetris: ['Tetris', 'Тетрис с автоигрой и вспышками линий', ['tetris', 'game', 'interactive']],
    gravitywells: ['Gravity Wells', 'Частицы в поле тяготения массивных тел', ['gravitywells', 'physics', 'interactive']],
    piano: ['Piano', 'Пианино-ролл с падающими нотами', ['piano', 'music', 'interactive']],
    paintsplat: ['Paint Splat', 'Капли краски растекаются по холсту', ['paintsplat', 'paint', 'interactive']],

    /* ---------- Ретро ---------- */
    life: ['Game of Life', 'Клеточный автомат Конвея', ['life', 'cellular', 'retro']],
    retro: ['Retro', 'Пиксельная аркада с бегущей полосой земли', ['retro', '8bit', 'arcade']],
    starwars: ['Star Wars Crawl', 'Жёлтый текст, уходящий в перспективу к звёздам', ['starwars', 'text', 'retro']],
    toasters: ['Flying Toasters', 'Летающие тостеры с крыльями, как в After Dark', ['toasters', 'retro', 'nostalgia']],
    flyingwindows: ['Flying Windows', 'Логотипы Windows, летящие в 3D-пространстве', ['windows', 'retro', '3d']],
    pacman: ['Pac-Man', 'Пакман бегает по лабиринту, за ним призрак', ['pacman', 'arcade', 'retro']],
    wireframe: ['Wireframe', 'Каркасный неоновый ландшафт, летящий на камеру', ['wireframe', 'retro', 'neon']],
    terminal: ['Terminal', 'Терминал с падающим текстом и фосфорным свечением', ['terminal', 'retro', 'text']],
    chladni: ['Chladni', 'Узоры из песчинок на вибрирующей пластине', ['chladni', 'sound', 'math']],
    ferrofluid: ['Ferrofluid', 'Магнитная жидкость, шипы которой растут вдоль силовых линий', ['ferrofluid', 'magnet', 'fluid']],
    lissajous: ['Lissajous', 'Светящаяся кривая Лиссажу, которую рисует луч осциллографа', ['lissajous', 'scope', 'neon']],
    temari: ['Temari', 'Японский шар-темари, расшитый золотыми дугами нитей', ['temari', 'culture', 'thread']],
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
    obsidian: ["Obsidian", "Обсидиановые осколки с радужной плёнкой на гранях", ["obsidian","glass","prism"]],
    umbra: ["Umbra", "Тени листвы, качающейся на освещённой вечерней стене", ["shadows","leaves","light"]],
    tidepool: ["Tide Pool", "Приливная лужа среди мокрых камней с рябью и солнцем", ["water","pool","rock"]],
    nebulacocoon: ["Nebula Cocoon", "Кокон звёздной пыли, внутри которого загорается протозвезда", ["nebula","star","dust"]],
    papercut: ["Paper Cut", "Многослойный бумажный пейзаж с домиками и луной", ["paper","layers","landscape"]],
    sundial: ["Sundial", "Солнечные часы на камне, тень по реальному времени", ["sundial","shadow","stone"]],
    bamboorain: ["Bamboo Rain", "Бамбуковая роща под моросящим дождём, лужа с кругами от капель", ["bamboo","rain","forest"]],
    gardenlanterns: ["Garden Lanterns", "Ночной сад с бумажными фонариками на гирлянде и светлячками", ["lantern","night","garden"]],
    clockworkheart: ["Clockwork Heart", "Сердце из латунных шестерёнок с настоящими стрелками часов", ["gears","heart","brass"]],
    vhssnow: ["VHS Snow", "Экран видеомагнитофона со снегом, полосой трекинга и REC", ["vhs","snow","analog"]],
    bioluminescence: ["Bioluminescence", "Ночная река с светящимся планктоном и огнями берега", ["plankton","river","glow"]],
    "auroraveil": ["Aurora Veil", "Полярное сияние завесой над заснеженным берегом", ["aurora","night","snow"]],
    "coralbloom": ["Coral Bloom", "Коралловый риф крупным планом: ветви, полипы и рыбки", ["coral","reef","water"]],
    "cathedrallight": ["Cathedral Light", "Цветные лучи из витражного окна в полумраке собора", ["stainedglass","light","cathedral"]],
    "neonalley": ["Neon Alley", "Мокрый ночной переулок: неон, вывески и отражения в лужах", ["neon","city","rain"]],
    "pixelgarden": ["Pixel Garden", "Пиксельный сад, где цветы растут клетка за клеткой", ["pixel","garden","retro"]],
    "tidelines": ["Tide Lines", "Следы волн на мокром песке после отлива", ["tide","sand","water"]],
    "clockworksun": ["Clockwork Sun", "Механическое солнце из вращающихся колец с настоящими часами", ["sun","gears","clock"]],
    "origamibirds": ["Origami Birds", "Стая бумажных журавликов над вечерней равниной", ["origami","birds","paper"]],
    "inkwash": ["Ink Wash", "Тушь в воде: кляксы растекаются разводами, падает капля", ["ink","water","drop"]],
    "glassrain": ["Glass Rain", "Капли дождя на стекле, за которым размытые огни города", ["rain","glass","night"]],
    "liquidchrome": ["Liquid Chrome", "Жидкий металл, свитый в тор, с бликами и стекающими каплями", ["metal","chrome","liquid"]],
    "emberfield": ["Ember Field", "Угольное поле с раскалёнными трещинами и летящими искрами", ["embers","fire","dark"]],
    "bambooclock": ["Bamboo Clock", "Часы из бамбука: циферблат-срез, маятник в такт секундам", ["bamboo","clock","nature"]],
    "tidalclock": ["Tidal Clock", "Приливные часы: колба с водой и луна, показывающие уровень прилива", ["tide","water","moon"]],
    "glassharmonica": ["Glass Harmonica", "Хрустальные бокалы с водой, над кромкой расходятся кольца звука", ["glass","sound","water"]],
    "mosswall": ["Moss Wall", "Старая каменная стена, поросшая мхом и лишайником", ["moss","stone","wall"]],
    "featherfall": ["Feather Fall", "Одно большое перо медленно падает на тёмном фоне", ["feather","fall","motion"]],
    "kilnglaze": ["Kiln Glaze", "Керамическая тарелка после обжига с потёками глазури", ["ceramic","glaze","craft"]],
    "vinylspin": ["Vinyl Spin", "Пластинка на проигрывателе: диск, тонарм, пылинки в свете", ["vinyl","music","turntable"]],
    "sliderule": ["Slide Rule", "Логарифмическая линейка с ползунком, отсчитывающим сутки", ["sliderule","analog","math"]],
    "loom": ["Loom", "Ткацкий станок: основа, бегающий челнок, растущее полотно", ["weaving","thread","craft"]],
    "abacus": ["Abacus", "Счёты, показывающие минуты с полуночи", ["abacus","wood","numbers"]],
    "marblerun": ["Marble Run", "Стеклянный шарик катится по желобам башни", ["marble","glass","motion"]],
    "origamicraneclock": ["Origami Crane Clock", "Часы из бумаги: циферблат из складок, стрелки и гирлянда", ["origami","paper","clock"]],
    "hackertyper": ["Hackertyper", "Кто-то печатает чужой исходник быстрее, чем это возможно", ["hackertyper","terminal","code","typing"]],
    "netwatch": ["Netwatch", "Панель мониторинга чужого трафика: графики, узлы, пакеты", ["netwatch","network","monitoring","terminal"]],
    "hexdump": ["Hexdump", "Байты чужого файла: адреса, hex-код и поиск ключа", ["hexdump","binary","terminal","debug"]],
    "shellops": ["Shellops", "Чужая сессия ssh: поиск базы, выгрузка, подбор ключа", ["shell","ssh","commands","progress"]],
    "portsweep": ["Portsweep", "Радар сканирует города мира: волны, цели, журнал портов", ["ports","scan","worldmap","radar"]],
    "raccoonwalk": ["Raccoonwalk", "Енот идёт по ночному городу после дождя. Камера рядом", ["raccoon","city","walk","night","rain"]],
    "desertride": ["Desertride", "Велосипед едет по пустынной дороге на закате, рядом столбы и кактусы", ["desert","sunset","bike","road","journey"]],
    "coasttrain": ["Coasttrain", "Вид из окна поезда: море, скалы и закат за стеклом", ["train","sea","sunset","window","journey"]],
    "riverside": ["Riverside", "Лодка идёт вдоль камышей в утреннем тумане", ["river","boat","morning","fog","nature"]],
    "nightmarket": ["Nightmarket", "Ночная улица с неоновыми вывесками, тележкой и спящим псом", ["city","neon","night","market","street"]],
    "dinotrail": ["Dinotrail", "Динозаврик бежит по дюнам, камера едет рядом", ["dinosaur","desert","pixel","endless","parallax"]],
    "defrag": ["Defrag", "Дефрагментация диска: блоки съезжаются в сплошные полосы", ["defrag","disk","retro","nineties","system"]],
    "tenprint": ["10 PRINT", "Бесконечные диагонали из однострочника Commodore 64", ["tenprint","c64","retro","generative","diagonal"]],
    "spotlight": ["Spotlight", "Узор, который виден только внутри пятна света", ["spotlight","light","pattern","dark","reveal"]],
    "cylon": ["Cylon", "Сканирующий глаз: красный огонёк с хвостом ходит по панели", ["cylon","scanner","red","sci-fi","panel"]],
    "camera": ["Camera", "Камера наблюдения смотрит в пустой коридор: таймкод, шум, редкий прохожий", ["camera","cctv","surveillance","corridor","mood"]],
    "attractmode": ["Attract Mode", "Экран аркадного автомата: логотип, рекорды, демо-геймплей", ["attractmode","arcade","coin","demo","retro"]],
    "flipscreen": ["Flipscreen", "Пейзаж срывается и уезжает вверх, открывая перевёрнутую копию", ["flip","landscape","spring","inversion","mood"]],
    "beachball": ["Beachball", "Разноцветный мяч катается по кадру и оставляет цветные следы", ["beachball","spinner","bounce","color","retro"]],
    "colorclock": ["Color Clock", "Экран залит цветом, который соответствует текущему времени суток", ["colorclock","color","time","minimal","ambient"]],
    "multiclock": ["MultiClock", "Двадцать четыре циферблата в сетке, стрелки которых танцуют волной", ["multiclock","grid","analog","wave","pattern"]],
    "levelbars": ["Levelbars", "Панель состояния системы: полосы, проценты и журнал событий", ["levelbars","system","monitoring","bars","terminal"]],
    "truisms": ["Truisms", "LED-табло из точечной матрицы, по которому ползут короткие фразы", ["truisms","led","matrix","text","words"]],
    "quasicrystal": ["Quasicrystal", "Плитка Пенроуза: узор, у которого нет периода", ["quasicrystal","penrose","tiling","fivefold","pattern"]],
    "pointillize": ["Pointillize", "Точки ложатся на холст и складываются в пейзаж", ["pointillize","dots","painting","process","landscape"]],
    "hudclock": ["HUD Clock", "Время как панель несуществующего устройства: шкалы, предупреждения, статус", ["hudclock","interface","scifi","gauges","panel"]],
    "epochclock": ["Epoch Clock", "Перекидные цифры показывают секунды с 1970 года", ["epochclock","unix","flip","timestamp","retro"]],
    "fractalclock": ["Fractal Clock", "От стрелок часов растут фрактальные ветви", ["fractalclock","recursion","branches","clock","generative"]],
    "mowingman": ["Mowing Man", "Газонокосилка едет полосами, за ней остаётся подстриженный газон", ["mowingman","lawn","riding","retro","character"]],
    "fish": ["Fish", "Аквариум, в стекле которого отражается ночной город", ["fish","aquarium","glass","city","fishtank"]],
    "vibeagent": ["Vibe Agent", "Панель чужого ИИ-агента: задачи, диффы и растущий контекст", ["vibeagent","agent","code","diff","terminal"]],
    "castaway": ["Castaway", "Человек живёт на острове: рыбалка, плот, костёр и сон по часам суток", ["castaway","island","story","daily","character"]],
    "holzer": ["Holzer Light", "LED-табло с фразами, которые мигают и рассыпаются на точки", ["holzer","led","matrix","flicker","words"]],
    "clouds": ["Clouds", "Кучевые облака плывут над долиной в лучах солнца", ["clouds","sky","cumulus","valley","ambient"]],
    "yulelog": ["Yule Log", "Камин: поленья горят, искры летят вверх", ["yulelog","fireplace","fire","embers","winter"]],
    "geyser": ["Geyser", "Гейзер в ночной долине: выброс пара и брызг по циклу", ["geyser","steam","valley","night","nature"]],
    "lighthouse": ["Lighthouse", "Маяк на скале: луч обходит море по кругу", ["lighthouse","beacon","sea","night","maritime"]],
    "phyllotaxis": ["Phyllotaxis", "Цветок из точек, разложенных по золотому углу", ["phyllotaxis","golden","spiral","seeds","generative"]],
    "comet": ["Comet", "Комета идёт мимо газового гиганта, разворачивая два хвоста", ["comet","planet","ringed","space","tail"]],
    "skilift": ["Skilift", "Подъёмник идёт вверх по склону, кабинки качаются на тросе", ["skilift","snow","mountains","sunset","winter"]],
    "harbor": ["Harbor", "Ночной порт: краны, контейнеры и отражения огней на воде", ["harbor","port","cranes","night","reflections"]],
    "glitch": ["Glitch", "Сломанный видеосигнал: рваные полосы, рассинхронизация каналов, помехи", ["glitch","vhs","signal","rgb","noise"]],
    "hilbert": ["Hilbert", "Кривая Гильберта: непрерывная линия заполняет квадрат", ["hilbert","curve","spacefilling","fractal","generative"]],
    "spirograph": ["Spirograph", "Узор из-под зубчатого колеса: гипотрохоиды на тёмной бумаге", ["spirograph","hypotrochoid","curve","ornament","generative"]],
    "waveform": ["Waveform", "Осциллограф: сигнал бежит по экрану, лучи складываются в фигуры", ["waveform","oscilloscope","signal","trace","instrument"]],
    "barcodeclock": ["Barcode Clock", "Время, закодированное штрихкодом: цифры перерисовываются каждую секунду", ["barcodeclock","barcode","scan","time","monochrome"]],
    "juggling": ["Juggling", "Жонглёр в воздухе: мячи летят по дугам и никогда не сталкиваются", ["juggling","balls","parabola","circus","rhythm"]],
    "dominoes": ["Dominoes", "Костяшки падают по длинной змейке и запускают следующую цепь", ["dominoes","chain","falling","spiral","physics"]],
    "gitgraph": ["Gitgraph", "История правок растёт ветками и сливается обратно в main", ["gitgraph","git","branches","merge","history"]],
    "lagrange": ["Lagrange", "Точки Лагранжа: пять островов равновесия в системе двух тел", ["lagrange","orbit","gravity","physics","diagram"]],
    "spacejunk": ["Spacejunk", "На орбите дрейфует мусор: обломки, гайки и панели над Землёй", ["spacejunk","orbit","debris","earth","satellite"]],
    "wordclock24": ["Word Clock 24", "Часы словами по 24-часовому кругу: от НОЛЬ до ДВАДЦАТЬ ТРИ", ["wordclock","clock","words","24h","night"]],
    "wordclockpaper": ["Word Clock Paper", "Часы словами на листе бумаги: чернила вместо свечения", ["wordclock","clock","words","paper","light"]],
    "wordclockneon": ["Word Clock Neon", "Часы словами на неоновой вывеске у ночной стены", ["wordclock","clock","words","neon","sign"]],
    "wordclockterminal": ["Word Clock Terminal", "Часы словами на зелёном ЭЛТ-терминале с скан-линиями", ["wordclock","clock","words","terminal","crt"]],
    "wordclockblueprint": ["Word Clock Blueprint", "Часы словами на синем чертеже с миллиметровкой и штампом", ["wordclock","clock","words","blueprint","technical"]],
    "nixieclock": ["Nixie Clock", "Газоразрядные лампы ИН-14: оранжевое тление цифр на бронзовых цоколях", ["clock","nixie","retro","orange"]],
    "vfdclock": ["VFD Clock", "Вакуумно-люминесцентный дисплей: бирюзовые сегменты с фосфорным ореолом", ["clock","vfd","display","teal"]],
    "seg7clock": ["Seven-segment Clock", "Красный LED-будильник: погасшие сегменты тлеют розовым", ["clock","led","alarm","red"]],
    "flapclock": ["Flap Clock", "Аэропортовое сплит-флап табло: металлические лепестки переворачиваются", ["clock","flip","airport","mechanical"]],
    "polarclock": ["Polar Clock", "Время кольцами: длина дуги вместо цифр, шесть радиусов", ["clock","polar","rings","minimal"]],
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
    "starsim": ["Starsim", "N-body симуляция 20 000 звёзд на compute shader", ["webgpu","gpu","stars","space"]],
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
    "undercurrent": ["Undercurrent", "Подводные течения: 20 000 частиц в curl-noise поле", ["ocean","currents","particles","gpu"]],
    "reaction": ["Reaction", "Реакция-диффузия Gray-Scott: узоры на compute shader, сетка 512x512", ["reaction","diffusion","gray-scott","gpu"]],
    "clustering": ["Clustering", "Кластеризация частиц с фазовыми переходами на compute shader", ["clustering","particles","phase","gpu"]],
    "strangeattr": ["Strangeattr", "Странный аттрактор Лоренца: 10 000 точек на compute shader", ["lorenz","attractor","chaos","gpu"]],
    "phasing": ["Phasing", "Волновые интерференции: 5 источников, стоячие волны и биения", ["waves","interference","phases","gpu"]],
    "phasediff": ["Phasediff", "Фазовые поля и домены: сетка осцилляторов Куромото", ["kuramoto","domains","phase","gpu"]],
    "glowworms": ["Glowworms", "Светящиеся черви: 5 000 личинок с пульсацией на compute shader", ["fireflies","glowworms","dark","gpu"]],
    "crystalgrowth": ["Crystalgrowth", "Рост кристаллов: ветвящиеся структуры на compute shader", ["crystal","growth","branches","gpu"]],
    "wavefield": ["Wavefield", "Волновое поле: синусоидальные волны с интерференцией", ["waves","field","interference","gpu"]],
    "kaleido": ["Kaleido", "Калейдоскоп: 8-лучевая симметрия отражений", ["kaleidoscope","symmetry","reflection","gpu"]],
    "synthwave": ["Synthwave", "Ретровейв: неоновая сетка и закат 80-х", ["synthwave","retro","neon","gpu"]],
    "crt": ["Crt", "ЭЛТ-монитор: скан-линии, фосфорное свечение, глитч", ["crt","retro","phosphor","gpu"]],
    "datamosh": ["Datamosh", "Глитч-артефакты цифрового сжатия: motion vectors и DCT-блоки", ["datamosh","glitch","compression","gpu"]],
    "diffusion": ["Diffusion", "Агрегация, ограниченная диффузией: фрактальные структуры", ["dla","diffusion","fractal","gpu"]],
    "wavesim": ["Wavesim", "Волновой симулятор: интерференция на сетке 256x256", ["waves","simulation","interference","gpu"]],
    "particleswarm": ["Particleswarm", "Оптимизация роем (PSO): 10 000 частиц ищут цели", ["pso","swarm","optimization","gpu"]],
    "hypnospace": ["Hypnospace", "Туннель из инстансированных колец: гипнотический полёт", ["tunnel","rings","hypnosis","gpu"]],
    "matrixrain": ["Matrixrain", "Цифровой дождь: 50 000 символов на compute shader", ["matrix","rain","digital","gpu"]],
    "fireworks": ["Fireworks", "Фейерверк: 10 000 искр с гравитацией и затуханием", ["fireworks","sparks","celebration","gpu"]],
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
    const previewFile = path.join(root, 'images', 'previews', id + '.png');
    const category = CATEGORY_OF[id];
    if (!category) {
        missing.push(id + ' (категория)');
        continue;
    }
    entries.push({
        id,
        name: meta[0],
        description: meta[1],
        category,
        preview: 'images/previews/' + id + '.png',
        path: 'screensavers/' + id + '/',
        tags: meta[2],
        technology: 'canvas2d',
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
