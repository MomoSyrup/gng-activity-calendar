(function () {
  'use strict';
  var button = document.getElementById('p4-sync-button');
  var status = document.getElementById('p4-sync-status');
  var busy = false;
  function time(value) { return value ? new Date(value).toLocaleString() : '尚无记录'; }
  function render(data) {
    var labels = { idle: '等待首次同步', queued: '已排队，等待电脑上的同步代理', running: '正在读取和校验 P4 配置', success: '已同步', failed: '同步失败' };
    status.textContent = !data.enabled ? '同步代理尚未配置' :
      (labels[data.status] || data.status) + '；代理' + (data.agentOnline ? '在线' : '离线（检查电脑及网络）') +
      '；最近成功检查：' + time(data.lastSuccessAt) +
      (data.active ? '；当前版本 CL ' + data.active.change + '；数据更新：' + time(data.active.activatedAt) : '') +
      (data.error ? '；' + data.error : '');
    button.disabled = busy || !data.enabled || ['queued', 'running'].includes(data.status) || button.dataset.allowed !== 'true';
  }
  async function refresh() {
    try {
      var response = await fetch('/api/p4-sync');
      if (response.ok) render(await response.json());
    } catch (_) { status.textContent = '无法获取同步状态，请检查网络'; }
  }
  button.addEventListener('click', async function () {
    busy = true; button.disabled = true;
    try {
      var response = await fetch('/api/p4-sync', { method: 'POST' });
      var data = await response.json();
      if (!response.ok) throw new Error(data.error || '提交失败');
      render(data);
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; await refresh(); }
  });
  window.GngP4Sync = { refresh: refresh };
  refresh(); setInterval(refresh, 10000);
})();
