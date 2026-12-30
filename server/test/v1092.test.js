'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const{spawn}=require('node:child_process');
const root=path.join(__dirname,'..','..');const read=r=>fs.readFileSync(path.join(root,r),'utf8');const v=require('../src/v109');
test('version 11.3.0 SW v26',()=>{for(const r of['package.json','client/package.json','server/package.json'])assert.equal(JSON.parse(read(r)).version,'11.4.6');assert.match(read('client/public/sw.js'),/telnexa-shell-v36/)});
test('stripeStatus: mode/env/webhook, never leaks key',()=>{
 const s=v.stripeStatus({STRIPE_SECRET_KEY:'sk_test_dummyvalue',PUBLIC_API_URL:'https://api.example.com'},'');
 assert.equal(s.mode,'test');assert.equal(s.adsConfigured,true);assert.equal(s.premiumConfigured,false);
 assert.equal(s.env.STRIPE_PRICE_ID.set,false);assert.equal(s.webhookUrls.ads,'https://api.example.com/api/ads/webhook');
 assert.ok(!JSON.stringify(s).includes('dummyvalue'));
 assert.equal(v.stripeStatus({STRIPE_SECRET_KEY:'sk_live_x'}).mode,'live');
 assert.equal(v.stripeStatus({}).configured,false);assert.equal(v.stripeStatus({}).mode,null);
});
test('bypassPatch records 0 paid + bypassed amount',()=>{
 const p=v.bypassPatch({amountGbp:25,amountPence:2500},{id:'a1',email:'boss@x.com'},'House ad');
 assert.equal(p.status,'active');assert.equal(p.paymentStatus,'paid_bypass');assert.equal(p.paidAmountGbp,0);
 assert.equal(p.bypassedAmountGbp,25);assert.equal(p.paymentBypass.byEmail,'boss@x.com');
});
test('client wiring: bypass buttons + stripe card + health row',()=>{
 const s=read('client/src/V109.jsx');assert.match(s,/bypass-payment/);assert.match(s,/Bypass payment & activate/);assert.match(s,/StripeStatusCard/);assert.match(s,/Stripe secret key/); assert.doesNotMatch(s,/STRIPE_SECRET/);
 assert.match(read('client/src/AdminV8.jsx'),/Stripe payments/);
 assert.match(read('server/src/adminV9.js'),/billing\/grant/); // premium grant already exists
});
test('integration: admin bypass, non-admin 403, stripe status, premium grant',async(t)=>{
 const port=6500+Math.floor(Math.random()*300);const base=`http://127.0.0.1:${port}`;
 const child=spawn(process.execPath,[path.join(__dirname,'..','src','index.js')],{env:{...process.env,PORT:String(port),DATABASE_URL:'',ADMIN_EMAILS:'boss1092@example.com',APP_URL:'http://localhost:5173',PUBLIC_API_URL:'https://api.example.com',STRIPE_SECRET_KEY:'sk_test_dummyvalue',STRIPE_PRICE_ID:'',YOUTUBE_API_KEY:''},stdio:['ignore','pipe','pipe']});
 t.after(()=>child.kill('SIGKILL'));
 const deadline=Date.now()+20000;let health;
 while(Date.now()<deadline){try{const r=await fetch(`${base}/api/health`);if(r.ok){health=await r.json();break}}catch{}await new Promise(r=>setTimeout(r,200))}
 assert.equal(health.version,'11.4.6');
 const call=async(method,url,{token,body}={})=>{const r=await fetch(`${base}${url}`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});const text=await r.text();let json=null;try{json=JSON.parse(text)}catch{}return{status:r.status,json,text}};
 const boss=(await call('POST','/api/auth/register',{body:{email:'boss1092@example.com',password:'secret123', agreeTerms: true,name:'Boss'}})).json;
 const user=(await call('POST','/api/auth/register',{body:{email:'adv1092@example.com',password:'secret123', agreeTerms: true,name:'Advertiser'}})).json;
 assert.ok(boss.token&&user.token);
 const applied=await call('POST','/api/ads/apply',{token:user.token,body:{business:'Shop',contactName:'A',contactEmail:'adv1092@example.com',title:'Sale',mediaUrl:'https://x.example/ad.png',impressions:1000,days:7}});
 assert.equal(applied.status,201,applied.text);const ad=applied.json.ad;assert.equal(ad.status,'pending_payment');
 // non-admin cannot bypass (own ad or admin endpoint) or see stripe status
 assert.equal((await call('POST',`/api/ads/${ad.id}/bypass-payment`,{token:user.token,body:{}})).status,403);
 assert.equal((await call('POST',`/api/admin/ads/${ad.id}/bypass-payment`,{token:user.token,body:{}})).status,403);
 assert.equal((await call('GET','/api/admin/stripe-status',{token:user.token})).status,403);
 // admin stripe status: test mode, no key leak
 const st=await call('GET','/api/admin/stripe-status',{token:boss.token});
 assert.equal(st.status,200,st.text);assert.equal(st.json.stripe.mode,'test');assert.equal(st.json.stripe.adsConfigured,true);
 assert.ok(!st.text.includes('dummyvalue'));
 // admin bypass activates
 const by=await call('POST',`/api/admin/ads/${ad.id}/bypass-payment`,{token:boss.token,body:{reason:'House ad'}});
 assert.equal(by.status,200,by.text);assert.equal(by.json.ad.status,'active');assert.equal(by.json.ad.paymentStatus,'paid_bypass');assert.equal(by.json.ad.paidAmountGbp,0);
 // second bypass rejected
 assert.equal((await call('POST',`/api/admin/ads/${ad.id}/bypass-payment`,{token:boss.token,body:{}})).status,400);
 // premium grant still works (super admin)
 const users=(await call('GET','/api/admin/users',{token:boss.token})).json.users||[];
 const target=users.find(u=>u.email==='adv1092@example.com');
 if(target){const g=await call('POST','/api/admin/v9/billing/grant',{token:boss.token,body:{userId:target.id,days:30}});assert.ok([200,202].includes(g.status),g.text)}
});
