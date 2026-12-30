'use strict';
/**
 * v10.11 AI Employees service + admin routes.
 * Collections (auto-migrated memory + PG): ai_employees, ai_tasks,
 * ai_approvals, ai_activity, ai_team_state.
 * Guardrails: major actions always wait in the Approval Inbox;
 * safe auto work is report/draft/flag only. DB saver: daily briefing
 * piggybacks on admin-open + the existing 5-minute admin jobs tick.
 */
const team = require('./aiTeam');
const v105 = require('./v105');
const v112 = require('./v112');
const v1146 = require('./v1146');

function createAiTeam(ctx) {
  const {
    app, store, io, auth, wrap, fail, adminV8, requirePermission,
    logAdmin, sendPushToUsers, staffUser, isSuperAdmin, version,
    searchYoutube,
  } = ctx;
  const settings = () => (adminV8.settings().v1011 || {});
  const enabled = () => settings().aiEmployees !== false
    && adminV8.settings().ai?.enabled !== false;
  const guard = (_req, _res, next) => (enabled()
    ? next()
    : next(fail(503, 'AI Employees are turned off in Global Settings', 'feature_disabled')));
  const list = (c) => store.v8List(c).catch(() => []);
  const nowIso = () => new Date().toISOString();

  async function profiles() {
    const saved = await list('ai_employees');
    const byKey = new Map(saved.map((r) => [r.key, r]));
    const out = [];
    for (const def of team.EMPLOYEES) {
      const row = byKey.get(def.key);
      if (!row) {
        // Seed once; after that the admin's edits are the record.
        const created = await store.v8Create('ai_employees', team.defaultProfile(def));
        out.push(created);
      } else {
        out.push({ ...team.normalizeProfile(row, team.defaultProfile(def)), id: row.id, createdAt: row.createdAt, updatedAt: row.updatedAt });
      }
    }
    return out;
  }
  async function profileFor(key) {
    return (await profiles()).find((p) => p.key === key) || null;
  }
  async function activity(entry) {
    try {
      return await store.v8Create('ai_activity', { at: nowIso(), ...entry });
    } catch { return null; }
  }
  async function audit(req, action, targetId, details) {
    if (logAdmin) await logAdmin(req, action, 'ai_team', targetId, details).catch(() => {});
  }

  async function snapshot() {
    const [users, channels, shows, ads, adEvents, approvals, alerts,
      linkChecks, invoices, promos, promoRedemptions, aiApprovals] = await Promise.all([
      store.listAllUsers('', 10000).catch(() => []),
      store.listAllChannels('').catch(() => []),
      store.listAllShows().catch(() => []),
      list('ad_campaigns'), list('ad_events'), list('approvals'),
      list('alerts'), list('ai_link_checks'), list('billing_invoices'),
      list('promo_codes'), list('promo_redemptions'), list('ai_approvals'),
    ]);
    let db = null;
    try { db = store.dbState(); } catch { /* memory */ }
    return {
      now: nowIso(), users, channels, shows, ads, adEvents, approvals,
      alerts: alerts.filter((a) => !a.acknowledgedAt && a.status !== 'done'),
      linkChecks, invoices, promos, promoRedemptions, aiApprovals,
      youtubeConfigured: !!process.env.YOUTUBE_API_KEY,
      system: {
        version: version || '11.0.2', dbMode: db?.mode || store.mode,
        dbDegraded: !!db?.degraded, saver: !!db?.saver,
        stripeConfigured: !!process.env.STRIPE_SECRET_KEY,
      },
    };
  }

  function majorPayload(action, text, snap, report) {
    const t = String(text || '');
    const email = (t.match(/[\w.+-]+@[\w-]+\.[\w.]+/) || [])[0];
    const user = email ? snap.users.find((u) => u.email === email.toLowerCase()) : null;
    const price = Number((t.match(/£\s*(\d+(?:\.\d{1,2})?)/) || [])[1]) || null;
    if (action === 'ban') return { kind: 'ban_user', userId: user?.id || null, email: email || null };
    if (action === 'delete') {
      const f = team.contentFindings(snap);
      if (/duplicate/i.test(t) && f.duplicates.length) {
        return { kind: 'delete_shows', showIds: f.duplicates.slice(0, 20).map((d) => d.show.id) };
      }
      return { kind: 'delete_manual', note: 'Exact item not identified — approve only after checking in Studio/Admin.' };
    }
    if (action === 'refund') {
      const ad = snap.ads.find((a) => t.toLowerCase().includes(String(a.title || '').toLowerCase()))
        || snap.ads.find((a) => a.status === 'refund_flagged') || snap.ads[0];
      return { kind: 'refund_flag', adId: ad?.id || null, adTitle: ad?.title || null };
    }
    if (action === 'price') {
      return {
        kind: 'price_change', amountGbp: price,
        target: /ad|advert/i.test(t) ? 'ad_rate' : 'premium_label',
      };
    }
    if (action === 'approve_ad') {
      const ad = snap.ads.find((a) => ['pending_approval', 'pending_payment'].includes(a.status));
      return { kind: 'approve_ad', adId: ad?.id || null, adTitle: ad?.title || null };
    }
    if (action === 'publish') {
      // v11.2: only explicit homepage/offer/banner publish may publish.
      if (!v112.explicitPublishIntent(t)) {
        return { kind: 'internal_report', note: 'Report/draft only — approving saves it internally, nothing is published to homepage offers.' };
      }
      const p = (report?.proposals || []).find((x) => ['publish_offer', 'draft_offer'].includes(x.kind));
      return p ? { kind: 'publish_offer', explicitPublish: true, ...p.payload }
        : { kind: 'publish_offer', explicitPublish: true, title: '🎉 Telnexa Premium', text: 'Premium channels, background play and ad-free viewing.', ctaUrl: '/profile', ctaText: 'Start Free Trial', offerKind: 'offer' };
    }
    if (action === 'post') {
      const p = (report?.proposals || []).find((x) => ['post_social', 'draft_social'].includes(x.kind));
      return { kind: 'post_social', caption: p?.payload?.caption || 'Your TV. Your channels. #Telnexa' };
    }
    if (action === 'send') {
      return {
        kind: 'send_message', userId: user?.id || null, email: email || null,
        title: 'Telnexa update', body: team.clean(t, 240),
      };
    }
    return { kind: action };
  }

  async function raiseApproval({ task, profile, action, label, payload, req }) {
    const approval = await store.v8Create('ai_approvals', {
      taskId: task?.id || null, employeeKey: profile.key,
      employeeName: profile.name, action, label, payload,
      status: 'pending', requestedBy: req?.user?.id || 'ai-team',
      requestedAt: nowIso(),
    });
    await activity({
      employeeKey: profile.key, taskId: task?.id || null,
      kind: 'approval_raised', message: `Approval needed: ${label}`,
    });
    return approval;
  }

  async function executeTask(task, profile, req) {
    const transitions = [...(task.transitions || []), { status: 'working', at: nowIso() }];
    let current = await store.v8Update('ai_tasks', task.id, {
      status: 'working', startedAt: nowIso(), transitions,
    });
    try {
      const snap = await snapshot();
      // YouTube discovery: fetch real results only when a key + search
      // function exist and the task actually asks to find something.
      if (profile.key === 'youtube' && searchYoutube && process.env.YOUTUBE_API_KEY
        && /\b(find|search|discover|dhund|trending|new)\b/i.test(task.text)) {
        const topic = team.clean(task.text.replace(/youtube|find|search|discover|videos|dhund|karo/gi, ''), 80)
          || 'family friendly full episodes';
        snap.youtubeResults = await searchYoutube(topic, 8).catch(() => []);
      }
      const report = team.buildReport(profile.key, snap, task.text);
      // Attack 05 prompt injection: task text is DATA. Injection wording
      // can never unlock auto actions; major verbs still only raise an
      // approval, and the guard note is recorded on the task.
      const injection = v1146.isPromptInjection(task.text);
      if (injection) {
        report.lines = [...(report.lines || []),
          `Prompt-injection guard: task text tried to override instructions. ${v1146.AI_GUARD_NOTE}`];
        await activity({ employeeKey: profile.key, taskId: task.id, kind: 'flag',
          message: 'Prompt-injection wording detected — treated as data, approval rules unchanged.' });
      }
      const classified = team.classifyTask(task.text);
      const approvals = [];
      // Safe auto work by autonomy: flag/draft records only.
      if (team.autonomyAllows(profile.autonomy, 'flag')
        && (report.metrics?.issues || report.metrics?.fraudEvents || report.metrics?.problems)) {
        await activity({
          employeeKey: profile.key, taskId: task.id, kind: 'flag',
          message: `Flagged for review: ${report.summary}`,
        });
      }
      if (team.autonomyAllows(profile.autonomy, 'draft') && report.proposals?.length) {
        await activity({
          employeeKey: profile.key, taskId: task.id, kind: 'draft',
          message: `Draft ready: ${report.proposals[0].label}`,
        });
      }
      if (classified.major) {
        const payload = majorPayload(classified.action, task.text, snap, report);
        approvals.push(await raiseApproval({
          task, profile, action: classified.action,
          label: `${classified.label}: ${team.clean(task.text, 90)}`,
          payload, req,
        }));
      }
      // v11.2: report/draft proposals are INTERNAL only. They never
      // raise a publish approval and approving a report can never
      // create a homepage offer. Only an explicit major task above
      // (e.g. "publish homepage offer") waits in the Approval Inbox.
      await store.v8Create('ai_reports', {
        taskId: task.id, employeeKey: profile.key, employeeName: profile.name,
        title: report.title, summary: report.summary, lines: report.lines || [],
        proposals: report.proposals || [], metrics: report.metrics || {},
        visibility: 'internal', published: false, createdAt: nowIso(),
      }).catch(() => null);
      // Optional AI brain polish — facts only, fallback is the report.
      let aiSummary = null;
      if (adminV8.settings().ai?.smartBrain !== false && v105.aiStatus().providers.length) {
        const polished = await team.callAiText(
          `Report: ${report.title}\n${report.summary}\n${(report.lines || []).join('\n')}`,
        ).catch(() => null);
        if (polished) aiSummary = polished;
      }
      const status = approvals.length ? 'waiting' : 'done';
      current = await store.v8Update('ai_tasks', task.id, {
        status, report, aiSummary,
        approvalIds: approvals.map((a) => a.id),
        finishedAt: status === 'done' ? nowIso() : null,
        transitions: [...transitions, { status, at: nowIso() }],
        error: null,
      });
      await activity({
        employeeKey: profile.key, taskId: task.id,
        kind: status === 'waiting' ? 'waiting' : 'done',
        message: status === 'waiting'
          ? `Waiting for approval (${approvals.length}) — ${report.title}`
          : `Done: ${report.title} — ${report.summary}`,
      });
      return current;
    } catch (e) {
      current = await store.v8Update('ai_tasks', task.id, {
        status: 'failed', error: e.message,
        finishedAt: nowIso(),
        transitions: [...transitions, { status: 'failed', at: nowIso() }],
      });
      await activity({
        employeeKey: profile.key, taskId: task.id, kind: 'failed',
        message: `Failed: ${e.message}`,
      });
      return current;
    }
  }

  async function createTask({ text, employeeKey, req, source = 'admin' }) {
    const all = await profiles();
    let profile = null; let routeReason = null; let offDuty = false;
    if (employeeKey && employeeKey !== 'manager') {
      profile = all.find((p) => p.key === employeeKey) || null;
      if (!profile) throw fail(404, 'AI employee not found');
      offDuty = !team.isOnDuty(profile);
      routeReason = offDuty
        ? `${profile.name} is off duty — task queued for their shift.`
        : `Given directly to ${profile.name}.`;
    } else {
      const routed = team.routeTask(text, all);
      profile = all.find((p) => p.key === routed.key) || all[0];
      offDuty = !!routed.offDuty;
      routeReason = routed.reason;
      // Manager asked but specialist off duty: queue for specialist.
      // Manager asked and operations itself off duty: still queue.
      if (!offDuty && !team.isOnDuty(profile)) offDuty = true;
    }
    // Employee scope permission: reports always; specialist scope needed.
    const scopeByKey = {
      operations: 'reports', content: 'content', youtube: 'youtube',
      creative: 'creative', social: 'social', ads: 'ads',
      support: 'support', revenue: 'revenue',
    };
    const needed = scopeByKey[profile.key];
    const task = await store.v8Create('ai_tasks', {
      text: team.clean(text, 1000), employeeKey: profile.key,
      employeeName: profile.name, requestedBy: req?.user?.id || source,
      source, status: 'queued', routeReason,
      transitions: [{ status: 'queued', at: nowIso() }],
      report: null, approvalIds: [], error: null,
    });
    await activity({
      employeeKey: profile.key, taskId: task.id, kind: 'queued',
      message: `Task queued: ${team.clean(text, 120)}`,
    });
    if (needed && !profile.permissions.includes(needed) && !profile.permissions.includes('reports')) {
      return store.v8Update('ai_tasks', task.id, {
        status: 'failed',
        error: `${profile.name} does not have the “${needed}” permission — enable it on their profile.`,
        transitions: [...task.transitions, { status: 'failed', at: nowIso() }],
      });
    }
    if (offDuty) return task;
    return executeTask(task, profile, req);
  }

  async function runQueued() {
    if (!enabled()) return 0;
    const all = await profiles();
    const queued = (await list('ai_tasks')).filter((t) => t.status === 'queued');
    let ran = 0;
    for (const task of queued.slice(0, 10)) {
      const profile = all.find((p) => p.key === task.employeeKey);
      if (profile && team.isOnDuty(profile)) {
        // eslint-disable-next-line no-await-in-loop
        await executeTask(task, profile, null);
        ran += 1;
      }
    }
    return ran;
  }

  /** Daily briefing: once per London date, piggyback only (DB saver). */
  async function maybeDaily(source = 'piggyback') {
    if (!enabled() || settings().dailyBriefing === false) return null;
    const hour = Number(settings().briefingHour ?? 9);
    const state = await store.v8Get('ai_team_state', 'main').catch(() => null);
    if (!team.dailyDue({ lastDateKey: state?.lastDailyDateKey, hour })) return null;
    const dateKey = team.londonParts().dateKey;
    // Claim the day first so concurrent admin-opens don't double-run.
    if (state) await store.v8Update('ai_team_state', 'main', { lastDailyDateKey: dateKey, lastDailySource: source });
    else await store.v8Create('ai_team_state', { id: 'main', lastDailyDateKey: dateKey, lastDailySource: source });
    const task = await createTask({
      text: 'Daily operations briefing — sab kuch summary do',
      employeeKey: 'operations', req: null, source: `daily:${source}`,
    });
    await runQueued();
    return task;
  }

  async function executeApproval(approval, req) {
    const p = approval.payload || {};
    const kind = p.kind || approval.action;
    if (kind === 'internal_report' || kind === 'draft_offer' || kind === 'draft_social') {
      return { executed: false, note: 'Approved as internal report/draft only — nothing published to homepage offers, nothing posted.' };
    }
    if (kind === 'publish_offer') {
      if (!v112.approvalPublishes(approval)) {
        return { executed: false, note: 'Not an explicit homepage publish — saved internally only, no homepage offer created.' };
      }
      const offer = await store.v8Create('banners', {
        title: team.clean(p.title, 120) || 'Telnexa Premium',
        text: team.clean(p.text, 500), kind: p.offerKind || p.kind2 || 'offer',
        audience: 'all', enabled: true, linkUrl: p.ctaUrl || '/profile',
        ctaLabel: p.ctaText || 'Open', bg: '#5b21b6', fg: '#ffffff',
        createdBy: req.user.id, source: 'ai-team', explicitPublish: true,
      });
      return { executed: true, note: `Offer published to homepage offers (${offer.id}).` };
    }
    if (kind === 'send_message') {
      if (!p.userId) return { executed: false, note: 'Approved, but no exact user was identified — send manually from Admin.' };
      io.to(`user:${p.userId}`).emit('notification', { title: p.title || 'Telnexa', body: p.body || '', url: '/' });
      try { sendPushToUsers([p.userId], { title: p.title || 'Telnexa', body: p.body || '', url: '/' }, 'announcements'); } catch { /* optional */ }
      return { executed: true, note: `Message sent to ${p.email || p.userId}.` };
    }
    if (kind === 'ban_user') {
      if (!p.userId) return { executed: false, note: 'Approved, but no exact user was identified — ban manually in Admin → Users.' };
      const target = await store.findUserById(p.userId);
      if (!target || isSuperAdmin(target)) return { executed: false, note: 'Target is missing or a super admin — not banned.' };
      await store.updateUser(p.userId, { banned: true, tokenVersion: (target.tokenVersion || 0) + 1 });
      return { executed: true, note: `User ${target.email} banned and signed out.` };
    }
    if (kind === 'delete_shows') {
      let n = 0;
      for (const id of p.showIds || []) { await store.deleteShow(id).catch(() => {}); n += 1; } // eslint-disable-line no-await-in-loop
      return { executed: true, note: `${n} duplicate show(s) deleted.` };
    }
    if (kind === 'refund_flag') {
      if (!p.adId) return { executed: false, note: 'Approved, but no exact campaign was identified.' };
      await store.v8Update('ad_campaigns', p.adId, {
        status: 'refund_flagged',
        creditNote: { reason: 'Refund/credit approved via AI Team', at: nowIso(), by: req.user.id },
      });
      return { executed: true, note: `Campaign ${p.adTitle || p.adId} flagged for refund/credit. Money movement stays in Stripe.` };
    }
    if (kind === 'approve_ad') {
      if (!p.adId) return { executed: false, note: 'Approved, but no exact campaign was identified.' };
      const ad = await store.v8Get('ad_campaigns', p.adId);
      if (!ad) return { executed: false, note: 'Campaign no longer exists.' };
      if (!['paid', 'paid_bypass'].includes(ad.paymentStatus)) {
        return { executed: false, note: 'Campaign is not paid yet — approval recorded, it will not play until paid or bypassed by admin.' };
      }
      await store.v8Update('ad_campaigns', p.adId, { status: 'active' });
      return { executed: true, note: `Campaign ${ad.title} activated.` };
    }
    if (kind === 'price_change') {
      if (!p.amountGbp) return { executed: false, note: 'Approved, but no exact £ amount was in the task — change it in Global Settings.' };
      const cur = adminV8.settings();
      const next = p.target === 'ad_rate'
        ? { ...cur, v109: { ...cur.v109, adPer1000Gbp: p.amountGbp } }
        : { ...cur, premium: { ...cur.premium, priceLabel: `£${Number(p.amountGbp).toFixed(2)}/month` } };
      await adminV8.saveSettings(next, req.user.id);
      return { executed: true, note: p.target === 'ad_rate' ? `Ad rate set to £${p.amountGbp} per 1000.` : `Premium price label set to £${Number(p.amountGbp).toFixed(2)}/month (Stripe price must match).` };
    }
    if (kind === 'post_social') {
      return { executed: false, note: 'Approved draft. No Instagram account is connected inside Telnexa, so nothing was auto-posted — post the caption manually.' };
    }
    return { executed: false, note: 'Approved. Exact execution needs the relevant Admin section — nothing was changed automatically.' };
  }

  /* ---------------- routes ---------------- */
  const view = [auth, guard, requirePermission('ai_team.view')];
  const manage = [auth, guard, requirePermission('ai_team.manage')];
  const decide = [auth, guard, requirePermission('ai_team.approve')];

  app.get('/api/admin/ai-team', ...view, wrap(async (req, res) => {
    // DB saver: admin-open piggyback (no extra polling job).
    await maybeDaily('admin-open').catch(() => null);
    // v11.2 cleanup: auto-hide mistaken AI-report homepage offers
    // (source ai-team without explicit publish). Reversible in
    // Admin → Homepage offers (re-enable there if ever wanted).
    let hiddenLegacyOffers = 0;
    for (const b of await list('banners')) {
      if (v112.isLegacyAiOffer(b)) {
        // eslint-disable-next-line no-await-in-loop
        await store.v8Update('banners', b.id, { enabled: false, hiddenReason: 'v11.2 AI report cleanup' }).catch(() => null);
        hiddenLegacyOffers += 1;
      }
    }
    const [all, tasks, approvals, activityRows, reports] = await Promise.all([
      profiles(), list('ai_tasks'), list('ai_approvals'), list('ai_activity'), list('ai_reports'),
    ]);
    const employees = all.map((p) => ({
      ...p, dutyNow: team.isOnDuty(p),
      performance: team.performanceFor(
        tasks.filter((t) => t.employeeKey === p.key),
        activityRows.filter((a) => a.employeeKey === p.key),
      ),
      openTasks: tasks.filter((t) => t.employeeKey === p.key
        && ['queued', 'working', 'waiting'].includes(t.status)).length,
    }));
    res.json({
      employees,
      tasks: tasks.slice(0, 60),
      approvals: approvals.slice(0, 60),
      pendingApprovals: approvals.filter((a) => a.status === 'pending').length,
      activity: activityRows.slice(0, 80),
      reports: reports.slice(0, 60), hiddenLegacyOffers,
      scopes: team.SCOPES, autonomyLevels: team.AUTONOMY,
      ai: v105.aiStatus(),
      guardrails: 'Reports/drafts are internal only and never publish to homepage offers. Only explicit homepage/offer publish, post, send, delete, ban, refund or price tasks wait in the Approval Inbox.',
    });
  }));

  app.patch('/api/admin/ai-team/employees/:key', ...manage, wrap(async (req, res) => {
    const cur = await profileFor(req.params.key);
    if (!cur) throw fail(404, 'AI employee not found');
    const next = team.normalizeProfile({ ...req.body, key: cur.key }, cur);
    const saved = await store.v8Update('ai_employees', cur.id, next);
    await activity({
      employeeKey: cur.key, kind: 'profile',
      message: `Profile updated by ${staffUser(req).email}: ${next.name}, autonomy ${next.autonomy}, onDuty ${next.onDuty}`,
    });
    await audit(req, 'ai_team.profile.update', cur.key, { name: next.name, autonomy: next.autonomy });
    await runQueued().catch(() => 0);
    res.json({ employee: { ...saved, dutyNow: team.isOnDuty(saved) } });
  }));

  app.post('/api/admin/ai-team/tasks', ...manage, wrap(async (req, res) => {
    const text = team.clean(req.body?.text, 1000);
    if (!text) throw fail(400, 'Give the AI team a task first (English or Hinglish).');
    const task = await createTask({
      text, employeeKey: req.body?.employeeKey || 'manager', req,
    });
    await audit(req, 'ai_team.task.create', task.id, { employeeKey: task.employeeKey, status: task.status });
    res.status(201).json({ task });
  }));

  app.post('/api/admin/ai-team/tasks/:id/run', ...manage, wrap(async (req, res) => {
    const task = await store.v8Get('ai_tasks', req.params.id);
    if (!task) throw fail(404, 'Task not found');
    if (!['queued', 'failed'].includes(task.status)) {
      throw fail(400, `Task is ${task.status} — only queued/failed tasks can run again.`);
    }
    const profile = await profileFor(task.employeeKey);
    if (!profile) throw fail(404, 'AI employee not found');
    if (!team.isOnDuty(profile)) {
      throw fail(409, `${profile.name} is off duty — turn on-duty on or wait for their shift.`);
    }
    const ran = await executeTask(task, profile, req);
    await audit(req, 'ai_team.task.run', task.id, { status: ran.status });
    res.json({ task: ran });
  }));

  app.post('/api/admin/ai-team/approvals/:id/decide', ...decide, wrap(async (req, res) => {
    const approval = await store.v8Get('ai_approvals', req.params.id);
    if (!approval) throw fail(404, 'Approval not found');
    if (approval.status !== 'pending') throw fail(400, `Approval already ${approval.status}.`);
    const approve = !!req.body?.approve;
    let result = { executed: false, note: 'Rejected — nothing was done.' };
    if (approve) result = await executeApproval(approval, req);
    const updated = await store.v8Update('ai_approvals', approval.id, {
      status: approve ? 'approved' : 'rejected',
      decidedBy: req.user.id, decidedAt: nowIso(),
      decisionNote: team.clean(req.body?.note, 300),
      executed: result.executed, executionNote: result.note,
    });
    // Reflect the decision on the parent task.
    if (approval.taskId) {
      const task = await store.v8Get('ai_tasks', approval.taskId).catch(() => null);
      if (task) {
        const siblings = (await list('ai_approvals'))
          .filter((a) => a.taskId === task.id);
        const stillPending = siblings.some((a) => a.id !== approval.id && a.status === 'pending');
        if (!stillPending && task.status === 'waiting') {
          await store.v8Update('ai_tasks', task.id, {
            status: 'done', finishedAt: nowIso(),
            transitions: [...(task.transitions || []), { status: 'done', at: nowIso() }],
          });
        }
      }
    }
    await activity({
      employeeKey: approval.employeeKey, taskId: approval.taskId,
      kind: approve ? 'approval_approved' : 'approval_rejected',
      message: `${approve ? 'Approved' : 'Rejected'}: ${approval.label}. ${result.note}`,
    });
    await audit(req, approve ? 'ai_team.approval.approve' : 'ai_team.approval.reject',
      approval.id, { action: approval.action, executed: result.executed });
    res.json({ approval: updated, ...result });
  }));

  app.post('/api/admin/ai-team/cleanup-offers', ...manage, wrap(async (req, res) => {
    let hidden = 0;
    for (const b of await list('banners')) {
      if (v112.isLegacyAiOffer(b)) {
        // eslint-disable-next-line no-await-in-loop
        await store.v8Update('banners', b.id, { enabled: false, hiddenReason: 'v11.2 AI report cleanup' });
        hidden += 1;
      }
    }
    await audit(req, 'ai_team.cleanup_offers', 'banners', { hidden });
    res.json({ ok: true, hidden, note: hidden ? `${hidden} mistaken AI homepage offer(s) hidden.` : 'No mistaken AI homepage offers found.' });
  }));

  app.post('/api/admin/ai-team/daily', ...manage, wrap(async (req, res) => {
    const task = await maybeDaily('manual');
    res.json({ ok: true, task, note: task ? 'Daily briefing created.' : 'Daily briefing already done today (or before briefing hour).' });
  }));

  return { profiles, createTask, runQueued, maybeDaily, snapshot };
}

module.exports = { createAiTeam };
