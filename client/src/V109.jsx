import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getSocket, getDeviceId } from './api.js';
import { AdvertiserDashboard, AdsModeration } from './AdsV1010.jsx';
import { useGlobalSettings } from './globalConfig.js';
import { backgroundPlayState, backgroundReturnToast, mediaSessionTitle, visibilityAction, mediaSessionPosition, artworkList, RESUME_RETRY_DELAYS_MS } from './backgroundPlay.js';

export const isPremiumUser=(u)=>!!(u?.isPremium||u?.premium?.active||(u?.premium?.until&&new Date(u.premium.until)>new Date()));
/* v11.4.2: ad-free promo benefit — ads off only, NOT Premium. */
export const isAdFreeUser=(u)=>!!(u?.isAdFree||u?.adFree?.active||((u?.adFreeUntil||u?.adFree?.until)&&new Date(u.adFreeUntil||u.adFree.until)>new Date()));
export const adsOffUser=(u)=>isPremiumUser(u)||isAdFreeUser(u);
export function setMediaSession({title,artist,album,artwork,onPlay,onPause,onSeek,onStop,position,duration,playbackRate,playing}={}){
 try{
  if(!('mediaSession'in navigator))return;
  navigator.mediaSession.metadata=new window.MediaMetadata({title:title||'Telnexa',artist:artist||'Telnexa',album:album||'Telnexa',artwork:artworkList(artwork)});
  /* Each handler in its own try: Safari throws on actions it does
     not support, and one throw must not lose play/pause. Handlers are
     registered even while paused, so the lock-screen play button
     works after iOS pauses the embed (v11.3.1). */
  const set=(action,fn)=>{try{navigator.mediaSession.setActionHandler(action,fn||null);}catch{}};
  set('play',onPlay); set('pause',onPause); set('stop',onStop||onPause);
  set('seekto',onSeek?(d)=>onSeek('seekto',d):null);
  set('seekbackward',onSeek?(d)=>onSeek('seekbackward',d):null);
  set('seekforward',onSeek?(d)=>onSeek('seekforward',d):null);
  if(playing!==undefined){try{navigator.mediaSession.playbackState=playing?'playing':'paused';}catch{}}
  const posState=mediaSessionPosition({duration,position,playbackRate});
  if(posState){try{navigator.mediaSession.setPositionState(posState);}catch{}}
 }catch{}
}
export function useBackgroundPlay({user,playing,pause,play,title,artist,artwork,position,duration,playbackRate,onSeek,adActive,onResume,onHidden}){
 const settings=useGlobalSettings();const[upsell,setUpsell]=useState(false);const[returned,setReturned]=useState('');
 const pref=typeof localStorage!=='undefined'?localStorage.getItem('stb_background_play')||'on':'on';
 const state=backgroundPlayState({user,pref,adminEnabled:settings?.v109?.backgroundPlay!==false});
 const premium=state.premium;const enabled=state.active;
 const hiddenAt=useRef(0);const wasPlaying=useRef(false);const userPaused=useRef(false);
 const retryTimers=useRef([]);
 const meta=mediaSessionTitle({showTitle:title,channelName:artist});
 /* Latest callbacks/values in refs: lock-screen handlers registered
    once must never call a stale play/pause or read a stale gate. */
 const liveRef=useRef({});
 liveRef.current={play,pause,onSeek,onResume,onHidden,enabled,premium,playing,adActive,position,duration,playbackRate,meta,artwork};
 const retryPlay=()=>{
   retryTimers.current.forEach(clearTimeout);retryTimers.current=[];
   RESUME_RETRY_DELAYS_MS.forEach((ms)=>{retryTimers.current.push(setTimeout(()=>{
     const L=liveRef.current;
     if(!L.enabled||L.adActive||userPaused.current)return;
     try{L.play?.();}catch{}
     try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='playing';}catch{}
   },ms));});
 };
 const handlers={
   onPlay:()=>{const L=liveRef.current;if(!L.enabled||L.adActive){try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='paused';}catch{}return;}
     userPaused.current=false;L.onResume?.();retryPlay();},
   onPause:()=>{userPaused.current=true;retryTimers.current.forEach(clearTimeout);
     try{liveRef.current.pause?.();}catch{}
     try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='paused';}catch{}},
   onSeek:(action,details)=>{const L=liveRef.current;if(!L.enabled||L.adActive)return;L.onSeek?.(action,details||{});},
 };
 const handlersRef=useRef(handlers);handlersRef.current=handlers;
 /* Metadata + handlers + playbackState, playing or paused (but never
    claim the session during an ad — the ad is not the show). */
 useEffect(()=>{
   if(adActive){try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='paused';}catch{}return;}
   const h=handlersRef.current;
   setMediaSession({...meta,artwork,playing,position,duration,playbackRate,
     onPlay:h.onPlay,onPause:h.onPause,onSeek:h.onSeek});
 },[playing,title,artist,artwork,adActive]); // eslint-disable-line
 /* Keep lock-screen progress honest (was stuck at 0:00): refresh the
    position state as playback moves, throttled to ~5s steps. */
 const lastPosState=useRef(-99);
 useEffect(()=>{
   if(adActive||Math.abs((position||0)-lastPosState.current)<5)return;
   const posState=mediaSessionPosition({duration,position,playbackRate});
   if(!posState)return;
   lastPosState.current=position||0;
   try{navigator.mediaSession?.setPositionState?.(posState);}catch{}
 },[position,duration,playbackRate,adActive]);
 useEffect(()=>{
   const onHidden=()=>{
     if(hiddenAt.current)return; /* visibility + pagehide both fire */
     hiddenAt.current=Date.now();wasPlaying.current=!!liveRef.current.playing;
     const L=liveRef.current;
     const action=visibilityAction({hidden:true,playing:L.playing,premium:L.premium,enabled:L.enabled,adActive:L.adActive});
     if(action==='keep'){
       const h=handlersRef.current;
       setMediaSession({...L.meta,artwork:L.artwork,playing:true,position:L.position,duration:L.duration,playbackRate:L.playbackRate,
         onPlay:h.onPlay,onPause:h.onPause,onSeek:h.onSeek});
       L.onHidden?.(); /* custom sources: auto picture-in-picture */
     }else if(action==='pause'||action==='pause-upsell'){
       try{L.pause?.();}catch{}
       if(action==='pause-upsell')setUpsell(true);
     }
   };
   const onShown=()=>{
     if(!hiddenAt.current)return;
     const L=liveRef.current;
     const toast=backgroundReturnToast({hiddenAt:hiddenAt.current,wasPlaying:wasPlaying.current,premium:L.premium,enabled:L.enabled});
     const action=visibilityAction({hidden:false,wasPlaying:wasPlaying.current,premium:L.premium,enabled:L.enabled,adActive:L.adActive});
     hiddenAt.current=0;wasPlaying.current=false;
     if(toast){setReturned(toast);setTimeout(()=>setReturned(''),6000);}
     /* Auto-resume: live resync first, then retry play (iOS often
        refuses the first attempt). Never override a lock-screen
        pause the user tapped on purpose. */
     if(action==='resume'&&!userPaused.current){L.onResume?.();retryPlay();}
   };
   const onVis=()=>{if(document.visibilityState==='hidden')onHidden();else onShown();};
   document.addEventListener('visibilitychange',onVis);
   window.addEventListener('pagehide',onHidden);
   window.addEventListener('pageshow',onShown);
   return()=>{document.removeEventListener('visibilitychange',onVis);
     window.removeEventListener('pagehide',onHidden);
     window.removeEventListener('pageshow',onShown);
     retryTimers.current.forEach(clearTimeout);};
 },[]); // eslint-disable-line
 const notice=<>
   {returned&&<div className="v11-bg-toast" role="status">▶ {returned} — Background Play is ON. <button type="button" aria-label="Dismiss" onClick={()=>setReturned('')}>✕</button></div>}
   {upsell&&<div className="v109-upsell" role="alert">⏸ Paused — screen-off/background play is a <b>Premium</b> feature. <Link to="/profile">Go Premium</Link> <button type="button" aria-label="Dismiss" onClick={()=>setUpsell(false)}>✕</button></div>}
 </>;
 return{premium,enabled,state,upsell,setUpsell,returned,notice};}

export function BackgroundPlayHelp({compact}={}){
 return <div className="v1131-bg-help" role="note" aria-label="Background play help">
  <strong>📱 Background play on iPhone</strong>
  <ol>
    <li>Play a channel here in Watch (Premium, Background Play ON).</li>
    <li>Lock the phone or switch apps — sound should keep playing.</li>
    <li>If it pauses, tap <b>▶ Play on the lock screen</b> — Telnexa retries playback for you.</li>
    <li>Coming back to Telnexa resumes automatically and jumps back to LIVE.</li>
  </ol>
  {!compact&&<p>Honest limit: iOS may still pause YouTube embeds when the screen locks — that is an Apple/YouTube rule no website can override. Direct MP4/HLS channels keep playing best, and picture-in-picture works for those. Free pauses off-screen; Premium attempts background play.</p>}
 </div>;
}

/* v11 Profile panel: see it, test it, honest limits. */
export function BackgroundPlayPanel({user}){
 const settings=useGlobalSettings();
 const [pref,setPref]=useState(()=>{try{return localStorage.getItem('stb_background_play')||'on'}catch{return 'on'}});
 const [testMsg,setTestMsg]=useState('');
 const state=backgroundPlayState({user,pref,adminEnabled:settings?.v109?.backgroundPlay!==false});
 const supported=typeof navigator!=='undefined'&&'mediaSession'in navigator;
 const runTest=()=>{
   setMediaSession({title:'Telnexa background play test',artist:'Telnexa',album:'Telnexa',artwork:'/icon-512.png'});
   try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='playing';}catch{}
   setTestMsg(state.active
     ? 'Test ready: play any channel in Watch, then lock your phone or switch apps. The lock screen should show the show title and sound should keep playing. Come back and Telnexa will toast “Played in background …”.'
     : state.state==='locked'
       ? 'You are on Free, so Watch will pause when the screen locks and show the Premium upsell — that is the test result for Free. Go Premium above, then repeat: play, lock screen, sound continues.'
       : 'Background Play is off, so Watch will pause when the screen locks. Turn it on above, play a channel, lock the screen — sound should continue.');
 };
 return <section className="panel v11-bg-panel" aria-label="Background play">
  <h3>Background play <span className={`v11-bg-pill ${state.state}`}>{state.label}</span></h3>
  <p>{state.detail}</p>
  <ol className="v11-bg-steps">
    <li>Open <Link className="inline-link" to="/watch">Watch</Link> and play a channel — the player shows a “{state.label}” pill at the top.</li>
    <li>Lock your phone or switch to another app.</li>
    <li>Check the lock screen: it shows the show title with play/pause and progress. If iOS paused it, tap <b>▶ Play on the lock screen</b>.</li>
    <li>Return to Telnexa — you will see “Played in background …”.</li>
  </ol>
  <BackgroundPlayHelp />
  <label className="v11-bg-toggle"><input type="checkbox" checked={pref!=='off'} disabled={!state.premium}
    onChange={e=>{const v=e.target.checked?'on':'off';setPref(v);try{localStorage.setItem('stb_background_play',v)}catch{}}} />
    Background play {state.premium?'(Premium)':'(Premium feature — Free pauses off-screen)'}</label>
  <div className="row">
    <button type="button" className="btn btn-primary" onClick={runTest}>Test background play</button>
    <Link className="btn btn-glass" to="/watch">Open Watch to test</Link>
  </div>
  {testMsg&&<p className="notice banner" role="status">{testMsg}</p>}
  <p className="muted small">Lock-screen controls: {supported?'supported on this browser':'not supported on this browser — playback may still continue, without lock-screen buttons'}. Honest limit: iOS may still pause YouTube embeds when the screen locks — an Apple/YouTube rule no website can override. Direct MP4/HLS channels keep playing best. Picture-in-picture is Premium too.</p>
 </section>;
}

export function CricketCard({compact}){const[matches,setMatches]=useState([]);const settings=useGlobalSettings();
 const load=()=>api('/api/cricket/matches').then(d=>setMatches(d.matches||[])).catch(()=>{});
 useEffect(()=>{if(settings?.v109?.cricket===false)return;load();const s=getSocket();const on=()=>load();s?.on('cricket:updated',on);s?.on('cricket:reaction',on);return()=>{s?.off('cricket:updated',on);s?.off('cricket:reaction',on)}},[]);
 if(settings?.v109?.cricket===false||!matches.length)return null;const m=matches.find(x=>x.status==='live')||matches[0];
 const react=e=>api(`/api/cricket/matches/${m.id}/react`,{method:'POST',body:{emoji:e}}).then(load).catch(()=>{});
 const follow=()=>api(`/api/cricket/matches/${m.id}/follow`,{method:'POST',body:{}}).then(d=>{if(d.following&&m.mediaSession)setMediaSession({...m.mediaSession,artwork:'/icon-512.png'});load()}).catch(()=>{});
 return <section className={`v109-cricket ${compact?'compact':''}`} aria-label="Cricket live"><div className="v109-cricket-head"><span>🏏 CRICKET {m.status==='live'?'• LIVE':m.status}</span><button onClick={follow}>{m.following?'🔔 Following':'Follow score'}</button></div>
 <strong>{m.teamA} {m.scoreA||'—'} <em>vs</em> {m.teamB} {m.scoreB||'—'}</strong><p>{m.format}{m.overs?` · ${m.overs} overs`:''}{m.summary?` · ${m.summary}`:''}</p>
 {!compact&&<><div className="v109-reactions">{['🔥','👏','😱','❤️','🏏'].map(e=><button key={e} onClick={()=>react(e)}>{e} {m.reactions?.[e]||0}</button>)}</div>
 <ul>{(m.ballByBall||[]).slice(-4).reverse().map((b,i)=><li key={i}><b>{b.over}</b> {b.text}</li>)}</ul>
 <small>Follow = score on phone lock-screen media controls + big-moment notifications. True iOS Live Activities need a native app.</small></>}</section>;}

export function TakeoverOverlay({channelId}){const[t,setT]=useState(null);const[hide,setHide]=useState(false);const settings=useGlobalSettings();
 useEffect(()=>{if(settings?.v109?.takeover===false)return;const load=()=>api(`/api/takeovers/active${channelId?`?channelId=${channelId}`:''}`).then(d=>setT(d.takeover)).catch(()=>{});load();const s=getSocket();s?.on('takeover:updated',load);const iv=setInterval(load,60000);return()=>{s?.off('takeover:updated',load);clearInterval(iv)}},[channelId]);
 if(!t||hide||sessionStorage.getItem(`takeover-${t.id}`))return null;
 const emoji={birthday:'🎂',diwali:'🪔',christmas:'🎄',newyear:'🎆',anniversary:'💖',custom:'🎉'}[t.theme]||'🎉';
 return <div className={`v109-takeover theme-${t.theme}`} role="dialog" aria-label={t.title}><div className="v109-confetti" aria-hidden="true">{Array.from({length:40}).map((_,i)=><i key={i} style={{left:`${(i*37)%100}%`,animationDelay:`${(i%10)*0.3}s`,background:['#22d3ee','#a78bfa','#fbbf24','#34d399','#fb7185'][i%5]}}/>)}</div>
 {t.photoUrl&&<img src={t.photoUrl} alt=""/>}<div className="v109-takeover-emoji">{emoji}</div><h2>{t.title}</h2>{t.person&&<h3>{t.person}</h3>}<p>{t.message}</p>
 <button onClick={()=>setHide(true)}>Continue watching</button><button className="ghost" onClick={()=>{sessionStorage.setItem(`takeover-${t.id}`,'1');setHide(true)}}>Don't show again</button></div>;}

export function TakeoverStudio(){const[f,setF]=useState({title:'Happy Birthday!',person:'',message:'Wishing you a wonderful day 🎉',theme:'birthday',startsAt:new Date().toISOString().slice(0,16),endsAt:new Date(Date.now()+86400000).toISOString().slice(0,16),scope:'mine',photoUrl:''});const[msg,setMsg]=useState('');const[list,setList]=useState([]);
 const load=()=>api('/api/takeovers').then(d=>setList(d.takeovers||[])).catch(()=>{});useEffect(()=>{load()},[]);
 const submit=async e=>{e.preventDefault();try{await api('/api/takeovers',{method:'POST',body:{...f,startsAt:new Date(f.startsAt).toISOString(),endsAt:new Date(f.endsAt).toISOString()}});setMsg('Takeover scheduled 🎉 It will appear fullscreen on your TV/mobile in its time window.');load()}catch(err){setMsg(err.message)}};
 return <section className="panel v109-panel"><h3>🎂 Birthday / Festival Takeover</h3><form onSubmit={submit} className="v109-form">
 <input value={f.title} onChange={e=>setF({...f,title:e.target.value})} placeholder="Title"/><input value={f.person} onChange={e=>setF({...f,person:e.target.value})} placeholder="Person / event"/>
 <select value={f.theme} onChange={e=>setF({...f,theme:e.target.value})}>{['birthday','diwali','christmas','newyear','anniversary','custom'].map(x=><option key={x}>{x}</option>)}</select>
 <textarea value={f.message} onChange={e=>setF({...f,message:e.target.value})}/><label>Starts<input type="datetime-local" value={f.startsAt} onChange={e=>setF({...f,startsAt:e.target.value})}/></label><label>Ends<input type="datetime-local" value={f.endsAt} onChange={e=>setF({...f,endsAt:e.target.value})}/></label>
 <input value={f.photoUrl} onChange={e=>setF({...f,photoUrl:e.target.value})} placeholder="Photo URL (optional)"/><button>Schedule takeover</button></form>{msg&&<p>{msg}</p>}
 {list.map(t=><p key={t.id}>{t.title} · {new Date(t.startsAt).toLocaleString()} <button onClick={()=>api(`/api/takeovers/${t.id}`,{method:'DELETE'}).then(load)}>Delete</button></p>)}</section>;}

export function TrailerMaker({channel,shows}){const[plan,setPlan]=useState(null);const[playing,setPlaying]=useState(false);const[msg,setMsg]=useState('');const canvasRef=useRef(null);
 const make=async()=>{try{const d=await api(`/api/channels/${channel.id}/trailer`,{method:'POST',body:{}});setPlan(d.plan);setPlaying(true);setMsg('Trailer preview playing (15s). Download WebM where your browser supports recording.')}catch(e){setMsg(e.message)}};
 const download=async()=>{const canvas=canvasRef.current;if(!canvas||!window.MediaRecorder){setMsg('Recording not supported in this browser — animated preview still works.');return}const stream=canvas.captureStream(30);const rec=new MediaRecorder(stream,{mimeType:MediaRecorder.isTypeSupported('video/webm')?'video/webm':''});const chunks=[];rec.ondataavailable=e=>chunks.push(e.data);rec.onstop=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(chunks,{type:'video/webm'}));a.download=`${channel.name}-trailer.webm`;a.click()};rec.start();const ctx=canvas.getContext('2d');const start=Date.now();const draw=()=>{const t=(Date.now()-start)/1000;ctx.fillStyle='#06202a';ctx.fillRect(0,0,1280,720);ctx.fillStyle='#22d3ee';ctx.font='bold 72px sans-serif';ctx.textAlign='center';ctx.fillText(plan?.channelName||channel.name,640,300);ctx.fillStyle='#fff';ctx.font='42px sans-serif';ctx.fillText(t<5?plan?.nowTitle||'':t<10?plan?.nextTitle||'':'Watch on Telnexa',640,420);if(t<15)requestAnimationFrame(draw);else rec.stop()};draw();setMsg('Recording 15s trailer… keep this tab open.')};
 if(!channel)return null;return <section className="panel v109-panel"><h3>🎬 Channel Trailer Auto-Maker</h3><p>One tap: 15-second trailer from logo, posters, now/next.</p><button onClick={make}>Make trailer</button>
 {plan&&<div className={`v109-trailer ${playing?'playing':''}`}>{plan.posters.map((p,i)=><img key={i} src={p} alt="" style={{animationDelay:`${i*2.5}s`}}/>)}<div><strong>{plan.channelName}</strong><span>{plan.nowTitle}</span><em>Watch on Telnexa</em></div></div>}
 {plan&&<><button onClick={download}>⬇ Download WebM</button> <a target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(`▶️ ${channel.name} on Telnexa — ${plan.tagline}`)}`}>Share WhatsApp</a> <button onClick={()=>navigator.clipboard?.writeText(`${channel.name} on Telnexa`)}>Copy</button></>}
 <canvas ref={canvasRef} width="1280" height="720" hidden/>{msg&&<p>{msg}</p>}</section>;}

export function AdPlayer({placement='preroll',channelId,category,onDone}){const[ad,setAd]=useState(null);const[elapsed,setElapsed]=useState(0);const[muted,setMuted]=useState(true);const[skipAfter,setSkipAfter]=useState(5);const done=useRef(false);const serveRef=useRef({});const countedRef=useRef(false);
 const sendEvent=(type,extra={})=>{if(!ad)return;api(`/api/ads/${ad.id}/event`,{method:'POST',body:{type,deviceId:getDeviceId(),serveToken:serveRef.current.serveToken,variant:serveRef.current.variant,watchSec:elapsed,visible:document.visibilityState==='visible',...extra}}).catch(()=>{})};
 useEffect(()=>{const t=setTimeout(()=>{if(!done.current){done.current=true;onDone?.()}},8000);api(`/api/ads/serve?placement=${placement}${channelId?`&channelId=${channelId}`:''}${category?`&category=${encodeURIComponent(category)}`:''}`).then(d=>{if(d.ad){serveRef.current={serveToken:d.serveToken,variant:d.variant};setAd(d.ad);setSkipAfter(d.skipAfterSec??5)}else onDone?.()}).catch(()=>onDone?.()).finally(()=>clearTimeout(t));return()=>clearTimeout(t)},[]);
 // Viewable impression only: player visible for at least 2 seconds.
 useEffect(()=>{if(!ad||countedRef.current||elapsed<2)return;if(document.visibilityState!=='visible')return;countedRef.current=true;sendEvent('impression',{watchSec:elapsed,visible:true})},[ad,elapsed]);
 useEffect(()=>{if(!ad)return;const iv=setInterval(()=>setElapsed(e=>e+1),1000);return()=>clearInterval(iv)},[ad]);
 const finish=(type)=>{if(done.current)return;done.current=true;sendEvent(type);onDone?.()};
 if(!ad)return <div className="v109-ad v109-ad-loading" role="status" aria-busy="true"><div className="v109-ad-house">Loading…<br/><strong>Your video will start in a moment</strong></div></div>;const bumper=ad.format==='bumper';const canSkip=!bumper&&elapsed>=skipAfter;const dur=bumper?6:30;
 if(elapsed>=dur)setTimeout(()=>finish('complete'),0);
 const remaining=Math.max(0,Math.ceil(dur-elapsed));
 return <div className="v109-ad" role="dialog" aria-label="Advertisement" data-preroll-gate="ad-first"><div className="v109-ad-media">{ad.mediaType==='video'?<video src={ad.mediaUrl} autoPlay muted={muted} playsInline onEnded={()=>finish('complete')}/>:ad.mediaUrl?<img src={ad.mediaUrl} alt={ad.title}/>:<div className="v109-ad-house">{ad.title}</div>}</div>
 <div className="v109-ad-bar"><span>Ad · {ad.title} <small title="Shown because this advertiser targeted this channel/category/audience">Why this ad?</small><br/><strong>Your video will start after ad · {remaining}s</strong></span>
 <button onClick={()=>setMuted(!muted)}>{muted?'🔇':'🔊'}</button>{ad.ctaUrl&&<a href={ad.ctaUrl} target="_blank" rel="noreferrer" onClick={()=>sendEvent('click')}>{ad.ctaText||'Learn more'} ↗</a>}
 {canSkip?<button className="v109-skip" onClick={()=>finish('skip')}>Skip Ad ⏭</button>:<span>{bumper?'Ad ends soon':`Skip in ${Math.max(0,skipAfter-elapsed)}s`}</span>}</div>
 <div className="v109-ad-progress"><i style={{width:`${Math.min(100,elapsed/dur*100)}%`}}/></div></div>;}

export function AdvertisePage({user}){const settings=useGlobalSettings();const[f,setF]=useState({business:'',contactName:'',contactEmail:user?.email||'',title:'',mediaUrl:'',mediaType:'image',ctaUrl:'',ctaText:'Learn more',targetCategories:'',audience:'all',impressions:1000,days:7,format:'skippable',placement:'both',dailyBudgetGbp:'',dailyCapImpressions:'',pacing:'asap',dayparts:'',creativeBUrl:'',startsAt:new Date().toISOString().slice(0,10),endsAt:new Date(Date.now()+7*86400000).toISOString().slice(0,10)});const[quote,setQuote]=useState(null);const[mine,setMine]=useState([]);const[msg,setMsg]=useState('');const[rates,setRates]=useState(null);
 const load=()=>{if(user)api('/api/ads/mine').then(d=>setMine(d.ads||[])).catch(()=>{})};
 useEffect(()=>{load();api('/api/ads/rates').then(d=>setRates(d)).catch(()=>{});const q=new URLSearchParams(location.search);if(user&&q.get('ad')==='success'&&q.get('session_id'))api('/api/ads/confirm',{method:'POST',body:{sessionId:q.get('session_id')}}).then(d=>{setMsg(d.message);load()}).catch(e=>setMsg(e.message))},[]);
 useEffect(()=>{if(user)api('/api/ads/quote',{method:'POST',body:f}).then(d=>setQuote(d.quote)).catch(()=>{})},[f.impressions,f.days,f.format]);
 const upload=e=>{const file=e.target.files?.[0];if(!file)return;if(file.size>5*1024*1024){setMsg('Media max 5MB — use a link for bigger video.');return}const r=new FileReader();r.onload=()=>setF({...f,mediaUrl:r.result,mediaType:file.type.startsWith('video')?'video':'image'});r.readAsDataURL(file)};
 const apply=async e=>{e.preventDefault();try{const d=await api('/api/ads/apply',{method:'POST',body:{...f,dailyBudgetGbp:Number(f.dailyBudgetGbp)||0,dailyCapImpressions:Number(f.dailyCapImpressions)||0,dayparts:f.dayparts.split(',').map(x=>x.trim().toLowerCase()).filter(Boolean),creativeB:f.creativeBUrl?{mediaUrl:f.creativeBUrl,mediaType:'image'}:null,targetCategories:f.targetCategories.split(',').map(x=>x.trim()).filter(Boolean),startsAt:new Date(f.startsAt).toISOString(),endsAt:new Date(f.endsAt).toISOString()}});setMsg(d.message+(d.warnings?.length?' ⚠️ '+d.warnings.join(' '):''));load()}catch(err){setMsg(err.message)}};
 const saveDraft=async()=>{try{const d=await api('/api/ads/apply',{method:'POST',body:{...f,draft:true,targetCategories:f.targetCategories.split(',').map(x=>x.trim()).filter(Boolean),startsAt:new Date(f.startsAt).toISOString(),endsAt:new Date(f.endsAt).toISOString()}});setMsg(d.message);load()}catch(err){setMsg(err.message)}};
 const pay=async ad=>{try{const d=await api(`/api/ads/${ad.id}/checkout`,{method:'POST',body:{}});location.href=d.url}catch(e){setMsg(e.message)}};
 const canBypass=user?.role==='super_admin'||user?.permissions?.includes('ads.manage');
 const bypass=async ad=>{if(!window.confirm(`Bypass payment and activate "${ad.title}" now? No money will be taken.`))return;try{const d=await api(`/api/ads/${ad.id}/bypass-payment`,{method:'POST',body:{}});setMsg(d.message);load()}catch(e){setMsg(e.message)}};
 const per1000=rates?.rates?.per1000ImpressionsGbp??settings?.v109?.adPer1000Gbp??5;
 const perDay=rates?.rates?.perDayGbp??settings?.v109?.adPerDayGbp??10;
 const skipAfter=rates?.skipAfterSec??settings?.v109?.adSkipAfterSec??5;
 const gbp=n=>`£${Number(n).toFixed(2)}`;
 const packs=[{name:'Starter',icon:'Starter',imp:1000,days:7,blurb:'Test the water — perfect for a local shop or first campaign.'},{name:'Growth',icon:'Growth',imp:5000,days:14,blurb:'Our most popular push — steady presence across channels.',hot:true},{name:'Big Screen',icon:'Premium',imp:20000,days:30,blurb:'Maximum reach — own the living room for a month.'}];
 const pick=p=>{setF(x=>({...x,impressions:p.imp,days:p.days}));document.getElementById('adv-apply')?.scrollIntoView({behavior:'smooth'})};
 const cta=user?<a className="adv-btn" href="#adv-apply">Apply for your ad ↓</a>:<><Link className="adv-btn" to="/login?next=/advertise">Log in & apply</Link><Link className="adv-btn ghost" to="/login?next=/advertise">Create free account</Link></>;
 return <main className="page v109-ads adv-page">
 <section className="adv-hero">
  <video className="adv-hero-media" src="/advertise-hero.mp4" poster="/advertise-hero.jpg" autoPlay muted loop playsInline aria-hidden="true"/>
  <div className="adv-hero-shade"/>
  <div className="adv-hero-copy">
   <span className="adv-eyebrow">Advertise on Telnexa</span>
   <h1>Your business,<br/>on the big screen.</h1>
   <p>Put your ad inside live TV channels people actually watch — pre-roll, mid-roll and homepage offers, on TV and phone. Apply in minutes, pay securely, and your ad goes live automatically. No agency, no waiting.</p>
   <div className="adv-cta-row">{cta}</div>
   <div className="adv-stats">
    <div><strong>{gbp(per1000)}</strong><span>per 1,000 views</span></div>
    <div><strong>{skipAfter}s</strong><span>then skippable</span></div>
    <div><strong>TV + Phone</strong><span>every screen</span></div>
    <div><strong>Auto-live</strong><span>after payment</span></div>
   </div>
  </div>
  <aside className="adv-hero-panel" aria-label="Why advertise on Telnexa">
   <h2>Why Telnexa ads work</h2>
   <ul>
    <li>Seen on the living-room TV, not skipped in a feed</li>
    <li>Target by channel category and audience</li>
    <li>Viewable impressions only — you pay for real views</li>
    <li>Live dashboard with clicks, CTR and invoices</li>
   </ul>
   <p className="adv-panel-foot">From {gbp(per1000)} per 1,000 views</p>
  </aside>
 </section>

 <section className="adv-section"><h2>How it works</h2><div className="adv-steps">
  <article><span>1</span><h3>Apply</h3><p>Tell us about your business, upload your image or video ad, pick who should see it — categories, audience, dates.</p></article>
  <article><span>2</span><h3>Pay</h3><p>Transparent pricing from {gbp(per1000)} per 1,000 views or {gbp(perDay)}/day. Secure checkout, instant confirmation.</p></article>
  <article><span>3</span><h3>Auto live</h3><p>Payment verified? Your ad joins the rotation automatically — then track views and clicks in your dashboard below.</p></article>
 </div></section>

 <section className="adv-section"><h2>Packages</h2><p className="adv-sub">Simple, honest pricing. Bumper ads (6s, non-skippable) are 40% cheaper. Premium viewers are ad-free, so your budget only reaches people who see ads.</p>
 <div className="adv-packs">{packs.map(p=><article key={p.name} className={p.hot?'hot':''}>{p.hot&&<em className="adv-hot">Most popular</em>}<div className="adv-pack-icon">{p.icon}</div><h3>{p.name}</h3><strong className="adv-price">{gbp(p.imp/1000*per1000)}</strong><span>{p.imp.toLocaleString()} views · {p.days} days</span><p>{p.blurb}</p>
 {user?<button className="adv-btn small" onClick={()=>pick(p)}>Choose {p.name}</button>:<Link className="adv-btn small" to="/login?next=/advertise">Choose {p.name}</Link>}</article>)}</div></section>

 <section className="adv-section"><h2>Ad formats</h2><div className="adv-formats">
  <article><h3>⏭️ Skippable pre-roll</h3><p>Plays before a channel starts, skippable after {skipAfter} seconds — just like YouTube. You only pay for real attention.</p></article>
  <article><h3>⚡ 6-second bumper</h3><p>Short, punchy, non-skippable. 40% cheaper — ideal for a logo, offer or reminder.</p></article>
  <article><h3>🏠 Homepage offer</h3><p>Your banner in the Offers section on the Telnexa home screen, with a tap-through button to your shop or page.</p></article>
  <article><h3>🎯 Targeting</h3><p>Pick categories (Movies, Kids, Devotional…), free or all viewers, pre-roll, mid-roll or both — and a frequency cap keeps viewers happy.</p></article>
 </div></section>

 {user?<>
 <section className="adv-section" id="adv-apply"><h2>Apply for your ad</h2><p className="adv-sub">Fill this in, pay, and it goes live automatically. Premium users are ad-free.</p>
 <form onSubmit={apply} className="v109-form panel adv-form">
 {[['business','Business name'],['contactName','Your name'],['contactEmail','Contact email'],['title','Ad title']].map(([k,label])=><label key={k}>{label}<input required value={f[k]} onChange={e=>setF({...f,[k]:e.target.value})}/></label>)}
 <label>Ad media upload (image/video ≤5MB)<input type="file" accept="image/*,video/mp4,video/webm" onChange={upload}/></label>
 <label>…or media link<input value={f.mediaUrl.startsWith('data:')?'':f.mediaUrl} onChange={e=>setF({...f,mediaUrl:e.target.value})} placeholder="https://…"/></label>
 {f.mediaUrl&&(f.mediaType==='video'?<video src={f.mediaUrl} controls className="v109-ad-preview"/>:<img src={f.mediaUrl} alt="" className="v109-ad-preview"/>)}
 <label>CTA link<input value={f.ctaUrl} onChange={e=>setF({...f,ctaUrl:e.target.value})} placeholder="https://your-shop…"/></label><label>CTA text<input value={f.ctaText} onChange={e=>setF({...f,ctaText:e.target.value})}/></label>
 <label>Target categories (comma)<input value={f.targetCategories} onChange={e=>setF({...f,targetCategories:e.target.value})} placeholder="Movies, Kids"/></label>
 <label>Audience<select value={f.audience} onChange={e=>setF({...f,audience:e.target.value})}><option value="all">All</option><option value="free">Free users</option><option value="premium">Premium</option></select></label>
 <label>Format<select value={f.format} onChange={e=>setF({...f,format:e.target.value})}><option value="skippable">Skippable after {skipAfter}s</option><option value="bumper">6s bumper (non-skippable, cheaper)</option></select></label>
 <label>Placement<select value={f.placement} onChange={e=>setF({...f,placement:e.target.value})}><option value="both">Pre + mid-roll</option><option value="preroll">Pre-roll</option><option value="midroll">Mid-roll</option></select></label>
 <label>Impressions<input type="number" value={f.impressions} onChange={e=>setF({...f,impressions:Number(e.target.value)})}/></label><label>Days<input type="number" value={f.days} onChange={e=>setF({...f,days:Number(e.target.value)})}/></label>
 <label>Starts<input type="date" value={f.startsAt} onChange={e=>setF({...f,startsAt:e.target.value})}/></label><label>Ends<input type="date" value={f.endsAt} onChange={e=>setF({...f,endsAt:e.target.value})}/></label>
 <label>Daily budget £ (pacing cap, optional)<input type="number" min="0" step="0.5" value={f.dailyBudgetGbp} onChange={e=>setF({...f,dailyBudgetGbp:e.target.value})} placeholder="e.g. 2"/></label>
 <label>Daily view cap (optional)<input type="number" min="0" value={f.dailyCapImpressions} onChange={e=>setF({...f,dailyCapImpressions:e.target.value})}/></label>
 <label>Pacing<select value={f.pacing} onChange={e=>setF({...f,pacing:e.target.value})}><option value="asap">As fast as possible</option><option value="even">Even through the day</option></select></label>
 <label>Dayparts (morning, afternoon, evening, night)<input value={f.dayparts} onChange={e=>setF({...f,dayparts:e.target.value})} placeholder="evening, night"/></label>
 <label>Creative B link for A/B test (optional)<input value={f.creativeBUrl} onChange={e=>setF({...f,creativeBUrl:e.target.value})} placeholder="https://…"/></label>
 {quote&&<strong>Price: {gbp(quote.amountGbp)}</strong>}<button className="adv-btn">Apply for ad</button><button type="button" className="adv-btn ghost" onClick={saveDraft}>Save draft</button></form>{msg&&<p className="notice">{msg}</p>}</section>
 <section className="adv-section"><h2>Advertiser dashboard</h2><AdvertiserDashboard mine={mine} reload={load} pay={pay} bypass={bypass} canBypass={canBypass} setMsg={setMsg}/></section>
 </>:<section className="adv-section adv-final"><h2>Ready to be seen?</h2><p>Log in or create a free account, apply in minutes, and your ad can be on TV today.</p><div className="adv-cta-row">{cta}</div></section>}

 <section className="adv-section adv-faq"><h2>Questions</h2>
  <details><summary>How fast does my ad go live?</summary><p>As soon as payment is verified, your ad is added to the rotation automatically{rates?.approvalRequired?' (after a quick admin approval)':''}. No emails back and forth.</p></details>
  <details><summary>Who sees my ad?</summary><p>Free viewers on TV and phone, in the categories and placement you choose. Premium members are ad-free, so you never pay for views that can't happen.</p></details>
  <details><summary>What media can I use?</summary><p>An image or short video up to 5MB by upload, or a direct https link for bigger files. Add a call-to-action button linking to your shop, page or offer.</p></details>
  <details><summary>Can I track results?</summary><p>Yes — your dashboard here shows impressions served and clicks for every campaign, live.</p></details>
  <details><summary>How is pricing worked out?</summary><p>{gbp(per1000)} per 1,000 impressions (or {gbp(perDay)}/day), with 6-second bumpers 40% cheaper. The price is shown before you pay — no surprises.</p></details>
 </section>
 </main>;}


export function CricketAdmin(){const[f,setF]=useState({teamA:'India',teamB:'England',format:'T20',status:'live',scoreA:'',scoreB:'',overs:'',summary:'',venue:''});const[matches,setMatches]=useState([]);const[msg,setMsg]=useState('');
 const load=()=>api('/api/cricket/matches').then(d=>setMatches(d.matches||[])).catch(e=>setMsg(e.message));useEffect(()=>{load()},[]);
 const create=async()=>{try{await api('/api/cricket/matches',{method:'POST',body:f});load()}catch(e){setMsg(e.message)}};
 const upd=async(m,patch)=>{try{await api(`/api/cricket/matches/${m.id}`,{method:'PATCH',body:patch});load()}catch(e){setMsg(e.message)}};
 return <section className="panel v109-panel"><h3>🏏 Cricket Live Companion</h3><div className="v109-form">{['teamA','teamB','scoreA','scoreB','overs','summary','venue'].map(k=><input key={k} placeholder={k} value={f[k]} onChange={e=>setF({...f,[k]:e.target.value})}/>)}
 <select value={f.format} onChange={e=>setF({...f,format:e.target.value})}>{['T20','ODI','Test','The Hundred','T10'].map(x=><option key={x}>{x}</option>)}</select><button onClick={create}>Add match</button></div>{msg&&<p>{msg}</p>}
 {matches.map(m=><div key={m.id} className="v109-match-admin"><b>{m.scoreLine}</b><input placeholder="Score A" defaultValue={m.scoreA} id={`sa-${m.id}`}/><input placeholder="Score B" defaultValue={m.scoreB} id={`sb-${m.id}`}/><input placeholder="Overs" defaultValue={m.overs} id={`ov-${m.id}`}/><input placeholder="Ball: SIX! / WICKET!" id={`ball-${m.id}`}/>
 <button onClick={()=>upd(m,{scoreA:document.getElementById(`sa-${m.id}`).value,scoreB:document.getElementById(`sb-${m.id}`).value,overs:document.getElementById(`ov-${m.id}`).value,status:'live',ball:{over:document.getElementById(`ov-${m.id}`).value,text:document.getElementById(`ball-${m.id}`).value}})}>Update score</button></div>)}
 <small>Manual update always free. Optional CRICKET_API_URL/KEY for a licensed score API. No pirated streams.</small></section>;}

export function StripeStatusCard(){const[s,setS]=useState(null);useEffect(()=>{api('/api/admin/stripe-status').then(d=>setS(d.stripe)).catch(()=>{})},[]);
 if(!s)return null;const row=(name,e)=><li key={name}><span>{e.set?'✅':'❌'} <code>{name}</code> — {e.neededFor}<br/><small>{e.hint}</small></span></li>;
 return <section className="panel v109-panel"><h3>💳 Stripe payment setup {s.configured?`— ${s.mode} mode`:'— not set up yet'}</h3>
 <p>{s.adsConfigured?'✅ Ads checkout ready.':'❌ Ads checkout off — set STRIPE_SECRET_KEY; ads stay pending payment (admin can bypass below).'} {s.premiumConfigured?'✅ Premium checkout ready.':'❌ Premium checkout needs STRIPE_PRICE_ID too.'}</p>
 <ul>{Object.entries(s.env).map(([n,e])=>row(n,e))}</ul>
 <p>Webhook URLs (Stripe Dashboard → Developers → Webhooks):<br/><code>{s.webhookUrls.ads}</code> <button onClick={()=>navigator.clipboard?.writeText(s.webhookUrls.ads)}>Copy ads webhook</button><br/><code>{s.webhookUrls.premium}</code> <button onClick={()=>navigator.clipboard?.writeText(s.webhookUrls.premium)}>Copy premium webhook</button></p>
 <small>{s.note} After adding env on Lightsail, create a new deployment. Test with sk_test_ key first.</small></section>;}

export function AdsAdmin(){const[ads,setAds]=useState([]);const[msg,setMsg]=useState('');const load=()=>api('/api/admin/ads').then(d=>setAds(d.ads||[])).catch(e=>setMsg(e.message));useEffect(()=>{load()},[]);
 const act=(ad,status)=>api(`/api/admin/ads/${ad.id}`,{method:'PATCH',body:{status}}).then(load).catch(e=>setMsg(e.message));
 const bypass=ad=>{if(!window.confirm(`Bypass payment and activate "${ad.title}" (${ad.business}) now? No money will be taken. Advertiser will be notified.`))return;api(`/api/admin/ads/${ad.id}/bypass-payment`,{method:'POST',body:{}}).then(d=>{setMsg(d.message);load()}).catch(e=>setMsg(e.message))};
 return <><StripeStatusCard/><AdsModeration/><section className="panel v109-panel"><h3>📣 Ad campaigns</h3>{msg&&<p>{msg}</p>}{ads.map(ad=><div key={ad.id}><b>{ad.title}</b> {ad.business} · {ad.status}/{ad.paymentStatus} · £{Number(ad.amountGbp).toFixed(2)}{ad.paymentStatus==='paid_bypass'?' (bypassed £0)':''} · 👁{ad.impressionsServed||0} 🖱{ad.clicks||0}
 {!['paid','paid_bypass'].includes(ad.paymentStatus)&&<button onClick={()=>bypass(ad)}>👑 Bypass payment & activate</button>}
 {['active','paused','rejected','refund_flagged'].map(s=><button key={s} onClick={()=>act(ad,s)}>{s}</button>)}</div>)}{!ads.length&&<p>No ad applications yet.</p>}</section></>;}

export function previewThumb(show,sec){if(show?.youtubeVideoId){const n=Math.floor((sec||0)/30)%4;return `https://i.ytimg.com/vi/${show.youtubeVideoId}/${n===0?'hqdefault':n}.jpg`}return show?.posterUrl||show?.poster_url||show?.thumbnail||''}
export const fmtSec=s=>{s=Math.max(0,Math.floor(s||0));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`};
