// Exercise the actual preview callbacks without a device, weights or network.
import assert from 'node:assert/strict';

export async function checkLiveTranscript(browser,url) {
  for (const width of [1220,360]) {
    const page=await browser.newPage({locale:'ru-RU',viewport:{width,height:780},reducedMotion:'no-preference'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    try {
      await page.goto(url);
      const result=await page.evaluate(async()=>{
        const {liveTranscript}=await import('./live-transcript.js');
        const $=id=>document.getElementById(id);
        const text=$('liveText'), pane=$('livePane'), count=$('liveSpeakerCount');
        $('choose').classList.add('capturing');
        $('recorder').hidden=false;
        await document.fonts.ready;
        let cb;
        const asr={transcribe(_,options){cb=options;return new Promise(()=>{});}};
        const stop=new AbortController();
        liveTranscript(asr,{},{signal:stop.signal});
        const frame=()=>new Promise(requestAnimationFrame);
        const part=(start,body,end=start+8)=>({start,end,text:body,
          words:Array.from(body.matchAll(/\S+/gu),(m,i)=>({
            start:start+i+.1,end:start+i+.8,from:m.index,to:m.index+m[0].length
          }))});
        const pair=[{speaker:1,start:0,end:3},{speaker:2,start:3,end:40}];
        const voices=(speakerCount,turns)=>cb.onSpeakerProgress({type:'partial',speakerCount,turns});
        const say=async parts=>{cb.onPartial(parts);await frame();};
        const commit=async p=>{cb.onProgress({type:'segment',...p});await frame();};
        function coords(word){
          const reader=document.createTreeWalker(text,NodeFilter.SHOW_TEXT);
          let node;
          while ((node=reader.nextNode())) if (node.data.includes(word)) {
            const range=document.createRange(), n=node.data.indexOf(word);
            range.setStart(node,n);range.setEnd(node,n+word.length);
            const {x,y}=range.getBoundingClientRect();
            return [Math.round(x),Math.round(y)];
          }
        }
        const first=part(0,'Оставим заявку сегодня.');
        const more=part(0,'Оставим заявку сегодня. Хорошо, давайте.');
        await say([first]);
        const initial=coords('Оставим'), row=text.firstChild;
        const solo=count.hidden && !text.querySelector('[data-speaker]');
        const active=text.getAnimations({subtree:true});
        for(const animation of active) animation.pause();
        // A normal new prefix can revise the times of all earlier words.
        await say([{...more,words:more.words.map(w=>({...w,start:w.start+.85,end:w.end+.85}))}]);
        const retained=row===text.firstChild;
        const running=text.getAnimations({subtree:true});
        const continued=active.length>0 && active.every(a=>running.includes(a));
        for(const animation of active) animation.play();
        const incoming=running.filter(a=>!active.includes(a)).map(a=>({
          word:a.effect.target.textContent.trim(),delay:a.effect.getTiming().delay
        }));
        await say([more]);
        const before=count.hidden;
        voices(2,pair);
        const atomic=count.hidden===before;
        await frame();
        const changed=coords('Оставим');
        const snapshot=()=>[count.innerText,text.innerText,coords('Оставим'),coords('Хорошо'),pane.scrollHeight];
        const layout=snapshot(), previous=[...text.children];
        const during=[];
        for(const [n,turns] of [[1,[pair[0]]],[0,[]],[2,pair]]) {
          voices(n,turns);await frame();during.push(snapshot());
        }
        // Two temporary ASR windows can describe exactly the same two turns.
        await say([part(0,'Оставим заявку',2),part(2,'сегодня. Хорошо, давайте.')]);
        during.push(snapshot());
        await say([more]);
        await commit(more);
        const promoted=previous.every((r,i)=>r===text.children[i]&&!r.classList.contains('draft'));
        const confirmed=$('livePhrase').textContent;
        // The last preview may extend beyond a newly confirmed window.
        await say([part(8,'Раз два три четыре пять шесть.')]);
        await commit(part(8,'Раз два три',11));
        const tail=text.innerText;
        await say([part(11,'четыре пять шесть.')]);
        const revised=text.innerText;
        for (let i=0;i<20;i++) await commit(part(11+8*i,'Важная строка '+i));
        const reading=text.children[9];
        pane.scrollTop+=reading.getBoundingClientRect().top-pane.getBoundingClientRect().top-8;
        await frame();await frame();
        const anchored=reading.getBoundingClientRect().top;
        if (Math.abs(anchored-pane.getBoundingClientRect().top-8)>1) throw Error('Target line was not in view');
        voices(3,[{speaker:1,start:0,end:1},{speaker:3,start:1,end:3},pair[1]]);
        await frame();
        await say([part(171,'Дальше разговор продолжается.')]);
        const stayed=!$('liveFollow').hidden && reading.isConnected &&
          Math.abs(anchored-reading.getBoundingClientRect().top)<1;
        $('liveFollow').click();
        const follows=pane.scrollHeight-pane.clientHeight-pane.scrollTop<2;
        stop.abort();
        const cleared=!text.childElementCount&&!text.getAnimations({subtree:true}).length;
        const short=new AbortController();
        const take=liveTranscript(asr,{},{signal:short.signal});
        await say([part(0,first.text,3.8)]);
        const reply={...more,words:more.words.map((w,i)=>i<3?w:{...w,start:w.start+1,end:w.end+1})};
        await say([reply]);
        const newPhrase=coords('Хорошо');
        voices(2,pair);
        await frame();
        const labeled=coords('Хорошо');
        await take.settle();
        take.finish({}, {onAudio(){},onLiveTurns(){}});
        const pending=$('waiting').querySelectorAll('[data-speaker]').length;
        short.abort();
        // A slow last window must not replace the whole preview with just
        // the confirmed prefix. Release the real document in one update.
        $('waiting').replaceChildren();
        const late=new AbortController();
        const answer=Promise.withResolvers();
        const full=liveTranscript({transcribe(_,options){cb=options;return answer.promise;}},{},{signal:late.signal});
        const prefix=[more,...Array.from({length:12},(_,i)=>part((i+1)*8,'Строка '+i))];
        for (const p of prefix) cb.onProgress({type:'segment',...p});
        const start=prefix.at(-1).end;
        await say([part(start,'А это продолжение.')]);
        voices(2,pair);
        await frame();
        const beforeStop=text.textContent;
        const published=[];
        let projected;
        await full.settle();
        const {showResult}=await import('./display.js');
        showResult(true);
        const waiting=$('waiting');
        waiting.hidden=false;
        const done=full.finish({}, {
          onAudio(){}, onWaveform(){}, onLiveTurns(turns){projected=turns===pair && published.length;},
          onProgress(data){if(data.type==='segment') published.push(data.text);}
        });
        await frame();
        const stillVisible=waiting.textContent===beforeStop;
        const atStart=waiting.scrollHeight>waiting.clientHeight && waiting.scrollTop===0;
        cb.onProgress({type:'segment',...part(start,'И это продолжение.')});
        const noFlash=!published.length;
        cb.onProgress({type:'transcribed'});
        answer.resolve({});
        await done;
        showResult(false);
        return {initial,changed,solo,retained,continued,incoming,atomic,layout,during,promoted,confirmed,
          tail,revised,stayed,follows,cleared,pending,newPhrase,labeled,stillVisible,noFlash,
          atStart,projected,published};
      });
      assert.equal(result.solo,true);
      for (const frame of result.during) assert.deepEqual(frame,result.layout,'interim grouping collapsed the conversation');
      assert.deepEqual(result.changed,result.initial,'speaker names moved the first word');
      assert.ok(result.retained && result.promoted && result.atomic,'draft and speaker updates must keep their rows');
      assert.ok(result.continued,'a fast append cut off the preceding word animations');
      assert.deepEqual(result.incoming.map(a=>a.word),['Хорошо,','давайте.']);
      assert.equal(result.incoming[0].delay,0);
      assert.ok(result.incoming[1].delay>=32 && result.incoming[1].delay<=150,
        'words arriving together should appear separately without a long queue');
      assert.equal(result.confirmed,'Оставим заявку сегодня. Хорошо, давайте.');
      for(const stage of [result.tail,result.revised]) assert.equal(stage.match(/четыре пять шесть/g)?.length,1);
      assert.ok(result.stayed,'regrouping above the viewport moved the line being read');
      assert.ok(result.follows,'jump to latest failed');
      assert.ok(result.cleared,'a cancelled draft survived');
      assert.equal(result.pending,2,'a short recording lost speaker labels before the first confirmation');
      assert.deepEqual(result.newPhrase,result.labeled,'a reply after a pause moved when its speaker arrived');
      assert.ok(result.stillVisible && result.noFlash,'a slow finish dropped the latest reply');
      assert.ok(result.atStart,'the pending document must open at the same position as the player');
      assert.deepEqual(result.published,['Оставим заявку сегодня. Хорошо, давайте.',
        ...Array.from({length:12},(_,i)=>'Строка '+i),'И это продолжение.']);
      assert.equal(result.projected,result.published.length,'preview labels must accompany all confirmed words');
      const liveWords=await page.evaluate(async()=>{
        const {liveTranscript}=await import('./live-transcript.js');
        const controller=new AbortController();
        let send;
        const asr={transcribe(_,cb){send=cb.onPartial;return new Promise(()=>{});}};
        liveTranscript(asr,{},{signal:controller.signal});
        const pane=document.getElementById('liveText');
        const read=()=>Array.from(pane.querySelectorAll('bdi'),e=>e.textContent.trim()).join(' ');
        const seen=[];
        let end=.5;
        async function pause() {
          await new Promise(resolve=>setTimeout(resolve,350));
          await new Promise(requestAnimationFrame);
        }
        async function speech(text,...margins) {
          const words=Array.from(text.matchAll(/\p{L}+/gu),(m,i)=>({
            from:m.index,to:m.index+m[0].length,start:i*.2,end:i*.2+.19,margin:6
          }));
          margins.forEach((margin,i)=>{words.at(i-margins.length).margin=margin;});
          end+=.128;
          send([{start:0,end,text,words}]);
          await new Promise(requestAnimationFrame);
          seen.push(read());
        }
        await speech('Стоит.');
        await speech('Стоит уделить корпус.',.25);
        await speech('Стоит уделить по-новому',.125,.5);
        await speech('Стоит уделить полчаса',.5);
        await speech('Стоит уделить полчаса',.75);
        await speech('');
        await speech('Стоит уделить полчаса сегодня');
        await speech('Стоит уделить полчаса сегодня вечером',.25);
        await pause();
        const paused=read();
        await speech('Стоит уделить полчаса сегодня вечером дома',.5);
        controller.abort();
        await pause();
        const after=read(),firstTake=seen.slice();
        const next=new AbortController();
        liveTranscript(asr,{},{signal:next.signal});
        end=.5;
        await speech('Готово.');
        await pause();
        const sentence=read();
        await speech('');
        await pause();
        const silence=read();
        next.abort();
        return {seen:firstTake,paused,after,sentence,silence};
      });
      const phrase='Стоит уделить полчаса';
      assert.deepEqual(liveWords.seen,['Стоит','Стоит уделить','Стоит уделить','Стоит уделить',phrase,phrase,
        phrase+' сегодня',phrase+' сегодня',phrase+' сегодня вечером'],
        'show supported words immediately and avoid flashing uncertain endings');
      assert.equal(liveWords.paused,phrase+' сегодня вечером','a pause stranded the last word');
      assert.equal(liveWords.after,'','a late word came back after cancellation');
      assert.equal(liveWords.sentence,'Готово.','a silent pause lost the sentence ending');
      assert.equal(liveWords.silence,'','stale words survived the last empty hypothesis');
      const backlog=await page.evaluate(async()=>{
        const {liveTranscript}=await import('./live-transcript.js');
        const stop=new AbortController();
        const text='Уже можно читать этот ответ';
        const words=Array.from(text.matchAll(/\S+/gu),(m,i)=>({
          from:m.index,to:m.index+m[0].length,start:i*.4,end:i*.4+.35
        }));
        const asr={transcribe(_,cb) {
          cb.onPartial([{start:0,end:2,text,words}]);
          return new Promise(()=>{});
        }};
        liveTranscript(asr,{length:3*16000},{signal:stop.signal});
        await new Promise(requestAnimationFrame);
        const body=document.querySelector('#liveText bdi');
        const state=[body.textContent,...Array.from(body.querySelectorAll('.live-word'),e=>e.textContent)];
        stop.abort();
        return state;
      });
      assert.deepEqual(backlog,['Уже можно читать этот ответ','ответ'],
        'waiting words should be immediately readable when the mic is ahead');
      await page.emulateMedia({reducedMotion:'reduce'});
      const quiet=await page.evaluate(async()=>{
        const {liveTranscript}=await import('./live-transcript.js');
        const controller=new AbortController();
        const preview=[
          {text:'你好，',start:0,end:1,words:[{from:0,to:2,start:0,end:.8}]},
          {text:'世界！',start:1,end:2,words:[{from:0,to:2,start:1,end:1.5}]}
        ];
        const asr={transcribe(_,cb){cb.onPartial(preview);return new Promise(()=>{});}};
        liveTranscript(asr,{},{signal:controller.signal});
        await new Promise(requestAnimationFrame);
        const body=document.querySelector('#liveText bdi');
        const state=[body.textContent,body.getAnimations({subtree:true}).length];
        controller.abort();
        return state;
      });
      assert.deepEqual(quiet,['你好，世界！',0]);
      const focused=await page.evaluate(async()=>{
        const {replaceTranscript}=await import('./reader.js');
        const {showResult}=await import('./display.js');
        showResult(true);
        document.getElementById('waiting').hidden=true;
        const lines=['Первый','Второй','Третий'].map((text,i)=>({
          start:i,end:i+1,text,speaker:i+1,speakerName:'Участник '+(i+1),
          words:[{from:0,to:text.length,start:i,end:i+1}]
        }));
        replaceTranscript(lines);
        const stamp=document.querySelectorAll('#text .stamp')[1];
        stamp.focus();
        stamp.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}));
        const before=document.activeElement.textContent;
        replaceTranscript(lines,()=>{});
        const after=document.activeElement.textContent;
        const joined={start:0,end:2,text:'Первый Второй',words:[lines[0].words[0],
          {...lines[1].words[0],from:7,to:13}]};
        replaceTranscript([joined,lines[2]],()=>{});
        return [before,after,document.activeElement.textContent];
      });
      assert.deepEqual(focused,['Второй','Второй','Второй'],'regrouping moved keyboard focus');
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
}
