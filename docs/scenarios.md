# TinyASR GPU test scenarios

These are the expected results for the app, SDK, CLI and deployment workflow. See [verification](verification.md) for the machines and paths actually tested, and [benchmarks](benchmarks.md) for commands and timing boundaries.

## Dictionary, review and improvement

[Demo checks in Russian](demo.ru.md)

| Action | Expected result |
| --- | --- |
| Give `suggestWords` an unfamiliar word with three close token choices just before or after a recognition cut. | The word stays in the review list. The text stays unchanged without an accepted correction. |
| Double-click a word close to the bottom edge of the transcript. | The first click seeks without moving the word. The second click opens its editor. Using the timeline or playing into the next cue still follows the text. |
| Add a name and the line `GitHub \| git hub`, save, reload and change the recording language. | The same list is visible in both languages. Editing it causes no model downloads. A pronunciation suggests a spelling for review. |
| Select a dotted underline, listen and correct the word. Find the new spelling, then copy and save TXT. | The edit appears in search and both exports. Timestamps and speaker names remain attached to the recording. |
| Add `тридцать минут \| полчаса` and `полчасика` to the dictionary. Open `tests/fixtures/ru.wav` in Russian. Click `полчаса`, pick `полчасика` and press Escape. | The choice fills the editable field. The transcript and saved dictionary stay unchanged. |
| Reopen the word. Press Down, Right and Enter. Type a different phrase while the audio check finishes and select **Correct**. | The selected option can be edited. Late choices preserve the text and focus. Only the confirmed spelling is learned, and **Improve** preserves it. |
| Run the four spoken passages in [the Russian editor check](../tests/word-review.mjs), double-click `солидноружёнский`, choose `солидной наружности` and play the comparison. | The player jumps to the clear later occurrence in the third passage. Confirming the phrase keeps both surrounding words and their original timing. |
| Go offline after the model has been cached and the app has been idle for a minute. Open a word, close it and immediately open another. | Only the second word receives options. The recognizer is released one minute after the last check. Playback and export stay available. |
| Open **Review** in the same four-passage test. Listen to both forms, correct `Нёбо` to `Небо`, reload, upload the same audio again and press **Improve**. | The three occurrences read `Небо`, `небо`, `небо`. **Correct** saved the term once in Russian. It is absent in English. |
| Upload the full `tests/fixtures/white-nights-ru.opus` in a fresh profile. Double-click the middle occurrence, `нёбо`. | The first word already reads `Небо`. The first suggested option for the middle occurrence is lowercase `небо`. Applying it preserves the other two spellings. |
| Reopen an older dictionary with saved replacements. Correct a clear word to a different phrase and repeat the recognition. | Earlier spellings appear under the right language. The edited phrase stays in the open document. Clear readings in a fresh pass retain their wording. |
| Expand **Words from recordings** after uploading `tests/fixtures/white-nights-ru.opus`. Filter by `НАСТЕНЬКА`, delete the result and save. | The list contains hundreds of entries. The matching word disappears on reopening and other entries remain. |
| Upload `web/example-en.opus` as an English recording. Search for `Petersburg sky` and download TXT. | The uncertain mention at 41:19 uses the clear spelling from the rest of the recording. The transcript, match and export agree without a prompt. |
| Review a suggestion from elsewhere in the same file. Switch playback between the two timestamps, then close the editor. | Only one excerpt plays at a time and closing the editor pauses it. Earlier files supply spelling suggestions without audio. |
| Reload and open just the same excerpt in English. Edit the automatic correction. | The previous hour supplies the spelling in the short excerpt. Your preferred spelling takes priority on the next close call. |
| Open **Dictionary** in a different language. Return to English and clear **Words from recordings**. | Each language has its own automatic list. Clearing it preserves shared terms, personal corrections and the current text. |
| Switch off **Remember words across recordings**, save and transcribe two files. | Clear mentions still help within each file. The app neither reads earlier spellings into the match list nor collects new ones. |
| Transcribe a long file, then pass its unsplit segments and ordered speaker turns to **Improve**. | The first pass looks for a quiet cut at 10–20 s. Improve accepts up to 24 s of audio per encoder window, uses the existing turns once and returns the original segment clock. All word offsets and cues stay within their segments. |
| Shift a word 40 ms across a previous cut, then restore the adjacent passage. Repeat with two spoken occurrences. | A single utterance appears once. Both occurrences remain when the speaker repeats a word. A manual edit remains attached to its sound. |
| Exercise a 24 s recording with speech after 20.48 s on WebGPU and the serial decoder. | Text, frame indices and margins agree through the final word. A lost device can resume the pending work on CPU. |
| Run **Improve** on the Russian hour and search for the word at 15:59. | The two fragments become one word, `смертельно,` with the comma attached. Playback and TXT export use the original clock. A manual correction at the cut survives another pass. |
| Correct a word on the English hour, rename a speaker, search for the correction and press **Improve**. | The same file and language run again from the beginning with beam 5 and early pruning for duration models. The main status, percent, speed and **Stop** follow the new pass. There is only one progress display. The previous text stays readable in place and the player remains usable. |
| Stop mid-pass, interrupt another attempt, then retry successfully and undo. | Stopping or a worker failure preserves the first version and permits a new attempt. Completion keeps manual edits, the search, speaker settings and audio position. Undo restores the first version with the edits. |
| Prepare speech and ranking data, let both workers close, switch offline and press **Improve**. | Only the speech worker reopens. It closes again on idle. A new file dropped mid-pass takes precedence. |
| Repeat a name after a clear earlier mention. Try a close alternative, then change the subject and use a different name. | Earlier spellings and neighbouring words can support an alternative returned by the decoder. Unrelated names, personal corrections and accent-only differences stay protected. |
| Start another recording using the same worker. Repeat after cancellation and after undo. | The temporary vocabulary starts empty. Speaker names and model-selected alternatives never teach the next file. |
| Start the SDK on a broken file, then on valid uncached Russian speech. Cancel, alter a byte of the ranking data and retry. | The broken file starts no model downloads. Speech and ranking requests run together. Cancellation releases them and altered data fails verification. A clean retry prepares all three widths for offline use. |
| Save personal spellings and transcribe a file first. Open each demo and run **Improve**. | Each pass learns from this recording, ranks alternatives and applies automatic corrections. No personal history or book text enters the recognizer. |
| Upload the same audio in a fresh profile and compare both passes with the demo. | The displayed text matches on each pass. Only the demo shows WER. The result shows **Fully local** alongside WebGPU or CPU. |
| Manually correct a word in a demo, close the document and reopen the example. | Only that document changed. The saved dictionary and history stay intact. |
| Open either hour demo. Run **Improve**, undo it and correct a word. | WER agrees with the corpus scorer on each visible version. Improved results include the previous score. The score opens no dialog. The native results stay fixed and the controls fit a 320 px screen. |
| Transcribe each demo, then toggle WER with a click, Enter and Space. Rotate the phone and start playback. | The button reads **WER** in both languages. The native RTX 4090 comparison starts collapsed and opens above the reader, or on its right in a short landscape window. The two TinyASR profiles and the other models each show native CUDA time, speed and WER. Each row identifies its engine without hovering. Both TinyASR profiles use the WhisperServer CLI. Parakeet uses NeMo, GigaAM uses PyTorch and Whisper uses whisper.cpp. Bold numbers mark the fastest time and speed for TinyASR Fast, and the lowest WER for GigaAM in Russian or Whisper v3 Turbo in English. Playback and scrolling still work. The next demo starts collapsed. |
| Open the Russian comparison and search at 541 × 320 without WebGPU. Rotate to 320 × 568 and run Improve on CPU. | The full CPU status fits above the waveform. The last comparison row, playback controls and a scrollable transcript remain visible. |
| Replace a demo with an upload of the same name or a microphone recording. | Both WER and the native comparison disappear. Neither personal audio nor its text enters the reference scorer. |
| Finish a microphone recording or open a video, then press **Improve**. | The entire source runs again. Playback, speaker assignments and the saved microphone WAV keep the original audio timeline. |
| Use a quiet passage with pauses, steady noise and a normally recorded passage. Compare the two passes. | Only the quiet speech qualifies for gain. The playback waveform, exported audio and window boundaries stay unchanged. |
| Compare two readings with matching windows. Omit a pair of adjacent words including a strong reading, then test one omitted word, two weak words and a phrase joined into one word. | Only the first case retains the original window. A new cue covering the same time counts as speech. The remaining windows use the new reading. A mismatched timeline cannot replace the document. |
| Stop the first pass after a paragraph. Focus a timestamp and press a horizontal arrow, then Enter. | The word can be edited and exported. Improve is hidden for partial results. |

## Interface and languages

| Action | Expected result |
| --- | --- |
| Open the website or the standalone `instant-voice-to-text.html`. | The tab and header say Instant Voice to Text. The source link points to `pfrankov/tinyasr-gpu`. |
| Open a fresh page in either theme. Drag a file over it, drop it and delay the speech model response. | The page and drop target say that recordings and transcripts stay on the device. The player shows **Fully local** before the engine is ready and identifies the speech model as the download. The message stays visible during **Improve** and file replacement. |
| Open either build with `en-US`, `en-GB` or `fr-FR` first in the browser language list. | The interface is in English. **Audio language** is set to English. The sample shows *White Nights*, 1 hour · 2.49 MB. |
| Open the page with `ru` or `ru-RU` first. | The selected language and interface are Russian. The sample shows *Обыкновенная история* and `1 час · 2,44 МБ`. |
| On a first visit, change the system appearance. | The default system setting tracks the change immediately, including the background, waveform and controls. |
| Choose light or dark mode, then reload. | If browser storage is available, the choice persists. Returning to system mode clears the override. |
| Change the theme during transcription. | Processing continues. The existing text and playback position remain intact. |
| Move the pointer over the background, then enable reduced motion. | The light follows the pointer until reduced motion is enabled. The player has a pause button. The background has no separate pause control. |
| Select the sample on desktop or mobile. | The entire row is clickable and spans the width of the language and file controls. Only the requested hour of audio downloads. |
| Start the one-hour sample with an empty model cache. | The player shows the filename without artwork. The panel shows download progress and size, then a large speed multiplier from the first result onward. The waveform stays in place. |
| Open the standalone HTML from disk in WebKit. Transcribe the English hour and compare it with the hosted app. | Both versions show two readers and 243 timestamped paragraphs. The second reader starts at 28:18. **Improve** preserves both speakers and the same split. |
| Delay the speech download and let the speaker model start first. | Soft lights move behind the byte count until either model starts loading. They disappear even if the other download continues. Reduced motion keeps the indicator static. |
| Click the logo or its text during a download, transcription or playback. Try the same with Enter. | The file picker page returns without a reload. Playback and processing stop, the recording URL is revoked and the workers close. The language, theme and verified downloads are preserved. |
| Delay the model download and the next file read. | Neither delay counts toward model time. The line under the multiplier compares processed audio with model time. The final rate is `3,600,000 / computeMs`, rounded for display. |
| Resize the player from a 320 px phone to a desktop, then switch speakers. | The playback buttons stay clear of the speed selector and the multiplier. Speaker names sit beside timestamps on phones and above them on desktop. Desktop text stays in the same column when names appear. |
| Compare SDK `segment` events and the final result during parallel inference. | `computeMs` never decreases. Overlaps count once. Speed is `processedSeconds * 1000 / computeMs`. Events in a completed batch share acoustic time and processed duration. Both passes include ranking in the shared batch time. WER calculation stays outside model time. The last processed duration equals the recording length. |
| Run `make test-gpu` with a local model archive. | On the one-hour example, the first segment arrives separately, followed by eight more before the regular batches. Device setup time stays out of the multiplier. The displayed rate matches the SDK. |
| Change playback speed, then stop transcription or open another file. | Playback speed leaves the model rate unchanged. The previous rate disappears when processing stops or a new recording opens. |
| In the English interface, select Russian, Japanese and then English. | The model label and sample change. Japanese has no sample. The UI stays in English. Changing the language alone fetches no audio or weights. |
| Select Russian and open the file picker with an empty cache. Hold all responses. | The speech archive and Russian word table start together. There are no speaker or search requests. The file name and contents stay local. |
| Drag a file onto the header or transcript. Move across controls. Repeat with Amharic. | Each speech file starts once on entry. Amharic only needs the speech archive at this point. The two speaker models start once the file is accepted. |
| Cancel the picker, leave the page during a drag or change the recording language. | Unused requests stop. Completed, verified files remain saved. The page reports the remaining download size. |
| Choose a file while downloads are pending. Release only speech and the word table. | Recognition reuses both requests. Text and exact matching work while the speaker downloads are pending. No query means no search model. |
| Hold every model response while opening a valid file on WebGPU, then click the logo. | Both speech and speaker shaders can compile before any weights arrive. No unverified data reaches either engine. Home closes all workers. |
| With no GPU, hold the speech response during a long recording in Auto mode. | The decoder reads the opening window and at most 16 more. Cancelling releases the workers. |
| Throttle speech or stop it mid-transfer. | The other readers resume if speech gains no bandwidth or stops making progress. A complete speech archive must pass both size and SHA-256 checks before use. |
| Select Russian, click **Download now**, then choose Ukrainian and English. | All three share one speech archive and two speaker models. Only the selected word table contributes to the remaining size. The search download is separate. |
| Prepare French, then select German. | Both languages use one `fr-de` package and the same speaker models. German uses its own vocabulary slot. |
| Switch between simplified and traditional Chinese, then switch between Japanese scripts. | Each language shares one package across its scripts. The selected script reaches the engine. |
| Download a fifth package, then remove one under **Models and sample audio**. | The least recently used package is evicted. Removing a package affects every language that shares it. |
| Cancel a download, disconnect or change one archive byte in a test fixture. | Incomplete or altered data stays out of the cache. A missing required speech archive is reported. Retrying works. |
| Stall or corrupt the optional word table, then transcribe with a dictionary. | Recognition keeps personal terms and recording context. No warning interrupts the transcript. Explicit offline preparation reports missing components. |
| Break the word table download while the picker is open. Choose a file and then restore the connection. | The pending file uses speech without retrying the same failed transfer. A new recording after reconnection can load and cache the table. |
| Change a byte in a previously cached package. | Verification rejects and removes the corrupted entry before loading the model. |
| Open a saved compressed speech package offline. Reopen it after one transcription. | The browser verifies both digests during migration. It reuses one verified, unpacked copy under the same cache key. |
| Focus the sample or open the file picker with saved models, then leave the page idle for a minute or change languages. | Cached weights can initialize the workers. No weights download. The old workers exit on timeout or language change. |
| Call `warmup()` twice and immediately submit a recording. Cancel a separate preparation with `close()`. | One initialization serves both calls and the file. The cancelled preparation rejects with `AbortError` and leaves no live worker. |
| Block IndexedDB, then prepare a model. | The app reports that the package is available for the current tab only. You can select a file and change the backend without downloading the model again. |

## Microphone recording

For the live view, see the [regression scenarios in Russian](live-transcript.ru.md), [word latency](benchmarks.md#word-latency) and [processor measurements](benchmarks.md#live-load).

| Action | Expected result |
| --- | --- |
| Open the app, focus **Record** and then activate it. Cancel while permission is pending, then allow the late request. | Only activation requests audio access. Cancellation returns to the input controls. A late stream closes without starting a recording or downloading models. |
| Deny permission, disconnect the input, or stop an empty take. | The page explains the problem in the interface language. Choosing a file and retrying remain available. |
| Record on a phone and rotate it to landscape. | The on-device message, timer, pause, cancel and finish controls remain visible together. |
| Leave a steady fan audible, then speak softly and pause. | The timer advances throughout. Provisional work drops during the steady input. A change in sound wakes the draft, and Pause flushes the unfinished phrase. |
| Let another microphone block arrive while the current phrase is being recognized. | Accumulated words appear immediately. Only the latest word fades in. Timely updates retain their usual short stagger. |
| Switch tabs during a conversation, continue for 30 seconds, return and finish. | The hidden view skips new drafts. Complete windows still run. The clock, words and speakers catch up on return. The WAV and final transcript cover the entire conversation. |
| In the SDK request live speech and diarization without an `onSpeakerProgress` listener. | Speech drafts continue. Speaker grouping runs at the end. Final speaker turns match recognition of the WAV. |
| Use a fresh profile and delay the WebAssembly response. Grant microphone access for English. | Speech, both speaker models and the English word table start downloading during runtime preparation. Each file is requested once. No search files are requested. |
| Start a recording. Speak, pause for a few seconds and resume. Drag a file over the page during capture. | The timer, waveform and text follow the audio. The last phrase can change. The pause adds no samples. The file cannot replace an unfinished take. |
| Start alone, then let a second person speak. Scroll up and select **Jump to latest**. | A single voice has no labels. Once two voices are detected, a count and speaker names appear during recording. Reading earlier lines suspends automatic scrolling until you return to the end. |
| Press **Finish recording**. Play the result, check a dictionary entry, search for a phrase, download TXT and run **Improve**. | The microphone closes. Existing speech windows are retained. Once the tail is complete, the same tools are available as for files. Recording time and model downloads stay out of the speed calculation. |
| Block the initial speech model download, then restore the connection before finishing. | The microphone continues recording. If loading failed, the app retries once at the end. A persistent failure still allows WAV download. |
| Download the WAV beside the recording title, then upload it with the same language and dictionary. | The recording and upload share a 20 s maximum for confirmed windows. Words, timestamps and speaker labels match the original export. Only the microphone result has a WAV download. |
| Unplug the device, mute the input at the system level, suspend the audio context or interrupt the processor. Block the model download. | Recording stops. The available audio is downloadable, even if transcription cannot finish. |
| Reload the tab during capture and dismiss the browser warning. Then press **Cancel** or the logo. | Staying on the page preserves the take. Cancellation closes the microphone and audio context. The discarded take never enters the player and the page stops requesting a navigation warning. |

## Recordings, playback and export

| Action | Expected result |
| --- | --- |
| With WebGPU, hold a long PCM16 WAV at 2 MiB until two paragraphs appear. Hold it again at 5 MiB until ten appear. | Both partial batches reach the page before reading resumes. The final words, scores and timestamps match the uninterrupted pass. |
| Read a slow file sequentially, then seek or cancel during a speculative read. | At most two ordinary audio reads overlap. A seek cannot consume bytes from another offset. Cancellation stops new requests. |
| Feed identical Russian or Ukrainian speech through the microphone and its exported WAV. | Both use the same 200 ms energy window, keep adjacent timestamps continuous and produce the same committed words. Other languages retain a 120 ms window. |
| Open the standalone HTML, download English weights, disconnect and reopen the file. | The English hour works offline. It opens with *First Night* and changes readers partway through. **Save as TXT** produces `White Nights.txt`. |
| After the English sample, select Russian and open a Russian recording. | The transcript is Russian. The player, search and controls stay in English. **New file** retains the audio language. Only the Russian word table needs downloading. |
| Run the Russian sample offline with that cached package. | The app processes exactly one hour. Both samples stay silent until the user presses Play. |
| Drop WAV, FLAC, MP3, M4A, Ogg Opus, MP4 or MOV on the title, header or footer. | A full-page drop hint appears. Dropping a file starts transcription. Reads are at most 512 KiB each. |
| Open the standalone file in WebKit. Transcribe an MP4 or MOV, load a WAV and double-click a word. | The page serves bounded file ranges to the workers. Both speaker labeling and word review finish without a file read error or a new model download. |
| Choose an H.264/AAC MP4, then drop an uppercase `.MOV` with HEVC video and no MIME type. | Each input starts automatically. The player uses the local audio track. Seek, play, pause, search and export work with the original filename. |
| Open an MP4 with a disabled silent first track and an enabled second track with speech. | The spoken words on the selected second track appear in the reader. |
| Stop a long movie after the first paragraph and before the end of decoding. | The partial WAV ends at the last recognized sample. Playback and the partial TXT remain available. |
| Open a fragmented MP4 with implicit sample offsets, 1 s leading silence and a 0.5 s gap. | Speech moves by 1.5 s relative to the unedited clip. The text stays the same. |
| Open a movie with a 1.4 s audio delay. | The original 5.4 s recording occupies a 6.8 s timeline. The first audible speech shifts by 1.4 s. |
| Replace a valid transcript with a video without sound, a damaged MP4 or one with AC-3 audio. | The localized error explains the problem. The previous text, file name, labels and player stay available. A rejected file stops unused downloads started by the gesture. |
| Drag a file out, drop several files, or drop one during manual model preparation. | The hint disappears on drag exit. Only single files are accepted. Manual preparation continues until it finishes or is cancelled. |
| Drop one recording on an active or completed transcript, including the search field. | The previous job stops. The new filename and opening status appear immediately. If the first read fails or is cancelled, the previous text and player return. Empty files leave the current job alone. |
| Drop three recordings in quick succession. | Only the last one finishes. An earlier download cannot restart its animation or change the new result. |
| Leave playback paused during a long transcription. | New paragraphs appear below without scrolling the reader away from the start. The word count and progress increase. |
| Start the one-hour sample with motion enabled and leave playback paused. | The opening lights stop. The waveform starts with the first decoded window. The file panel shows the current stage, progress and model speed. Paragraphs appear immediately and can be searched, copied or saved. |
| Read the transcript with a screen reader during recognition. | The live region announces stage changes. Percentages and time counters remain available on demand. |
| Let speech recognition finish while speaker analysis is running. | **Text ready** and **New file** appear immediately. Only the transcript toolbar shows the remaining speaker progress. The playback position, search and recognition speed stay intact. |
| Collect `onWaveform` and `segment` events for the same input. | Each waveform window arrives before its transcript segment. Their start, end and level bytes match. The first waveform precedes model readiness. |
| Press Play, change speed, skip 10 seconds and pause. | The playhead, waveform and highlighted words track the same position. Seeking while paused keeps the player paused. |
| Select a word or paragraph timestamp and hover over the waveform. | A word seeks to its approximate start. A timestamp seeks to the paragraph start. Hovering previews the time and nearby text without seeking. |
| Focus the timeline and use the arrows, Home and End. | The arrows move between segments. Home and End go to the first and last segments. |
| Seek halfway through an hour, rotate the phone, scroll the text and press **Follow playback**. | Only the transcript scrolls. Manual scrolling suspends tracking. The button returns to the current phrase without covering it. |
| Focus the transcript and press Space. | The reader scrolls. Outside the reader and interactive controls, Space toggles playback. |
| Enable reduced motion, use Space or Page Down in the transcript, immediately resume tracking, resize and seek. | Page turns are immediate. The current phrase stays in view. Shift+Space and Page Up move back. |
| Click the time to the left of the waveform and enter `12:34` or `754`. | The playhead and highlight move to 12:34 without starting playback. The control also accepts hours. |
| On a one-hour sample, enter `1:99` and then `1:00:01`. Press Esc. | The app explains the invalid format and the recording limit. Playback position stays unchanged. |
| Search the English sample for `night`. Press Enter and Shift+Enter, then enter `[.*?]`. | One counter tracks all results in playback order. Punctuation is literal. The playhead stays in place. |
| Search the Russian sample for `лодка`. Then search for `рыбак` and use Enter and Shift+Enter. | The paragraph at 55:58 contains both `лодка` and `в лодке`. The second query cycles through literal and related words in time order, including 32:16 and 35:20. Playback stays put. |
| Focus the empty search field with an incomplete cache, then paste a multiword query. | Focus downloads no weights. Pasting starts a single lookup immediately and literal hits remain usable while the model loads. |
| Transcribe on WebGPU with saved search files. Focus the search field after a few paragraphs. | No search worker runs before focus. Focusing can start an index from saved files, up to 24 rows at a time. A switch to CPU stops unused background work. |
| Search for a related phrase found only in paragraph 522. | Background indexing stops after 512 paragraphs. The query reuses the prefix and finds the later match. |
| Repeat a search after speaker labels split a paragraph. | The index reuses unaffected rows. All hits remain in playback order and the selected passage stays in view. |
| Enter `чаепитие на берегу` in the Russian sample or `crying girl` in the English one. Resize to phone width. | The highlighted passage stays visible at 42:30 or 12:30, respectively. Clicking the timestamp seeks there. The query is absent from the recording. |
| Delay the first search download, type another query and wait for more transcript rows. | Exact matches work immediately. Results apply only to the latest query. New paragraphs extend the index without delaying results for earlier text. |
| Change speaker grouping while reviewing a search hit. Then open another file. | Splitting a paragraph preserves the selected occurrence. The new recording has a blank search and no previous index. |
| Interrupt, stall or corrupt a search download. Type more words, then restore connectivity. | Exact hits, the counter and navigation keep working. No error or retry button appears. Reconnection can add related hits without moving the selection. |
| Use a fresh browser with Data Saver enabled or offline. Paste a phrase. Repeat with a saved model. | No model download starts. An empty cache gives text matches. A complete local model can add semantic matches. |
| Enter digits, a short prefix or a word found in every paragraph. Clear a newly typed eligible prefix immediately. | These inputs do not start search downloads. |
| Clear the field after a successful search. Disconnect and search the same recording again. | The index rebuilds from the verified model cache. No request contains a transcript or query. Removing search files leaves speech and speaker files intact. |
| Open search with `/` or its button, find a word and close search on mobile. | The query, count and highlight clear. Esc returns focus to the search button. Reopening shows an empty input. |
| Wait for the first and subsequent paragraphs, open search and resize the window. | Every paragraph shows a clickable timestamp immediately. On phones it appears above the text. There is no timestamp switch. |
| Press **Copy** and **Save as TXT** during a search. | Both include all available paragraphs without search markup. Each line starts with the timestamp shown in the reader, in brackets. After one hour it includes hours, for example `[01:06:25]`. |
| Stop after the first results, save a TXT and open another recording. | The file includes the completed paragraphs and their timestamps. Its name has the localized partial suffix (`-partial.txt` in English). The old player stops and its object URL is revoked. |
| Open a damaged file or a codec the browser cannot play. | A failed first read does not start additional downloads. If only the recognizer can decode the file, the app explains the playback limitation and keeps transcription and export available. |
| Process another recording after 30 seconds. Wait a minute after completion, then repeat offline. | The first two jobs reuse the engine. After a minute of inactivity the workers exit. Playback, text and export stay available. The next recording uses cached weights. |

## Speaker labeling

| Action | Expected result |
| --- | --- |
| Open the app and change the language, then choose a valid file. | The picker starts the downloads. Once audio is available, transcription and speaker analysis share the decoded sound. Labeling starts automatically. |
| Run the Russian one-hour sample or a single-speaker MOV. | Timestamps remain visible. The transcript, clipboard and TXT have no participant labels or speaker controls. |
| Run the English sample, seek, start playback and find a word while it is processing. | Text appears immediately as it is recognized. The final speaker labels preserve the words, playback position, search, ASR speed and original paragraph timing. The change of reader adds one line at `28:18`. |
| Hold the rest of a 135 s WAV after the first MiB. Run on WebGPU and CPU. | A first ASR paragraph and a speaker analysis result arrive before the remaining bytes are available. Each path reads the WAV once. |
| Delay speaker downloads until a 351 s recording has been transcribed. | Text and timed export are available while the speaker models are still pending. Releasing the downloads completes the same recording without repeating ASR. |
| With a 4 GB memory hint, hold speaker downloads through the English hour. Release them after the text is ready. Repeat with saved models. | The audio queue stays bounded. Only the delayed run reopens the local file for speakers. Both produce the same 243 timestamped paragraphs and speaker labels. |
| Hold the cached speaker worker during `warmup({diarization:true})`, then submit a file. | The speech worker delivers the text before the speaker worker is ready. Releasing the latter completes speaker analysis on the same audio. |
| Click × next to speaker progress, or return a damaged speaker checkpoint. | The transcript, player, copy and TXT remain usable. A failed model transfer adds no warning or partial suffix. A subsequent valid recording can label speakers. |
| While the speaker download is stalled, choose **New file** or drop another recording. | The app stops the old analysis and keeps the speech model available for the next file for up to one idle minute. Old labels cannot appear in the next recording. |
| Open the English sample on a phone or desktop. Select **2 speakers** above the transcript, then **28:18**. | The list shows both participants and **Auto (2)**. Selecting the second reader’s timestamp moves playback to their first line. A paused player stays paused. |
| Enter a name, then click a name in the transcript and reassign that one line. | All uses of the edited name update. Only the selected line changes speaker. The same names and timestamps appear in the copy and the downloaded TXT. |
| Choose **New speaker** for a line and type a name. | The count increases by one. Assigning their last line to someone else removes the unused manual entry and updates the count. |
| Manually select one speaker, edit the name, then use **Speakers** to return to **Auto**. | Merging keeps names out of the transcript, clipboard and TXT. Auto restores the original grouping and corrections without reading audio or rerunning inference. |
| Hide names, then reopen the speaker count and show them again. | The count remains visible. Original paragraphs and timestamps return while names are hidden. Names and corrections return when shown. |
| Open another recording. | The previous speaker names, corrections, active analysis and transcript are cleared. No late result can overwrite the new file. |
| In the standalone HTML use **Download now**, disconnect and reopen it. Repeat after saving search under **Models and sample audio**. | Both runs support transcription, speaker labeling and literal search. The second adds semantic hits. Removing the speaker cache leaves speech and search intact. |
| Deny IndexedDB or lose WebGPU during embedding extraction. | With storage denied, speaker models work for this tab. Auto completes on CPU. Explicit `webgpu` reports a failure. |
| Call `diarize()` on silence, on overlapping speech and on an invalid file. | Silence has no speakers, simultaneous intervals may overlap, and an invalid file fails before requesting weights. |

## Standalone SDK

| Action | Expected result |
| --- | --- |
| Run `npm run sdk` and serve `target/sdk` with `npm run start:sdk`. | The page requests only the HTML and `tinyasr.mjs` before file selection. It lists 94 language options. |
| Transcribe one file twice, then cancel a third request using `AbortController`. | The first two outputs match. No second download occurs. Cancellation raises `AbortError`. The next call succeeds. |
| Transcribe a long WAV on the CPU with `cpuWorkers: 1` and `cpuWorkers: 2`. | The extra worker receives verified weights without a server request. Text, word timing and segment order agree. A short file uses one worker. |
| On a machine with enough memory, run `TINYASR_TEST_LARGE=1 node tests/parallel.mjs`. | One instance handles jobs with 4, 6, 4 and 1 active workers in sequence. Text and word timing match single-worker results. |
| Run `node scripts/benchmark.mjs webgpu meeting.mp4 en 3 --speakers`. | The report separates first text, first speaker analysis, video audio readiness, both model times and total time. Transcript and speaker hashes agree across repeats. |
| Run `node scripts/benchmark.mjs webgpu web/example.opus`. | The SDK warms up on an otherwise empty page and reports median model and full-call times. Text and timed segment hashes agree across repeats. |
| Run `node tests/gpu-batch.mjs samples` with local weights and an input for every language. | Across all 94 codes, batched and sequential runs agree on text, token frames, lengths and audio levels, including silence and window boundaries. |
| Run `node tests/speaker-batch.mjs` on hardware WebGPU. | For 13–16 windows, voice activity, support and embedding digests match with and without timestamp queries. The grouped recurrent probe runs only when supported. |
| Run `scripts/benchmark-batches.mjs` on a prepared corpus. | Each input WAV has a separate output line. The script checks durations, file order and transcript stability after warm-up. |
| Run the hour with four logical cores, 4 GB of memory, a 128 MiB buffer limit and no `timestamp-query`. | The GPU completes the recording in groups of at most 16 windows without requesting unavailable features. |

## Backends and native builds

| Action | Expected result |
| --- | --- |
| Run the [CUDA comparisons](optimization/reproduce.md#cuda-on-linux-x86-64) and reverse the order. | At each fixed stream count, packet hashes and text agree. A completed lane retains its overshoot during other lanes' replays. |
| Select **Auto** with an available hardware adapter. | The app reports WebGPU. |
| Simulate missing WebGPU, a null adapter, a timeout or a denied device request. | **Auto** uses the CPU. An explicit `webgpu` request from the SDK returns an error. |
| Lose the GPU during the second window of a short file or a batch of a long file. | **Auto** preserves delivered text and processes remaining windows on the CPU without gaps or duplicates. With cached weights and two configured workers, the long file and the next call use both workers. Boundaries and text match the uninterrupted CPU run. Strict WebGPU mode returns an error. |
| Select **CPU only**. | WASM handles the file without an adapter request. |
| On Windows run `node tests/cli.mjs ./target/release/tinyasr.exe cuda vulkan dx12`. | Each named hardware backend recognizes the short sample on its actual device, including the five-path search with the Windows shader compiler. |
| Run native `--improve --jsonl` on both demo hours and compare with the browser's **Improve** output. | Normalized words and WER agree. The native timer includes both passes and extra checks. |
| Run a large recording followed by a short file with the native `--improve` option. | The second file starts with a fresh ranker. Input past 32 MiB of PCM uses a temporary file and still yields the same text as resident PCM. |
| Request `--backend cuda` on a machine without the required CUDA libraries. | The explicit request fails. No CPU result is reported as CUDA. |
| Pass several recordings, including silence, to the CLI with `--jsonl`. | Each row reports its own `segments` count and `compute_s`. Model time is positive and at most `elapsed_s`. Silence yields no words. |
| Run the CLI with `--lang ja --fetch`, then pass a file with `--lang ja-Hira`. | One Japanese package downloads. The second run uses hiragana. |
| Use an unknown language or pass a different package with `--model`. | The CLI rejects the request before parsing model tensors. |
| Follow the Mac cross-compilation instructions and run `make linux windows`. | The build produces x86-64 ELF and x64 PE32+ executables without downloading model weights. |
| Use identical local weights and the fixture WAV on a machine without an available GPU. Run each binary with `cpu` and `auto`. | Each command succeeds, reports CPU and produces the same UTF-8 text. |
| Request `--backend amd`. | Only an AMD Vulkan adapter qualifies. The command fails when one is unavailable. |
| Run `make cuda`, `make metal` or `make coreml` on supported hardware. | The target installs pinned dependencies and transcribes a short Russian recording on the accelerator. Core ML also checks the convolution plan. |
| Run the [native model benchmark](benchmarks.md#model-only) on the same WAV twice. | The report includes the audio and model hashes, individual times, best speed and median speed. Each timed pass must reproduce the full reference transcript segment by segment. |
| Pass a wrong sample rate, an empty WAV or an unsupported profile to the model benchmark. | The command rejects the input. It does not report a speed for an invalid run. |
| Run the native queue benchmark with `--strict`. | An empty segment or a change in output fails the check. Inspect `summary.json` before comparing any throughput figures. |

## GitHub Pages

| Action | Expected result |
| --- | --- |
| Push to `main` while the repository is private. | Actions tests the app under `/tinyasr-gpu/` and rehearses publication. The remote `gh-pages` branch stays unchanged. |
| Change visibility from private to public. | The `public` event triggers a build without a new source commit. The deployment branch contains only the site, `revision.txt` and `.nojekyll`. |
| Update `main` after publication. | The deployment extends the history of `gh-pages`. The availability check waits until the site linked in the README serves the new SHA in `revision.txt`. |
| Repeat an identical build or retry a superseded revision. | An identical site adds no commit. An obsolete build cannot overwrite a newer one. |
| Open the public site without signing in. | The app loads from its project path. Each one-hour sample produces a timestamped TXT. The source link and the embedded README video are publicly accessible. |
