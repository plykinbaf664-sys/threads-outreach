# Threads Outreach

## Первый запуск

В PowerShell из корня проекта установите зависимости и подготовьте локальные файлы журнала:

```powershell
npm ci
New-Item -ItemType Directory -Force -Path data, Leads | Out-Null
if (!(Test-Path -LiteralPath 'data/contacts.json')) {
    Set-Content -LiteralPath 'data/contacts.json' -Value '[]' -Encoding ascii
}
if (!(Test-Path -LiteralPath 'Leads/Общая статистика.md')) {
    New-Item -ItemType File -Path 'Leads/Общая статистика.md' | Out-Null
}
```

Для рабочего аккаунта перенесите существующий `data/contacts.json` из предыдущей копии проекта перед первой отправкой. Этот файл хранит историю контактов и предотвращает повторные отклики.

Обычный прогон запускается одной командой:

```powershell
npm run outreach -- --send
```

Поиск и публикация используют существующий локальный Chromium. Профиль должен принадлежать @aleksandr_plykin.

Сессия принимает JSON по строкам:

```json
{"op":"search"}
{"op":"search","queries":["нужна CRM","нужен сайт"]}
{"op":"qualify","decisions":[{"url":"https://www.threads.com/@author/post/CODE","category":"A","need":"Конкретная задача","text":"Могу помочь с этой связкой. Напишите мне в Telegram https://t.me/aleksandr_plykin"}]}
{"op":"widen"}
{"op":"finish","reason":"Причина остановки"}
```

A — прямой запрос, B — сформированная потребность, C — конкретный рабочий сбой. Поиск читает карточки DOM пакетно. После 10 успешных отправок сессия завершится автоматически. Для продолжения прерванного прогона укажи его идентификатор после `--send`.

`npm run outreach -- --dry` — короткий тест поиска и квалификации без отправки. `node scripts/test-outreach.mjs` — локальная проверка кода. Итог сессии содержит число отправок и время этапов. Журнал `data/contacts.json` предотвращает дубли.

Сводка сохраняется в `Leads/Общая статистика.md`. Журнал контактов, историю прогонов и архив восстановления храните локально.
