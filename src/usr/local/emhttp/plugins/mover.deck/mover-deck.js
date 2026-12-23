(function () {
  const URL = '/plugins/mover.deck/include/status.php';
  const POLL_MS = 2000;
  const IDLE_POLL_MS = 10000;
  // Full scale of a drive's read and write strips.
  const HDD_MAX = 250e6, SSD_MAX = 2000e6;
  const $ = (id) => document.getElementById(id);
  const truck = '<svg><use href="#mm-truck"/></svg>';

  const size = (b) => {
    if (b == null) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
    return (i ? b.toFixed(b < 10 ? 2 : b < 100 ? 1 : 0) : b) + ' ' + u[i];
  };
  const mbs = (b) => (b == null ? '—' : (b / 1e6).toFixed(0));
  const rate = (b) => (b == null ? '—' : mbs(b) + ' MB/s');
  const dur = (s) => {
    if (!s || s < 0 || !isFinite(s)) return '—';
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${String(m).padStart(2, '0')}m` : m ? `${m}m ${sec}s` : `${sec}s`;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const text = (v) => String(v && v.rel !== undefined ? v.rel : v ?? '');
  const base = (rel) => text(rel).split('/').pop();
  // "Movies/M/Mortal Kombat II (2026) {imdb-...}/Mortal Kombat II (2026).mkv" -> "Mortal Kombat II (2026)"
  const title = (rel) => base(rel).replace(/\.partial$/, '').replace(/\.[^.]{2,4}$/, '');
  const app = (by) => {
    if (by && by.mover) return `<span class="mm-app mm-mover" title="mover">${truck}</span>`;
    if (by && by.icon) return `<span class="mm-app" title="${esc(by.name)}"><img src="${esc(by.icon)}" alt=""></span>`;
    return '<span></span>';
  };

  function strip(d) {
    const st = $('mm-state');
    const blocked = !d.running && d.btrfs && d.btrfs.length;
    st.textContent = d.running ? 'Moving' : blocked ? 'Mover disabled' : 'Idle';
    st.className = 'mm-chip ' + (d.running ? 'mm-on' : blocked ? 'mm-warn' : 'mm-plain');
    const tb = $('mm-turbo');
    tb.hidden = d.turbo == null;
    tb.textContent = d.turbo ? 'Turbo write on' : 'Turbo write off';
    $('mm-since').textContent = d.running && d.started
      ? 'since ' + new Date(d.started * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

    const waitBytes = d.waiting.reduce((a, w) => a + w.bytes, 0);
    const waitFiles = d.waiting.reduce((a, w) => a + w.files, 0);
    $('mm-f-wait').textContent = size(waitBytes);
    $('mm-f-wait-s').textContent = `waiting on cache · ${waitFiles} files`;
    const p = d.progress;
    const avg = recentAverage(d.history);
    // Unraid's estimate counts bytes only. With many small files the pace is files per second
    // (each file is first checked for being in use), so also estimate from the files waiting at
    // the rate of the last minute (set by the run history below), and show the longer of the two.
    // Only while it is on small files: during a big copy few files finish a minute, which says
    // nothing about the time left.
    const onSmall = d.current && d.current.size < 1e6;
    const fps = d.running && onSmall ? window.mmFilesPerSec || 0 : 0;
    const byFiles = fps > 0 ? waitFiles / fps : 0;
    if (p && p.total && byFiles > p.eta) {
      $('mm-f-eta').textContent = '≈ ' + dur(byFiles);
      $('mm-f-eta-s').textContent = `this run, at ${fps.toFixed(1)} files/s`;
    } else if (p && p.total) {
      $('mm-f-eta').textContent = '≈ ' + dur(p.eta);
      $('mm-f-eta-s').textContent = `this run, at ${rate(p.rate)}`;
    } else {
      $('mm-f-eta').textContent = d.running && avg ? '≈ ' + dur(waitBytes / avg) : '—';
      $('mm-f-eta-s').textContent = d.running && avg ? `to empty at ${rate(avg)}` : 'to empty';
    }
    $('mm-f-mem').textContent = size(d.memory.dirty);
    const note = $('mm-note');
    note.hidden = d.progressEnabled;
    note.textContent = 'Turn on Settings → Mover Settings → Mover progress for exact totals and ETA.';
  }

  function recentAverage(h) {
    const pts = h.slice(-150).filter((x) => x.parity > 1);
    return pts.length ? pts.reduce((a, x) => a + x.parity, 0) / pts.length * 1048576 : 0;
  }

  function route(d) {
    const c = d.current;
    const card = document.querySelector('#mm .mm-route');
    // Unraid disables the mover while a btrfs operation runs; say which one instead of
    // idle, and a balance's progress rides the lane.
    const ops = !d.running && d.btrfs ? d.btrfs : [];
    const bal = ops.find((b) => b.total && b.samples && b.samples.length);
    card.classList.toggle('mm-waiting', !c && !bal);
    const op = (b) => `btrfs ${b.op}${b.pool ? ' on ' + b.pool : ''}`;
    const left = (b) => b.left != null ? `${b.left}% remaining${b.eta ? ', about ' + dur(b.eta) : ''}` : '';
    $('mm-r-label').textContent = c ? 'Moving now' : d.running ? 'Between files' : ops.length ? 'Mover disabled' : 'Mover is idle';
    $('mm-r-film').textContent = c ? title(c.rel) : d.running ? (d.queue.next[0] ? 'Next: ' + title(d.queue.next[0].rel) : '—')
      : ops.length ? ops.map(op).join(', ') : 'Nothing moving';
    $('mm-r-path').textContent = c ? c.rel : ops.map(left).filter(Boolean).join(', ');
    $('mm-r-path').title = c ? c.rel : '';
    const balPct = bal ? bal.samples[bal.samples.length - 1][1] / bal.total * 100 : null;
    const pct = c && c.percent != null ? c.percent : balPct != null ? balPct : 0;
    $('mm-r-pct').textContent = (c && c.percent != null) || balPct != null ? pct.toFixed(1) + '%' : '';
    $('mm-r-done').style.width = pct + '%';
    $('mm-r-truck').style.left = pct + '%';
    $('mm-r-from').textContent = c && c.source ? c.source.split('/')[2] : bal ? bal.pool : 'cache';
    $('mm-r-to').textContent = c && c.disk ? c.disk : bal ? 'balanced' : '—';
    const q = d.queue;
    // A small file (under 1 MB) is copied in an instant, before its size or speed can be read:
    // say so, instead of "0 B · — · —". Each one is first checked for being open by an app,
    // which is what sets the pace; the files per second are in This run and on the graph.
    const small = c && c.size < 1e6;
    $('mm-r-stats').innerHTML = c
      ? (small
        ? `<div><b>Small files</b><span>${c.size ? size(c.size) + ' · ' : ''}copied in an instant</span></div>` +
          '<div><b>≈ 0 MB/s</b><span>the pace is files per second, shown in This run</span></div>'
        : `<div><b>${size(c.copied)}</b><span>of ${size(c.size)} on disk</span></div>` +
          `<div><b>${rate(c.rate)}</b><span>write speed</span></div>` +
          `<div><b>${dur(c.eta)}</b><span>left on this file</span></div>`) +
        (q.share ? `<div><b>${q.remainingFiles} files</b><span>${size(q.remainingBytes)} left in ${esc(q.share)}</span></div>` : '')
      : '';
  }

  // The cage is about the mover. While it runs: the drives it is using (kept for 10 s after
  // their last read or write, so rows don't blink), with the files open on them in the shares
  // the mover handles. While it is idle: one line of drives and temperatures. "show all" lists
  // every drive either way.
  let cageAll = false, cageLast = null;
  const seenBusy = {};
  document.getElementById('mm').addEventListener('click', (e) => {
    if (!e.target.closest('[data-cage-toggle]')) return;
    cageAll = !cageAll;
    if (cageLast) cage(cageLast);
  });
  // Drive order: parity, parity 2, the data disks by number, then the pools: the one named
  // "cache" first, then the others by name (a pool's extra devices, cache2..., after it).
  const driveKey = (r) => {
    const n = parseInt((String(r.name).match(/\d+$/) || ['0'])[0], 10);
    const poolName = String(r.name).replace(/\d+$/, '');
    if (r.type === 'Parity') return [0, '', n];
    if (r.type === 'Data') return [1, '', n];
    return [2, (poolName === 'cache' ? '0' : '1') + poolName, n];
  };
  const byDrive = (a, b) => {
    const x = driveKey(a), y = driveKey(b);
    return x[0] - y[0] || x[1].localeCompare(y[1]) || x[2] - y[2];
  };
  function cage(d) {
    cageLast = d;
    d = { ...d, devices: d.devices.slice().sort(byDrive) };
    const now = Date.now();
    d.devices.forEach((r) => { if (r.read >= 1e6 || r.write >= 1e6) seenBusy[r.device] = now; });
    const busyDrive = (r) => now - (seenBusy[r.device] || 0) < 10000;
    const active = d.devices.filter(busyDrive);
    const resting = d.devices.filter((r) => !busyDrive(r));
    // Only files in shares the mover handles (and the mover's own): appdata and other
    // cache-only shares never move, so their open files are left out.
    const moverShares = new Set((d.waiting || []).map((w) => w.share));
    const relevant = (f) => (f.by && f.by.mover) || moverShares.has(text(f.rel).split('/')[0]);
    const toggle = (label) => `<span class="mm-link" role="button" tabindex="0" data-cage-toggle>${label}</span>`;
    const turboNote = d.running && d.turbo ? 'turbo write reads every data drive while one is written · ' : '';
    if (!cageAll && (!d.running || !active.length)) {
      $('mm-cage-note').innerHTML = (d.running ? 'waiting for the mover to read or write · ' : 'the mover is idle · ') + toggle('show all ' + d.devices.length);
      $('mm-cage').innerHTML = '<div class="mm-pills">' + d.devices.map((r) => {
        const temp = parseInt(r.temp, 10);
        // Each pill sits in a plain block that carries the gap below it as padding: a margin at a
        // column break can carry over to the top of the next column (Safari), misaligning it.
        return `<div class="mm-pc"><span class="mm-pill ${r.type === 'Parity' ? 'mm-pill-p' : ''}" title="${esc(r.device)}${isNaN(temp) ? ' · spun down' : ''}"><b>${esc(r.name)}</b>${isNaN(temp) ? '—' : temp + '°'}</span></div>`;
      }).join('') + '</div><div class="mm-foot">— = spun down. While the mover runs, the drives it reads and writes show here with their speed and the file being moved.</div>';
      return;
    }
    $('mm-cage-note').innerHTML = turboNote + (cageAll ? toggle('only drives in use') : `only drives in use are shown · ${toggle('show all ' + d.devices.length)}`);
    let html = '<div class="mm-bay mm-head"><span>Drive</span><span>Read / write MB/s</span><span>Busy</span><span>Temp</span><span></span><span>Files</span></div>';
    for (const r of cageAll ? d.devices : active) {
      const full = r.rotational ? HDD_MAX : SSD_MAX;
      const pct = (v) => Math.min(100, v / full * 100).toFixed(1);
      const files = r.writing.map((f) => ({ ...f, w: true })).concat(r.readers).filter(relevant);
      const idle = r.read < 1e6 && r.write < 1e6 && !files.length;
      const file = (f) => f
        ? `${app(f.by)}<span class="mm-file ${f.w ? 'mm-w' : ''}" title="${esc(text(f.rel))}">${f.w ? '✎ ' : ''}${esc(base(f.rel))}</span>`
        : '<span></span><span class="mm-file"></span>';
      const temp = parseInt(r.temp, 10);
      html += `<div class="mm-bay ${idle ? 'mm-idle' : ''} ${r.type === 'Parity' ? 'mm-parity' : ''}">` +
        `<div class="mm-name" title="${esc(r.name)}">${esc(r.name)}<small>${esc(r.device)}</small></div>` +
        `<div class="mm-rw" title="read ${rate(r.read)}, write ${rate(r.write)}">` +
          `<div class="mm-t mm-tr"><i style="width:${pct(r.read)}%"></i></div>` +
          `<div class="mm-t mm-tw"><i style="width:${pct(r.write)}%"></i></div>` +
          `<div class="mm-n"><span class="mm-rv">${mbs(r.read)}</span><span class="mm-wv">${mbs(r.write)}</span></div></div>` +
        `<span class="mm-busy ${r.busy >= 85 ? 'mm-hot' : ''}">${r.busy}%</span>` +
        `<span class="mm-temp ${temp >= 50 ? 'mm-warm' : ''}">${isNaN(temp) ? '—' : temp + '°'}</span>` +
        file(files[0]) + '</div>';
      for (const f of files.slice(1)) html += `<div class="mm-bay"><span></span><span></span><span></span><span></span>${file(f)}</div>`;
    }
    if (!cageAll && resting.length) html += `<div class="mm-foot">${resting.length} more ${resting.length === 1 ? 'drive' : 'drives'} idle: ${resting.map((r) => esc(r.name)).join(' · ')}</div>`;
    $('mm-cage').innerHTML = html;
  }

  // Small files named after a bigger one ("X.mkv.x265-butler.json") ride along as a tag.
  function groupQueue(next, currentRel) {
    const items = [];
    for (const n of next) {
      const parent = items.find((i) => n.rel.startsWith(i.rel + '.')) ||
        (currentRel && n.rel.startsWith(currentRel + '.') ? { rel: currentRel, current: true } : null);
      if (parent && n.size < 1e6) {
        if (parent.current) items.push({ ...n, sidecarOfCurrent: true });
        else parent.extra = (parent.extra || 0) + 1;
        continue;
      }
      items.push({ ...n });
    }
    return items;
  }

  function queue(d) {
    const q = d.queue;
    $('mm-queue').closest('.mm-panel').hidden = !d.running;           // only meaningful during a run
    $('mm-q-note').textContent = q.share ? `${q.share} · in the mover's own order` : '';
    const items = groupQueue(q.next, d.current && d.current.source ? d.current.rel : null);
    const max = Math.max(1, ...items.map((i) => i.size));
    $('mm-queue').innerHTML = items.length
      ? items.map((i) => i.sidecarOfCurrent
        ? `<div class="mm-q"><span class="mm-qt mm-muted" title="${esc(i.rel)}"><span class="mm-tag mm-tag-lead">sidecar</span>${esc(i.rel.slice(d.current.rel.length))} · goes with the file being moved</span><span class="mm-qs">${size(i.size)}</span></div>`
        : `<div class="mm-q"><span class="mm-qt" title="${esc(i.rel)}">${esc(title(i.rel))}${i.extra ? `<span class="mm-tag">+ ${i.extra} small</span>` : ''}</span>` +
          `<span class="mm-qs">${size(i.size)}</span><div class="mm-qbar"><i style="width:${(i.size / max * 100).toFixed(1)}%"></i></div></div>`).join('')
      : `<div class="mm-foot">${d.running ? 'Nothing after this file in this share' : 'The mover is idle. This fills in when it runs.'}</div>`;
    const shown = q.next.length;
    const later = d.waiting.filter((w) => w.share !== q.share && w.files);
    const parts = [];
    if (d.running && q.remainingFiles > shown) parts.push(`then ${q.remainingFiles - shown} more files in ${q.share}`);
    if (d.running && later.length) parts.push('then ' + later.map((w) => `${w.share} (${w.files} files, ${size(w.bytes)})`).join(', '));
    $('mm-q-foot').textContent = parts.join(', ');
  }

  function waiting(d) {
    const total = d.waiting.reduce((a, w) => a + w.bytes, 0) || 1;
    $('mm-waiting').innerHTML = d.waiting.length
      ? d.waiting.map((w) => `<div class="mm-share"><b title="${esc(w.share)}">${esc(w.share)}</b>` +
          `<div class="mm-meter"><i style="width:${(w.bytes / total * 100).toFixed(1)}%"></i></div>` +
          `<span class="mm-v">${size(w.bytes)}</span><small>${w.files} files on ${esc(w.pool)}</small></div>`).join('')
      : '<div class="mm-foot">Nothing waiting on a cache pool.</div>';
    const m = d.memory, vm = m.vm;
    // With byte limits the gauge runs to the hold point; with ratios, to the ratio of RAM is unknown here, so to 2x what is in memory.
    const hold = vm.dirty_bytes || 0, start = vm.dirty_background_bytes || 0;
    const scale = hold || Math.max(m.dirty * 2, 1);
    $('mm-mem-v').textContent = hold ? `${size(m.dirty)} of ${size(hold)}` : size(m.dirty);
    $('mm-mem-bar').style.width = Math.min(100, m.dirty / scale * 100).toFixed(1) + '%';
    const mark = $('mm-mem-mark');
    mark.hidden = !start;
    if (start) mark.style.left = (start / scale * 100).toFixed(1) + '%';
    $('mm-mem-start').textContent = start ? `flushing starts at ${size(start)}` : `flushing starts at ${vm.dirty_background_ratio}% of RAM`;
    $('mm-mem-hold').textContent = hold ? `writers wait at ${size(hold)}` : `writers wait at ${vm.dirty_ratio}% of RAM`;
  }

  function chart(d) {
    const cv = $('mm-chart');
    const w = cv.clientWidth, h = cv.clientHeight || 64;
    if (!w) return;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const cs = getComputedStyle($('mm'));
    const accent = cs.getPropertyValue('--mm-accent').trim(), ink = cs.getPropertyValue('--mm-muted').trim();
    const span = 900, start = d.now - span;
    const bal = !d.running && (d.btrfs || []).find((b) => b.pool);
    $('mm-chart-what').textContent = bal ? `${bal.pool} pool I/O · write, read dashed` : 'array write speed · dashes mark a new file';
    if (bal) return poolChart(g, w, h, cs, accent, ink, d.history, bal.pool, start, span);
    const pts = d.history;
    const top = Math.max(200, Math.ceil(Math.max(0, ...pts.map((p) => p.parity)) / 100) * 100);
    const x = (t) => ((t - start) / span) * (w - 34) + 30;
    const y = (v) => h - 4 - (v / top) * (h - 10);
    g.font = '10px ' + cs.getPropertyValue('--mm-mono'); g.fillStyle = ink; g.globalAlpha = .7;
    g.fillText(String(top), 0, y(top) + 8); g.fillText('0', 0, y(0));
    g.globalAlpha = .25; g.fillRect(30, y(top / 2), w - 34, .5); g.fillRect(30, y(0), w - 34, .5);
    g.globalAlpha = .55; g.strokeStyle = ink; g.lineWidth = 1; g.setLineDash([3, 3]);
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].file && pts[i].file !== pts[i - 1].file) { g.beginPath(); g.moveTo(x(pts[i].t), 2); g.lineTo(x(pts[i].t), h - 4); g.stroke(); }
    }
    g.setLineDash([]); g.globalAlpha = 1;
    if (!pts.length) return;
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, accent); grad.addColorStop(1, 'transparent');
    g.globalAlpha = .3; g.beginPath(); g.moveTo(x(pts[0].t), y(0));
    pts.forEach((p) => g.lineTo(x(p.t), y(p.parity)));
    g.lineTo(x(pts[pts.length - 1].t), y(0)); g.fillStyle = grad; g.fill();
    g.globalAlpha = 1; g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(x(p.t), y(p.parity)) : g.moveTo(x(p.t), y(p.parity))));
    g.strokeStyle = accent; g.lineWidth = 1.5; g.stroke();
    const last = pts[pts.length - 1];
    g.beginPath(); g.arc(x(last.t), y(last.parity), 3, 0, Math.PI * 2); g.fillStyle = accent; g.fill();
  }

  // While a btrfs operation has the mover disabled: the pool's write (filled)
  // and read (dashed) speed over the same 15 min.
  function poolChart(g, w, h, cs, accent, ink, history, pool, start, span) {
    const pts = history.filter((p) => p.pools && p.pools[pool]).map((p) => ({ t: p.t, r: p.pools[pool][0], w: p.pools[pool][1] }));
    const top = Math.max(200, Math.ceil(Math.max(0, ...pts.map((p) => Math.max(p.r, p.w))) / 100) * 100);
    const x = (t) => ((t - start) / span) * (w - 34) + 30;
    const y = (v) => h - 4 - (v / top) * (h - 10);
    g.font = '10px ' + cs.getPropertyValue('--mm-mono'); g.fillStyle = ink; g.globalAlpha = .7;
    g.fillText(String(top), 0, y(top) + 8); g.fillText('0', 0, y(0));
    g.globalAlpha = .25; g.fillRect(30, y(top / 2), w - 34, .5); g.fillRect(30, y(0), w - 34, .5);
    g.globalAlpha = 1;
    if (!pts.length) return;
    const line = (k) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(x(p.t), y(p[k])) : g.moveTo(x(p.t), y(p[k])))); };
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, accent); grad.addColorStop(1, 'transparent');
    g.globalAlpha = .3; line('w'); g.lineTo(x(pts[pts.length - 1].t), y(0)); g.lineTo(x(pts[0].t), y(0)); g.fillStyle = grad; g.fill();
    g.globalAlpha = 1; line('w'); g.strokeStyle = accent; g.lineWidth = 1.5; g.stroke();
    g.globalAlpha = .8; g.setLineDash([3, 3]); line('r'); g.strokeStyle = ink; g.lineWidth = 1.2; g.stroke();
    g.setLineDash([]); g.globalAlpha = 1;
  }

  let last = null;
  async function poll() {
    try {
      const d = await (await fetch(URL, { cache: 'no-store' })).json();
      last = d;
      strip(d); route(d); cage(d); queue(d); waiting(d); chart(d);
      document.dispatchEvent(new CustomEvent('mm:status', { detail: d }));   // for the history below
    } catch (e) {
      const note = $('mm-note');
      note.hidden = false;
      note.textContent = 'Could not read mover status: ' + e.message;
    }
    // Every 2 s while the mover (or a btrfs operation) is working; every 10 s while it is idle,
    // when nothing on the page changes quickly. A hidden tab asks 5 times less often.
    const busy = last && (last.running || (last.btrfs || []).length);
    setTimeout(poll, (busy ? POLL_MS : IDLE_POLL_MS) * (document.hidden ? 5 : 1));
  }
  addEventListener('resize', () => last && chart(last));
  poll();
})();

// Options: a gear in the status strip opens two checkboxes, saved by include/settings.php.
(function () {
  const URL = '/plugins/mover.deck/include/settings.php';
  const facts = document.querySelector('#mm .mm-facts');
  if (!facts) return;

  const wrap = document.createElement('div');
  wrap.className = 'mm-opts';
  wrap.innerHTML =
    '<button type="button" class="mm-gear" aria-expanded="false" aria-controls="mm-opts-pop" title="Options">' +
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/></svg>' +
    '</button>' +
    '<div class="mm-pop" id="mm-opts-pop" role="dialog" aria-label="Mover Deck options" hidden>' +
      '<div class="mm-label">Options</div>' +
      '<label class="mm-opt"><input type="checkbox" id="mm-o-menu"><span>Show <b>Mover</b> in the menu bar' +
        '<small>Off: open it from Settings → Utilities → Mover Deck.</small></span></label>' +
      '<label class="mm-opt"><input type="checkbox" id="mm-o-main"><span>Add a <b>Mover Deck</b> button beside Move on the Main page' +
        '<small>Shown while the array is started.</small></span></label>' +
      '<label class="mm-opt"><input type="checkbox" id="mm-o-notify"><span>Notify me when a run leaves files on the cache' +
        '<small>An unRAID notification, only for what is new, not every night for the same files.</small></span></label>' +
      '<label class="mm-opt"><input type="checkbox" id="mm-o-fix"><span>Fix files left on the cache' +
        '<small>Shows Remove and Replace for files that are also on the array. Every change asks you first. Off: Mover Deck only reports.</small></span></label>' +
      '<label class="mm-opt mm-opt-days"><span></span><span>Keep the history of mover runs for ' +
        '<select id="mm-o-days"><option value="3">3</option><option value="7">7</option><option value="9">9</option><option value="14">14</option><option value="30">30</option></select> days' +
        '<small id="mm-o-where">Kept in appdata, about 20 KB per run.</small></span></label>' +
      '<div class="mm-opt mm-opt-left" id="mm-o-left" hidden><span></span><span><span id="mm-o-left-n"></span> ' +
        '<span class="mm-link" role="button" tabindex="0" id="mm-o-unleave">Show them again</span>' +
        '<small>Files you chose to leave in "Left on the cache".</small></span></div>' +
      '<div class="mm-opt-msg" id="mm-o-msg" role="status"></div>' +
    '</div>';
  facts.appendChild(wrap);

  const gear = wrap.querySelector('.mm-gear');
  const pop = wrap.querySelector('.mm-pop');
  const menu = wrap.querySelector('#mm-o-menu');
  const main = wrap.querySelector('#mm-o-main');
  const msg = wrap.querySelector('#mm-o-msg');
  const days = wrap.querySelector('#mm-o-days');
  const notify = wrap.querySelector('#mm-o-notify');
  const fix = wrap.querySelector('#mm-o-fix');

  const open = (show) => { pop.hidden = !show; gear.setAttribute('aria-expanded', String(show)); };
  gear.addEventListener('click', () => open(pop.hidden));
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') open(false); });

  const show = (s) => { menu.checked = s.menu !== 'no'; main.checked = s.main === 'yes'; days.value = s.days || '9'; notify.checked = s.notify !== 'no'; fix.checked = s.fix === 'yes'; };
  fetch(URL, { cache: 'no-store' }).then((r) => r.json()).then(show).catch(() => { msg.textContent = 'Could not read the options.'; });

  async function save(changed) {
    msg.textContent = 'Saving…';
    const body = new URLSearchParams({ menu: menu.checked ? 'yes' : 'no', main: main.checked ? 'yes' : 'no', days: days.value, notify: notify.checked ? 'yes' : 'no', fix: fix.checked ? 'yes' : 'no' });
    body.append('csrf_token', typeof csrf_token !== 'undefined' ? csrf_token : '');
    try {
      const r = await fetch(URL, { method: 'POST', body });
      const s = await r.json();
      if (!r.ok || s.error) throw new Error(s.error || 'HTTP ' + r.status);
      show(s);
      if (changed === 'menu') {
        // The menu bar is built when a page loads: reload it, leaving the Mover tab if it is now hidden.
        msg.textContent = 'Saved. Updating the menu bar…';
        if (s.menu === 'no' && location.pathname.startsWith('/MoverDeck')) location.href = '/Settings/MoverDeckUtility';
        else location.reload();
      } else {
        msg.textContent = 'Saved.';
      }
    } catch (e) {
      msg.textContent = 'Not saved: ' + e.message;
    }
  }
  menu.addEventListener('change', () => save('menu'));
  main.addEventListener('change', () => save('main'));
  notify.addEventListener('change', () => save('notify'));
  fix.addEventListener('change', () => save('fix').then(() => document.dispatchEvent(new Event('mm:history'))));
  // Items left on purpose in "Left on the cache" (count from the history panel), and the undo.
  const leftRow = wrap.querySelector('#mm-o-left');
  document.addEventListener('mm:onpurpose', (e) => {
    const n = e.detail || 0;
    leftRow.hidden = !n;
    wrap.querySelector('#mm-o-left-n').textContent = n === 1 ? '1 item left on purpose.' : n + ' items left on purpose.';
  });
  const unleave = () => { document.dispatchEvent(new Event('mm:unleave')); msg.textContent = 'Shown again.'; };
  wrap.querySelector('#mm-o-unleave').addEventListener('click', unleave);
  wrap.querySelector('#mm-o-unleave').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); unleave(); } });
  days.addEventListener('change', () => save('days').then(() => document.dispatchEvent(new Event('mm:history'))));
})();

// History: what the mover did, kept for the last days. While it runs: this run's totals, a
// graph of the whole run and the files it has processed so far. While idle: the last run (or
// the one picked in the list) in place of "Nothing moving", the last days at a glance, every
// run, and why files are still waiting on the cache. Runs are recorded by include/recorder.php.
(function () {
  const URL = '/plugins/mover.deck/include/history.php';
  const mm = document.getElementById('mm');
  const route = document.querySelector('#mm .mm-route');
  const main = document.querySelector('#mm .mm-main');
  const side = document.querySelector('#mm .mm-side');
  const waitingList = document.getElementById('mm-waiting');
  const waitingPanel = waitingList && waitingList.closest('.mm-panel');
  const liveCanvas = document.getElementById('mm-chart');
  if (!mm || !route || !main || !side || !waitingPanel || !liveCanvas) return;

  // --- helpers ------------------------------------------------------------------------------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const size = (b) => {
    if (b == null) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
    return (i ? b.toFixed(b < 10 ? 1 : 0) : b) + ' ' + u[i];
  };
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  const hm = (t) => { const d = new Date(t * 1000); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const hms = (t) => { const d = new Date(t * 1000); return hm(t) + ':' + pad(d.getSeconds()); };
  const day = (t) => { const d = new Date(t * 1000); return DOW[d.getDay()] + ' ' + MON[d.getMonth()] + ' ' + d.getDate(); };
  const shortDay = (t) => { const d = new Date(t * 1000); return MON[d.getMonth()] + ' ' + d.getDate(); };
  const clock = (s) => {
    s = Math.max(0, Math.round(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? h + ':' + pad(m) + ':' + pad(s % 60) : m + ':' + pad(s % 60);
  };
  const words = (s) => {
    s = Math.max(0, Math.round(s || 0));
    if (s < 60) return s + ' s';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? h + ' h ' + m + ' min' : m + ' min' + (s % 60 ? ' ' + (s % 60) + ' s' : '');
  };
  const avgOf = (samples) => {
    const w = (samples || []).map((s) => s[1]).filter((v) => v >= 1);
    return w.length ? w.reduce((a, b) => a + b, 0) / w.length : null;
  };
  const TRIGGER = { schedule: 'by the schedule', manual: 'with the Move button', other: 'another way' };
  const TRIGGER_SHORT = { schedule: 'schedule', manual: 'Move button', other: 'other' };
  const RESULT = {
    moved: ['mm-r-ok', 'moved', 'Moved to the array.'],
    exists: ['mm-r-exist', 'on both cache and array', 'The same path is already on an array drive. The mover never overwrites it, so this copy stays on the cache.'],
    skipped: ['mm-r-skip', 'skipped, in use', 'An app had the file open, so the mover left it for the next run.'],
    failed: ['mm-r-fail', 'failed', 'The mover could not move it; the reason is shown.'],
  };
  const el = (tag, cls) => { const e = document.createElement(tag); e.className = cls; return e; };

  // --- the panels, added once ----------------------------------------------------------------
  const thisRun = el('section', 'mm-panel mm-thisrun');
  route.before(thisRun);
  // Shown only when unRAID's mover logging is off: each run's file list comes from that log.
  const logNote = el('section', 'mm-panel mm-lognote');
  logNote.setAttribute('role', 'note');
  logNote.innerHTML = '<b>Mover logging is off.</b> Speed and timing are still recorded, but each run\'s list of files ' +
    '(moved, skipped, failed) and the reasons in <i>Left on the cache</i> come from unRAID\'s mover log. ' +
    'Turn it on in <a href="/Settings/Scheduler">Settings → Scheduler → Mover logging</a>; runs from then on will list their files.';
  logNote.hidden = true;
  thisRun.before(logNote);
  const liveChart = el('div', 'mm-livechart');
  liveCanvas.parentElement.after(liveChart);
  const last = el('section', 'mm-panel mm-last');
  route.after(last);
  const row = el('div', 'mm-hist-row');
  const week = el('section', 'mm-panel mm-week');
  row.append(week);
  last.after(row);
  // Run history and the drive cage share the next row while idle, in the same two columns as
  // the row above (Last days | Waiting on cache).
  const row2 = el('div', 'mm-hist-row');
  const runsPanel = el('section', 'mm-panel mm-runs');
  row2.append(runsPanel);
  row.after(row2);
  // "Left on the cache", right under the last run: shown only while something is stuck.
  const left = el('section', 'mm-panel mm-left');
  last.after(left);
  const cagePanel = document.getElementById('mm-cage').closest('.mm-panel');
  const queuePanel = document.getElementById('mm-queue').closest('.mm-panel');
  // While the mover runs, the same two columns: Drive cage | Waiting on cache, then
  // Just moved | Next up.
  const runRow1 = el('div', 'mm-hist-row');
  const runRow2 = el('div', 'mm-hist-row');
  row2.after(runRow1);
  runRow1.after(runRow2);
  const just = el('section', 'mm-panel mm-just');
  side.prepend(just);
  const why = el('div', 'mm-why');
  waitingList.after(why);
  const view = el('section', 'mm-runview');
  view.id = 'mm-runview';
  mm.append(view);

  // The page redraws its panels every few seconds. So text you select stays selected: a panel is
  // only redrawn when what it shows has changed, and never while you have text selected in it
  // (it catches up once the selection is gone).
  const selectedIn = (node) => {
    const s = document.getSelection();
    return !!(s && !s.isCollapsed && s.rangeCount && node.contains(s.getRangeAt(0).commonAncestorContainer));
  };
  const keepSelection = (node) => {
    if (!node) return;
    let shown = null;                                    // [property, value] last written
    for (const prop of ['innerHTML', 'textContent']) {
      const d = Object.getOwnPropertyDescriptor(prop === 'innerHTML' ? Element.prototype : Node.prototype, prop);
      Object.defineProperty(node, prop, {
        configurable: true,
        get() { return d.get.call(node); },
        set(v) {
          v = String(v);
          if (shown && shown[0] === prop && shown[1] === v) return;
          if (selectedIn(node)) return;
          shown = [prop, v];
          d.set.call(node, v);
        },
      });
    }
  };
  [thisRun, liveChart, last, week, runsPanel, left, just, why].forEach(keepSelection);
  ['mm-r-stats', 'mm-cage', 'mm-cage-note', 'mm-queue', 'mm-waiting'].forEach((id) => keepSelection(document.getElementById(id)));
  [thisRun, last, left, row, row2, runRow1, runRow2, just, view].forEach((p) => { p.hidden = true; });

  let runs = [], daysKept = 9, sel = null, cache = {}, mode = null, status = null, live = null, allFiles = false, still = null, pending = [], plan = null, remeasure = null;
  let leftData = { left: [], comparing: false, onPurpose: 0, fix: 'no' }, leftHas = false, recompare = null;
  const leftOpen = new Set();                       // the "Left on the cache" groups showing their files

  // Running, idle with history, or idle before any run is on record (the original layout).
  function setMode(force) {
    const m = status && status.running ? 'run' : runs.length ? 'idle' : 'plain';
    if (m === mode && !force) return;
    mode = m;
    thisRun.hidden = just.hidden = m !== 'run';
    route.hidden = m === 'idle';
    last.hidden = row.hidden = row2.hidden = m !== 'idle';
    left.hidden = m !== 'idle' || !leftHas;
    runRow1.hidden = runRow2.hidden = m !== 'run';
    why.hidden = m !== 'idle';        // "why still on the cache" is about the last run: idle only
    // Idle: Last days | Waiting on cache, then Run history | Drive cage.
    // Running: Drive cage | Waiting on cache, then Just moved | Next up.
    // Before any run is on record: the original layout (cage left, side column right).
    if (m === 'idle') { row.append(waitingPanel); row2.append(cagePanel); }
    else if (m === 'run') { runRow1.append(cagePanel, waitingPanel); runRow2.append(just, queuePanel); }
    else { main.prepend(cagePanel); side.append(just, queuePanel, waitingPanel); }
    main.hidden = m !== 'plain';
    if (m !== 'run') { liveChart.hidden = true; liveCanvas.parentElement.hidden = false; }
  }

  // --- files per second over a run -------------------------------------------------------------
  // From when each file finished (seconds from the start): the files done in each slice of the
  // run (about 40 slices, 10 s at least), as [middle of the slice, files per second].
  function fileRate(times, length) {
    if (!times || times.length < 2 || length < 20) return [];
    const bin = Math.max(10, Math.round(length / 40));
    const n = Math.ceil(length / bin), count = new Array(n).fill(0);
    times.forEach((t) => { count[Math.min(n - 1, Math.max(0, Math.floor(t / bin)))]++; });
    // The last slice may still be under way: count it only once it is at least half done,
    // so the line doesn't dip at "now" just because the slice isn't over yet.
    return count.map((c, b) => {
      const span = Math.min(bin, length - b * bin);
      return span >= bin / 2 ? [b * bin + span / 2, c / span] : null;
    }).filter(Boolean);
  }
  // Worth drawing when, somewhere in the run, files went by at half a file a second or more:
  // that is when MB/s alone looks idle (many small files) while the mover is busy.
  const showRate = (rate) => rate.length > 1 && Math.max(...rate.map((r) => r[1])) >= 0.5;
  // The top of a chart's scale: the peak plus about 8% headroom, rounded up to a nearby round
  // number (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 x 10^n), so the line fills most of the height and
  // the labels stay readable.
  const niceTop = (v) => {
    const want = Math.max(v, 1e-6) * 1.08, p = Math.pow(10, Math.floor(Math.log10(want)));
    const m = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s * p >= want - 1e-9);
    return +(m * p).toPrecision(3);
  };

  // --- a run's write speed, drawn to one scale (SVG); files per second on a second scale --------
  function speedChart(samples, length, marks, height, rate) {
    if (!samples || samples.length < 2) return '';
    const W = 1000, H = height, top = 6, bot = H - 2, PAD = 10;   // PAD: room above the chart (CSS)
    const at = (yy) => (PAD + yy).toFixed(1) + 'px';            // an SVG y as a position in the box
    const max = niceTop(Math.max(10, ...samples.map((s) => s[1])));   // at least 10 MB/s, so a near-idle run isn't magnified
    const x = (t) => (t / Math.max(1, length)) * W;
    const y = (v) => bot - (v / max) * (bot - top);
    let line = '';
    samples.forEach((s, i) => { line += (i ? 'L' : 'M') + x(s[0]).toFixed(1) + ' ' + y(s[1]).toFixed(1); });
    const end = samples[samples.length - 1];
    const area = line + 'L' + x(end[0]).toFixed(1) + ' ' + bot + 'L' + x(samples[0][0]).toFixed(1) + ' ' + bot + 'Z';
    const grid = [0, max / 2, max].map((v) => `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="mm-c-grid"/>`).join('');
    // A dash where a new file starts, but no closer together than 1/60 of the chart: a run of
    // small files would otherwise fill it with dashes.
    let lastMark = -Infinity;
    const dashes = (marks || []).filter((m) => (m[0] - lastMark >= length / 60 ? ((lastMark = m[0]), true) : false))
      .map((m) => `<line x1="${x(m[0])}" x2="${x(m[0])}" y1="${top}" y2="${bot}" class="mm-c-mark"/>`).join('');
    let files = '', fileScale = '';
    if (rate && showRate(rate)) {
      const rTop = niceTop(Math.max(...rate.map((r) => r[1])));
      const yr = (v) => bot - (v / rTop) * (bot - top);
      const rl = rate.map((r, i) => (i ? 'L' : 'M') + x(r[0]).toFixed(1) + ' ' + yr(r[1]).toFixed(1)).join('');
      // A pale, see-through fill under the line, so where it overlaps the orange both show.
      const ra = rl + 'L' + x(rate[rate.length - 1][0]).toFixed(1) + ' ' + bot + 'L' + x(rate[0][0]).toFixed(1) + ' ' + bot + 'Z';
      files = `<path d="${ra}" class="mm-c-rate-area"/><path d="${rl}" class="mm-c-rate"/>`;
      fileScale = `<span class="mm-c-rmax" style="top:${at(yr(rTop))}">${rTop} files/s</span><span class="mm-c-rmid" style="top:${at(yr(rTop / 2))}">${rTop / 2}</span>`;
    }
    // Scale labels sit just above their reference line (the CSS lifts them by their own height);
    // the box has PAD px of room on top so the top labels fit above the top line.
    return `<div class="mm-c${files ? ' mm-c-has-rate' : ''}"><span class="mm-c-max" style="top:${at(y(max))}">${max} MB/s</span><span class="mm-c-mid" style="top:${at(y(max / 2))}">${max / 2}</span>${fileScale}` +
      `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px" role="img" aria-label="Array write speed${files ? ' and files per second' : ''}">` +
      `${grid}${dashes}<path d="${area}" class="mm-c-area"/><path d="${line}" class="mm-c-line"/>${files}</svg>` +
      // The plot sits between side margins (--gl, --gr) that hold the middle scale labels.
      `<i class="mm-c-dot" style="left:calc(var(--gl) + (100% - var(--gl) - var(--gr)) * ${(x(end[0]) / W).toFixed(4)});top:${at(y(end[1]))}"></i></div>`;
  }
  // The caption under a chart: what the orange area and (when drawn) the dark line are.
  const chartCap = (from, to, rate, extra) => `<div class="mm-chart-cap"><span>${from}</span><span>array write speed${extra || ''}` +
    `${rate && showRate(rate) ? ' · <b class="mm-cap-rate">green line: files per second</b> (right scale)' : ''} · dashes mark a new file</span><span>${to}</span></div>`;

  // --- what happened to a run's files: counts, a split bar and its legend -----------------------
  function stats(t, avg) {
    return '<div class="mm-stats">' +
      `<div><b>${t.moved}</b><span>moved${t.moved && t.movedBytes ? ' · <strong>' + size(t.movedBytes) + '</strong>' : ''}</span></div>` +
      `<div><b>${t.exists}</b><span>on both cache and array</span></div>` +
      `<div><b>${t.skipped}</b><span>skipped, in use</span></div>` +
      (t.failed ? `<div><b class="mm-bad">${t.failed}</b><span>failed</span></div>` : '') +
      `<div><b>${avg ? avg.toFixed(0) + ' MB/s' : '—'}</b><span>average while copying</span></div></div>`;
  }
  function split(t) {
    const n = Math.max(1, t.files);
    const seg = (k) => (t[k] ? `<i class="${RESULT[k][0]}" style="width:${(t[k] / n * 100).toFixed(2)}%" title="${t[k]} ${RESULT[k][1]}"></i>` : '');
    const key = (k) => (t[k] || k !== 'failed' ? `<span title="${esc(RESULT[k][2])}"><i class="${RESULT[k][0]}"></i>${RESULT[k][1]} <b>${t[k]}</b></span>` : '');
    return `<div class="mm-splitbox"><div class="mm-split-head"><span class="mm-label">${t.files} ${t.files === 1 ? 'file' : 'files'} processed</span><span class="mm-muted">what happened to each</span></div>` +
      `<div class="mm-split">${seg('moved')}${seg('exists')}${seg('skipped')}${seg('failed')}</div>` +
      `<div class="mm-legend">${key('moved')}${key('exists')}${key('skipped')}${key('failed')}</div></div>`;
  }
  function recordedNote(r) {
    if (r.recorded === 'log') return 'This run finished before it could be recorded: its files and timing come from the mover\'s log, without a speed graph.';
    if (r.recorded === 'partial') return 'Recording started ' + words(r.recordedFrom - r.start) + ' into the run.';
    return '';
  }

  // The summary of one run: the "Last run" panel, and the top of a run opened in full.
  function summary(r, label, actions) {
    return '<div class="mm-last-grid"><div class="mm-min">' +
        `<div class="mm-label">${esc(label)}</div>` +
        `<div class="mm-when">${esc(day(r.start))} · ${hm(r.start)}</div>` +
        `<div class="mm-muted">${words(r.end - r.start)} · started ${esc(TRIGGER[r.trigger] || 'another way')} · finished ${hms(r.end)}</div>` +
        stats(r.totals, r.avg) + split(r.totals) +
        (actions ? `<div class="mm-actions">${actions}</div>` : '') +
      '</div><div class="mm-sumchart" data-chart="' + esc(r.id) + '"></div></div>' +
      (recordedNote(r) ? `<div class="mm-note-soft">${esc(recordedNote(r))}</div>` : '');
  }
  async function detail(id) {
    if (cache[id]) return cache[id];
    const r = await fetch(URL + '?run=' + encodeURIComponent(id), { cache: 'no-store' });
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error || 'HTTP ' + r.status);
    return (cache[id] = j);
  }
  async function fillChart(box, r) {
    if (!box) return;
    if (r.recorded === 'log') { box.innerHTML = '<div class="mm-c-none">No speed graph: this run finished before it could be recorded.</div>'; return; }
    try {
      const full = await detail(r.id);
      const rate = fileRate((full.files || []).map((f) => f.t - r.start), r.end - r.start);
      box.innerHTML = speedChart(full.samples, r.end - r.start, full.marks, 200, rate) + chartCap(hm(r.start), hm(r.end), rate);
    } catch (e) { box.innerHTML = `<div class="mm-c-none">${esc(e.message)}</div>`; }
  }

  // --- idle: the last run, or the one picked in the list ----------------------------------------
  function renderLast() {
    const r = runs.find((x) => x.id === sel) || runs[0];
    if (!r) { last.innerHTML = ''; return; }
    const latest = r.id === runs[0].id;
    last.innerHTML = summary(r, latest ? 'Last run' : 'Selected run',
      `<span class="mm-btn mm-btn-go" role="button" tabindex="0" data-open="${esc(r.id)}">Open this run →</span>` +
      (latest ? '' : '<span class="mm-link" role="button" tabindex="0" data-select="">Back to the last run</span>'));
    fillChart(last.querySelector('[data-chart]'), r);
  }

  // --- idle: the last days at a glance ----------------------------------------------------------
  function renderWeek() {
    const since = Date.now() / 1000 - daysKept * 86400;
    const list = runs.filter((r) => r.start >= since).slice().reverse();
    if (!list.length) { week.innerHTML = ''; return; }
    // Data per run when sizes are known for each run that moved anything (files moved otherwise).
    const sized = list.every((r) => r.totals.movedBytes > 0 || r.totals.moved === 0);
    const bytes = list.reduce((a, r) => a + r.totals.movedBytes, 0);
    const moved = list.reduce((a, r) => a + r.totals.moved, 0);
    const avgRun = list.reduce((a, r) => a + (r.end - r.start), 0) / list.length;
    const speeds = list.map((r) => r.avg).filter(Boolean);
    const tile = (v, k) => `<div class="mm-tile"><b>${esc(v)}</b><span>${esc(k)}</span></div>`;
    const val = (r) => (sized ? r.totals.movedBytes : r.totals.moved);
    const top = Math.max(1, ...list.map(val));
    // Two charts stacked, each with its own scale: a strip on top with each run's average speed
    // (dots joined by a line: the speed trend; runs taken from the log have none), and below it
    // the bars of data moved per run. Kept apart so they never overlap, whatever the numbers.
    // Sizes in px, matching the CSS: the speed strip, then the bars.
    const n = list.length;
    const fastest = Math.max(0, ...list.map((r) => r.avg || 0));
    const hasSpeed = fastest > 0;
    // The strip's bottom line (speed 0) is also the top of the bar area: one line between them.
    const SP_TOP = 22, SP_H = 50, BARS_TOP = hasSpeed ? SP_TOP + SP_H : 16, BARS_H = hasSpeed ? 110 : 118, BAR = 84;
    const barPct = (r) => Math.max(2, val(r) / top * BAR);
    const step = fastest > 200 ? 100 : fastest > 80 ? 50 : fastest > 30 ? 20 : 10;
    // The fastest dot sits at most 60% up the strip, so its label stays inside it.
    const sTop = Math.max(step, Math.ceil(fastest / 0.6 / step) * step);
    const pts = list.map((r, i) => (r.avg ? [((i + .5) / n) * 1000, 100 - r.avg / sTop * 100, r.avg] : null));
    const line = pts.filter(Boolean).map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
    // The largest bar's value, just above where that bar tops out (no line drawn there).
    const barTop = BARS_TOP + BARS_H * (1 - BAR / 100);
    week.innerHTML = `<h2>Last ${daysKept} days</h2>` +
      '<div class="mm-tiles">' + tile(size(bytes), 'moved') + tile(moved.toLocaleString(), 'files moved') +
        tile(words(avgRun), 'average run') + tile(speeds.length ? (speeds.reduce((a, b) => a + b, 0) / speeds.length).toFixed(0) + ' MB/s' : '—', 'average speed') + '</div>' +
      `<div class="mm-week-chart${hasSpeed ? ' mm-has-speed' : ''}">` +
        (hasSpeed ? `<span class="mm-c-speed" style="top:${SP_TOP - 14}px">${sTop} MB/s</span>` +
          `<span class="mm-c-speed" style="top:${SP_TOP + SP_H - 13}px">0</span><i class="mm-c-base" style="top:${SP_TOP + SP_H}px"></i>` : '') +
        `<span class="mm-c-max" style="top:${(barTop - 14).toFixed(0)}px">${sized ? size(top) : top + ' files'}</span>` +
        '<div class="mm-bars">' +
        list.map((r) => `<div class="mm-bar${r.id === sel ? ' mm-bar-sel' : ''}" role="button" tabindex="0" data-select="${esc(r.id)}" ` +
          `title="${esc(day(r.start) + ' ' + hm(r.start) + ': ' + r.totals.moved + ' files moved' + (r.totals.movedBytes ? ', ' + size(r.totals.movedBytes) : '') + (r.avg ? ', ' + r.avg.toFixed(0) + ' MB/s' : ''))}">` +
          `<i style="height:${barPct(r).toFixed(1)}%"></i><span>${esc(shortDay(r.start))}<br>${sized ? size(r.totals.movedBytes) : r.totals.moved + ' files'}</span></div>`).join('') +
        '</div>' +
        (hasSpeed ? `<div class="mm-week-speed" style="top:${SP_TOP}px;height:${SP_H}px">` +
          `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><path d="${line}"/></svg>` +
          pts.map((p) => (p ? `<i class="mm-week-dot" style="left:${(p[0] / 10).toFixed(2)}%;top:${p[1].toFixed(2)}%" title="average ${p[2].toFixed(0)} MB/s"><b>${p[2].toFixed(0)} MB/s</b></i>` : '')).join('') +
          '</div>' : '') +
      '</div>' +
      `<div class="mm-week-key"><span><i class="mm-key-bar"></i>${sized ? 'data moved per run' : 'files moved per run'}</span>` +
        (hasSpeed ? '<span><i class="mm-key-dot"></i>average speed of the run, top strip (runs taken from the log have none)</span>' : '') + '</div>';
  }

  // --- idle: every run on record ---------------------------------------------------------------
  function renderRuns() {
    if (!runs.length) { runsPanel.innerHTML = ''; return; }
    const longest = Math.max(1, ...runs.map((r) => r.end - r.start));
    runsPanel.innerHTML = `<h2>Run history <span class="mm-muted">kept ${daysKept} days · pick a run to see it above</span></h2>` +
      '<div class="mm-hist"><div class="mm-hrow mm-head"><span>Started</span><span>Length</span><span>Duration</span><span>Moved</span><span>Data</span><span>Speed</span></div>' +
      runs.map((r) => {
        const t = r.totals;
        return `<div class="mm-hrow${r.id === (sel || runs[0].id) ? ' mm-sel' : ''}" role="button" tabindex="0" data-select="${esc(r.id)}">` +
          `<span class="mm-hday">${esc(day(r.start))}<small>${hm(r.start)} · ${esc(TRIGGER_SHORT[r.trigger] || 'other')}${r.recorded === 'log' ? ' · from log' : ''}</small>` +
            // What this run left on the cache, if anything.
            ((t.exists || t.failed || t.skipped) ? '<span class="mm-rtags">' +
              (t.exists ? `<i class="mm-rt mm-rt-both" title="Already on the array, so left on the cache">${t.exists} on array</i>` : '') +
              (t.failed ? `<i class="mm-rt mm-rt-fail" title="The mover couldn't move them">${t.failed} failed</i>` : '') +
              (t.skipped ? `<i class="mm-rt mm-rt-skip" title="In use, so left for the next run">${t.skipped} in use</i>` : '') + '</span>' : '') +
          '</span>' +
          `<span class="mm-num">${clock(r.end - r.start)}</span>` +
          `<span class="mm-dur"><i style="width:${((r.end - r.start) / longest * 100).toFixed(1)}%"></i></span>` +
          `<span class="mm-num">${t.moved} / ${t.files}</span>` +
          `<span class="mm-num">${t.movedBytes ? size(t.movedBytes) : '—'}</span>` +
          `<span class="mm-num">${r.avg ? r.avg.toFixed(0) + ' MB/s' : '—'}</span></div>`;
      }).join('') + '</div>';
  }

  // --- idle: why files are still on the cache (from the last run) ------------------------------
  function renderWhy() {
    const r = runs[0];
    if (!r || !status) { why.innerHTML = ''; return; }
    const waiting = (status.waiting || []).reduce((a, w) => a + w.files, 0);
    // The last run's leftovers that are still on the cache now (checked by history.php).
    const both = still ? still.exists : r.totals.exists, inUse = still ? still.skipped : r.totals.skipped;
    const fresh = Math.max(0, waiting - both - inUse);
    const item = (cls, label, value, tip) => `<div title="${esc(tip)}"><span class="mm-why-k"><i class="${cls}"></i>${label}</span><span class="mm-num">${value}</span></div>`;
    // Name the folders that hold what is waiting (biggest first), e.g. "Media/mysqlbackup/daily".
    const where = fresh && pending.length
      ? '<div class="mm-why-where">' + pending.slice(0, 3).map((p) =>
          `<div><span class="mm-path" title="${esc(p.folder)}">${esc(p.folder)}</span><span class="mm-num">${p.files} files · ${size(p.bytes)}</span></div>`).join('') + '</div>'
      : '';
    why.innerHTML = '<div class="mm-why-list">' +
      item('mm-r-exist', 'On both cache and array, so not moved', both + ' files', RESULT.exists[2]) +
      item('mm-r-skip', 'In use when the mover last ran', inUse + ' files', RESULT.skipped[2]) +
      item('mm-r-new', 'New since the last run', fresh + ' files', 'Added to the cache after the last run started; the next run moves them.') + '</div>' + where +
      `<div class="mm-foot">From the ${esc(day(r.start))} run. A file on both cache and array stays on the cache until one of the two copies is removed. <span class="mm-link" role="button" tabindex="0" data-lguide>Why didn't a file move?</span></div>` +
      renderPlan();
  }

  // --- idle: the next run, and the space on each pool the mover empties -------------------------
  function renderPlan() {
    if (!plan) return '';
    const waitBytes = (status.waiting || []).reduce((a, w) => a + w.bytes, 0);
    const waitFiles = (status.waiting || []).reduce((a, w) => a + w.files, 0);
    let html = '<div class="mm-plan">';

    // When the schedule next starts the mover, and roughly how long it will take: the data at the
    // average speed of the recent runs, plus the in-use check the mover makes on every file
    // (timed on this server by the recorder).
    if (plan.next) {
      const speeds = runs.map((r) => r.avg).filter(Boolean);
      const mbs = speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length : null;
      const est = (mbs ? waitBytes / (mbs * 1048576) : 0) + waitFiles * (plan.checkSec || 0);
      const tip = `The data at ${mbs ? mbs.toFixed(0) + ' MB/s (the recent runs\' average)' : '—'}` +
        (plan.checkSec ? `, plus about ${plan.checkSec} s per file: the mover first checks that no app has the file open` : '');
      // One line: "NEXT RUN  Wed Dec 9 · 03:40   in 9 h 58 min · ≈ 3 min for 1.06 GB, 37 files"
      html += '<div class="mm-plan-when"><span class="mm-label">Next run</span>' +
        `<b>${esc(day(plan.next))} · ${hm(plan.next)}</b>` +
        `<span class="mm-muted">in ${esc(words(plan.next - Date.now() / 1000).replace(/ \d+ s$/, ''))} · ` +
        (waitFiles
          ? `<span title="${esc(tip)}">≈ ${esc(words(est))} for ${size(waitBytes)}, ${waitFiles.toLocaleString()} ${waitFiles === 1 ? 'file' : 'files'}</span>`
          : 'nothing waiting yet') + '</span></div>';
    }

    // Each pool it empties: what stays there for good, what is waiting to move, anything else, free.
    for (const p of plan.pools || []) {
      if (!p.total) continue;
      const stays = p.stays.filter((s) => s.bytes != null);
      const stayBytes = stays.reduce((a, s) => a + s.bytes, 0);
      const wait = (status.waiting || []).filter((w) => w.pool === p.pool).reduce((a, w) => a + w.bytes, 0);
      const other = Math.max(0, p.used - stayBytes - wait);
      const pct = (v) => (v / p.total * 100).toFixed(2) + '%';
      const used = p.used / p.total * 100;
      html += '<div class="mm-pool">' +
        `<div class="mm-pool-head"><b>${esc(p.pool)}</b><span class="mm-num${used >= 80 ? ' mm-bad' : ''}">${size(p.used)} of ${size(p.total)} used · ${used.toFixed(0)}%</span></div>` +
        '<div class="mm-poolbar">' +
          (stayBytes ? `<i class="mm-p-stay" style="width:${pct(stayBytes)}" title="Stays on ${esc(p.pool)}: ${size(stayBytes)}"></i>` : '') +
          (wait ? `<i class="mm-p-wait" style="width:${pct(wait)}" title="Waiting to move: ${size(wait)}"></i>` : '') +
          (other ? `<i class="mm-p-other" style="width:${pct(other)}" title="Other files: ${size(other)}"></i>` : '') +
        '</div>' +
        // The legend names the shares that stay (set to stay on the pool: never moved).
        '<div class="mm-pool-key">' +
          (stays.length ? `<span title="Shares set to stay on ${esc(p.pool)}: the mover never moves them"><i class="mm-p-stay"></i>stays: ` +
            stays.map((s) => `${esc(s.share)} ${size(s.bytes)}`).join(' · ') + '</span>' : '') +
          `<span><i class="mm-p-wait"></i>waiting ${size(wait)}</span>` +
          (other >= 1e9 ? `<span><i class="mm-p-other"></i>other ${size(other)}</span>` : '') +
          `<span><i class="mm-p-free"></i>free ${size(p.free)}</span>` +
        '</div></div>';
    }
    return html + '</div>';
  }

  // --- idle: what the mover left on the cache, and why ------------------------------------------
  // From history.php: the files the recorded runs left on a pool that are still there, each with
  // the reason from its newest run: already on the array (compared with the array copy after each
  // run), couldn't be moved (the mover's own message), or in use 3 runs in a row (with the program
  // that held it); and pool folders the mover will never move (share settings). Files already on
  // the array can be removed or replaced from here when the option is on (history.php action=fix).
  // Every action opens one window that says what will happen and asks first; "Leave it" only stops
  // the mentions.
  const VERDICT = {
    same: ['mm-v-same', 'identical', 'Same size and date on the cache and on the array.'],
    cache: ['mm-v-cache', 'newer on the cache', 'The cache copy was changed after the array copy.'],
    array: ['mm-v-array', 'newer on the array', 'The array copy was changed after the cache copy.'],
    differ: ['mm-v-array', 'same date, different size', 'Same modification time, but the sizes differ.'],
    gone: ['mm-v-gone', 'no longer on the array', 'The array copy is gone, so the next run moves this file.'],
  };
  // The mover's own per-file errors that leave a file on the cache, in plain words.
  const ERROR_HELP = [
    [/no space/i, 'The array drive the mover picked was full. Free some space on it, or check the share\'s included disks and minimum free space. The next run tries again.'],
    [/input\/output/i, 'A read or write error. Check the drive\'s health (SMART) and the system log.'],
    [/read-only/i, 'A drive was read-only, usually after a file system error. Check the array\'s drives.'],
  ];
  // Folders the mover will never move: why, in plain words, from the share's settings.
  const NEVER_WHY = {
    otherpool: (n) => `The share <b>${esc(n.share)}</b> moves from <b>${esc(n.p1)}</b> to the array, so the mover never looks on <b>${esc(n.pool)}</b>.`,
    nopool2: (n) => `The share <b>${esc(n.share)}</b> moves to the pool <b>${esc(n.p2)}</b>, which doesn't exist, so the mover skips it.`,
    case: (n) => `No share is called <b>${esc(n.folder)}</b>, but <b>${esc(n.share)}</b> is: the names differ only in upper/lower case, so the mover never moves this folder.`,
  };
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + 's'}`;
  // The folders a group of files is in, biggest first: "Media/Movies/Rose (2026)" (12 files).
  const folders = (list) => {
    const by = {};
    list.forEach((f) => {
      const p = f.rel.split('/'); p.pop();
      const k = p.slice(0, 3).join('/') || f.rel;
      by[k] = (by[k] || 0) + 1;
    });
    return Object.entries(by).sort((a, b) => b[1] - a[1]);
  };
  const where = (list) => {
    const fs = folders(list);
    return '<div class="mm-l-where">' + fs.slice(0, 3).map(([k, n]) => `<div><span title="${esc(k)}">${esc(k)}/</span><span class="mm-num">${n}</span></div>`).join('') +
      (fs.length > 3 ? `<div class="mm-muted">and ${plural(fs.length - 3, 'more folder')}</div>` : '') + '</div>';
  };
  const stamp = (t) => new Date(t * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const keyOf = (f) => `${f.pool}/${f.rel}`;
  const nameOf = (f) => f.rel.split('/').pop();
  const disksOf = (list) => [...new Set(list.map((f) => f.cmp && f.cmp.disk).filter(Boolean))].join(', ') || 'the array';
  const twoCopies = (f) => {
    const c = f.cmp;
    return c ? `${esc(f.pool)} ${size(c.cs)} · ${stamp(c.cm)}${c.disk ? ` | ${esc(c.disk)} ${size(c.as)} · ${stamp(c.am)}` : ''}` : esc(f.pool);
  };
  const shareLink = (share) => share ? `<a class="mm-btn" href="/Shares/Share?name=${encodeURIComponent(share)}">${esc(share)} share settings</a>` : '';
  const fileList = (key, list, line) => leftOpen.has(key)
    ? '<ul class="mm-l-files">' + list.slice(0, 200).map(line).join('') + (list.length > 200 ? `<li class="mm-muted">… and ${list.length - 200} more</li>` : '') + '</ul>'
    : '';
  const toggle = (key, n) => `<span class="mm-link" role="button" tabindex="0" data-left="${esc(key)}">${leftOpen.has(key) ? 'Hide the files' : 'Show the ' + plural(n, 'file')}</span>`;
  // Each block's footer: Leave on the left, the file list's link on the right.
  const foot = (leave, link) => `<div class="mm-l-foot">${leave || ''}<span>${link || ''}</span></div>`;
  let actions = {};                                  // button id -> what its window offers
  let nextId = 0;
  // A button's label; a file count at the end ("Replace 7") shows as a round badge.
  const btnLabel = (label) => esc(label).replace(/ (\d+)$/, ' <span class="mm-btn-n">$1</span>');
  const actBtn = (spec, label, go) => {
    const id = 'a' + (nextId++);
    actions[id] = spec;
    return `<button type="button" class="mm-btn${go ? ' mm-btn-go' : ''}" data-lact="${id}">${btnLabel(label)}</button>`;
  };
  // The "Leave it" window, the same for every block.
  const leaveSpec = (keys, what) => ({
    kind: 'confirm', title: `Leave ${what} as ${keys.length === 1 ? 'it is' : 'they are'}?`,
    body: `<b>Nothing is changed.</b> Mover Deck stops mentioning ${keys.length === 1 ? 'it' : 'them'} here and in notifications.`,
    small: 'To see them again: the gear at the top, then "Show them again".',
    ok: keys.length === 1 ? 'Leave it' : 'Leave them', run: { action: 'leave', keys },
  });
  // One drive line of the Before/After picture; no date means the copy is gone (crossed out).
  const drv = (where, f, when) => `<div class="mm-win-drv${when == null ? ' mm-win-gone' : ''}"><em>${esc(where)}</em><span class="mm-win-fn">${esc(nameOf(f))}</span>` +
    (when == null ? '' : `<span class="mm-win-when">${esc(stamp(when))}</span>`) + '</div>';
  const leaveBtn = (keys, what) => actBtn(leaveSpec(keys, what), keys.length === 1 ? 'Leave it' : 'Leave them', false);
  let holdersNow = null;                             // {"pool/rel": {who}} from "Check again now"
  let checking = false;

  function renderLeft() {
    const files = leftData.left || [];
    const never = leftData.never || [];
    document.dispatchEvent(new CustomEvent('mm:onpurpose', { detail: leftData.onPurpose || 0 }));
    leftHas = files.length > 0 || never.length > 0;
    left.hidden = mode !== 'idle' || !leftHas;
    if (!leftHas) { left.innerHTML = ''; return; }
    const exists = files.filter((f) => f.result === 'exists');
    const failed = files.filter((f) => f.result === 'failed');
    const inUse = files.filter((f) => f.result === 'skipped');
    const fixOn = leftData.fix === 'yes';
    const blocks = [];
    actions = {};

    if (exists.length) {
      const by = { same: [], cache: [], array: [], gone: [], wait: [] };
      exists.forEach((f) => { const v = f.cmp ? f.cmp.verdict : 'wait'; by[v === 'differ' ? 'array' : v].push(f); });
      const opt = (tagCls, tag, text, button) => `<div class="mm-l-opt"><span class="mm-vtag ${tagCls}">${tag}</span><p>${text}</p>${button || ''}</div>`;
      const listOf = (list) => list.map((f) => ({ name: f.rel, note: size(f.cmp ? f.cmp.cs : null) }));
      let options = '';
      if (by.same.length) {
        const n = by.same.length, d = disksOf(by.same);
        options += opt('mm-v-same', plural(n, 'identical', 'identical'),
          `<b>Remove the cache ${n === 1 ? 'copy' : 'copies'}.</b> Both copies are the same; ${esc(d)} keeps its copy.`,
          fixOn && actBtn({
            kind: 'confirm', title: `Remove ${plural(n, 'file')} from the cache?`,
            body: `${n === 1 ? 'This file is' : 'These files are'} identical on the cache and on <b>${esc(d)}</b>. The cache ${n === 1 ? 'copy is' : 'copies are'} deleted; <b>${esc(d)} keeps ${n === 1 ? 'its copy' : 'their copies'}</b>, so nothing is lost.`,
            files: listOf(by.same),
            small: `Before deleting, Mover Deck reads both copies once to make sure they really match (${d} spins up briefly).`,
            ok: 'Remove ' + n, run: { action: 'fix', op: 'remove', keys: by.same.map(keyOf), done: 'Removed from the cache' },
          }, 'Remove ' + n, true));
      }
      if (by.cache.length) {
        const n = by.cache.length, d = disksOf(by.cache), f0 = by.cache[0];
        options += opt('mm-v-cache', plural(n, 'newer on the cache', 'newer on the cache'),
          `<b>Keep the newer ${n === 1 ? 'copy' : 'copies'}.</b> ${n === 1 ? 'It replaces' : 'They replace'} the older ${n === 1 ? 'one' : 'ones'} on ${esc(d)}, then ${n === 1 ? 'leaves' : 'leave'} the cache.`,
          fixOn && '<span class="mm-l-btns">' + actBtn({
            kind: 'confirm', title: `Replace ${plural(n, 'older file')} on ${d}?`,
            body: `The newer ${n === 1 ? 'copy' : 'copies'} on the cache take the place of the older ${n === 1 ? 'one' : 'ones'} on <b>${esc(d)}</b>, then leave the cache. The folder ends up with one, current copy of each file.`,
            picture: `<div class="mm-win-ba"><div><div class="mm-label">Before</div>${drv('cache', f0, f0.cmp.cm)}${drv(f0.cmp.disk, f0, f0.cmp.am)}</div>` +
              `<div><div class="mm-label">After</div>${drv('cache', f0, null)}${drv(f0.cmp.disk, f0, f0.cmp.cm)}</div></div>`,
            files: n > 1 ? listOf(by.cache) : null,
            warn: `The older versions on ${d} are overwritten and can't be brought back.`,
            small: 'Each file is checked again first, and its new copy is verified byte for byte before the cache copy is removed. If one can\'t be replaced (disk full, for example), it\'s left exactly as it was and listed.',
            ok: 'Replace ' + n, run: { action: 'fix', op: 'replace', keys: by.cache.map(keyOf), done: 'Replaced on the array' },
          }, 'Replace ' + n, true) + actBtn({ kind: 'look', list: by.cache, i: 0 }, 'Look at ' + (n === 1 ? 'it' : 'them'), false) + '</span>');
      }
      if (by.array.length) {
        options += opt('mm-v-array', plural(by.array.length, 'newer on the array', 'newer on the array'),
          '<b>Unusual, so you decide each one:</b> keep the array\'s copy, or the cache\'s.',
          fixOn && actBtn({ kind: 'look', list: by.array, i: 0 }, 'Look at ' + (by.array.length === 1 ? 'it' : 'them'), false));
      }
      if (by.gone.length) options += opt('mm-v-gone', plural(by.gone.length, 'no longer on the array', 'no longer on the array'), 'The array copy is gone, so the next run moves ' + (by.gone.length === 1 ? 'it' : 'them') + '. Nothing to do.');
      if (by.wait.length) options += opt('mm-v-gone', plural(by.wait.length, 'being compared…', 'being compared…'), 'Mover Deck is comparing them with the array (size and date only).');
      blocks.push(`<div class="mm-l-block mm-l-wide"><div class="mm-l-head"><span class="mm-l-n mm-l-both">${exists.length}</span><b>Already on the array</b></div>` +
        '<p>The same files are also on an array drive, and <b>the mover never overwrites</b>, so it leaves these copies on the cache every run. Usually artwork or .nfo files rewritten by a scraper. Each one was compared with its array copy after the last run (size and date).</p>' +
        where(exists) + `<div class="mm-l-opts">${options}</div>` +
        (fixOn ? '' : '<p class="mm-l-hint">To remove or replace these copies from here, turn on <b>Fix files left on the cache</b> in the options (the gear at the top).</p>') +
        foot(leaveBtn(exists.map((f) => 'file:' + keyOf(f)), exists.length === 1 ? 'this file' : `these ${exists.length} files`), toggle('exists', exists.length)) +
        fileList('exists', exists, (f) => {
          const v = f.cmp ? VERDICT[f.cmp.verdict] : null;
          return `<li><span class="mm-l-fn" title="${esc(f.rel)}">${esc(f.rel)}</span><span class="mm-muted">${twoCopies(f)}</span>` +
            (v ? `<span class="mm-vtag ${v[0]}">${v[1]}</span>` : '<span class="mm-vtag mm-v-gone">comparing…</span>') + '</li>';
        }));
    }

    const byError = {};
    failed.forEach((f) => { (byError[f.error || 'Unknown error'] = byError[f.error || 'Unknown error'] || []).push(f); });
    Object.entries(byError).sort((a, b) => b[1].length - a[1].length).forEach(([error, list], i) => {
      const help = (ERROR_HELP.find(([re]) => re.test(error)) || [null, 'This is the mover\'s own message. The next run tries again.'])[1];
      blocks.push(`<div class="mm-l-block"><div class="mm-l-head"><span class="mm-l-n mm-l-fail">${list.length}</span><b>Couldn't be moved: ${esc(error.toLowerCase())}</b></div>` +
        `<p>${esc(help)}</p>` + where(list) +
        foot(leaveBtn(list.map((f) => 'file:' + keyOf(f)), list.length === 1 ? 'this file' : `these ${list.length} files`), toggle('failed' + i, list.length)) +
        fileList('failed' + i, list, (f) => `<li><span class="mm-l-fn" title="${esc(f.rel)}">${esc(f.rel)}</span><span class="mm-muted">${esc(f.pool)}</span></li>`));
    });

    if (inUse.length) {
      const who = (f) => {
        const now = holdersNow && holdersNow[keyOf(f)];
        if (now) return now.who.length ? 'open now in ' + now.who.join(', ') : 'not open right now: the next run should move it';
        return f.who ? (f.who.who.length ? 'held by ' + f.who.who.join(', ') + ' when the mover last ran' : 'nothing held it when the mover finished') : 'not checked yet';
      };
      blocks.push(`<div class="mm-l-block"><div class="mm-l-head"><span class="mm-l-n mm-l-skip">${inUse.length}</span><b>In use, run after run</b></div>` +
        '<p>A program kept these open each time the mover ran (3 runs in a row or more), so they never reach the array. Close or pause that program before the next run, for example let a download finish or stop seeding it.</p>' +
        '<ul class="mm-l-files mm-l-who">' + inUse.slice(0, 10).map((f) => `<li><span class="mm-l-fn" title="${esc(f.rel)}">${esc(nameOf(f))}</span><span class="mm-muted">${esc(who(f))} · ${plural(f.streak, 'run')} in a row</span></li>`).join('') +
          (inUse.length > 10 ? `<li class="mm-muted">… and ${inUse.length - 10} more</li>` : '') + '</ul>' +
        foot(leaveBtn(inUse.map((f) => 'file:' + keyOf(f)), inUse.length === 1 ? 'this file' : `these ${inUse.length} files`),
          `<button type="button" class="mm-btn" data-lholders${checking ? ' disabled' : ''}>${checking ? 'Checking…' : 'Check again now'}</button>`));
    }

    if (never.length) {
      blocks.push(`<div class="mm-l-block mm-l-wide"><div class="mm-l-head"><span class="mm-l-n mm-l-skip">${never.length}</span><b>Files the mover will never move</b></div>` +
        '<p>These shares are set to move from a pool to the array, but these files sit where the mover never looks: on another pool, or in a folder whose name differs in upper/lower case. They usually end up here after a share\'s settings changed, or when an app writes straight to <code>/mnt/&lt;pool&gt;/…</code> instead of <code>/mnt/user/…</code>. The mover\'s log never mentions them.</p>' +
        '<div class="mm-l-opts mm-l-nh">' + never.map((n) => `<div class="mm-l-opt"><div class="mm-l-nh-top"><b class="mm-l-name">${esc(n.folder)}</b> <span class="mm-muted">on ${esc(n.pool)}</span><span class="mm-num">${n.bytes != null ? size(n.bytes) : ''}</span></div>` +
            `<p>${(NEVER_WHY[n.why] || (() => ''))(n)} Move the files where they belong, or change the share's settings.</p>` +
            foot(leaveBtn([`folder:${n.pool}/${n.folder}`], `the folder ${n.folder} on ${n.pool}`), shareLink(n.share)) + '</div>').join('') + '</div>');
    }

    const counts = [];
    if (files.length) counts.push(plural(files.length, 'file') + ' still on the cache');
    if (never.length) counts.push(plural(never.length, 'folder') + ' the mover will never move');
    left.innerHTML = `<h2>Left on the cache <span class="mm-muted">${counts.join(' · ')}</span></h2>` +
      `<div class="mm-l-grid">${blocks.map((b) => b + '</div>').join('')}</div>`;
  }

  // --- the window every action opens ------------------------------------------------------------
  // unRAID pages can't use the browser's own dialogs, so one window inside the page: it says what
  // will happen (and what can't be undone), then shows the progress and the result.
  const shade = el('div', 'mm-shade');
  shade.hidden = true;
  shade.innerHTML = '<div class="mm-win" role="dialog" aria-modal="true" aria-labelledby="mm-win-h"></div>';
  mm.append(shade);
  const win = shade.firstChild;
  let dlg = null;           // the open window: confirm | look | work | result
  let lastFocus = null;
  const IMG = /\.(jpe?g|png|gif|webp|bmp)$/i, TXT = /\.(nfo|txt|srt|sub|ass|ssa|vtt|xml|json|log|ini|cfg|md)$/i;
  const preview = (f, side) => {
    const src = URL + '?preview=' + encodeURIComponent(keyOf(f)) + '&side=' + side;
    if (IMG.test(f.rel)) return `<img class="mm-win-pv" src="${esc(src)}" alt="${side === 'cache' ? 'The cache copy' : 'The array copy'}">`;
    if (TXT.test(f.rel)) return `<pre class="mm-win-pv mm-win-txt" data-wtext="${esc(src)}">Loading…</pre>`;
    return '<div class="mm-win-pv mm-win-none">No preview for this kind of file</div>';
  };
  // "Why didn't a file move?": the usual reasons, most common first (from what people ask on the forum).
  const GUIDE = [
    ['The share isn\'t set to move', 'Shares → the share: <i>Primary storage</i> is the pool, <i>Secondary storage</i> is <i>Array</i>, and the mover action is <i>pool → Array</i>. With no secondary storage, the mover leaves the share alone.'],
    ['It\'s already on the array', 'The mover never overwrites. If the same file is on both, it stays on the cache; it shows under <i>Left on the cache</i>.'],
    ['Something had it open', 'A download still seeding, or a container writing to it. The mover skips open files and tries again next run.'],
    ['An app writes to the pool directly', 'A container mapped to <code>/mnt/cache/…</code> instead of <code>/mnt/user/…</code> can put files in a folder whose name doesn\'t match the share (upper/lower case counts).'],
    ['A Mover Tuning rule held it back', 'If you use the Mover Tuning plugin, its age, size or "% used" rules can keep files on the cache on purpose.'],
    ['The mover hasn\'t run yet', 'Files added after a run started wait for the next one. See <i>Next run</i> at the top of this page.'],
    ['The array drive was full or read-only', 'A full drive, the share\'s split level or minimum free space, or a drive with errors makes the mover fail. It shows under <i>Couldn\'t be moved</i>.'],
    ['Still stuck?', 'Settings → Scheduler → <i>Mover logging</i> on, run the mover, then read <i>Tools → System Log</i> for lines starting with <code>move:</code>.'],
  ];
  const ago = (s) => { s = Math.abs(s); return s < 3600 ? plural(Math.max(1, Math.round(s / 60)), 'minute') : s < 172800 ? plural(Math.round(s / 3600), 'hour') : plural(Math.round(s / 86400), 'day'); };
  const bigger = (a, b) => a === b ? 'the same size' : `${size(Math.abs(a - b))} ${a > b ? 'bigger' : 'smaller'}`;

  function renderDlg() {
    shade.hidden = !dlg;
    if (!dlg) { win.innerHTML = ''; if (lastFocus) lastFocus.focus(); return; }
    const btns = (...b) => `<div class="mm-win-btns">${b.join('')}</div>`;
    const b = (attr, label, go) => `<button type="button" class="mm-btn${go ? ' mm-btn-go' : ''}" ${attr}>${btnLabel(label)}</button>`;
    // Look at them: keep one copy, or leave the file. With "Do the same for all" ticked, each button
    // acts on every file in the window; the orange one is then the side that is newer for most of them.
    const lookButtons = (n, arrayNewer) => {
      const all = dlg.all && n > 1;
      const arrayFirst = all ? dlg.list.filter((f) => f.cmp.am > f.cmp.cm).length * 2 >= n : arrayNewer;
      const keepA = b('data-wkeep="array"', all ? `Keep all array copies` : 'Keep the array copy', arrayFirst);
      const keepC = b('data-wkeep="cache"', all ? `Keep all cache copies` : 'Keep the cache copy', !arrayFirst);
      return btns(...(arrayFirst ? [keepA, keepC] : [keepC, keepA]), b('data-wleave1', all ? 'Leave them' : 'Leave it'), b('data-wclose', 'Cancel')) +
        (n > 1 ? `<label class="mm-win-all"><input type="checkbox" data-wall${dlg.all ? ' checked' : ''}> Do the same for all ${n} files</label>` : '');
    };
    let h = '';
    if (dlg.kind === 'confirm') {
      h = `<h4 id="mm-win-h">${esc(dlg.title)}</h4><p>${dlg.body}</p>` + (dlg.picture || '') +
        (dlg.files && dlg.files.length ? '<ul class="mm-win-list">' + dlg.files.slice(0, 12).map((f) => `<li><span class="mm-win-fn" title="${esc(f.name)}">${esc(f.name)}</span><span class="mm-muted">${esc(f.note || '')}</span></li>`).join('') +
          (dlg.files.length > 12 ? `<li class="mm-muted">… and ${dlg.files.length - 12} more</li>` : '') + '</ul>' : '') +
        (dlg.warn ? `<p class="mm-win-warn">${esc(dlg.warn)}</p>` : '') +
        (dlg.small ? `<p class="mm-win-small">${esc(dlg.small)}</p>` : '') +
        btns(b('data-wok', dlg.ok, true), b('data-wclose', 'Cancel'));
    } else if (dlg.kind === 'work') {
      h = `<h4 id="mm-win-h">${esc(dlg.title)}</h4><p role="status">Working… ${dlg.done} of ${dlg.total} done.</p>`;
    } else if (dlg.kind === 'result') {
      h = `<h4 id="mm-win-h">${esc(dlg.title)}</h4><p class="${dlg.bad ? 'mm-win-warn' : 'mm-win-ok'}" role="status">${esc(dlg.text)}</p>` +
        ((dlg.lines || []).length ? '<ul class="mm-win-list mm-win-lines">' + dlg.lines.slice(0, 50).map((l) => `<li>${esc(l)}</li>`).join('') + '</ul>' : '') +
        btns(b('data-wclose', 'Close', true));
    } else if (dlg.kind === 'look') {
      const n = dlg.list.length, f = dlg.list[dlg.i], c = f.cmp;
      const arrayNewer = c.am > c.cm;
      h = `<div class="mm-win-pager">${n > 1 ? b('data-wprev' + (dlg.i === 0 ? ' disabled' : ''), '‹ Previous') : ''}<span>${dlg.i + 1} of ${n}</span>${n > 1 ? b('data-wnext' + (dlg.i === n - 1 ? ' disabled' : ''), 'Next ›') : ''}</div>` +
        `<h4 id="mm-win-h" class="mm-win-fn">${esc(nameOf(f))}</h4><p class="mm-win-path mm-muted">${esc(f.rel)}</p>` +
        (dlg.flash ? `<p class="mm-win-ok" role="status">${esc(dlg.flash)}</p>` : '') +
        (Math.abs(c.am - c.cm) <= 1
          ? `<p>Both copies have the same date, but <b>different sizes</b> (${size(c.cs)} on the cache, ${size(c.as)} on the array).</p>`
          : `<p>The ${arrayNewer ? 'array' : 'cache'} copy is <b>${ago(c.am - c.cm)} newer</b> and <b>${bigger(arrayNewer ? c.as : c.cs, arrayNewer ? c.cs : c.as)}</b>.</p>`) +
        '<div class="mm-win-pair">' +
          `<div class="mm-win-copy${arrayNewer ? '' : ' mm-win-newer'}"><b>On the cache</b><span>${size(c.cs)} · changed ${esc(stamp(c.cm))}${arrayNewer ? '' : ' (newer)'}</span>${preview(f, 'cache')}</div>` +
          `<div class="mm-win-copy${arrayNewer ? ' mm-win-newer' : ''}"><b>On the array · ${esc(c.disk)}</b><span>${size(c.as)} · changed ${esc(stamp(c.am))}${arrayNewer ? ' (newer)' : ''}</span>${preview(f, 'array')}</div>` +
        '</div>' +
        (dlg.sub
          ? `<div class="mm-win-sub"><p>${dlg.sub.text}</p><p class="mm-win-warn">${esc(dlg.sub.warn)}</p>${btns(b('data-wsubok', dlg.sub.ok, true), b('data-wsubno', 'Back'))}</div>`
          : lookButtons(n, arrayNewer));
    } else if (dlg.kind === 'guide') {
      h = '<h4 id="mm-win-h">Why didn\'t a file move?</h4><p>The mover only moves what a share\'s settings tell it to, and it never overwrites. Check these, most common first:</p>' +
        '<ol class="mm-win-guide">' + GUIDE.map(([t, d]) => `<li><b>${t}</b><span>${d}</span></li>`).join('') + '</ol>' +
        btns(b('data-wclose', 'Close', true));
    }
    win.innerHTML = h;
    win.querySelectorAll('[data-wtext]').forEach(async (pre) => {
      try { const r = await fetch(pre.getAttribute('data-wtext'), { cache: 'no-store' }); pre.textContent = r.ok ? await r.text() : 'No preview for this file.'; }
      catch (e) { pre.textContent = 'No preview for this file.'; }
    });
    const first = win.querySelector('.mm-win-btns button:not([disabled])');
    if (first) first.focus();
  }

  // --- running: this run's totals, its whole graph, and the files it has processed --------------
  function renderLive() {
    if (!live || !live.running || !status || !status.running) return;
    const c = live.counts, p = status.progress;
    const done = p && p.total ? p.total - p.remain : null;
    const avg = avgOf(live.samples);
    // Files finished in the last minute, per second: how busy the mover is even when MB/s is ~0.
    const nowS = Date.now() / 1000 - live.start;
    const recent = (live.times || []).filter((t) => t > nowS - 60).length / Math.min(60, Math.max(1, nowS));
    window.mmFilesPerSec = nowS >= 30 ? recent : 0;   // for the time-left estimate in the top strip
    thisRun.innerHTML = '<div class="mm-thisrun-top"><div class="mm-min"><div class="mm-label">This run</div>' +
        `<div class="mm-big">${c.files} ${c.files === 1 ? 'file' : 'files'} processed${done != null ? ' · ' + size(done) + ' of ' + size(p.total) : ''}</div></div>` +
        '<div class="mm-stats">' +
          `<div><b>${clock(Date.now() / 1000 - live.start)}</b><span>running</span></div>` +
          `<div><b>${avg ? avg.toFixed(0) + ' MB/s' : '—'}</b><span>average</span></div>` +
          `<div title="Files finished in the last minute"><b>${recent >= 10 ? recent.toFixed(0) : recent.toFixed(1)}</b><span>files/s now</span></div>` +
          `<div><b>${c.moved}</b><span>moved</span></div>` +
          `<div><b>${c.exists}</b><span>on both cache and array</span></div>` +
          `<div><b>${c.skipped}</b><span>skipped, in use</span></div>` +
          (c.failed ? `<div><b class="mm-bad">${c.failed}</b><span>failed</span></div>` : '') +
        '</div></div>' +
      (done != null ? `<div class="mm-meter mm-run-meter" title="Data done this run"><i style="width:${Math.min(100, done / p.total * 100).toFixed(1)}%"></i></div>` : '');

    const graph = live.samples && live.samples.length > 1;
    liveCanvas.parentElement.hidden = graph;
    liveChart.hidden = !graph;
    if (graph) {
      const length = Math.max(60, Date.now() / 1000 - live.start);
      const rate = fileRate(live.times, Date.now() / 1000 - live.start);
      liveChart.innerHTML = speedChart(live.samples, length, live.marks, 120, rate) +
        chartCap(hm(live.start) + ' start', 'now', rate, ' for this whole run');
    }

    const files = live.files || [];
    just.innerHTML = '<h2>Just moved <span class="mm-muted">newest first</span></h2>' +
      (files.length ? `<div class="mm-just-list${allFiles ? ' mm-all' : ''}">` + files.map((f) => {
        const k = RESULT[f.result] || RESULT.failed;
        const folder = f.rel.split('/').slice(1, -1).join('/');
        return `<div class="mm-jrow"><span class="mm-jname" title="${esc(f.rel)}">${esc(f.rel.split('/').pop())}</span>` +
          `<span class="mm-res ${k[0]}" title="${esc(k[2])}">${esc(f.error || k[1])}</span>` +
          `<span class="mm-jsub">${esc(folder || f.share)} · ${hms(f.t)}</span></div>`;
      }).join('') + '</div>' : '<div class="mm-foot">Nothing processed yet.</div>') +
      (c.files > 10 ? `<div class="mm-foot">${c.files} files so far · <span class="mm-link" role="button" tabindex="0" data-allfiles>${allFiles ? 'show the newest 10' : 'see all'}</span></div>` : '');
  }
  let liveBusy = false, liveAt = 0;
  async function pollLive(force) {
    if (liveBusy || (!force && Date.now() - liveAt < 4000)) return;
    liveBusy = true;
    try {
      live = await (await fetch(URL + '?live=' + (allFiles ? 'all' : '1'), { cache: 'no-store' })).json();
      liveAt = Date.now();
      renderLive();
    } catch (e) { /* the live view is extra; the dashboard carries on without it */ }
    liveBusy = false;
  }

  // --- one run, opened in full -----------------------------------------------------------------
  async function open(id) {
    mm.classList.add('mm-viewing');
    view.hidden = false;
    view.innerHTML = '<section class="mm-panel"><div class="mm-muted">Loading the run…</div></section>';
    scrollTo({ top: Math.max(0, mm.getBoundingClientRect().top + scrollY - 10) });
    let r;
    try { r = await detail(id); } catch (e) { view.innerHTML = `<section class="mm-panel">${esc(e.message)} <span class="mm-link" role="button" tabindex="0" data-back>Back</span></section>`; return; }
    const t = r.totals;
    const groups = {}, order = [], notMoved = [];
    r.files.forEach((f) => {
      if (f.result !== 'moved') { notMoved.push(f); return; }
      const key = f.rel.split('/').slice(0, -1).slice(0, 3).join('/') || f.rel;   // "Media/Movies/Rose (2026)"
      if (!groups[key]) { groups[key] = []; order.push(key); }
      groups[key].push(f);
    });
    const fileRow = (f) => {
      const k = RESULT[f.result] || RESULT.failed;
      return `<li><span class="mm-muted">${hms(f.t)}</span><span class="mm-fn" title="${esc(f.rel)}">${esc(f.rel.split('/').pop())}</span>` +
        `<span class="mm-num mm-muted">${f.size != null ? size(f.size) : ''}${f.disk ? ' → <b>' + esc(f.disk) + '</b>' : ''}</span>` +
        `<span class="mm-res ${k[0]}" title="${esc(k[2])}">${esc(f.error || k[1])}</span></li>`;
    };
    const group = (title, list, isOpen) => {
      const bytes = list.reduce((a, f) => a + (f.size || 0), 0);
      return `<details class="mm-fgroup"${isOpen ? ' open' : ''}><summary><span><b>${esc(title)}</b> <span class="mm-muted">${list.length} ${list.length === 1 ? 'file' : 'files'}</span></span>` +
        `<span class="mm-num">${bytes ? size(bytes) : ''}</span></summary><ul>` +
        list.slice(0, 300).map(fileRow).join('') + (list.length > 300 ? `<li class="mm-muted">… and ${list.length - 300} more</li>` : '') + '</ul></details>';
    };
    const disks = Object.entries(r.disks || {});
    const diskTop = Math.max(1, ...disks.map((x) => x[1]));
    const where = {};
    r.files.forEach((f) => { if (f.result === 'moved' && f.disk) { const g = f.rel.split('/').slice(0, 3).join('/'); (where[f.disk] = where[f.disk] || {})[g] = 1; } });
    view.innerHTML =
      '<div class="mm-strip mm-run-head"><span class="mm-btn mm-btn-go" role="button" tabindex="0" data-back>← Back to the dashboard</span>' +
        `<div class="mm-title mm-run-title">Run · ${esc(day(r.start))} · ${hm(r.start)}</div>` +
        `<span class="mm-chip ${t.failed ? 'mm-warn' : 'mm-ok'}">${t.failed ? t.failed + ' failed' : 'Finished'}</span>` +
        `<div class="mm-facts"><div class="mm-fact"><b>${clock(r.end - r.start)}</b><span>${hms(r.start)} → ${hms(r.end)}</span></div>` +
          `<div class="mm-fact"><b>${t.movedBytes ? size(t.movedBytes) : t.moved}</b><span>${t.movedBytes ? 'moved · ' + t.moved + ' files' : 'files moved'}</span></div>` +
          `<div class="mm-fact"><b>${r.avg ? r.avg.toFixed(0) + ' MB/s' : '—'}</b><span>${r.peak ? 'average · peak ' + r.peak.toFixed(0) : 'speed not recorded'}</span></div></div></div>` +
      `<section class="mm-panel mm-last">${summary(r, 'This run', '')}</section>` +
      '<div class="mm-main"><section class="mm-panel"><h2>Files <span class="mm-muted">by folder · tap one to open it</span></h2>' +
        (order.length ? order.map((k, i) => group(k, groups[k], i === 0)).join('') : '<div class="mm-muted">Nothing was moved in this run.</div>') +
        (notMoved.length ? group('Not moved', notMoved, false) : '') + '</section>' +
      '<div class="mm-side"><section class="mm-panel"><h2>Where it went</h2>' +
        (disks.length ? disks.map(([dsk, b]) => `<div class="mm-dest"><b>${esc(dsk)}</b><div class="mm-meter"><i style="width:${(b / diskTop * 100).toFixed(1)}%"></i></div>` +
          `<span class="mm-num">${size(b)}</span><small>${esc(Object.keys(where[dsk] || {}).join(' · '))}</small></div>`).join('')
          : `<div class="mm-muted">${t.moved ? 'The drives were not recorded for this run.' : 'Nothing was moved.'}</div>`) + '</section>' +
      '<section class="mm-panel"><h2>Run details</h2><div class="mm-kv">' +
        `<span>Started</span><b>${esc(TRIGGER[r.trigger] || 'another way')}</b>` +
        `<span>Shares</span><b>${esc((r.shares || []).join(', ') || '—')}</b>` +
        `<span>From</span><b>${esc((r.pools || []).join(', ') || '—')}</b>` +
        `<span>Write method</span><b>${r.turbo === true ? 'reconstruct (turbo)' : r.turbo === false ? 'read/modify/write' : '—'}</b>` +
        `<span>Recorded</span><b>${r.recorded === 'full' ? 'the whole run, every 5 s' : r.recorded === 'partial' ? 'from ' + hms(r.recordedFrom) : 'from the mover\'s log'}</b>` +
      '</div></section></div></div>';
    fillChart(view.querySelector('[data-chart]'), r);
  }
  function close() {
    mm.classList.remove('mm-viewing');
    view.hidden = true;
    view.innerHTML = '';
  }

  // --- clicks and keys ---------------------------------------------------------------------------
  function act(target) {
    const b = target.closest('[data-select],[data-open],[data-back],[data-allfiles],[data-left],[data-lact],[data-lholders],[data-lguide]');
    if (!b || !mm.contains(b) || b.disabled || shade.contains(b)) return false;
    if (b.hasAttribute('data-lguide')) { lastFocus = b; dlg = { kind: 'guide' }; renderDlg(); return true; }
    if (b.hasAttribute('data-lact')) {
      const spec = actions[b.getAttribute('data-lact')];
      if (spec) { lastFocus = b; dlg = { ...spec, list: spec.list ? spec.list.slice() : undefined }; renderDlg(); }
      return true;
    }
    if (b.hasAttribute('data-lholders')) { checkHolders(); return true; }
    if (b.hasAttribute('data-left')) {
      const key = b.getAttribute('data-left');
      if (leftOpen.has(key)) leftOpen.delete(key); else leftOpen.add(key);
      renderLeft();
      return true;
    }
    if (b.hasAttribute('data-back')) close();
    else if (b.hasAttribute('data-open')) open(b.getAttribute('data-open'));
    else if (b.hasAttribute('data-allfiles')) { allFiles = !allFiles; pollLive(true); }
    else {
      sel = b.getAttribute('data-select') || (runs[0] && runs[0].id);
      renderLast(); renderRuns(); renderWeek();
      last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    return true;
  }

  // The window's buttons.
  const closeDlg = () => { if (dlg && dlg.kind === 'work') return; dlg = null; renderDlg(); };
  shade.addEventListener('click', (e) => {
    if (e.target === shade) { closeDlg(); return; }
    const b = e.target.closest('button');
    if (!b || b.disabled || !dlg) return;
    if (b.hasAttribute('data-wclose')) closeDlg();
    else if (b.hasAttribute('data-wok') && dlg.run) runAction(dlg.run, dlg.title);
    else if (b.hasAttribute('data-wprev')) { dlg.i = Math.max(0, dlg.i - 1); dlg.sub = null; dlg.flash = null; renderDlg(); }
    else if (b.hasAttribute('data-wnext')) { dlg.i = Math.min(dlg.list.length - 1, dlg.i + 1); dlg.sub = null; dlg.flash = null; renderDlg(); }
    else if (b.hasAttribute('data-wsubno')) { dlg.sub = null; renderDlg(); }
    else if (b.hasAttribute('data-wkeep') && dlg.all && dlg.list.length > 1) {
      const n = dlg.list.length, d = esc(disksOf(dlg.list));
      const cacheNewer = dlg.list.filter((f) => f.cmp.cm > f.cmp.am).length, arrayNewer = dlg.list.filter((f) => f.cmp.am > f.cmp.cm).length;
      const some = (k) => k === n ? ' (all of them the newer ones)' : k ? ` (${k} of them the newer ${k === 1 ? 'one' : 'ones'})` : '';
      dlg.sub = b.getAttribute('data-wkeep') === 'array'
        ? { op: 'keeparray', all: true, done: 'Kept the array copies', ok: `Yes, keep all ${n} array copies`, text: `Delete the cache copies of all ${n} files? Their copies on <b>${d}</b> stay.`, warn: `The cache copies${some(cacheNewer)} are deleted and can't be brought back.` }
        : { op: 'replace', all: true, done: 'Kept the cache copies', ok: `Yes, keep all ${n} cache copies`, text: `Put the cache copies of all ${n} files in place of the ones on <b>${d}</b>, then remove them from the cache?`, warn: `The copies on ${disksOf(dlg.list)}${some(arrayNewer)} are overwritten and can't be brought back.` };
      renderDlg();
    } else if (b.hasAttribute('data-wkeep')) {
      const f = dlg.list[dlg.i], disk = f.cmp.disk, name = esc(nameOf(f));
      dlg.sub = b.getAttribute('data-wkeep') === 'array'
        ? { op: 'keeparray', ok: 'Yes, keep the array copy', text: `Delete the cache copy of <b class="mm-win-fn">${name}</b>? The copy on <b>${esc(disk)}</b> stays.`, warn: `The cache copy${f.cmp.cm > f.cmp.am ? ', the newer one,' : ''} is deleted and can't be brought back.` }
        : { op: 'replace', ok: 'Yes, keep the cache copy', text: `Put the cache copy of <b class="mm-win-fn">${name}</b> in place of the one on <b>${esc(disk)}</b>, then remove it from the cache?`, warn: `The copy on ${disk}${f.cmp.am > f.cmp.cm ? ', the newer one,' : ''} is overwritten and can't be brought back.` };
      renderDlg();
    } else if (b.hasAttribute('data-wsubok') && dlg.sub.all) {
      runAction({ action: 'fix', op: dlg.sub.op, keys: dlg.list.map(keyOf), done: dlg.sub.done }, dlg.sub.op === 'keeparray' ? 'Keeping the array copies' : 'Keeping the cache copies');
    } else if (b.hasAttribute('data-wsubok')) lookAction({ action: 'fix', op: dlg.sub.op });
    else if (b.hasAttribute('data-wleave1') && dlg.all && dlg.list.length > 1) runAction({ action: 'leave', keys: dlg.list.map((f) => 'file:' + keyOf(f)) });
    else if (b.hasAttribute('data-wleave1')) lookAction({ action: 'leave' });
  });
  // "Do the same for all": switches the buttons (and drops a half-made choice).
  shade.addEventListener('change', (e) => {
    if (!e.target.matches('[data-wall]') || !dlg) return;
    dlg.all = e.target.checked;
    dlg.sub = null;
    renderDlg();
    const box = win.querySelector('[data-wall]');
    if (box) box.focus();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dlg) { e.preventDefault(); closeDlg(); } });

  const post = (fields) => {
    const body = new URLSearchParams(fields);
    body.append('csrf_token', typeof csrf_token !== 'undefined' ? csrf_token : '');
    return fetch(URL, { method: 'POST', body });
  };
  // Remove or replace: the server works for about 20 s per request and hands back what it didn't
  // reach, so the page asks again until every file is done. Returns {done, failed, lines, error}.
  async function fix(op, keys, onProgress) {
    let done = 0, failed = 0, lines = [], error = '';
    while (keys.length) {
      try {
        const j = await (await post({ action: 'fix', op, keys: JSON.stringify(keys) })).json();
        if (j.error) { error = j.error; break; }
        done += j.done || 0; failed += j.failed || 0; lines = lines.concat(j.lines || []);
        const rest = j.remaining || [];
        if (rest.length && rest.length >= keys.length) { error = 'It stopped making progress; try again in a moment.'; break; }
        keys = rest;
        if (onProgress) onProgress(done + failed);
      } catch (e) { error = 'The server didn\'t answer: ' + e.message; break; }
    }
    return { done, failed, lines, error };
  }
  // The window's main button: run it, show the progress, then the result.
  async function runAction(run, title) {
    if (run.action === 'leave') {
      try { await post({ action: 'leave', keys: JSON.stringify(run.keys) }); } catch (e) { /* shown again on the next load */ }
      dlg = null; renderDlg(); load();
      return;
    }
    dlg = { kind: 'work', title, done: 0, total: run.keys.length };
    renderDlg();
    const r = await fix(run.op, run.keys, (n) => { dlg.done = n; renderDlg(); });
    dlg = { kind: 'result', title: run.done || title, bad: !!r.error || r.failed > 0, lines: r.lines,
      text: r.error || (r.failed ? `${plural(r.done, 'file')} done; ${r.failed} left exactly as ${r.failed === 1 ? 'it was' : 'they were'} (see why below).` : `Done: ${plural(r.done, 'file')}.`) };
    renderDlg();
    load();
  }
  // "Look at it": keep one copy, or leave the file; then on to the next one (or the result).
  async function lookAction(run) {
    const f = dlg.list[dlg.i], key = keyOf(f);
    let msg;
    if (run.action === 'leave') {
      try { await post({ action: 'leave', keys: JSON.stringify(['file:' + key]) }); msg = `Left ${nameOf(f)} as it is.`; } catch (e) { msg = 'Not saved: ' + e.message; }
    } else {
      const r = await fix(run.op, [key]);
      msg = r.error || (r.lines[0] || '').replace(/^[^:]*: /, nameOf(f) + ': ');
      if (r.error || r.failed) { dlg.sub = null; dlg.flash = msg; renderDlg(); return; }
    }
    dlg.list.splice(dlg.i, 1);
    load();
    if (!dlg.list.length) { dlg = { kind: 'result', title: 'All done', text: msg, lines: [] }; renderDlg(); return; }
    dlg.i = Math.min(dlg.i, dlg.list.length - 1);
    dlg.sub = null;
    dlg.flash = msg;
    renderDlg();
  }
  // "Check again now": which programs hold the in-use files open right now.
  async function checkHolders() {
    if (checking) return;
    checking = true;
    renderLeft();
    try { holdersNow = await (await fetch(URL + '?holders=1', { cache: 'no-store' })).json(); } catch (e) { holdersNow = null; }
    checking = false;
    renderLeft();
  }
  document.addEventListener('mm:unleave', async () => {
    try { await post({ action: 'unleave' }); } catch (e) { /* nothing to undo */ }
    load();
  });
  mm.addEventListener('click', (e) => act(e.target));
  mm.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"]') && act(e.target)) e.preventDefault();
  });

  // --- keeping it current --------------------------------------------------------------------------
  async function load() {
    try {
      const j = await (await fetch(URL, { cache: 'no-store' })).json();
      const ids = (j.runs || []).map((r) => r.id).join();
      const changed = ids !== runs.map((r) => r.id).join() || j.days !== daysKept;
      runs = j.runs || [];
      daysKept = j.days || 9;
      still = j.still || null;
      pending = j.pending || [];
      plan = { next: j.next || null, pools: j.pools || [], checkSec: j.checkSec || null };
      leftData = { left: j.left || [], never: j.never || [], comparing: !!j.comparing, onPurpose: j.onPurpose || 0, fix: j.fix || 'no' };
      logNote.hidden = j.logging !== false;   // only when the server says logging is off
      // A comparison is being made in the background (a few seconds): show it when it's done.
      if (j.comparing && !recompare) recompare = setTimeout(() => { recompare = null; load(); }, 15000);
      // The shares' sizes were measured over 5 minutes ago: the server is measuring them again
      // now, in the background; ask once more when that should be done.
      if (!j.measured || j.measured < Date.now() / 1000 - 300) {
        if (!remeasure) remeasure = setTimeout(() => { remeasure = null; load(); }, 12000);
      }
      if (!runs.some((r) => r.id === sel)) sel = runs.length ? runs[0].id : null;
      if (changed) { cache = {}; renderLast(); renderWeek(); renderRuns(); }
      renderWhy();
      renderLeft();
      setMode(changed);
    } catch (e) { /* the history is extra: the live dashboard carries on without it */ }
  }
  let askedPid = null, wasRunning = false;
  document.addEventListener('mm:status', (e) => {
    status = e.detail;
    setMode(false);
    if (status.running) {
      // The mover is running and the page is open: make sure the recorder is on, once per run.
      if (status.pid !== askedPid) {
        askedPid = status.pid;
        const body = new URLSearchParams({ action: 'record', trigger: 'page' });
        body.append('csrf_token', typeof csrf_token !== 'undefined' ? csrf_token : '');
        fetch(URL, { method: 'POST', body }).catch(() => {});
      }
      pollLive(false);
    } else {
      renderWhy();
      if (wasRunning) setTimeout(load, 8000);                     // a run just finished: show it
    }
    wasRunning = status.running;
  });
  document.addEventListener('mm:history', load);
  load();
  setInterval(() => { if (!document.hidden) load(); }, 60000);
})();
