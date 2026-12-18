/**
 * 实习/租房通勤雷达 - 页面交互
 *
 * 职责：
 *   1. 读取左侧输入与偏好，调用 AmapAdapter 获取候选片区数据；
 *   2. 调用 CommuteScoring 计算评分并排序；
 *   3. 渲染片区卡片、详情拆解与最多 3 个片区的横向对比。
 *
 * 说明：本文件不读取、不保存任何高德 Key；是否需要真实接口由 AmapAdapter 根据 config.js 判断。
 */
(function () {
  'use strict';

  const Scoring = window.CommuteScoring;
  const Adapter = window.AmapAdapter;
  const MapModel = window.CommuteMapModel;

  const MAX_COMPARE = 3;
  const DEFAULT_MAX_COMMUTE = 45;
  const DEFAULT_SORT = 'score';
  const DEFAULT_DESTINATION = (Adapter && Adapter.DEFAULT_DESTINATION_NAME) || '西安邮电大学长安校区';

  const SAMPLE_BANNER = '示例数据模式：当前未配置高德 Key。页面中的通勤时间、换乘、步行、POI 密度分与租金区间均为内置演示数值，不代表真实高德结果或真实租金。';
  const LIVE_BANNER_SESSION = '高德实时模式：已读取到本浏览器会话临时填入的 Key（只存当前会话，关标签页即清除，不进仓库）。通勤与 POI 将调用高德 Web 服务；候选片区仍以内置 8 个西安片区为种子，租金区间仍为示例数据。';
  const LIVE_BANNER_CONFIG = '高德实时模式：已读取到 config.js 中的 Key（仅本地使用，请勿把真实 Key 写入被跟踪的 config.js 提交）。通勤与 POI 将调用高德 Web 服务；候选片区仍以内置 8 个西安片区为种子，租金区间仍为示例数据。';

  const state = {
    destination: DEFAULT_DESTINATION,
    maxCommute: DEFAULT_MAX_COMMUTE,
    weights: Object.assign({}, (Scoring && Scoring.DEFAULT_WEIGHTS) || { commute: 5, convenience: 3, rent: 2 }),
    sortBy: DEFAULT_SORT,
    status: 'loading', // loading | ready | error
    error: '',
    areas: [],
    evaluated: [],
    evaluatedById: new Map(),
    selectedId: null,
    compareIds: [],
    destinationInfo: null,
    loadFailures: []
  };

  let refs = null;
  let requestSeq = 0;
  let noticeTimer = null;

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtScore(value) {
    const rounded = Math.round(Number(value) * 10) / 10;
    if (!Number.isFinite(rounded)) return '0';
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function clampNumber(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function getMode() {
    return Adapter.getMode();
  }

  function subwayMetersText(item) {
    const meters = item.commute.subwayMeters;
    const estimated = Boolean(item.area && item.area.subwayEstimated);
    return meters + ' 米' + (estimated ? '（估算）' : '');
  }

  /* ------------------------------------------------------------------ */
  /* 模式与提示                                                          */
  /* ------------------------------------------------------------------ */

  function renderMode() {
    const mode = getMode();
    refs.modeBadge.textContent = mode.label;
    refs.modeBadge.classList.toggle('mode-sample', !mode.hasKey);
    refs.modeBadge.classList.toggle('mode-live', mode.hasKey);
    const keySource = Adapter.getKeySource ? Adapter.getKeySource() : 'config';
    refs.modeBanner.textContent = mode.hasKey
      ? (keySource === 'session' ? LIVE_BANNER_SESSION : LIVE_BANNER_CONFIG)
      : SAMPLE_BANNER;
    refs.modeBanner.classList.toggle('banner-sample', !mode.hasKey);
    refs.modeBanner.classList.toggle('banner-live', mode.hasKey);

    if (mode.hasKey) {
      refs.destinationHint.textContent = '将调用高德地理编码解析地址；候选片区仍以内置 8 个西安片区为种子。';
      refs.controlDataNote.textContent = '高德实时模式：通勤与 POI 调用高德 Web 服务；候选片区仍是内置 8 个西安种子，租金区间仍为示例。';
    } else {
      refs.destinationHint.textContent = '示例模式不解析真实地址，统一按内置目的地计算。';
      refs.controlDataNote.textContent = '示例数据模式：通勤、换乘、步行、POI 密度分、租金区间全部为内置演示数值。';
    }
  }

  function showNotice(text) {
    if (!refs || !refs.notice) return;
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (!text) {
      refs.notice.textContent = '';
      refs.notice.classList.remove('is-visible');
      return;
    }
    refs.notice.textContent = text;
    refs.notice.classList.add('is-visible');
    noticeTimer = setTimeout(function () {
      refs.notice.textContent = '';
      refs.notice.classList.remove('is-visible');
      noticeTimer = null;
    }, 3200);
  }

  /* ------------------------------------------------------------------ */
  /* 数据加载                                                            */
  /* ------------------------------------------------------------------ */

  async function loadData() {
    requestSeq += 1;
    const seq = requestSeq;
    state.status = 'loading';
    state.error = '';
    state.loadFailures = [];
    renderMode();
    render();

    // 第一步：解析目的地。解析失败属于全局错误（没有目的地就无法规划任何片区）。
    let destination;
    try {
      destination = await Adapter.geocode(state.destination);
    } catch (error) {
      if (seq !== requestSeq) return;
      state.status = 'error';
      state.error = (error && error.message) ? error.message : '解析目的地失败';
      state.areas = [];
      state.evaluated = [];
      state.evaluatedById = new Map();
      state.destinationInfo = null;
      state.loadFailures = [];
      render();
      return;
    }
    if (seq !== requestSeq) return;

    // 第二步：并发池（最多 6 个片区同时在飞）+ allSettled 语义批量评估片区。
    // 单个片区失败不清空整页，其余片区仍正常评分；只有全部失败才进入整页错误态。
    const result = await Adapter.loadCandidateAreas(destination);
    if (seq !== requestSeq) return;

    const resolved = result.resolved;
    const failures = result.failures || [];

    if (!resolved.length) {
      state.status = 'error';
      state.error = failures.length
        ? '所有 ' + failures.length + ' 个候选片区的数据加载都失败：' +
          (failures[0] && failures[0].error && failures[0].error.message ? failures[0].error.message : '未知错误')
        : '没有可用的候选片区数据';
      state.areas = [];
      state.evaluated = [];
      state.evaluatedById = new Map();
      state.destinationInfo = null;
      state.loadFailures = failures;
      render();
      return;
    }

    state.destinationInfo = destination;
    state.areas = resolved;
    state.loadFailures = failures;
    state.compareIds = state.compareIds.filter(function (id) {
      return resolved.some(function (area) { return area.id === id; });
    });
    if (state.selectedId && !resolved.some(function (area) { return area.id === state.selectedId; })) {
      state.selectedId = null;
    }
    state.status = 'ready';
    if (failures.length) {
      showNotice(failures.length + ' 个片区加载失败（' +
        failures.map(function (item) { return item.name; }).join('、') +
        '），已在列表中标注，其余片区正常评分。');
    }
    recompute();
  }

  function recompute() {
    state.evaluated = Scoring.rankAreas(state.areas, {
      maxCommute: state.maxCommute,
      weights: state.weights,
      sortBy: state.sortBy
    });
    state.evaluatedById = new Map(state.evaluated.map(function (item) {
      return [item.id, item];
    }));
    if (!state.selectedId || !state.evaluatedById.has(state.selectedId)) {
      state.selectedId = state.evaluated.length ? state.evaluated[0].id : null;
    }
    render();
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：顶部摘要                                                      */
  /* ------------------------------------------------------------------ */

  function renderSummary() {
    if (state.status === 'loading') {
      refs.destinationSummary.textContent = '正在通过数据适配层加载地理编码、公交通勤与周边 POI 数据…';
      refs.listMeta.textContent = '';
      return;
    }
    if (state.status === 'error') {
      refs.destinationSummary.textContent = '数据加载失败，请查看下方提示。';
      refs.listMeta.textContent = '';
      return;
    }

    const info = state.destinationInfo;
    const mode = getMode();
    const inputText = (state.destination || '').trim() || '（未填写）';

    if (info) {
      if (!mode.hasKey) {
        const sameAsSample = inputText === info.name || inputText === info.address;
        refs.destinationSummary.textContent = sameAsSample
          ? '目的地输入：' + inputText + ' · 示例数据模式，按内置示例目的地计算'
          : '目的地输入：' + inputText + ' · 示例模式未解析该地址，仍按内置示例目的地「' + info.name + '」计算';
      } else {
        refs.destinationSummary.textContent = '目的地：' + info.name +
          (info.city ? '（' + info.city + '）' : '') + ' · 高德地理编码结果';
      }
    } else {
      refs.destinationSummary.textContent = '';
    }

    const pct = Scoring.weightPercentages(state.weights);
    const failNote = (state.loadFailures && state.loadFailures.length)
      ? ' · ' + state.loadFailures.length + ' 个片区加载失败' : '';
    refs.listMeta.textContent = '共 ' + state.evaluated.length + ' 个候选片区' + failNote + ' · 通勤上限 ' +
      state.maxCommute + ' 分钟 · 权重：通勤 ' + pct.commute + '% / 生活便利 ' +
      pct.convenience + '% / 租金友好 ' + pct.rent + '%';
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：片区卡片列表                                                  */
  /* ------------------------------------------------------------------ */

  function metricHtml(label, value, unit) {
    return '<div class="metric">' +
      '<span class="metric-value">' + value + '<small>' + unit + '</small></span>' +
      '<span class="metric-label">' + label + '</span>' +
      '</div>';
  }

  function cardHtml(item) {
    const id = escapeHtml(item.id);
    const inCompare = state.compareIds.indexOf(item.id) >= 0;
    const selected = state.selectedId === item.id;
    const c = item.commute;
    const cardClass = ['area-card'];
    if (selected) cardClass.push('is-selected');
    if (item.overLimit) cardClass.push('is-over');
    if (inCompare) cardClass.push('in-compare');

    const tags = [];
    if (item.overLimit) {
      tags.push('<span class="tag tag-warn">超出上限 ' + fmtScore(item.overBy) + ' 分钟</span>');
    }
    if (item.dataSource === 'sample') {
      tags.push('<span class="tag tag-sample">示例数据</span>');
    } else {
      tags.push('<span class="tag tag-live">高德接口数据</span>');
    }
    if (selected) {
      tags.push('<span class="tag tag-ok">当前查看</span>');
    }

    return '<article class="' + cardClass.join(' ') + '" data-id="' + id + '">' +
      '<div class="card-top">' +
        '<div class="card-title-wrap">' +
          '<div class="card-title-line">' +
            '<span class="rank">#' + item.rank + '</span>' +
            '<h3 class="area-name">' + escapeHtml(item.name) + '</h3>' +
          '</div>' +
          '<div class="tag-row">' + tags.join('') + '</div>' +
        '</div>' +
        '<div class="score-box">' +
          '<span class="score-num">' + fmtScore(item.score) + '</span>' +
          '<span class="score-denom">综合分 / 100</span>' +
        '</div>' +
      '</div>' +
      '<div class="card-metrics">' +
        metricHtml('公交通勤', c.minutes, '分钟') +
        metricHtml('换乘次数', c.transfers, '次') +
        metricHtml('步行距离', c.walkMeters, '米') +
        metricHtml('地铁站距离', c.subwayMeters, '米') +
        metricHtml('生活便利', fmtScore(item.convenience.score), '分') +
      '</div>' +
      '<div class="card-rent"><span>租金参考</span><strong>' + item.rent.min + '–' + item.rent.max +
        ' 元/月</strong><span class="tag tag-sample">示例</span></div>' +
      '<p class="card-reason">' + escapeHtml(item.reason) + '</p>' +
      '<div class="card-actions">' +
        '<div class="card-action-buttons">' +
          '<button type="button" class="btn btn-sm ' + (inCompare ? 'btn-ghost' : 'btn-secondary') +
            '" data-action="compare" data-id="' + id + '" aria-pressed="' + (inCompare ? 'true' : 'false') + '">' +
            (inCompare ? '移出对比' : '加入对比') + '</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-action="detail" data-id="' + id + '">查看详情</button>' +
        '</div>' +
        '<span class="card-hint">点击卡片也可查看详情</span>' +
      '</div>' +
    '</article>';
  }

  function failureCardHtml(failure) {
    const message = (failure.error && failure.error.message) ? failure.error.message : '未知错误';
    return '<article class="area-card is-failed" data-failed-id="' + escapeHtml(failure.id) + '">' +
      '<div class="card-top">' +
        '<div class="card-title-wrap">' +
          '<div class="card-title-line"><h3 class="area-name">' + escapeHtml(failure.name) + '</h3></div>' +
          '<div class="tag-row"><span class="tag tag-warn">加载失败</span></div>' +
        '</div>' +
      '</div>' +
      '<p class="card-reason">该片区通勤/POI 数据加载失败：' + escapeHtml(message) + '</p>' +
      '<div class="card-actions">' +
        '<div class="card-action-buttons">' +
          '<button type="button" class="btn btn-sm btn-primary" data-action="retry">重新加载全部</button>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  function renderList() {
    if (state.status === 'loading') {
      refs.areaList.innerHTML = '<div class="state-box"><strong>正在加载候选片区…</strong>' +
        '正在通过数据适配层读取地理编码、公交通勤与周边 POI 数据。</div>';
      return;
    }
    if (state.status === 'error') {
      refs.areaList.innerHTML = '<div class="state-box error"><strong>数据加载失败</strong>' +
        escapeHtml(state.error) +
        '<div class="state-actions"><button type="button" class="btn btn-sm btn-primary" data-action="retry">重试</button></div>' +
        '</div>';
      return;
    }
    const cards = state.evaluated.map(cardHtml).join('');
    const failureCards = (state.loadFailures || []).map(failureCardHtml).join('');
    if (!cards && !failureCards) {
      refs.areaList.innerHTML = '<div class="state-box">当前条件下没有候选片区。</div>';
      return;
    }
    refs.areaList.innerHTML = cards + failureCards;
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：片区详情                                                      */
  /* ------------------------------------------------------------------ */

  function breakdownRow(label, score, note) {
    const width = clampNumber(Number(score) || 0, 0, 100).toFixed(1);
    return '<div class="breakdown-item">' +
      '<div class="breakdown-head">' +
        '<span class="breakdown-label">' + label + '</span>' +
        '<span class="breakdown-score">' + fmtScore(score) + ' 分</span>' +
      '</div>' +
      '<div class="bar"><span style="width:' + width + '%"></span></div>' +
      '<p class="breakdown-note">' + escapeHtml(note) + '</p>' +
    '</div>';
  }

  function renderDetail() {
    if (state.status === 'loading') {
      refs.detailContent.innerHTML = '<div class="empty-state">正在加载片区详情…</div>';
      return;
    }
    if (state.status === 'error') {
      refs.detailContent.innerHTML = '<div class="empty-state">数据加载失败，暂无详情。</div>';
      return;
    }

    const item = state.selectedId ? state.evaluatedById.get(state.selectedId) : null;
    if (!item) {
      refs.detailContent.innerHTML = '<div class="empty-state">还没有可查看的片区。点击中间片区的卡片或「查看详情」，这里会展示评分拆解、通勤与生活配套明细。</div>';
      return;
    }

    const c = item.commute;
    const conv = item.convenience;
    const rent = item.rent;
    const poi = conv.parts;
    const pct = Scoring.weightPercentages(item.weights);
    const inCompare = state.compareIds.indexOf(item.id) >= 0;
    const mode = getMode();
    const poiLabel = mode.hasKey
      ? '生活 POI 密度分（高德数量映射，阈值未校准）'
      : '生活 POI 密度分（示例）';

    const tags = [];
    if (item.overLimit) {
      tags.push('<span class="tag tag-warn">超出通勤上限 ' + fmtScore(item.overBy) + ' 分钟</span>');
    } else {
      tags.push('<span class="tag tag-ok">通勤在上限内</span>');
    }
    tags.push(item.dataSource === 'sample'
      ? '<span class="tag tag-sample">示例数据</span>'
      : '<span class="tag tag-live">高德接口数据</span>');

    const formulaText = '综合分 = 通勤 ' + fmtScore(c.score) + '×' + pct.commute + '% + 生活便利 ' +
      fmtScore(conv.score) + '×' + pct.convenience + '% + 租金友好 ' + fmtScore(rent.score) +
      '×' + pct.rent + '% = ' + fmtScore(item.baseScore);
    const overText = item.overLimit
      ? '<p class="warn-text">通勤 ' + c.minutes + ' 分钟超出上限 ' + c.limit +
        ' 分钟：综合分按 70% 降权并封顶 55 分，' + fmtScore(item.baseScore) + ' → ' + fmtScore(item.score) + '。</p>'
      : '';

    refs.detailContent.innerHTML =
      '<div class="detail-head">' +
        '<div>' +
          '<p class="eyebrow">当前查看</p>' +
          '<h3 class="detail-title">' + escapeHtml(item.name) + '</h3>' +
          '<div class="tag-row">' + tags.join('') + '</div>' +
        '</div>' +
        '<div class="score-badge"><strong>' + fmtScore(item.score) + '</strong><span>/ 100 综合分</span></div>' +
      '</div>' +
      '<p class="detail-reason">' + escapeHtml(item.reason) + '</p>' +
      '<div class="breakdown" aria-label="评分拆解">' +
        breakdownRow('通勤分', c.score,
          '时间分 ' + fmtScore(c.timeScore) + ' - 换乘扣分 ' + fmtScore(c.transferPenalty) +
          ' - 接驳扣分 ' + fmtScore(c.accessPenalty)) +
        breakdownRow('生活便利分', conv.score, '餐饮 35% / 超市 25% / 医院 15% / 公园 25%') +
        breakdownRow('租金友好分', rent.score,
          '月租中位数 ' + fmtScore(rent.mid) + ' 元，按 800–2800 元示例区间映射（越低越高）') +
      '</div>' +
      '<dl class="detail-grid">' +
        '<div><dt>公交通勤</dt><dd>' + c.minutes + ' 分钟</dd></div>' +
        '<div><dt>换乘次数</dt><dd>' + c.transfers + ' 次</dd></div>' +
        '<div><dt>步行距离</dt><dd>' + c.walkMeters + ' 米</dd></div>' +
        '<div><dt>地铁站距离</dt><dd>' + subwayMetersText(item) + '</dd></div>' +
        '<div><dt>生活便利分</dt><dd>' + fmtScore(conv.score) + ' 分</dd></div>' +
        '<div><dt>租金参考</dt><dd>' + rent.min + '–' + rent.max + ' 元/月 <span class="tag tag-sample">示例</span></dd></div>' +
        '<div class="detail-grid-wide"><dt>' + poiLabel + '</dt><dd>餐饮 ' + poi.food +
          ' · 超市 ' + poi.market + ' · 医院 ' + poi.hospital + ' · 公园 ' + poi.park + '</dd></div>' +
      '</dl>' +
      '<div class="formula-box">' +
        '<p><strong>评分口径：</strong>' + formulaText + '</p>' +
        overText +
      '</div>' +
      '<div class="detail-actions">' +
        '<button type="button" class="btn ' + (inCompare ? 'btn-ghost' : 'btn-primary') +
          '" data-action="compare" data-id="' + escapeHtml(item.id) +
          '" aria-pressed="' + (inCompare ? 'true' : 'false') + '">' +
          (inCompare ? '移出对比' : '加入对比') + '</button>' +
      '</div>';
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：片区对比                                                      */
  /* ------------------------------------------------------------------ */

  function renderCompare() {
    if (state.status === 'loading') {
      refs.compareContent.innerHTML = '<div class="empty-state">正在加载片区对比…</div>';
      return;
    }
    if (state.status === 'error') {
      refs.compareContent.innerHTML = '<div class="empty-state">数据加载失败，暂无可对比的片区。</div>';
      return;
    }

    const items = state.compareIds.map(function (id) {
      return state.evaluatedById.get(id);
    }).filter(Boolean);

    if (!items.length) {
      refs.compareContent.innerHTML = '<div class="empty-state">还没有选择对比片区。<br>在片区卡片或详情中点击「加入对比」，最多同时对比 3 个。</div>';
      return;
    }

    const headerCells = items.map(function (item) {
      const id = escapeHtml(item.id);
      const name = escapeHtml(item.name);
      return '<th scope="col">' +
        '<div class="compare-col-head">' +
          '<span>' + name + '</span>' +
          '<button type="button" class="icon-btn" data-action="remove-compare" data-id="' + id +
            '" aria-label="移除 ' + name + '">×</button>' +
        '</div>' +
      '</th>';
    }).join('');

    const rowDefs = [
      ['综合评分', function (item) { return '<strong>' + fmtScore(item.score) + '</strong>'; }],
      ['是否超上限', function (item) {
        return item.overLimit
          ? '<span class="tag tag-warn">超出 ' + fmtScore(item.overBy) + ' 分钟</span>'
          : '<span class="tag tag-ok">未超出</span>';
      }],
      ['公交通勤', function (item) { return item.commute.minutes + ' 分钟'; }],
      ['换乘次数', function (item) { return item.commute.transfers + ' 次'; }],
      ['步行距离', function (item) { return item.commute.walkMeters + ' 米'; }],
      ['地铁站距离', function (item) { return subwayMetersText(item); }],
      ['生活便利分', function (item) { return fmtScore(item.convenience.score) + ' 分'; }],
      ['租金参考', function (item) {
        return item.rent.min + '–' + item.rent.max + ' 元/月<br><span class="tag tag-sample">示例</span>';
      }],
      ['推荐理由', function (item) {
        return '<span class="compare-reason">' + escapeHtml(item.reason) + '</span>';
      }]
    ];

    const bodyRows = rowDefs.map(function (row) {
      const label = row[0];
      const cellFn = row[1];
      return '<tr><th scope="row">' + label + '</th>' +
        items.map(function (item) { return '<td>' + cellFn(item) + '</td>'; }).join('') +
        '</tr>';
    }).join('');

    const tableMinWidth = Math.max(200, 84 + items.length * 132);
    const hint = items.length < 2 ? '已选 ' + items.length + '/3，再添加 1 个片区即可横向对比。' : '已选 ' + items.length + '/3。';

    refs.compareContent.innerHTML =
      '<div class="compare-head">' +
        '<p class="section-sub">' + hint + '</p>' +
        '<button type="button" class="btn btn-sm btn-ghost" data-action="clear-compare">清空</button>' +
      '</div>' +
      '<div class="table-wrap">' +
        '<table class="compare-table" style="min-width:' + tableMinWidth + 'px">' +
          '<thead><tr><th scope="col">指标</th>' + headerCells + '</tr></thead>' +
          '<tbody>' + bodyRows + '</tbody>' +
        '</table>' +
      '</div>';
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：示意地图                                                      */
  /* ------------------------------------------------------------------ */

  const MAP_LAYOUT = { centerX: 190, centerY: 215, radius: 145 };
  const MAP_WIDTH = 620;
  const MAP_HEIGHT = 440;
  const MAP_LABEL_X = 356;
  const MAP_LABEL_START_Y = 48;
  const MAP_LABEL_GAP = 45;

  function renderMapLegend() {
    if (!refs.mapLegend || !MapModel) return;
    refs.mapLegend.innerHTML = MapModel.SCORE_BANDS.map(function (band) {
      return '<span class="map-legend-item">' +
        '<span class="map-legend-dot" style="background:' + band.color + '"></span>' +
        escapeHtml(band.label) + '</span>';
    }).join('');
  }

  function renderMap() {
    if (!refs || !refs.mapCanvas) return;
    renderMapLegend();

    const mode = getMode();
    refs.mapNote.textContent = mode.hasKey
      ? '示意地图：实时模式使用片区经纬度投影（片区坐标为 2026-12-18 高德地理编码/POI 搜索校准的代表点，非行政边界中心），圆环范围按最远片区自适应，位置仅作示意、不用于精确测距。点击点位或右侧列表可选中片区。'
      : '示意地图：以目的地「' + ((state.destinationInfo && state.destinationInfo.name) || DEFAULT_DESTINATION) +
        '」为中心，点位按片区相对方位角与 1–5 级距离等级绘制，不代表真实地理比例。点位颜色与大小反映综合分，点击点位或右侧列表可选中片区。';

    if (state.status === 'loading') {
      refs.mapCanvas.innerHTML = '<div class="map-state">正在加载片区分布…</div>';
      return;
    }
    if (state.status === 'error') {
      refs.mapCanvas.innerHTML = '<div class="map-state">数据加载失败，暂无地图点位。</div>';
      return;
    }
    if (!MapModel || !state.evaluated.length) {
      refs.mapCanvas.innerHTML = '<div class="map-state">当前条件下没有可绘制的片区点位。</div>';
      return;
    }

    const model = MapModel.buildMapModel(state.evaluated, {
      useGeo: mode.hasKey,
      destination: state.destinationInfo ? state.destinationInfo.location : null
    });

    const rings = [0.25, 0.5, 0.75, 1].map(function (ratio) {
      const r = Math.round(MAP_LAYOUT.radius * ratio * 10) / 10;
      return '<circle class="map-ring" cx="' + MAP_LAYOUT.centerX + '" cy="' + MAP_LAYOUT.centerY +
        '" r="' + r + '"></circle>';
    }).join('');

    const axisStyle = 'stroke="#d9e2ee" stroke-width="1"';
    const axes =
      '<line x1="' + (MAP_LAYOUT.centerX - MAP_LAYOUT.radius) + '" y1="' + MAP_LAYOUT.centerY +
        '" x2="' + (MAP_LAYOUT.centerX + MAP_LAYOUT.radius) + '" y2="' + MAP_LAYOUT.centerY + '" ' + axisStyle + '></line>' +
      '<line x1="' + MAP_LAYOUT.centerX + '" y1="' + (MAP_LAYOUT.centerY - MAP_LAYOUT.radius) +
        '" x2="' + MAP_LAYOUT.centerX + '" y2="' + (MAP_LAYOUT.centerY + MAP_LAYOUT.radius) + '" ' + axisStyle + '></line>';

    const compass =
      '<text class="map-compass" x="' + MAP_LAYOUT.centerX + '" y="' + (MAP_LAYOUT.centerY - MAP_LAYOUT.radius - 8) + '" text-anchor="middle">北 N</text>' +
      '<text class="map-compass" x="' + MAP_LAYOUT.centerX + '" y="' + (MAP_LAYOUT.centerY + MAP_LAYOUT.radius + 18) + '" text-anchor="middle">南 S</text>' +
      '<text class="map-compass" x="' + (MAP_LAYOUT.centerX - MAP_LAYOUT.radius - 6) + '" y="' + (MAP_LAYOUT.centerY + 4) + '" text-anchor="end">西</text>' +
      '<text class="map-compass" x="' + (MAP_LAYOUT.centerX + MAP_LAYOUT.radius + 6) + '" y="' + (MAP_LAYOUT.centerY + 4) + '" text-anchor="start">东</text>';

    const destinationMark =
      '<circle class="map-dest-halo" cx="' + MAP_LAYOUT.centerX + '" cy="' + MAP_LAYOUT.centerY + '" r="15"></circle>' +
      '<circle class="map-dest" cx="' + MAP_LAYOUT.centerX + '" cy="' + MAP_LAYOUT.centerY + '" r="6"></circle>' +
      '<text class="map-dest-label" x="' + MAP_LAYOUT.centerX + '" y="' + (MAP_LAYOUT.centerY + 32) + '" text-anchor="middle">目的地</text>';

    const layout = {
      centerX: MAP_LAYOUT.centerX,
      centerY: MAP_LAYOUT.centerY,
      radius: MAP_LAYOUT.radius
    };

    const ordered = model.points.slice().sort(function (a, b) {
      return a.score - b.score || a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    const rowIndexById = {};
    const labelRows = state.evaluated.map(function (item) {
      return { id: item.id, name: item.name, rank: item.rank, score: item.score, commuteMinutes: item.commute.minutes, overLimit: item.overLimit, overBy: item.overBy };
    }).sort(function (a, b) {
      return a.rank - b.rank || b.score - a.score;
    });
    labelRows.forEach(function (row, index) {
      rowIndexById[row.id] = index;
      row.rowY = MAP_LABEL_START_Y + index * MAP_LABEL_GAP;
    });

    const pointsSvg = ordered.map(function (point) {
      const pos = MapModel.toCanvasPoint(point, layout);
      point.cx = pos.cx;
      point.cy = pos.cy;
      return point;
    }).map(function (point) {
      const selected = state.selectedId === point.id;
      const inCompare = state.compareIds.indexOf(point.id) >= 0;
      const cls = ['map-point'];
      if (selected) cls.push('is-selected');
      if (point.overLimit) cls.push('is-over');
      if (inCompare) cls.push('in-compare');
      const label = point.name + '，综合分 ' + fmtScore(point.score) + '，通勤约 ' +
        point.commuteMinutes + ' 分钟' + (point.overLimit ? '，已超出上限' : '');
      const rankText = point.radiusPx >= 9 && point.rank !== null
        ? '<text class="map-point-rank" x="' + point.cx + '" y="' + (point.cy + 3.5) + '" text-anchor="middle">' + point.rank + '</text>'
        : '';
      return '<g class="' + cls.join(' ') + '" data-area-id="' + escapeHtml(point.id) + '" tabindex="0" role="button" aria-label="' + escapeHtml(label) + '">' +
        '<title>' + escapeHtml(label) + '</title>' +
        '<circle class="map-point-hit" cx="' + point.cx + '" cy="' + point.cy + '" r="' + Math.max(16, point.radiusPx + 4) + '"></circle>' +
        (selected ? '<circle class="map-point-selected" cx="' + point.cx + '" cy="' + point.cy + '" r="' + (point.radiusPx + 6) + '"></circle>' : '') +
        '<circle class="map-point-dot" cx="' + point.cx + '" cy="' + point.cy + '" r="' + point.radiusPx + '" fill="' + point.color + '"></circle>' +
        rankText +
      '</g>';
    }).join('');

    const leaders = ordered.map(function (point) {
      const row = labelRows[rowIndexById[point.id]];
      if (!row) return '';
      const startX = point.cx + Math.min(point.radiusPx + 4, 16) * (point.cx <= MAP_LAYOUT.centerX ? -1 : 1);
      return '<line class="map-leader' + (state.selectedId === point.id ? ' is-selected' : '') +
        '" x1="' + startX + '" y1="' + point.cy + '" x2="' + (MAP_LABEL_X - 15) + '" y2="' + row.rowY + '"></line>';
    }).join('');

    const labelSvg = labelRows.map(function (row) {
      const item = state.evaluatedById.get(row.id);
      const point = ordered.find(function (p) { return p.id === row.id; });
      if (!item || !point) return '';
      const selected = state.selectedId === row.id;
      const rowCls = ['map-label-row'];
      if (selected) rowCls.push('is-selected');
      if (row.overLimit) rowCls.push('is-over');
      const compareMark = state.compareIds.indexOf(row.id) >= 0 ? ' · 对比中' : '';
      const subText = '综合分 ' + fmtScore(row.score) + ' · 通勤 ' + row.commuteMinutes + ' 分钟' +
        (row.overLimit ? ' · 超上限 ' + fmtScore(row.overBy) + ' 分钟' : '') + compareMark;
      const displayName = '#' + row.rank + ' ' + row.name;
      return '<g class="' + rowCls.join(' ') + '" data-area-id="' + escapeHtml(row.id) + '" tabindex="0" role="button" aria-label="' +
        escapeHtml(displayName + '，' + subText) + '">' +
        (selected ? '<rect class="map-label-bg" x="' + (MAP_LABEL_X - 8) + '" y="' + (row.rowY - 16) + '" width="' + (MAP_WIDTH - MAP_LABEL_X - 8) + '" height="40" rx="8"></rect>' : '') +
        '<circle cx="' + MAP_LABEL_X + '" cy="' + (row.rowY - 4) + '" r="5.5" fill="' + point.color + '"></circle>' +
        '<text class="map-label-name" x="' + (MAP_LABEL_X + 13) + '" y="' + row.rowY + '">' + escapeHtml(displayName) + '</text>' +
        '<text class="map-label-sub" x="' + (MAP_LABEL_X + 13) + '" y="' + (row.rowY + 15) + '">' + escapeHtml(subText) + '</text>' +
      '</g>';
    }).join('');

    refs.mapCanvas.innerHTML =
      '<svg class="map-svg" viewBox="0 0 ' + MAP_WIDTH + ' ' + MAP_HEIGHT + '" role="img" aria-label="候选片区示意地图">' +
        '<rect class="map-bg" x="0" y="0" width="' + MAP_WIDTH + '" height="' + MAP_HEIGHT + '" rx="12"></rect>' +
        rings + axes + compass + destinationMark + leaders + pointsSvg + labelSvg +
      '</svg>';
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：榜首推荐解读                                                  */
  /* ------------------------------------------------------------------ */

  function pickTopByScore(items) {
    return items.reduce(function (best, item) {
      if (!best) return item;
      if (item.score > best.score) return item;
      if (item.score === best.score && item.commute.minutes < best.commute.minutes) return item;
      return best;
    }, null);
  }

  function renderRecommendation() {
    if (!refs || !refs.recommendContent) return;
    if (state.status === 'loading') {
      refs.recommendContent.innerHTML = '<div class="empty-state">正在生成榜首推荐解读…</div>';
      return;
    }
    if (state.status === 'error') {
      refs.recommendContent.innerHTML = '<div class="empty-state">数据加载失败，暂无推荐解读。</div>';
      return;
    }
    const top = pickTopByScore(state.evaluated);
    if (!top) {
      refs.recommendContent.innerHTML = '<div class="empty-state">当前条件下没有候选片区，暂无推荐解读。</div>';
      return;
    }
    // 名次按综合分独立计算，不依赖当前列表的排序方式，也不硬编码为 1
    const scoreRank = state.evaluated.slice().sort(function (a, b) {
      return b.score - a.score || a.commute.minutes - b.commute.minutes ||
        a.name.localeCompare(b.name, 'zh-Hans-CN');
    }).findIndex(function (item) { return item.id === top.id; }) + 1;
    const rec = Scoring.buildRecommendation(top, {
      total: state.evaluated.length,
      rank: scoreRank,
      mode: getMode().mode
    });
    if (!rec) {
      refs.recommendContent.innerHTML = '<div class="empty-state">暂无推荐解读。</div>';
      return;
    }
    const sectionsHtml = rec.sections.map(function (section) {
      return '<div class="recommend-item recommend-' + escapeHtml(section.key) + '">' +
        '<dt>' + escapeHtml(section.title) + '</dt>' +
        '<dd>' + escapeHtml(section.text) + '</dd>' +
      '</div>';
    }).join('');

    refs.recommendContent.innerHTML =
      '<div class="recommend-head">' +
        '<div>' +
          '<p class="eyebrow">综合分榜首</p>' +
          '<h3 class="recommend-name">' + escapeHtml(rec.name) +
            ' <span class="recommend-score">' + fmtScore(rec.score) + ' 分</span></h3>' +
        '</div>' +
        '<button type="button" class="btn btn-sm btn-ghost" data-action="detail" data-id="' +
          escapeHtml(rec.id) + '">查看该片区详情</button>' +
      '</div>' +
      '<p class="recommend-headline">' + escapeHtml(rec.headline) + '</p>' +
      '<dl class="recommend-grid">' + sectionsHtml + '</dl>' +
      '<p class="recommend-caveat">' + escapeHtml(rec.caveat) + '</p>';
  }

  /* ------------------------------------------------------------------ */
  /* 总渲染与交互                                                        */
  /* ------------------------------------------------------------------ */

  function render() {
    if (!refs) return;
    renderSummary();
    renderMap();
    renderRecommendation();
    renderList();
    renderDetail();
    renderCompare();
  }

  function selectArea(id) {
    if (!id || !state.evaluatedById.has(id)) return;
    state.selectedId = id;
    render();
    const narrow = window.matchMedia && window.matchMedia('(max-width: 1220px)').matches;
    if (narrow && refs.detailPanel && refs.detailPanel.scrollIntoView) {
      refs.detailPanel.scrollIntoView({ block: 'start' });
    }
  }

  function toggleCompare(id) {
    if (!id) return;
    const result = Scoring.toggleCompare(state.compareIds, id, MAX_COMPARE);
    state.compareIds = result.ids;
    if (result.rejected) {
      showNotice('最多同时对比 ' + MAX_COMPARE + ' 个片区，请先移除一个再添加。');
    } else {
      showNotice(result.added ? '已加入对比，可在右侧横向查看差异。' : '已移出对比列表。');
    }
    render();
  }

  function removeCompare(id) {
    if (!id) return;
    state.compareIds = state.compareIds.filter(function (itemId) { return itemId !== id; });
    showNotice('已移出对比列表。');
    render();
  }

  function clearCompare() {
    if (!state.compareIds.length) {
      showNotice('对比列表已经是空的。');
      return;
    }
    state.compareIds = [];
    showNotice('已清空对比列表。');
    render();
  }

  /* ------------------------------------------------------------------ */
  /* 左侧控件同步                                                        */
  /* ------------------------------------------------------------------ */

  function syncWeightInputs() {
    refs.weightCommute.value = String(state.weights.commute);
    refs.weightConvenience.value = String(state.weights.convenience);
    refs.weightRent.value = String(state.weights.rent);
  }

  function readWeightsFromInputs() {
    return {
      commute: clampNumber(Number(refs.weightCommute.value) || 0, 0, 10),
      convenience: clampNumber(Number(refs.weightConvenience.value) || 0, 0, 10),
      rent: clampNumber(Number(refs.weightRent.value) || 0, 0, 10)
    };
  }

  function renderWeightReadouts() {
    const pct = Scoring.weightPercentages(state.weights);
    refs.weightCommutePct.textContent = pct.commute + '%';
    refs.weightConveniencePct.textContent = pct.convenience + '%';
    refs.weightRentPct.textContent = pct.rent + '%';

    const sum = state.weights.commute + state.weights.convenience + state.weights.rent;
    refs.weightHint.textContent = sum <= 0
      ? '三项权重均为 0，评分将自动按等权（各 1/3）计算。'
      : '权重会自动归一化，无需手动凑满 100%。';
  }

  function syncSortButtons() {
    const buttons = refs.sortGroup.querySelectorAll('[data-sort]');
    Array.prototype.forEach.call(buttons, function (btn) {
      const active = btn.getAttribute('data-sort') === state.sortBy;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  /* ------------------------------------------------------------------ */
  /* 事件绑定                                                            */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    refs.destinationForm.addEventListener('submit', function (event) {
      event.preventDefault();
      const value = refs.destinationInput.value.trim();
      if (!value) {
        showNotice('请先输入学校或公司地址。');
        refs.destinationInput.focus();
        return;
      }
      state.destination = value;
      loadData();
    });

    refs.exampleBtn.addEventListener('click', function () {
      refs.destinationInput.value = DEFAULT_DESTINATION;
      state.destination = DEFAULT_DESTINATION;
      loadData();
    });

    refs.maxCommuteInput.addEventListener('input', function () {
      state.maxCommute = clampNumber(Number(refs.maxCommuteInput.value) || DEFAULT_MAX_COMMUTE, 15, 90);
      refs.maxCommuteValue.textContent = state.maxCommute + ' 分钟';
      if (state.status === 'ready') {
        recompute();
      }
    });

    [refs.weightCommute, refs.weightConvenience, refs.weightRent].forEach(function (input) {
      input.addEventListener('input', function () {
        state.weights = readWeightsFromInputs();
        renderWeightReadouts();
        if (state.status === 'ready') {
          recompute();
        }
      });
    });

    refs.resetBtn.addEventListener('click', function () {
      state.destination = DEFAULT_DESTINATION;
      state.maxCommute = DEFAULT_MAX_COMMUTE;
      state.weights = Object.assign({}, Scoring.DEFAULT_WEIGHTS);
      state.sortBy = DEFAULT_SORT;

      refs.destinationInput.value = DEFAULT_DESTINATION;
      refs.maxCommuteInput.value = String(DEFAULT_MAX_COMMUTE);
      refs.maxCommuteValue.textContent = DEFAULT_MAX_COMMUTE + ' 分钟';
      syncWeightInputs();
      renderWeightReadouts();
      syncSortButtons();
      showNotice('已恢复默认地址、通勤上限、权重与排序。');
      loadData();
    });

    if (refs.sessionKeyBtn) {
      if (Adapter.hasSessionKey && Adapter.hasSessionKey()) {
        refs.sessionKeyClearBtn.hidden = false;
        refs.sessionKeyHint.textContent = '当前已启用实时模式（Key 只在本会话）。';
      }
      refs.sessionKeyBtn.addEventListener('click', function () {
        var value = refs.sessionKeyInput.value.trim();
        if (!value) {
          refs.sessionKeyHint.textContent = '先粘贴你的高德「Web 服务」Key。';
          refs.sessionKeyInput.focus();
          return;
        }
        if (Adapter.setSessionKey(value)) {
          refs.sessionKeyInput.value = '';
          window.location.reload();
        } else {
          refs.sessionKeyHint.textContent = '当前浏览器不允许会话存储，换个浏览器或用本地 config.js 方式。';
        }
      });
      refs.sessionKeyClearBtn.addEventListener('click', function () {
        Adapter.clearSessionKey();
        window.location.reload();
      });
    }

    refs.sortGroup.addEventListener('click', function (event) {
      const btn = event.target.closest('[data-sort]');
      if (!btn) return;
      const sortBy = btn.getAttribute('data-sort');
      if (Scoring.SORT_KEYS.indexOf(sortBy) < 0) return;
      state.sortBy = sortBy;
      syncSortButtons();
      if (state.status === 'ready') {
        recompute();
      }
    });

    refs.mapCanvas.addEventListener('click', function (event) {
      const target = event.target.closest('[data-area-id]');
      if (target) selectArea(target.getAttribute('data-area-id'));
    });

    refs.mapCanvas.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target.closest('[data-area-id]');
      if (!target) return;
      event.preventDefault();
      selectArea(target.getAttribute('data-area-id'));
    });

    refs.recommendContent.addEventListener('click', function (event) {
      const actionEl = event.target.closest('[data-action="detail"]');
      if (actionEl) selectArea(actionEl.getAttribute('data-id'));
    });

    refs.areaList.addEventListener('click', function (event) {
      const actionEl = event.target.closest('[data-action]');
      if (actionEl) {
        const action = actionEl.getAttribute('data-action');
        if (action === 'compare') {
          toggleCompare(actionEl.getAttribute('data-id'));
          return;
        }
        if (action === 'detail') {
          selectArea(actionEl.getAttribute('data-id'));
          return;
        }
        if (action === 'retry') {
          loadData();
          return;
        }
      }
      const card = event.target.closest('.area-card');
      if (card && card.getAttribute('data-id')) {
        selectArea(card.getAttribute('data-id'));
      }
    });

    refs.inspector.addEventListener('click', function (event) {
      const actionEl = event.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.getAttribute('data-action');
      if (action === 'compare') {
        toggleCompare(actionEl.getAttribute('data-id'));
      } else if (action === 'remove-compare') {
        removeCompare(actionEl.getAttribute('data-id'));
      } else if (action === 'clear-compare') {
        clearCompare();
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 初始化                                                              */
  /* ------------------------------------------------------------------ */

  function init() {
    refs = {
      modeBadge: $('modeBadge'),
      modeBanner: $('modeBanner'),
      destinationForm: $('destinationForm'),
      destinationInput: $('destinationInput'),
      destinationHint: $('destinationHint'),
      exampleBtn: $('exampleBtn'),
      maxCommuteInput: $('maxCommuteInput'),
      maxCommuteValue: $('maxCommuteValue'),
      weightCommute: $('weightCommute'),
      weightConvenience: $('weightConvenience'),
      weightRent: $('weightRent'),
      weightCommutePct: $('weightCommutePct'),
      weightConveniencePct: $('weightConveniencePct'),
      weightRentPct: $('weightRentPct'),
      weightHint: $('weightHint'),
      resetBtn: $('resetBtn'),
      sessionKeyInput: $('sessionKeyInput'),
      sessionKeyBtn: $('sessionKeyBtn'),
      sessionKeyClearBtn: $('sessionKeyClearBtn'),
      sessionKeyHint: $('sessionKeyHint'),
      controlDataNote: $('controlDataNote'),
      sortGroup: $('sortGroup'),
      destinationSummary: $('destinationSummary'),
      listMeta: $('listMeta'),
      notice: $('notice'),
      areaList: $('areaList'),
      inspector: $('inspector'),
      detailPanel: $('detailPanel'),
      detailContent: $('detailContent'),
      compareContent: $('compareContent'),
      mapCanvas: $('mapCanvas'),
      mapLegend: $('mapLegend'),
      mapNote: $('mapNote'),
      recommendContent: $('recommendContent')
    };

    if (!Scoring || !Adapter || !MapModel) {
      if (refs.areaList) {
        refs.areaList.innerHTML = '<div class="state-box error"><strong>脚本加载失败</strong>' +
          '请确认 scoring.js、amap-adapter.js、map-model.js 与 index.html 位于同一目录，且浏览器允许运行本地脚本。</div>';
      }
      return;
    }

    state.destination = DEFAULT_DESTINATION;
    refs.destinationInput.value = DEFAULT_DESTINATION;
    refs.maxCommuteInput.value = String(DEFAULT_MAX_COMMUTE);
    refs.maxCommuteValue.textContent = DEFAULT_MAX_COMMUTE + ' 分钟';
    syncWeightInputs();
    renderWeightReadouts();
    syncSortButtons();
    renderMode();
    bindEvents();
    loadData();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
