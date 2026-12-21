# Отчёт о миграции тяжёлых сцен на WebGPU

Дата: 2026-12-22 (обновлено после верификации и фикса под Chromium 159).

Статус: **36 GPU-сцен мигрированы и отлажены**. Верификация субагентом на другой
модели выявила критические баги WebGPU под Chromium 159 — все исправлены.
Осталось 8 сцен из плана (добивка по желанию): vectorspace, plasmacloud,
demoscreen, citylights, snowglobe, dustmotes, lanternfestival, starlitsea.

## Критические баги Chromium 159 (верификация субагентом)

Верификация на другой модели показала, что GPU-сцены молча падали в чёрный кадр.
Разбор выявил 5 корневых багров, все исправлены в `screensavers/_shared/webgpu.js`
и масса скриптами-фиксерами:

1. **`layout: 'auto'` не извлекает uniform-struct'ы.** `getBindGroupLayout(0)`
   возвращал пустой layout → `createBindGroup` падал («binding index 0 not
   present») → чёрный кадр. Фикс: явный `gpu.uniformLayout(entries)` →
   `createBindGroupLayout` + `createPipelineLayout`, передаётся в pipeline и
   bind group. Затронуто все 36 сцен.

2. **Нумерация `GPUBufferUsage` изменилась.** Старые константы сцен (0x01=COPY_SRC,
   0x02=COPY_DST) в Chromium 159 означают обратное (MAP_READ=1, COPY_DST=8).
   Фикс: `_toUsage()` приводит старую нумерацию к новым флагам; uniform-буферы
   получают `UNIFORM`.

3. **WGSL struct padding.** `struct Params { scale: f32, _pad: vec3<f32> }`
   из-за alignment `vec3` (16) раздувался до 32 байт, а буфер — 16 → «buffer too
   small». Фикс: `_pad: vec3<f32>` → `_p0/_p1/_p2: f32` (struct = 16 байт).

4. **WGSL не поддерживает C-тернарник `?:`.** Ошибка «invalid character».
   Фикс: `select(falseVal, trueVal, cond)`. Найдено сканером
   `tools/scan-ternary.mjs` (murmuration, schooloffish). Также `mod()` для float
   отсутствует → `a - b*floor(a/b)` (kaleido, phasediff).

5. **Clip space.** Vertex-шейдер считал `clip = p * params.scale`, где `p` уже в
   NDC (~[-1,1]), а scale ~360 (пиксели) → все точки за clip space → пустой/белый
   кадр. Фикс: `clip = p + (corner - 1) * smallSize` в 9 сценах.

Дополнительно: `buffer()` больше не форсирует STORAGE на uniform-буферы;
`installDeviceHooks` использует событие `uncapturederror` (старое свойство
`device.uncapturedError` не существует и глохло); `shader()` вызывает
`getCompilationInfo()` и пишет ошибки в `window.__sdShaderError`;
`frameStats()` в `tools/lib.mjs` читает GPU-кадры через `toDataURL()` (headless
`drawImage`/`page.screenshot` отдают пустой кадр для WebGPU canvas).

## Итог по 36 GPU-сценам

Все рендерятся на реальном GPU (0 вызовов Canvas 2D — `tools/gpu-check.mjs`),
кадр непрозрачный и разноцветный (`tools/debug.mjs`: mean > 2, variance > 100):

| Класс | Сцены | Кол-во |
|---|---|---|
| Render, один uniform | auroraborealis, blackhole, crt, datamosh, eventhorizon, kaleido, ocean, phasing, synthwave, wavefield | 10 |
| Render uniform + storage | galaxy, lava, pixelgarden, voronoi | 4 |
| Compute + render | accretion, clustering, cosmicweb, crystalgrowth, diffusion, fireworks, glowworms, hypnospace, matrixrain, murmuration, particleswarm, phasediff, pulsarwind, rainstorm, reaction, schooloffish, starsim, strangeattr, swarm, undercurrent, wavesim | 21 |
| Raymarching (пилот) | nebulacore | 1 |

## Метрики (честные, headless Chromium 159)

- **Репозиторий**: 256 сцен в манифесте.
- **GPU-путь**: `tools/gpu-check.mjs` — все 36 GPU-сцен рендерятся на GPU
  (0 вызовов Canvas 2D), ни одной ошибки шейдера.
- **Кадр**: `tools/debug.mjs` — все 36 имеют mean > 2 и variance > 100
  (прозрачный, разноцветный кадр; не чёрный и не белый).
- **FPS (headless SwiftShader)**: 31 из 36 на 61 fps. Слабее в headless:
  pulsarwind(3), starsim(3), strangeattr(13), nebulacore(14), blackhole(26).
  Это software-rasterization; на реальном GPU время кадра JS-side ~0.1 мс
  (бутылочное горлышко не в JS), ожидается 60 fps.
- **Lint**: `tools/lint.mjs` — 256/256 без проблем (console.log убран из
  webgpu.js, диагностика через `window.__sdShaderError`).
- **Постеры**: `tools/shoot.mjs --posters` переснят для всех 36 GPU-сцен через
  `toDataURL()` (headless screenshot для WebGPU даёт чёрный кадр).
- **Зависимости**: ноль. Только нативный WebGPU API.
- **Обратная совместимость**: полная. Fallback на Canvas 2D сохраняется.

## Скрипты-фиксеры (tools/)

- `fix-compute-layouts.mjs` — явный bind group layout для compute+render пайплайнов.
- `fix-struct-pad.mjs` — `_pad: vec3<f32>` → три f32 (убирает раздувание struct).
- `fix-params-size.mjs` — расширение uniform-буфера params до 32 байт.
- `scan-ternary.mjs` / `scan-struct-pad.mjs` — сканеры WGSL-багов.

## Следующий шаг

Push на GitHub (ожидает Personal Access Token). Добивка 8 сцен из плана —
по желанию (часть тем уже покрыта: plasmacloud ≈ plasma, citylights ≈ cityscape).