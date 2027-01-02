'use strict';
const v109=require('./v109'); const v1146=require('./v1146'); const liveScore=require('./liveScore'); const v9=require('./v9'); const {safeFetch}=require('./security');
function createV109(ctx){const{app,store,io,auth,optionalAuth,wrap,fail,adminV8,requirePermission,logAdmin,sendPushToUsers,appUrl,requireChannelRole,staffUser,hasPermission}=ctx;
 const S=()=>adminV8.settings().v109||{}; const guard=k=>{if(S()[k]===false)throw fail(503,'This feature is turned off by the admin','feature_disabled')};
 const rates=()=>({per1000ImpressionsGbp:S().adPer1000Gbp,perDayGbp:S().adPerDayGbp});
 const stripeKey=()=>process.env.STRIPE_SECRET_KEY||'';
 async function stripe(path,params={},method='POST'){if(!stripeKey())throw fail(503,'Online payment is not set up yet (STRIPE_SECRET_KEY). Your ad is saved as pending payment — no payment was taken and it will not play until paid.','stripe_not_configured');const body=new URLSearchParams();for(const[k,v]of Object.entries(params))if(v!==undefined&&v!==null)body.append(k,String(v));const r=await fetch(`https://api.stripe.com/v1${path}`,{method,headers:{Authorization:`Bearer ${stripeKey()}`,...(method==='POST'?{'Content-Type':'application/x-www-form-urlencoded'}:{})},body:method==='POST'?body:undefined});const d=await r.json().catch(()=>({}));if(!r.ok)throw fail(502,`Stripe error: ${d.error?.message||r.status}. No payment was taken.`,'stripe_error');return d}
 async function activateAd(ad,sessionId){const status=S().adApprovalRequired?'pending_approval':'active';const u=await store.v8Update('ad_campaigns',ad.id,{status,paymentStatus:'paid',stripeSessionId:sessionId||ad.stripeSessionId,paidAt:new Date().toISOString()});io.emit('ads:updated',{});return u}
 /* live score — any sport (v11.4.3; /api/cricket/* kept as alias).
    Manual admin update always free. Optional licensed API polling only
    when CRICKET_API_URL/KEY (or SCORE_API_URL/KEY) is set. */
 const matchView=(x,follows,uid)=>({...x,sport:x.sport||'cricket',icon:liveScore.sportIcon(x.sport),scoreLine:v109.scoreLine(x),mediaSession:v109.mediaSessionForMatch(x),following:follows.some(f=>f.userId===uid&&f.matchId===x.id)});
 async function listMatches(req,res){guard('cricket');let m=await store.v8List('cricket_matches');if(!m.length&&store.mode==='memory'){const d=await store.v8Create('cricket_matches',v109.normalizeMatch({sport:'cricket',teamA:'India',teamB:'England',competition:'T20 Series',format:'T20',status:'live',scoreA:'186/5',scoreB:'142/6',overs:'16.2',summary:'England need 45 off 22',ballByBall:[{over:'16.2',text:'SIX! Huge over long-on'}]}));const f=await store.v8Create('cricket_matches',v109.normalizeMatch({sport:'football',teamA:'Arsenal',teamB:'Chelsea',competition:'Premier League',format:'League',status:'live',scoreA:'2',scoreB:'1',clock:"67'",period:'2nd half',summary:'Arsenal leading'}));m=[d,f]}const follows=req.user?await store.v8List('cricket_follows'):[];const order={live:0,break:1,'half-time':1,'innings-break':1,upcoming:2,completed:3};m=[...m].sort((a,b)=>(order[a.status]??2)-(order[b.status]??2));res.json({matches:m.map(x=>matchView(x,follows,req.user?.id)),sports:liveScore.SPORTS,sportScore:{...liveScore.sportScoreSettings(S()),credit:liveScore.SPORTSCORE_CREDIT,lastSync:sportScoreState.lastSync,lastError:sportScoreState.lastError},apiConfigured:liveScore.apiConfigured(process.env),pollSeconds:Math.round(liveScore.pollIntervalMs(process.env)/1000),manualFree:true})}
 async function createMatch(req,res){guard('cricket');const m=await store.v8Create('cricket_matches',v109.normalizeMatch(req.body||{}));io.emit('live-score:updated',{match:m});io.emit('cricket:updated',{match:m});res.status(201).json({match:matchView(m,[],null)})}
 async function updateMatch(req,res){const cur=await store.v8Get('cricket_matches',req.params.id);if(!cur)throw fail(404,'Match not found');let body={...(req.body||{})};if(body.ball){body.ballByBall=[...(cur.ballByBall||[]),{over:body.ball.over||cur.overs||cur.clock,text:body.ball.text,at:new Date().toISOString()}]}if(body.event){body.ballByBall=[...(cur.ballByBall||[]),{over:body.event.at||body.clock||cur.clock||cur.overs,text:body.event.text,at:new Date().toISOString()}]}const m=await store.v8Update('cricket_matches',cur.id,v109.normalizeMatch(body,cur));io.emit('live-score:updated',{match:m});io.emit('cricket:updated',{match:m});
   if(body.notify||/wicket|100|fifty|six|goal/i.test(body.ball?.text||body.event?.text||'')){const f=(await store.v8List('cricket_follows')).filter(x=>x.matchId===m.id);if(f.length)sendPushToUsers(f.map(x=>x.userId),{title:`${liveScore.sportIcon(m.sport)} ${v109.scoreLine(m)}`,body:m.summary||body.ball?.text||body.event?.text||'Score updated',url:'/'},'announcements')}
   res.json({match:matchView(m,[],null)})}
 async function deleteMatch(req,res){if(!(await store.v8Delete('cricket_matches',req.params.id)))throw fail(404,'Match not found');io.emit('live-score:updated',{});io.emit('cricket:updated',{});res.json({ok:true})}
 async function reactMatch(req,res){const cur=await store.v8Get('cricket_matches',req.params.id);if(!cur)throw fail(404,'Match not found');const e=['🔥','👏','😱','❤️','🏏','⚽','🎾'].includes(req.body?.emoji)?req.body.emoji:'🔥';const reactions={...(cur.reactions||{})};reactions[e]=(reactions[e]||0)+1;const m=await store.v8Update('cricket_matches',cur.id,{reactions});io.emit('live-score:reaction',{matchId:m.id,reactions});io.emit('cricket:reaction',{matchId:m.id,reactions});res.json({reactions})}
 async function followMatch(req,res){const all=await store.v8List('cricket_follows');const ex=all.find(f=>f.userId===req.user.id&&f.matchId===req.params.id);if(ex){await store.v8Delete('cricket_follows',ex.id);return res.json({following:false})}await store.v8Create('cricket_follows',{userId:req.user.id,matchId:req.params.id});res.json({following:true,message:'Following — score updates on lock screen media controls + notifications for big moments.'})}
 /* v11.4.4 SportScore free scores: server-side poll, cached/backoff,
    manual scores win, credit shown in UI. No key needed. */
 const sportScoreState={lastSync:null,lastError:null,failures:0,nextAt:0,inFlight:false};
 async function refreshSportScore(fetchImpl){
   const cfg=liveScore.sportScoreSettings(S());
   if(!cfg.enabled)throw fail(503,'SportScore is turned off in Admin settings — manual score update still works (free).','sportscore_disabled');
   if(!cfg.sports.length)throw fail(503,'No SportScore sports selected in Admin — manual score update still works (free).','sportscore_no_sports');
   if(sportScoreState.inFlight)return{ok:true,skipped:'in-flight',message:'SportScore sync already running.'};
   sportScoreState.inFlight=true;
   try{
     const doFetch=fetchImpl||safeFetch;
     const errors=[];
     const perSport=await Promise.all(cfg.sports.map(async(sport)=>{
       const ctrl=new AbortController();const t=setTimeout(()=>ctrl.abort(),8000);
       try{
         const headers={'Accept':'application/json'};if(process.env.SPORTSCORE_API_KEY)headers['X-Api-Key']=process.env.SPORTSCORE_API_KEY;
         const r=await doFetch(liveScore.sportScoreUrl(sport,10,'telnexa',process.env.SPORTSCORE_BASE_URL),{headers,signal:ctrl.signal});
         if(!r.ok){errors.push(`${sport} HTTP ${r.status}`);return[]}
         const d=await r.json().catch(()=>null);
         return liveScore.parseSportScore(d,sport);
       }catch(e){errors.push(`${sport} ${e.message}`);return[]}finally{clearTimeout(t)}
     }));
     const patches=perSport.flat();
     if(!patches.length&&errors.length){const uniq=[...new Set(errors.map(e=>e.replace(/^\w+ /, '')))];throw fail(502,`SportScore unavailable (${uniq.join('; ')}) — manual scores kept.`)}
     const existing=await store.v8List('cricket_matches');
     const {apply,skippedManual}=liveScore.mergeSportScore(existing,patches);
     let created=0,updated=0;
     for(const patch of apply){
       const cur=existing.find(x=>x.externalId===patch.externalId);
       if(cur){await store.v8Update('cricket_matches',cur.id,v109.normalizeMatch(patch,cur));updated++}
       else{await store.v8Create('cricket_matches',v109.normalizeMatch(patch));created++}
     }
     // Prune stale SportScore fixtures no longer returned (completed only;
     // manual/api matches are never touched).
     const seen=new Set(patches.map(x=>x.externalId));let pruned=0;
     for(const m of existing){if(m.source==='sportscore'&&!seen.has(m.externalId)&&m.status==='completed'){await store.v8Delete('cricket_matches',m.id);pruned++}}
     sportScoreState.lastSync=new Date().toISOString();sportScoreState.lastError=errors.length?[...new Set(errors)].join('; '):null;sportScoreState.failures=0;
     if(apply.length||pruned){io.emit('live-score:updated',{});io.emit('cricket:updated',{})}
     return{ok:true,source:'sportscore',parsed:patches.length,created,updated,pruned,skippedManual,errors,
       message:patches.length?`SportScore synced ${patches.length} match(es) (${created} new, ${updated} updated${skippedManual?`, ${skippedManual} manual kept`:''}).`:'SportScore reached but no matches right now — manual update still works.'};
   }catch(e){
     sportScoreState.failures++;sportScoreState.lastError=e.message;
     sportScoreState.nextAt=Date.now()+liveScore.backoffMs(liveScore.pollIntervalMs(process.env),sportScoreState.failures);
     throw e;
   }finally{sportScoreState.inFlight=false}
 }
 async function refreshFromApi(){const url=liveScore.apiUrl(process.env);if(!url)throw fail(503,'No CRICKET_API_URL configured — use manual score update (free, always works).','cricket_api_not_configured');const ctrl=new AbortController();const t=setTimeout(()=>ctrl.abort(),8000);let r;try{r=await safeFetch(url,{headers:liveScore.apiKey(process.env)?{Authorization:`Bearer ${liveScore.apiKey(process.env)}`,'x-api-key':liveScore.apiKey(process.env)}:{},signal:ctrl.signal})}finally{clearTimeout(t)}if(!r.ok)throw fail(502,`Score API returned ${r.status} — manual scores kept.`);const d=await r.json().catch(()=>null);const parsed=liveScore.parseApiPayload(d);let created=0,updated=0;const existing=await store.v8List('cricket_matches');for(const patch of parsed){const cur=existing.find(x=>(patch.externalId&&x.externalId===patch.externalId)||(x.teamA===patch.teamA&&x.teamB===patch.teamB&&x.source==='api'));if(cur){await store.v8Update('cricket_matches',cur.id,v109.normalizeMatch(patch,cur));updated++}else{await store.v8Create('cricket_matches',v109.normalizeMatch(patch));created++}}if(parsed.length){io.emit('live-score:updated',{});io.emit('cricket:updated',{})}return{ok:true,parsed:parsed.length,created,updated,message:parsed.length?`Score API synced ${parsed.length} match(es).`:'API reached but no recognisable matches — manual update still works.'}}
 for(const base of ['/api/live-score','/api/cricket']){
  app.get(`${base}/matches`,optionalAuth,wrap(listMatches));
  app.post(`${base}/matches`,auth,requirePermission('cricket.manage'),wrap(createMatch));
  app.patch(`${base}/matches/:id`,auth,requirePermission('cricket.manage'),wrap(updateMatch));
  app.delete(`${base}/matches/:id`,auth,requirePermission('cricket.manage'),wrap(deleteMatch));
  app.post(`${base}/matches/:id/react`,auth,wrap(reactMatch));
  app.post(`${base}/matches/:id/follow`,auth,wrap(followMatch));
  app.post(`${base}/refresh`,auth,requirePermission('cricket.manage'),wrap(async(req,res)=>{const src=req.body?.source||req.query.source;res.json(src==='sportscore'||!liveScore.apiConfigured(process.env)?await refreshSportScore():await refreshFromApi())}));
 }
 // Optional licensed-API polling: quota-safe (>=60s), only when configured,
 // failures keep manual scores. unref so tests/process can exit.
 if(process.env.NODE_ENV!=='test'){
   const tick=()=>{
     if(S().cricket===false)return;
     if(liveScore.apiConfigured(process.env))refreshFromApi().catch(e=>console.error('[live-score poll]',e.message));
     const cfg=liveScore.sportScoreSettings(S());
     if(cfg.enabled&&cfg.sports.length&&Date.now()>=sportScoreState.nextAt)
       refreshSportScore().catch(e=>console.error('[sportscore poll]',e.message));
   };
   const iv=setInterval(tick,liveScore.pollIntervalMs(process.env));
   if(iv.unref)iv.unref();
   const first=setTimeout(tick,15000);if(first.unref)first.unref();
 }
 /* takeover */
 app.get('/api/takeovers/active',optionalAuth,wrap(async(req,res)=>{guard('takeover');const all=await store.v8List('takeovers');const mine=all.filter(t=>v109.takeoverActive(t,Date.now(),req.query.channelId||null)&&(!t.ownerId||t.ownerId===req.user?.id||t.scope==='all'));res.json({takeover:mine[0]||null})}));
 app.get('/api/takeovers',auth,wrap(async(req,res)=>{const all=await store.v8List('takeovers');res.json({takeovers:all.filter(t=>t.ownerId===req.user.id||t.scope==='all')})}));
 app.post('/api/takeovers',auth,wrap(async(req,res)=>{guard('takeover');const scope=req.body?.scope==='all'?'all':'mine';if(scope==='all'){/* staff permission check via requirePermission emulation */ if(!(req.dbUser?.role==='super_admin'||req.dbUser?.staffPermissions?.['takeover.manage']))throw fail(403,'All-users takeover needs takeover.manage permission')}const t=await store.v8Create('takeovers',{...v109.normalizeTakeover(req.body||{}),ownerId:req.user.id,scope});io.emit('takeover:updated',{});res.status(201).json({takeover:t})}));
 app.delete('/api/takeovers/:id',auth,wrap(async(req,res)=>{const t=await store.v8Get('takeovers',req.params.id);if(!t||(t.ownerId!==req.user.id&&req.dbUser?.role!=='super_admin'))throw fail(404,'Takeover not found');await store.v8Delete('takeovers',t.id);res.json({ok:true})}));
 /* trailer */
 app.post('/api/channels/:id/trailer',auth,wrap(async(req,res)=>{guard('trailerMaker');await requireChannelRole(req.user.id,req.params.id,'editor');const ch=await store.getChannel(req.params.id);const shows=await store.listShows(req.params.id);const plan=v109.trailerPlan(ch,shows);const saved=await store.v8Create('channel_trailers',{channelId:ch.id,ownerId:req.user.id,plan,settings:req.body||{}});res.status(201).json({trailer:saved,plan,shareText:`▶️ ${ch.name} on Telnexa — ${plan.tagline}`})}));
 /* ads — v10.10 strong: lifecycle/pacing/viewable/fraud/stats */
 const adsx = require('./ads1010');
 const crypto = require('crypto');
 async function adStats(ad) {
   const events = await store.v8List('ad_events');
   return adsx.statsFor(ad, events);
 }
 async function refreshLifecycle(ad) {
   if (!ad || ad.status !== 'active') return ad;
   const done = adsx.completionCheck(ad, await adStats(ad));
   if (!done) return ad;
   const u = await store.v8Update('ad_campaigns', ad.id,
     { status: 'completed', completedAt: new Date().toISOString() });
   notifyOwner(u, '📣 Ad completed', `"${u.title}" finished (${u.impressionsServed || 0} views).`);
   return u;
 }
 function notifyOwner(ad, title, body) {
   io.to(`user:${ad.ownerId}`).emit('notification', { title, body, url: '/advertise' });
   if (ad.ownerId) sendPushToUsers([ad.ownerId], { title, body, url: '/advertise' }, 'announcements');
 }
 async function maybeNotifyLow(ad) {
   const stats = await adStats(ad);
   const patch = {};
   if (ad.impressions && stats.impressions >= ad.impressions * 0.9 && !ad.notifiedLowBudget) {
     patch.notifiedLowBudget = true;
     notifyOwner(ad, '⚠️ Ad budget nearly used',
       `"${ad.title}" has used 90% of its ${ad.impressions} views.`);
   }
   if (ad.endsAt && new Date(ad.endsAt) - Date.now() < 86400000
     && new Date(ad.endsAt) > Date.now() && !ad.notifiedEnding) {
     patch.notifiedEnding = true;
     notifyOwner(ad, '⏰ Ad ending soon', `"${ad.title}" ends within 24 hours.`);
   }
   if (Object.keys(patch).length) await store.v8Update('ad_campaigns', ad.id, patch);
 }
 async function checkMediaLink(url) {
   if (!url || url.startsWith('data:') || adsx.youtubeVideoId(url)) return null;
   try {
     const ctrl = new AbortController();
     const t = setTimeout(() => ctrl.abort(), 4000);
     const r = await safeFetch(url, { method: 'HEAD', signal: ctrl.signal });
     clearTimeout(t);
     if (r.status >= 400) return `Media link returned ${r.status} — check the link works`;
   } catch { return null; } // network hiccup: warn-free, creative check still applies
   return null;
 }
 function normalizeAdStrong(body, base = {}) {
   const ad = v109.normalizeAd(body || {}, base, rates());
   ad.dailyBudgetGbp = Math.max(0, Number(body?.dailyBudgetGbp ?? base.dailyBudgetGbp) || 0);
   ad.dailyCapImpressions = Math.max(0, Math.floor(Number(body?.dailyCapImpressions ?? base.dailyCapImpressions) || 0));
   ad.pacing = ['even', 'asap'].includes(body?.pacing) ? body.pacing : (base.pacing || 'asap');
   ad.dayparts = (Array.isArray(body?.dayparts) ? body.dayparts : base.dayparts || [])
     .filter((d) => adsx.DAYPARTS[d]);
   ad.frequencyCapPerHour = Math.max(1, Math.min(20,
     Number(body?.frequencyCapPerHour ?? base.frequencyCapPerHour) || (S().adFrequencyCapPerHour ?? 3)));
   ad.creativeMeta = body?.creativeMeta || base.creativeMeta || {};
   /* v11.4.9: classify from the URL itself — a YouTube link always
      becomes a youtube creative even if the form said image/video. */
   const cls = adsx.classifyAdMedia(ad.mediaUrl, ad.mediaType);
   ad.mediaType = cls.mediaType; ad.youtubeVideoId = cls.youtubeVideoId;
   if (ad.mediaType !== 'image') { ad.audioUrl = ''; ad.audioName = ''; }
   ad.creativeB = body?.creativeB?.mediaUrl ? {
     mediaUrl: String(body.creativeB.mediaUrl).slice(0, 3000000),
     ...adsx.classifyAdMedia(body.creativeB.mediaUrl, body.creativeB.mediaType),
     audioUrl: String(body.creativeB.audioUrl || '').slice(0, 3000000),
     title: String(body.creativeB.title || '').slice(0, 120),
     ctaUrl: String(body.creativeB.ctaUrl || '').slice(0, 2048),
   } : (base.creativeB || null);
   ad.priority = Math.max(0, Math.min(100, Number(body?.priority ?? base.priority) || 0));
   return ad;
 }
 app.get('/api/ads/rates', wrap(async (req, res) => {
   res.json({ rates: rates(), skipAfterSec: S().adSkipAfterSec ?? 5,
     premiumAdFree: S().premiumAdFree !== false,
     approvalRequired: !!S().adApprovalRequired, stripeConfigured: !!stripeKey(),
     lifecycle: Object.keys(adsx.LIFECYCLE) });
 }));
 app.post('/api/ads/quote', wrap(async (req, res) => {
   // Attack 10: negative/fractional quantity rejected, never clamped to a deal.
   if (req.body?.impressions !== undefined) v1146.positiveInt(req.body.impressions, { min: 0, max: 10000000, label: 'Impressions' });
   if (req.body?.days !== undefined) v1146.positiveInt(req.body.days, { min: 1, max: 90, label: 'Days' });
   res.json({ quote: v109.adPrice(req.body || {}, rates()),
     dailyCap: adsx.dailyCap(normalizeAdStrong(req.body || {}), rates()) });
 }));
 app.post('/api/ads/apply', auth, wrap(async (req, res) => {
   guard('ads');
   await v1146.verifyTurnstile(req.body?.turnstileToken, {});
   if (req.body?.impressions !== undefined) v1146.positiveInt(req.body.impressions, { min: 0, max: 10000000, label: 'Impressions' });
   if (req.body?.days !== undefined) v1146.positiveInt(req.body.days, { min: 1, max: 90, label: 'Days' });
   if (req.body?.amountGbp !== undefined || req.body?.amountPence !== undefined || req.body?.price !== undefined) {
     // Attack 07: price is computed server-side from rates; client amounts ignored.
     delete req.body.amountGbp; delete req.body.amountPence; delete req.body.price;
   }
   const ad = normalizeAdStrong(req.body || {});
   if (!ad.business || !ad.title || !ad.mediaUrl) {
     throw fail(400, 'Business, ad title and media (upload or link) are required');
   }
   if (ad.ctaUrl && !/^https?:\/\//i.test(ad.ctaUrl) && !ad.ctaUrl.startsWith('/')) {
     throw fail(400, 'CTA link must start with https:// or /');
   }
   const check = adsx.validateCreative(ad);
   if (!check.ok) throw fail(400, check.errors.join('. '), 'creative_invalid');
   const broken = await checkMediaLink(ad.mediaUrl);
   if (broken) throw fail(400, broken, 'creative_broken_link');
   const draft = !!req.body?.draft;
   const saved = await store.v8Create('ad_campaigns', {
     ...ad, ownerId: req.user.id,
     status: draft ? 'draft' : 'pending_payment', paymentStatus: 'unpaid',
     creativeWarnings: check.warnings,
   });
   res.status(201).json({ ad: saved, warnings: check.warnings,
     message: draft ? 'Draft saved — submit when ready.'
       : 'Ad saved. Pay to activate — after verified payment it is added automatically'
         + (S().adApprovalRequired ? ' after admin approval.' : '.') });
 }));
 app.patch('/api/ads/:id', auth, wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   if (!ad || ad.ownerId !== req.user.id) throw fail(404, 'Ad not found');
   if (!['draft', 'pending_payment', 'rejected'].includes(ad.status)) {
     throw fail(400, `A ${ad.status} campaign cannot be edited — pause it or create a new one`);
   }
   const next = normalizeAdStrong({ ...ad, ...(req.body || {}) }, ad);
   const check = adsx.validateCreative(next);
   if (!check.ok) throw fail(400, check.errors.join('. '), 'creative_invalid');
   const u = await store.v8Update('ad_campaigns', ad.id,
     { ...next, status: ad.status === 'rejected' ? 'draft' : ad.status, creativeWarnings: check.warnings });
   res.json({ ad: u, warnings: check.warnings });
 }));
 app.post('/api/ads/:id/submit', auth, wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   if (!ad || ad.ownerId !== req.user.id) throw fail(404, 'Ad not found');
   if (!adsx.canTransition(ad.status, 'pending_payment')) {
     throw fail(400, `Cannot submit a ${ad.status} campaign`);
   }
   const u = await store.v8Update('ad_campaigns', ad.id, { status: 'pending_payment' });
   res.json({ ad: u, message: 'Submitted — pay to activate.' });
 }));
 app.post('/api/ads/:id/pause', auth, wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   if (!ad || ad.ownerId !== req.user.id) throw fail(404, 'Ad not found');
   const to = req.body?.paused === false ? 'active' : 'paused';
   if (!adsx.canTransition(ad.status, to)) throw fail(400, `Cannot move ${ad.status} → ${to}`);
   if (to === 'active' && !['paid', 'paid_bypass'].includes(ad.paymentStatus)) {
     throw fail(400, 'Cannot activate unpaid ad');
   }
   const u = await store.v8Update('ad_campaigns', ad.id, { status: to });
   res.json({ ad: u });
 }));
 app.get('/api/ads/mine', auth, wrap(async (req, res) => {
   const all = await store.v8List('ad_campaigns');
   const mine = [];
   for (const a of all.filter((x) => x.ownerId === req.user.id)) {
     const fresh = await refreshLifecycle(a);
     mine.push({ ...fresh, stats: await adStats(fresh) });
   }
   res.json({ ads: mine });
 }));
 app.get('/api/ads/:id/stats', auth, wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   const admin = hasPermission && staffUser && hasPermission(staffUser(req), 'ads.manage');
   if (!ad || (ad.ownerId !== req.user.id && !admin)) throw fail(404, 'Ad not found');
   res.json({ ad, stats: await adStats(ad) });
 }));
 app.get('/api/ads/:id/invoice', auth, wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   const admin = hasPermission && staffUser && hasPermission(staffUser(req), 'ads.manage');
   if (!ad || (ad.ownerId !== req.user.id && !admin)) throw fail(404, 'Ad not found');
   res.json({ invoice: adsx.invoiceFor(ad, await adStats(ad)) });
 }));
 app.get('/api/ads/:id/stats.csv', auth, wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   if (!ad || ad.ownerId !== req.user.id) throw fail(404, 'Ad not found');
   res.setHeader('Content-Type', 'text/csv');
   res.setHeader('Content-Disposition', `attachment; filename="telnexa-ad-${ad.id}.csv"`);
   res.send(adsx.csvFor(ad, await adStats(ad)));
 }));
 app.post('/api/ads/:id/checkout', auth, wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   if (!ad || ad.ownerId !== req.user.id) throw fail(404, 'Ad not found');
   if (['paid', 'paid_bypass'].includes(ad.paymentStatus)) throw fail(400, 'Already paid / bypassed');
   if (ad.status === 'draft') throw fail(400, 'Submit the draft first, then pay');
   const session = await stripe('/checkout/sessions', {
     mode: 'payment',
     success_url: `${appUrl()}/advertise?ad=success&session_id={CHECKOUT_SESSION_ID}`,
     cancel_url: `${appUrl()}/advertise?ad=cancelled`,
     'line_items[0][quantity]': 1,
     'line_items[0][price_data][currency]': 'gbp',
     'line_items[0][price_data][unit_amount]': ad.amountPence,
     'line_items[0][price_data][product_data][name]': `Telnexa ad: ${ad.title}`,
     'metadata[adId]': ad.id, 'metadata[userId]': req.user.id,
   });
   await store.v8Update('ad_campaigns', ad.id, { stripeSessionId: session.id });
   res.json({ url: session.url });
 }));
 async function confirmAdSession(sessionId, expectedOwnerId = null) {
   const s = await stripe(`/checkout/sessions/${encodeURIComponent(sessionId)}`, {}, 'GET');
   const adId = s.metadata?.adId;
   if (!adId) throw fail(400, 'Checkout is not linked to an ad');
   const ad = await store.v8Get('ad_campaigns', adId);
   if (!ad) throw fail(404, 'Ad not found');
   if (expectedOwnerId && ad.ownerId !== expectedOwnerId) throw fail(404, 'Ad not found');
   if (!(s.payment_status === 'paid' || s.status === 'complete')) {
     throw fail(402, 'Payment not completed yet — ad not activated');
   }
   // Idempotent: same session confirmed twice (webhook + return URL) = once.
   if (ad.paymentStatus === 'paid'
     && (ad.processedStripeSessions || []).includes(s.id)) return ad;
   if (ad.paymentStatus === 'paid') return ad;
   const u = await activateAd(ad, s.id);
   await store.v8Update('ad_campaigns', ad.id, {
     processedStripeSessions: [...(ad.processedStripeSessions || []), s.id],
     paidAmountGbp: ad.amountGbp, paidAmountPence: ad.amountPence,
   });
   notifyOwner(u, '📣 Your ad is live', `"${u.title}" payment verified — now in rotation.`);
   return store.v8Get('ad_campaigns', ad.id);
 }
 app.post('/api/ads/confirm', auth, wrap(async (req, res) => {
   const ad = await confirmAdSession(req.body?.sessionId, req.user.id);
   res.json({ ad, message: ad.status === 'active'
     ? 'Payment verified — your ad is live in rotation 🎉'
     : 'Payment verified — waiting admin approval.' });
 }));
 app.post('/api/ads/webhook', wrap(async (req, res) => {
   v1146.verifyStripeSignature(req.rawBody, req.headers['stripe-signature'],
     process.env.STRIPE_WEBHOOK_SECRET);
   const type = req.body?.type; const id = req.body?.data?.object?.id;
   const eventId = req.body?.id;
   // Webhook event dedupe: Stripe retries must not double-activate.
   if (eventId) {
     const seen = await store.v8List('ad_events');
     if (seen.some((e) => e.type === 'webhook' && e.webhookEventId === eventId)) {
       return res.json({ received: true, duplicate: true });
     }
     await store.v8Create('ad_events',
       { adId: 'webhook', type: 'webhook', webhookEventId: eventId, counted: false, at: new Date().toISOString() });
   }
   if (type === 'checkout.session.completed' && id && stripeKey()) {
     await confirmAdSession(id).catch((e) => console.error('[ad webhook]', e.message));
   }
   res.json({ received: true });
 }));
 app.get('/api/ads/serve', optionalAuth, wrap(async (req, res) => {
   guard('ads');
   const premium = req.dbUser ? v9.isPremium(req.dbUser) : false;
   const adFree = req.dbUser ? v9.isAdFree(req.dbUser) : false;
   if (adFree) return res.json({ ad: null, house: false, premium, adFree: true,
     adFreeUntil: v9.adFreeStatus(req.dbUser).until, variant: 'A', serveToken: null,
     skipAfterSec: S().adSkipAfterSec ?? 5 });
   const events = await store.v8List('ad_events');
   const recent = req.user ? events
     .filter((e) => e.userId === req.user.id && e.type === 'impression' && e.counted !== false)
     .map((e) => ({ adId: e.adId, at: new Date(e.createdAt || e.at).getTime() })) : [];
   const today = new Date().toISOString().slice(0, 10);
   const ctx = { premium, premiumAdFree: S().premiumAdFree !== false,
     channelId: req.query.channelId || null, category: req.query.category || null,
     placement: req.query.placement || 'preroll',
     frequencyCapPerHour: S().adFrequencyCapPerHour ?? 3, recent };
   const hour = adsx.londonHour();
   const candidates = [];
   for (const a of await store.v8List('ad_campaigns')) {
     const fresh = await refreshLifecycle(a);
     const perAdCtx = { ...ctx, frequencyCapPerHour: fresh.frequencyCapPerHour || ctx.frequencyCapPerHour };
     Object.assign(fresh, adsx.classifyAdMedia(fresh.mediaUrl, fresh.mediaType));
     if (!v109.adEligible(fresh, perAdCtx)) continue;
     if (!adsx.daypartOk(fresh.dayparts, hour)) continue;
     const todayImpressions = events.filter((e) => e.adId === fresh.id
       && e.type === 'impression' && e.counted !== false
       && String(e.at || e.createdAt || '').slice(0, 10) === today).length;
     if (!adsx.pacingOk(fresh, todayImpressions, new Date(), rates()).ok) continue;
     candidates.push(fresh);
   }
   candidates.sort((a, b) => (b.priority || 0) - (a.priority || 0)
     || (a.impressionsServed || 0) - (b.impressionsServed || 0));
   let ad = candidates[0] || null; let house = false;
   if (!ad) {
     const offers = (await store.v8List('banners'))
       .filter((b) => ['ad', 'offer', 'announcement'].includes(b.kind) && b.enabled !== false)
       .sort((a, b) => (b.priority || 0) - (a.priority || 0));
     const o = offers[0];
     if (o && !premium) {
       ad = { id: `house:${o.id}`, title: o.title, mediaUrl: o.mediaUrl || '',
         ...adsx.classifyAdMedia(o.mediaUrl || '', o.mediaType),
         audioUrl: o.audioUrl || '', business: o.business || 'Telnexa',
         ctaUrl: o.ctaUrl || '/profile',
         ctaText: o.ctaText || 'Open', format: 'skippable', house: true };
       house = true;
     }
   }
   let variant = 'A'; let serveToken = null;
   if (ad && !house) {
     const stats = adsx.statsFor(ad, events);
     if (ad.creativeB?.mediaUrl) {
       variant = stats.ab.winner
         || (stats.ab.a.impressions <= stats.ab.b.impressions ? 'A' : 'B');
     }
     serveToken = crypto.randomBytes(12).toString('hex');
     await store.v8Create('ad_events', { adId: ad.id, type: 'serve', variant,
       serveToken, userId: req.user?.id || null, counted: false, at: new Date().toISOString() });
     if (variant === 'B') {
       ad = { ...ad, mediaUrl: ad.creativeB.mediaUrl, mediaType: ad.creativeB.mediaType,
         youtubeVideoId: ad.creativeB.youtubeVideoId || '', audioUrl: ad.creativeB.audioUrl || '',
         title: ad.creativeB.title || ad.title, ctaUrl: ad.creativeB.ctaUrl || ad.ctaUrl };
     }
   }
   res.json({ ad, house, premium, adFree, variant, serveToken, skipAfterSec: S().adSkipAfterSec ?? 5 });
 }));
 app.post('/api/ads/:id/event', optionalAuth, wrap(async (req, res) => {
   const type = ['impression', 'click', 'skip', 'complete'].includes(req.body?.type)
     ? req.body.type : 'impression';
   const adId = req.params.id;
   const events = await store.v8List('ad_events');
   // Rate limit: max 60 events/min per identity.
   const who = req.user?.id || req.body?.deviceId || req.ip || 'anon';
   const recentCount = events.filter((e) => (e.userId === who || e.deviceId === who)
     && Date.now() - new Date(e.at || e.createdAt).getTime() < 60000).length;
   if (recentCount >= 60) throw fail(429, 'Too many ad events — slow down');
   let counted = true; let reason = null;
   if (type === 'impression' && !adsx.viewable(req.body || {})) {
     counted = false; reason = 'not_viewable';
   }
   // Serve-token check for paid ads: impression must match a real serve.
   let variant = req.body?.variant === 'B' ? 'B' : 'A';
   if (req.body?.serveToken) {
     const serve = events.find((e) => e.type === 'serve' && e.serveToken === req.body.serveToken);
     if (!serve || serve.adId !== adId) { counted = false; reason = 'bad_serve_token'; }
     else variant = serve.variant || variant;
   }
   const key = adsx.dedupeKey({ adId, type, userId: req.user?.id,
     deviceId: req.body?.deviceId, ip: req.ip });
   if (counted && adsx.isDuplicate(events, key)) { counted = false; reason = 'duplicate'; }
   await store.v8Create('ad_events', { adId, userId: req.user?.id || null,
     deviceId: req.body?.deviceId || null, type, variant, counted, reason,
     dedupeKey: key, watchSec: Number(req.body?.watchSec) || 0,
     at: new Date().toISOString() });
   if (counted && !String(adId).startsWith('house:')) {
     const ad = await store.v8Get('ad_campaigns', adId);
     if (ad) {
       await store.v8Update('ad_campaigns', ad.id, {
         impressionsServed: (ad.impressionsServed || 0) + (type === 'impression' ? 1 : 0),
         clicks: (ad.clicks || 0) + (type === 'click' ? 1 : 0),
         skips: (ad.skips || 0) + (type === 'skip' ? 1 : 0),
         completes: (ad.completes || 0) + (type === 'complete' ? 1 : 0),
       });
       if (type === 'impression') await maybeNotifyLow(ad).catch(() => {});
     }
   }
   res.json({ ok: true, counted, reason });
 }));
 const canBypass = (req) => !!(hasPermission && staffUser && hasPermission(staffUser(req), 'ads.manage'));
 async function bypassAd(req, ad) {
   if (!ad) throw fail(404, 'Ad not found');
   if (ad.paymentStatus === 'paid' || ad.paymentStatus === 'paid_bypass') throw fail(400, 'Ad already paid / bypassed');
   if (ad.status === 'rejected') throw fail(400, 'Rejected ad cannot be activated — un-reject first');
   if (ad.status === 'draft') throw fail(400, 'Draft ad must be submitted before bypass activation');
   const u = await store.v8Update('ad_campaigns', ad.id,
     v109.bypassPatch(ad, req.dbUser || req.user, req.body?.reason));
   await logAdmin(req, 'ads.bypass_payment', 'ad', ad.id,
     { title: ad.title, business: ad.business, bypassedAmountGbp: ad.amountGbp, ownerId: ad.ownerId }).catch(() => {});
   io.emit('ads:updated', {});
   notifyOwner(u, '📣 Your ad is live', `"${u.title}" was activated by admin (payment bypassed).`);
   return u;
 }
 app.post('/api/admin/ads/:id/bypass-payment', auth, requirePermission('ads.manage'), wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   const u = await bypassAd(req, ad);
   res.json({ ad: u, message: 'Payment bypassed — ad is live in rotation 🎉' });
 }));
 app.post('/api/ads/:id/bypass-payment', auth, wrap(async (req, res) => {
   if (!canBypass(req)) throw fail(403, 'Only an admin with Ad campaigns permission can bypass payment', 'permission_denied');
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   if (!ad || ad.ownerId !== req.user.id) throw fail(404, 'Ad not found');
   const u = await bypassAd(req, ad);
   res.json({ ad: u, message: 'Payment bypassed — your ad is live 🎉' });
 }));
 app.get('/api/admin/stripe-status', auth, wrap(async (req, res) => {
   const ok = hasPermission && staffUser && ['ads.manage', 'billing.view', 'billing.manage', 'health.view']
     .some((k) => hasPermission(staffUser(req), k));
   if (!ok) throw fail(403, 'You do not have permission: ads.manage', 'permission_denied');
   res.json({ stripe: v109.stripeStatus(process.env, process.env.PUBLIC_API_URL || '') });
 }));
 app.get('/api/admin/ads', auth, requirePermission('ads.manage'), wrap(async (req, res) => {
   const all = await store.v8List('ad_campaigns');
   const ads = [];
   for (const a of all) {
     const fresh = await refreshLifecycle(a);
     ads.push({ ...fresh, stats: await adStats(fresh) });
   }
   const queue = ads.filter((a) => ['pending_approval', 'pending_payment'].includes(a.status));
   res.json({ ads, moderationQueue: queue });
 }));
 app.patch('/api/admin/ads/:id', auth, requirePermission('ads.manage'), wrap(async (req, res) => {
   const ad = await store.v8Get('ad_campaigns', req.params.id);
   if (!ad) throw fail(404, 'Ad not found');
   const status = ['active', 'paused', 'rejected', 'pending_approval', 'refund_flagged', 'completed']
     .includes(req.body?.status) ? req.body.status : ad.status;
   if (status !== ad.status && !adsx.canTransition(ad.status, status)
     && !(ad.status === 'pending_payment' && status === 'rejected')) {
     throw fail(400, `Cannot move campaign ${ad.status} → ${status}`);
   }
   if (status === 'active' && !['paid', 'paid_bypass'].includes(ad.paymentStatus)) {
     throw fail(400, 'Cannot activate unpaid ad');
   }
   const patch = { status, adminNote: String(req.body?.adminNote || ad.adminNote || '').slice(0, 300) };
   // v11.4.9 advanced Admin Ads edit (admin action only, no auto-approve)
   const b = req.body || {};
   if (b.startsAt) patch.startsAt = String(b.startsAt).slice(0, 30);
   if (b.endsAt) patch.endsAt = String(b.endsAt).slice(0, 30);
   if (b.audience) patch.audience = ['all','free','premium'].includes(b.audience) ? b.audience : ad.audience;
   if (b.format) patch.format = ['skippable','bumper','non_skippable'].includes(b.format) ? b.format : ad.format;
   if (b.placement) patch.placement = ['pre','mid','both'].includes(b.placement) ? b.placement : ad.placement;
   if (b.impressions != null) patch.impressions = Math.max(0, Math.min(100000000, Math.floor(Number(b.impressions) || 0)));
   if (b.dailyCapImpressions != null) patch.dailyCapImpressions = Math.max(0, Math.floor(Number(b.dailyCapImpressions) || 0)) || null;
   if (b.targetCategories != null) patch.targetCategories = String(b.targetCategories).slice(0, 300);
   if (b.ctaText != null) patch.ctaText = String(b.ctaText).slice(0, 60);
   if (b.ctaUrl != null && /^https:\/\//.test(String(b.ctaUrl))) patch.ctaUrl = String(b.ctaUrl).slice(0, 500);
   if (status === 'rejected') {
     patch.rejectionReason = String(req.body?.reason || req.body?.adminNote || 'Not approved').slice(0, 300);
     patch.rejectedAt = new Date().toISOString();
   }
   if (status === 'refund_flagged') {
     patch.creditNote = {
       amountGbp: Math.max(0, Number(req.body?.creditAmountGbp) || Number(ad.amountGbp) || 0),
       reason: String(req.body?.reason || 'Refund / credit flagged by admin').slice(0, 300),
       at: new Date().toISOString(), by: req.user.id,
     };
   }
   const u = await store.v8Update('ad_campaigns', ad.id, patch);
   await logAdmin(req, 'ads.' + status, 'ad', ad.id, { title: ad.title, reason: patch.rejectionReason || patch.creditNote?.reason }).catch(() => {});
   notifyOwner(u, `📣 Ad ${status.replace('_', ' ')}`,
     `"${u.title}" is now ${status}.${patch.rejectionReason ? ` Reason: ${patch.rejectionReason}` : ''}`);
   io.emit('ads:updated', {});
   res.json({ ad: u });
 }));
 return{confirmAdSession,refreshSportScore,refreshFromApi,sportScoreState};
}
module.exports={createV109};
