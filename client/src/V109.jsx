import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getSocket } from './api.js';
import { useGlobalSettings } from './globalConfig.js';

export const isPremiumUser=(u)=>!!(u?.isPremium||u?.premium?.active||(u?.premium?.until&&new Date(u.premium.until)>new Date()));
export function setMediaSession({title,artist,album,artwork,onPlay,onPause}={}){try{if(!('mediaSession'in navigator))return;navigator.mediaSession.metadata=new window.MediaMetadata({title:title||'Telnexa',artist:artist||'',album:album||'Telnexa',artwork:artwork?[{src:artwork,sizes:'512x512',type:'image/png'}]:[{src:'/icon-512.png',sizes:'512x512',type:'image/png'}]});if(onPlay)navigator.mediaSession.setActionHandler('play',onPlay);if(onPause)navigator.mediaSession.setActionHandler('pause',onPause);}catch{}}
export function useBackgroundPlay({user,playing,pause,play,title,artist,artwork}){const settings=useGlobalSettings();const[upsell,setUpsell]=useState(false);const premium=isPremiumUser(user);const enabled=settings?.v109?.backgroundPlay!==false&&localStorage.getItem('stb_background_play')!=='off';
 useEffect(()=>{if(playing)setMediaSession({title,artist,artwork,onPlay:play,onPause:pause})},[playing,title,artist]);
 useEffect(()=>{const onVis=()=>{if(document.visibilityState!=='hidden'||!playing)return;if(premium&&enabled){setMediaSession({title,artist,artwork,onPlay:play,onPause:pause});}else{pause?.();setUpsell(true);}};document.addEventListener('visibilitychange',onVis);return()=>document.removeEventListener('visibilitychange',onVis)},[playing,premium,enabled,title,artist]);
 return{premium,enabled,upsell,setUpsell,notice:upsell?<div className="v109-upsell" role="alert">⏸ Paused — screen-off/background play is a <b>Premium</b> feature. <Link to="/profile">Go Premium</Link> <button onClick={()=>setUpsell(false)}>✕</button></div>:null};}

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
 const load=()=>api('/api/takeovers').then(d=>setList(d.takeovers||[])).catch(()=>{});useEffect(load,[]);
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

export function AdPlayer({placement='preroll',channelId,category,onDone}){const[ad,setAd]=useState(null);const[elapsed,setElapsed]=useState(0);const[muted,setMuted]=useState(true);const[skipAfter,setSkipAfter]=useState(5);const done=useRef(false);
 useEffect(()=>{api(`/api/ads/serve?placement=${placement}${channelId?`&channelId=${channelId}`:''}${category?`&category=${encodeURIComponent(category)}`:''}`).then(d=>{if(d.ad){setAd(d.ad);setSkipAfter(d.skipAfterSec??5);api(`/api/ads/${d.ad.id}/event`,{method:'POST',body:{type:'impression'}}).catch(()=>{})}else onDone?.()}).catch(()=>onDone?.())},[]);
 useEffect(()=>{if(!ad)return;const iv=setInterval(()=>setElapsed(e=>e+1),1000);return()=>clearInterval(iv)},[ad]);
 const finish=(type)=>{if(done.current)return;done.current=true;if(ad)api(`/api/ads/${ad.id}/event`,{method:'POST',body:{type}}).catch(()=>{});onDone?.()};
 if(!ad)return null;const bumper=ad.format==='bumper';const canSkip=!bumper&&elapsed>=skipAfter;const dur=bumper?6:30;
 if(elapsed>=dur)setTimeout(()=>finish('complete'),0);
 return <div className="v109-ad" role="dialog" aria-label="Advertisement"><div className="v109-ad-media">{ad.mediaType==='video'?<video src={ad.mediaUrl} autoPlay muted={muted} playsInline onEnded={()=>finish('complete')}/>:ad.mediaUrl?<img src={ad.mediaUrl} alt={ad.title}/>:<div className="v109-ad-house">{ad.title}</div>}</div>
 <div className="v109-ad-bar"><span>Ad · {ad.title} <small title="Shown because this advertiser targeted this channel/category/audience">Why this ad?</small></span>
 <button onClick={()=>setMuted(!muted)}>{muted?'🔇':'🔊'}</button>{ad.ctaUrl&&<a href={ad.ctaUrl} target="_blank" rel="noreferrer" onClick={()=>api(`/api/ads/${ad.id}/event`,{method:'POST',body:{type:'click'}}).catch(()=>{})}>{ad.ctaText||'Learn more'} ↗</a>}
 {canSkip?<button className="v109-skip" onClick={()=>finish('skip')}>Skip Ad ⏭</button>:<span>{bumper?'Ad ends soon':`Skip in ${Math.max(0,skipAfter-elapsed)}s`}</span>}</div>
 <div className="v109-ad-progress"><i style={{width:`${Math.min(100,elapsed/dur*100)}%`}}/></div></div>;}

export function AdvertisePage({user}){const[f,setF]=useState({business:'',contactName:'',contactEmail:user?.email||'',title:'',mediaUrl:'',mediaType:'image',ctaUrl:'',ctaText:'Learn more',targetCategories:'',audience:'all',impressions:1000,days:7,format:'skippable',placement:'both',startsAt:new Date().toISOString().slice(0,10),endsAt:new Date(Date.now()+7*86400000).toISOString().slice(0,10)});const[quote,setQuote]=useState(null);const[mine,setMine]=useState([]);const[msg,setMsg]=useState('');
 const load=()=>api('/api/ads/mine').then(d=>setMine(d.ads||[])).catch(()=>{});
 useEffect(()=>{load();const q=new URLSearchParams(location.search);if(q.get('ad')==='success'&&q.get('session_id'))api('/api/ads/confirm',{method:'POST',body:{sessionId:q.get('session_id')}}).then(d=>{setMsg(d.message);load()}).catch(e=>setMsg(e.message))},[]);
 useEffect(()=>{api('/api/ads/quote',{method:'POST',body:f}).then(d=>setQuote(d.quote)).catch(()=>{})},[f.impressions,f.days,f.format]);
 const upload=e=>{const file=e.target.files?.[0];if(!file)return;if(file.size>5*1024*1024){setMsg('Media max 5MB — use a link for bigger video.');return}const r=new FileReader();r.onload=()=>setF({...f,mediaUrl:r.result,mediaType:file.type.startsWith('video')?'video':'image'});r.readAsDataURL(file)};
 const apply=async e=>{e.preventDefault();try{const d=await api('/api/ads/apply',{method:'POST',body:{...f,targetCategories:f.targetCategories.split(',').map(x=>x.trim()).filter(Boolean),startsAt:new Date(f.startsAt).toISOString(),endsAt:new Date(f.endsAt).toISOString()}});setMsg(d.message);load()}catch(err){setMsg(err.message)}};
 const pay=async ad=>{try{const d=await api(`/api/ads/${ad.id}/checkout`,{method:'POST',body:{}});location.href=d.url}catch(e){setMsg(e.message)}};
 if(!user)return <main className="page"><h1>📣 Advertise on Telnexa</h1><p><Link to="/login">Log in</Link> to apply for an ad.</p></main>;
 return <main className="page v109-ads"><h1>📣 Advertise on Telnexa</h1><p>Apply, pay, and your ad is added automatically to pre-roll / mid-roll rotation. Premium users are ad-free.</p>
 <form onSubmit={apply} className="v109-form panel">
 {['business','contactName','contactEmail','title'].map(k=><label key={k}>{k}<input required value={f[k]} onChange={e=>setF({...f,[k]:e.target.value})}/></label>)}
 <label>Ad media upload (image/video ≤5MB)<input type="file" accept="image/*,video/mp4,video/webm" onChange={upload}/></label>
 <label>…or media link<input value={f.mediaUrl.startsWith('data:')?'':f.mediaUrl} onChange={e=>setF({...f,mediaUrl:e.target.value})} placeholder="https://…"/></label>
 {f.mediaUrl&&(f.mediaType==='video'?<video src={f.mediaUrl} controls className="v109-ad-preview"/>:<img src={f.mediaUrl} alt="" className="v109-ad-preview"/>)}
 <label>CTA link<input value={f.ctaUrl} onChange={e=>setF({...f,ctaUrl:e.target.value})} placeholder="https://your-shop…"/></label><label>CTA text<input value={f.ctaText} onChange={e=>setF({...f,ctaText:e.target.value})}/></label>
 <label>Target categories (comma)<input value={f.targetCategories} onChange={e=>setF({...f,targetCategories:e.target.value})} placeholder="Movies, Kids"/></label>
 <label>Audience<select value={f.audience} onChange={e=>setF({...f,audience:e.target.value})}><option value="all">All</option><option value="free">Free users</option><option value="premium">Premium</option></select></label>
 <label>Format<select value={f.format} onChange={e=>setF({...f,format:e.target.value})}><option value="skippable">Skippable after 5s</option><option value="bumper">6s bumper (non-skippable, cheaper)</option></select></label>
 <label>Placement<select value={f.placement} onChange={e=>setF({...f,placement:e.target.value})}><option value="both">Pre + mid-roll</option><option value="preroll">Pre-roll</option><option value="midroll">Mid-roll</option></select></label>
 <label>Impressions<input type="number" value={f.impressions} onChange={e=>setF({...f,impressions:Number(e.target.value)})}/></label><label>Days<input type="number" value={f.days} onChange={e=>setF({...f,days:Number(e.target.value)})}/></label>
 <label>Starts<input type="date" value={f.startsAt} onChange={e=>setF({...f,startsAt:e.target.value})}/></label><label>Ends<input type="date" value={f.endsAt} onChange={e=>setF({...f,endsAt:e.target.value})}/></label>
 {quote&&<strong>Price: £{quote.amountGbp.toFixed(2)}</strong>}<button>Apply for ad</button></form>{msg&&<p className="notice">{msg}</p>}
 <h2>My ads</h2>{mine.map(ad=><div key={ad.id} className="panel"><b>{ad.title}</b> · {ad.status} · {ad.paymentStatus} · £{Number(ad.amountGbp).toFixed(2)} · 👁 {ad.impressionsServed||0} · 🖱 {ad.clicks||0} {ad.paymentStatus!=='paid'&&<button onClick={()=>pay(ad)}>Pay & activate</button>}</div>)}
 </main>;}

export function CricketAdmin(){const[f,setF]=useState({teamA:'India',teamB:'England',format:'T20',status:'live',scoreA:'',scoreB:'',overs:'',summary:'',venue:''});const[matches,setMatches]=useState([]);const[msg,setMsg]=useState('');
 const load=()=>api('/api/cricket/matches').then(d=>setMatches(d.matches||[])).catch(e=>setMsg(e.message));useEffect(load,[]);
 const create=async()=>{try{await api('/api/cricket/matches',{method:'POST',body:f});load()}catch(e){setMsg(e.message)}};
 const upd=async(m,patch)=>{try{await api(`/api/cricket/matches/${m.id}`,{method:'PATCH',body:patch});load()}catch(e){setMsg(e.message)}};
 return <section className="panel v109-panel"><h3>🏏 Cricket Live Companion</h3><div className="v109-form">{['teamA','teamB','scoreA','scoreB','overs','summary','venue'].map(k=><input key={k} placeholder={k} value={f[k]} onChange={e=>setF({...f,[k]:e.target.value})}/>)}
 <select value={f.format} onChange={e=>setF({...f,format:e.target.value})}>{['T20','ODI','Test','The Hundred','T10'].map(x=><option key={x}>{x}</option>)}</select><button onClick={create}>Add match</button></div>{msg&&<p>{msg}</p>}
 {matches.map(m=><div key={m.id} className="v109-match-admin"><b>{m.scoreLine}</b><input placeholder="Score A" defaultValue={m.scoreA} id={`sa-${m.id}`}/><input placeholder="Score B" defaultValue={m.scoreB} id={`sb-${m.id}`}/><input placeholder="Overs" defaultValue={m.overs} id={`ov-${m.id}`}/><input placeholder="Ball: SIX! / WICKET!" id={`ball-${m.id}`}/>
 <button onClick={()=>upd(m,{scoreA:document.getElementById(`sa-${m.id}`).value,scoreB:document.getElementById(`sb-${m.id}`).value,overs:document.getElementById(`ov-${m.id}`).value,status:'live',ball:{over:document.getElementById(`ov-${m.id}`).value,text:document.getElementById(`ball-${m.id}`).value}})}>Update score</button></div>)}
 <small>Manual update always free. Optional CRICKET_API_URL/KEY for a licensed score API. No pirated streams.</small></section>;}

export function AdsAdmin(){const[ads,setAds]=useState([]);const[msg,setMsg]=useState('');const load=()=>api('/api/admin/ads').then(d=>setAds(d.ads||[])).catch(e=>setMsg(e.message));useEffect(load,[]);
 const act=(ad,status)=>api(`/api/admin/ads/${ad.id}`,{method:'PATCH',body:{status}}).then(load).catch(e=>setMsg(e.message));
 return <section className="panel v109-panel"><h3>📣 Ad campaigns</h3>{msg&&<p>{msg}</p>}{ads.map(ad=><div key={ad.id}><b>{ad.title}</b> {ad.business} · {ad.status}/{ad.paymentStatus} · £{Number(ad.amountGbp).toFixed(2)} · 👁{ad.impressionsServed||0} 🖱{ad.clicks||0}
 {['active','paused','rejected','refund_flagged'].map(s=><button key={s} onClick={()=>act(ad,s)}>{s}</button>)}</div>)}{!ads.length&&<p>No ad applications yet.</p>}</section>;}

export function previewThumb(show,sec){if(show?.youtubeVideoId){const n=Math.floor((sec||0)/30)%4;return `https://i.ytimg.com/vi/${show.youtubeVideoId}/${n===0?'hqdefault':n}.jpg`}return show?.posterUrl||show?.poster_url||show?.thumbnail||''}
export const fmtSec=s=>{s=Math.max(0,Math.floor(s||0));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`};
