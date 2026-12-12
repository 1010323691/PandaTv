// 服务端版登录 / 首次设置密码页：独立的小页面，不依赖前端打包产物，未登录时也能打开。
export function loginPage(setup: boolean): string {
  const title = setup ? '设置访问密码' : '登录 Panda'
  const hint = setup
    ? '首次使用，请设置网页访问密码（至少 6 位）。之后在其他设备打开时输入这个密码即可。'
    : '请输入访问密码。'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#0e0d0b" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<title>${title}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; background: #0e0d0b; color: #efeae2;
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif; }
  body { display: grid; place-items: center; min-height: 100vh; min-height: 100dvh;
    padding: max(24px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom)); }
  main { width: 100%; max-width: 360px; }
  img { width: 56px; height: 56px; border-radius: 14px; display: block; margin-bottom: 20px; }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 6px; }
  p { margin: 0 0 24px; color: rgb(239 234 226 / 0.7); font-size: 14px; }
  label { display: block; font-size: 13px; color: rgb(239 234 226 / 0.7); margin: 0 0 6px; }
  input { width: 100%; height: 46px; padding: 0 14px; border-radius: 10px; border: 1px solid #35322f;
    background: #151412; color: #efeae2; font-size: 16px; outline: none; margin-bottom: 14px; }
  input:focus { border-color: #79d4a1; }
  button { width: 100%; height: 46px; border: 0; border-radius: 10px; background: #79d4a1; color: #0e0d0b;
    font-size: 16px; font-weight: 600; cursor: pointer; margin-top: 4px; }
  button:disabled { opacity: .6; cursor: default; }
  .error { min-height: 20px; color: #ef7d6b; font-size: 13px; margin-top: 12px; }
</style>
</head>
<body>
<main>
  <img src="/apple-touch-icon.png" alt="" onerror="this.remove()" />
  <h1>${title}</h1>
  <p>${hint}</p>
  <form id="form" autocomplete="on">
    <label for="password">访问密码</label>
    <input id="password" name="password" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}" required minlength="${setup ? 6 : 1}" autofocus />
    ${setup ? '<label for="confirm">再次输入</label><input id="confirm" type="password" autocomplete="new-password" required minlength="6" />' : ''}
    <button id="submit" type="submit">${setup ? '保存并进入' : '登录'}</button>
    <div class="error" id="error" role="alert"></div>
  </form>
</main>
<script>
  const form = document.getElementById('form')
  const error = document.getElementById('error')
  const submit = document.getElementById('submit')
  form.addEventListener('submit', async event => {
    event.preventDefault()
    error.textContent = ''
    const password = document.getElementById('password').value
    const confirm = document.getElementById('confirm')
    if (confirm && confirm.value !== password) { error.textContent = '两次输入的密码不一致'; return }
    submit.disabled = true
    try {
      const res = await fetch('/api/auth/${setup ? 'setup' : 'login'}', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
      })
      if (res.ok) { location.replace('/'); return }
      const data = await res.json().catch(() => ({}))
      error.textContent = data.error || '登录失败（' + res.status + '）'
    } catch { error.textContent = '无法连接服务器' }
    finally { submit.disabled = false }
  })
</script>
</body>
</html>`
}
