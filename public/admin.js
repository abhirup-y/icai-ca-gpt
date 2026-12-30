(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Number(n || 0).toLocaleString('en-IN');
  const when = t => (t ? new Date(t).toLocaleString() : '-');
  const ms = v => (v >= 1000 ? (v / 1000).toFixed(1) + ' s' : Math.round(v) + ' ms');
  const mb = v => (v == null ? '-' : v >= 1024 ? (v / 1024).toFixed(1) + ' GB' : Math.round(v) + ' MB');
  const bytes = v => (v >= 1048576 ? (v / 1048576).toFixed(1) + ' MB' : Math.round(v / 1024) + ' KB');

  let users = [], groupNames = [];

  // Theme is shared with the chat page through localStorage.
  const themeCb = $('theme');
  // Light is the default; the switch turns dark mode on.
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    if (themeCb) themeCb.checked = t === 'dark';
    localStorage.setItem('theme', t);
  }
  applyTheme(localStorage.getItem('theme') === 'dark' ? 'dark' : 'light');
  if (themeCb) themeCb.addEventListener('change', () => applyTheme(themeCb.checked ? 'dark' : 'light'));

  function notify(text, isErr) {
    const m = $('msg');
    m.textContent = text;
    m.className = 'msg ' + (isErr ? 'err' : 'ok');
    m.style.display = text ? 'block' : 'none';
    if (text && !isErr) setTimeout(() => { if (m.textContent === text) m.style.display = 'none'; }, 12000);
  }

  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) return (location.href = '/login');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('Request failed (' + r.status + ')'));
    return d;
  }

  function btn(label, fn, cls) {
    const b = document.createElement('button');
    b.className = 'mini' + (cls ? ' ' + cls : '');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }

  function download(name, text, type = 'text/csv') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const csvCell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const rows2csv = (head, rows) => [head.join(','), ...rows.map(r => r.map(csvCell).join(','))].join('\n');

  // ---- Navigation ----
  const loaders = {};
  function show(name) {
    document.querySelectorAll('nav button').forEach(t => t.classList.toggle('on', t.dataset.tab === name));
    document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === name));
    location.hash = name;
    if (loaders[name]) loaders[name]().catch(e => notify(e.message, true));
  }
  const navEl = document.querySelector('nav');
  const backdrop = $('navBackdrop');
  const setNav = open => {
    navEl.classList.toggle('open', open);
    if (backdrop) backdrop.classList.toggle('on', open);
  };
  document.querySelectorAll('nav button').forEach(t => t.addEventListener('click', () => {
    show(t.dataset.tab);
    setNav(false);
  }));
  const menu = $('menu');
  if (menu) menu.addEventListener('click', () => setNav(!navEl.classList.contains('open')));
  if (backdrop) backdrop.addEventListener('click', () => setNav(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setNav(false); });
  $('refresh').addEventListener('click', () => show(location.hash.slice(1) || 'dashboard'));

  // ---- Dashboard ----
  function kpi(k, v, d) {
    return `<div class="kpi"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="d">${esc(d || '')}</div></div>`;
  }

  function table(el, head, rows) {
    el.innerHTML = `<thead><tr>${head.map((h, i) => `<th${i ? ' class="num"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>`
      + (rows.length ? rows.map(r => '<tr>' + r.map((c, i) => `<td${i ? ' class="num"' : ''}>${esc(c)}</td>`).join('') + '</tr>').join('')
        : `<tr><td colspan="${head.length}" class="empty">No data yet</td></tr>`)
      + '</tbody>';
  }

  loaders.dashboard = async () => {
    const s = await api('GET', '/api/admin/stats');
    const day = s.usage.day, week = s.usage.week;
    const dayTokens = day.prompt_tokens + day.completion_tokens;
    const weekTokens = week.prompt_tokens + week.completion_tokens;
    $('kpis').innerHTML = [
      kpi('Total users', num(s.users.total), `${num(s.users.active)} active · ${num(s.users.disabled)} disabled`),
      kpi('Admins', num(s.users.admins), `${num(s.users.new7d)} new in 7 days`),
      kpi('Active today', num(s.users.activeToday), 'users who sent a message'),
      kpi('Live sessions', num(s.sessions.live), `${num(s.sessions.users)} signed-in users`),
      kpi('Requests (24h)', num(day.requests), `${num(week.requests)} in 7 days`),
      kpi('Tokens (24h)', num(dayTokens), `${num(weekTokens)} in 7 days`),
      kpi('Failed (24h)', num(day.failed), day.requests ? ((day.failed / day.requests) * 100).toFixed(1) + '% of requests' : 'no requests yet'),
      kpi('In flight', num(s.health.liveChats), 'chat requests right now'),
      kpi('Groups', num(s.groups), 'for access and reporting'),
      kpi('ICAI Database', num(s.docs.icaiDocs), `${num(s.docs.icaiChunks)} indexed chunks`),
      kpi('Saved chats', num(s.chats.total), `${num(s.chats.messages)} messages`),
    ].join('');

    // Interactive request trend: 7 or 30 days, hover for the exact day.
    const dailyAll = s.daily;
    const drawTrend = days => {
      const box = $('trend');
      const today = Math.floor(Date.now() / 86400000);
      const byDay = new Map(dailyAll.map(x => [x.day, x.requests]));
      const series = [];
      for (let i = days - 1; i >= 0; i--) {
        const key = today - i;
        series.push({ key, r: byDay.get(key) || 0 });
      }
      const W = 640, H = 180, P = 26;
      const max = Math.max(1, ...series.map(x => x.r));
      const step = (W - P - 8) / Math.max(1, series.length - 1);
      const X = i => P + i * step, Y = r => H - P - (r / max) * (H - P - 14);
      const pts = series.map((x, i) => [X(i), Y(x.r)]);
      const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
      const area = line + ' L' + X(series.length - 1).toFixed(1) + ' ' + (H - P) + ' L' + X(0).toFixed(1) + ' ' + (H - P) + ' Z';
      const bars = series.map((x, i) => {
        const bw = Math.max(3, step * 0.6);
        return `<rect data-i="${i}" x="${(X(i) - bw / 2).toFixed(1)}" y="${Y(x.r).toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - P - Y(x.r)).toFixed(1)}" rx="2" fill="transparent"/>`;
      }).join('');
      box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Requests per day">
        <defs><linearGradient id="tg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b93f7" stop-opacity=".35"/><stop offset="1" stop-color="#5b93f7" stop-opacity="0"/></linearGradient></defs>
        ${[0.25, 0.5, 0.75, 1].map(f => `<line x1="${P}" x2="${W - 8}" y1="${Y(max * f)}" y2="${Y(max * f)}" stroke="currentColor" opacity=".08"/>`).join('')}
        <text x="2" y="${Y(max) + 4}" font-size="10" fill="currentColor" opacity=".55">${num(max)}</text>
        <text x="2" y="${H - P}" font-size="10" fill="currentColor" opacity=".55">0</text>
        <path d="${area}" fill="url(#tg)"/>
        <path d="${line}" fill="none" stroke="#5b93f7" stroke-width="2.2" stroke-linejoin="round"/>
        ${pts.map((p, i) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${series[i].r ? 2.8 : 1.6}" fill="${series[i].r ? '#5b93f7' : 'currentColor'}" opacity="${series[i].r ? 1 : .35}"/>`).join('')}
        <line id="trendCursor" x1="0" x2="0" y1="${P - 6}" y2="${H - P}" stroke="#5b93f7" stroke-dasharray="3 3" opacity="0"/>
        ${bars}
      </svg><div class="tip" id="trendTip"></div>`;
      const tip = $('trendTip'), cur = $('trendCursor');
      box.querySelectorAll('rect[data-i]').forEach(r => {
        r.addEventListener('mouseenter', () => {
          const i = Number(r.dataset.i), x = series[i];
          const dt = new Date(x.key * 86400000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
          tip.textContent = `${dt} · ${num(x.r)} request${x.r === 1 ? '' : 's'}`;
          tip.classList.add('on');
          const px = (X(i) / W) * box.clientWidth;
          tip.style.left = Math.min(box.clientWidth - 150, Math.max(0, px - 60)) + 'px';
          tip.style.top = '4px';
          cur.setAttribute('x1', X(i)); cur.setAttribute('x2', X(i)); cur.setAttribute('opacity', '.5');
        });
        r.addEventListener('mouseleave', () => { tip.classList.remove('on'); cur.setAttribute('opacity', '0'); });
      });
      const total = series.reduce((a, x) => a + x.r, 0);
      $('dailyHint').textContent = `${num(total)} requests in ${days} days · peak ${num(max)} in a day · ${num(s.usage.month.requests)} in 30 days`;
    };
    document.querySelectorAll('#rangeSeg button').forEach(b => b.onclick = () => {
      document.querySelectorAll('#rangeSeg button').forEach(x => x.classList.toggle('on', x === b));
      drawTrend(Number(b.dataset.range));
    });
    drawTrend(Number(document.querySelector('#rangeSeg button.on')?.dataset.range || 30));

    // Where the requests go: share of 7-day requests by kind (chat, uploads, OCR, failures).
    const w = s.usage.week;
    const mixRows = [
      ['Chat answers', w.requests - (w.failed || 0) - (w.kb_used || 0) > 0 ? w.requests - (w.failed || 0) : w.requests],
      ['Knowledge base used', w.kb_used || 0],
      ['Failed', w.failed || 0],
    ];
    const mixMax = Math.max(1, ...mixRows.map(r => r[1]));
    $('mix').innerHTML = mixRows.map(([label, v]) =>
      `<div class="row"><span>${esc(label)}</span><div class="bar"><div style="width:${Math.round((v / mixMax) * 100)}%"></div></div><span class="n">${num(v)}</span></div>`
    ).join('') + `<p class="hint">Uploads (7 days): ${num(s.docs.uploads7d)} · OCR runs: ${num(s.docs.ocr7d)} · ${num(w.requests)} requests in total.</p>`;

    table($('latency'), ['Window', 'Requests', 'Average', 'p50', 'p95', 'p99'], [
      ['24 hours', num(s.latency.day.count), ms(s.latency.day.avg), ms(s.latency.day.p50), ms(s.latency.day.p95), ms(s.latency.day.p99)],
      ['7 days', num(s.latency.week.count), ms(s.latency.week.avg), ms(s.latency.week.p50), ms(s.latency.week.p95), ms(s.latency.week.p99)],
    ]);

    table($('topUsers'), ['User', 'Requests', 'Tokens'],
      s.topUsers.map(u => [`${u.name} (${u.username})`, num(u.requests), num(u.tokens)]));

    table($('docStats'), ['Metric', 'Value'], [
      ['ICAI Database files', num(s.docs.icaiDocs)],
      ['ICAI Database chunks', num(s.docs.icaiChunks)],
      ['Private user files', num(s.docs.userDocs)],
      ['Private user chunks', num(s.docs.userChunks)],
      ['Saved chats', num(s.chats.total)],
      ['Saved messages', num(s.chats.messages)],
      ['Uploads (7 days)', num(s.docs.uploads7d)],
      ['OCR runs (7 days)', num(s.docs.ocr7d)],
      ['Chats using knowledge base (7 days)', num(s.usage.week.kb_used)],
    ]);

    $('dashSub').textContent = 'Live numbers from the server · updated ' + new Date().toLocaleTimeString();
    renderHealth(s.health);
  };

  function renderHealth(h) {
    const up = h.lmStudio;
    const g = h.gpu;
    $('healthCards').innerHTML = [
      kpi('LM Studio API', up ? 'Online' : 'Offline', up ? 'responding on /v1/models' : 'not responding'),
      kpi('GPU memory', g && g.totalMb ? `${mb(g.usedMb)} / ${mb(g.totalMb)}` : 'Not reported',
        g ? g.name : 'nvidia-smi unavailable'),
      kpi('GPU utilisation', g ? g.utilPct + '%' : '-', g ? 'current sampling' : ''),
      kpi('Disk free', h.storage ? mb(h.storage.availMb) : '-', h.storage ? h.storage.usedPct + '% used' : ''),
      kpi('App uptime', h.uptimeSec >= 3600 ? (h.uptimeSec / 3600).toFixed(1) + ' h' : Math.round(h.uptimeSec / 60) + ' min', 'since last restart'),
      kpi('Database size', bytes(h.dbBytes), 'data/app.db'),
    ].join('');
    table($('healthTable'), ['Item', 'Value'], [
      ['LM Studio API', up ? 'Online' : 'Offline'],
      ['GPU', g ? g.name : 'not reported by nvidia-smi'],
      ['GPU memory used', g ? mb(g.usedMb) : '-'],
      ['GPU memory total', g ? mb(g.totalMb) : '-'],
      ['GPU utilisation', g ? g.utilPct + '%' : '-'],
      ['Disk used', h.storage ? mb(h.storage.usedMb) : '-'],
      ['Disk available', h.storage ? mb(h.storage.availMb) : '-'],
      ['Chat requests in flight', num(h.liveChats)],
      ['Database file', bytes(h.dbBytes)],
      ['Uptime', Math.round(h.uptimeSec / 60) + ' minutes'],
    ]);
  }

  // GPU memory over the last hour, drawn as an SVG area chart with peak and average.
  // Task Manager style GPU graph: filled utilisation area over the last hour, memory as a dashed line.
  function renderGpuChart(hist) {
    const box = $('gpuChart'), meta = $('gpuChartMeta');
    if (!hist.length) {
      box.innerHTML = '<div class="hint">Collecting samples. The graph fills in within a few seconds.</div>';
      meta.textContent = '';
      return;
    }
    const W = 640, H = 170, P = 34, R = 8, now = Date.now(), t0 = now - 60 * 60 * 1000;
    const last = hist[hist.length - 1];
    const total = last.totalMb || 1;
    const X = t => P + Math.max(0, Math.min(1, (t - t0) / (now - t0))) * (W - P - R);
    const YU = u => H - P - (Math.min(100, u) / 100) * (H - P - 10);
    const YM = m => H - P - (Math.min(total, m) / total) * (H - P - 10);
    const util = hist.map(h => [X(h.t), YU(h.utilPct || 0)]);
    const mem = hist.map(h => [X(h.t), YM(h.usedMb)]);
    const path = pts => pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
    const area = pts => path(pts) + ' L' + pts[pts.length - 1][0].toFixed(1) + ' ' + (H - P) + ' L' + pts[0][0].toFixed(1) + ' ' + (H - P) + ' Z';
    const grid = [0, 25, 50, 75, 100].map(v => {
      const y = YU(v);
      return '<line x1="' + P + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '" stroke="currentColor" opacity="' + (v === 0 ? '.3' : '.1') + '"/>' +
        '<text x="4" y="' + (y + 4) + '" font-size="10" fill="currentColor" opacity=".55">' + v + '%</text>';
    }).join('');
    const times = [60, 45, 30, 15, 0].map(m => {
      const x = X(now - m * 60 * 1000);
      return '<text x="' + x + '" y="' + (H - 8) + '" font-size="10" text-anchor="' + (m === 0 ? 'end' : 'middle') + '" fill="currentColor" opacity=".55">' + (m === 0 ? 'now' : '-' + m + 'm') + '</text>';
    }).join('');
    const hover = hist.map((h, i) => {
      const x0 = i ? (X(hist[i - 1].t) + X(h.t)) / 2 : P;
      const x1 = i < hist.length - 1 ? (X(h.t) + X(hist[i + 1].t)) / 2 : W - R;
      return '<rect x="' + x0.toFixed(1) + '" y="' + P / 2 + '" width="' + Math.max(1, x1 - x0).toFixed(1) + '" height="' + (H - P) + '" fill="transparent"><title>' +
        new Date(h.t).toLocaleTimeString() + ' · GPU ' + (h.utilPct || 0) + '% · memory ' + (h.usedMb / 1024).toFixed(1) + ' GB</title></rect>';
    }).join('');
    box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="GPU utilisation and memory, last hour">' +
      grid + times +
      '<path d="' + area(util) + '" fill="#5b93f7" opacity=".28"/>' +
      '<path d="' + path(util) + '" fill="none" stroke="#5b93f7" stroke-width="1.8" stroke-linejoin="round"/>' +
      '<path d="' + path(mem) + '" fill="none" stroke="#a78bfa" stroke-width="1.4" stroke-dasharray="5 3"/>' +
      '<circle cx="' + util[util.length - 1][0].toFixed(1) + '" cy="' + util[util.length - 1][1].toFixed(1) + '" r="3" fill="#5b93f7"/>' +
      hover + '</svg>' +
      '<div class="gpu-legend"><span><i style="background:#5b93f7"></i>GPU utilisation</span><span><i class="dash"></i>Memory used</span></div>';
    const peakU = Math.max(...hist.map(h => h.utilPct || 0));
    const avgU = hist.reduce((a, h) => a + (h.utilPct || 0), 0) / hist.length;
    const gb = mb => (mb / 1024).toFixed(1);
    const peakM = Math.max(...hist.map(h => h.usedMb));
    meta.textContent = 'GPU now ' + (last.utilPct || 0) + '% · peak ' + peakU + '% · average ' + avgU.toFixed(0) + '% · memory now ' +
      gb(last.usedMb) + ' GB of ' + gb(total) + ' GB (peak ' + gb(peakM) + ' GB) · ' + hist.length + ' samples, 5 s apart';
  }
  loaders.health = async () => {
    const s = await api('GET', '/api/admin/stats');
    renderHealth(s.health);
    renderGpuChart(s.gpuHistory || []);
  };

  // ---- ICAI Database (shared knowledge base) ----
  function docRow(d, tbody, ownerText) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${esc(d.name)}${d.ocr ? '<br><span class="hint">OCR used</span>' : ''}</td>`
      + `<td class="num">${num(d.chunks)}</td><td>${esc(ownerText)}</td><td>${esc(when(d.added))}</td><td class="acts"></td>`;
    tr.querySelector('.acts').append(btn('Delete', async () => {
      if (!confirm('Delete ' + d.name + ' from the knowledge base? This cannot be undone.')) return;
      try { await api('DELETE', '/api/admin/kb/docs/' + d.id); notify('Deleted ' + d.name + '.'); await loaders.icaidb(); }
      catch (e) { notify(e.message, true); }
    }, 'danger'));
    tbody.appendChild(tr);
  }

  loaders.icaidb = async () => {
    const d = await api('GET', '/api/admin/kb/docs');
    const shared = d.docs.filter(x => x.scope === 'icai');
    const priv = d.docs.filter(x => x.scope !== 'icai');
    const sum = list => list.reduce((a, x) => a + x.chunks, 0);
    $('icaiCards').innerHTML = [
      kpi('Shared files', num(shared.length), 'searchable by every user'),
      kpi('Shared chunks', num(sum(shared)), 'indexed passages'),
      kpi('Private user files', num(priv.length), `${num(sum(priv))} chunks, owner only`),
    ].join('');
    const st = $('icaiRows'); st.innerHTML = '';
    if (!shared.length) st.innerHTML = '<tr><td colspan="5" class="empty">No files yet. Add files above.</td></tr>';
    else for (const x of shared) docRow(x, st, x.addedBy || '-');
    const ut = $('userDocRows'); ut.innerHTML = '';
    if (!priv.length) ut.innerHTML = '<tr><td colspan="5" class="empty">No private files</td></tr>';
    else for (const x of priv) docRow(x, ut, x.owner || '-');
  };

  const toBase64 = f => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = rej;
    r.readAsDataURL(f);
  });

  $('icaiFile').addEventListener('change', async e => {
    const files = [...e.target.files];
    if (!files.length) return;
    const status = $('icaiStatus');
    let ok = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      status.textContent = `Indexing ${f.name} (${i + 1} of ${files.length})…`;
      if (f.size > 15 * 1024 * 1024) { status.textContent = `${f.name} is larger than 15 MB. Skipped.`; continue; }
      try {
        const data = await toBase64(f);
        const r = await api('POST', '/api/admin/kb/upload', { name: f.name, data });
        ok++;
        status.textContent = `Added ${r.name} · ${r.chunks} chunks${r.ocr ? ' · OCR used' : ''}`;
      } catch (err) {
        status.textContent = `${f.name}: ${err.message}`;
      }
    }
    if (ok) notify(`${ok} file(s) added to the ICAI Database.`);
    e.target.value = '';
    await loaders.icaidb();
  });

  // ---- Users ----
  async function patch(id, body, okMsg) {
    try {
      const d = await api('PATCH', '/api/admin/users/' + id, body);
      notify(d.tempPassword
        ? 'Temporary password (shown once, user must change it at login): ' + d.tempPassword
        : (okMsg || 'Saved.'));
      await loaders.users();
    } catch (e) { notify(e.message, true); }
  }

  function filtered() {
    const q = $('search').value.trim().toLowerCase();
    const role = $('fRole').value, status = $('fStatus').value, group = $('fGroup').value;
    return users.filter(u => {
      if (q && ![u.name, u.email, u.username, u.employee_id].some(v => String(v || '').toLowerCase().includes(q))) return false;
      if (role && u.role !== role) return false;
      if (status === 'active' && !u.active) return false;
      if (status === 'disabled' && u.active) return false;
      if (group && !u.groups.includes(group)) return false;
      return true;
    });
  }

  function renderUsers() {
    const list = filtered();
    $('userCount').textContent = `Showing ${list.length} of ${users.length} users`;
    const tb = $('userRows');
    tb.innerHTML = '';
    if (!list.length) {
      tb.innerHTML = '<tr><td colspan="8" class="empty">No users match these filters</td></tr>';
      return;
    }
    for (const u of list) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${esc(u.name)}${u.employee_id ? '<br><span class="hint">' + esc(u.employee_id) + '</span>' : ''}</td>
        <td>${esc(u.username)}${u.mrn ? '<br><span class="hint">MRN ' + esc(u.mrn) + '</span>' : ''}${u.signup_pending ? '<br><span class="hint">awaiting email verification</span>' : ''}</td><td>${esc(u.email || '')}</td>
        <td><span class="pill ${esc(u.role)}">${esc(u.role)}</span></td>
        <td>${esc(u.groups.join(', '))}</td>
        <td>${u.active ? '<span class="good">Active</span>' : '<span class="err">Disabled</span>'}${u.must_change ? '<br><span class="hint">password change due</span>' : ''}</td>
        <td>${esc(when(u.last_active || u.last_login))}</td><td class="acts"></td>`;
      const acts = tr.querySelector('.acts');
      acts.append(
        btn('Edit', () => editUser(u)),
        btn(u.active ? 'Disable' : 'Enable', () => patch(u.id, { active: !u.active })),
        btn(u.role === 'admin' ? 'Make user' : 'Make admin', () => patch(u.id, { role: u.role === 'admin' ? 'user' : 'admin' })),
        btn('Reset password', () => { if (confirm('Reset the password for ' + u.username + '? Their sessions will end.')) patch(u.id, { resetPassword: true }); }),
        btn('Email details', async () => {
          if (!u.email) return notify('This user has no email address.', true);
          if (!confirm('Reset ' + u.username + "'s password and email the new details to " + u.email + '?')) return;
          try { await api('POST', '/api/admin/users/' + u.id + '/welcome'); notify('Account details emailed to ' + u.email + '.'); await loaders.users(); }
          catch (e) { notify(e.message, true); }
        }),
        btn('Revoke sessions', async () => {
          if (!confirm('Sign ' + u.username + ' out of all devices?')) return;
          try { await api('DELETE', '/api/admin/users/' + u.id + '/sessions'); notify('Sessions revoked for ' + u.username + '.'); }
          catch (e) { notify(e.message, true); }
        }),
        btn('Delete', async () => {
          if (!confirm('Delete ' + u.username + '? The account is deactivated and hidden, and usage history is kept.')) return;
          try { await api('DELETE', '/api/admin/users/' + u.id); notify('User deleted.'); await loaders.users(); }
          catch (e) { notify(e.message, true); }
        }, 'danger'),
      );
      tb.appendChild(tr);
    }
  }

  function editUser(u) {
    const name = prompt('Name', u.name);
    if (name === null) return;
    const email = prompt('Email', u.email || '');
    if (email === null) return;
    const emp = prompt('Employee ID (blank for none)', u.employee_id || '');
    if (emp === null) return;
    const groups = prompt('Groups (comma separated)', u.groups.join(', '));
    if (groups === null) return;
    const dq = prompt('Daily message limit (blank for unlimited)', u.quota_daily_messages || '');
    if (dq === null) return;
    patch(u.id, { name, email, employeeId: emp, groups, quotaDailyMessages: dq ? Number(dq) : 0 });
  }

  loaders.users = async () => {
    const d = await api('GET', '/api/admin/users');
    users = d.users;
    groupNames = [...new Set(users.flatMap(u => u.groups))].sort();
    const sel = $('fGroup'), keep = sel.value;
    sel.innerHTML = '<option value="">All groups</option>' + groupNames.map(g => `<option>${esc(g)}</option>`).join('');
    sel.value = keep;
    renderUsers();
  };

  ['search', 'fRole', 'fStatus', 'fGroup'].forEach(id => $(id).addEventListener('input', renderUsers));

  $('exportUsers').addEventListener('click', () => download('users.csv', rows2csv(
    ['name', 'username', 'email', 'employee_id', 'role', 'groups', 'status', 'created', 'last_active'],
    filtered().map(u => [u.name, u.username, u.email || '', u.employee_id || '', u.role, u.groups.join(';'),
      u.active ? 'active' : 'disabled', when(u.created), when(u.last_active || u.last_login)]))));

  $('addForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const d = await api('POST', '/api/admin/users', {
        name: $('aName').value, email: $('aEmail').value, employeeId: $('aEmp').value, mrn: $('aMrn').value,
        username: $('aUser').value, role: $('aRole').value, groups: $('aGroups').value,
        password: $('aPw').value, sendEmail: $('aMail').checked,
      });
      notify(`Created ${d.username}.`
        + (d.tempPassword ? ' Temporary password (shown once): ' + d.tempPassword : ' Uses the password you set.')
        + (d.mailed ? ' The details were emailed to the user.' : ($('aMail').checked ? ' The email could not be sent.' : '')));
      e.target.reset();
      await loaders.users();
    } catch (err) { notify(err.message, true); }
  });

  // ---- Bulk import ----
  $('csvFile').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (f) $('csvText').value = await f.text();
  });

  $('template').addEventListener('click', () => download('users-template.csv',
    'name,email,username,employee_id,role,groups,phone,designation\nRahul Sharma,rahul@example.com,,EMP001,user,CA Team;Audit,+91 98xxxxxxx,Article Assistant\n'));

  $('importBtn').addEventListener('click', async () => {
    const csv = $('csvText').value.trim();
    if (!csv) return notify('Paste a CSV or choose a file first.', true);
    try {
      const d = await api('POST', '/api/admin/users/import', { csv });
      const out = $('importResult');
      out.innerHTML = `<p class="${d.errors.length ? 'err' : 'good'}">${d.created.length} created, ${d.errors.length} errors.</p>`;
      if (d.created.length) {
        out.append(btn('Download credentials CSV', () => download('new-users-credentials.csv',
          rows2csv(['name', 'email', 'username', 'temporary_password'],
            d.created.map(r => [r.name, r.email, r.username, r.tempPassword])))));
        const warn = document.createElement('p');
        warn.className = 'hint';
        warn.textContent = 'This file contains temporary passwords. Share it privately and delete it afterwards.';
        out.append(warn);
      }
      if (d.errors.length) {
        const ul = document.createElement('ul');
        ul.className = 'err';
        for (const x of d.errors) {
          const li = document.createElement('li');
          li.textContent = `Row ${x.row} (${x.email || '-'}): ${x.error}`;
          ul.appendChild(li);
        }
        out.append(ul);
      }
      await loaders.users();
    } catch (err) { notify(err.message, true); }
  });

  // ---- Groups ----
  loaders.groups = async () => {
    const d = await api('GET', '/api/admin/groups');
    const tb = $('groupRows');
    tb.innerHTML = '';
    if (!d.groups.length) {
      tb.innerHTML = '<tr><td colspan="4" class="empty">No groups yet</td></tr>';
      return;
    }
    for (const g of d.groups) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${esc(g.name)}</td><td>${esc(g.description || '')}</td><td class="num">${g.members}</td><td class="acts"></td>`;
      tr.querySelector('.acts').append(btn('Delete', async () => {
        if (!confirm(`Delete group ${g.name}? ${g.members} member(s) will lose this group.`)) return;
        try { await api('DELETE', '/api/admin/groups/' + g.id); await loaders.groups(); notify('Group deleted.'); }
        catch (e) { notify(e.message, true); }
      }, 'danger'));
      tb.appendChild(tr);
    }
  };

  $('groupForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('POST', '/api/admin/groups', { name: $('groupName').value.trim(), description: $('groupDesc').value.trim() });
      $('groupName').value = ''; $('groupDesc').value = '';
      notify('Group added.');
      await loaders.groups();
    } catch (err) { notify(err.message, true); }
  });

  // ---- Settings ----
  // ---- Models: LM Studio models auto-fetched, admin decides who sees each one ----
  let modelsState = [];
  const renderModels = (data) => {
    const err = $('modelsError');
    if (data.lmError) { err.hidden = false; err.textContent = data.lmError; } else { err.hidden = true; err.textContent = ''; }
    const on = modelsState.filter(m => m.enabled).length;
    $('modelsMeta').textContent = modelsState.length ? `${on} of ${modelsState.length} active for users · fetched ${new Date(data.fetchedAt).toLocaleTimeString()}` : '';
    if (!modelsState.length) {
      $('modelsList').innerHTML = '<div class="empty-note">No chat model is loaded in LM Studio right now.</div>';
      return;
    }
    $('modelsList').innerHTML = modelsState.map((m, i) => `
      <label class="model-row">
        <span class="model-id"><b>${esc(m.id)}</b></span>
        <span class="switch"><input type="checkbox" data-model="${i}" ${m.enabled ? 'checked' : ''} aria-label="Show ${esc(m.id)} to users"><span class="track"></span></span>
      </label>`).join('');
    document.querySelectorAll('#modelsList input[data-model]').forEach(cb => cb.addEventListener('change', async () => {
      const row = modelsState[Number(cb.dataset.model)];
      const prev = row.enabled;
      row.enabled = cb.checked;
      try {
        const enabled = Object.fromEntries(modelsState.map(m => [m.id, m.enabled]));
        await api('PUT', '/api/admin/models', { enabled });
        renderModels(data);
        notify(`${row.id} is ${row.enabled ? 'visible to users' : 'hidden from users'}`);
      } catch (e) {
        row.enabled = prev;
        cb.checked = prev;
        notify(e.message, true);
      }
    }));
  };
  async function loadModels() {
    const data = await api('GET', '/api/admin/models');
    modelsState = data.models;
    renderModels(data);
  }
  loaders.models = loadModels;
  $('modelsRefresh').addEventListener('click', () => loadModels().catch(e => notify(e.message, true)));

  loaders.settings = async () => {
    const s = await api('GET', '/api/admin/settings');
    $('mailCards').innerHTML = [
      kpi('Email delivery', s.mailConfigured ? 'Configured' : 'Not configured',
        s.mailConfigured ? 'SMTP credentials are present' : 'Codes and reset links cannot be sent'),
      kpi('Sender address', (s.mailFrom.match(/<([^>]+)>/) || [, s.mailFrom])[1], 'shown as the From address'),
      kpi('Code at sign-in', s.otpLogin ? 'Required' : 'Off', s.otpLogin ? 'for accounts with an email' : 'password only'),
    ].join('');
    $('sOtp').checked = !!s.otpLogin;
    $('sUrl').value = s.appUrl || '';
    $('sPrompt').value = s.systemPrompt || '';
  };

  $('saveSettings').addEventListener('click', async () => {
    try {
      await api('PUT', '/api/admin/settings', {
        otpLogin: $('sOtp').checked,
        appUrl: $('sUrl').value.trim(),
        systemPrompt: $('sPrompt').value,
      });
      notify('Settings saved.');
      await loaders.settings();
    } catch (e) { notify(e.message, true); }
  });

  $('testMail').addEventListener('click', async () => {
    const out = $('testResult');
    out.className = 'hint';
    out.textContent = 'Sending\u2026';
    try {
      const d = await api('POST', '/api/admin/mail/test', { to: $('testTo').value.trim() });
      out.className = 'hint good';
      out.textContent = 'Sent. Server replied: ' + (d.response || 'accepted');
    } catch (e) {
      out.className = 'hint err';
      out.textContent = e.message;
    }
  });

  // ---- Audit ----
  loaders.audit = async () => {
    const d = await api('GET', '/api/admin/audit?limit=300');
    const tb = $('auditRows');
    tb.innerHTML = '';
    if (!d.entries.length) {
      tb.innerHTML = '<tr><td colspan="5" class="empty">No entries yet</td></tr>';
      return;
    }
    for (const a of d.entries) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${esc(when(a.ts))}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.target)}</td><td>${esc(a.detail)}</td>`;
      tb.appendChild(tr);
    }
  };

  show((location.hash || '#dashboard').slice(1));
})();
