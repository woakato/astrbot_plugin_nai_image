/* pages/sources.js — 数据源与索引状态。所有数字来自 sources/stats/list 三个接口。 */

import { $, esc, fmtBytes, fmtCount, fmtTime, icon, adaptLabel } from '../dom.js';
import * as store from '../store.js';
import { state } from '../store.js';
import { emptyState } from '../ui.js';

export function renderSources() {
  const host = $('#content');
  if (!host) return;
  const stats = state.stats || {};
  const sources = state.sources || [];
  const scan = state.scan || { running: false, last: {} };
  const totalBytes = Number(stats.bytes) || 0;

  const overview = `
    <div class="overview-strip">
      <div class="overview-cell is-accent">
        <span class="k">Total Assets</span>
        <div class="v">${fmtCount(stats.total ?? 0)}<small>items</small></div>
        <span class="sub">${esc(fmtBytes(totalBytes))} indexed</span>
      </div>
      <div class="overview-cell is-ok">
        <span class="k">SFW</span>
        <div class="v">${fmtCount(stats.sfw ?? 0)}</div>
        <span class="sub">${percent(stats.sfw, stats.total)} of library</span>
      </div>
      <div class="overview-cell">
        <span class="k">Sensitive</span>
        <div class="v">${fmtCount(stats.nsfw ?? 0)}</div>
        <span class="sub">${percent(stats.nsfw, stats.total)} of library</span>
      </div>
      <div class="overview-cell">
        <span class="k">Thumb Cache</span>
        <div class="v">${esc(fmtBytes(stats.cache_bytes ?? 0))}</div>
        <span class="sub">${percent(stats.cache_bytes, totalBytes || 1)} of index</span>
      </div>
      <div class="overview-cell">
        <span class="k">Trash</span>
        <div class="v">${fmtCount(stats.deleted ?? 0)}</div>
        <span class="sub">soft deleted, recoverable</span>
      </div>
    </div>`;

  if (sources.length === 0) {
    host.innerHTML =
      overview +
      emptyState({
        code: '—',
        title: '尚未登记数据源',
        desc: '在 AstrBot 的插件配置里启用 NAI 生图来源，或添加一个目录路径（extra_dirs），然后重新扫描。',
        hint: 'PLUGIN CONFIG / SOURCES',
        actions: `<button class="btn is-primary" type="button" data-act="reindex">立即扫描</button>`,
      });
    return;
  }

  const cards = sources.map((source) => sourceCard(source, scan)).join('');

  const scanSection = renderScanSummary(scan);

  host.innerHTML = `
    ${overview}
    <div class="section-head">
      <span class="idx">01</span>
      <h2>数据源</h2>
      <span class="en">Sources</span>
      <span class="fill"></span>
      <span class="counter"><span>共</span><b>${sources.length}</b><span>个来源</span></span>
    </div>
    <div class="source-list">${cards}</div>
    ${scanSection}
  `;
}

function sourceCard(source, scan) {
  const last = (scan.last && scan.last[source.name]) || null;
  const adapter = String(source.adapter || 'directory');
  const enabled = Number(source.enabled) !== 0;
  const result = last && !last.error
    ? `<div class="scan-result">
         <div class="facts">
           <span>SEEN <b>${last.seen ?? 0}</b></span>
           <span>ADDED <b>${last.added ?? 0}</b></span>
           <span>UPDATED <b>${last.updated ?? 0}</b></span>
           <span>SKIPPED <b>${last.skipped ?? 0}</b></span>
           <span>ERRORS <b>${last.errors ?? 0}</b></span>
           <span>${last.elapsed ?? 0}s</span>
         </div>
       </div>`
    : last?.error
      ? `<div class="scan-result"><div class="facts"><span class="u-err">扫描失败：${esc(last.error)}</span></div></div>`
      : '';

  return `
    <article class="source-card">
      <div class="glyph" aria-hidden="true">${esc(adapter === 'nai' ? 'NAI' : 'DIR')}</div>
      <div class="body">
        <div class="name">
          ${esc(source.name)}
          <span class="badge ${enabled ? 'is-ok' : 'is-quiet'}">${enabled ? '启用' : '停用'}</span>
          <span class="badge is-quiet">${adaptLabel(adapter)}</span>
        </div>
        <div class="path" title="${esc(source.root)}">${esc(source.root)}</div>
        <div class="facts">
          <span>ASSETS <b>${fmtCount(source.count ?? 0)}</b></span>
          <span>ADAPTER <b>${esc(adapter)}</b></span>
          <span>LAST SCAN <b>${source.last_scan ? esc(fmtTime(source.last_scan)) : '—'}</b></span>
          <span>ID <b>${source.id}</b></span>
        </div>
        ${result}
      </div>
      <div class="side">
        <span class="badge ${state.filters.source === source.id ? 'is-accent' : 'is-quiet'}">
          ${state.filters.source === source.id ? '筛选中' : '全部来源'}
        </span>
        <div class="actions">
          <button class="btn is-sm" type="button" data-act="filter-source" data-id="${source.id}">
            ${icon('filter')}只看此源
          </button>
        </div>
      </div>
    </article>`;
}

function renderScanSummary(scan) {
  const names = Object.keys(scan.last || {});
  if (names.length === 0) return '';
  const rows = names
    .map((name) => {
      const row = scan.last[name] || {};
      return `
        <tr>
          <td>${esc(name)}</td>
          <td class="cell-num">${row.seen ?? 0}</td>
          <td class="cell-num">${row.added ?? 0}</td>
          <td class="cell-num">${row.updated ?? 0}</td>
          <td class="cell-num">${row.skipped ?? 0}</td>
          <td class="cell-num ${row.errors ? 'u-err' : ''}">${row.errors ?? 0}</td>
          <td class="cell-dim">${row.elapsed ?? 0}s</td>
        </tr>`;
    })
    .join('');

  return `
    <div class="section-head" style="margin-top:var(--sp-6)">
      <span class="idx">02</span>
      <h2>最近一次扫描</h2>
      <span class="en">Last Scan</span>
      <span class="fill"></span>
      ${scan.running ? `<span class="badge is-accent"><i class="status-dot is-live"></i>进行中</span>` : `<span class="badge is-quiet">已结束</span>`}
    </div>
    ${scan.running ? `<div class="progress is-live" style="margin-bottom:var(--sp-3)"><i style="--v:66%"></i></div>` : ''}
    <table class="table">
      <thead>
        <tr>
          <th>来源</th>
          <th>发现</th>
          <th>新增</th>
          <th>更新</th>
          <th>跳过</th>
          <th>错误</th>
          <th>耗时</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function percent(value, total) {
  const v = Number(value) || 0;
  const t = Number(total) || 0;
  if (t <= 0) return '0%';
  return `${((v / t) * 100).toFixed(1)}%`;
}

