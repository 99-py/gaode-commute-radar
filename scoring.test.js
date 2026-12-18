'use strict';

/**
 * 评分逻辑、适配层（示例模式 + mock 实时模式）与地图模型测试
 *
 * 运行方式：node scoring.test.js
 * 仅使用 Node 内置模块，不需要安装依赖、不需要联网（实时模式用 mock fetch，不发真实请求）。
 */

const assert = require('node:assert/strict');
const Scoring = require('./scoring.js');
const Adapter = require('./amap-adapter.js');
const MapModel = require('./map-model.js');

const tests = [];
function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

function approx(actual, expected, epsilon, message) {
  const eps = epsilon === undefined ? 1e-9 : epsilon;
  assert.ok(
    Math.abs(actual - expected) <= eps,
    (message || '数值不接近') + '：actual=' + actual + ' expected=' + expected
  );
}

function assertScoreRange(value, label) {
  assert.equal(typeof value, 'number', label + ' 应为数字');
  assert.ok(Number.isFinite(value), label + ' 应为有限数字');
  assert.ok(value >= 0 && value <= 100, label + ' 应在 0-100 区间，实际为 ' + value);
}

/* ------------------------- 测试夹具 ------------------------- */

const areas = [
  {
    id: 'commute-close',
    name: '通勤近但配套一般',
    commuteMinutes: 15,
    transfers: 0,
    walkMeters: 300,
    subwayMeters: 200,
    poi: { food: 45, market: 40, hospital: 30, park: 35 },
    rentMin: 1600,
    rentMax: 2200
  },
  {
    id: 'life-rich',
    name: '配套好但通勤中等',
    commuteMinutes: 30,
    transfers: 1,
    walkMeters: 600,
    subwayMeters: 500,
    poi: { food: 95, market: 90, hospital: 85, park: 80 },
    rentMin: 1500,
    rentMax: 2100
  },
  {
    id: 'rent-low',
    name: '租金低但通勤远',
    commuteMinutes: 58,
    transfers: 1,
    walkMeters: 500,
    subwayMeters: 800,
    poi: { food: 60, market: 55, hospital: 45, park: 60 },
    rentMin: 800,
    rentMax: 1100
  },
  {
    id: 'balanced',
    name: '均衡型',
    commuteMinutes: 35,
    transfers: 0,
    walkMeters: 400,
    subwayMeters: 300,
    poi: { food: 70, market: 65, hospital: 60, park: 65 },
    rentMin: 1200,
    rentMax: 1600
  }
];

/* ------------------------- 权重 ------------------------- */

test('权重归一化：和为 1，三项全 0 退化为等权，负数按 0 处理', function () {
  const normal = Scoring.normalizeWeights({ commute: 5, convenience: 3, rent: 2 });
  approx(normal.commute, 0.5);
  approx(normal.convenience, 0.3);
  approx(normal.rent, 0.2);
  approx(normal.commute + normal.convenience + normal.rent, 1);

  const allZero = Scoring.normalizeWeights({ commute: 0, convenience: 0, rent: 0 });
  approx(allZero.commute, 1 / 3);
  approx(allZero.convenience, 1 / 3);
  approx(allZero.rent, 1 / 3);

  const negative = Scoring.normalizeWeights({ commute: -5, convenience: 0, rent: 0 });
  approx(negative.commute, 1 / 3);
  approx(negative.convenience, 1 / 3);
  approx(negative.rent, 1 / 3);

  const missing = Scoring.normalizeWeights(undefined);
  approx(missing.commute, 1 / 3);
});

test('权重百分比：合计恒为 100，能反映偏好强弱', function () {
  const pct = Scoring.weightPercentages({ commute: 5, convenience: 3, rent: 2 });
  assert.deepEqual(pct, { commute: 50, convenience: 30, rent: 20 });

  const allIn = Scoring.weightPercentages({ commute: 10, convenience: 0, rent: 0 });
  assert.deepEqual(allIn, { commute: 100, convenience: 0, rent: 0 });

  const equal = Scoring.weightPercentages({ commute: 1, convenience: 1, rent: 1 });
  assert.equal(equal.commute + equal.convenience + equal.rent, 100);
  assert.ok(equal.commute >= 33 && equal.commute <= 34);

  const zero = Scoring.weightPercentages({ commute: 0, convenience: 0, rent: 0 });
  assert.equal(zero.commute + zero.convenience + zero.rent, 100);
});

/* ------------------------- 权重影响排序 ------------------------- */

test('权重变化影响排序：通勤 / 生活便利 / 租金优先时榜首各不相同', function () {
  // 上限放宽到 60 分钟，避免超上限降权干扰，只观察权重本身的影响
  const opts = { maxCommute: 60 };

  const commuteFirst = Scoring.rankAreas(areas, Object.assign({}, opts, {
    weights: { commute: 10, convenience: 0, rent: 0 }
  }));
  const convenienceFirst = Scoring.rankAreas(areas, Object.assign({}, opts, {
    weights: { commute: 0, convenience: 10, rent: 0 }
  }));
  const rentFirst = Scoring.rankAreas(areas, Object.assign({}, opts, {
    weights: { commute: 0, convenience: 0, rent: 10 }
  }));

  assert.equal(commuteFirst[0].id, 'commute-close', '通勤权重独大时应由通勤最近的片区排第一');
  assert.equal(convenienceFirst[0].id, 'life-rich', '生活便利权重独大时应由配套最好的片区排第一');
  assert.equal(rentFirst[0].id, 'rent-low', '租金权重独大时应由租金最低的片区排第一');

  const orderA = commuteFirst.map(function (item) { return item.id; }).join(',');
  const orderB = convenienceFirst.map(function (item) { return item.id; }).join(',');
  const orderC = rentFirst.map(function (item) { return item.id; }).join(',');
  assert.notEqual(orderA, orderB);
  assert.notEqual(orderB, orderC);
  assert.notEqual(orderA, orderC);
});

test('默认权重下排序结果稳定，权重变化会改变同一片区的综合分', function () {
  const opts = { maxCommute: 60 };
  const defaultRank = Scoring.rankAreas(areas, Object.assign({}, opts, {
    weights: { commute: 5, convenience: 3, rent: 2 }
  }));
  assert.equal(defaultRank.length, areas.length);
  assert.ok(defaultRank.every(function (item) {
    return Number.isFinite(item.score);
  }));
  for (let i = 1; i < defaultRank.length; i += 1) {
    assert.ok(defaultRank[i - 1].score >= defaultRank[i].score, '综合分应按降序排列');
  }

  const target = areas[0];
  const commuteHeavy = Scoring.evaluateArea(target, Object.assign({}, opts, {
    weights: { commute: 10, convenience: 0, rent: 0 }
  }));
  const rentHeavy = Scoring.evaluateArea(target, Object.assign({}, opts, {
    weights: { commute: 0, convenience: 0, rent: 10 }
  }));
  assert.notEqual(commuteHeavy.score, rentHeavy.score);
});

/* ------------------------- 超上限降权与标记 ------------------------- */

test('通勤超过上限：片区被标记、按 70% 降权且封顶 55 分', function () {
  const over = Scoring.evaluateArea(areas[2], { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS });
  assert.equal(over.overLimit, true);
  assert.equal(over.overBy, 13);
  assert.equal(over.penaltyApplied, true);
  assert.ok(over.score <= Scoring.OVER_LIMIT_CAP, '超上限后综合分不应超过 55');
  assert.ok(over.score < over.baseScore, '超上限后综合分应低于降权前');
  assert.ok(over.score <= over.baseScore * Scoring.OVER_LIMIT_PENALTY + 1e-9);
  assert.ok(over.reason.indexOf('超出上限') >= 0, '推荐理由应明确说明超出上限');

  // 同一片区在更宽松上限下不再被降权，分数应更高
  const relaxed = Scoring.evaluateArea(areas[2], { maxCommute: 60, weights: Scoring.DEFAULT_WEIGHTS });
  assert.equal(relaxed.overLimit, false);
  assert.equal(relaxed.penaltyApplied, false);
  assert.equal(relaxed.overBy, 0);
  assert.ok(relaxed.score > over.score, '宽松上限下同一片区不应被降权');
});

test('通勤恰好等于上限不算超限，超过 0.1 分钟即算超限', function () {
  const atLimit = Object.assign({}, areas[0], { commuteMinutes: 45 });
  const justOver = Object.assign({}, areas[0], { commuteMinutes: 45.1 });

  const atLimitResult = Scoring.evaluateArea(atLimit, { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS });
  const justOverResult = Scoring.evaluateArea(justOver, { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS });

  assert.equal(atLimitResult.overLimit, false);
  assert.equal(atLimitResult.penaltyApplied, false);
  assert.equal(justOverResult.overLimit, true);
  assert.equal(justOverResult.penaltyApplied, true);
  assert.ok(justOverResult.overBy > 0 && justOverResult.overBy <= 0.2);
});

test('超上限片区在排序中被降权：通勤优先时不会排在合规片区之前', function () {
  const ranked = Scoring.rankAreas(areas, {
    maxCommute: 45,
    weights: { commute: 10, convenience: 0, rent: 0 }
  });

  const overIndex = ranked.findIndex(function (item) { return item.id === 'rent-low'; });
  assert.equal(overIndex, ranked.length - 1, '超上限片区应排在最后');

  ranked.forEach(function (item) {
    if (item.id !== 'rent-low') {
      assert.equal(item.overLimit, false);
      assert.ok(item.score > ranked[overIndex].score, '合规片区综合分应高于超限片区');
    }
  });
});

/* ------------------------- 0-100 分数区间 ------------------------- */

test('评分在 0-100 区间：遍历多种权重、上限与极端输入', function () {
  const weightCases = [
    { commute: 5, convenience: 3, rent: 2 },
    { commute: 0, convenience: 0, rent: 0 },
    { commute: 10, convenience: 0, rent: 0 },
    { commute: 0, convenience: 10, rent: 0 },
    { commute: 0, convenience: 0, rent: 10 },
    { commute: 1000, convenience: 1, rent: 0 },
    { commute: -3, convenience: -1, rent: 0 },
    { commute: 2.5, convenience: 7.5, rent: 4.2 }
  ];
  const limits = [15, 30, 45, 90, 200];
  const extremeAreas = areas.concat([
    {
      id: 'extreme-bad',
      name: '极端输入',
      commuteMinutes: 999,
      transfers: 99,
      walkMeters: 99999,
      subwayMeters: 99999,
      poi: { food: 999, market: -50, hospital: NaN, park: 0 },
      rentMin: 99999,
      rentMax: 88888
    },
    {
      id: 'extreme-zero',
      name: '全零输入',
      commuteMinutes: 0,
      transfers: 0,
      walkMeters: 0,
      subwayMeters: 0,
      poi: { food: 0, market: 0, hospital: 0, park: 0 },
      rentMin: 0,
      rentMax: 0
    }
  ]);

  weightCases.forEach(function (weights) {
    limits.forEach(function (maxCommute) {
      const ranked = Scoring.rankAreas(extremeAreas, {
        maxCommute: maxCommute,
        weights: weights,
        sortBy: 'score'
      });
      ranked.forEach(function (item) {
        assertScoreRange(item.score, item.name + ' 综合分');
        assertScoreRange(item.baseScore, item.name + ' 降权前分数');
        assertScoreRange(item.commute.score, item.name + ' 通勤分');
        assertScoreRange(item.commute.timeScore, item.name + ' 通勤时间分');
        assertScoreRange(item.convenience.score, item.name + ' 生活便利分');
        assertScoreRange(item.rent.score, item.name + ' 租金友好分');
        assert.ok(item.reason.length > 0, '推荐理由不应为空');
        assert.ok(item.reason.indexOf('元/月（示例）') >= 0, '推荐理由应标明租金为示例');
      });
    });
  });
});

test('通勤时间分边界：0 分钟 100 分，恰达上限 30 分，超限持续递减到 0', function () {
  assert.equal(Scoring.commuteTimeScore(0, 45), 100);
  approx(Scoring.commuteTimeScore(45, 45), 30);
  assert.ok(Scoring.commuteTimeScore(46, 45) < Scoring.commuteTimeScore(45, 45));
  assert.equal(Scoring.commuteTimeScore(100, 45), 0);
  assert.equal(Scoring.commuteTimeScore(999, 45), 0);
});

/* ------------------------- 分项评分 ------------------------- */

test('生活便利分按四项加权：餐饮 35% / 超市 25% / 医院 15% / 公园 25%', function () {
  approx(Scoring.evaluateConvenience({ food: 100, market: 0, hospital: 0, park: 0 }).score, 35);
  approx(Scoring.evaluateConvenience({ food: 0, market: 100, hospital: 0, park: 0 }).score, 25);
  approx(Scoring.evaluateConvenience({ food: 0, market: 0, hospital: 100, park: 0 }).score, 15);
  approx(Scoring.evaluateConvenience({ food: 0, market: 0, hospital: 0, park: 100 }).score, 25);
  approx(Scoring.evaluateConvenience({ food: 80, market: 70, hospital: 60, park: 90 }).score,
    80 * 0.35 + 70 * 0.25 + 60 * 0.15 + 90 * 0.25);

  const clamped = Scoring.evaluateConvenience({ food: 999, market: -10, hospital: NaN, park: 200 });
  assertScoreRange(clamped.score, '生活便利分');
  assert.deepEqual(clamped.parts, { food: 100, market: 0, hospital: 0, park: 100 });
});

test('租金友好分：越低越高，区间写反会自动纠正，超出映射区间被截断', function () {
  const low = Scoring.evaluateRent(800, 1100);
  const high = Scoring.evaluateRent(2200, 2600);
  assert.ok(low.score > high.score, '低租金片区的租金友好分应更高');
  assert.equal(Scoring.evaluateRent(500, 700).score, 100);
  assert.equal(Scoring.evaluateRent(3000, 4000).score, 0);

  const reversed = Scoring.evaluateRent(2000, 1500);
  const normal = Scoring.evaluateRent(1500, 2000);
  assert.equal(reversed.min, 1500);
  assert.equal(reversed.max, 2000);
  assert.equal(reversed.score, normal.score);
  approx(reversed.mid, 1750);
});

test('租金友好分：缺失租金数据给中性 50 分，不给满分', function () {
  const missing = Scoring.evaluateRent(undefined, undefined);
  assert.equal(missing.missing, true);
  assert.equal(missing.score, 50);

  const partial = Scoring.evaluateRent(1000, undefined);
  assert.equal(partial.missing, true);
  assert.equal(partial.score, 50);

  const nan = Scoring.evaluateRent(NaN, NaN);
  assert.equal(nan.missing, true);
  assert.equal(nan.score, 50);

  const present = Scoring.evaluateRent(800, 1100);
  assert.equal(present.missing, false);
  assert.ok(present.score > 50, '有真实租金时仍按区间映射，不应被当成缺失');
});

/* ------------------------- 排序与对比 ------------------------- */

test('排序不修改入参；按通勤/便利排序与字段一致；rank 连续', function () {
  const idsBefore = areas.map(function (a) { return a.id; });

  const byScore = Scoring.rankAreas(areas, { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS, sortBy: 'score' });
  assert.deepEqual(areas.map(function (a) { return a.id; }), idsBefore, 'rankAreas 不应修改入参数组');
  assert.deepEqual(byScore.map(function (item) { return item.rank; }), [1, 2, 3, 4]);

  const byCommute = Scoring.rankAreas(areas, { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS, sortBy: 'commute' });
  for (let i = 1; i < byCommute.length; i += 1) {
    assert.ok(byCommute[i - 1].commute.minutes <= byCommute[i].commute.minutes, '通勤排序应按分钟升序');
  }

  const byConvenience = Scoring.rankAreas(areas, { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS, sortBy: 'convenience' });
  for (let i = 1; i < byConvenience.length; i += 1) {
    assert.ok(byConvenience[i - 1].convenience.score >= byConvenience[i].convenience.score, '生活便利排序应按分数降序');
  }

  const fallback = Scoring.rankAreas(areas, { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS, sortBy: 'not-a-key' });
  assert.deepEqual(fallback.map(function (item) { return item.id; }), byScore.map(function (item) { return item.id; }), '非法排序字段应回退到综合分');
});

test('对比列表最多 3 个：满员拒绝新增，移除后可再添加，不修改入参', function () {
  const original = ['a', 'b', 'c', 'd'];
  const originalCopy = original.slice();

  let ids = [];
  let result = Scoring.toggleCompare(ids, 'a', 3);
  assert.deepEqual(result.ids, ['a']);
  assert.equal(result.added, true);
  ids = result.ids;

  ids = Scoring.toggleCompare(ids, 'b', 3).ids;
  ids = Scoring.toggleCompare(ids, 'c', 3).ids;
  assert.deepEqual(ids, ['a', 'b', 'c']);

  const rejected = Scoring.toggleCompare(ids, 'd', 3);
  assert.equal(rejected.rejected, true);
  assert.equal(rejected.added, false);
  assert.deepEqual(rejected.ids, ['a', 'b', 'c'], '满员时列表应保持不变');
  ids = rejected.ids;

  const removed = Scoring.toggleCompare(ids, 'b', 3);
  assert.equal(removed.removed, true);
  assert.deepEqual(removed.ids, ['a', 'c']);

  const added = Scoring.toggleCompare(removed.ids, 'd', 3);
  assert.equal(added.added, true);
  assert.deepEqual(added.ids, ['a', 'c', 'd']);

  ids = added.ids;
  assert.deepEqual(original, originalCopy, 'toggleCompare 不应修改外部数组');
  assert.deepEqual(original, ['a', 'b', 'c', 'd']);
});

test('对比列表 max 取整：小数上限按四舍五入处理', function () {
  assert.equal(Scoring.toggleCompare([], 'a', 3.4).max, 3);
  assert.equal(Scoring.toggleCompare([], 'a', 3.6).max, 4);
  assert.equal(Scoring.toggleCompare([], 'a', 0).max, 1);
});

/* ------------------------- 适配层示例模式 ------------------------- */

function withConfig(config, fn) {
  return async function () {
    const hadConfig = Object.prototype.hasOwnProperty.call(globalThis, 'RADAR_CONFIG');
    const previous = globalThis.RADAR_CONFIG;
    try {
      if (config === undefined) {
        delete globalThis.RADAR_CONFIG;
      } else {
        globalThis.RADAR_CONFIG = config;
      }
      await fn();
    } finally {
      if (hadConfig) {
        globalThis.RADAR_CONFIG = previous;
      } else {
        delete globalThis.RADAR_CONFIG;
      }
    }
  };
}

/** 供测试断言 fetch 收到的 options（如 AbortSignal）。 */
let lastFetchOptions = null;

/** 用 mock fetch 包裹测试，结束后恢复原状。mock 返回 { ok, status, json } 即可。 */
function withFetch(fetchImpl, fn) {
  return async function () {
    const hadFetch = Object.prototype.hasOwnProperty.call(globalThis, 'fetch');
    const previous = globalThis.fetch;
    try {
      globalThis.fetch = fetchImpl;
      await fn();
    } finally {
      if (hadFetch) {
        globalThis.fetch = previous;
      } else {
        delete globalThis.fetch;
      }
    }
  };
}

/** 用 mock sessionStorage 包裹测试，结束后恢复原状。传 undefined 表示删除。 */
function withSessionStorage(storage, fn) {
  return async function () {
    const hadStorage = Object.prototype.hasOwnProperty.call(globalThis, 'sessionStorage');
    const previous = globalThis.sessionStorage;
    try {
      if (storage === undefined) {
        delete globalThis.sessionStorage;
      } else {
        globalThis.sessionStorage = storage;
      }
      await fn();
    } finally {
      if (hadStorage) {
        globalThis.sessionStorage = previous;
      } else {
        delete globalThis.sessionStorage;
      }
    }
  };
}

function jsonResponse(data, status) {
  return {
    ok: status === undefined || status === 200,
    status: status === undefined ? 200 : status,
    json: async function () { return data; }
  };
}

function createStorage() {
  const store = {};
  return {
    getItem: function (key) {
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    },
    setItem: function (key, value) { store[key] = String(value); },
    removeItem: function (key) { delete store[key]; }
  };
}

test('适配层模式判断：未配置或 Key 为空白时自动进入示例数据模式', withConfig(undefined, async function () {
  assert.equal(Adapter.getMode().mode, 'sample');
  assert.equal(Adapter.getMode().hasKey, false);
  assert.equal(Adapter.isSampleMode(), true);
  assert.equal(Adapter.getMode().label, '示例数据模式');

  globalThis.RADAR_CONFIG = { amapKey: '   ' };
  assert.equal(Adapter.getMode().mode, 'sample', '只有空白字符的 Key 应视为空');
  assert.equal(Adapter.isSampleMode(), true);

  globalThis.RADAR_CONFIG = { amapKey: 'test-key-not-a-real-secret', city: '西安' };
  assert.equal(Adapter.getMode().mode, 'amap');
  assert.equal(Adapter.isSampleMode(), false);
  assert.equal(Adapter.getConfig().amapKey, 'test-key-not-a-real-secret', '无会话 Key 时 Key 应来自 config');
}));

test('适配层示例模式：固化 8 个西安真实片区名，三个接口均可返回示例数据', withConfig(undefined, async function () {
  const candidates = Adapter.getCandidateAreas();
  assert.equal(candidates.length, 8);
  const names = candidates.map(function (item) { return item.name; });
  assert.deepEqual(names, ['长安大学城', '郭杜', '韦曲', '航天城', '电子城', '小寨', '大雁塔', '曲江']);

  const destination = await Adapter.geocode('西安邮电大学长安校区');
  assert.equal(destination.isSample, true);
  assert.equal(destination.name, '西安邮电大学长安校区');
  assert.ok(Number.isFinite(destination.location.lng) && Number.isFinite(destination.location.lat));

  for (const seed of candidates) {
    const transit = await Adapter.transitRoute({
      areaId: seed.id,
      origin: seed.location,
      destination: destination.location,
      city: '西安'
    });
    assert.equal(transit.isSample, true);
    assert.ok(Number.isFinite(transit.durationMinutes) && transit.durationMinutes >= 0);
    assert.ok(Number.isFinite(transit.transfers) && transit.transfers >= 0);
    assert.ok(Number.isFinite(transit.walkMeters) && transit.walkMeters >= 0);
    assert.ok(Number.isFinite(transit.subwayMeters) && transit.subwayMeters >= 0);

    const poi = await Adapter.poiAround({ areaId: seed.id, location: seed.location, radius: 1000 });
    assert.equal(poi.isSample, true);
    ['food', 'market', 'hospital', 'park'].forEach(function (key) {
      assertScoreRange(poi.density[key], seed.name + ' ' + key + ' 密度分');
    });

    const evaluated = Scoring.evaluateArea(Object.assign({}, seed, {
      commuteMinutes: transit.durationMinutes,
      transfers: transit.transfers,
      walkMeters: transit.walkMeters,
      subwayMeters: transit.subwayMeters,
      poi: poi.density
    }), { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS });
    assertScoreRange(evaluated.score, seed.name + ' 综合分');
  }

  const defaultAreas = Adapter.getCandidateAreas();
  const overLimitNames = Scoring.rankAreas(defaultAreas, { maxCommute: 45, weights: Scoring.DEFAULT_WEIGHTS })
    .filter(function (item) { return item.overLimit; })
    .map(function (item) { return item.name; });
  assert.deepEqual(overLimitNames.sort(), ['大雁塔', '曲江'].sort(), '默认 45 分钟上限下示例数据应有 2 个超限片区');
}));

/* ------------------------- 示意地图模型 ------------------------- */

test('示例片区都带有合法的示意坐标：方位角 0-360、距离等级 1-5', function () {
  const candidates = Adapter.getCandidateAreas();
  assert.equal(candidates.length, 8);
  candidates.forEach(function (area) {
    assert.ok(Number.isFinite(area.bearing), area.name + ' 应有数字方位角');
    assert.ok(area.bearing >= 0 && area.bearing < 360, area.name + ' 方位角应在 [0, 360)');
    assert.ok(Number.isInteger(area.distanceLevel), area.name + ' 距离等级应为整数');
    assert.ok(area.distanceLevel >= 1 && area.distanceLevel <= 5, area.name + ' 距离等级应在 1-5');
  });
});

test('点位样式：颜色分档与半径随综合分单调变化，异常分值被裁剪', function () {
  const high = MapModel.scoreToStyle(90);
  const good = MapModel.scoreToStyle(70);
  const fair = MapModel.scoreToStyle(55);
  const low = MapModel.scoreToStyle(30);

  assert.equal(high.band, 'high');
  assert.equal(good.band, 'good');
  assert.equal(fair.band, 'fair');
  assert.equal(low.band, 'low');
  assert.ok(high.color !== low.color, '高低分档颜色应不同');
  assert.ok(high.radius > good.radius && good.radius > fair.radius && fair.radius > low.radius, '半径应随分数增大');
  assert.ok(low.radius >= 6 && high.radius <= 14, '半径应在 6-14 px 之间');

  assert.equal(MapModel.scoreToStyle(150).score, 100);
  assert.equal(MapModel.scoreToStyle(-20).score, 0);
  assert.equal(MapModel.scoreToStyle(150).band, 'high');
  assert.equal(MapModel.scoreToStyle('abc').band, 'low');
});

test('方位角+距离等级换算：北/东/南/西方向正确，距离等级越大半径越大', function () {
  const north = MapModel.bearingToUnit(0, 3);
  approx(north.x, 0, 1e-9, '正北点位 x 应为 0');
  assert.ok(north.y < 0, '正北点位应画在画面上方（y 为负）');

  const east = MapModel.bearingToUnit(90, 3);
  assert.ok(east.x > 0, '正东点位 x 应为正');
  approx(east.y, 0, 1e-9, '正东点位 y 应接近 0');

  const south = MapModel.bearingToUnit(180, 3);
  approx(south.x, 0, 1e-9);
  assert.ok(south.y > 0, '正南点位 y 应为正');

  const west = MapModel.bearingToUnit(270, 3);
  assert.ok(west.x < 0, '正西点位 x 应为负');
  approx(west.y, 0, 1e-9);

  const level1 = MapModel.bearingToUnit(45, 1);
  const level5 = MapModel.bearingToUnit(45, 5);
  assert.ok(level5.radius > level1.radius, '距离等级 5 应比等级 1 离中心更远');
  approx(level1.radius, MapModel.INNER_RADIUS);
  approx(level5.radius, MapModel.OUTER_RADIUS);

  const normalized = MapModel.bearingToUnit(-90, 99);
  assert.equal(normalized.bearing, 270, '负方位角应归一化到 [0, 360)');
  assert.equal(normalized.distanceLevel, 5, '越界距离等级应被裁剪到 5');
  assert.equal(MapModel.bearingToUnit(0, 0).distanceLevel, 1, '越界距离等级应被裁剪到 1');
  assert.ok(Math.abs(normalized.x) < 1 && Math.abs(normalized.y) < 1);
});

test('真实模式预留的经纬度投影：方向、距离与边界处理正确', function () {
  const dest = { lng: 108.830, lat: 34.165 };

  const east = MapModel.projectLngLat({ lng: 108.860, lat: 34.165 }, dest);
  assert.ok(east, '合法坐标应返回投影结果');
  approx(east.bearing, 90, 0.1, '正东方向纬度不变时方位角应接近 90°');
  assert.ok(east.x > 0, '正东坐标 x 应为正');
  approx(east.y, 0, 1e-9);
  assert.ok(east.distanceMeters > 2000 && east.distanceMeters < 3500, '经度相差 0.03° 在西安纬度约 2.7 公里');

  const north = MapModel.projectLngLat({ lng: 108.830, lat: 34.195 }, dest);
  assert.ok(north);
  approx(north.bearing, 0, 0.1, '正北方向方位角应接近 0°');
  assert.ok(north.y < 0, '正北点位应画在上方');
  approx(north.x, 0, 1e-9);

  const same = MapModel.projectLngLat(dest, dest);
  assert.ok(same);
  assert.equal(same.distanceMeters, 0);
  approx(same.x, 0, 1e-9);
  approx(same.y, 0, 1e-9);

  const far = MapModel.projectLngLat({ lng: 110, lat: 34.165 }, dest, { maxDistanceMeters: 5000 });
  assert.ok(far, '远距离坐标仍应返回结果');
  assert.equal(far.clamped, true, '超出最大距离应标记并收拢到外圈');
  assert.ok(far.radius <= 0.94 + 1e-9);

  assert.equal(MapModel.projectLngLat(null, dest), null, '缺少坐标应返回 null');
  assert.equal(MapModel.projectLngLat({ lng: 'x', lat: 34 }, dest), null, '非法坐标应返回 null');
  assert.equal(MapModel.projectLngLat({ lng: 108, lat: 34 }, null), null, '缺少目的地应返回 null');
});

test('地图点位模型：示例模式用方位角与距离等级，点位全部落在示意圆内且按分数升序', function () {
  const evaluated = Scoring.rankAreas(Adapter.getCandidateAreas(), {
    maxCommute: 45,
    weights: Scoring.DEFAULT_WEIGHTS
  });
  const model = MapModel.buildMapModel(evaluated, { useGeo: false });

  assert.equal(model.points.length, 8);
  assert.equal(model.positionSource, 'schematic');
  model.points.forEach(function (point) {
    assert.equal(point.positionSource, 'schematic');
    const distance = Math.sqrt(point.x * point.x + point.y * point.y);
    assert.ok(distance <= 0.94 + 1e-6, point.name + ' 点位应在示意圆内，实际半径 ' + distance);
    assert.ok(point.radiusPx >= 6 && point.radiusPx <= 14, '点位半径应在 6-14 px');
    assert.ok(/^#[0-9a-f]{6}$/i.test(point.color), '点位颜色应为合法色值');
    assert.ok(Number.isFinite(point.commuteMinutes));
    assert.equal(typeof point.id, 'string');
    assert.ok(point.name.length > 0);
  });
  for (let i = 1; i < model.points.length; i += 1) {
    assert.ok(model.points[i - 1].score <= model.points[i].score, '点位应按综合分升序便于高分后绘制');
  }
  const ids = model.points.map(function (p) { return p.id; }).sort();
  const expectedIds = evaluated.map(function (item) { return item.id; }).sort();
  assert.deepEqual(ids, expectedIds, '每个候选片区都应有对应点位');

  const canvasPoint = MapModel.toCanvasPoint({ x: 0, y: -1 }, { centerX: 200, centerY: 200, radius: 100 });
  assert.equal(canvasPoint.cx, 200);
  assert.equal(canvasPoint.cy, 100);
});

test('地图点位模型：真实模式优先使用经纬度投影，缺坐标时回退到示意坐标', function () {
  const evaluated = Scoring.rankAreas(Adapter.getCandidateAreas(), {
    maxCommute: 45,
    weights: Scoring.DEFAULT_WEIGHTS
  });
  const destination = { lng: 108.830, lat: 34.165 };
  const geoModel = MapModel.buildMapModel(evaluated, { useGeo: true, destination: destination });

  assert.equal(geoModel.points.length, 8);
  assert.equal(geoModel.positionSource, 'geo');
  geoModel.points.forEach(function (point) {
    assert.equal(point.positionSource, 'geo');
    assert.ok(Number.isFinite(point.distanceMeters) && point.distanceMeters >= 0);
    const distance = Math.sqrt(point.x * point.x + point.y * point.y);
    assert.ok(distance <= 0.94 + 1e-6, '经纬度投影点位应落在最大半径内');
  });

  const fallback = MapModel.buildMapModel([
    { id: 'no-location', name: '无坐标片区', score: 50, area: { bearing: 90, distanceLevel: 2 } }
  ], { useGeo: true, destination: destination });
  assert.equal(fallback.points.length, 1);
  assert.equal(fallback.points[0].positionSource, 'schematic', '无坐标片区应回退到示意坐标');
  assert.equal(fallback.positionSource, 'schematic');
  assert.ok(fallback.points[0].x > 0);
});

/* ------------------------- 智能推荐解释 ------------------------- */

test('榜首推荐解读：包含四段结构、权重拆解与示例数据声明', function () {
  const target = Scoring.evaluateArea(areas[1], {
    maxCommute: 45,
    weights: Scoring.DEFAULT_WEIGHTS
  });
  const rec = Scoring.buildRecommendation(target, { total: 4, rank: 1 });

  assert.ok(rec, '应返回推荐解读对象');
  assert.equal(rec.name, '配套好但通勤中等');
  assert.deepEqual(rec.sections.map(function (s) { return s.key; }), ['why', 'suitable', 'weakness', 'balance']);
  assert.equal(rec.sections.length, 4);
  assert.ok(rec.headline.indexOf('配套好但通勤中等') >= 0);
  assert.ok(rec.headline.indexOf('第 1') >= 0);
  rec.sections.forEach(function (section) {
    assert.ok(section.title.length > 0);
    assert.ok(section.text.length > 20, section.key + ' 文案应有实质内容');
  });

  const why = rec.sections.find(function (s) { return s.key === 'why'; }).text;
  assert.ok(why.indexOf('50%') >= 0 && why.indexOf('30%') >= 0 && why.indexOf('20%') >= 0, '应说明当前权重');
  assert.ok(why.indexOf('88.5') >= 0 || why.indexOf('88.50') >= 0, '应给出生活便利分' );
  const weakness = rec.sections.find(function (s) { return s.key === 'weakness'; }).text;
  assert.ok(weakness.indexOf('换乘') >= 0, '短板应指出需要换乘');
  assert.ok(rec.caveat.indexOf('示例') >= 0, '应声明示例数据边界');
  assert.equal(Scoring.buildRecommendation(null), null);
  assert.equal(Scoring.buildRecommendation({}), null);
});

test('榜首推荐解读：超上限片区的短板与平衡说明会明确指出超出上限', function () {
  const over = Scoring.evaluateArea(areas[2], {
    maxCommute: 45,
    weights: Scoring.DEFAULT_WEIGHTS
  });
  assert.equal(over.overLimit, true);
  const rec = Scoring.buildRecommendation(over, { total: 4, rank: 4 });
  assert.ok(rec.headline.indexOf('超出上限') >= 0);
  const why = rec.sections.find(function (s) { return s.key === 'why'; }).text;
  const weakness = rec.sections.find(function (s) { return s.key === 'weakness'; }).text;
  const balance = rec.sections.find(function (s) { return s.key === 'balance'; }).text;
  assert.ok(why.indexOf('降权') >= 0);
  assert.ok(weakness.indexOf('超过你设定的') >= 0);
  assert.ok(balance.indexOf('上限') >= 0);
  assert.ok(rec.headline.indexOf('备选') >= 0);
});

test('榜首推荐解读：权重变化会改变主导维度与适住人群文案', function () {
  const target = areas[0];
  const commuteHeavy = Scoring.evaluateArea(target, {
    maxCommute: 60,
    weights: { commute: 10, convenience: 0, rent: 0 }
  });
  const convenienceHeavy = Scoring.evaluateArea(target, {
    maxCommute: 60,
    weights: { commute: 0, convenience: 10, rent: 0 }
  });
  const rentHeavy = Scoring.evaluateArea(target, {
    maxCommute: 60,
    weights: { commute: 0, convenience: 0, rent: 10 }
  });

  const recA = Scoring.buildRecommendation(commuteHeavy, { total: 4, rank: 1 });
  const recB = Scoring.buildRecommendation(convenienceHeavy, { total: 4, rank: 1 });
  const recC = Scoring.buildRecommendation(rentHeavy, { total: 4, rank: 1 });

  assert.ok(recA.sections[0].text.indexOf('通勤时间在你这里权重最高') >= 0);
  assert.ok(recB.sections[0].text.indexOf('生活便利在你这里权重最高') >= 0);
  assert.ok(recC.sections[0].text.indexOf('租金友好在你这里权重最高') >= 0);

  const suitableA = recA.sections.find(function (s) { return s.key === 'suitable'; }).text;
  const suitableB = recB.sections.find(function (s) { return s.key === 'suitable'; }).text;
  const suitableC = recC.sections.find(function (s) { return s.key === 'suitable'; }).text;
  assert.notEqual(suitableA, suitableB);
  assert.notEqual(suitableB, suitableC);
  assert.notEqual(suitableA, suitableC);
});

/* ------------------------- 适配层：mock 实时模式（不真实联网） ------------------------- */

test('适配层 parseTransit：顶层 duration/walking_distance 解析、cost 回退与最快方案选择', function () {
  const data = {
    route: {
      transits: [
        { duration: 2400, walking_distance: 500, segments: [] },
        { cost: { duration: 1200, walking_distance: 300 }, segments: [] },
        { duration: 3600, walking_distance: 700, segments: [] },
        { duration: 0, walking_distance: 100, segments: [] },
        { duration: 'not-a-number', walking_distance: 100, segments: [] }
      ]
    }
  };
  const best = Adapter.parseTransit(data);
  assert.ok(best, '应返回有效方案');
  assert.equal(best.durationSeconds, 1200, '应选耗时最短（兼容 cost.duration）方案');
  assert.equal(best.walkMeters, 300, '应取 cost.walking_distance');
  assert.equal(best.transfers, 0);
});

test('适配层 parseTransit：乘车段推导换乘，顶层无步行时累加步行段', function () {
  const data = {
    route: {
      transits: [
        {
          duration: 1800,
          segments: [
            { walking: { distance: 200 } },
            { bus: { buslines: [{ name: '1路' }] } },
            { railway: { name: '地铁2号线' } }
          ]
        }
      ]
    }
  };
  const best = Adapter.parseTransit(data);
  assert.ok(best);
  assert.equal(best.transfers, 1, '两个乘车段应推导为 1 次换乘');
  assert.equal(best.walkMeters, 200, '顶层无 walking_distance 时应累加步行段');
});

test('适配层 parseTransit：耗时 <=0 或无法解析的方案全部无效时返回 null', function () {
  assert.equal(Adapter.parseTransit(null), null);
  assert.equal(Adapter.parseTransit({}), null);
  assert.equal(Adapter.parseTransit({ route: { transits: [] } }), null);
  assert.equal(Adapter.parseTransit({ route: { transits: [{ duration: 0 }, { cost: {} }, { duration: -5 }] } }), null);
});

test('适配层实时模式：transitRoute 无有效方案时抛错，不输出 1 分钟假数据',
  withConfig({ amapKey: 'test-key', city: '西安' },
    withFetch(function (url) {
      if (url.indexOf('/v3/direction/transit/integrated') >= 0) {
        return jsonResponse({ status: '1', route: { transits: [{ duration: 0, walking_distance: 0 }] } });
      }
      return jsonResponse({ status: '1', count: '0', pois: [] });
    }, async function () {
      await assert.rejects(
        Adapter.transitRoute({
          origin: { lng: 108.9, lat: 34.2 },
          destination: { lng: 108.83, lat: 34.165 },
          city: '西安',
          cityd: '西安'
        }),
        /公交通勤方案/,
        '全部方案无效时应抛错而不是返回 1 分钟'
      );
    })));

test('适配层实时模式：geocode 解析高德返回',
  withConfig({ amapKey: 'test-key', city: '西安' },
    withFetch(function () {
      return jsonResponse({
        status: '1',
        geocodes: [{
          formatted_address: '陕西省西安市长安区西长安街618号',
          location: '108.897036,34.150001',
          city: '西安市',
          adcode: '610116',
          province: '陕西省'
        }]
      });
    }, async function () {
      const result = await Adapter.geocode('西安邮电大学长安校区');
      assert.equal(result.isSample, false);
      assert.equal(result.name, '陕西省西安市长安区西长安街618号');
      approx(result.location.lng, 108.897036, 1e-6);
      approx(result.location.lat, 34.150001, 1e-6);
      assert.equal(result.city, '西安市');
    })));

test('适配层实时模式：poiAround 按高德 count 映射密度分',
  withConfig({ amapKey: 'test-key', city: '西安' },
    withFetch(function (url) {
      let count = 0;
      if (url.indexOf('types=050000') >= 0) count = 60;   // 餐饮 fullCount 120 → 50
      else if (url.indexOf('types=060400') >= 0) count = 25; // 超市 fullCount 25 → 100
      else if (url.indexOf('types=090100') >= 0) count = 4;  // 医院 fullCount 8 → 50
      else if (url.indexOf('types=110100') >= 0) count = 0;  // 公园 fullCount 5 → 0
      return jsonResponse({ status: '1', count: String(count), pois: [] });
    }, async function () {
      const result = await Adapter.poiAround({ location: { lng: 108.9, lat: 34.2 }, radius: 1000 });
      assert.equal(result.isSample, false);
      assert.equal(result.density.food, 50);
      assert.equal(result.density.market, 100);
      assert.equal(result.density.hospital, 50);
      assert.equal(result.density.park, 0);
      assert.equal(result.counts.food, 60);
    })));

test('适配层请求超时：fetch 收到 AbortSignal，AbortError 转成超时错误，超时常量 10 秒',
  withConfig({ amapKey: 'test-key', city: '西安' },
    withFetch(function (url, options) {
      lastFetchOptions = options || null;
      const err = new Error('Aborted');
      err.name = 'AbortError';
      return Promise.reject(err);
    }, async function () {
      assert.equal(Adapter.AMAP_REQUEST_TIMEOUT_MS, 10000, '单次请求超时应为 10 秒');
      assert.equal(Adapter.MAX_CONCURRENT_AREAS, 6, '并发池上限应为 6');
      await assert.rejects(
        Adapter.geocode('西安邮电大学长安校区'),
        /超时/,
        'AbortError 应被转成超时错误'
      );
      assert.ok(lastFetchOptions, 'fetch 应被调用');
      assert.ok(lastFetchOptions.signal, 'fetch 应收到 AbortSignal');
      assert.equal(typeof lastFetchOptions.signal.aborted, 'boolean', 'AbortSignal 应为合法对象');
      lastFetchOptions = null;
    })));

test('适配层并发池：最多 limit 个任务同时在飞，顺序保持不变，单任务失败不影响其它任务', async function () {
  let active = 0;
  let maxActive = 0;

  function worker(item) {
    active += 1;
    maxActive = Math.max(maxActive, active);
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        active -= 1;
        if (item === 'fail') reject(new Error('boom'));
        else resolve(item + ':ok');
      }, item === 'fail' ? 5 : 15);
    });
  }

  const items = ['a', 'b', 'c', 'fail', 'd', 'e', 'f', 'g'];
  const results = await Adapter.runWithConcurrency(items, 3, worker);

  assert.equal(maxActive, 3, '同时在飞的任务数不应超过并发上限');
  assert.equal(results.length, items.length, '结果数量应与输入一致');
  assert.deepEqual(
    results.map(function (r) { return r.status; }),
    ['fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled'],
    '单个失败应标记为 rejected，其余仍为 fulfilled'
  );
  assert.equal(results[3].reason.message, 'boom');
  assert.equal(results[0].value, 'a:ok', '结果顺序应与输入一致');
  assert.equal(results[7].value, 'g:ok', '结果顺序应与输入一致');

  const empty = await Adapter.runWithConcurrency([], 6, worker);
  assert.deepEqual(empty, [], '空输入应返回空数组');
});

test('适配层部分失败：单个片区失败不影响其余片区，全部失败时 resolved 为空',
  withConfig({ amapKey: 'test-key', city: '西安' },
    withFetch(function (url) {
      // 韦曲片区的 origin/location 坐标经 URLSearchParams 编码后为 108.934632%2C34.158892，
      // 这里用经度 108.934632（8 个种子中唯一）识别韦曲并让其请求直接失败，其余片区正常。
      if (url.indexOf('108.934632') >= 0) {
        throw new Error('模拟韦曲片区请求失败');
      }
      if (url.indexOf('/v3/geocode/geo') >= 0) {
        return jsonResponse({
          status: '1',
          geocodes: [{ formatted_address: '西安邮电大学长安校区', location: '108.897036,34.150001', city: '西安市', adcode: '610116' }]
        });
      }
      if (url.indexOf('/v3/direction/transit/integrated') >= 0) {
        return jsonResponse({ status: '1', route: { transits: [{ duration: 1800, walking_distance: 300, segments: [] }] } });
      }
      if (url.indexOf('types=150500') >= 0) {
        return jsonResponse({ status: '1', pois: [{ distance: '500' }] });
      }
      return jsonResponse({ status: '1', count: '10', pois: [] });
    }, async function () {
      const destination = await Adapter.geocode('西安邮电大学长安校区');
      const result = await Adapter.loadCandidateAreas(destination);

      assert.equal(result.resolved.length, 7, '7 个片区应成功加载');
      assert.equal(result.failures.length, 1, '1 个片区应标记失败');
      assert.equal(result.failures[0].name, '韦曲', '失败片区应为韦曲');
      assert.equal(result.failures[0].id, 'weiqu');
      assert.ok(result.resolved.every(function (area) { return area.id !== 'weiqu'; }), '失败的韦曲不应出现在 resolved');
      result.resolved.forEach(function (area) {
        assert.equal(area.dataSource, 'amap');
        assert.ok(Number.isFinite(area.commuteMinutes));
        assert.ok(area.poi && Number.isFinite(area.poi.food));
      });
    })));

test('适配层示例模式：三个接口都不调用 fetch（零网络请求）',
  withConfig(undefined,
    withSessionStorage(undefined,
      withFetch(function () {
        throw new Error('示例模式不应调用 fetch');
      }, async function () {
        const destination = await Adapter.geocode('任意地址');
        const transit = await Adapter.transitRoute({
          areaId: 'xiaozhai',
          origin: { lng: 1, lat: 1 },
          destination: { lng: 2, lat: 2 }
        });
        const poi = await Adapter.poiAround({ areaId: 'xiaozhai', location: { lng: 1, lat: 1 } });
        assert.equal(destination.isSample, true);
        assert.equal(transit.isSample, true);
        assert.equal(poi.isSample, true);
      }))));

test('适配层坐标解析：字符串坐标需通过数值校验，非法串抛错且不发起请求',
  withConfig({ amapKey: 'test-key', city: '西安' },
    withFetch(function () {
      throw new Error('非法坐标不应发起 fetch');
    }, async function () {
      await assert.rejects(
        Adapter.transitRoute({
          origin: 'abc,def',
          destination: { lng: 108.83, lat: 34.165 },
          city: '西安',
          cityd: '西安'
        }),
        /坐标格式/
      );
      await assert.rejects(
        Adapter.transitRoute({
          origin: '108.9',
          destination: { lng: 108.83, lat: 34.165 },
          city: '西安',
          cityd: '西安'
        }),
        /坐标格式/
      );
    })));

test('适配层 Key 来源：sessionStorage 优先、config.js 兜底',
  withConfig({ amapKey: 'config-key', city: '西安' },
    withSessionStorage(createStorage(), async function () {
      globalThis.sessionStorage.setItem('gaode-commute-radar:amap-key', 'session-key');
      assert.equal(Adapter.getKeySource(), 'session');
      assert.equal(Adapter.getConfig().amapKey, 'session-key', '会话 Key 应优先于 config Key');
      assert.equal(Adapter.getMode().mode, 'amap');

      globalThis.sessionStorage.removeItem('gaode-commute-radar:amap-key');
      assert.equal(Adapter.getKeySource(), 'config');
      assert.equal(Adapter.getConfig().amapKey, 'config-key', '无会话 Key 时应回退到 config Key');
    })));

test('适配层会话 Key：setSessionKey / hasSessionKey / clearSessionKey',
  withConfig(undefined,
    withSessionStorage(createStorage(), async function () {
      assert.equal(Adapter.hasSessionKey(), false);
      assert.equal(Adapter.setSessionKey('   '), false, '空白 Key 不应写入');
      assert.equal(Adapter.setSessionKey('session-secret'), true);
      assert.equal(Adapter.hasSessionKey(), true);
      assert.equal(Adapter.getKeySource(), 'session');
      Adapter.clearSessionKey();
      assert.equal(Adapter.hasSessionKey(), false);
      assert.equal(Adapter.getKeySource(), 'none');
    })));

/* ------------------------- 运行器 ------------------------- */

(async function run() {
  let passed = 0;
  const failures = [];

  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      console.log('  ✓ ' + item.name);
    } catch (error) {
      failures.push(item.name);
      console.error('  ✗ ' + item.name);
      console.error('    ' + String(error && error.message ? error.message : error).split('\n').join('\n    '));
    }
  }

  console.log('\n测试结果：' + passed + '/' + tests.length + ' 项通过');
  if (failures.length) {
    console.error('失败项：' + failures.join('；'));
    process.exitCode = 1;
  }
})();
