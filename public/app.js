(() => {
  const $ = id => document.getElementById(id);
  const app = $('app'), side = $('side'), backdrop = $('backdrop');
  const chat = $('chat'), main = $('main'), input = $('input'), sendBtn = $('send'), sendIcon = $('sendIcon');
  const modelBtn = $('modelBtn'), modelName = $('modelName'), modelMenu = $('modelMenu');
  const fileInput = $('file'), fileChip = $('fileChip'), fileName = $('fileName');
  const kbToggle = $('kbToggle'), thinkToggle = $('thinkToggle');
  const kbFile = $('kbFile'), kbList = $('kbList'), kbStatus = $('kbStatus');
  const userBtn = $('userBtn'), userMenu = $('userMenu');

  const CHATS_API = '/api/chats';
  const ICON = {
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    download: '<svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
    cross: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    redo: '<svg viewBox="0 0 24 24"><path d="M3 2v6h6"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L3 8"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>',
    send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2.5"/>',
  };

  let history = [];
  let currentId = null;
  let attachment = null;
  let controller = null;
  let models = [];
  let me = {};

  // ---------- Theme ----------
  // Light is the default; the switch turns dark mode on.
  const themeToggle = $('themeToggle');
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    if (themeToggle) themeToggle.checked = t === 'dark';
    localStorage.setItem('theme', t);
  }
  applyTheme(localStorage.getItem('theme') === 'dark' ? 'dark' : 'light');
  if (themeToggle) themeToggle.addEventListener('change', () => applyTheme(themeToggle.checked ? 'dark' : 'light'));

  // ---------- Sidebar ----------
  const narrow = () => window.matchMedia('(max-width:860px)').matches;
  function setSide(open) {
    app.classList.toggle('collapsed', !open);
    backdrop.classList.toggle('on', open && narrow());
    localStorage.setItem('sideOpen', open ? '1' : '0');
  }
  setSide(narrow() ? false : localStorage.getItem('sideOpen') !== '0');
  $('closeSide').addEventListener('click', () => setSide(false));
  $('openSide').addEventListener('click', () => setSide(true));
  backdrop.addEventListener('click', () => setSide(false));

  // ---------- Menus ----------
  function closeMenus(except) {
    for (const m of [userMenu, modelMenu]) if (m !== except) m.classList.remove('open');
    if (modelMenu !== except) modelBtn.setAttribute('aria-expanded', 'false');
  }
  document.addEventListener('click', e => {
    if (!e.target.closest('.menu') && !e.target.closest('#userBtn') && !e.target.closest('#modelBtn')) closeMenus();
  });
  userBtn.addEventListener('click', e => { e.stopPropagation(); closeMenus(userMenu); userMenu.classList.toggle('open'); });
  modelBtn.addEventListener('click', e => {
    e.stopPropagation();
    closeMenus(modelMenu);
    const open = modelMenu.classList.toggle('open');
    modelBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  // ---------- Markdown ----------
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function inline(s) {
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:]|$)/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => '<code>' + codes[+i] + '</code>');
    return s;
  }

  // Models sometimes send a whole answer on one line; put headings and bullets on their own lines.
  function normalizeBreaks(s) {
    return s
      .replace(/([^\n#])\s+(#{1,3}[ \t]+)(?=\S)/g, '$1\n\n$2')
      .replace(/([A-Za-z:.!?)*])\s+\*[ \t]+(?=[A-Z*])/g, '$1\n* ')
      .replace(/([^\n\d#])\s+(\d+\.[ \t]+[A-Z])/g, '$1\n$2');
  }

  const codeBlock = (lang, body) =>
    `<div class="code"><div class="code-head"><span>${esc(lang || 'code')}</span>` +
    `<button class="code-copy" type="button">Copy</button></div><pre><code>${body}</code></pre></div>`;

  function renderMarkdown(src) {
    const lines = normalizeBreaks(esc(src)).split('\n');
    const out = [];
    let inCode = false, code = [], lang = '', list = null;
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!inCode && /^\s*\|/.test(line) && li + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[li + 1])) {
        closeList();
        const cells = r => r.trim().replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim());
        const aligns = cells(lines[li + 1]).map(c => /^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : 'left');
        const head = cells(line);
        const rows = [];
        let lj = li + 2;
        while (lj < lines.length) {
          if (/^\s*\|/.test(lines[lj])) { rows.push(cells(lines[lj])); lj++; }
          else if (lines[lj].trim() === '' && lj + 1 < lines.length && /^\s*\|/.test(lines[lj + 1])) lj++;
          else break;
        }
        let t = '<div class="tbl"><table><thead><tr>' +
          head.map((h, k) => `<th style="text-align:${aligns[k] || 'left'}">${inline(h)}</th>`).join('') + '</tr></thead><tbody>';
        for (const r of rows) t += '<tr>' + head.map((_, k) => `<td style="text-align:${aligns[k] || 'left'}">${inline(r[k] || '')}</td>`).join('') + '</tr>';
        out.push(t + '</tbody></table></div>');
        li = lj - 1;
        continue;
      }
      if (/^```/.test(line)) {
        if (inCode) { out.push(codeBlock(lang, code.join('\n'))); code = []; inCode = false; lang = ''; }
        else { closeList(); inCode = true; lang = (line.match(/^```(\w+)/) || [])[1] || ''; }
        continue;
      }
      if (inCode) { code.push(line); continue; }
      let m;
      if (/^\s*(-{3,}|_{3,})\s*$/.test(line)) { closeList(); out.push('<hr>'); continue; }
      if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { closeList(); const n = m[1].length + 2; out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
      if ((m = line.match(/^\s*[-*]\s+(.*)$/))) { if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); continue; }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); continue; }
      closeList();
      if (line.trim() === '') { out.push(''); continue; }
      out.push(`<p>${inline(line)}</p>`);
    }
    if (inCode) out.push(codeBlock(lang, code.join('\n')));
    closeList();
    return out.join('\n');
  }
  const setMarkdown = (el, text) => { el.innerHTML = renderMarkdown(text); };

  // Clipboard works on plain HTTP too (the async API needs HTTPS or localhost).
  async function copyText(txt) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(txt);
    const ta = document.createElement('textarea');
    ta.value = txt; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (!ok) throw new Error('copy blocked');
  }

  chat.addEventListener('click', async e => {
    const cc = e.target.closest('.code-copy');
    if (!cc) return;
    const codeEl = cc.closest('.code').querySelector('code');
    try { await copyText(codeEl.textContent); cc.textContent = 'Copied'; }
    catch { cc.textContent = 'Failed'; }
    setTimeout(() => { cc.textContent = 'Copy'; }, 1500);
  });

  // Follow the stream only while the reader is already near the bottom.
  // If they scrolled up to read earlier output, leave their position alone.
  const nearBottom = () => main.scrollHeight - main.scrollTop - main.clientHeight < 80;
  // Streaming follows with a short eased glide, so the text does not jump.
  // A new user message scrolls smoothly; each streamed chunk only nudges the view.
  const scrollDown = (force = false) => {
    if (!force && !nearBottom()) return;
    main.scrollTo({ top: main.scrollHeight, behavior: force ? 'smooth' : 'auto' });
  };

  // ---------- Message rendering ----------
  const EMPTY = `<div class="empty">
      <img src="/logo.png" alt="ICAI">
      <h2>How can I help you today?</h2>
      <p>Ask a question, attach a document, or search your knowledge base.</p>
      <div class="chips">
        <button data-prompt="Explain the key differences between Ind AS and IGAAP with examples."><b>Ind AS vs IGAAP</b>Compare the standards with examples</button>
        <button data-prompt="Summarise the attached document in five bullet points."><b>Summarise a document</b>Condense a file into key points</button>
        <button data-prompt="Draft an audit observation for weak internal controls over cash receipts."><b>Draft an observation</b>Audit finding in formal wording</button>
      </div>
    </div>`;

  function addUser(text, fname) {
    const row = document.createElement('div');
    row.className = 'msg user';
    const b = document.createElement('div');
    b.className = 'bubble';
    if (fname) {
      const f = document.createElement('div');
      f.className = 'file-tag';
      f.textContent = '📎 ' + fname;
      b.appendChild(f);
    }
    b.appendChild(document.createTextNode(text));
    row.appendChild(b);
    chat.appendChild(row);
    scrollDown();
  }

  function addBot() {
    const row = document.createElement('div');
    row.className = 'msg bot';
    row.innerHTML = '<div class="head"><img src="/logo.png" alt=""><b>ICAI CA GPT</b></div>';
    const think = document.createElement('details');
    think.className = 'think';
    think.style.display = 'none';
    const sum = document.createElement('summary');
    sum.textContent = 'Thinking';
    const thinkBody = document.createElement('div');
    think.append(sum, thinkBody);
    const b = document.createElement('div');
    b.className = 'bubble cursor';
    const meta = document.createElement('div');
    meta.className = 'meta';
    row.append(think, b, meta);
    chat.appendChild(row);
    return { row, b, think, thinkBody, meta };
  }

  function iconBtn(svg, title, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = svg;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', fn);
    return b;
  }

  function addActions(ui, raw) {
    const bar = document.createElement('div');
    bar.className = 'actions';
    const cp = iconBtn(ICON.copy, 'Copy', async () => {
      try { await copyText(raw); cp.innerHTML = ICON.check; }
      catch { cp.innerHTML = ICON.cross; }
      setTimeout(() => { cp.innerHTML = ICON.copy; }, 1500);
    });
    bar.append(cp, iconBtn(ICON.download, 'Download as a document', e => openExportMenu(e.currentTarget, raw)), iconBtn(ICON.redo, 'Regenerate', regenerate));
    ui.row.insertBefore(bar, ui.meta);
  }

  // ---------- A file the assistant produced, shown inside the conversation ----------
  const DOC_LABEL = { docx: 'Word document', pdf: 'PDF document', xlsx: 'Excel workbook', pptx: 'PowerPoint deck' };

  function renderDocCard(ui, doc) {
    if (!doc || !doc.id) return;
    const card = document.createElement('a');
    card.className = 'doc-card';
    card.href = '/api/export/' + doc.id;
    card.setAttribute('download', doc.name || '');
    card.innerHTML = '<span class="doc-ico">' + ICON.download + '</span><span class="doc-text"><b></b><small></small></span>';
    card.querySelector('b').textContent = doc.name || 'Document';
    const kb = Math.max(1, Math.round((doc.size || 0) / 1024));
    card.querySelector('small').textContent = (DOC_LABEL[doc.format] || doc.format) + ' \u00b7 ' + kb + ' KB \u00b7 click to download';
    ui.row.insertBefore(card, ui.meta);
  }

  // The file details ride along in the stored message, so the card returns after a reload.
  function parseDocMeta(raw) {
    if (typeof raw !== 'string' || raw[0] !== '{') return null;
    try { const d = JSON.parse(raw); return d && d.id && d.format ? d : null; } catch { return null; }
  }

  // ---------- Download an answer as a document ----------
  const EXPORT_FORMATS = [['docx', 'Word (.docx)'], ['pdf', 'PDF'], ['xlsx', 'Excel (.xlsx)'], ['pptx', 'PowerPoint (.pptx)']];

  function openExportMenu(anchor, raw) {
    document.querySelector('.export-menu')?.remove();
    const menu = document.createElement('div');
    menu.className = 'export-menu';
    for (const [fmt, label] of EXPORT_FORMATS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', async () => {
        // The file is built on the server, which takes a moment for PDF, so the menu reports back.
        for (const other of menu.children) other.disabled = true;
        b.textContent = 'Preparing\u2026';
        const err = await exportAnswer(raw, fmt);
        if (err) { b.textContent = err; setTimeout(() => menu.remove(), 2600); }
        else menu.remove();
      });
      menu.append(b);
    }
    anchor.parentElement.append(menu);
    setTimeout(() => document.addEventListener('click', function away(ev) {
      if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('click', away); }
    }), 0);
  }

  async function exportAnswer(raw, format) {
    const heading = (raw.match(/^#{1,3}\s+(.+)$/m) || [])[1];
    const title = (heading || 'ICAI CA GPT answer').trim().slice(0, 60);
    try {
      const r = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: raw, format, title }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return d.error || 'Could not create the file';
      const a = document.createElement('a');
      a.href = `/api/export/${d.id}`;
      a.download = d.name || `answer.${format}`;
      document.body.append(a);
      a.click();
      a.remove();
      return null;
    } catch {
      return 'Network problem';
    }
  }

  // ---------- Models ----------
  async function loadModels() {
    const r = await fetch('/api/models');
    if (r.status === 401) return (location.href = '/login');
    const d = await r.json();
    models = d.models || [];
    const saved = localStorage.getItem('model');
    let pick = models.includes(saved) ? saved : models.find(x => x.startsWith('google/gemma')) || models[0];
    setModel(pick || '—');
    modelMenu.innerHTML = '';
    for (const id of models) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = id;
      b.className = id === pick ? 'sel' : '';
      b.addEventListener('click', () => {
        setModel(id);
        [...modelMenu.children].forEach(c => c.classList.toggle('sel', c.textContent === id));
        closeMenus();
      });
      modelMenu.appendChild(b);
    }
  }
  function setModel(id) {
    modelName.textContent = id;
    if (id && id !== '—') localStorage.setItem('model', id);
  }

  // ---------- Composer ----------
  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 210) + 'px';
  }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendBtn.click(); }
  });

  function setStreaming(on) {
    sendBtn.classList.toggle('stop', on);
    sendIcon.innerHTML = on ? ICON.stop : ICON.send;
    sendBtn.title = on ? 'Stop' : 'Send';
    sendBtn.setAttribute('aria-label', on ? 'Stop' : 'Send');
  }

  sendBtn.addEventListener('click', () => {
    if (controller) { controller.abort(); return; }
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    autosize();
    runChat(text, attachment);
  });

  // The server extracts text from PDF, Word, Excel and images (OCR for scans and pictures).
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files[0];
    if (!f) return;
    if (f.size > 20 * 1024 * 1024) { alert('File is larger than 20 MB.'); fileInput.value = ''; return; }
    attachment = null;
    fileChip.classList.add('show');
    fileName.textContent = `${f.name} · reading…`;
    try {
      const data = await fileToBase64(f);
      const r = await fetch('/api/extract', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: f.name, data }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Could not read this file');
      attachment = { name: d.name, text: d.text };
      const kchars = d.chars >= 1000 ? Math.round(d.chars / 1000) + 'k characters' : d.chars + ' characters';
      fileName.textContent = `${d.name} · ${kchars}${d.ocr ? ' · OCR' : ''}${d.truncated ? ' · trimmed' : ''}`;
    } catch (e) {
      fileName.textContent = `${f.name} · ${e.message}`;
    }
    fileInput.value = '';
  });
  $('clearFile').addEventListener('click', () => {
    attachment = null; fileInput.value = ''; fileChip.classList.remove('show');
  });

  // Toggle chips
  function wireToggle(el, key) {
    const set = on => { el.classList.toggle('on', on); el.setAttribute('aria-pressed', on ? 'true' : 'false'); localStorage.setItem(key, on ? '1' : '0'); };
    set(localStorage.getItem(key) === '1');
    el.addEventListener('click', () => set(!el.classList.contains('on')));
    return { get on() { return el.classList.contains('on'); }, set };
  }
  const kbState = wireToggle(kbToggle, 'useKb');
  const icaiState = wireToggle($('icaiToggle'), 'useIcai');
  const webState = wireToggle($('webToggle'), 'useWeb');
  const thinkState = wireToggle(thinkToggle, 'thinking');

  // ---------- Chat run ----------
  async function runChat(text, usedFile) {
    if (controller) return;
    if (!chat.querySelector('.msg')) chat.innerHTML = '';
    addUser(text, usedFile && usedFile.name);
    setStreaming(true);
    controller = new AbortController();
    const ui = addBot();
    const started = performance.now();
    let content = '', reasoning = '', firstAt = null, sources = [];

    try {
      const r = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({
          model: modelName.textContent, message: text, chatId: currentId, attachment: usedFile,
          thinking: thinkState.on, maxTokens: 4096, kb: kbState.on, icai: icaiState.on, web: webState.on,
        }),
      });
      if (r.status === 401) return (location.href = '/login');
      if (r.status === 403) { const d = await r.json().catch(() => ({})); if (d.error === 'password_change_required') return (location.href = '/account'); }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status})`);

      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '', done = null;
      while (true) {
        const { value, done: eof } = await reader.read();
        if (eof) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = block.split('\n').find(l => l.startsWith('data:'));
          if (!line) continue;
          const ev = JSON.parse(line.slice(5));
          if (ev.type === 'chat') {
            currentId = ev.id;
          } else if (ev.type === 'content') {
            if (firstAt === null) firstAt = performance.now();
            content += ev.text; setMarkdown(ui.b, content); ui.b.classList.add('cursor'); scrollDown();
          } else if (ev.type === 'reasoning') {
            reasoning += ev.text; ui.think.style.display = ''; ui.thinkBody.textContent = reasoning;
          } else if (ev.type === 'document') {
            renderDocCard(ui, ev);
          } else if (ev.type === 'document_error') {
            const warn = document.createElement('div');
            warn.className = 'doc-warn';
            warn.textContent = 'The file could not be created: ' + ev.error;
            ui.row.insertBefore(warn, ui.meta);
          } else if (ev.type === 'sources') {
            sources = ev.items || [];
          } else if (ev.type === 'error') {
            throw new Error(ev.error);
          } else if (ev.type === 'done') {
            done = ev;
          }
        }
      }
      ui.b.classList.remove('cursor');
      if (!content) ui.b.textContent = '(empty response)'; else setMarkdown(ui.b, content);
      const secs = ((performance.now() - started) / 1000).toFixed(1);
      const first = firstAt ? ((firstAt - started) / 1000).toFixed(1) + 's' : '-';
      const parts = [`${secs}s`, `first token ${first}`];
      if (done && done.usage) parts.push(`${done.usage.completion_tokens} tokens`);
      if (done && done.finish_reason === 'length') parts.push('stopped at token limit');
      if (sources.length) parts.push('sources: ' + sources.join(', '));
      ui.meta.textContent = parts.join(' · ');
      addActions(ui, content);
      history.push({ role: 'user', content: text, attachment: usedFile ? usedFile.name : null });
      history.push({ role: 'assistant', content });
      loadChats();
      if (usedFile) { attachment = null; fileInput.value = ''; fileChip.classList.remove('show'); }
    } catch (e) {
      ui.b.classList.remove('cursor');
      if (e.name === 'AbortError') ui.b.textContent = content || '(stopped)';
      else { ui.b.textContent = 'Error: ' + e.message; ui.b.classList.add('err'); }
    } finally {
      controller = null;
      setStreaming(false);
      input.focus();
    }
  }

  function regenerate() {
    if (controller) return;
    const lastUser = [...history].reverse().find(m => m.role === 'user');
    if (!lastUser) return;
    if (history[history.length - 1] && history[history.length - 1].role === 'assistant') history.pop();
    history.pop(); // drop the stored user turn; runChat adds it again
    const bots = chat.querySelectorAll('.msg.bot');
    if (bots.length) bots[bots.length - 1].remove();
    const userRows = chat.querySelectorAll('.msg.user');
    if (userRows.length) userRows[userRows.length - 1].remove();
    runChat(lastUser.content, null);
  }

  // ---------- History (stored on the server, private to each user) ----------
  let chatIndex = [];

  async function loadChats() {
    const r = await fetch(CHATS_API);
    if (r.status === 401) return (location.href = '/login');
    const d = await r.json();
    chatIndex = d.chats || [];
    renderList();
  }

  function groupLabel(ts) {
    const d = new Date(ts); d.setHours(0, 0, 0, 0);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((today - d) / 86400000);
    if (diff <= 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff <= 7) return 'Previous 7 days';
    if (diff <= 30) return 'Previous 30 days';
    return 'Older';
  }

  function renderList() {
    const q = $('searchChats').value.trim().toLowerCase();
    const list = chatIndex
      .filter(c => !q || c.title.toLowerCase().includes(q))
      .sort((a, b) => b.updated - a.updated);
    const host = $('chatGroups');
    host.innerHTML = '';
    if (!list.length) {
      host.innerHTML = `<div class="kbstatus" style="padding:12px 8px">${q ? 'No chats match' : 'No chats yet'}</div>`;
      return;
    }
    let last = '';
    for (const c of list) {
      const g = groupLabel(c.updated);
      if (g !== last) {
        const h = document.createElement('div');
        h.className = 'grp';
        h.textContent = g;
        host.appendChild(h);
        last = g;
      }
      const row = document.createElement('div');
      row.className = 'item' + (c.id === currentId ? ' on' : '');
      const t = document.createElement('span');
      t.textContent = c.title;
      t.title = c.title;
      row.appendChild(t);
      row.addEventListener('click', () => openChat(c.id));
      const del = iconBtn(ICON.trash, 'Delete chat', async e => {
        e.stopPropagation();
        if (!confirm('Delete this chat?')) return;
        await fetch(CHATS_API + '/' + c.id, { method: 'DELETE' });
        chatIndex = chatIndex.filter(x => x.id !== c.id);
        if (currentId === c.id) startNew(); else renderList();
      });
      row.appendChild(del);
      host.appendChild(row);
    }
  }

  async function openChat(id) {
    if (controller) return;
    const r = await fetch(CHATS_API + '/' + id);
    if (r.status === 401) return (location.href = '/login');
    if (!r.ok) return;
    const d = await r.json();
    currentId = id;
    history = d.messages.map(m => ({ role: m.role, content: m.content, attachment: m.attachment }));
    chat.innerHTML = '';
    for (const m of history) {
      if (m.role === 'user') {
        addUser(m.content, m.attachment);
      } else {
        const ui = addBot();
        ui.b.classList.remove('cursor');
        setMarkdown(ui.b, m.content);
        addActions(ui, m.content);
        renderDocCard(ui, parseDocMeta(m.attachment));
      }
    }
    renderList();
    scrollDown();
    if (narrow()) setSide(false);
  }

  function startNew() {
    if (controller) return;
    currentId = null;
    history = [];
    chat.innerHTML = EMPTY;
    attachment = null;
    fileInput.value = '';
    fileChip.classList.remove('show');
    renderList();
    input.focus();
    if (narrow()) setSide(false);
  }

  $('newChat').addEventListener('click', startNew);
  $('newChatTop').addEventListener('click', startNew);
  $('searchChats').addEventListener('input', renderList);

  chat.addEventListener('click', e => {
    const c = e.target.closest('[data-prompt]');
    if (c) { input.value = c.dataset.prompt; autosize(); input.focus(); }
  });

  // ---------- Knowledge base ----------
  function fileToBase64(f) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1]);
      r.onerror = rej;
      r.readAsDataURL(f);
    });
  }

  async function loadKb() {
    const r = await fetch('/api/kb/docs');
    if (r.status === 401) return (location.href = '/login');
    const d = await r.json();
    kbList.innerHTML = '';
    if (!d.docs.length) {
      kbList.innerHTML = '<div class="kbstatus">No files yet</div>';
      return;
    }
    for (const doc of d.docs) {
      const row = document.createElement('div');
      row.className = 'item';
      const t = document.createElement('span');
      t.textContent = doc.name;
      t.title = `${doc.name} · ${doc.chunks} chunks`;
      row.appendChild(t);
      row.appendChild(iconBtn(ICON.trash, 'Remove from knowledge base', async e => {
        e.stopPropagation();
        if (!confirm('Remove ' + doc.name + ' from the knowledge base?')) return;
        await fetch('/api/kb/docs/' + doc.id, { method: 'DELETE' });
        loadKb();
      }));
      kbList.appendChild(row);
    }
  }

  const kbProg = $('kbProg'), kbBar = $('kbBar');
  const setProg = (pct, sweeping) => {
    kbProg.hidden = false;
    kbProg.classList.toggle('working', !!sweeping);
    if (!sweeping) kbBar.style.width = Math.max(0, Math.min(100, pct)) + '%';
  };
  const hideProg = () => { kbProg.hidden = true; kbProg.classList.remove('working'); kbBar.style.width = '0%'; };

  // FileReader reports how much of the file has been read.
  function readFileWithProgress(f, onPct) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onprogress = e => { if (e.lengthComputable) onPct((e.loaded / e.total) * 100); };
      fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
      fr.onerror = () => reject(new Error('Could not read the file'));
      fr.readAsDataURL(f);
    });
  }

  // fetch cannot report upload progress, so the upload uses XHR. Once the bytes are sent the
  // server is extracting and indexing, which reports nothing, so the caller switches to a sweep.
  function postWithProgress(url, body, onPct) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.timeout = 15 * 60 * 1000;
      xhr.upload.onprogress = e => { if (e.lengthComputable) onPct((e.loaded / e.total) * 100); };
      xhr.onload = () => {
        let d = {};
        try { d = JSON.parse(xhr.responseText); } catch { /* non-JSON error page */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(d);
        else reject(new Error(d.error || `Upload failed (${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('Network error during upload'));
      xhr.ontimeout = () => reject(new Error('Upload timed out'));
      xhr.send(body);
    });
  }

  let kbBusy = false;
  async function uploadKb(f) {
    if (!f) return;
    if (kbBusy) { kbStatus.textContent = 'Another file is still uploading.'; return; }
    if (f.size > 15 * 1024 * 1024) { alert('File is larger than 15 MB.'); kbFile.value = ''; return; }
    kbBusy = true;
    const mb = (f.size / 1048576).toFixed(1);
    try {
      setProg(0, false);
      kbStatus.textContent = `Reading ${f.name} (${mb} MB)\u2026`;
      const data = await readFileWithProgress(f, p => {
        setProg(p * 0.15, false);
        kbStatus.textContent = `Reading ${f.name}\u2026 ${Math.round(p)}%`;
      });

      kbStatus.textContent = `Uploading ${f.name}\u2026`;
      const d = await postWithProgress('/api/kb/upload', JSON.stringify({ name: f.name, data }), p => {
        if (p >= 100) {
          setProg(100, true);
          kbStatus.textContent = `Indexing ${f.name} on the server\u2026 reading text and building the index.`;
        } else {
          setProg(15 + p * 0.8, false);
          kbStatus.textContent = `Uploading ${f.name}\u2026 ${Math.round(p)}%`;
        }
      });

      setProg(100, false);
      kbStatus.textContent = `Added ${d.name} \u00b7 ${d.chunks} chunks${d.ocr ? ' \u00b7 OCR used' : ''}`;
      kbState.set(true);
      setTimeout(hideProg, 1500);
    } catch (e) {
      hideProg();
      kbStatus.textContent = 'Error: ' + e.message;
    } finally {
      kbBusy = false;
      kbFile.value = '';
      loadKb();
    }
  }
  kbFile.addEventListener('change', () => uploadKb(kbFile.files[0]));

  side.addEventListener('dragover', e => { e.preventDefault(); side.classList.add('drag'); });
  side.addEventListener('dragleave', () => side.classList.remove('drag'));
  side.addEventListener('drop', e => { e.preventDefault(); side.classList.remove('drag'); uploadKb(e.dataTransfer.files[0]); });

  // ---------- Account menu ----------
  $('logout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    location.href = '/login';
  });

  $('exportBtn').addEventListener('click', () => {
    if (!history.length) return alert('This chat is empty.');
    const md = history.map(m => (m.role === 'user' ? '**You:**\n\n' : '**ICAI CA GPT:**\n\n') + m.content).join('\n\n---\n\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
    a.download = 'chat-' + new Date().toISOString().slice(0, 10) + '.md';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // ---------- Shortcuts ----------
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === '/') { e.preventDefault(); input.focus(); }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); startNew(); }
    if (e.key === 'Escape') { if (controller) controller.abort(); closeMenus(); }
  });

  // ---------- Start ----------
  fetch('/api/me').then(r => r.json()).then(d => {
    me = d;
    $('userName').textContent = d.name || d.username || 'User';
    $('avatar').textContent = (d.name || d.username || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
    if (d.role === 'admin') $('adminLink').style.display = '';
  }).catch(() => {});

  setStreaming(false);
  startNew();
  loadModels();
  loadKb();
  loadChats();
})();
