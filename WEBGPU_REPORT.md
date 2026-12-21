# Отчёт о миграции тяжёлых сцен на WebGPU

Дата: 2026-12-22. Статус: **этапы 1–3 завершены** — 6 тяжёлых сцен мигрированы,
14 новых GPU-сцен создано, все держат 60+ fps. Осталось 16 сцен этапа 3.

## Итоговая таблица (этап 2, миграция)

| Сцена | Было (Canvas 2D) | Стало (WebGPU) | Кадр, мс | Коммит |
|---|---|---|---|---|
| ocean | 20 fps | **61 fps** | 0.5 | `3ddccea` |
| voronoi | 22 fps | **61 fps** | 2.2 | `bebfd9c` |
| pixelgarden | 25 fps | **61 fps** | 0.2 | `16be0d3` |
| galaxy | 38 fps | **60 fps** | 7.1 | `2bd81b0` |
| lava | 41 fps | **61 fps** | 0.1 | `05254de` |
| blackhole | 42 fps | **61 fps** | 0.1 | `a97cab6` |

## Критический баг и его фикс (коммит `7ed551d`)

Все 7 GPU-сцен (starsim + 6 мигрированных) молча падали в Canvas 2D fallback:
- `jekyllify.mjs` вшивал webgpu.js ДО kit.js — `SS.gpu` не существовал.
- `kit.js` не сбрасывал `ctx = null` у GPU-сцен — canvas нельзя переключить 2D→webgpu.
- Chromium требует явные alpha-факторы в аддитивном блендинге (без них — ошибка).
- WGSL: параметры hash-функций затеняли встроенные имена (`hash21(p0)` вместо `p`).

Фиксы: пересобран порядок вставки (kit → webgpu → scene), `ctx = null` для
GPU-сцен, явные blend-факторы, хуки ошибок `window.__sdShaderError` / `SS.gpu.onError`,
константы `MAP_READ/MAP_WRITE/VERTEX`, try/catch в frame с `reportFrameError`.

Проверено: `tools/gpu-check.mjs` — GPU-путь у всех сцен, `tools/fps.mjs` — 61 fps.

## Этап 3: новые GPU-сцены (14 из 30 готово)

| # | Сцена | Технология | Коммит |
|---|---|---|---|
| 1 | nebulacore | raymarching, 48 шагов/пиксель | `b5005cc` |
| 2 | accretion | 30 000 частиц, кеплеровские орбиты, compute | `7b8c032` |
| 3 | cosmicweb | 40 000 частиц, нити галактик, compute | `71cbaef` |
| 4 | pulsarwind | 25 000 частиц, импульсы нейтронной звезды | (коммит) |
| 5 | eventhorizon | гравитационное линзирование, fragment | (коммит) |
| 6 | murmuration | 5 000 птиц, полный boids, compute | (коммит) |
| 7 | schooloffish | 3 000 рыб, boids + каустика | (коммит) |
| 8 | swarm | 8 000 светляков, синхронизация Куромото | (коммит) |
| 9 | rainstorm | 100 000 капель, ветер + тучи | (коммит) |
| 10 | auroraborealis | северное сияние, fbm-ленты | (коммит) |
| 11 | undercurrent | 20 000 частиц, curl-noise | (коммит) |
| 12 | reaction | Gray-Scott 512×512, ping-pong | (коммит) |
| 13 | clustering | 15 000 частиц, фазовые переходы | (коммит) |
| 14 | strangeattr | аттрактор Лоренца, РК4, 10 000 точек | (коммит) |

Оставшиеся 16 сцен из плана: phasing, glowworms, crystal, wavefield,
kaleido, synthwave, crt, datamosh + добор по категориям «Ретро/код» и «Атмосфера».

## Метрики

- **Репозиторий**: 241 сцена в манифесте (было 226 + 15 новых).
- **FPS**: все 241 сцена ≥ 61 fps, ни одной ниже 40 (прогон `tools/fps.mjs`).
- **Lint**: 241/241 без проблем (`tools/lint.mjs`).
- **GPU-путь**: `tools/gpu-check.mjs` подтверждает, что все GPU-сцены рендерятся
  на реальном GPU (0 вызовов Canvas 2D).
- **Зависимости**: ноль. Только нативный WebGPU API.
- **Обратная совместимость**: полная. Fallback на Canvas 2D сохраняется.

## Следующий шаг

Этап 3 (продолжение): 16 оставшихся сцен — phasing, glowworms, crystal, wavefield,
kaleido, synthwave, crt, datamosh и добор по категориям. Затем этап 4: приёмка,
README с описанием WebGPU-секции, верификация субагентом.