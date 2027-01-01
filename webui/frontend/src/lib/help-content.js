/**
 * The Help's text: how to use Monos, section by section, ending with a FAQ. Each section and topic has the same
 * id in both languages, so a link or a search result points at the same place whichever language is on.
 * Bodies are Markdown, rendered by the same preview as notes. "⌘" and "⇧" are written for the Mac and the Help shows them as Ctrl and Shift elsewhere (lib/shortcut-label.js, platformKeys).
 */

const ru = [
  {
    id: 'start',
    title: 'Начало',
    summary: 'Monos хранит заметки в обычных текстовых файлах на вашем компьютере. Без аккаунта и сервера. Для синхронизации между устройствами понадобится ваш приватный репозиторий GitHub.',
    items: [
      { id: 'first-note', title: 'Первая заметка', body: 'Пока заметок нет, на доске экран «С чего начать»: начать писать, открыть папку с заметками или подключить синхронизацию.\n\nНажмите «Новая заметка» на доске. На телефоне нажмите «+» в верхнем ряду, на компьютере «+ Заметка» в строке фильтров. Можно начать с пустой заметки, с **заметки на сегодня** (названа датой, лежит в папке «Ежедневник») или с шаблона.\n\nСохранять не нужно: заметка сохраняется сама, пока вы пишете.' },
      { id: 'where-files', title: 'Где лежат файлы', body: 'Каждая заметка хранится в файле `.md`, а папки в боковой панели настоящие папки на диске. Их можно открыть любым редактором, а в **Настройки → Данные** указать другую папку, например хранилище Obsidian.\n\nЗаметку можно открыть, перетащив её файл из Finder в окно Monos: откроется та заметка, что лежит в папке заметок.\n\nСлужебные файлы Monos (шаблоны, сохранённые поиски, история правок агента) лежат в скрытой папке `.monos` рядом с заметками.\n\nЕсли удалить приложение, заметки остаются на месте: они лежат отдельными файлами, и Monos ничего не держит у себя. Вместе с приложением уходит только папка `.monos`.\n\nЗакрытая паролем заметка лежит в том же файле, но текстом в нём только шифр: открыть файл другим редактором можно, прочитать нет.' },
      { id: 'layout', title: 'Как устроено окно', body: '- **Слева**: боковая панель. В ней закреплённые, недавние и дерево папок, а внизу «Библиотека» (карта, избранное, теги, вложения, шаблоны и корзина; свойства и сохранённые поиски появляются там, когда есть хотя бы одна заметка с полями или один сохранённый поиск), терминал, синхронизация и настройки. **⌘B** прячет её.\n- **В центре**: доска со всеми заметками или открытая заметка.\n- **Внизу**: терминал для агента (только в приложении для компьютера): **⌘J**, кнопка внизу боковой панели, кнопка внизу заметки или меню с тремя точками.\n- **⌘K**: палитра команд, в ней любое действие и любая заметка по названию.\n- **Вверху**: меню приложения. В нём «Заметка», «Правка», «Формат», «Вид», «Окно» и «Справка»: те же действия, что и на странице, и галочки у того, что сейчас включено. В меню «Заметка» есть «Недавние заметки» и «Показать в Finder». В «Формат» живут жирный, курсив, зачёркнутый, код в строке, заголовки и списки. «Настройки…» открываются отдельным окном: заметки остаются на виду, а «Справка» стоит последним разделом в них.\n- **Правый клик**: в тексте заметки открывает системное меню macOS (вырезать, копировать, вставить, удалить, выделить всё). В дереве заметок и на карточках открывается меню приложения, где есть «Показать в Finder» (только в приложении для компьютера).\n- **Под иконкой в Dock**: меню с новой заметкой и недавними заметками.' },
      { id: 'device-name', title: 'Имя устройства', body: 'Имя этого компьютера видно в истории правок и в конфликтах: «на MacBook» и «на рабочем ПК» понятнее, чем «здесь» и «там». Оно нужно только для синхронизации, поэтому задаётся при подключении GitHub: **Настройки → Синхронизация → Имя устройства**. Там уже подставлено системное имя компьютера.' },
    ],
  },
  {
    id: 'writing',
    title: 'Редактор',
    summary: 'Пишите как в документе: Monos хранит текст в Markdown. Разметку можно набирать прямо в тексте.',
    items: [
      { id: 'formatting', title: 'Оформление и меню «/»', body: 'Наберите **/** в начале строки, и откроется меню блоков: заголовки, списки, чек-лист, цитата, блок кода, таблица, разделитель. ↑↓ выбирают, Enter вставляет, Esc закрывает.\n\nТо же работает разметкой:\n\n| Набрать | Получится |\n| --- | --- |\n| `#` и `##` | заголовки |\n| `-` | список |\n| `1.` | нумерованный список |\n| `[ ]` | задача |\n| `>` | цитата |\n| ```` ``` ```` | код |\n| `---` | разделитель |\n\nЖирный: **⌘B**, курсив: **⌘I**, код в строке: **⌘E**, отменить и вернуть: **⌘Z** и **⌘⇧Z**.\n\n**Что делает сохранение.** В обычном режиме заметка при первой правке записывается в едином виде: заголовки через `#`, списки через `-` и `1.`, жирный `**`, курсив `*`, разделитель `---`. **Markdown** (меню «…» внизу заметки) открывает сам файл и хранит текст как вы его написали. Заметка с HTML-тегами или комментариями сама открывается как исходный текст, чтобы теги не превратились в обычный текст. Просто открыть заметку файл не меняет.' },
      { id: 'tasks', title: 'Задачи и срок', body: 'Задачи пишутся строками `- [ ]`, отметка ставится кликом. В шапке заметки видно «X из Y задач».\n\nСрок задаётся в поле «Срок»: `2026-12-24`, `24.12.2026` или `24.12.26`, кнопки «Сегодня», «Завтра», «Через неделю» или календарь. В файле он хранится как `due: 2026-12-24`.' },
      { id: 'links', title: 'Ссылки между заметками', body: 'Наберите `[[`, и появятся подсказки по названиям. Формы: `[[Заметка]]`, `[[Заметка|подпись]]`, `[[Заметка#Заголовок]]`, `[[Папка/Заметка]]`.\n\n**⌘-клик** или **⌘Enter** открывает ссылку. Ссылка на несуществующую заметку предложит её создать. Кнопка «Связанные» под заметкой показывает все заметки, с которыми она связана, и в какую сторону идёт ссылка: «ссылка отсюда», «ссылка сюда» или «в обе стороны». Там же маленький граф (точка открывает заметку), имена, которых ещё нет в заметках, упоминания без ссылки с кнопкой «Связать» и «Показать на карте».\n\nДругие названия заметки задаются в свойстве `aliases`, по ним ссылки тоже находят её. При переименовании заметки ссылки на неё обновляются сами.' },
      { id: 'embeds', title: 'Вставки, картинки и любые файлы', body: 'Картинку можно вставить из буфера или перетащить. Monos сожмёт её в WebP и положит в папку `_attachments` рядом с заметкой. Клик по картинке переименовывает её. Ссылки обновятся.\n\nПеретащите в заметку любой файл (фильм, запись, презентацию, архив): он ляжет в ту же папку, а в тексте появится карточка с его именем. Нажатие на карточку откроет файл приложением системы: своего проигрывателя у Monos нет.\n\n`![[Заметка]]` встраивает другую заметку для чтения, `![[файл.pdf]]` показывает PDF.\n\nПуть к файлу в тексте (`/Users/…/отчёт.pdf`, `~/Документы`, `C:\\Файлы`), набранный или вставленный, становится кликабельным: ⌘/Ctrl+нажатие открывает файл приложением системы, а папку проводником. Текст при этом не меняется.\n\nЕсли файл перетащить в заметку с зажатым ⌥, он не скопируется: в текст встанет его путь, и файл останется там, где лежит.' },
      { id: 'callouts', title: 'Выноски', body: 'Цитата с типом становится цветной выноской, как в Obsidian:\n\n```\n> [!tip] Совет\n> Текст выноски\n```\n\nЗелёные: `tip`, `success`, `done`; жёлтые: `warning`, `caution`; красные: `danger`, `error`, `bug`. `[!tip]-` делает выноску свёрнутой.' },
      { id: 'properties', title: 'Поля', body: 'Поля это строки в начале файла: статус, приоритет, дата, флажок, список. «Поля» в меню «…» внизу заметки добавляет и меняет их; тип угадывается по значению.\n\nВсе поля всех заметок видны в **Библиотека → Заметки таблицей**: колонки, сортировка и фильтр, например `prop:status=done`.' },
      { id: 'tools', title: 'Фокус, оглавление, история, экспорт', body: '- **Только текст** («Структура» и кнопка рядом с ней, ⌘⇧F) убирает всё, кроме текста: колонка около 68 знаков, без панелей и счётчиков; Esc возвращает. Выбор запоминается, и следующая заметка открывается так же.\n- **Оглавление** («Структура»): список заголовков для перехода. Колонку можно сделать шире или уже, потянув за её левый край (двойной клик возвращает ширину). Кнопка в шапке заметки открывает её и прячет, а на телефоне, где панель закрывает весь экран, у панели есть ещё и крестик. Заголовки показываются без разметки, как в тексте.\n- **Markdown / визуальный редактор**: переключатель вида.\n- **История** (в меню «…» внизу заметки): прошлые версии на временной шкале по дням (сверху новые), разница с текущей и «Восстановить эту версию». Работает и для заметки, которую переименовали или перенесли. Появляется, когда заметка попала в git.\n- **Экспорт** (в меню «…» внизу заметки): Markdown, HTML, текст, PDF. YAML-шапки (теги, дата) в HTML и PDF нет. Если в заметке есть картинки или PDF, Markdown и текст скачиваются одним zip, который распаковывается в папку: файл и рядом `_attachments`.' },
      { id: 'toolbar', title: 'Панель форматирования и меню с тремя точками', body: 'В панели всё, что влезает, и по смыслу: отмена, начертание (жирный, курсив, зачёркивание), заголовки, списки, блоки (цитата, блок кода, линия) и вставка (код в строке, ссылка, таблица). Пока хватает места, всё стоит прямо в панели; по мере сужения окна редкие инструменты переезжают в меню с тремя точками справа. Настройки вида (ширина текста, интервал, размер шрифта, «Табы в заметках») живут в Настройках.\n\nВ блоке кода в панели появляется выбор языка.' },
      { id: 'lock', title: 'Пароль на заметку', body: 'В меню заметки есть «Защита паролем…». Текст шифруется (AES-256), в файле и в GitHub остаётся только шифр. Пароль спрашивается один раз за сеанс.\n\n**Восстановить забытый пароль нельзя.** Закрытые заметки не попадают в поиск и в публикацию.' },
    ],
  },
  {
    id: 'organize',
    title: 'Порядок',
    summary: 'Папки, закрепление, цвета, теги и шаблоны, чтобы нужное было под рукой.',
    items: [
      { id: 'board', title: 'Доска', body: 'Доска показывает все заметки карточками: закреплённые первыми, дальше недавно изменённые. Сверху выбирается число колонок и группировка по цвету.\n\nПравый клик по карточке: открыть, показать в дереве, скопировать путь, выбрать цвет. Цвет хранится только на этом компьютере.' },
      { id: 'tree', title: 'Папки и дерево', body: 'Правый клик в дереве (или Shift+F10): новая заметка, новая папка, закрепить, иконка и цвет, переименовать, дублировать, удалить, добавить тег.\n\nПеретаскивайте заметки в папки или в корень. **⌘-клик** выделяет несколько заметок: их можно перенести, пометить тегом или удалить вместе.' },
      { id: 'pin', title: 'Закрепление', body: 'Закреплённые заметки стоят первыми на доске и в своём разделе боковой панели. Закрепление записывается в файл (`pinned: true`), поэтому одинаково на всех устройствах.\n\nЗакрепить и открепить можно где угодно: кнопка «Закрепить» в самой заметке, правый клик по заметке в дереве, по закреплённой заметке в боковой панели или по карточке на доске. Все эти места показывают одно и то же сразу, без перезагрузки.\n\nРаздел «Закреплённые» сворачивается стрелкой у заголовка (выбор запоминается) и занимает не больше трети панели: длинный список прокручивается внутри.' },
      { id: 'favorites', title: 'Избранное', body: 'Избранное отдельно от закреплённых: закреплённые стоят первыми на доске и в панели, а избранное собрано в своём списке, **Библиотека → Избранное**. Добавить: правая кнопка на заметке в боковой панели или меню с тремя точками внизу заметки, пункт «В избранное». Звезда на строке списка убирает заметку.\n\nМетка хранится в самой заметке (свойство `monos-favorite`), поэтому едет с файлом в git на другие устройства. У закрытой паролем заметки пункта нет.' },
      { id: 'attachments', title: 'Вложения', body: '**Библиотека → Вложения**: все файлы из папок `_attachments` рядом с заметками, плиткой.\n\n- На карточке: миниатюра (у PDF первая страница, у фильма, записи и архива вид файла), имя, конец пути папки, размер, дата и заметки, где файл используется. «(по имени)» значит, что заметка называет только имя файла.\n- **Поиск** находит файл по имени, папке или названию заметки (`IMG_4021` и `img 4021` одно и то же). Фильтры: «Все», «Неиспользуемые», «Одинаковые имена», тип, папка (с поиском по списку папок), сортировка. На телефоне фильтры за кнопкой.\n- **Клик по картинке** открывает её крупно: стрелки (и клавиши ←/→) листают список, клик по картинке показывает реальный размер. У фильма, записи и архива в просмотре одна кнопка, «Открыть файл»: она открывает приложение системы. Рядом «Скопировать код вставки» для заметки.\n- **Очистка**: «Проверить неиспользуемые» выбирает все неиспользуемые файлы, «В корзину» переносит их в локальную корзину на 30 дней. После этого есть «Вернуть», а «Недавно удалённые» показывает корзину и возвращает файлы по одному. Файл, который использует заметка, сервер не удалит.\n\nСписок запоминает поиск, фильтр и место, пока приложение открыто.' },
      { id: 'tags', title: 'Теги', body: 'Теги добавляются в поле под заголовком заметки: Enter или запятая. Backspace в пустом поле убирает последний.\n\n**Библиотека → Теги**: все теги с числом заметок. Клик ищет по тегу; тег можно переименовать или убрать сразу во всех заметках.' },
      { id: 'map', title: 'Карта заметок', body: '**Библиотека → Карта** (или ⌘K и «карта») рисует все связанные заметки точками, а ссылки линиями: заметки, которые ссылаются друг на друга, стоят рядом. Нажмите на точку, чтобы открыть заметку; тяните карту, колесо мыши приближает, кнопки справа подгоняют вид.\n\nПоле поиска находит заметку по названию и гасит остальные. «Показать на карте» в связанных заметки открывает карту вокруг неё: её соседи яркие, дальние бледные. Заметки без единой ссылки скрыты, флажок «Заметки без связей» их показывает. Цвет точки это цвет заметки.' },
      { id: 'templates', title: 'Шаблоны', body: '**Библиотека → Шаблоны**. В библиотеке около 30 шаблонов: работа, знания, жизнь, планы, дневник. Лишние можно скрыть.\n\nСвой шаблон: название, папка, теги и текст. В тексте работают `{{title}}`, `{{date}}`, `{{shortDate}}`, `{{time}}`. Шаблоны хранятся в `.monos/templates.json` и синхронизируются.' },
      { id: 'quick', title: 'Быстрые заметки', body: 'Иконка буфера обмена в шапке сохраняет текст или картинку из буфера в папку «Быстрые заметки» с датой и временем в названии. Потом её можно переименовать и разложить.' },
      { id: 'trash', title: 'Корзина', body: 'Удалённая заметка попадает в корзину, а сразу после удаления есть «Отменить». В **Корзине** доступны «Восстановить» и «Удалить навсегда».\n\n**Папка уходит в корзину целиком**, вместе с заметками и картинками, и «Восстановить» возвращает её на прежнее место. Необратим только шаг «Удалить навсегда».' },
    ],
  },
  {
    id: 'search',
    title: 'Поиск',
    summary: 'Два способа: поиск по тексту всех заметок и быстрый переход по названию.',
    items: [
      { id: 'search-box', title: 'Поиск по заметкам', body: 'На доске сверху поле поиска; открыть его можно клавишей **/** или **⌘⇧F**. Ищет по названию, пути, тегам и тексту; должны найтись все слова. Фраза в кавычках ищется целиком.\n\n`#слово` в начале ищет только по тегам.' },
      { id: 'operators', title: 'Операторы', body: '| Оператор | Что делает |\n| --- | --- |\n| `body:слово` | только в тексте заметки |\n| `path:папка` | путь содержит |\n| `tag:слово` | тег содержит |\n| `updated:2026-10` | изменена в этом месяце (или дне) |\n| `prop:status=done` | свойство равно |\n| `prop:priority>=3` | сравнение: `>`, `<`, `>=`, `<=` |\n| `prop:status` | свойство есть |\n| `-tag:архив` | минус исключает (перед любым оператором) |\n\nЗначения с пробелами берите в кавычки: `path:"Рабочие проекты"`.' },
      { id: 'switcher', title: 'Переход по названию (⌘O)', body: '**⌘O** открывает список заметок: закреплённые, недавние, дальше по совпадению названия, даже с опечатками. Работают `tag:`, `folder:`, `path:`, `title:`, `created:2026-10`, `-tag:`.' },
      { id: 'palette', title: 'Палитра команд (⌘K)', body: 'Всё, что есть в меню, собрано в одном месте: новая заметка, шаблоны, теги, таблица заметок, корзина, настройки, терминал, справка. Там же заметки по названию.' },
      { id: 'saved', title: 'Сохранённые поиски', body: 'Значок закладки в поле поиска сохраняет запрос, например `tag:работа -tag:архив`. Они в **Библиотека → Сохранённые поиски**, их можно переименовать и удалить. Хранятся в `.monos`, поэтому синхронизируются.' },
    ],
  },
  {
    id: 'sync',
    title: 'Синхронизация',
    summary: 'Каждое устройство держит свою копию заметок. Они встречаются в вашем приватном репозитории GitHub. Других серверов нет.',
    items: [
      { id: 'connect', title: 'Подключить GitHub', body: '1. Создайте **приватный** репозиторий на GitHub.\n2. Создайте fine-grained токен с доступом только к нему: Permissions → Add permissions → Contents, и смените доступ с Read-only (он стоит по умолчанию) на **Read and write**: без записи заметки не отправятся.\n3. В **Настройки → Синхронизация** укажите владельца, репозиторий, ветку, токен и имя устройства.\n\nТокен хранится в связке ключей системы. Monos предупредит, если репозиторий публичный или у токена слишком много прав.' },
      { id: 'auto', title: 'Как идёт синхронизация', body: 'Кнопка «Синхронизировать» в боковой панели, плюс автосинхронизация раз в N минут (по умолчанию 15). Один круг: сохранить изменения, забрать чужие, отправить свои.\n\nПока заметка не сохранена, круг ждёт. Открытая заметка обновляется сама, если её изменили на другом устройстве. Можно включить отправку при закрытии приложения.\n\nПока окно на экране, всё видно в строке синхронизации. Когда приложение ушло в фон, macOS сообщает сама: пришли заметки, круг синхронизации не удался, появились конфликты.' },
      { id: 'note-status', title: 'Статус синхронизации в заметке', body: 'Когда подключён GitHub, под заголовком заметки рядом с датой изменения написано одно из двух:\n\n- **Синхронизировано** и время: ничего не ждёт. Нет неотправленных правок этой заметки, и на GitHub нет более новой версии. Время: последняя удачная синхронизация этого устройства.\n- **Не синхронизировано**: версия здесь и на GitHub различаются. Подсказка (наведите курсор) говорит, с какой стороны: изменена на этом устройстве и не отправлена, изменена на другом устройстве, или изменена на обоих. Следующая синхронизация, по таймеру или кнопкой «Синхронизировать», приведёт всё в порядок; если правки спорят, выбор будет за вами.\n\nЭто точное состояние из git, а не догадка по времени: если синхронизация не удалась (нет сети, конфликт), заметка остаётся «Не синхронизировано». Пока репозиторий не подключён, строки нет.' },
      { id: 'conflicts', title: 'Конфликты', body: 'Если одну заметку изменили на двух устройствах, правки в разных местах сливаются сами. Если в одном и том же месте, заметка отмечается красной точкой и открывается в режиме сравнения: для каждой части выберите версию этого устройства, другого, обе или напишите свой вариант.\n\nПоля сравниваются по одному. Если заметку удалили на одном устройстве и изменили на другом, выберите, оставить или удалить. Закрытая паролем заметка сравнивается после ввода пароля. Проигравшая версия остаётся в истории.' },
      { id: 'phone', title: 'Телефон и другие устройства', body: 'На втором компьютере стоит та же установка Monos с тем же репозиторием.\n\nС телефона в той же сети Wi-Fi можно открыть заметки этого компьютера: **Настройки → Устройства**, включить и отсканировать QR. Это удобный просмотр и правка, без терминала. Соединение не шифруется. Только для домашней сети.' },
    ],
  },
  {
    id: 'agent',
    title: 'Агент и терминал',
    summary: 'Встроенный терминал запускает CLI-агента прямо в папке заметок: он читает и правит файлы, а вы видите и принимаете его правки здесь же.',
    items: [
      { id: 'terminal', title: 'Терминал', body: 'Кнопка терминала внизу боковой панели или внизу заметки, **⌘J**. Только в приложении для компьютера.\n\nВкладки (до шести), поиск по выводу **⌘F**, перезапуск оболочки в меню «⋯». Скрытый терминал продолжает работать. Пути заметок в выводе работают как ссылки: клик открывает заметку. Правый клик в терминале открывает меню: копировать, вставить, выделить всё.' },
      { id: 'launch', title: 'Запустить агента', body: 'Палитра → «Запустить агента», или в меню заметки «Спросить агента»: терминал откроется с уже набранным вопросом про эту заметку.\n\nКакой агент запускать, выбирается в **Настройки → Агент**: Claude Code, Codex, Gemini CLI, OpenCode или своя команда. Сам агент устанавливается отдельно.' },
      { id: 'rules', title: 'Правила для агента', body: '«Добавить правила для агента» в настройках агента или в меню терминала создаёт `AGENTS.md` (как устроены заметки и что можно трогать) и `CLAUDE.md` / `GEMINI.md`, которые ссылаются на него. Файлы можно править; в списке заметок их нет.' },
      { id: 'skill', title: 'Навык для ассистентов', body: 'В папке заметок сама появляется скрытая папка `.claude/skills/monos-notes/` с навыком: как устроены заметки Monos, как создавать, связывать, переименовывать и искать их так, чтобы всё осталось в нужной разметке. Claude Code и OpenCode подхватывают его сами; правила в `AGENTS.md` отсылают к нему, поэтому прочитать его может любой агент. Файл можно править: ваша версия не перезаписывается. В списке заметок его нет. Он остаётся на этом компьютере: на каждом устройстве он создаётся сам и в синхронизацию не попадает.' },
      { id: 'review', title: 'Проверка правок агента', body: 'Перед запуском агента Monos запоминает состояние заметок. Всё, что изменилось не через Monos, получает синюю точку, а в терминале появляется кнопка «Изменения агента: N».\n\nВ проверке видна разница по каждому файлу: **Оставить** или **Откатить**, или всё сразу. Пока правки не проверены, эти файлы не уходят в синхронизацию; оставленные уходят отдельным коммитом «Agent edits».' },
    ],
  },
  {
    id: 'settings',
    title: 'Настройки и данные',
    items: [
      { id: 'look', title: 'Вид', body: 'Язык, тема (системная, светлая, тёмная и палитры Бумага, Холст, Фьорд, Лес, Индиго, Глина), шрифт (первым пунктом «Системный шрифт»: родной шрифт системы), размер интерфейса и текста в заметках.\n\n**Табы в заметках**: оставлять как есть или при сохранении заменять на 2 или 4 пробела (вложенный список выглядит одинаково везде). Табы в блоках кода остаются. Тот же выбор есть в меню с тремя точками редактора.' },
      { id: 'backup', title: 'Резервная копия', body: '**Настройки → Данные → Резервная копия**: скачать все заметки ZIP-архивом, импортировать архив (совпадающие имена переименуются, ничего не перезапишется) или распечатать все заметки одним PDF. В книгу не попадают закрытые заметки и заметки из корзины.\n\n**Импорт из других программ** (Joplin, Obsidian, Notion и другие, в виде zip): ссылки на картинки находятся заново по пути, по идентификатору Joplin (`:/id`) и по имени файла; файлы кладутся в `_attachments` рядом с заметкой. В итоговой строке написано, сколько ссылок исправлено и сколько картинок в архиве не нашлось.' },
      { id: 'folder', title: 'Другая папка заметок', body: 'В **Настройки → Данные → «Выбрать папку…»** можно указать любую папку с Markdown. Файлы не переносятся. Monos просто начинает работать с новой папкой после перезапуска.' },
      { id: 'advanced', title: 'Дополнительно', body: '- **Публикация сайтом**: статические HTML-страницы в выбранную папку; ничего не загружается, закрытые заметки пропускаются.\n- **Вложения**: неиспользуемые файлы теперь на странице «Вложения» (Прочее), здесь только ссылка на неё.\n- **Ссылки и заметки**: битые ссылки, заметки без связей, давно не открытые, копии от Dropbox/iCloud.\n- **Веб-клиппер**: расширение браузера, сохраняет страницу или выделенное заметкой.' },
      { id: 'shortcuts', title: 'Горячие клавиши', body: 'Клавиши работают в приложении для компьютера: на телефоне клавиатуры нет, и те же действия стоят в меню, панелях и палитре команд.\n\n**Везде**\n\n| Клавиши | Действие |\n| --- | --- |\n| `⌘K` | палитра команд: любое действие и заметки по названию |\n| `⌘O` | перейти к заметке по названию |\n| `⌘N` или `⌥N` | новая заметка |\n| `⌘⇧S` | синхронизировать: коммит, затем получить и отправить |\n| `⌘B` | показать или скрыть боковую панель (когда курсор не в тексте) |\n| `⌘J` или `Ctrl` и клавиша над Tab | терминал (только в приложении) |\n| `⌘,` | настройки (только в приложении) |\n| `⌘/` | справка |\n| `?` | эта таблица клавиш |\n| `⌘W` | закрыть заметку, а без заметки окно (только в приложении) |\n| `⌘A` | выделить весь текст заметки |\n| `⌃⌘F` | полный экран (только в приложении) |\n| `Esc` | закрыть меню, окно или панель поиска, выйти из режима «только текст» |\n\n**На доске**\n\n| Клавиши | Действие |\n| --- | --- |\n| `/` или `⌘⇧F` | искать по заметкам |\n\n**В заметке**\n\n| Клавиши | Действие |\n| --- | --- |\n| `⌘S` | сохранить сейчас (заметка и так сохраняется сама) |\n| `⌘P` | напечатать заметку (только в приложении) |\n| `⌘⇧F` | оставить только текст: боковая панель, панель форматирования и нижняя панель уходят, выбор запоминается, `Esc` возвращает панели |\n| `⌥S` | режим пополам: Markdown и просмотр рядом |\n| `⌥O` | показать или скрыть структуру |\n| `⌘F` | найти по тексту заметки |\n| `Enter`, `⇧Enter` | следующее и предыдущее совпадение |\n| `⌘Z`, `⌘⇧Z` | отменить, повторить |\n| `⌘B`, `⌘I`, `⌘E` | жирный, курсив, код в строке |\n| `/` в начале строки | меню блоков |\n| `[[` | подсказки названий заметок для ссылки |\n| `⌘Enter` или `⌘-клик` | открыть ссылку |\n\n**В дереве заметок**\n\n| Клавиши | Действие |\n| --- | --- |\n| `Shift+F10` | контекстное меню строки |\n| `⌘-клик` | выделить несколько заметок |\n\n**В терминале**\n\n| Клавиши | Действие |\n| --- | --- |\n| `⌘F` | поиск по выводу |\n| `Ctrl` и клавиша над Tab | скрыть терминал, не выходя из него (Ctrl+J внутри терминала уходит в оболочку как перевод строки) |' },
    ],
  },
  {
    id: 'faq',
    title: 'Вопросы и ответы',
    items: [
      { id: 'account', title: 'Нужен ли аккаунт?', body: 'Нет. Заметки лежат в файлах на вашем компьютере. GitHub нужен только для синхронизации между устройствами, и это ваш собственный приватный репозиторий.' },
      { id: 'obsidian', title: 'Можно открыть хранилище Obsidian?', body: 'Да: **Настройки → Данные → «Выбрать папку…»** и укажите папку хранилища. Ссылки `[[...]]`, вставки `![[...]]`, выноски и свойства читаются так же.' },
      { id: 'offline', title: 'Работает без интернета?', body: 'Да, всё, кроме синхронизации. Изменения отправятся при следующей синхронизации с сетью.' },
      { id: 'lost-edit', title: 'Не потеряю ли я правку при конфликте?', body: 'Нет. Monos не перезапишет правку другого устройства молча: либо сольёт их, либо покажет обе версии. Заметка с неразобранным конфликтом не отправляется. Любую прежнюю версию можно вернуть из «Истории».' },
      { id: 'sync-stuck', title: 'Синхронизация не идёт', body: '- Есть ли красная точка у заметок? Сначала разберите конфликты.\n- Есть ли непроверенные правки агента? Оставьте или откатите их.\n- В **Настройки → Синхронизация** проверьте токен: он мог истечь.' },
      { id: 'agent-missing', title: 'Агент не запускается', body: 'Monos не ставит агента сам. Установите его (например, `claude`) так, чтобы он запускался из обычного терминала, и выберите его в **Настройки → Агент**. Терминал использует ту же оболочку и PATH, что и системный.' },
      { id: 'forgot-password', title: 'Забыл пароль от заметки', body: 'Восстановить нельзя: Monos не хранит пароль и не может расшифровать заметку без него. Прежние незакрытые версии могут остаться в «Истории».' },
      { id: 'folder-delete', title: 'Удалил папку. Где она?', body: 'В **корзине**, целиком: папка помнит место, откуда её удалили, и «Восстановить» возвращает её туда же, вместе с заметками и картинками. Папку, удалённую другим редактором мимо Monos, в корзине не найти: её нет в папке заметок, и вернуть её можно только из истории репозитория на GitHub, если включена синхронизация.' },
      { id: 'phone-app', title: 'Есть приложение для телефона?', body: 'Отдельного нет. В той же сети Wi-Fi телефон открывает заметки этого компьютера через браузер, см. «Телефон и другие устройства».' },
      { id: 'import-images', title: 'После импорта не видно картинок', body: 'Импорт сам ищет картинки и переписывает ссылки, поэтому такое бывает, только если файла нет в архиве. В итоговой строке после импорта написано, сколько картинок не нашлось. Проверьте, что в архиве лежат и заметки, и папка с картинками (у Joplin это `_resources`), и повторите импорт целым архивом.' },
      { id: 'cleanup-attachments', title: 'Как убрать ненужные вложения', body: '**Библиотека → Вложения → Проверить неиспользуемые**, затем «В корзину». Файлы лежат в локальной корзине 30 дней, а кнопка «Вернуть» в уведомлении возвращает их сразу. Файл, который упоминает хоть одна заметка, остаётся.' },
      { id: 'pin-or-favorite', title: 'Чем закреплённое отличается от избранного?', body: 'Закреплённые стоят первыми на доске и в боковой панели: это то, что нужно сейчас. Избранное лежит отдельным списком в **Инструментах**: то, к чему хочется возвращаться. Заметка может быть и там, и там.' },
      { id: 'color-sync', title: 'Почему цвет заметки не виден на другом устройстве?', body: 'Цвет карточки хранится только на этом компьютере. Закрепление, теги и свойства записываются в файл и синхронизируются.' },
    ],
  },
];

const en = [
  {
    id: 'start',
    title: 'Getting started',
    summary: 'Monos keeps notes as ordinary text files on your computer. No account and no server. Syncing between devices uses your own private GitHub repository.',
    items: [
      { id: 'first-note', title: 'Your first note', body: 'Until there are notes, the board shows "Where to start": start writing, open a folder of notes, or connect sync.\n\nPress "New note" on the board. On a phone, use the «+» in the top row; on a computer, use «+ Note» in the filter bar. Start blank, with **today\'s note** (titled with the date, kept in "Daily notes"), or from a template.\n\nThere is nothing to save: a note saves itself as you type.' },
      { id: 'where-files', title: 'Where the files are', body: 'Each note is a `.md` file and the folders in the sidebar are real folders on disk. Any editor can open them, and **Settings → Data** can point Monos at an existing folder, such as an Obsidian vault.\n\nA note opens when you drag its file from Finder into the Monos window: only notes from the notes folder open.\n\nMonos keeps its own files (templates, saved searches, the agent\'s edit history) in a hidden `.monos` folder next to the notes.\n\nDeleting the app leaves the notes where they are: they are ordinary files, and Monos keeps no copy of its own. Only the `.monos` folder goes with the app.\n\nA locked note sits in the same file, but its text is cipher: another editor can open the file and cannot read it.' },
      { id: 'layout', title: 'The window', body: '- **Left**: the sidebar with pinned, recent and the folder tree; at its foot Other (map, favorites, tags, attachments, properties, saved searches, templates and trash), terminal, sync and settings. **⌘B** hides it.\n- **Middle**: the board with every note, or the open note.\n- **Bottom**: the agent terminal (desktop app only): **⌘J**, the button at the foot of the sidebar, the button at the foot of a note, or the three-dot menu.\n- **⌘K**: the command palette, for any action and any note by name.\n- **At the top**: the app menu — Note, Edit, Format, View, Window, Help. The same actions as on the page, with checkmarks for what is on. The Note menu also has Open Recent and Reveal in Finder, and Format has bold, italic, strikethrough, inline code, headings and lists. Settings open in their own window, so the notes stay in view, and Help is the last part of them.\n- **Right-click**: in the text of a note it opens the macOS system menu (cut, copy, paste, delete, select all). In the notes tree and on cards it opens the app menu, which has "Show in Finder" (desktop app only).\n- **Under the Dock icon**: a menu with a new note and the notes opened last.' },
      { id: 'device-name', title: 'Device name', body: 'This computer\'s name appears in history and in conflicts: "on MacBook" and "on work PC" say more than "here" and "there". It only matters for sync, so it is set while connecting GitHub: **Settings → Sync → Device name**, with the computer\'s own name already filled in.' },
    ],
  },
  {
    id: 'writing',
    title: 'Editor',
    summary: 'Write as in a document; Monos stores Markdown. Markdown typed into the text works too.',
    items: [
      { id: 'formatting', title: 'Formatting and the "/" menu', body: 'Type **/** at the start of a line for the block menu: headings, lists, checklist, quote, code block, table, divider. ↑↓ to pick, Enter to insert, Esc to close.\n\nMarkdown works as you type: `#` and `##` for headings, `-` for a list, `1.` numbered, `[ ]` a task, `>` a quote, ```` ``` ```` code, `---` a divider.\n\n**⌘B** bold, **⌘I** italic, **⌘E** inline code, **⌘Z** / **⌘⇧Z** undo and redo.\n\n**What saving does.** In the rich editor a note is written in one tidy form at the first edit: headings with `#`, lists with `-` and `1.`, bold `**`, italic `*`, divider `---`. **Markdown** (the "…" menu at the foot of the note) opens the file itself and keeps the text as you wrote it. A note with HTML tags or comments opens as source on its own, so the tags do not turn into plain text. Just opening a note never changes the file.' },
      { id: 'tasks', title: 'Tasks and due dates', body: '`- [ ]` lines are tasks; click to tick one. The note header shows "X of Y tasks".\n\nSet a due date in the Due field: `2026-12-24`, `24.12.2026` or `24.12.26`, the Today, Tomorrow and In a week buttons, or the calendar. The file stores it as `due: 2026-12-24`.' },
      { id: 'links', title: 'Links between notes', body: 'Type `[[` for suggestions by name. Forms: `[[Note]]`, `[[Note|label]]`, `[[Note#Heading]]`, `[[Folder/Note]]`.\n\n**⌘-click** or **⌘Enter** follows a link. A link to a missing note offers to create it. The Related button under the note shows every note it is linked with and which way the link goes: "links from here", "links to here" or "both ways". It also has a small graph (a dot opens its note), the names that no note has yet, unlinked mentions with a "Link" button, and "Show on the map".\n\nOther names for a note go in the `aliases` property and resolve links too. Renaming a note updates the links to it.' },
      { id: 'embeds', title: 'Embeds, images and any file', body: 'Paste or drop an image. Monos compresses it to WebP and keeps it in an `_attachments` folder next to the note. Click an image to rename it; links follow.\n\nDrop any file into a note — a film, a recording, a presentation, an archive: it lands in that same folder and the text gets a card with its name. A click opens the file with the application the system has for it; Monos has no player of its own.\n\n`![[Note]]` embeds another note read-only, `![[file.pdf]]` shows a PDF.\n\nA path typed or pasted into the text — `/Users/…/report.pdf`, `~/Documents`, `C:\\Files` — is clickable: Ctrl/⌘+click opens a file with its own application and a folder in the file manager. The text itself is never changed.\n\nDropping a file with ⌥ held writes its path instead of copying it: the file stays where it lies.' },
      { id: 'callouts', title: 'Callouts', body: 'A quote with a type becomes a coloured callout, as in Obsidian:\n\n```\n> [!tip] Tip\n> Callout text\n```\n\nGreen: `tip`, `success`, `done`; yellow: `warning`, `caution`; red: `danger`, `error`, `bug`. `[!tip]-` starts folded.' },
      { id: 'properties', title: 'Properties', body: 'Properties are fields at the top of the file: status, priority, a date, a checkbox, a list. The note\'s Properties panel adds and edits them; the type is guessed from the value.\n\nEvery property of every note is in **Library → Notes table**: columns, sorting and a filter such as `prop:status=done`.' },
      { id: 'tools', title: 'Focus, outline, history, export', body: '- **Focus mode** hides everything but the text; Esc brings it back.\n- **Outline** ("Structure") lists the headings to jump to. Drag its left edge to make the column wider or narrower (a double click restores the width). The button in the note header opens it and hides it, and on a phone, where the panel covers the screen, the panel has a cross of its own. Headings show without markup, as in the text.\n- **Markdown / rich editor** switches the view.\n- **History** (in the «…» menu at the foot of the note) shows earlier versions on a timeline by day (newest on top), the difference from now and "Restore this version". It also works for a note that was renamed or moved. It appears once the note is in git.\n- **Export** (in the «…» menu at the foot of the note): Markdown, HTML, plain text, PDF. The YAML header (tags, date) stays out of HTML and PDF. When the note has pictures or PDFs, Markdown and text come as one zip that unpacks into a folder: the file with `_attachments` beside it.' },
      { id: 'toolbar', title: 'The formatting bar and the three-dot menu', body: 'Everything that fits stands right in the bar, and by meaning: undo, style (bold, italic, strikethrough), headings, lists, blocks (quote, code block, rule) and insertions (inline code, link, table). As the window narrows the rarer tools move into the three-dot menu on the right. The view settings (text width, line spacing, font size, "Tabs in notes") live in Settings.\n\nInside a code block the bar shows a language choice.' },
      { id: 'lock', title: 'A password on a note', body: 'The note menu has "Password protection…". The text is encrypted (AES-256); the file and GitHub hold only the cipher. The passphrase is asked once per session.\n\n**A forgotten passphrase cannot be recovered.** Locked notes stay out of search and publishing.' },
    ],
  },
  {
    id: 'organize',
    title: 'Organising',
    summary: 'Folders, pins, colours, tags and templates keep what matters close.',
    items: [
      { id: 'board', title: 'The board', body: 'The board shows every note as a card: pinned first, then the most recently changed. At the top: the number of columns and grouping by colour.\n\nRight-click a card to open it, reveal it in the tree, copy its path or pick a colour. The colour is kept on this computer only.' },
      { id: 'tree', title: 'Folders and the tree', body: 'Right-click in the tree (or Shift+F10): new note, new folder, pin, icon and colour, rename, duplicate, delete, add a tag.\n\nDrag notes into folders or to the root. **⌘-click** selects several notes to move, tag or delete together.' },
      { id: 'pin', title: 'Pinning', body: 'Pinned notes come first on the board and in their own sidebar section. The pin is written to the file (`pinned: true`), so it is the same on every device.\n\nYou can pin and unpin from anywhere: the Pin button in the note, a right click on a note in the tree, on a pinned note in the sidebar, or on a card on the board. All of these show the same thing at once, with no reload.\n\nThe Pinned section folds with the arrow beside its title (the choice is remembered) and takes a third of the panel at most: a long list scrolls inside.' },
      { id: 'favorites', title: 'Favorites', body: 'Favorites are apart from pinned notes: pinned ones come first on the board and in the sidebar, while favorites have their own list, **Library → Favorites**. To add one: right-click a note in the sidebar, or use the three-dot menu at the foot of the note, and pick "Add to favorites". The star on a row of the list removes the note.\n\nThe mark lives in the note itself (the `monos-favorite` property), so it travels with the file through git to your other devices. A password-locked note has no such item.' },
      { id: 'attachments', title: 'Attachments', body: '**Library → Attachments**: every file from the `_attachments` folders beside the notes, as tiles.\n\n- On a card: a thumbnail (the first page for a PDF; the kind of file for a film, a recording or an archive), the name, the end of the folder path, size, date and the notes that use the file. "(by name)" means the note only writes the file\'s name.\n- **Search** finds a file by name, folder or note title (`IMG_4021` and `img 4021` are the same). Filters: All, Unused, Same name, type, folder (with a search in the folder list), sort. On a phone the filters wait behind a button.\n- **A click on a picture** shows it large: arrows (and the ←/→ keys) walk through the list, a click on the picture shows the real size. A film, a recording and an archive have one button in the viewer, "Open file", which opens the application of the system. Next to it "Copy embed code" for a note.\n- **Cleanup**: "Review unused" selects every unused file, "Move to trash" sends them to a local trash for 30 days. Right after that there is Undo, and "Recently removed" shows the trash and brings files back one by one. A file that a note uses is never removed by the server.\n\nThe list remembers the search, the filter and the place while the app is open.' },
      { id: 'tags', title: 'Tags', body: 'Add tags in the field under the note title: Enter or a comma. Backspace in the empty field removes the last one.\n\n**Library → Tags** lists every tag with its note count. Click to search by tag; rename or remove a tag across all notes at once.' },
      { id: 'map', title: 'Map of notes', body: '**Library → Map** (or ⌘K and "map") draws every linked note as a dot and every link as a line: notes that link to each other sit close. Click a dot to open its note; drag the map, scroll to zoom, the buttons on the right fit the view.\n\nThe search finds a note by name and dims the rest. "Show on the map" in a note\'s Related opens the map around it: its neighbours are clear, the far ones faint. Notes without a single link are hidden; the "Notes without links" box shows them. A dot has the note\'s colour.' },
      { id: 'templates', title: 'Templates', body: '**Library → Templates**. The library has about 30 templates: work, knowledge, life, planning, journal. Hide the ones you don\'t need.\n\nA template of your own has a name, folder, tags and text. The text can use `{{title}}`, `{{date}}`, `{{shortDate}}`, `{{time}}`. Templates live in `.monos/templates.json` and sync.' },
      { id: 'quick', title: 'Quick notes', body: 'The clipboard icon in the header saves the clipboard\'s text or image to "Quick notes", named with the date and time. Rename and file it later.' },
      { id: 'trash', title: 'Trash', body: 'A deleted note goes to the trash, with Undo right after. The **Trash** has Restore and Delete forever.\n\n**Deleting a folder takes the whole folder to the trash**, notes and pictures together, and Restore brings it back where it was. **Delete forever** in the trash is the only step that cannot be undone.' },
    ],
  },
  {
    id: 'search',
    title: 'Search',
    summary: 'Two ways in: search the text of every note, or jump to a note by name.',
    items: [
      { id: 'search-box', title: 'Searching notes', body: 'On the board: the search field at the top, **/** or **⌘⇧F**. It searches names, paths, tags and text; every word must match. A phrase in quotes is matched whole.\n\n`#word` at the start searches tags only.' },
      { id: 'operators', title: 'Operators', body: '| Operator | Meaning |\n| --- | --- |\n| `body:word` | only in the note text |\n| `path:folder` | path contains |\n| `tag:word` | a tag contains |\n| `updated:2026-10` | changed that month (or day) |\n| `prop:status=done` | property equals |\n| `prop:priority>=3` | compare: `>`, `<`, `>=`, `<=` |\n| `prop:status` | has the property |\n| `-tag:archive` | a minus excludes (before any operator) |\n\nValues with spaces go in quotes: `path:"Work projects"`.' },
      { id: 'switcher', title: 'Jump to a note (⌘O)', body: '**⌘O** lists notes: pinned, recent, then by name match, typos included. It understands `tag:`, `folder:`, `path:`, `title:`, `created:2026-10` and `-tag:`.' },
      { id: 'palette', title: 'Command palette (⌘K)', body: 'Everything in the menus, in one place: new note, templates, tags, notes table, trash, settings, terminal, help. Notes by name too.' },
      { id: 'saved', title: 'Saved searches', body: 'The bookmark icon in the search field saves a query such as `tag:work -tag:archive`. Find them in **Library → Saved searches** to rename or delete. They live in `.monos` and sync.' },
    ],
  },
  {
    id: 'sync',
    title: 'Sync',
    summary: 'Every device keeps its own copy of the notes. The copies meet in your private GitHub repository; there is no other server.',
    items: [
      { id: 'connect', title: 'Connect GitHub', body: '1. Create a **private** repository on GitHub.\n2. Create a fine-grained token with access to that repository only: Permissions → Add permissions → Contents, then change its access from Read-only (the default) to **Read and write**: without write access the notes cannot be sent.\n3. In **Settings → Sync** enter the owner, repository, branch, token and device name.\n\nThe token is kept in the system keychain. Monos warns if the repository is public or the token can do too much.' },
      { id: 'auto', title: 'How sync runs', body: '"Sync now" in the sidebar, plus auto-sync every N minutes (15 by default). One round commits your changes, fetches the others\', and pushes yours.\n\nA round waits while a note is unsaved. An open note refreshes itself when another device changed it. Upload on quit can be turned on.\n\nWhile the window is on screen, the sync row says everything. When the app is in the background, macOS says it instead: notes arrived, a sync round failed, conflicts appeared.' },
      { id: 'note-status', title: 'The sync status in a note', body: 'With GitHub connected, the line under a note\'s title, beside its modified date, says one of two things:\n\n- **Synced** and a time: nothing waits. There is no unsent edit of this note and GitHub has no newer version. The time is this device\'s last successful sync.\n- **Not synced**: the version here and the one on GitHub differ. The tooltip (hover) says on which side: changed on this device and not sent, changed on another device, or changed on both. The next sync, by the timer or with the Sync button, sets it right; if the edits clash, you choose.\n\nThis is git\'s own state, not a guess from times: if a sync fails (no network, a conflict) the note stays "Not synced". Without a connected repository there is no line.' },
      { id: 'conflicts', title: 'Conflicts', body: 'When two devices change the same note, edits in different places merge by themselves. Edits to the same place mark the note with a red dot and open it side by side: for each part, keep this device\'s version, the other\'s, both, or write your own.\n\nProperties are compared field by field. Deleted on one device but changed on the other: choose keep or delete. A locked note is compared after you enter its passphrase. The losing version stays in history.' },
      { id: 'phone', title: 'Phone and other devices', body: 'A second computer is the same Monos install with the same repository.\n\nA phone on the same Wi-Fi can open this computer\'s notes: **Settings → Devices**, turn it on and scan the QR. It is for reading and editing, without the terminal. The connection is unencrypted, so keep it to your home network.' },
    ],
  },
  {
    id: 'agent',
    title: 'Agent and terminal',
    summary: 'The built-in terminal runs a CLI agent right in the notes folder: it reads and edits files, and you see and accept its edits here.',
    items: [
      { id: 'terminal', title: 'Terminal', body: 'The terminal button at the foot of the sidebar or of the note, **⌘J**. Desktop app only.\n\nTabs (up to six), search the output with **⌘F**, restart the shell from the "⋯" menu. A hidden terminal keeps running. Note paths in the output are links: click to open the note. A right-click in the terminal opens a menu: copy, paste, select all.' },
      { id: 'launch', title: 'Start the agent', body: 'Palette → "Start the agent", or "Ask the agent" in the note menu: the terminal opens with a question about the note already typed.\n\nPick the agent in **Settings → Agent**: Claude Code, Codex, Gemini CLI, OpenCode or a command of your own. The agent itself is installed separately.' },
      { id: 'rules', title: 'Rules for the agent', body: '"Add rules for the agent" in the agent settings or the terminal menu writes `AGENTS.md` (how the notes are laid out and what may be touched) plus `CLAUDE.md` / `GEMINI.md` that point to it. Edit them freely; they don\'t appear among notes.' },
      { id: 'skill', title: 'Skill for assistants', body: 'A hidden `.claude/skills/monos-notes/` folder with a skill appears in the notes folder by itself: how Monos notes are laid out and how to create, link, rename and find them while keeping the markup right. Claude Code and OpenCode load it on their own; the rules in `AGENTS.md` point to it, so any agent can read it. You may edit the file: your version is never overwritten. It is not among the notes. It stays on this computer: every device makes its own, and it never goes into sync.' },
      { id: 'review', title: 'Reviewing the agent\'s edits', body: 'Before the agent starts, Monos records the state of the notes. Anything changed outside Monos gets a blue dot, and the terminal shows an "Agent changes: N" button.\n\nThe review shows each file\'s difference: **Keep** or **Revert**, one by one or all at once. Unreviewed files are held back from sync; kept ones go out in their own "Agent edits" commit.' },
    ],
  },
  {
    id: 'settings',
    title: 'Settings and data',
    items: [
      { id: 'look', title: 'Appearance', body: 'Language, theme (system, light, dark and the Washi, Canvas, Fjord, Grove, Indigo and Clay palettes), font ("System font" comes first: the system\'s own), interface size and text size in notes.\n\n**Tabs in notes**: keep them, or save them as 2 or 4 spaces (a nested list looks the same everywhere). Tabs inside code blocks stay. The same choice is in the editor\'s three-dot menu.' },
      { id: 'backup', title: 'Backup', body: '**Settings → Data → Backup**: download every note as a ZIP, import a ZIP (clashing names are renamed, nothing is overwritten), or print every note as one PDF. Locked notes and notes in the trash are left out of the book.\n\n**Importing from other apps** (Joplin, Obsidian, Notion and others, as a zip): picture links are found again by path, by Joplin\'s id (`:/id`) and by file name; files go into `_attachments` beside the note. The result line says how many links were repaired and how many pictures the archive lacked.' },
      { id: 'folder', title: 'Another notes folder', body: '**Settings → Data → «Choose folder…»** can point at any folder of Markdown. Nothing is moved; Monos works from the new folder after a restart.' },
      { id: 'advanced', title: 'Advanced', body: '- **Publish as a website**: static HTML pages into a folder you choose; nothing is uploaded and locked notes are skipped.\n- **Attachments**: the unused files now live on the Attachments page (Other); here is only a link to it.\n- **Links and notes**: broken links, notes with no links, notes untouched for long, Dropbox/iCloud copies.\n- **Web clipper**: a browser extension that saves a page or a selection as a note.' },
      { id: 'shortcuts', title: 'Keyboard shortcuts', body: 'Keys work in the desktop app: a phone has no keyboard, and the same actions sit in the menus, the panels and the command palette.\n\n**Everywhere**\n\n| Keys | Action |\n| --- | --- |\n| `⌘K` | command palette: any action, and notes by name |\n| `⌘O` | jump to a note by name |\n| `⌘N` or `⌥N` | new note |\n| `⌘⇧S` | sync: commit, then receive and send |\n| `⌘B` | show or hide the sidebar (when the caret is not in text) |\n| `⌘J` or `Ctrl` and the key above Tab | terminal (desktop app only) |\n| `⌘,` | settings (desktop app only) |\n| `⌘/` | help |\n| `?` | this table of keys |\n| `⌘W` | close the note, or the window when no note is open (desktop app only) |\n| `⌘A` | select the whole text of the note |\n| `⌃⌘F` | full screen (desktop app only) |\n| `Esc` | close a menu, window or find panel, leave text-only mode |\n\n**On the board**\n\n| Keys | Action |\n| --- | --- |\n| `/` or `⌘⇧F` | search notes |\n\n**In a note**\n\n| Keys | Action |\n| --- | --- |\n| `⌘S` | save now (a note also saves itself) |\n| `⌘P` | print the note (desktop app only) |\n| `⌘⇧F` | leave only the text: the sidebar, the formatting bar and the footer go, the choice is remembered, `Esc` brings them back |\n| `⌥S` | split mode: Markdown and preview side by side |\n| `⌥O` | show or hide outline |\n| `⌘F` | find in the text of the note |\n| `Enter`, `⇧Enter` | next and previous match |\n| `⌘Z`, `⌘⇧Z` | undo, redo |\n| `⌘B`, `⌘I`, `⌘E` | bold, italic, code in the line |\n| `/` at the start of a line | block menu |\n| `[[` | suggestions of note names for a link |\n| `⌘Enter` or `⌘-click` | follow a link |\n\n**In the notes tree**\n\n| Keys | Action |\n| --- | --- |\n| `Shift+F10` | context menu of the row |\n| `⌘-click` | select several notes |\n\n**In the terminal**\n\n| Keys | Action |\n| --- | --- |\n| `⌘F` | search the output |\n| `Ctrl` and the key above Tab | hide the terminal without leaving it (Ctrl+J inside a terminal goes to the shell as a newline) |' },
    ],
  },
  {
    id: 'faq',
    title: 'FAQ',
    items: [
      { id: 'account', title: 'Do I need an account?', body: 'No. Notes are files on your computer. GitHub is only for syncing devices, and it is your own private repository.' },
      { id: 'obsidian', title: 'Can I open an Obsidian vault?', body: 'Yes: **Settings → Data → «Choose folder…»** and choose the vault. `[[...]]` links, `![[...]]` embeds, callouts and properties read the same.' },
      { id: 'offline', title: 'Does it work offline?', body: 'Yes, everything but sync. Changes go out at the next sync with a connection.' },
      { id: 'lost-edit', title: 'Can a conflict lose my edit?', body: 'No. Monos never silently overwrites another device\'s edit: it merges them or shows both. A note with an unresolved conflict is not pushed. Any earlier version can be restored from History.' },
      { id: 'sync-stuck', title: 'Sync is stuck', body: '- Do notes have a red dot? Resolve the conflicts first.\n- Are there unreviewed agent edits? Keep or revert them.\n- Check the token in **Settings → Sync**; it may have expired.' },
      { id: 'agent-missing', title: 'The agent won\'t start', body: 'Monos doesn\'t install the agent. Install it (for example `claude`) so it runs from an ordinary terminal, and choose it in **Settings → Agent**. The built-in terminal uses the same shell and PATH as the system one.' },
      { id: 'forgot-password', title: 'I forgot a note\'s passphrase', body: 'It cannot be recovered: Monos does not store the passphrase and cannot decrypt the note without it. Earlier unlocked versions may still be in History.' },
      { id: 'folder-delete', title: 'I deleted a folder. Where is it?', body: 'In the **Trash**, whole: the folder keeps the place it came from, and Restore puts it back there, notes and pictures together. A folder deleted by another editor, outside Monos, is gone from the folder and is not in the trash; with sync on, it can still be recovered from the repository\'s history on GitHub.' },
      { id: 'phone-app', title: 'Is there a phone app?', body: 'Not a separate one. On the same Wi-Fi a phone opens this computer\'s notes in the browser; see "Phone and other devices".' },
      { id: 'import-images', title: 'Pictures are missing after an import', body: 'The import finds the pictures itself and rewrites the links, so this only happens when the file is not in the archive. The result line after the import says how many pictures were not found. Check that the archive holds both the notes and the folder with the pictures (Joplin\'s is `_resources`), and import the whole archive again.' },
      { id: 'cleanup-attachments', title: 'How do I remove attachments I no longer need?', body: '**Library → Attachments → Review unused**, then "Move to trash". The files stay in a local trash for 30 days, and Undo in the notice brings them back at once. A file that even one note mentions stays.' },
      { id: 'pin-or-favorite', title: 'How is pinned different from favorite?', body: 'Pinned notes come first on the board and in the sidebar: what you need now. Favorites are a separate list in **Other**: what you want to come back to. A note can be in both.' },
      { id: 'color-sync', title: 'Why isn\'t a note\'s colour on my other device?', body: 'Card colours are kept on this computer only. Pins, tags and properties are written to the file and sync.' },
    ],
  },
];

const cloudRu = [
  {
    id: 'start',
    title: 'Начало',
    summary: 'Monos Cloud хранит ваши заметки в личном облачном хранилище. Открывайте их с компьютера, планшета или телефона через один аккаунт.',
    items: [
      { id: 'first-note', title: 'Первая заметка', body: 'Пока заметок нет, на доске экран «С чего начать». Нажмите «Новая заметка» на доске, кнопку «+ Заметка» внизу на телефоне или «+ Заметка» в строке фильтров на компьютере.\n\nСохранять вручную не нужно: заметка сохраняется сама, пока вы пишете.' },
      { id: 'where-notes', title: 'Где хранятся заметки', body: 'Заметки и вложения лежат в вашем личном облачном хранилище, привязанном к аккаунту. Каждая заметка остаётся обычным Markdown с шапкой свойств.\n\nЕсли хотите забрать копию к себе или перенести заметки в настольную версию, скачайте архив в **Настройки → Данные → Экспорт ZIP архива**.' },
      { id: 'layout', title: 'Как устроено окно', body: '- **Слева**: боковая панель с меню аккаунта (настройки, входящие, выход), поиском, кнопкой новой заметки, быстрыми разделами («Главная», «Входящие», «Задачи», «Общие»), закреплёнными, деревом папок и «Библиотекой». **⌘B** или **[** скрывает и открывает её.\n- **В центре**: доска с карточками заметок или открытый редактор со свойствами под заголовком.\n- **В шапке заметки**: хлебные крошки папки, статус сохранения, комментарии, структура и меню «…».\n- **⌘K**: палитра команд для быстрого перехода к любому разделу и заметке.' },
    ],
  },
  {
    id: 'writing',
    title: 'Редактор',
    summary: 'Пишите как в документе: под капотом обычный Markdown, и его всегда можно открыть целиком.',
    items: [
      { id: 'formatting', title: 'Оформление и меню «/»', body: 'Наберите **/** в начале строки, чтобы вставить заголовок, список, чек-лист, цитату, блок кода, таблицу или разделитель.\n\nЖирный: **⌘B**, курсив: **⌘I**, код в строке: **⌘E**, отменить и повторить: **⌘Z** и **⌘⇧Z**.\n\nКнопка **Markdown** вверху заметки переключает между визуальным редактором и исходным текстом с шапкой свойств.' },
      { id: 'tasks', title: 'Задачи и срок', body: 'Задачи пишутся строками `- [ ]` и отмечаются кликом. В шапке заметки видно прогресс («X из Y задач»).\n\nСрок задаётся в нижней панели кнопкой «Срок»: вручную, быстрыми вариантами («Сегодня», «Завтра», «Через неделю») или через календарь.' },
      { id: 'links', title: 'Ссылки между заметками', body: 'Наберите `[[`, чтобы выбрать другую заметку из списка. Поддерживаются `[[Заметка]]`, `[[Заметка|подпись]]`, `[[Заметка#Заголовок]]` и `[[Папка/Заметка]]`.\n\nПри переименовании заметки ссылки на неё обновляются автоматически. Кнопка «Связанные» показывает входящие, исходящие ссылки и упоминания без ссылки.' },
      { id: 'attachments', title: 'Картинки и файлы', body: 'Перетащите картинку или вставьте её из буфера обмена: она загрузится в облачное хранилище и появится в тексте. Остальные файлы (PDF, архивы, аудио, видео) также сохраняются рядом с заметкой и доступны на экране **Библиотека → Вложения**.' },
      { id: 'callouts', title: 'Выноски и свойства', body: 'Цитата с типом превращается в выноску: `> [!tip] Совет`, `> [!warning] Внимание`, `> [!danger] Важно`.\n\nПользовательские поля (статус, приоритет, ответственный) редактируются через «Поля» в меню «…» внизу заметки и собираются в **Библиотека → Заметки таблицей**.' },
      { id: 'tools', title: 'Фокус, структура, история, экспорт', body: '- **Только текст** (⌘⇧F) убирает панели и оставляет только страницу для письма; Esc возвращает интерфейс.\n- **Структура** открывает список заголовков для быстрого перехода.\n- **История** в меню «…» хранит прошлые версии заметки и позволяет восстановить любую из них.\n- **Экспорт** сохраняет заметку в Markdown, HTML, текст или PDF.' },
      { id: 'lock', title: 'Пароль на заметку', body: 'В меню «…» есть пункт «Защита паролем…». Текст шифруется (AES-256-GCM); без пароля заметка не попадает в поиск, в экспорт и не доступна AI-агентам по MCP.\n\n**Забытый пароль восстановить нельзя**: сервер не хранит его в открытом виде.' },
    ],
  },
  {
    id: 'organize',
    title: 'Порядок',
    summary: 'Папки, закрепление, избранное, цвета карточек, теги и шаблоны.',
    items: [
      { id: 'board', title: 'Доска и фильтры', body: 'Доска показывает закреплённые заметки сверху, затем недавно изменённые. Можно менять число колонок, группировать по цвету или папке и фильтровать по тегам.' },
      { id: 'pin-fav', title: 'Закреплённые и избранное', body: 'Закреплённые заметки всегда на виду сверху доски и вверху боковой панели. Избранное собирается отдельным списком в **Библиотека → Избранное**.' },
      { id: 'tags-map', title: 'Теги и карта заметок', body: 'В **Библиотека → Теги** можно найти, переименовать или удалить любой тег во всех заметках сразу.\n\n**Библиотека → Карта** рисует граф связей между заметками: нажмите на точку, чтобы открыть заметку.' },
      { id: 'templates', title: 'Шаблоны', body: 'В **Библиотека → Шаблоны** доступна библиотека готовых структур и ваши собственные шаблоны с подстановками `{{title}}`, `{{date}}`, `{{shortDate}}`, `{{time}}`.' },
      { id: 'trash', title: 'Корзина', body: 'Удалённая заметка попадает в **Библиотека → Корзина**, а внизу появляется уведомление с кнопкой «Отменить». Само ничего не исчезает: заметка удаляется окончательно только по нажатию «Удалить навсегда».' },
    ],
  },
  {
    id: 'search',
    title: 'Поиск',
    summary: 'Быстрый поиск по тексту всех заметок и мгновенный переход по названию.',
    items: [
      { id: 'search-box', title: 'Поиск и операторы', body: 'Строка поиска вверху ищет по заголовкам, папкам, тегам и тексту. Поддерживаются `tag:слово`, `path:папка`, `prop:status=done`, `is:pinned`, `is:favorite` и исключение через минус `-tag:архив`.' },
      { id: 'palette', title: 'Палитра команд и переход', body: '**⌘O** открывает быстрый переход к заметке по названию, **⌘K** открывает палитру команд с действиями, разделами и заметками. Сохранить частый запрос можно значком закладки прямо в поле поиска.' },
    ],
  },
  {
    id: 'mcp',
    title: 'MCP для AI-агентов',
    summary: 'Подключите внешнего AI-ассистента к вашему облачному хранилищу по личному токену.',
    items: [
      { id: 'setup', title: 'Как включить MCP', body: 'Откройте **Настройки → MCP** и включите «Разрешить подключения по MCP». Сервер создаст Bearer-токен и покажет его один раз: сразу скопируйте его в ваш клиент.\n\nЕсли токен потерян или скомпрометирован, выпустите новый в том же разделе. При сбросе пароля аккаунта MCP-токен отключается автоматически.' },
      { id: 'limits', title: 'Границы доступа', body: 'Токен работает только с вашими обычными заметками (поиск, чтение, создание, правка, перенос в корзину, дерево папок, обратные ссылки). Защищённые паролем заметки всегда недоступны для MCP.' },
    ],
  },
  {
    id: 'settings',
    title: 'Настройки и данные',
    items: [
      { id: 'look', title: 'Внешний вид', body: 'В **Настройки → Внешний вид** выбираются язык (русский и английский), светлая/тёмная/системная тема, цветовая палитра (Бумага, Холст, Фьорд, Лес, Индиго, Глина), шрифт, размер интерфейса и ширина текста.' },
      { id: 'transfer', title: 'Экспорт и импорт (ZIP, Joplin, Evernote)', body: '**Настройки → Данные** позволяет скачать полное хранилище одним ZIP-архивом с манифестом `monos-transfer.json`, выгрузить отдельную папку в ZIP или импортировать архивы Monos `.zip`, Joplin `.jex`, Evernote `.enex` и обычные Markdown-архивы с предпросмотром перед записью.' },
      { id: 'account', title: 'Аккаунт и приглашения', body: 'Доступ в Monos Cloud работает по приглашениям. Владелец хранилища может отправить приглашение по электронной почте прямо в **Настройки → Аккаунт** или через меню аккаунта в правом верхнем углу.' },
      { id: 'shortcuts', title: 'Горячие клавиши', body: 'На компьютере работают основные сочетания (на телефоне те же действия доступны в меню и панелях).\n\n**Везде**\n\n| Клавиши | Действие |\n| --- | --- |\n| `⌘K` | палитра команд |\n| `⌘O` | перейти к заметке по названию |\n| `⌘N`, `⌥N` или `C` | новая заметка |\n| `⌘B` или `[` | скрыть или показать боковую панель |\n| `⌘,` | настройки |\n| `G` затем `H` | перейти на главную доску |\n| `G` затем `I` | перейти во входящие |\n| `G` затем `T` | перейти к задачам |\n| `G` затем `S` | перейти в настройки |\n| `⌘/` | справка |\n| `?` | эта таблица клавиш |\n| `Esc` | закрыть меню, окно или выйти из режима «только текст» |\n\n**На доске**\n\n| Клавиши | Действие |\n| --- | --- |\n| `/` или `⌘⇧F` | поиск по заметкам |\n\n**В заметке**\n\n| Клавиши | Действие |\n| --- | --- |\n| `⌘S` | сохранить сейчас |\n| `⌘⇧F` | режим «только текст» |\n| `⌥M` | начать или завершить голосовой ввод |\n| `⌥L` | переключить язык диктовки |\n| `⌥S` | режим пополам: Markdown и просмотр рядом |\n| `⌥T` | показать или скрыть панель форматирования |\n| `⌥O` | показать или скрыть структуру |\n| `⌥C` | показать или скрыть комментарии |\n| `⌘F` | найти по тексту заметки |\n| `Enter`, `⇧Enter` | следующее и предыдущее совпадение |\n| `⌘Z`, `⌘⇧Z` | отменить, повторить |\n| `⌘B`, `⌘I`, `⌘E` | жирный, курсив, код в строке |\n| `/` в начале строки | меню блоков |\n| `[[` | подсказки для ссылки на заметку |\n| `⌘Enter` или `⌘-клик` | открыть ссылку |' },
    ],
  },
  {
    id: 'faq',
    title: 'Вопросы и ответы',
    items: [
      { id: 'account', title: 'Нужен ли аккаунт?', body: 'Да: Monos Cloud хранит заметки отдельно для каждого пользователя по приглашению. Если нужен полностью автономный режим без сервера, используйте настольную версию.' },
      { id: 'transfer', title: 'Как перенести заметки с компьютера в облако?', body: 'Сделайте экспорт ZIP в настольном Monos и импортируйте архив в **Настройки → Данные → Импорт ZIP архива**. Перед записью покажется предпросмотр.' },
      { id: 'forgot-password', title: 'Забыл пароль от заметки', body: 'Восстановить пароль от отдельной заметки нельзя: текст зашифрован на клиенте и сервером не читается. Проверьте «Историю», если раньше заметка сохранялась без шифра.' },
      { id: 'phone-app', title: 'Удобно ли с телефона?', body: 'Да: интерфейс адаптирован под iPhone и Android, а страницу можно добавить на экран «Домой» через меню браузера.' },
      { id: 'pin-or-favorite', title: 'Чем закреплённые отличаются от избранного?', body: 'Закреплённые всегда стоят первыми на доске и в боковой панели. Избранное собрано отдельным списком в **Библиотека → Избранное**.' },
    ],
  },
];

const cloudEn = [
  {
    id: 'start',
    title: 'Getting started',
    summary: 'Monos Cloud keeps your notes in your personal cloud vault. Open them on desktop, tablet, or phone with one account.',
    items: [
      { id: 'first-note', title: 'First note', body: 'When the vault is empty, the board shows a starting screen. Press "New note" on the board, the "+ Note" button at the bottom on phones, or "+ Note" in the desktop toolbar.\n\nNo manual saving is needed: notes save automatically as you write.' },
      { id: 'where-notes', title: 'Where notes live', body: 'Notes and attachments live in your personal cloud vault tied to your account. Every note stays plain Markdown with frontmatter properties.\n\nTo keep a local copy or move notes to desktop Monos, export an archive from **Settings → Data → Export ZIP archive**.' },
      { id: 'layout', title: 'Around the window', body: '- **Left**: sidebar with the account menu (settings, inbox, log out), search, new note button, quick links (Home, Inbox, Tasks, Shared), pinned notes, folder tree, and Library. **⌘B** or **[** toggles it.\n- **Center**: the note board or the open editor with inline properties under the title.\n- **Note header**: folder breadcrumb, save status, comments, outline, and the "…" menu.\n- **⌘K**: command palette to jump to any screen or note.' },
    ],
  },
  {
    id: 'writing',
    title: 'Editor',
    summary: 'Write as in a calm document editor: plain Markdown sits underneath and stays one click away.',
    items: [
      { id: 'formatting', title: 'Formatting and "/" menu', body: 'Type **/** at the start of a line to insert headings, lists, checklists, quotes, code blocks, tables, or dividers.\n\nBold: **⌘B**, italic: **⌘I**, inline code: **⌘E**, undo and redo: **⌘Z** and **⌘⇧Z**.\n\nThe **Markdown** button at the top of the note switches between the rich editor and raw source with frontmatter.' },
      { id: 'tasks', title: 'Tasks and due dates', body: 'Write tasks as `- [ ]` and check them off with a click. The note header shows progress ("X of Y tasks").\n\nSet a due date from the bottom bar with "Due": type a date, pick a quick button ("Today", "Tomorrow", "In a week"), or open the calendar.' },
      { id: 'links', title: 'Links between notes', body: 'Type `[[` to search note titles. Supports `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, and `[[Folder/Note]]`.\n\nRenaming a note updates links to it automatically. The "Related" button shows backlinks, outgoing links, and unlinked mentions.' },
      { id: 'attachments', title: 'Images and files', body: 'Drop an image or paste from the clipboard to upload it into your cloud vault and embed it in the note. Other files (PDFs, archives, audio, video) are stored beside the note and listed under **Library → Attachments**.' },
      { id: 'callouts', title: 'Callouts and properties', body: 'Quotes with a type render as callouts: `> [!tip] Tip`, `> [!warning] Warning`, `> [!danger] Important`.\n\nCustom properties (status, priority, owner) live under "Properties" in the note\'s "…" menu and appear in **Library → Notes table**.' },
      { id: 'tools', title: 'Focus, outline, history, export', body: '- **Text only** (⌘⇧F) hides all chrome and leaves only the writing column; Esc brings the interface back.\n- **Outline** lists headings for quick navigation.\n- **History** in the "…" menu keeps earlier versions and lets you restore any of them.\n- **Export** downloads the note as Markdown, HTML, plain text, or PDF.' },
      { id: 'lock', title: 'Password-protected notes', body: 'Open the "…" menu and pick "Password protection…". Content is encrypted (AES-256-GCM); locked notes stay excluded from search, export, and MCP agents.\n\n**A forgotten passphrase cannot be recovered**: the server never stores it in plain text.' },
    ],
  },
  {
    id: 'organize',
    title: 'Organizing',
    summary: 'Folders, pins, favorites, note colors, tags, and templates.',
    items: [
      { id: 'board', title: 'Board and filters', body: 'The board shows pinned notes first, then recently updated notes. Switch column count, group by color or folder, and filter by tags.' },
      { id: 'pin-fav', title: 'Pinned and favorites', body: 'Pinned notes stay at the top of the board and sidebar. Favorites live in their own list under **Library → Favorites**.' },
      { id: 'tags-map', title: 'Tags and note map', body: 'Under **Library → Tags**, find, rename, or remove any tag across all notes at once.\n\n**Library → Map** draws the link graph between your notes; click a node to open it.' },
      { id: 'templates', title: 'Templates', body: '**Library → Templates** holds built-in structures and your custom templates with `{{title}}`, `{{date}}`, `{{shortDate}}`, and `{{time}}` placeholders.' },
      { id: 'trash', title: 'Trash', body: 'Deleted notes move to **Library → Trash**, with an Undo toast right after deletion. Nothing expires automatically: a note leaves only when you press "Delete forever".' },
    ],
  },
  {
    id: 'search',
    title: 'Search',
    summary: 'Full-text search across notes plus fast jump-to-title navigation.',
    items: [
      { id: 'search-box', title: 'Search and operators', body: 'The top search field matches titles, folders, tags, and bodies. Supports `tag:word`, `path:folder`, `prop:status=done`, `is:pinned`, `is:favorite`, and negation like `-tag:archive`.' },
      { id: 'palette', title: 'Command palette and quick open', body: '**⌘O** jumps straight to a note by title; **⌘K** opens the command palette for actions, views, and notes. Save a query with the bookmark icon inside the search field.' },
    ],
  },
  {
    id: 'mcp',
    title: 'MCP for AI agents',
    summary: 'Connect an external AI assistant to your cloud vault with a personal token.',
    items: [
      { id: 'setup', title: 'How to enable MCP', body: 'Open **Settings → MCP** and enable "Allow MCP connections". The server generates a Bearer token and shows it once: copy it into your client right away.\n\nIf a token is lost or exposed, rotate it in the same section. Password recovery automatically disables the MCP token.' },
      { id: 'limits', title: 'Access boundaries', body: 'The token covers ordinary notes only (search, read, create, update, recoverable trash, folder tree, backlinks). Password-protected notes are always refused by MCP.' },
    ],
  },
  {
    id: 'settings',
    title: 'Settings and data',
    items: [
      { id: 'look', title: 'Appearance', body: 'Under **Settings → Appearance**, pick the interface language (English or Russian), mode (system, light, dark), palette (Washi, Canvas, Fjord, Grove, Indigo, Clay), font, interface size, and reading width.' },
      { id: 'transfer', title: 'Export and import (ZIP, Joplin, Evernote)', body: '**Settings → Data** lets you download your vault as a ZIP with a `monos-transfer.json` manifest, export a single folder to ZIP, or import Monos `.zip`, Joplin `.jex`, Evernote `.enex`, and plain Markdown ZIP archives with a preview before writing.' },
      { id: 'account', title: 'Account and invites', body: 'Monos Cloud is invite-only. The vault owner can invite someone by email from **Settings → Account** or from the account menu in the top-right corner.' },
      { id: 'shortcuts', title: 'Keyboard shortcuts', body: 'Main keyboard shortcuts on desktop (on a phone the same actions live in menus and panels).\n\n**Everywhere**\n\n| Keys | Action |\n| --- | --- |\n| `⌘K` | command palette |\n| `⌘O` | jump to a note by title |\n| `⌘N`, `⌥N` or `C` | new note |\n| `⌘B` or `[` | hide or show the sidebar |\n| `⌘,` | settings |\n| `G` then `H` | go to Home board |\n| `G` then `I` | go to Inbox |\n| `G` then `T` | go to Tasks |\n| `G` then `S` | go to Settings |\n| `⌘/` | help |\n| `?` | this shortcuts table |\n| `Esc` | close a menu, modal, or exit text-only mode |\n\n**On the board**\n\n| Keys | Action |\n| --- | --- |\n| `/` or `⌘⇧F` | search notes |\n\n**In a note**\n\n| Keys | Action |\n| --- | --- |\n| `⌘S` | save now |\n| `⌘⇧F` | text-only mode |\n| `⌥M` | start or finish voice input |\n| `⌥L` | switch dictation language |\n| `⌥S` | split mode: Markdown and preview side by side |\n| `⌥T` | show or hide formatting toolbar |\n| `⌥O` | show or hide outline |\n| `⌥C` | show or hide comments |\n| `⌘F` | find inside the note |\n| `Enter`, `⇧Enter` | next and previous match |\n| `⌘Z`, `⌘⇧Z` | undo, redo |\n| `⌘B`, `⌘I`, `⌘E` | bold, italic, inline code |\n| `/` at start of line | block menu |\n| `[[` | note link suggestions |\n| `⌘Enter` or `⌘-click` | follow a link |' },
    ],
  },
  {
    id: 'faq',
    title: 'FAQ',
    items: [
      { id: 'account', title: 'Do I need an account?', body: 'Yes: Monos Cloud isolates each user\'s notes behind an invite-only account. For an offline local-only folder without a server, use desktop Monos.' },
      { id: 'transfer', title: 'How do I move notes from desktop to Cloud?', body: 'Export a ZIP in desktop Monos, then import it under **Settings → Data → Import ZIP archive**. A preview appears before anything is written.' },
      { id: 'forgot-password', title: 'I forgot a note passphrase', body: 'A note passphrase cannot be recovered because content is encrypted and unreadable by the server without it. Check History if an unlocked version was saved earlier.' },
      { id: 'phone-app', title: 'Does it work well on a phone?', body: 'Yes: the interface adapts to iPhone and Android and can be added to the Home Screen from the browser menu.' },
      { id: 'pin-or-favorite', title: 'How is pinned different from favorite?', body: 'Pinned notes stay first on the board and sidebar. Favorites live in their own list under **Library → Favorites**.' },
    ],
  },
];

/** The Help in the given language and mode; anything but Russian reads English. */
export function helpSections(locale, mode = 'local') {
  if (mode === 'cloud') return locale === 'ru' ? cloudRu : cloudEn;
  return locale === 'ru' ? ru : en;
}
