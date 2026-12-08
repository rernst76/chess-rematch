/** First-visit setup page (spec §3 "Pairing, not accounts"). Self-contained: no external assets. */
export const SETUP_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rematch setup</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 36rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.5rem; }
  button { font: inherit; padding: .5rem 1rem; cursor: pointer; }
  code { display: block; word-break: break-all; background: #f2f2f2; padding: .75rem; border-radius: 4px; font-size: 1.05rem; }
  .warn { background: #fff4e5; border-left: 4px solid #e8a33d; padding: .5rem .75rem; }
  [hidden] { display: none; }
</style>
</head>
<body>
<h1>Set up Rematch</h1>
<p class="warn">This instance isn't paired yet. Until you pair it, anyone who opens this page can claim it, so do it now.</p>
<p>Pairing creates a secret that the capture extension and the review app use to talk to this server.</p>
<button id="pair">Create pairing secret</button>
<div id="done" hidden>
  <p><strong>Paired.</strong> Your pairing secret, shown only this once:</p>
  <code id="secret"></code>
  <p><button id="copy">Copy</button></p>
  <p>Paste it into the extension's options page along with this page's address. Store it in your password manager now. There is no recovery: if you lose it, the only way back in is to wipe this instance's data and pair again.</p>
</div>
<p id="error" class="warn" hidden></p>
<script>
  const pair = document.getElementById('pair');
  const error = document.getElementById('error');
  pair.addEventListener('click', async () => {
    pair.disabled = true;
    error.hidden = true;
    const res = await fetch('/api/setup', { method: 'POST' });
    if (res.status === 201) {
      const { secret } = await res.json();
      document.getElementById('secret').textContent = secret;
      document.getElementById('done').hidden = false;
      pair.hidden = true;
    } else if (res.status === 409) {
      error.textContent = 'This instance is already paired. If that was not you, redeploy and pair again straight away.';
      error.hidden = false;
    } else {
      error.textContent = 'Setup failed (HTTP ' + res.status + '). Try again.';
      error.hidden = false;
      pair.disabled = false;
    }
  });
  document.getElementById('copy').addEventListener('click', () => {
    navigator.clipboard.writeText(document.getElementById('secret').textContent);
  });
</script>
</body>
</html>
`;

export const PAIRED_PAGE = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Rematch</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; max-width: 36rem; margin: 3rem auto; padding: 0 1rem;">
<h1>Rematch</h1>
<p>This instance is paired. The review app will be served here in a later release.</p>
</body>
</html>
`;
