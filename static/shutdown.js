/* 关闭服务：停掉后端，并尽量关掉当前窗口。
   app.py 用 Chrome/Edge 的 --app 模式打开页面时 window.close() 有效；
   普通标签页里浏览器不允许脚本关窗口，会留下「服务已关闭」的提示页。 */
(function () {
  function shutdown() {
    if (!confirm("关闭本地服务？关闭后页面将无法继续使用。")) return;

    const finish = () => {
      document.body.innerHTML = [
        '<div style="height:100vh;display:flex;flex-direction:column;gap:14px;',
        'align-items:center;justify-content:center;background:#080a0e;',
        "color:#8b94a7;font:15px/1.7 'Segoe UI','Microsoft YaHei',sans-serif\">",
        '<div style="font-size:20px;color:#dfe5f0">服务已关闭</div>',
        '<div>后端进程已退出，可以关闭这个页面了。</div>',
        '<button id="shutdown-close" style="padding:8px 20px;border-radius:8px;',
        'border:1px solid #3a5b8c;background:#26364f;color:#cfe0ff;font-size:13px;',
        'cursor:pointer">关闭窗口</button>',
        '<div style="font-size:12px;color:#5c667a">如果按钮无效，请按 Ctrl+W 关闭</div>',
        '</div>',
      ].join("");

      const close = () => { try { window.close(); } catch (e) { /* ignore */ } };
      const btn = document.getElementById("shutdown-close");
      if (btn) btn.addEventListener("click", close);
      setTimeout(close, 400);
    };

    fetch("/api/shutdown", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => {}).then(finish);
  }

  window.ComicPackShutdown = shutdown;
})();
