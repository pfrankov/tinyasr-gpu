# TinyASR для своего сайта

Для запуска нужен один файл **tinyasr.mjs**. В нём уже есть WebAssembly, Web Worker, код для WebGPU и каталог моделей. При первом распознавании модуль загружает с GitHub веса выбранного языка. Модели для разделения по голосам загружаются только при вызове `diarize()`. Аудио, текст и признаки голоса остаются на устройстве.

## Подключение за три шага

1. Положите `tinyasr.mjs` рядом со своей страницей. Для TypeScript оставьте рядом и `tinyasr.d.mts`.
2. Добавьте в HTML код ниже.
3. Откройте страницу по HTTPS или на localhost и выберите запись. Для проверки готового примера можно запустить `python3 -m http.server 8080 --bind 127.0.0.1` в распакованном каталоге и открыть [пример](http://127.0.0.1:8080/).

```html
<input id="file" type="file" accept="audio/*">
<pre id="text" dir="auto"></pre>
<script type="module">
  import { Transcriber } from './tinyasr.mjs';

  const asr = new Transcriber({ language: 'ru' });
  const input = document.getElementById('file');
  const text = document.getElementById('text');

  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    input.disabled = true;
    text.textContent = '';
    try {
      const result = await asr.transcribe(file, {
        onProgress(e) {
          if (e.type === 'segment' && e.text) text.append(e.text + '\n');
        }
      });
      console.log(result.backend, result.duration, result.computeMs);
    } catch (error) {
      text.textContent = error.message;
    } finally {
      input.disabled = false;
      input.value = '';
    }
  };
  window.addEventListener('pagehide', () => asr.close());
</script>
```

[Готовая страница](index.html) добавляет выбор языка, перетаскивание и остановку. В приложении со сборщиком можно установить распакованный каталог локально командой `npm install ./tinyasr-sdk` и импортировать модуль через `import { Transcriber } from '@pfrankov/tinyasr'`. Публикация в npm для этого не нужна.

## Пример на TypeScript

Если важен расход памяти, ограничьте число потоков. Этот пример позволяет отменить текущую запись и вернуть в интерфейс текст каждого готового абзаца.

```ts
import { Transcriber, type Result } from './tinyasr.mjs';

const engine = new Transcriber({ language: 'ru', cpuWorkers: 2 });

export function recognize(
  file: File,
  signal: AbortSignal,
  append: (text: string, seconds: number) => void
): Promise<Result> {
  return engine.transcribe(file, {
    signal,
    onProgress(event) {
      if (event.type === 'segment' && event.text) append(event.text, event.start);
    }
  });
}

export function dispose() {
  engine.close();
}
```

При смене экрана вызовите `dispose()`. Для отмены передайте в `recognize` сигнал `AbortController`, затем вызовите у контроллера `abort()`. Отменённый вызов отклоняется с именем ошибки `AbortError`.

## Настройки и скорость

- `language` по умолчанию равен `ru`. Доступные коды перечислены в экспорте `languages`. Для переключения языка закройте экземпляр и создайте новый.
- `backend: 'auto'` выбирает WebGPU, при его отсутствии или потере продолжает на CPU. Строгие режимы `'cpu'` и `'webgpu'` позволяют явно выбрать устройство.
- На WebGPU для записей от двух минут первый фрагмент выдаётся отдельно. Затем энкодер параллельно обрабатывает до 12 независимых фрагментов, поиск токенов — до 96. Движок сам ограничивает размер группы по возможностям устройства. Отправляйте файл целиком, своё разбиение и настройки видеокарты не нужны.
- Для файлов от 1 МиБ при доступном API WebGPU, режиме `'auto'` или `'webgpu'` и лимите потоков больше одного два временных Worker читают аудио и готовят признаки. Веса в них не копируются. В результате `cpuWorkers` учитывает только потоки, исполняющие модель на CPU. При работе на WebGPU это число равно нулю.
- На CPU файлы короче минуты и записи с неизвестной длительностью обрабатываются одним Worker. Для более длинных записей движок сам выбирает до шести Worker. В этом режиме один Worker читает файл по частям, дополнительные получают только признаки речи и уже проверенные веса. Для всей группы нужен один запрос за моделью.
- При параллельном распознавании на CPU каждый Worker хранит копию модели. С русской моделью на часовом примере это примерно 230 МиБ памяти WASM на поток. Параметр `cpuWorkers` задаёт верхнюю границу от 1 до 6. Значение `1` также отключает вспомогательные потоки подготовки аудио. Рабочие потоки с моделью переиспользуются до вызова `close()`.
- Сохраняйте экземпляр между записями. Файлы передавайте по одному. `close()` останавливает текущий расчёт и освобождает Workers. Для отмены одного запроса можно передать `{ signal: controller.signal }` от `AbortController`.
- Поддерживаются WAV, MP3, M4A (AAC, ALAC), FLAC и Ogg Opus, моно и стерео, 8–96 кГц. `transcribe` принимает File или Blob. Декодирование и приведение к 16 кГц встроены. Передавайте сам файл, целиком декодировать его в JavaScript не требуется.

Для распознавания на CPU по умолчанию движок использует не больше половины логических ядер, минимум одно. При объёме памяти меньше 4 ГБ выбирается один Worker, от 4 ГБ — до двух, от 8 ГБ — до четырёх, от 16 ГБ — до шести. Если браузер не сообщает объём памяти, предел равен двум. Явная настройка заменяет аппаратный предел. Чтобы не поднимать лишние Worker, при параллельной работе движок допускает не больше одного Worker на каждые полные 16 секунд записи. Если уже работавший GPU потерян в ходе расчёта, текущий экземпляр продолжает на одном CPU Worker.

Чтобы измерить скорость на своём компьютере, соберите SDK в корне [репозитория](https://github.com/pfrankov/tinyasr-gpu) и запустите команду ниже. После прогрева она трижды передаст запись модулю на пустой странице. Команда выведет медианы времени модели `medianComputeMs` и полного вызова `medianTotalMs`, скорость `realtimeX`, контрольные суммы текста `sha256` и фрагментов с метками слов `timingSha256`. Для проверки без GPU замените `webgpu` на `cpu`.

```sh
npm ci
npm run sdk
npx playwright install chromium
node scripts/benchmark.mjs webgpu web/example.opus ru 3
```

## Данные и временные метки

Результат содержит `text`, `segments`, `duration` в секундах, фактический `backend`, число `cpuWorkers` и возможную причину переключения `fallback`. Фрагменты поступают по порядку, в том числе при параллельной обработке. События `segment` содержат также `levels`, по одному байту относительного уровня на каждые 100 мс внутри фрагмента.

Для множителя скорости используйте **`computeMs`**. Это накопленное время вызовов кодировщика речи и декодера текста в миллисекундах. Совпадающие по времени участки считаются один раз. Загрузка, инициализация, чтение, подготовка аудио, разметка слов и обработчики страницы в счётчик не входят. Для WebGPU он охватывает вызов до получения результата, включая работу драйвера. Для событий `segment` числитель даёт `processedSeconds`. Он охватывает все фрагменты, за которые уже учтено время. После пакетного вычисления несколько соседних событий имеют одинаковые `processedSeconds` и `computeMs`, а `end` отмечает конец конкретного фрагмента.

```js
const result = await asr.transcribe(file, {
  onProgress(event) {
    if (event.type === 'segment' && event.computeMs > 0) {
      console.log(event.processedSeconds * 1000 / event.computeMs);
    }
  }
});
if (result.computeMs > 0) console.log(result.duration * 1000 / result.computeMs);
```

У итогового результата есть ещё два диагностических поля в миллисекундах. `elapsedMs` охватывает обработку в основном Worker после готовности первой порции звука и основной модели, включая ожидание последующих данных. `totalMs` охватывает весь вызов `transcribe()` с необходимой ему подготовкой. Оба поля исключены из расчёта скорости.

```js
for (const segment of result.segments) {
  for (const word of segment.words) {
    const value = segment.text.slice(word.from, word.to);
    console.log(word.start, word.end, value);
  }
}
```

Время слова приблизительное, выведено из кадров самой модели с шагом 40 мс. `start` и `end` отсчитываются от начала всей записи. `from` и `to` относятся к строке конкретного фрагмента в UTF-16. Чтобы сохранить всю пунктуацию и пробелы, используйте исходный `segment.text`.

## Как разделить текст встречи по голосам

Сохраните исходный `File` и результат `transcribe()`. После получения текста вызовите `diarize()` по отдельной кнопке. Вызов работает и без распознавания, если нужны только интервалы речи.

```js
import { diarize, labelSpeakers } from './tinyasr.mjs';

export async function speakersFor(file, result, signal) {
  const voices = await diarize(file, {
    signal,
    onProgress(event) {
      if (event.type === 'download') console.log(event.loaded, event.total);
      if (event.type === 'analyzing') console.log(event.processedSeconds, event.total);
    }
  });
  const rows = labelSpeakers(result.segments, voices.turns);
  return {
    rows,
    count: voices.speakerCount,
    limit: voices.maxSpeakers,
    regroup(n) {
      return labelSpeakers(result.segments, voices.regroup(n).turns);
    }
  };
}
```

- `voices.turns` содержит интервалы `{ start, end, speaker }` в секундах от начала записи. Интервалы разных людей могут пересекаться. Номера начинаются с единицы и относятся к одной записи и одному варианту разметки. Для тишины возвращается пустой массив.
- `labelSpeakers()` возвращает новые строки. Если в абзаце сменился собеседник, граница пройдёт между словами. Исходный текст, пунктуация и абсолютное время слов сохраняются. Смещения `from` и `to` теперь отсчитываются в UTF-16 от начала своей строки. На каждое слово приходится не больше одного голоса. Реплики без слов могут остаться без номера.
- Если состав встречи известен заранее, передайте `speakers` от 1 до 32 в `diarize()`. После анализа передайте число от 1 до `maxSpeakers` в `voices.regroup(n)`. Вызов без аргумента возвращает автоматическую разметку. Новая группировка не обращается к файлу, сети или модели. Фактическое число различимых голосов может оказаться меньше ожидаемого. При смене группировки проверяйте имена заново.
- Режимы `backend`, лимит `cpuWorkers` и отмена через `AbortSignal` работают независимо от распознавания. События идут от загрузки (`download`, если нужен файл, затем `loading`) к `ready`, `analyzing` и `grouping`. Если общая длительность неизвестна, показывайте только `processedSeconds`.
- `computeMs` учитывает обработку моделями и общую группировку голосов. Одновременная работа нескольких потоков считается один раз. В `elapsedMs` входит чтение и декодирование в рабочем цикле, в `totalMs` также входит подготовка моделей. Множитель равен `duration * 1000 / computeMs` при положительном времени.

Для всех языков нужны одни и те же две модели с Hugging Face, всего 29 831 155 байт (`speakerModelBytes`). Для первой загрузки в CSP разрешите `connect-src` к `https://huggingface.co` и `https://*.hf.co`. Проверить кеш можно через `await speakerModelState()`. Значение `saved` означает, что обе модели сохранены, `partial` — доступна одна, `session` — хотя бы одна доступна только в текущей вкладке, `missing` — отсутствуют обе. Команда `await forgetSpeakerModels()` удаляет обе модели, сохраняя пакеты языков.

В [Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/) запустите английский пример и нажмите **Разделить по голосам**. Перейдите к `28:18` — там меняется чтец. Нажмите на имя у реплики и выберите другого автора — меняется только эта реплика. Введите имя в списке участников — оно появится у всех его реплик, в копии и в TXT. Скройте имена — получите исходные абзацы с таймкодами.

## Загрузка моделей и окружение

```js
import { languages, modelFor, modelState, prepareModel, forgetModel } from './tinyasr.mjs';
console.log(languages, modelFor('ru').gzipSize);
await prepareModel('ru');
console.log(await modelState('ru')); // saved, session или missing
// await forgetModel('ru'); // удалит общий пакет русского, английского и украинского
```

Браузер хранит в IndexedDB до четырёх последних пакетов. Если постоянное хранилище недоступно, последний пакет доступен до закрытия страницы. Для автономного открытия приложения заранее обеспечьте доступность своей HTML-страницы и модуля без сети.

Используйте современный браузер с WebAssembly SIMD, JS Promise Integration, Web Crypto, Web Worker, Intl.Segmenter и DecompressionStream. Сервер должен отдавать `.mjs` как JavaScript. Если сайт ограничивает ресурсы политикой CSP, учитывайте `worker-src blob:`, компиляцию WebAssembly и сетевой доступ к `https://raw.githubusercontent.com` для загрузки проверяемых архивов. Python, Node.js, сборщик и отдельный сервер распознавания пользователю сайта не нужны.

Модуль распространяется по GPL-3.0-or-later. В архиве SDK есть лицензия `LICENSE` и сведения об источниках `NOTICE.md`. [Исходники и сборка](https://github.com/pfrankov/tinyasr-gpu) доступны в репозитории.
