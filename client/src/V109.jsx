import { useEffect, useMemo, useRef, useState } from 'react';
import { confirmDialog, promptDialog } from './confirmDialog.jsx';
import { Link } from 'react-router-dom';
import { api, getSocket, getDeviceId } from './api.js';
import { AdvertiserDashboard, AdsModeration } from './AdsV1010.jsx';
import { classifyAdMedia, youtubeVideoId, youtubeEmbedUrl, adDurationSec, adSkipState } from './adCreative.js';
import { useGlobalSettings } from './globalConfig.js';
import { backgroundPlayState, backgroundPlayEligibility, isPremiumUser as isPremiumUserBg, isAdFreeUser as isAdFreeUserBg, backgroundReturnToast, mediaSessionTitle, visibilityAction, mediaSessionPosition, artworkList, RESUME_RETRY_DELAYS_MS, SILENT_AUDIO_DATA_URI, lockScreenHandlerPlan, lockScreenPosition, metadataWithScore, scoreBadgeText, generateScoreArtwork, backgroundDiagSnapshot } from './backgroundPlay.js';
import { SPORT_ICONS, SCORE_POLL_MS, SCORE_RETRY_MS, matchDetailLine, pickTopMatch, scoreStripState, scoreLine, SCORE_PIN_KEY, scorePinned, scoreStripVisible } from './liveScoreStrip.js';

export const isPremiumUser=isPremiumUserBg;
/* v11.4.2: ad-free promo benefit — ads off only, NOT Premium. */
export const isAdFreeUser=isAdFreeUserBg;
export const adsOffUser=(u)=>isPremiumUser(u)||isAdFreeUser(u);
/* v11.4.7: ONE background-play eligibility rule (Premium OR ad-free
   OR staff) shared by player, Profile panel and PiP. */
export const backgroundPlayEligible=(u)=>backgroundPlayEligibility(u).eligible;

/* v11.4.7 keep-alive audio session: a near-silent looping <audio>
   started from the user's own play tap holds the iOS audio session,
   so lock-screen controls appear and playback survives screen lock.
   Inaudible (silent samples, volume 0.001); stopped on intentional
   pause / stop / unmount. Free users never start it. */
let keepAliveEl=null;
export function startKeepAlive(){
 try{
  if(typeof document==='undefined')return false;
  if(!keepAliveEl){
    keepAliveEl=document.createElement('audio');
    keepAliveEl.src=SILENT_AUDIO_DATA_URI;
    keepAliveEl.loop=true;keepAliveEl.preload='auto';
    keepAliveEl.setAttribute('playsinline','');
    keepAliveEl.setAttribute('aria-hidden','true');
    keepAliveEl.style.display='none';
    document.body.appendChild(keepAliveEl);
  }
  keepAliveEl.volume=0.001;keepAliveMode='holding';
  const r=keepAliveEl.play();
  if(r&&r.catch)r.catch(()=>{});
  return true;
 }catch{return false}
}
export function stopKeepAlive(){
 try{keepAliveEl?.pause();if(keepAliveEl)keepAliveEl.currentTime=0;}catch{} keepAliveMode='off';
}
export const keepAlivePlaying=()=>!!(keepAliveEl&&!keepAliveEl.paused);
let keepAliveMode='off'; /* off | holding | standby (real playback confirmed) */
export const keepAliveState=()=>keepAlivePlaying()?'holding':keepAliveMode;
export function standbyKeepAlive(){ /* real player is audible: silent track must not be what iOS locks onto */
 try{keepAliveEl?.pause();}catch{} keepAliveMode='standby'; }
export function getBackgroundDiag(){
 try{return JSON.parse(localStorage.getItem('stb_bg_diag')||'null');}catch{return null}
}
function saveBackgroundDiag(diag){
 try{window.__telnexaBgDiag=diag;localStorage.setItem('stb_bg_diag',JSON.stringify(diag));}catch{}
}
export function setMediaSession({title,artist,album,artwork,onPlay,onPause,onSeek,onStop,onPrev,onNext,live,position,duration,playbackRate,playing}={}){
 try{
  if(!('mediaSession'in navigator))return;
  navigator.mediaSession.metadata=new window.MediaMetadata({title:title||'Telnexa',artist:artist||'Telnexa',album:album||'Telnexa',artwork:artworkList(artwork)});
  /* Each handler in its own try: Safari throws on actions it does
     not support, and one throw must not lose play/pause. Handlers are
     registered even while paused, so the lock-screen play button
     works after iOS pauses the embed (v11.3.1). */
  const set=(action,fn)=>{try{navigator.mediaSession.setActionHandler(action,fn||null);}catch{}};
  /* v11.4.8: LIVE registers NO seek handlers, so iOS hides the
     ±10s buttons; prev/next track = previous/next channel. */
  const plan=lockScreenHandlerPlan({live:!!live});
  set('play',onPlay); set('pause',onPause); set('stop',onStop||onPause);
  set('seekto',plan.seekto&&onSeek?(d)=>onSeek('seekto',d):null);
  set('seekbackward',plan.seekbackward&&onSeek?(d)=>onSeek('seekbackward',d):null);
  set('seekforward',plan.seekforward&&onSeek?(d)=>onSeek('seekforward',d):null);
  set('previoustrack',plan.previoustrack?onPrev||null:null);
  set('nexttrack',plan.nexttrack?onNext||null:null);
  if(playing!==undefined){try{navigator.mediaSession.playbackState=playing?'playing':'paused';}catch{}}
  const posState=mediaSessionPosition({duration,position,playbackRate});
  if(posState){try{navigator.mediaSession.setPositionState(posState);}catch{}}
 }catch{}
}
export function useBackgroundPlay({user,playing,pause,play,title,artist,artwork,position,duration,playbackRate,onSeek,adActive,onResume,onHidden,live,onPrev,onNext,muted,volume,getPlayerState,getPositionState}){
 const settings=useGlobalSettings();const[upsell,setUpsell]=useState(false);const[returned,setReturned]=useState('');
 const pref=typeof localStorage!=='undefined'?localStorage.getItem('stb_background_play')||'on':'on';
 const state=backgroundPlayState({user,pref,adminEnabled:settings?.v109?.backgroundPlay!==false});
 const premium=state.premium;const eligible=state.eligible;const enabled=state.active;
 const hiddenAt=useRef(0);const wasPlaying=useRef(false);const userPaused=useRef(false);
 const retryTimers=useRef([]);
 /* v11.4.8 score badge: poll top live match so lock-screen
    metadata/artwork carry the score WHILE the video plays. */
 const [scoreMatch,setScoreMatch]=useState(null);
 const [badgeArtwork,setBadgeArtwork]=useState('');
 const scoreEnabled=settings?.v109?.cricket!==false;
 useEffect(()=>{
   if(!scoreEnabled){setScoreMatch(null);return undefined;}
   let dead=false;
   const load=()=>api('/api/live-score/matches')
     .then(d=>{if(!dead)setScoreMatch(pickTopMatch(d.matches||[]));}).catch(()=>{});
   load();
   const s=getSocket();const on=()=>load();
   s?.on('live-score:updated',on);s?.on('cricket:updated',on);
   const iv=setInterval(load,SCORE_POLL_MS); /* also while hidden/locked where timers survive */
   return()=>{dead=true;clearInterval(iv);s?.off('live-score:updated',on);s?.off('cricket:updated',on);};
 },[scoreEnabled]); // eslint-disable-line
 const liveMatch=scoreMatch?.status==='live'?scoreMatch:null;
 const meta=metadataWithScore({showTitle:title,channelName:artist,match:liveMatch});
 const badgeKey=liveMatch?`${liveMatch.id}:${liveMatch.scoreA}:${liveMatch.scoreB}:${artwork||''}`:'';
 useEffect(()=>{ /* regenerate artwork ONLY on score/channel change */
   if(!badgeKey){setBadgeArtwork('');return undefined;}
   let dead=false;
   generateScoreArtwork({src:artwork,text:scoreBadgeText(liveMatch)})
     .then(url=>{if(!dead)setBadgeArtwork(url||'');}).catch(()=>{});
   return()=>{dead=true;};
 },[badgeKey]); // eslint-disable-line
 const sessionArtwork=badgeArtwork||artwork;
 /* Latest callbacks/values in refs: lock-screen handlers registered
    once must never call a stale play/pause or read a stale gate. */
 const liveRef=useRef({});
 liveRef.current={play,pause,onSeek,onResume,onHidden,onPrev,onNext,getPlayerState,getPositionState,enabled,premium,eligible,playing,adActive,position,duration,playbackRate,meta,artwork:sessionArtwork,live,muted,volume,score:meta.score};
 const syncPlaybackState=()=>{
   /* Honest state from the REAL player, never optimistic: the old
      code claimed 'playing' while iOS had paused the iframe and
      only the silent keep-alive ran (pause icon, no sound). */
   const L=liveRef.current;
   let actual=L.playing;
   try{const ps=L.getPlayerState?.();if(ps&&typeof ps.playing==='boolean')actual=ps.playing;}catch{}
   try{if('mediaSession'in navigator)navigator.mediaSession.playbackState=actual?'playing':'paused';}catch{}
   return actual;
 };
 const retryPlay=()=>{
   retryTimers.current.forEach(clearTimeout);retryTimers.current=[];
   RESUME_RETRY_DELAYS_MS.forEach((ms)=>{retryTimers.current.push(setTimeout(()=>{
     const L=liveRef.current;
     if(!L.enabled||L.adActive||userPaused.current)return;
     try{L.play?.();}catch{} /* MobileTv play(): unMute+setVolume BEFORE playVideo */
     setTimeout(syncPlaybackState,350);
   },ms));});
 };
 const handlers={
   onPlay:()=>{const L=liveRef.current;if(!L.enabled||L.adActive){try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='paused';}catch{}return;}
     userPaused.current=false;
     /* Real player first (unmute+volume+play inside L.play), only
        then re-hold the session — the silent track must not be
        what the lock-screen button drives. */
     L.onResume?.();retryPlay();
     setTimeout(()=>{if(!userPaused.current)startKeepAlive();},900);},
   onPrev:()=>{const L=liveRef.current;if(!L.enabled||L.adActive)return;L.onPrev?.();retryPlay();},
   onNext:()=>{const L=liveRef.current;if(!L.enabled||L.adActive)return;L.onNext?.();retryPlay();},
   onPause:()=>{userPaused.current=true;retryTimers.current.forEach(clearTimeout);stopKeepAlive();
     try{liveRef.current.pause?.();}catch{}
     try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='paused';}catch{}},
   onSeek:(action,details)=>{const L=liveRef.current;if(!L.enabled||L.adActive)return;L.onSeek?.(action,details||{});},
 };
 const handlersRef=useRef(handlers);handlersRef.current=handlers;
 /* arm(): call synchronously inside the user's play tap so the
    keep-alive audio + MediaSession start inside the gesture (iOS
    requires this); the playing effect below is the backstop. */
 const arm=()=>{if(enabled&&!adActive){startKeepAlive();
   const h=handlersRef.current;
   setMediaSession({...meta,artwork:sessionArtwork,live,playing:true,position,duration,playbackRate,
     onPlay:h.onPlay,onPause:h.onPause,onSeek:h.onSeek,onPrev:h.onPrev,onNext:h.onNext});}};
 useEffect(()=>{
   try{window.__telnexaVideoPlaying=!!(playing&&!adActive);}catch{}
   if(playing&&enabled&&!adActive&&!userPaused.current){
     /* Once the REAL player is audibly playing in the foreground,
        park the silent track so iOS locks onto the real player.
        It re-holds on hide / lock-screen play. */
     const t=setTimeout(()=>{if(!document.hidden)standbyKeepAlive();},1200);
     return()=>clearTimeout(t);
   }
   if(!playing&&userPaused.current)stopKeepAlive();
 },[playing,enabled,adActive]); // eslint-disable-line
 /* Metadata + handlers + playbackState, playing or paused (but never
    claim the session during an ad — the ad is not the show). */
 useEffect(()=>{
   if(adActive){try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='paused';}catch{}return;}
   const h=handlersRef.current;
   setMediaSession({...meta,artwork:sessionArtwork,live,playing,position,duration,playbackRate,
     onPlay:h.onPlay,onPause:h.onPause,onSeek:h.onSeek,onPrev:h.onPrev,onNext:h.onNext});
 },[playing,title,artist,artwork,sessionArtwork,meta.artist,meta.score,live,adActive]); // eslint-disable-line
 /* Keep lock-screen progress honest (was stuck at 0:00): refresh the
    position state as playback moves, throttled to ~5s steps. */
 useEffect(()=>{ /* every 1s: fresh live offset / player position */
   if(adActive)return undefined;
   const tick=()=>{
     const L=liveRef.current;
     let ps=null;
     try{ps=L.getPositionState?.();}catch{}
     const posState=lockScreenPosition(ps||{live:L.live,position:L.position,duration:L.duration,
       liveElapsed:L.position,liveTotal:L.duration,playbackRate:L.playbackRate,playing:L.playing});
     if(posState){try{navigator.mediaSession?.setPositionState?.(posState);}catch{}}
     saveBackgroundDiag(backgroundDiagSnapshot({
       eligibility:backgroundPlayEligibility(user),keepAlive:keepAliveState(),
       playerState:(()=>{try{return L.getPlayerState?.()?.state||(L.playing?'playing':'paused');}catch{return 'unknown';}})(),
       muted:L.muted,volume:L.volume,live:L.live,score:L.score,playing:L.playing}));
   };
   tick();
   const iv=setInterval(tick,1000);
   return()=>clearInterval(iv);
 },[adActive]); // eslint-disable-line
 useEffect(()=>{
   const onHidden=()=>{
     if(hiddenAt.current)return; /* visibility + pagehide both fire */
     hiddenAt.current=Date.now();wasPlaying.current=!!liveRef.current.playing;
     const L=liveRef.current;
     const action=visibilityAction({hidden:true,playing:L.playing,premium:L.premium,eligible:L.eligible,enabled:L.enabled,adActive:L.adActive});
     if(action==='keep'){
       const h=handlersRef.current;
       setMediaSession({...L.meta,artwork:L.artwork,live:L.live,playing:true,position:L.position,duration:L.duration,playbackRate:L.playbackRate,
         onPlay:h.onPlay,onPause:h.onPause,onSeek:h.onSeek,onPrev:h.onPrev,onNext:h.onNext});
       startKeepAlive();retryPlay(); /* fight the iOS lock pause */
       L.onHidden?.(); /* custom sources: auto picture-in-picture */
     }else if(action==='pause'||action==='pause-upsell'){
       try{L.pause?.();}catch{}
       if(action==='pause-upsell')setUpsell(true);
     }
   };
   const onShown=()=>{
     if(!hiddenAt.current)return;
     const L=liveRef.current;
     const toast=backgroundReturnToast({hiddenAt:hiddenAt.current,wasPlaying:wasPlaying.current,premium:L.premium,eligible:L.eligible,enabled:L.enabled});
     const action=visibilityAction({hidden:false,wasPlaying:wasPlaying.current,premium:L.premium,eligible:L.eligible,enabled:L.enabled,adActive:L.adActive});
     hiddenAt.current=0;wasPlaying.current=false;
     if(toast){setReturned(toast);setTimeout(()=>setReturned(''),6000);}
     /* Auto-resume: live resync first, then retry play (iOS often
        refuses the first attempt). Never override a lock-screen
        pause the user tapped on purpose. */
     if(action==='resume'&&!userPaused.current){L.onResume?.();retryPlay();setTimeout(syncPlaybackState,600);}
   };
   const onVis=()=>{if(document.visibilityState==='hidden')onHidden();else onShown();};
   document.addEventListener('visibilitychange',onVis);
   window.addEventListener('pagehide',onHidden);
   window.addEventListener('pageshow',onShown);
   return()=>{document.removeEventListener('visibilitychange',onVis);
     window.removeEventListener('pagehide',onHidden);
     window.removeEventListener('pageshow',onShown);
     retryTimers.current.forEach(clearTimeout);stopKeepAlive();
     try{window.__telnexaVideoPlaying=false;}catch{}};
 },[]); // eslint-disable-line
 const notice=<>
   {returned&&<div className="v11-bg-toast" role="status">▶ {returned} — Background Play is ON. <button type="button" aria-label="Dismiss" onClick={()=>setReturned('')}>✕</button></div>}
   {upsell&&<div className="v109-upsell" role="alert">⏸ Paused — screen-off/background play is a <b>Premium</b> feature. <Link to="/profile">Go Premium</Link> <button type="button" aria-label="Dismiss" onClick={()=>setUpsell(false)}>✕</button></div>}
 </>;
 return{premium,eligible,enabled,state,upsell,setUpsell,returned,notice,arm};}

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
 const [testMsg,setTestMsg]=useState('');const [diag,setDiag]=useState(()=>getBackgroundDiag());
 const state=backgroundPlayState({user,pref,adminEnabled:settings?.v109?.backgroundPlay!==false});
 const supported=typeof navigator!=='undefined'&&'mediaSession'in navigator;
 const runTest=()=>{
   if(state.active)startKeepAlive(); /* inside this tap: holds iOS session */
   setMediaSession({title:'Telnexa background play test',artist:'Telnexa',album:'Telnexa',artwork:'/icon-512.png'});
   try{if('mediaSession'in navigator)navigator.mediaSession.playbackState='playing';}catch{}
   setTestMsg(state.active
     ? 'Test running: background session is armed. Now play any channel in Watch, then lock your phone — tap ▶ on the lock screen if it pauses. Sound should keep playing; come back and Telnexa will toast “Played in background …”.'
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
  <label className="v11-bg-toggle"><input type="checkbox" checked={pref!=='off'} disabled={!state.eligible}
    onChange={e=>{const v=e.target.checked?'on':'off';setPref(v);try{localStorage.setItem('stb_background_play',v)}catch{}}} />
    Background play {state.eligible?`(${state.reason==='staff'?'Staff':state.reason==='ad-free'?'Ad-free':'Premium'})`:'(Premium feature — Free pauses off-screen)'}</label>
  <div className="row">
    <button type="button" className="btn btn-primary" onClick={runTest}>Test background play</button>
    <Link className="btn btn-glass" to="/watch">Open Watch to test</Link>
  </div>
  {testMsg&&<p className="notice banner" role="status">{testMsg}</p>}
  <div className="v11-bg-diag" role="status" aria-label="Background play diagnostic">
    <strong>🔎 Diagnostic</strong>{' '}
    <button type="button" className="btn btn-glass btn-sm" onClick={()=>setDiag(getBackgroundDiag())}>Refresh</button>
    {diag?<ul>
      <li>Eligibility: {diag.eligible?`yes (${diag.reason||'eligible'})`:'no (Free)'}</li>
      <li>Keep-alive session: {diag.keepAlive}</li>
      <li>Player state: {diag.playerState} · playing: {diag.playing?'yes':'no'} · mode: {diag.mode}</li>
      <li>Muted: {diag.muted?'yes':'no'} · volume: {diag.volume??'—'}%</li>
      <li>Lock-screen score: {diag.score||'no live match'}</li>
      <li>Updated: {diag.at?new Date(diag.at).toLocaleTimeString('en-GB'):'—'} — screenshot this panel if sound/score is wrong.</li>
    </ul>:<p className="muted small">No diagnostic yet — play a channel in Watch first, then come back and Refresh.</p>}
  </div>
  <p className="muted small">Lock-screen controls: {supported?'supported on this browser':'not supported on this browser — playback may still continue, without lock-screen buttons'}. Honest limit: iOS may still pause YouTube embeds when the screen locks — an Apple/YouTube rule no website can override. Direct MP4/HLS channels keep playing best. Picture-in-picture is Premium too.</p>
 </section>;
}

export function LiveScoreCard({compact,strip,surface='home'}){
 const[pinned,setPinned]=useState(()=>{try{return scorePinned(localStorage.getItem(SCORE_PIN_KEY))}catch{return true}});
 useEffect(()=>{const on=e=>{if(e.detail!==undefined)setPinned(!!e.detail)};window.addEventListener('telnexa:score-pin',on);return()=>window.removeEventListener('telnexa:score-pin',on)},[]);
 const togglePin=()=>{const next=!pinned;setPinned(next);try{localStorage.setItem(SCORE_PIN_KEY,next?'1':'0')}catch{}window.dispatchEvent(new CustomEvent('telnexa:score-pin',{detail:next}))};
 const pinBtn=strip?<button type="button" className={`score-pin-btn ${pinned?'on':''}`} aria-pressed={pinned} aria-label={pinned?'Unpin live score (Home only)':'Pin live score everywhere'} title={pinned?'Pinned everywhere — tap to show only on Home':'Unpinned — tap to pin everywhere'} onClick={togglePin}>{pinned?'📌':'📍'}</button>:null;
 const[matches,setMatches]=useState([]);const[sel,setSel]=useState(null);
 const[ss,setSs]=useState(null);const[loaded,setLoaded]=useState(false);
 const settings=useGlobalSettings();
 const enabled=settings?.v109?.cricket!==false;
 useEffect(()=>{
   if(!enabled)return;
   let dead=false;let retry=null;
   const load=()=>api('/api/live-score/matches')
     .then(d=>{if(dead)return;setMatches(d.matches||[]);setSs(d.sportScore||null);setLoaded(true);})
     .catch(()=>{if(dead)return;setLoaded(true);
       clearTimeout(retry);retry=setTimeout(load,SCORE_RETRY_MS);});
   load();
   const s=getSocket();const on=()=>load();
   s?.on('live-score:updated',on);s?.on('cricket:updated',on);
   s?.on('live-score:reaction',on);s?.on('cricket:reaction',on);
   /* Polling fallback: socket alone left the score invisible when it
      dropped. 30s while visible only (quota-saver friendly). */
   const iv=setInterval(()=>{if(!document.hidden)load();},SCORE_POLL_MS);
   const onVis=()=>{if(!document.hidden)load();};
   document.addEventListener('visibilitychange',onVis);
   return()=>{dead=true;clearInterval(iv);clearTimeout(retry);
     document.removeEventListener('visibilitychange',onVis);
     s?.off('live-score:updated',on);s?.off('cricket:updated',on);
     s?.off('live-score:reaction',on);s?.off('cricket:reaction',on);};
 },[enabled]); // eslint-disable-line
 const m=pickTopMatch(matches,sel);
 /* Lock-screen score without needing Follow: claim MediaSession
    metadata for the top live match ONLY when no video is playing
    (or the user follows it) so we never fight the player's session. */
 const topKey=m?`${m.id}:${m.scoreA}:${m.scoreB}:${m.following?'f':''}`:'';
 useEffect(()=>{
   if(!m||m.status!=='live')return;
   let videoPlaying=false;
   try{videoPlaying=!!window.__telnexaVideoPlaying;}catch{}
   if(videoPlaying&&!m.following)return;
   setMediaSession({title:`${m.icon||SPORT_ICONS[m.sport]||'🏆'} ${scoreLine(m)}`,
     artist:`${m.competition||'Live Score'} · Telnexa`,album:'Telnexa Live Score',
     artwork:'/icon-512.png',playing:!!m.following});
 },[topKey]); // eslint-disable-line
 if(!enabled)return null;
 if(strip&&!scoreStripVisible({pinned,surface}))return null;
 const credit=(ss?.enabled||matches.some(x=>x.source==='sportscore'))
   ?<a className="sportscore-credit-link" href="https://sportscore.com/" target="_blank" rel="noopener">Powered by SportScore</a>:null;
 const state=scoreStripState({matches,enabled});
 if(state.kind!=='live'||!m){
   return <section className={`live-score-strip empty ${strip?'strip':''}`} aria-label="Live score">
     <span className="live-score-strip-main">🏆 <strong>Live Score</strong>
       <span className="live-score-strip-detail">{loaded?'No live match right now — scores appear here automatically.':'Loading scores…'}</span></span>
     <span className="live-score-strip-actions">{pinBtn}{credit}</span></section>;
 }
 const live=m.status==='live';
 const react=e=>api(`/api/live-score/matches/${m.id}/react`,{method:'POST',body:{emoji:e}}).catch(()=>{});
 const follow=()=>api(`/api/live-score/matches/${m.id}/follow`,{method:'POST',body:{}})
   .then(d=>{if(d.following)setMediaSession({title:`${m.icon||'🏆'} ${scoreLine(m)}`,
     artist:`${m.competition||'Live Score'} · Telnexa`,album:'Telnexa Live Score',artwork:'/icon-512.png',playing:true});})
   .catch(()=>{});
 const detail=matchDetailLine(m);
 if(strip){
   return <section className="live-score-strip" aria-label="Live score">
     <span className="live-score-strip-main">
       <span>{m.icon||SPORT_ICONS[m.sport]||'🏆'} <strong>LIVE SCORE</strong>
       {live?<em className="live-badge"><i/>LIVE</em>:<em className="live-status">{m.status}</em>}</span>
       <strong className="live-score-strip-score">{m.teamA} {m.scoreA||'—'} <em>vs</em> {m.teamB} {m.scoreB||'—'}</strong>
       {detail&&<span className="live-score-strip-detail">{detail}</span>}
     </span>
     <span className="live-score-strip-actions">
       {pinBtn}
       <button type="button" onClick={follow}>{m.following?'🔔 Following':'Follow'}</button>
       {credit}</span>
   </section>;
 }
 return <section className={`v109-cricket live-score ${compact?'compact':''}`} aria-label="Live score">
  <div className="v109-cricket-head"><span>{m.icon||SPORT_ICONS[m.sport]||'🏆'} LIVE SCORE {live?<em className="live-badge"><i/>LIVE</em>:<em className="live-status">{m.status}</em>}</span><button onClick={follow}>{m.following?'🔔 Following':'Follow score'}</button></div>
  {matches.length>1&&<div className="live-score-tabs" role="tablist" aria-label="Matches">{matches.slice(0,6).map(x=><button key={x.id} role="tab" aria-selected={x.id===m.id} className={x.id===m.id?'on':''} onClick={()=>setSel(x.id)}>{x.icon||SPORT_ICONS[x.sport]||'🏆'} {x.teamA} v {x.teamB}{x.status==='live'?' •':''}</button>)}</div>}
  <div className="live-score-teams"><div><span>{m.teamA}</span><strong>{m.scoreA||'—'}</strong></div><em>vs</em><div><span>{m.teamB}</span><strong>{m.scoreB||'—'}</strong></div></div>
  {detail&&<p className="live-score-detail">{detail}</p>}
  {!compact&&<><div className="v109-reactions">{['🔥','👏','😱','❤️',m.icon||'🏆'].map(e=><button key={e} onClick={()=>react(e)}>{e} {m.reactions?.[e]||0}</button>)}</div>
  <ul>{(m.ballByBall||[]).slice(-4).reverse().map((b,i)=><li key={i}><b>{b.over}</b> {b.text}</li>)}</ul>
  <small>Realtime score — updates automatically. Lock screen shows the score; Follow adds big-moment notifications.</small></>}
  {credit&&<p className="sportscore-credit">{credit}</p>}
 </section>;}
export const CricketCard=LiveScoreCard;
export const LiveScoreStrip=({surface='home'}={})=> <LiveScoreCard strip surface={surface} />;
export function TakeoverOverlay({channelId}){const[t,setT]=useState(null);const[hide,setHide]=useState(false);const settings=useGlobalSettings();
 useEffect(()=>{if(settings?.v109?.takeover===false)return;const load=()=>api(`/api/takeovers/active${channelId?`?channelId=${channelId}`:''}`).then(d=>setT(d.takeover)).catch(()=>{});load();const s=getSocket();s?.on('takeover:updated',load);const iv=setInterval(()=>{if(!document.hidden)load()},60000);return()=>{s?.off('takeover:updated',load);clearInterval(iv)}},[channelId]);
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

/* v11.4.9 YouTube-style ad player: pre/mid-roll before content,
   Ad label + advertiser + CTA, skip countdown → Skip button after
   5s (bumper never), progress bar, mute toggle. Creative types:
   youtube (embedded, was broken), video file, image, image+audio. */
let ytApiPromise = null;
function loadYouTubeApi() {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => reject(new Error('YouTube API failed to load'));
      document.head.appendChild(s);
      setTimeout(() => { if (window.YT?.Player) resolve(window.YT); }, 6000);
    });
  }
  return ytApiPromise;
}
function dataUrlToBlobUrl(u) {
  if (!u || !(u.startsWith('data:video') || u.startsWith('data:audio') || u.startsWith('data:'))) return u || '';
  try {
    const comma = u.indexOf(',');
    const mime = u.slice(5, comma).split(';')[0] || 'application/octet-stream';
    const bin = atob(u.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch { return u; }
}

export function AdPlayer({ placement = 'preroll', channelId, category, onDone }) {
  const [ad, setAd] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [muted, setMuted] = useState(true);
  const [skipAfter, setSkipAfter] = useState(5);
  const [videoError, setVideoError] = useState(false);
  const [mediaDur, setMediaDur] = useState(0);
  const [audioDur, setAudioDur] = useState(0);
  const done = useRef(false);
  const serveRef = useRef({});
  const countedRef = useRef(false);
  const startRef = useRef(0);
  const ytRef = useRef(null);
  const ytHostRef = useRef(null);
  const videoRef = useRef(null);
  const audioRef = useRef(null);
  const finishRef = useRef(() => {});

  const cls = ad ? classifyAdMedia(ad.mediaUrl, ad.mediaType) : { mediaType: 'image', youtubeVideoId: '' };
  const mediaType = cls.mediaType;
  const ytId = ad?.youtubeVideoId || cls.youtubeVideoId;
  const hasAudio = mediaType === 'image' && !!ad?.audioUrl;
  const videoSrc = useMemo(
    () => (mediaType === 'video' ? dataUrlToBlobUrl(ad?.mediaUrl) : ''),
    [ad?.mediaUrl, mediaType],
  );
  const audioSrc = useMemo(
    () => (hasAudio ? dataUrlToBlobUrl(ad.audioUrl) : ''),
    [ad?.audioUrl, hasAudio],
  );
  useEffect(() => () => {
    if (videoSrc.startsWith('blob:')) URL.revokeObjectURL(videoSrc);
    if (audioSrc.startsWith('blob:')) URL.revokeObjectURL(audioSrc);
  }, [videoSrc, audioSrc]);

  const sendEvent = (type, extra = {}) => {
    if (!ad) return;
    api(`/api/ads/${ad.id}/event`, {
      method: 'POST',
      body: {
        type, deviceId: getDeviceId(), serveToken: serveRef.current.serveToken,
        variant: serveRef.current.variant, watchSec: Math.floor(elapsed),
        visible: document.visibilityState === 'visible', ...extra,
      },
    }).catch(() => {});
  };
  const finish = (type) => {
    if (done.current) return;
    done.current = true;
    try { ytRef.current?.stopVideo?.(); } catch {}
    try { audioRef.current?.pause(); } catch {}
    sendEvent(type);
    onDone?.();
  };
  finishRef.current = finish;

  useEffect(() => {
    const t = setTimeout(() => { if (!done.current) { done.current = true; onDone?.(); } }, 8000);
    api(`/api/ads/serve?placement=${placement}${channelId ? `&channelId=${channelId}` : ''}${category ? `&category=${encodeURIComponent(category)}` : ''}`)
      .then((d) => {
        if (d.ad) {
          serveRef.current = { serveToken: d.serveToken, variant: d.variant };
          setAd(d.ad); setSkipAfter(d.skipAfterSec ?? 5);
        } else onDone?.();
      })
      .catch(() => onDone?.())
      .finally(() => clearTimeout(t));
    return () => clearTimeout(t);
  }, []); // eslint-disable-line

  /* Elapsed clock from ad start (250ms ticks for smooth progress). */
  useEffect(() => {
    if (!ad) return undefined;
    startRef.current = Date.now();
    const iv = setInterval(() => setElapsed((Date.now() - startRef.current) / 1000), 250);
    return () => clearInterval(iv);
  }, [ad?.id]); // eslint-disable-line

  useEffect(() => { // viewable impression: visible ≥2s
    if (!ad || countedRef.current || elapsed < 2) return;
    if (document.visibilityState !== 'visible') return;
    countedRef.current = true;
    sendEvent('impression', { watchSec: Math.floor(elapsed), visible: true });
  }, [ad, elapsed]); // eslint-disable-line

  const dur = adDurationSec({
    format: ad?.format, mediaType, mediaDurationSec: mediaDur,
    audioDurationSec: audioDur, hasAudio,
  });
  useEffect(() => {
    if (ad && elapsed >= dur) finishRef.current('complete');
  }, [ad, elapsed, dur]);

  /* Broken creative must never trap the viewer: show title briefly,
     then let the main video start. */
  useEffect(() => {
    if (!videoError) return undefined;
    const t = setTimeout(() => finishRef.current('complete'), 3000);
    return () => clearTimeout(t);
  }, [videoError]);

  /* YouTube creative: embed via IFrame API (autoplay muted — the
     only autoplay browsers allow — unmute button like YouTube). */
  useEffect(() => {
    if (!ad || mediaType !== 'youtube' || !ytId || !ytHostRef.current) return undefined;
    let dead = false; let poll = null;
    loadYouTubeApi().then((YT) => {
      if (dead || !ytHostRef.current) return;
      ytRef.current = new YT.Player(ytHostRef.current, {
        videoId: ytId,
        host: 'https://www.youtube-nocookie.com',
        playerVars: {
          autoplay: 1, mute: 1, controls: 0, rel: 0, playsinline: 1,
          modestbranding: 1, iv_load_policy: 3, origin: window.location.origin,
        },
        events: {
          onReady: (e) => {
            try { e.target.mute(); e.target.playVideo(); } catch {}
            poll = setInterval(() => {
              try {
                const d = e.target.getDuration?.() || 0;
                if (d > 0) setMediaDur(d);
              } catch {}
            }, 500);
          },
          onStateChange: (e) => { if (e.data === 0) finishRef.current('complete'); },
          onError: () => setVideoError(true),
        },
      });
    }).catch(() => setVideoError(true));
    return () => {
      dead = true; if (poll) clearInterval(poll);
      try { ytRef.current?.destroy?.(); } catch {}
      ytRef.current = null;
    };
  }, [ad?.id, mediaType, ytId]); // eslint-disable-line

  /* Image+audio: try sound on (pre-roll follows a user tap, so it
     often works); if the browser blocks it, stay muted and the
     🔊 button unmutes — never silent-stuck. */
  useEffect(() => {
    if (!hasAudio || !audioRef.current) return;
    const el = audioRef.current;
    el.muted = false;
    el.play().then(() => setMuted(false)).catch(() => {
      el.muted = true; setMuted(true);
      el.play().catch(() => {});
    });
  }, [hasAudio, audioSrc]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    try {
      if (mediaType === 'youtube') {
        if (next) ytRef.current?.mute?.();
        else { ytRef.current?.unMute?.(); ytRef.current?.setVolume?.(100); ytRef.current?.playVideo?.(); }
      }
    } catch {}
    if (videoRef.current) { videoRef.current.muted = next; if (!next) videoRef.current.play().catch(() => {}); }
    if (audioRef.current) { audioRef.current.muted = next; if (!next) audioRef.current.play().catch(() => {}); }
  };

  if (!ad) {
    return (
      <div className="v109-ad v1149-ad v109-ad-loading" role="status" aria-busy="true">
        <div className="v109-ad-house">Loading…<br /><strong>Your video will start in a moment</strong></div>
      </div>
    );
  }
  const bumper = ad.format === 'bumper';
  const { canSkip, skipInSec } = adSkipState({ format: ad.format, elapsedSec: elapsed, skipAfterSec: skipAfter });
  const remaining = Math.max(0, Math.ceil(dur - elapsed));
  const house = (
    <div className="v109-ad-house">{ad.title}<br /><strong>{ad.business || 'Telnexa'}</strong></div>
  );
  return (
    <div className="v109-ad v1149-ad" role="dialog" aria-label="Advertisement" data-preroll-gate="ad-first" data-ad-type={mediaType}>
      <div className="v109-ad-media v1149-ad-media">
        {videoError ? house
          : mediaType === 'youtube' ? (
            <div className="v1149-yt-wrap"><div ref={ytHostRef} className="v1149-yt" title={ad.title} /></div>
          ) : mediaType === 'video' ? (
            <video ref={videoRef} src={videoSrc} autoPlay muted={muted} playsInline
              onLoadedMetadata={(e) => setMediaDur(e.currentTarget.duration || 0)}
              onEnded={() => finish('complete')} onError={()=>setVideoError(true)} />
          ) : ad.mediaUrl ? (
            <>
              <img src={ad.mediaUrl} alt={ad.title} className={hasAudio ? 'v1149-ad-img-audio' : ''}
                onError={() => setVideoError(true)} />
              {hasAudio && (
                <audio ref={audioRef} src={audioSrc} playsInline preload="auto"
                  onLoadedMetadata={(e) => setAudioDur(e.currentTarget.duration || 0)}
                  onEnded={() => { if (elapsed >= 5) finish('complete'); }}
                  onError={() => setAudioErrorSafe()} />
              )}
            </>
          ) : house}
        <span className="v1149-ad-badge">Ad</span>
        {hasAudio && muted && (
          <button type="button" className="v1149-ad-sound" onClick={toggleMute}>🔊 Tap for sound</button>
        )}
      </div>
      <div className="v109-ad-bar v1149-ad-bar">
        <span className="v1149-ad-meta">
          <strong>{ad.business || 'Telnexa'}</strong> · {ad.title}
          <small title="Shown because this advertiser targeted this channel/category/audience"> Why this ad?</small>
          <br /><span>Your video will start after ad · {remaining}s</span>
        </span>
        <button type="button" className="v1149-ad-icon" onClick={toggleMute} aria-label={muted ? 'Unmute ad' : 'Mute ad'}>
          {muted ? '🔇' : '🔊'}
        </button>
        {ad.ctaUrl && (
          <a className="v1149-ad-cta" href={ad.ctaUrl} target="_blank" rel="noreferrer"
            onClick={() => sendEvent('click')}>{ad.ctaText || 'Learn more'} ↗</a>
        )}
        {canSkip
          ? <button type="button" className="v109-skip v1149-skip" onClick={() => finish('skip')}>Skip Ad ⏭</button>
          : <span className="v1149-skip-wait">{bumper ? 'Ad ends soon' : `Skip in ${skipInSec}s`}</span>}
      </div>
      <div className="v109-ad-progress v1149-ad-progress" aria-hidden="true">
        <i style={{ width: `${Math.min(100, (elapsed / dur) * 100)}%` }} />
      </div>
    </div>
  );
  function setAudioErrorSafe() { /* image still shows; ad ends on timer */ }
}


export function AdvertisePage({user}){const settings=useGlobalSettings();const[f,setF]=useState({business:'',contactName:'',contactEmail:user?.email||'',title:'',mediaUrl:'',mediaType:'image',audioUrl:'',audioName:'',ctaUrl:'',ctaText:'Learn more',targetCategories:'',audience:'all',impressions:1000,days:7,format:'skippable',placement:'both',dailyBudgetGbp:'',dailyCapImpressions:'',pacing:'asap',dayparts:'',creativeBUrl:'',startsAt:new Date().toISOString().slice(0,10),endsAt:new Date(Date.now()+7*86400000).toISOString().slice(0,10)});const[quote,setQuote]=useState(null);const[mine,setMine]=useState([]);const[msg,setMsg]=useState('');const[rates,setRates]=useState(null);
 const load=()=>{if(user)api('/api/ads/mine').then(d=>setMine(d.ads||[])).catch(()=>{})};
 useEffect(()=>{load();api('/api/ads/rates').then(d=>setRates(d)).catch(()=>{});const q=new URLSearchParams(location.search);if(user&&q.get('ad')==='success'&&q.get('session_id'))api('/api/ads/confirm',{method:'POST',body:{sessionId:q.get('session_id')}}).then(d=>{setMsg(d.message);load()}).catch(e=>setMsg(e.message))},[]);
 useEffect(()=>{if(user)api('/api/ads/quote',{method:'POST',body:f}).then(d=>setQuote(d.quote)).catch(()=>{})},[f.impressions,f.days,f.format]);
 const upload=e=>{const file=e.target.files?.[0];if(!file)return;if(file.size>5*1024*1024){setMsg('Media max 5MB — use a link for bigger video.');return}const r=new FileReader();r.onload=()=>setF(x=>({...x,mediaUrl:r.result,mediaType:file.type.startsWith('video')?'video':'image'}));r.readAsDataURL(file)};
 const uploadAudio=e=>{const file=e.target.files?.[0];if(!file)return;if(!file.type.startsWith('audio')){setMsg('Please choose an audio file (MP3, M4A, WAV, OGG).');return}if(file.size>5*1024*1024){setMsg('Audio max 5MB — use an audio link for bigger files.');return}const r=new FileReader();r.onload=()=>setF(x=>({...x,audioUrl:r.result,audioName:file.name}));r.readAsDataURL(file)};
 const setMediaLink=v=>{const c=classifyAdMedia(v,f.mediaType);setF(x=>({...x,mediaUrl:v,mediaType:c.mediaType,...(c.mediaType!=='image'?{audioUrl:'',audioName:''}:{})}))};
 const ytId=youtubeVideoId(f.mediaUrl);
 const apply=async e=>{e.preventDefault();try{const d=await api('/api/ads/apply',{method:'POST',body:{...f,dailyBudgetGbp:Number(f.dailyBudgetGbp)||0,dailyCapImpressions:Number(f.dailyCapImpressions)||0,dayparts:f.dayparts.split(',').map(x=>x.trim().toLowerCase()).filter(Boolean),creativeB:f.creativeBUrl?{mediaUrl:f.creativeBUrl,mediaType:'image'}:null,targetCategories:f.targetCategories.split(',').map(x=>x.trim()).filter(Boolean),startsAt:new Date(f.startsAt).toISOString(),endsAt:new Date(f.endsAt).toISOString()}});setMsg(d.message+(d.warnings?.length?' ⚠️ '+d.warnings.join(' '):''));load()}catch(err){setMsg(err.message)}};
 const saveDraft=async()=>{try{const d=await api('/api/ads/apply',{method:'POST',body:{...f,draft:true,targetCategories:f.targetCategories.split(',').map(x=>x.trim()).filter(Boolean),startsAt:new Date(f.startsAt).toISOString(),endsAt:new Date(f.endsAt).toISOString()}});setMsg(d.message);load()}catch(err){setMsg(err.message)}};
 const pay=async ad=>{try{const d=await api(`/api/ads/${ad.id}/checkout`,{method:'POST',body:{}});location.href=d.url}catch(e){setMsg(e.message)}};
 const canBypass=user?.role==='super_admin'||user?.permissions?.includes('ads.manage');
 const bypass=async ad=>{if(!await confirmDialog(`Bypass payment and activate "${ad.title}" now? No money will be taken.`))return;try{const d=await api(`/api/ads/${ad.id}/bypass-payment`,{method:'POST',body:{}});setMsg(d.message);load()}catch(e){setMsg(e.message)}};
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
 <div className="v1149-adv-type" role="tablist" aria-label="Ad type">
 {[['image','🖼️ Image'],['video','🎬 Video'],['youtube','▶️ YouTube link']].map(([k,label])=><button type="button" key={k} role="tab" aria-selected={f.mediaType===k} className={f.mediaType===k?'on':''} onClick={()=>setF(x=>({...x,mediaType:k,...(k!=='image'?{audioUrl:'',audioName:''}:{})}))}>{label}</button>)}
 </div>
 <label>Ad media upload (image/video ≤5MB)<input type="file" accept="image/*,video/mp4,video/webm" onChange={upload}/></label>
 <label>…or media / YouTube link<input value={f.mediaUrl.startsWith('data:')?'':f.mediaUrl} onChange={e=>setMediaLink(e.target.value)} placeholder="https://youtube.com/watch?v=… or https://…/ad.mp4"/></label>
 {ytId&&<p className="v1149-adv-note">▶️ YouTube ad detected — it will play embedded before the video, skippable after {skipAfter}s, just like YouTube ads.</p>}
 {f.mediaUrl&&(f.mediaType==='youtube'&&ytId?<iframe title="YouTube ad preview" src={youtubeEmbedUrl(ytId,window.location.origin)} className="v109-ad-preview v1149-yt-preview" allow="autoplay; encrypted-media" allowFullScreen/>:f.mediaType==='video'?<video src={f.mediaUrl} controls className="v109-ad-preview"/>:<img src={f.mediaUrl} alt="" className="v109-ad-preview"/>)}
 {f.mediaType==='image'&&<fieldset className="v1149-adv-audio"><legend>🔊 Add audio to this image (optional)</legend>
 <p className="adv-sub">Your image will show with this audio playing — like a video ad, made from a photo + voice/music.</p>
 <label>Audio upload (MP3/M4A/WAV ≤5MB)<input type="file" accept="audio/*" onChange={uploadAudio}/></label>
 <label>…or audio link<input value={f.audioUrl.startsWith('data:')?'':f.audioUrl} onChange={e=>setF(x=>({...x,audioUrl:e.target.value,audioName:''}))} placeholder="https://…/voice.mp3"/></label>
 {f.audioUrl&&<div className="v1149-adv-audio-row"><audio src={f.audioUrl} controls preload="metadata"/><span>{f.audioName||'Audio link'}</span><button type="button" className="adv-btn ghost small" onClick={()=>setF(x=>({...x,audioUrl:'',audioName:''}))}>Remove audio</button></div>}
 </fieldset>}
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


export function LiveScoreAdmin(){const blank={sport:'cricket',teamA:'India',teamB:'England',competition:'',format:'T20',status:'live',scoreA:'',scoreB:'',overs:'',clock:'',period:'',summary:'',venue:''};
 const[f,setF]=useState(blank);const[matches,setMatches]=useState([]);const[msg,setMsg]=useState('');const[apiOn,setApiOn]=useState(false);const[ss,setSs]=useState(null);
 const load=()=>api('/api/live-score/matches').then(d=>{setMatches(d.matches||[]);setApiOn(!!d.apiConfigured);setSs(d.sportScore||null)}).catch(e=>setMsg(e.message));useEffect(()=>{load()},[]);
 const saveSs=async(next)=>{try{const cur=await api('/api/admin/settings');const settings=structuredClone(cur.settings);settings.v109={...(settings.v109||{}),sportScoreEnabled:next.enabled,sportScoreSports:next.sports,sportScoreSportsV1147:true};await api('/api/admin/settings',{method:'PATCH',body:{settings}});setSs(s=>({...s,...next}));setMsg('SportScore settings saved ✓')}catch(e){setMsg(e.message)}};
 const create=async()=>{try{await api('/api/live-score/matches',{method:'POST',body:f});setMsg('Match added — live for everyone now.');load()}catch(e){setMsg(e.message)}};
 const upd=async(m,patch)=>{try{await api(`/api/live-score/matches/${m.id}`,{method:'PATCH',body:patch});setMsg('Score updated live ✓');load()}catch(e){setMsg(e.message)}};
 const del=async(m)=>{if(!await confirmDialog(`Remove ${m.teamA} vs ${m.teamB}?`))return;try{await api(`/api/live-score/matches/${m.id}`,{method:'DELETE'});load()}catch(e){setMsg(e.message)}};
 const refresh=async()=>{try{const d=await api('/api/live-score/refresh',{method:'POST',body:{source:'sportscore'}});setMsg(d.message);load()}catch(e){setMsg(e.message)}};
 const field=(k,label,ph)=> <label className="ls-field">{label}<input placeholder={ph||label} value={f[k]} onChange={e=>setF({...f,[k]:e.target.value})}/></label>;
 return <section className="panel v109-panel live-score-admin"><h3>🏆 Live Score — any sport</h3>
 <p className="ls-note">Manual update is <strong>always free</strong> and updates every viewer instantly (realtime), and manual scores always win over SportScore. {apiOn?'Licensed score API is also configured and polling automatically.':'Optional licensed API: CRICKET_API_URL + CRICKET_API_KEY on Lightsail — no pirated streams.'}</p>
 <div className="sportscore-admin">
  <label className="ss-toggle"><input type="checkbox" checked={ss?.enabled!==false} onChange={e=>saveSs({enabled:e.target.checked,sports:ss?.sports||['football','basketball','cricket','tennis']})}/> SportScore free live scores (football · basketball · cricket · tennis, no key needed)</label>
  <div className="ss-sports">{['football','basketball','cricket','tennis'].map(sp=><label key={sp}><input type="checkbox" checked={(ss?.sports||[]).includes(sp)} onChange={e=>{const cur=ss?.sports||[];saveSs({enabled:ss?.enabled!==false,sports:e.target.checked?[...cur,sp]:cur.filter(x=>x!==sp)})}}/> {SPORT_ICONS[sp]} {sp}</label>)}</div>
  <button type="button" onClick={refresh}>↻ Sync SportScore now</button>
  {ss?.lastSync&&<small>Last SportScore sync {new Date(ss.lastSync).toLocaleTimeString()}</small>}
  {ss?.lastError&&<small className="ss-error">Last error: {ss.lastError} (manual scores kept)</small>}
  <small>Free tier credit shown to viewers: <a href="https://sportscore.com/" target="_blank" rel="noopener">Powered by SportScore</a></small>
 </div>
 <div className="v109-form ls-form">
  <label className="ls-field">Sport<select value={f.sport} onChange={e=>setF({...f,sport:e.target.value})}>{Object.keys(SPORT_ICONS).map(x=><option key={x} value={x}>{SPORT_ICONS[x]} {x}</option>)}</select></label>
  {field('teamA','Team A')}{field('teamB','Team B')}{field('competition','Competition','e.g. Premier League / IPL')}
  {field('scoreA','Score A','e.g. 186/5 or 2')}{field('scoreB','Score B','e.g. 142/6 or 1')}
  {f.sport==='cricket'?field('overs','Overs','16.2'):field('clock','Clock / minute',"67'")}
  {field('period','Period','2nd half / Set 3 / Innings 2')}{field('summary','Status line','England need 45 off 22')}{field('venue','Venue')}
  <label className="ls-field">Status<select value={f.status} onChange={e=>setF({...f,status:e.target.value})}>{['upcoming','live','break','half-time','innings-break','completed'].map(x=><option key={x}>{x}</option>)}</select></label>
  <button onClick={create}>➕ Add match</button>
 </div>{msg&&<p role="status">{msg}</p>}
 {matches.map(m=><div key={m.id} className="v109-match-admin ls-match">
  <div className="ls-match-head"><b>{m.icon||SPORT_ICONS[m.sport]} {m.scoreLine}</b>{m.status==='live'?<em className="live-badge"><i/>LIVE</em>:<em className="live-status">{m.status}</em>}<small>{m.competition||m.format} · {m.source||'manual'}</small></div>
  <input placeholder="Score A" defaultValue={m.scoreA} id={`sa-${m.id}`} aria-label="Score A"/>
  <input placeholder="Score B" defaultValue={m.scoreB} id={`sb-${m.id}`} aria-label="Score B"/>
  <input placeholder={m.sport==='cricket'?'Overs':'Clock'} defaultValue={m.sport==='cricket'?m.overs:m.clock} id={`ov-${m.id}`} aria-label="Overs or clock"/>
  <input placeholder="Summary / status" defaultValue={m.summary} id={`sm-${m.id}`} aria-label="Summary"/>
  <input placeholder="Event: GOAL! / SIX! / WICKET!" id={`ball-${m.id}`} aria-label="Event"/>
  <select defaultValue={m.status} id={`st-${m.id}`} aria-label="Status">{['upcoming','live','break','half-time','innings-break','completed'].map(x=><option key={x}>{x}</option>)}</select>
  <button onClick={()=>{const v=id=>document.getElementById(id)?.value||'';upd(m,{scoreA:v(`sa-${m.id}`),scoreB:v(`sb-${m.id}`),overs:m.sport==='cricket'?v(`ov-${m.id}`):m.overs,clock:m.sport==='cricket'?m.clock:v(`ov-${m.id}`),summary:v(`sm-${m.id}`),status:v(`st-${m.id}`),event:v(`ball-${m.id}`)?{at:v(`ov-${m.id}`),text:v(`ball-${m.id}`)}:undefined,notify:!!v(`ball-${m.id}`)})}}>Update score live</button>
  <button type="button" onClick={()=>del(m)}>Remove</button>
 </div>)}
 {!matches.length&&<p>No matches yet — add one above.</p>}
 <small>Manual update always free and wins over SportScore. SportScore polls every 2 min by default (min 60s, backoff on errors). Optional SPORTSCORE_API_KEY / CRICKET_API_URL+KEY on Lightsail. No pirated streams.</small></section>;}
export const CricketAdmin=LiveScoreAdmin;
export function StripeStatusCard(){const[s,setS]=useState(null);useEffect(()=>{api('/api/admin/stripe-status').then(d=>setS(d.stripe)).catch(()=>{})},[]);
 if(!s)return null;const row=(name,e)=><li key={name}><span>{e.set?'✅':'❌'} <code>{name}</code> — {e.neededFor}<br/><small>{e.hint}</small></span></li>;
 return <section className="panel v109-panel"><h3>💳 Stripe payment setup {s.configured?`— ${s.mode} mode`:'— not set up yet'}</h3>
 <p>{s.adsConfigured?'✅ Ads checkout ready.':'❌ Ads checkout off — set the Stripe secret key; ads stay pending payment (admin can bypass below).'} {s.premiumConfigured?'✅ Premium checkout ready.':'❌ Premium checkout needs the Stripe price ID too.'}</p>
 <ul>{Object.entries(s.env).map(([n,e])=>row(n,e))}</ul>
 <p>Webhook URLs (Stripe Dashboard → Developers → Webhooks):<br/><code>{s.webhookUrls.ads}</code> <button onClick={()=>navigator.clipboard?.writeText(s.webhookUrls.ads)}>Copy ads webhook</button><br/><code>{s.webhookUrls.premium}</code> <button onClick={()=>navigator.clipboard?.writeText(s.webhookUrls.premium)}>Copy premium webhook</button></p>
 <small>{s.note} After adding env on Lightsail, create a new deployment. Test with sk_test_ key first.</small></section>;}

export function AdsAdmin(){const[ads,setAds]=useState([]);const[msg,setMsg]=useState('');const[filter,setFilter]=useState('all');const[q,setQ]=useState('');const[kind,setKind]=useState('all');const[edit,setEdit]=useState(null);
 const load=()=>api('/api/admin/ads').then(d=>setAds(d.ads||[])).catch(e=>setMsg(e.message));useEffect(()=>{load()},[]);
 const act=async(ad,status)=>{if(['rejected','paused'].includes(status)&&!await confirmDialog(`${status==='rejected'?'Reject':'Pause'} "${ad.title}" (${ad.business})?`))return;
  api(`/api/admin/ads/${ad.id}`,{method:'PATCH',body:{status}}).then(()=>{setMsg(`"${ad.title}" is now ${status.replace('_',' ')}.`);load()}).catch(e=>setMsg(e.message))};
 const bypass=async ad=>{if(!await confirmDialog(`Bypass payment and activate "${ad.title}" (${ad.business}) now? No money will be taken. Advertiser will be notified.`))return;api(`/api/admin/ads/${ad.id}/bypass-payment`,{method:'POST',body:{}}).then(d=>{setMsg(d.message);load()}).catch(e=>setMsg(e.message))};
 const isHouse=a=>a.house||String(a.id).startsWith('house:')||/telnexa/i.test(a.business||'')&&a.paymentStatus==='paid_bypass';
 const counts=ads.reduce((a,x)=>(a[x.status]=(a[x.status]||0)+1,a),{});
 const totals=ads.reduce((a,x)=>({imp:a.imp+(x.impressionsServed||0),clicks:a.clicks+(x.clicks||0),
  rev:a.rev+(['paid'].includes(x.paymentStatus)?Number(x.amountGbp||0):0)}),{imp:0,clicks:0,rev:0});
 const ctr=totals.imp?(totals.clicks/totals.imp*100):0;
 const shown=ads.filter(a=>(filter==='all'||a.status===filter)
  &&(kind==='all'||(kind==='house'?isHouse(a):!isHouse(a)))
  &&(!q||`${a.title} ${a.business} ${a.contactEmail||''}`.toLowerCase().includes(q.toLowerCase())));
 const badge=st=>({active:'is-live',pending_payment:'is-wait',pending_approval:'is-wait',paused:'is-paused',rejected:'is-bad',refund_flagged:'is-bad',completed:'is-done',draft:'is-draft'}[st]||'');
 const fmtD=d=>d?new Date(d).toLocaleDateString('en-GB',{day:'numeric',month:'short'}):'—';
 const exportCsv=()=>{const rows=[['title','business','status','house','impressions_served','impressions_cap','clicks','ctr_pct','amount_gbp','payment','starts','ends','format','placement'],
  ...shown.map(a=>[a.title,a.business,a.status,isHouse(a)?'house':'advertiser',a.impressionsServed||0,a.impressions||'',a.clicks||0,
   a.impressionsServed?((a.clicks||0)/a.impressionsServed*100).toFixed(2):'0',a.amountGbp||0,a.paymentStatus||'',a.startsAt||'',a.endsAt||'',a.format||'',a.placement||''])];
  const csv=rows.map(r=>r.map(v=>`"${String(v??'').replace(/"/g,'""')}"`).join(',')).join(String.fromCharCode(10));
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
  a.download='telnexa-ad-campaigns.csv';a.click();URL.revokeObjectURL(a.href)};
 const saveEdit=async()=>{try{await api(`/api/admin/ads/${edit.id}`,{method:'PATCH',body:{status:edit.status,
   startsAt:edit.startsAt,endsAt:edit.endsAt,audience:edit.audience,format:edit.format,
   placement:edit.placement,impressions:Number(edit.impressions)||0,
   dailyCapImpressions:edit.dailyCapImpressions===''?null:Number(edit.dailyCapImpressions),
   targetCategories:edit.targetCategories||'',ctaText:edit.ctaText||'',ctaUrl:edit.ctaUrl||''}});
  setMsg(`"${edit.title}" updated ✓`);setEdit(null);load()}catch(e){setMsg(e.message)}};
 const top=[...ads].sort((a,b)=>(b.impressionsServed||0)-(a.impressionsServed||0)).slice(0,6);
 const maxImp=Math.max(1,...top.map(a=>a.impressionsServed||0));
 const preview=ad=>{const c=classifyAdMedia(ad.mediaUrl,ad.mediaType);
  if(c.mediaType==='youtube'&&c.youtubeVideoId)return <iframe className="ad-preview-frame" title={`${ad.title} preview`}
   src={youtubeEmbedUrl(c.youtubeVideoId,window.location.origin)} allow="autoplay; encrypted-media" loading="lazy"/>;
  if(c.mediaType==='video')return <video src={ad.mediaUrl} muted playsInline controls preload="metadata"/>;
  if(ad.mediaUrl)return <span className="ad-preview-img"><img src={ad.mediaUrl} alt=""/>
   {ad.audioUrl&&<audio src={ad.audioUrl} controls preload="none"/>}</span>;
  return <span className="ad-card-ph">📣</span>};
 return <><StripeStatusCard/><AdsModeration/>
 <section className="panel v109-panel ads-admin ads-admin-adv">
 <div className="ads-admin-head"><h3>📣 Ad campaigns — advanced</h3>
  <span>{ads.length} total · {counts.active||0} live · {(counts.pending_payment||0)+(counts.pending_approval||0)} waiting approval</span>
  <button type="button" className="btn btn-glass btn-sm" onClick={exportCsv}>⬇ Export CSV</button></div>
 <div className="ads-stat-cards">
  {[['👁 Impressions',totals.imp.toLocaleString()],['🖱 Clicks',totals.clicks.toLocaleString()],
    ['📈 CTR',`${ctr.toFixed(2)}%`],['💷 Revenue (paid)',`£${totals.rev.toFixed(2)}`],
    ['▶ Active',counts.active||0],['⏳ Pending approvals',(counts.pending_payment||0)+(counts.pending_approval||0)],
    ['🏠 House ads',ads.filter(isHouse).length],['🧑 Advertiser ads',ads.filter(a=>!isHouse(a)).length]
   ].map(([k,v])=><div key={k} className="ads-stat-card"><small>{k}</small><strong>{v}</strong></div>)}
 </div>
 {top.some(a=>a.impressionsServed>0)&&<div className="ads-chart" aria-label="Top campaigns by impressions">
  <h4>Top campaigns by impressions</h4>
  {top.map(a=><div key={a.id} className="ads-chart-row"><span>{a.title}</span>
   <i><b style={{width:`${Math.round((a.impressionsServed||0)/maxImp*100)}%`}}/></i>
   <em>{(a.impressionsServed||0).toLocaleString()} · {a.clicks||0} clicks</em></div>)}
 </div>}
 {msg&&<p role="status">{msg}</p>}
 <div className="ads-admin-tools"><input placeholder="Search title, business, email…" value={q} onChange={e=>setQ(e.target.value)} aria-label="Search ad campaigns"/>
 <div className="ads-filter" role="group" aria-label="Campaign kind">
  {[['all','All'],['house','🏠 House'],['advertiser','🧑 Advertisers']].map(([k,l])=>
   <button key={k} type="button" className={kind===k?'on':''} onClick={()=>setKind(k)}>{l}</button>)}</div>
 <div className="ads-filter">{['all','active','pending_payment','pending_approval','paused','completed','rejected'].map(x=><button key={x} type="button" className={filter===x?'on':''} onClick={()=>setFilter(x)}>{x.replace('_',' ')}{x!=='all'&&counts[x]?` (${counts[x]})`:''}</button>)}</div></div>
 <div className="ads-grid">{shown.map(ad=>{const c2=ad.stats?.ctr??(ad.impressionsServed?((ad.clicks||0)/ad.impressionsServed*100):0);const pct=ad.impressions?Math.min(100,Math.round((ad.impressionsServed||0)/ad.impressions*100)):0;
  return <article key={ad.id} className="ad-card">
   <div className="ad-card-top">{preview(ad)}
    <div><strong>{ad.title}</strong><small>{isHouse(ad)?'🏠 House · ':''}{ad.business}{ad.contactEmail?` · ${ad.contactEmail}`:''}</small>
    <small>{classifyAdMedia(ad.mediaUrl,ad.mediaType).mediaType}{ad.audioUrl?' + audio':''} · {ad.audience||'all'} audience{ad.targetCategories?` · ${ad.targetCategories}`:''}</small></div>
    <em className={`ad-badge ${badge(ad.status)}`}>{ad.status.replace('_',' ')}</em></div>
   <div className="ad-card-meta"><span>💷 £{Number(ad.amountGbp||0).toFixed(2)}{ad.paymentStatus==='paid_bypass'?' · bypassed £0':` · ${String(ad.paymentStatus||'unpaid').replace('_',' ')}`}</span>
    <span>👁 {(ad.impressionsServed||0).toLocaleString()}{ad.impressions?` / ${Number(ad.impressions).toLocaleString()}`:''} views</span>
    <span>🖱 {ad.clicks||0} clicks · {Number(c2).toFixed(1)}% CTR</span>
    <span>📅 {fmtD(ad.startsAt)} → {fmtD(ad.endsAt)} · {ad.format||'skippable'} · {ad.placement||'both'} roll</span></div>
   {ad.impressions>0&&<div className="ad-progress" aria-label={`${pct}% of views used`}><i style={{width:`${pct}%`}}/></div>}
   <div className="ad-card-actions">
    {!['paid','paid_bypass'].includes(ad.paymentStatus)&&ad.status!=='draft'&&<button onClick={()=>bypass(ad)}>👑 Bypass payment & activate</button>}
    {ad.status!=='active'&&['paid','paid_bypass'].includes(ad.paymentStatus)&&<button onClick={()=>act(ad,'active')}>▶ Approve / resume</button>}
    {ad.status==='active'&&<button onClick={()=>act(ad,'paused')}>⏸ Pause</button>}
    <button onClick={()=>setEdit({...ad,startsAt:String(ad.startsAt||'').slice(0,10),endsAt:String(ad.endsAt||'').slice(0,10),
     dailyCapImpressions:ad.dailyCapImpressions??''})}>✏️ Edit</button>
    {ad.status!=='rejected'&&<button onClick={()=>act(ad,'rejected')}>Reject</button>}
    {ad.status!=='refund_flagged'&&<button onClick={()=>act(ad,'refund_flagged')}>Refund flag</button>}
   </div></article>})}</div>
 {!shown.length&&<p>{ads.length?'No campaigns match this filter.':'No ad applications yet.'}</p>}
 <p className="muted small">Approving, rejecting, pausing and payment bypass always need an admin click here — nothing auto-approves.</p>
 </section>
 {edit&&<div className="ads-edit-overlay" role="dialog" aria-modal="true" aria-label={`Edit ${edit.title}`}>
  <div className="ads-edit-modal"><h3>✏️ Edit campaign</h3><p className="muted small">{edit.title} · {edit.business}</p>
   <div className="ads-edit-grid">
    <label>Start date<input type="date" value={edit.startsAt} onChange={e=>setEdit({...edit,startsAt:e.target.value})}/></label>
    <label>End date<input type="date" value={edit.endsAt} onChange={e=>setEdit({...edit,endsAt:e.target.value})}/></label>
    <label>Audience<select value={edit.audience||'all'} onChange={e=>setEdit({...edit,audience:e.target.value})}>
     <option value="all">Everyone</option><option value="free">Free viewers</option><option value="premium">Premium</option></select></label>
    <label>Format<select value={edit.format||'skippable'} onChange={e=>setEdit({...edit,format:e.target.value})}>
     <option value="skippable">Skippable after 5s</option><option value="bumper">6s bumper</option>
     <option value="non_skippable">Non-skippable</option></select></label>
    <label>Placement<select value={edit.placement||'both'} onChange={e=>setEdit({...edit,placement:e.target.value})}>
     <option value="pre">Pre-roll</option><option value="mid">Mid-roll</option><option value="both">Pre + mid</option></select></label>
    <label>Impressions cap<input type="number" min="0" value={edit.impressions||0}
     onChange={e=>setEdit({...edit,impressions:e.target.value})}/></label>
    <label>Daily cap<input type="number" min="0" value={edit.dailyCapImpressions}
     onChange={e=>setEdit({...edit,dailyCapImpressions:e.target.value})} placeholder="No daily cap"/></label>
    <label>Target categories<input value={edit.targetCategories||''}
     onChange={e=>setEdit({...edit,targetCategories:e.target.value})} placeholder="Movies, Music…"/></label>
    <label>CTA text<input value={edit.ctaText||''} onChange={e=>setEdit({...edit,ctaText:e.target.value})}/></label>
    <label>CTA link<input value={edit.ctaUrl||''} onChange={e=>setEdit({...edit,ctaUrl:e.target.value})} placeholder="https://…"/></label>
   </div>
   <div className="ads-edit-actions"><button type="button" className="btn btn-glass" onClick={()=>setEdit(null)}>Cancel</button>
    <button type="button" className="btn btn-primary" onClick={saveEdit}>Save campaign</button></div>
  </div></div>}
 </>;}

export function previewThumb(show,sec){if(show?.youtubeVideoId){const n=Math.floor((sec||0)/30)%4;return `https://i.ytimg.com/vi/${show.youtubeVideoId}/${n===0?'hqdefault':n}.jpg`}return show?.posterUrl||show?.poster_url||show?.thumbnail||''}
export const fmtSec=s=>{s=Math.max(0,Math.floor(s||0));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`};
