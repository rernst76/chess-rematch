const form = document.getElementById('cfg');
const statusEl = document.getElementById('status');
let lastReport = null;

// Restore saved inputs.
chrome.storage.local.get('cfg').then(({ cfg }) => {
  if (!cfg) return;
  for (const [k, v] of Object.entries(cfg)) {
    const el = form.elements[k];
    if (el && k !== 'mode' && k !== 'rewriteOrigin') el.value = v;
  }
  form.elements.rewriteOrigin.checked = cfg.rewriteOrigin === 'on';
  if (cfg.mode) form.querySelector(`input[name=mode][value="${cfg.mode}"]`).checked = true;
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const cfg = Object.fromEntries(new FormData(form).entries());
  for (const k of Object.keys(cfg)) cfg[k] = cfg[k].trim();
  await chrome.storage.local.set({ cfg });
  statusEl.textContent = 'Running… (~10 s)';
  form.querySelector('button').disabled = true;
  const res = await chrome.runtime.sendMessage({ type: 'run', cfg });
  form.querySelector('button').disabled = false;
  if (res?.error || !res?.report) {
    statusEl.textContent = 'Error: ' + (res?.error ?? 'no response');
    return;
  }
  statusEl.textContent = res.report.allOk ? 'Done: all steps OK' : 'Done: some steps failed';
  render(res.report);
});

function render(report) {
  lastReport = report;
  document.getElementById('results').hidden = false;
  const tbody = document.querySelector('#steps tbody');
  tbody.replaceChildren();
  for (const s of report.steps) {
    const tr = document.createElement('tr');
    const cls = s.skipped ? 'skip' : s.ok ? 'ok' : 'bad';
    const status = s.skipped ? 'skipped' : s.error ? 'error' : `${s.status}${s.cloudflareChallenge ? ' (Cloudflare challenge)' : ''}`;
    const detail = s.skipped ?? s.error ?? JSON.stringify(s.summary ?? { contentType: s.contentType, bytes: s.bytes, head: s.head });
    for (const [text, c] of [[s.name, ''], [status, cls], [detail, '']]) {
      const td = document.createElement('td');
      td.textContent = text;
      if (c) td.className = c;
      tr.append(td);
    }
    tbody.append(tr);
  }
  document.getElementById('findings').textContent = JSON.stringify(
    { mode: report.mode, rewriteOrigin: report.rewriteOrigin, findings: report.findings },
    null,
    2,
  );
}

function download(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

document.getElementById('dlReport').onclick = () => {
  const { fixtures, ...rest } = lastReport;
  download(`rematch-spike-report-${lastReport.mode}${lastReport.rewriteOrigin ? '-origin' : ''}.json`, rest);
};
document.getElementById('dlFixtures').onclick = () =>
  download('rematch-spike-fixtures.json', lastReport.fixtures);
