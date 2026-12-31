'use strict';
/** v10.5 Smart AI Channel: optional Gemini/Groq/OpenAI brain with
 * built-in fallback, smart scoring, series order, logo/banner maker,
 * name writer, auto-refresh planning and premium builder. Pure where
 * possible; network only in callAiBrain with injected fetch for tests. */
const v10 = require('./v10');
const geminiImage = require('./geminiImage');
const { clean, clampInt, titleCase } = v10;

const DEFAULT_GEMINI_MODEL='gemini-3.8-flash';
const DEFAULT_GROQ_MODEL='openai/gpt-oss-120b';
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const arr = (v, max=10) => Array.isArray(v) ? v.map(x=>clean(x,120)).filter(Boolean).slice(0,max) : [];

function aiProviders(env=process.env){
  const providers=[];
  if(env.GEMINI_API_KEY) providers.push({id:'gemini',label:'Gemini',model:env.GEMINI_MODEL||DEFAULT_GEMINI_MODEL,configured:true});
  if(env.GROQ_API_KEY) providers.push({id:'groq',label:'Groq',model:env.GROQ_MODEL||DEFAULT_GROQ_MODEL,configured:true});
  if(env.OPENAI_API_KEY) providers.push({id:'openai',label:'OpenAI',model:env.OPENAI_MODEL||'gpt-4o-mini',configured:true});
  return providers;
}
const aiStatus=(env=process.env)=>({engine:aiProviders(env).length?`builtin+${aiProviders(env)[0].id}`:'builtin',
 label:aiProviders(env).length?`Telnexa AI (${aiProviders(env)[0].label} + built-in fallback)`:'Telnexa AI (built-in)',
 providers:aiProviders(env).map(p=>({id:p.id,label:p.label,model:p.model,configured:true})),
 geminiConfigured:!!env.GEMINI_API_KEY,groqConfigured:!!env.GROQ_API_KEY,openaiConfigured:!!env.OPENAI_API_KEY,
 // v11.4.7 provider split: Gemini = media/image, Groq/builtin = text/other.
 geminiImageConfigured:geminiImage.geminiImageConfigured(env),
 mediaAi:geminiImage.mediaAiStatus(env).media,textAi:geminiImage.mediaAiStatus(env).text});

function parseJsonText(text){const s=String(text||'');const a=s.indexOf('{'),b=s.lastIndexOf('}');if(a<0||b<=a)return null;try{return JSON.parse(s.slice(a,b+1));}catch{return null;}}
async function fetchJson(fetchImpl,url,opts,timeoutMs=7000){
 const ctrl=new AbortController();const t=setTimeout(()=>ctrl.abort(),timeoutMs);
 try{const r=await fetchImpl(url,{...opts,signal:ctrl.signal});if(!r.ok)throw new Error(`AI provider HTTP ${r.status}`);return await r.json();}
 finally{clearTimeout(t);}
}
const BRAIN_PROMPT=(idea,opts)=>`You plan a TV channel for Telnexa. User idea may be Hinglish/Hindi/Gujarati/English: "${clean(idea,200)}". Options:${JSON.stringify({language:opts.language,audience:opts.audience,mood:opts.mood,count:opts.count})}. Reply JSON only with keys: name, nameOptions(array 5), tagline, description, category(one of General News Movies Music Kids Sports Comedy Drama Documentary Devotional Education Food Travel Tech Gaming Lifestyle), audience, language, languageMix(object language->percent), mood, tags(array), dayparts(array of {key:morning|afternoon|evening|night,label,queries(array 2)}), queries(array up to 6 YouTube searches), premium({recommended:boolean,reason,priceLabel,planDays,freePreviewShows}). No markdown.`;

async function callAiBrain(idea,opts={},deps={}){
 const env=deps.env||process.env, fetchImpl=deps.fetchImpl||globalThis.fetch;
 if(!fetchImpl) return null;
 const prompt=BRAIN_PROMPT(idea,opts), timeout=clampInt(env.AI_TIMEOUT_MS,2000,20000,7000);
 // v11.4.7 split: text/other AI = Groq first, Gemini text only as fallback
 // (Gemini's job is media/image generation), then OpenAI-compatible.
 if(env.GROQ_API_KEY){
  try{const data=await fetchJson(fetchImpl,'https://api.groq.com/openai/v1/chat/completions',
   {method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${env.GROQ_API_KEY}`},
    body:JSON.stringify({model:env.GROQ_MODEL||DEFAULT_GROQ_MODEL,temperature:.7,response_format:{type:'json_object'},messages:[{role:'system',content:'Reply JSON only.'},{role:'user',content:prompt}]})},timeout);
   const parsed=parseJsonText(data.choices?.[0]?.message?.content);if(parsed)return{...parsed,_provider:'groq'};
  }catch{/* fallback */}
 }
 if(env.GEMINI_API_KEY){
  try{const model=env.GEMINI_MODEL||DEFAULT_GEMINI_MODEL;
   const data=await fetchJson(fetchImpl,`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{temperature:.7,responseMimeType:'application/json'}})},timeout);
   const parsed=parseJsonText(data.candidates?.[0]?.content?.parts?.map(p=>p.text).join(''));
   if(parsed)return{...parsed,_provider:'gemini'};
  }catch{/* fallback */}
 }
 if(env.OPENAI_API_KEY){
  try{const base=String(env.OPENAI_BASE_URL||'https://api.openai.com/v1').replace(/\/+$/,'');
   const data=await fetchJson(fetchImpl,`${base}/chat/completions`,
   {method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${env.OPENAI_API_KEY}`},
    body:JSON.stringify({model:env.OPENAI_MODEL||'gpt-4o-mini',temperature:.7,messages:[{role:'system',content:'Reply JSON only.'},{role:'user',content:prompt}]})},timeout);
   const parsed=parseJsonText(data.choices?.[0]?.message?.content);if(parsed)return{...parsed,_provider:'openai'};
  }catch{/* fallback */}
 }
 return null;
}

/* ---------- logo + banner maker (SVG, no external API) ---------- */
const PALETTES=[['#073b4c','#118ab2','#ffd166','Cinema Teal'],['#1b1035','#7c3aed','#22d3ee','Royal Violet'],['#3d0c02','#ea580c','#facc15','Sunset'],['#052e16','#16a34a','#a3e635','Emerald'],['#500724','#e11d48','#fda4af','Rose'],['#111827','#2563eb','#93c5fd','Midnight Blue'],['#2e1065','#db2777','#fbbf24','Festival'],['#042f2e','#14b8a6','#fef3c7','Peacock']];
const ICONS={Devotional:'ॐ',Kids:'★',Comedy:'☺',Music:'♪',Movies:'▶',News:'◉',Food:'♨',Sports:'●',Education:'✎',Drama:'◆',Documentary:'◎',Travel:'✈',Gaming:'◆',Tech:'⬢',Lifestyle:'❀',General:'▶'};
const esc=s=>String(s||'').replace(/[<>&"']/g,'');
function svgData(svg){return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;}
function logoStyle(name,category='General',index=0,tagline=''){
 const [bg,mid,accent,label]=PALETTES[Math.abs(index)%PALETTES.length];
 const words=clean(name,60).split(/\s+/).filter(Boolean);
 const initials=(words.slice(0,2).map(w=>w[0]).join('')||'S').toUpperCase();
 const icon=ICONS[category]||'▶'; const style=index%4;
 const shapes=[`<circle cx="410" cy="92" r="130" fill="${accent}" opacity=".32"/><circle cx="72" cy="448" r="100" fill="${accent}" opacity=".2"/>`,
 `<path d="M0 380 Q170 260 300 370 T512 330 V512 H0Z" fill="${accent}" opacity=".28"/><circle cx="430" cy="90" r="58" fill="#fff" opacity=".18"/>`,
 `<rect x="-40" y="350" width="620" height="90" rx="45" fill="${accent}" opacity=".25" transform="rotate(-12 256 395)"/><circle cx="92" cy="92" r="54" fill="#fff" opacity=".16"/>`,
 `<polygon points="512,0 512,250 300,0" fill="${accent}" opacity=".3"/><polygon points="0,512 0,330 210,512" fill="#fff" opacity=".12"/>`][style];
 const logo=`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${mid}"/></linearGradient></defs><rect width="512" height="512" rx="96" fill="url(#g)"/>${shapes}<text x="256" y="238" font-family="Arial" font-size="92" fill="${accent}" text-anchor="middle">${esc(icon)}</text><text x="256" y="365" font-family="Arial" font-size="150" font-weight="800" fill="#fff" text-anchor="middle">${esc(initials)}</text><rect x="166" y="398" width="180" height="13" rx="7" fill="${accent}"/></svg>`;
 const banner=`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="480" viewBox="0 0 1280 480"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${mid}"/></linearGradient></defs><rect width="1280" height="480" fill="url(#g)"/><circle cx="1120" cy="40" r="230" fill="${accent}" opacity=".3"/><circle cx="90" cy="470" r="170" fill="${accent}" opacity=".18"/><text x="80" y="190" font-family="Arial" font-size="76" fill="${accent}">${esc(icon)}</text><text x="78" y="285" font-family="Arial" font-size="74" font-weight="800" fill="#fff">${esc(clean(name,42))}</text><text x="82" y="350" font-family="Arial" font-size="34" fill="#ffffff" opacity=".88">${esc(clean(tagline||category,70))}</text><rect x="82" y="382" width="220" height="12" rx="6" fill="${accent}"/></svg>`;
 return {id:`style-${index+1}`,label,colors:{bg,mid,accent},logoUrl:svgData(logo),bannerUrl:svgData(banner),
  overlay:{enabled:true,position:index%2?'bottom-right':'top-right',sizePct:10,opacity:.94,pill:true,mediaUrl:''}};
}
const logoStyles=(name,category,tagline,roll=0)=>[0,1,2,3,4,5].map(i=>logoStyle(name,category,i+roll,tagline));

/* ---------- names / premium / plan ---------- */
function nameOptions(plan){
 const base=plan.name,cat=plan.category,lang=plan.topic?.language?titleCase(plan.topic.language):'';
 const core=base.replace(new RegExp(`^${lang}\\s+`,'i'),'');
 const opts=[base,`${core} TV`,`${lang?lang+' ':''}${core} 24x7`,`${core} ${cat==='Devotional'?'Bhakti':cat} Hub`,`Daily ${core}`,`${core} Prime`];
 return [...new Set(opts.map(x=>clean(x,60)).filter(Boolean))].slice(0,5);
}
function premiumSuggestion(plan,shows=[]){
 const cat=plan.category; const high=['Movies','Drama','Education','Documentary','Sports'].includes(cat);
 const avgScore=shows.length?shows.reduce((a,s)=>a+(s.aiScore||0),0)/shows.length:0;
 const recommended=high||avgScore>=72;
 return {recommended,premiumOnly:recommended,
  reason:recommended?`${cat} channels with strong shows convert well to Premium; keep a free preview to hook viewers.`:`${cat} works best free for reach; Premium can be switched on later in Studio.`,
  priceLabel:high?'£4.99/month':'£2.99/month',planDays:30,freePreviewShows:recommended?3:0};
}
function enhancePlan(plan,opts={},brain=null){
 const merged={...plan};
 if(brain){
  merged.name=clean(brain.name,60)||plan.name;
  merged.description=clean(brain.description,400)||plan.description;
  merged.category=clean(brain.category,40)||plan.category;
  merged.topic={...plan.topic,audience:clean(brain.audience,40)||plan.topic.audience,
   language:clean(brain.language,30).toLowerCase()||plan.topic.language,mood:clean(brain.mood,30).toLowerCase()||plan.topic.mood};
 }
 const names=[...new Set([...arr(brain?.nameOptions,5),...nameOptions(merged)])].slice(0,5);
 const tagline=clean(brain?.tagline,90)||`${merged.category} • 24/7 • ${merged.topic?.audience==='kids'?'Made for kids':'For the whole family'}`;
 const dayparts=(Array.isArray(brain?.dayparts)&&brain.dayparts.length?brain.dayparts:[
  {key:'morning',label:'Morning',queries:[`${merged.name} morning`,`${plan.queries?.[0]||merged.name} fresh` ]},
  {key:'afternoon',label:'Afternoon',queries:[plan.queries?.[1]||merged.name]},
  {key:'evening',label:'Evening prime',queries:[`${plan.queries?.[0]||merged.name} best`,`${merged.name} popular`]},
  {key:'night',label:'Night',queries:[`${plan.queries?.[0]||merged.name} relaxing`]}])
  .slice(0,4).map(d=>({key:clean(d.key,20)||'morning',label:clean(d.label,40),queries:arr(d.queries,3)}));
 const queries=[...new Set([...arr(brain?.queries,6),...dayparts.flatMap(d=>d.queries),...(plan.queries||[])])].slice(0,8);
 const styles=logoStyles(merged.name,merged.category,tagline,clampInt(opts.roll,0,20,0));
 const premium=brain?.premium&&typeof brain.premium==='object'
  ?{recommended:!!brain.premium.recommended,premiumOnly:!!brain.premium.recommended,
    reason:clean(brain.premium.reason,220),priceLabel:clean(brain.premium.priceLabel,40)||'£4.99/month',
    planDays:clampInt(brain.premium.planDays,1,366,30),freePreviewShows:clampInt(brain.premium.freePreviewShows,0,20,3)}
  :premiumSuggestion(merged);
 return {...merged,nameOptions:names,tagline,tags:[...new Set([...arr(brain?.tags,10),...(plan.tags||[])])].slice(0,12),
  languageMix:(brain?.languageMix&&typeof brain.languageMix==='object')?brain.languageMix:(merged.topic?.language?{[merged.topic.language]:80,english:20}:{english:100}),
  dayparts,queries,logoStyles:styles,logoUrl:styles[0].logoUrl,bannerUrl:styles[0].bannerUrl,
  logoOverlay:styles[0].overlay,premium,engine:brain?`builtin+${brain._provider}`:'builtin',
  brainProvider:brain?brain._provider:null};
}

/* ---------- smart scoring + series ---------- */
const CLICKBAIT=[/you won'?t believe/i,/shocking/i,/must watch/i,/100%\s*(real|true|working)/i,/gone wrong/i,/exposed/i,/secret trick/i,/!!!+/];
function detectSeries(title=''){
 const t=String(title);
 let season=null,episode=null,part=null;
 let m=t.match(/\b(?:season|s)\s*0*(\d{1,2})\s*(?:episode|ep|e)\s*0*(\d{1,4})\b/i);
 if(m){season=+m[1];episode=+m[2];}
 if(episode==null&&(m=t.match(/\b(?:episode|ep)\.?\s*0*(\d{1,4})\b/i)))episode=+m[1];
 if(part==null&&(m=t.match(/\bpart\s*0*(\d{1,3})\b/i)))part=+m[1];
 if(episode==null&&part==null&&(m=t.match(/[-–:]\s*0*(\d{1,4})\s*(?:\||$)/)))episode=+m[1];
 const key=t.toLowerCase().replace(/\b(?:season|s)\s*\d+\s*(?:episode|ep|e)\s*\d+\b/g,' ')
  .replace(/\b(?:episode|ep|part)\.?\s*\d+\b/g,' ').replace(/[-–:]\s*\d+\s*(?:\||$)/,' ')
  .replace(/\b(full|episode|hd|4k|official|video)\b/g,' ').replace(/[^\p{L}\p{N}\s]/gu,' ').replace(/\s+/g,' ').trim();
 return {season,episode,part,seriesKey:key,isSeries:episode!=null||part!=null};
}
function scoreShow(r,topic={},now=new Date()){
 const title=String(r.title||''),low=title.toLowerCase();let score=35;const reasons=[];
 const words=[...(topic.keywords||[]),...String(topic.idea||'').toLowerCase().split(/\s+/)].filter(w=>w.length>2);
 const hits=[...new Set(words)].filter(w=>low.includes(w)).length;
 if(hits){score+=Math.min(20,hits*6);reasons.push('matches your idea');}
 if(topic.language&&low.includes(topic.language)){score+=6;reasons.push(`${topic.language} language`);}
 const views=num(r.viewCount??r.view_count??r.views),likes=num(r.likeCount??r.like_count??r.likes);
 if(views!=null){const p=Math.min(18,Math.log10(views+1)*3);score+=p;if(views>=100000)reasons.push(`${views>=1e6?(views/1e6).toFixed(1)+'M':Math.round(views/1000)+'K'} views`);}
 if(likes!=null&&views){const ratio=likes/Math.max(1,views);score+=Math.min(8,ratio*120);if(ratio>.02)reasons.push('highly liked');}
 const subs=num(r.subscriberCount??r.subscriber_count);
 if(subs!=null){score+=Math.min(8,Math.log10(subs+1)*1.4);if(subs>=100000)reasons.push('trusted channel');}
 const dur=num(r.durationSec??r.duration_sec);
 if(dur!=null){if(dur>=240&&dur<=3600){score+=10;reasons.push(`${Math.round(dur/60)} min — good TV length`);}else if(dur>3600){score+=5;reasons.push('long-form');}else if(dur<75){score-=28;reasons.push('Short — penalised');}else score+=2;}
 const pub=r.publishedAt||r.published_at;const age=pub?(now-new Date(pub))/86400000:null;
 if(age!=null&&Number.isFinite(age)){if(age<=30){score+=8;reasons.push('fresh upload');}else if(age<=365)score+=4;else if(age>3650)score-=4;}
 if(r.thumbnail||r.posterUrl)score+=3;
 if(/\b(live|premiere|streaming now)\b/i.test(title)){score-=35;reasons.push('live/premiere — penalised');}
 if(CLICKBAIT.some(re=>re.test(title))){score-=16;reasons.push('clickbait title — penalised');}
 const caps=(title.match(/[A-Z]/g)||[]).length,letters=(title.match(/[A-Za-z]/g)||[]).length;
 if(letters>12&&caps/letters>.75){score-=10;reasons.push('ALL-CAPS title');}
 const series=detectSeries(title);if(series.isSeries)reasons.push(`series ${series.season?`S${series.season} `:''}${series.episode?`Ep ${series.episode}`:`Part ${series.part}`}`);
 return {score:Math.max(0,Math.min(100,Math.round(score))),reasons:reasons.slice(0,4),series};
}
function orderSeries(shows){
 const groups=new Map(),singles=[];
 for(const s of shows){const ser=s.series||detectSeries(s.title);
  if(ser.isSeries&&ser.seriesKey){if(!groups.has(ser.seriesKey))groups.set(ser.seriesKey,[]);groups.get(ser.seriesKey).push({...s,series:ser});}
  else singles.push(s);}
 const groupList=[...groups.values()].map(g=>g.sort((a,b)=>(a.series.season||1)-(b.series.season||1)||(a.series.episode??a.series.part??999)-(b.series.episode??b.series.part??999)||b.aiScore-a.aiScore))
  .sort((a,b)=>Math.max(...b.map(x=>x.aiScore||0))-Math.max(...a.map(x=>x.aiScore||0)));
 const out=[];let si=0;
 for(const g of groupList){out.push(...g);if(si<singles.length)out.push(singles[si++]);}
 out.push(...singles.slice(si));return out;
}
function rankSmart(results,topic,opts={}){
 const seenId=new Set(opts.excludeVideoIds||[]),seenTitle=new Set();const scored=[];
 for(const r of results||[]){const videoId=r.videoId||r.youtube_video_id||r.youtubeVideoId;if(!videoId||seenId.has(videoId))continue;seenId.add(videoId);
  const dur=num(r.durationSec??r.duration_sec);
  if(opts.skipShorts!==false&&dur!=null&&dur>0&&dur<75)continue;
  if(opts.minDurationSec&&dur!=null&&dur<opts.minDurationSec)continue;
  if(opts.skipLive!==false&&/\b(live|premiere|streaming now)\b/i.test(r.title||''))continue;
  const ser=detectSeries(r.title);const nearKey=ser.isSeries?`${ser.seriesKey}|${ser.season||1}|${ser.episode??ser.part}`:ser.seriesKey;
  if(nearKey&&seenTitle.has(nearKey))continue;if(nearKey)seenTitle.add(nearKey);
  const {score,reasons,series}=scoreShow(r,topic,opts.now||new Date());
  scored.push({...r,videoId,durationSec:dur,aiScore:score,scoreReasons:reasons,series,
   seasonNumber:series.season,episodeNumber:series.episode??series.part});}
 scored.sort((a,b)=>b.aiScore-a.aiScore);
 const limit=clampInt(opts.limit,1,100,24),threshold=clampInt(opts.minScore,0,100,30);
 let picked=scored.filter(s=>s.aiScore>=threshold).slice(0,limit);
 if(picked.length<Math.min(4,limit))picked=scored.slice(0,limit); // never empty when results exist
 return orderSeries(picked);
}

/* ---------- auto-refresh planning ---------- */
function refreshPlan(existing=[],candidates=[],opts={}){
 const keepMin=clampInt(opts.keepMinScore,0,100,45),maxReplace=clampInt(opts.maxReplace,1,25,8);
 const scoredExisting=existing.map(s=>{const x=scoreShow(s,opts.topic||{});return{...s,aiScore:s.aiScore??x.score,scoreReasons:x.reasons};});
 const weak=scoredExisting.filter(s=>s.aiScore<keepMin).sort((a,b)=>a.aiScore-b.aiScore).slice(0,maxReplace);
 const existingIds=new Set(existing.map(s=>s.youtubeVideoId||s.videoId).filter(Boolean));
 const fresh=candidates.filter(s=>!existingIds.has(s.videoId||s.youtubeVideoId)).sort((a,b)=>(b.aiScore||0)-(a.aiScore||0));
 const add=fresh.slice(0,Math.max(weak.length,clampInt(opts.addCount,0,25,5)));
 return {remove:weak,add,keepCount:existing.length-weak.length,
  summary:`Remove ${weak.length} low-score/dead show(s), add ${add.length} fresh scored show(s).`};
}
const refreshDue=(rule,now=new Date())=>!!rule&&rule.enabled!==false&&rule.refreshEnabled!==false
 &&(!rule.lastRefreshAt||now-new Date(rule.lastRefreshAt)>=7*86400000);

module.exports={DEFAULT_GEMINI_MODEL,DEFAULT_GROQ_MODEL,aiProviders,aiStatus,callAiBrain,parseJsonText,logoStyle,logoStyles,nameOptions,
 premiumSuggestion,enhancePlan,detectSeries,scoreShow,orderSeries,rankSmart,refreshPlan,refreshDue};
