// Capture the browser's first preference once per page. The recording selector
// is independent after initialization, including while a transcript is open.
export function pageLanguage({ languages, language } = {}) {
  return /^ru(?:-|$)/i.test(languages?.[0] || language) ? 'ru' : 'en';
}

export const ui = pageLanguage(globalThis.navigator);
const pick = (en, ru) => ui === 'ru' ? ru : en;
const numbers = new Intl.NumberFormat(ui);
const forms = new Intl.PluralRules(ui);
const words = pick({ one:'word', other:'words' }, { one:'слово', few:'слова', many:'слов', other:'слова' });
const voices = pick({ one:'speaker', other:'speakers' }, { one:'голос', few:'голоса', many:'голосов', other:'голоса' });
const modelTime = ms => ms < 1000
  ? ms.toLocaleString(ui, {maximumFractionDigits:1}) + pick(' ms', ' мс')
  : (ms / 1000).toLocaleString(ui, {maximumFractionDigits:2}) + pick(' s', ' с');

export const strings = {
  title: pick('Instant Voice to Text · Transcribe audio and video in your browser', 'Instant Voice to Text · Расшифровка аудио и видео в браузере'),
  backend: pick('Processing mode', 'Режим вычислений'),
  automatic: pick('Auto · WebGPU / CPU', 'Авто · WebGPU / CPU'),
  cpuOnly: pick('CPU only · WASM', 'Только CPU · WASM'),
  theme: pick('Appearance', 'Оформление'),
  auto: pick('Auto', 'Авто'),
  system: pick('Use system theme', 'Как в системе'),
  light: pick('Light', 'Светлая'),
  lightTheme: pick('Light theme', 'Светлая тема'),
  dark: pick('Dark', 'Тёмная'),
  darkTheme: pick('Dark theme', 'Тёмная тема'),
  heading: pick('Audio to text', 'Аудио в текст'),
  audio: pick('Audio', 'Аудио'),
  text: pick('text', 'текст'),
  dropHint: pick('Drop audio or video anywhere on this page.', 'Перетащите аудио или видео в любое место страницы.'),
  startHint: pick('Transcription starts automatically.', 'Распознавание начнётся автоматически.'),
  language: pick('Audio language', 'Язык записи'),
  browse: pick('Choose file', 'Выбрать файл'),
  prepare: pick('Download now', 'Скачать заранее'),
  cancel: pick('Cancel', 'Отменить'),
  close: pick('Close', 'Закрыть'),
  saved: pick('Models saved in this browser', 'Модели в кеше браузера'),
  session: pick('Models available until you close this page', 'Модели доступны до закрытия страницы'),
  connecting: pick('Connecting…', 'Подключение…'),
  verifying: pick('Verifying model…', 'Проверяем модель…'),
  cached: pick('Verifying saved model…', 'Проверяем модель из кеша…'),
  downloaded: pick('Verifying downloaded model…', 'Проверяем загруженную модель…'),
  loading: pick('Starting model…', 'Запускаем модель…'),
  forget: pick('Remove saved model', 'Удалить пакет из кеша'),
  forgetError: pick('Could not remove the saved model from this browser.', 'Не удалось удалить пакет из кеша браузера.'),
  mb: pick(' MB', ' МБ'),
  hour: pick('1 hour', '1 час'),
  example: pick('Transcribe sample', 'Распознать пример'),
  readExample: pick('Opening the one-hour example…', 'Читаем часовой пример…'),
  readAudio: pick('Opening audio…', 'Читаем запись…'),
  extracting: pick('Extracting audio', 'Извлекаем звук'),
  waiting: pick('Text will appear as the audio is transcribed.', 'Текст появится по мере распознавания.'),
  gpuUnavailable: pick('CPU · WebGPU unavailable', 'CPU · WebGPU недоступен'),
  cpuThreads: pick('CPU threads — ', 'Потоков CPU — '),
  processing: pick('Model speed', 'Скорость модели'),
  rateHint: pick('Audio duration divided by time spent running the speech model. Downloads and audio preparation are excluded.',
    'Длительность аудио, делённая на время работы модели. Загрузка и подготовка аудио не учитываются.'),
  transcribing: pick('Transcribing', 'Распознаём'),
  of: pick(' of ', ' из '),
  done: pick('Done', 'Готово'),
  computeTime(ms) {
    if (!(ms > 0)) return [];
    const time = modelTime(ms);
    const caption = document.createElement('span');
    caption.className = 'time-caption';
    caption.textContent = pick('Model time ', ' на распознавание');
    return pick([' · ',caption,time], [' · ',time,caption]);
  },
  wordCount: count => numbers.format(count) + ' ' + words[forms.select(count)],
  speakers: pick('Speakers', 'Голоса'),
  speaker: id => pick('Speaker ', 'Участник ') + id,
  participants: pick('Speakers', 'Участники'),
  speakerTotal: pick('Number of speakers', 'Сколько участников'),
  speakerName: pick('Edit name', 'Изменить имя'),
  firstLine: pick('First line', 'Первая реплика'),
  turnAt: time => pick('Speaker at ', 'Реплика в ') + time,
  detected: n => numbers.format(n) + ' ' + voices[forms.select(n)],
  speakerTime: modelTime,
  speakerInfo: pick(
    'Speaker detection runs automatically. When several people speak, select the speaker count above the transcript to edit names or adjust the count. On first use, your browser downloads two models from Hugging Face (29.8 MB).',
    'Голоса определяются автоматически. Если говорят несколько человек, нажмите на число голосов над текстом, чтобы изменить имена или количество участников. В первый раз браузер скачает две модели с Hugging Face (29,8 МБ).'),
  forgetSpeakers: pick('Remove speaker models', 'Удалить модели голосов из кеша'),
  detecting: pick('Labeling speakers', 'Разделяем по голосам'),
  closeSpeakers: pick('Close speaker list', 'Закрыть список участников'),
  editSpeakers: pick('Edit speaker names and count', 'Изменить имена и число участников'),
  editTurn: pick('Change the speaker for this line', 'Сменить автора реплики'),
  newSpeaker: pick('New speaker', 'Новый участник'),
  renameSpeaker: name => pick('Rename ', 'Переименовать «') + name + pick('', '»'),
  firstTurn: (name, time) => pick('First turn by ', 'Первая реплика — ') + name + ' · ' + time,
  showSpeakers: pick('Show names in transcript, copy and TXT', 'Показывать имена в тексте, копии и TXT'),
  speakerFailure: pick('Could not identify speakers. Your transcript is ready without names.',
    'Не удалось разделить голоса. Расшифровка готова без имён.'),
  speakerDownload: pick('Could not load speaker models from Hugging Face. Your transcript is ready without names.',
    'Не удалось загрузить модели голосов с Hugging Face. Расшифровка готова без имён.'),
  voiceCacheError: pick('Could not prepare the speaker models from Hugging Face. Speech recognition is available.',
    'Не удалось подготовить модели голосов с Hugging Face. Распознавание речи доступно.'),
  empty: pick(' · Segments without text — ', ' · Фрагментов без текста — '),
  again: pick('New file', 'Другой файл'),
  stop: pick('Stop', 'Остановить'),
  stopped: pick('Stopped', 'Остановлено'),
  progress: pick('Transcription progress', 'Распознавание'),
  player: pick('Audio player', 'Плеер'),
  back: pick('Back 10 seconds', 'Назад на 10 секунд'),
  play: pick('Play', 'Воспроизвести'),
  pause: pick('Pause', 'Пауза'),
  forward: pick('Forward 10 seconds', 'Вперёд на 10 секунд'),
  seek: pick('Playback position', 'Позиция воспроизведения'),
  goTo: pick('Go to time', 'Перейти ко времени'),
  go: pick('Go', 'Перейти'),
  timeHint: pick('Enter seconds, MM:SS or HH:MM:SS.', 'Введите секунды, ММ:СС или ЧЧ:ММ:СС.'),
  invalidTime: pick('Check the time format. Try 12:30.', 'Проверьте формат времени. Например, 12:30.'),
  pastEnd: time => pick('The recording ends at ' + time + '.', 'Запись заканчивается на ' + time + '.'),
  speed: pick('Playback speed', 'Скорость воспроизведения'),
  playbackFormat: pick('This browser can’t play this format. You can still navigate the transcript and timeline.',
    'Браузер не может воспроизвести этот формат. По тексту и шкале можно перемещаться.'),
  playbackError: pick('Could not start playback. Check browser permissions and try again.',
    'Не удалось начать воспроизведение. Проверьте разрешения браузера и повторите попытку.'),
  transcript: pick('Transcript', 'Расшифровка'),
  readHint: pick('Transcript. Select a timestamp or word to jump to it in the recording.',
    'Расшифровка. Нажмите на таймкод или слово, чтобы перейти к нему в записи.'),
  previous: pick('Previous match', 'Предыдущее совпадение'),
  next: pick('Next match', 'Следующее совпадение'),
  find: pick('Find in transcript', 'Найти в тексте'),
  search: pick('Search transcript', 'Поиск по тексту'),
  closeSearch: pick('Close search', 'Закрыть поиск'),
  clearSearch: pick('Clear search', 'Очистить поиск'),
  noHits: pick('None', 'Нет'),
  jump: pick('Jump to ', 'Перейти к '),
  follow: pick('Follow playback', 'К текущей фразе'),
  copy: pick('Copy', 'Копировать'),
  copyText: pick('Copy text with timestamps', 'Копировать текст с таймкодами'),
  saveText: pick('Save as TXT with timestamps', 'Скачать TXT с таймкодами'),
  copied: pick('Copied', 'Скопировано'),
  save: pick('Save as TXT', 'Скачать TXT'),
  privacy: pick('Files and text stay on your device', 'Файлы и текст остаются на устройстве'),
  about: pick('Models and sample audio', 'Модели и пример записи'),
  models: pick('Models', 'Модели'),
  storageInfo: pick(
    'Your browser downloads one model package from GitHub for the selected language. To work offline, open the standalone HTML file and download the model in advance. Your browser keeps up to four recent packages while space allows.',
    'Для первого распознавания браузер скачает с GitHub один пакет для выбранного языка. Для работы без сети откройте локальный HTML-файл и скачайте модель заранее. Браузер хранит до четырёх последних пакетов, пока хватает места.'),
  deviceInfo: pick(
    'Instant Voice to Text uses TinyASR GPU. In Auto mode, WebGPU processes long recordings in batches. If the GPU is unavailable, transcription continues on the CPU using WebAssembly.',
    'Instant Voice to Text работает на движке TinyASR GPU. В режиме «Авто» WebGPU обрабатывает несколько фрагментов длинной записи одновременно. Если видеокарта недоступна, распознавание продолжится на CPU через WebAssembly.'),
  code: pick('TinyASR GPU source', 'Исходный код TinyASR GPU'),
  publicDomain: pick('Public domain in the US', 'Общественное достояние в США'),
  credits: {
    en: pick('One hour in English from Fyodor Dostoevsky’s novella, translated by Constance Garnett. Read by Jennifer Anne Shivel and Bill Boerst for LibriVox.',
      'Час из повести Ф. М. Достоевского на английском в переводе Констанс Гарнетт. Читают Jennifer Anne Shivel и Bill Boerst, LibriVox.'),
    ru: pick('One hour in Russian from Fyodor Dostoevsky’s novella. Read by Valery Yakovlev for LibriVox, starting at 00:00:28.92.',
      'Час из повести Ф. М. Достоевского на русском. Читает Валерий Яковлев, LibriVox. Фрагмент с 00:00:28,92, моно Opus.')
  },
  wait: pick('Please wait', 'Дождитесь завершения'),
  canStop: pick('You can stop the current task.', 'Текущую операцию можно остановить.'),
  chooseOne: pick('Choose one file', 'Выберите один файл'),
  oneAtATime: pick('You can transcribe one recording at a time.', 'За один раз можно расшифровать одну запись.'),
  drop: pick('Drop your audio or video file', 'Отпустите файл'),
  onDrop: (label, replace) => pick(
    replace ? 'This will replace the current transcript. Audio language — ' + label + '.'
      : 'Transcription will start in ' + label + '.',
    (replace ? 'Новая запись заменит текущую расшифровку.' : 'Сразу начнём распознавание.') +
      ' Язык — ' + label.toLowerCase() + '.'),
  dropOne: pick('Drop one audio or video file.', 'Перетащите один файл с аудио или видео.'),
  failed: pick('Transcription failed', 'Ошибка распознавания'),
  retry: pick('Choose another recording or try again.', 'Выберите другую запись или повторите попытку.'),
  kept: pick(' Your previous transcript is still here.', ' Предыдущая расшифровка сохранена.'),
  partial: time => pick('You can save the first ' + time + ' of the recording.',
    'Сохранить можно первые ' + time + ' записи.'),
  noSpeech: pick('No speech detected. Try a different recording.',
    'Не удалось распознать речь. Попробуйте другую запись.'),
  clipboard: pick('Clipboard unavailable. Select the text manually or download the TXT file.',
    'Буфер обмена недоступен. Выделите текст вручную или скачайте TXT.'),
  emptyFile: pick('Choose a non-empty audio file or video.', 'Выберите непустой файл с аудио или видео.'),
  tooShort: pick('This recording is too short. Choose a file at least 0.16 seconds long.',
    'Запись слишком короткая. Выберите файл длительностью от 0,16 секунды.'),
  format: pick('Could not read the audio. Choose WAV, MP3, M4A, FLAC, Ogg Opus, MP4 or MOV.',
    'Не удалось прочитать аудио. Выберите WAV, MP3, M4A, FLAC, Ogg Opus, MP4 или MOV.'),
  noAudioTrack: pick('This video has no audio track. Choose a recording with sound.',
    'В видео нет звуковой дорожки. Выберите запись со звуком.'),
  videoCodec: pick('This audio track is unsupported. Try an MP4 or MOV with AAC audio.',
    'Формат звуковой дорожки не поддерживается. Попробуйте MP4 или MOV со звуком AAC.'),
  videoEdit: pick('Export the video as one continuous track at normal speed and try again.',
    'Экспортируйте видео с непрерывной дорожкой и обычной скоростью воспроизведения.'),
  videoLength: pick('This recording is too long. Split it into shorter files.',
    'Запись слишком длинная. Разделите её на несколько файлов.'),
  channels: pick('Choose a mono or stereo recording sampled at 8 to 96 kHz.',
    'Подходит моно или стерео с частотой от 8 до 96 кГц.'),
  damaged: pick('The model is damaged or incomplete. Download it again.',
    'Модель повреждена или загружена не полностью. Скачайте пакет ещё раз.'),
  network: pick('Could not download the model from GitHub. Check your internet connection and try again.',
    'Не удалось скачать модель с GitHub. Проверьте подключение к интернету и повторите попытку.'),
  asset: pick('Could not load an application file. Check your connection and reload the page.',
    'Не удалось загрузить файл приложения. Проверьте подключение и обновите страницу.'),
  insecure: pick('To verify the model, open the page over HTTPS, on localhost or from a local file.',
    'Для проверки модели откройте страницу по HTTPS, на localhost или с диска.'),
  jspi: pick('This browser needs WebAssembly JSPI support. Update your browser and try again.',
    'Требуется браузер с поддержкой WebAssembly JSPI. Обновите браузер и повторите попытку.'),
  worker: pick('Could not run the transcription worker. Reload the page and try again.',
    'Не удалось запустить обработку. Обновите страницу и повторите попытку.'),
  general: pick('Could not process the recording. Try again or choose another file.',
    'Не удалось обработать запись. Повторите попытку или выберите другой файл.'),
  progressText: (fraction, size) => pick('Downloading · ', 'Загрузка · ') +
    fraction.toLocaleString(ui, {style:'percent', roundingMode:'floor'}) + strings.of + size
};

export function localizePage() {
  document.documentElement.lang = ui;
  document.title = strings.title;
  for (const el of document.querySelectorAll('[data-text]')) el.textContent = strings[el.dataset.text];
  for (const el of document.querySelectorAll('[data-label]')) el.setAttribute('aria-label', strings[el.dataset.label]);
  for (const el of document.querySelectorAll('[data-title]')) el.title = strings[el.dataset.title];
  document.querySelector('.device').dataset.auto = strings.auto;
  document.getElementById('query').placeholder = strings.find;
  for (const el of document.getElementById('speed').options) {
    el.textContent = Number(el.value).toLocaleString(ui) + '×';
  }
}
