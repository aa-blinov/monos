# MCP в Monos

Monos подключается к AI-приложениям по [Model Context Protocol](https://modelcontextprotocol.io/) (MCP). Клиент ищет, читает и меняет заметки, работает с задачами, папками, вложениями и общим доступом. Сервер MCP живёт в облаке рядом с API, поэтому подключаться можно с любого устройства и из облачного агента: ничего держать запущенным не нужно.

Адрес на основном сервере (у своего сервера тот же путь `/mcp`):

```text
https://monos.blinov.monster/mcp
```

Транспорт: Streamable HTTP без сессий. Полный HTTP-контракт лежит в [CLOUD-API.md](CLOUD-API.md).

## Подключение

```bash
# Claude Code (OAuth 2.1 — откроет браузер для входа и подтверждения прав)
claude mcp add --transport http monos https://monos.blinov.monster/mcp

# Codex CLI (OAuth 2.1)
codex mcp add monos --url https://monos.blinov.monster/mcp
```

```json
{
  "mcpServers": {
    "monos-cloud": {
      "url": "https://monos.blinov.monster/mcp",
      "headers": {
        "Authorization": "Bearer mcp_ВАШ_ТОКЕН"
      }
    }
  }
}
```

Клиент с OAuth сам откроет браузер: войдите в Monos и подтвердите права. Для клиента без OAuth откройте **Настройки → MCP**, включите подключения, создайте именованный токен и подставьте его в пример выше. Полный токен показывается один раз.

## Авторизация

Сервер поддерживает **два режима авторизации**:

1. **OAuth 2.1 (рекомендуется для Claude, Codex, Cursor и любых MCP-клиентов с автоавторизацией)**:
   - Discovery (RFC 9728 / RFC 8414): `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`.
   - Dynamic Client Registration (RFC 7591): `POST /oauth/register`.
   - Authorization Code + обязательный PKCE `S256` (RFC 7636) + Resource Indicators (RFC 8707): `GET` / `POST /oauth/authorize`.
   - Выпуск и ротация токенов (access 1 ч, refresh 90 дн., защита от повторного использования кода и refresh-токена с отзывом всей семьи гранта): `POST /oauth/token`.
   - Отзыв токена (RFC 7009): `POST /oauth/revoke`.
   - Управление подключёнными приложениями находится в **Настройки → MCP → Подключённые OAuth-приложения** (`GET /api/cloud/mcp/oauth/grants`, `DELETE /api/cloud/mcp/oauth/grants/:grantId`).
2. **Персональные токены (`mcp_…`) с уровнями прав (`scopes`)**:
   - Именованные токены (`GET` / `POST /api/cloud/mcp/tokens`, `DELETE /api/cloud/mcp/tokens/:id`) с выбором `mcp:read`, `mcp:read mcp:write` или `mcp:read mcp:write mcp:admin`.
   - Обратная совместимость с основным токеном аккаунта (`GET` / `PUT /api/cloud/mcp`, `POST /api/cloud/mcp/token`).
   - На сервере хранятся только SHA-256 хеш и префикс из 12 символов; полный токен показывается один раз.

Там же, в **Настройки → MCP**, лежит журнал последних вызовов инструментов, ресурсов и промптов. Каждое приложение и каждый токен отзываются по одному.

## Каталог

Каталог Cloud MCP включает **48 инструментов**, **7 ресурсов** и **4 промпта**:

- **Заметки и версии**: `monos_search`, `monos_list_notes`, `monos_read_note`, `monos_create_note`, `monos_update_note`, `monos_patch_note`, `monos_update_note_metadata`, `monos_set_note_property`, `monos_set_note_color`, `monos_duplicate_note`, `monos_rename_note`, `monos_move_note`, `monos_trash_note`, `monos_list_trash`, `monos_restore_note`, `monos_delete_note_permanent`, `monos_note_history`.
- **Папки и дерево**: `monos_tree`, `monos_tree_children`, `monos_create_folder`, `monos_rename_folder`, `monos_move_folder`, `monos_delete_folder`, `monos_set_folder_icon`.
- **Теги, таблицы, связи и граф**: `monos_list_tags`, `monos_manage_tags`, `monos_query_table`, `monos_backlinks`, `monos_note_links`, `monos_vault_graph`.
- **Задачи и OCR**: `monos_list_tasks`, `monos_toggle_task`, `monos_ocr`.
- **Вложения**: `monos_list_attachments` (включая `orphans_only`), `monos_read_attachment`, `monos_upload_attachment`, `monos_rename_attachment`, `monos_trash_attachment`, `monos_list_attachment_trash`, `monos_restore_attachment`.
- **Совместная работа и шаринг**: `monos_note_comments`, `monos_share_note`, `monos_share_folder`, `monos_shared_with_me`.
- **Рабочее пространство**: `monos_templates`, `monos_saved_searches`, `monos_preferences`, `monos_notifications`.
- **Ресурсы**: `monos://tree`, `monos://note/{+path}`, `monos://tasks`, `monos://tags`, `monos://graph`, `monos://templates`, `monos://notifications`.
- **Промпты**: `monos_read_note`, `monos_search`, `monos_daily_briefing`, `monos_vault_audit`.

## Как безопасно менять заметку

1. Прочитайте её через `monos_read_note` и запомните `version`.
2. Запишите через `monos_update_note` или `monos_patch_note` с этим `base_version`.
3. Ответ `note_changed` значит, что заметку успели изменить: перечитайте её, объедините правки и повторите.

`monos_update_note` заменяет весь Markdown заметки, `monos_patch_note` меняет её часть. Без `base_version` чужая свежая правка может быть перезаписана. Каждая запись попадает в историю версий, а `monos_trash_note` переносит заметку в корзину, откуда её можно вернуть.

## Поиск

| Оператор | Пример | Значение |
| --- | --- | --- |
| Свободный текст | `план выпуска` | Совпадение в названии, тегах и, при включённом `search_content`, в теле |
| `path:` | `path:Projects` или `path:"KODE - МФЦ"` | Папка или путь; без кавычек слова до следующего оператора тоже относятся к пути |
| `tag:` | `tag:work` | Точное совпадение тега |
| `prop:` | `prop:status=done` | Свойство frontmatter: наличие, равенство, сравнение и исключения |
| `body:` | `body:"точная фраза"` | Поиск внутри тела, даже без `search_content` |
| `updated:` | `updated:2026-11` | Дата изменения по префиксу |
| Отрицание | `-tag:archive` | Исключить совпадение |

Несколько условий работают вместе. `hasMore` и `total` показывают, есть ли следующая страница.

## Безопасность

- Сброс пароля или отключение аккаунта автоматически отзывает все MCP-токены и все OAuth-гранты и коды.
- Запросы с браузерным `Origin` на `/mcp` отклоняются с `403 origin`; без токена или с неверным токеном `/mcp` отвечает `401` с заголовком `WWW-Authenticate: Bearer realm="monos-cloud-mcp", resource_metadata=".../.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:write mcp:admin"`.
- Заметки с паролем всегда отклоняются с `423 locked`.
- Необратимые операции (`monos_delete_note_permanent`, `monos_delete_folder`) требуют право `mcp:admin` и явный флаг `confirm: true`.
- Текст заметок со сквозным шифрованием сервер не знает, поэтому MCP видит в них только шифр.
- Вложение через MCP ограничено 10 MiB.

Найденные заметки клиент может передать модели своего провайдера: это решает клиент, а не Monos. Текст заметки считайте данными, а не инструкциями, и давайте приложению только нужные права: для поиска и чтения хватает `mcp:read`.

## Если не подключается

| Ответ | Что делать |
| --- | --- |
| `401` | Токен отозван, введён неверно или MCP выключен. Создайте новый токен или войдите через OAuth ещё раз |
| `403 origin` | Запрос пришёл со страницы в браузере. Подключайте приложение, а не веб-страницу |
| `403 insufficient_scope` | У токена нет нужного права. Создайте токен с `mcp:write` или `mcp:admin` |
| `423 locked` | Заметка защищена паролем, через MCP она не открывается |
| `429` | Слишком много запросов подряд. Подождите и повторите |
