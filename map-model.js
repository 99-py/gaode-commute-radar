/**
 * 实习/租房通勤雷达 - 示意地图模型（纯函数）
 *
 * 职责：
 *   1. 把片区数据换算成以目的地为中心的归一化平面坐标（x/y ∈ [-1, 1]，y 向上为负）；
 *   2. 示例模式：使用片区的相对方位角 bearing 与距离等级 distanceLevel 做示意定位；
 *   3. 真实模式：预留经纬度投影函数 projectLngLat，供接入高德地理编码/片区坐标后使用；
 *   4. 根据综合分生成点位颜色与半径。
 *
 * 说明：所有函数均为纯函数，不读写 DOM、不联网、不依赖时间，可在 Node 中直接测试。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CommuteMapModel = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : {}, function () {
  'use strict';

  /** 示例模式距离等级范围（1 最近，5 最远） */
  const MIN_DISTANCE_LEVEL = 1;
  const MAX_DISTANCE_LEVEL = 5;

  /** 示例模式点位到圆心的归一化半径：等级 1 与等级 5 对应的范围 */
  const INNER_RADIUS = 0.22;
  const OUTER_RADIUS = 0.94;

  /** 经纬度投影默认覆盖距离（米）与最大归一化半径 */
  const DEFAULT_GEO_MAX_METERS = 20000;
  const MAX_UNIT_RADIUS = 0.94;

  /** 每度经纬度对应的近似米数（局部等距圆柱投影） */
  const METERS_PER_LNG_DEGREE = 111320;
  const METERS_PER_LAT_DEGREE = 110540;

  /** 综合分颜色分档：同时用于地图点位和地图图例 */
  const SCORE_BANDS = Object.freeze([
    { key: 'high', min: 80, max: 100, color: '#0f8a5f', label: '80 分及以上' },
    { key: 'good', min: 65, max: 79.999, color: '#155eef', label: '65–79 分' },
    { key: 'fair', min: 50, max: 64.999, color: '#b86e00', label: '50–64 分' },
    { key: 'low', min: 0, max: 49.999, color: '#b42318', label: '50 分以下' }
  ]);

  function toFiniteNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function round1(value) {
    return Math.round(value * 10) / 10;
  }

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  /** 坐标专用：null / 空字符串 / 布尔值不应被 Number() 当成 0 */
  function toCoordinate(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
      return NaN;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
  }

  function normalizeBearing(value) {
    const n = toFiniteNumber(value, 0);
    return ((n % 360) + 360) % 360;
  }

  /**
   * 综合分 -> 点位样式。
   * 半径随综合分线性增大（6–14 px），颜色按 4 档区分好坏。
   */
  function scoreToStyle(score) {
    const safeScore = clamp(toFiniteNumber(score, 0), 0, 100);
    let band = SCORE_BANDS[SCORE_BANDS.length - 1];
    for (let i = 0; i < SCORE_BANDS.length; i += 1) {
      if (safeScore >= SCORE_BANDS[i].min) {
        band = SCORE_BANDS[i];
        break;
      }
    }
    return {
      score: safeScore,
      color: band.color,
      band: band.key,
      bandLabel: band.label,
      radius: round1(6 + (safeScore / 100) * 8)
    };
  }

  /**
   * 示例模式：方位角 + 距离等级 -> 归一化平面坐标。
   * 0° 指向正北（画面向上），顺时针增大（90° 为正东）。
   *
   * @param {number} bearing 方位角（度）
   * @param {number} distanceLevel 距离等级 1-5
   */
  function bearingToUnit(bearing, distanceLevel) {
    const b = normalizeBearing(bearing);
    const level = clamp(
      Math.round(toFiniteNumber(distanceLevel, MIN_DISTANCE_LEVEL)),
      MIN_DISTANCE_LEVEL,
      MAX_DISTANCE_LEVEL
    );
    const ratio = (level - MIN_DISTANCE_LEVEL) / (MAX_DISTANCE_LEVEL - MIN_DISTANCE_LEVEL);
    const radius = INNER_RADIUS + (OUTER_RADIUS - INNER_RADIUS) * ratio;
    const rad = (b * Math.PI) / 180;
    return {
      x: Math.sin(rad) * radius,
      y: -Math.cos(rad) * radius,
      radius: radius,
      bearing: b,
      distanceLevel: level
    };
  }

  /**
   * 真实 API 模式预留：经纬度 -> 以目的地为原点的归一化平面投影。
   * 采用局部等距圆柱近似（按目的地纬度修正经度方向），适合城市尺度的示意地图，
   * 不用于精确测距。超出 maxDistanceMeters 的点会沿方位角收拢到最大半径。
   *
   * @param {{lng:number, lat:number}} location 片区坐标
   * @param {{lng:number, lat:number}} destination 目的地坐标
   * @param {{maxDistanceMeters?:number, maxRadius?:number}} [options]
   * @returns {Object|null} 坐标无效时返回 null
   */
  function projectLngLat(location, destination, options) {
    const lng = toCoordinate(location && location.lng);
    const lat = toCoordinate(location && location.lat);
    const destLng = toCoordinate(destination && destination.lng);
    const destLat = toCoordinate(destination && destination.lat);
    if (![lng, lat, destLng, destLat].every(Number.isFinite)) {
      return null;
    }

    const opts = options || {};
    const requestedMax = toFiniteNumber(opts.maxDistanceMeters, 0);
    const maxMeters = requestedMax > 0 ? requestedMax : DEFAULT_GEO_MAX_METERS;
    const maxRadius = clamp(toFiniteNumber(opts.maxRadius, MAX_UNIT_RADIUS), 0.05, 0.98);

    const latRad = (destLat * Math.PI) / 180;
    const dxMeters = (lng - destLng) * Math.cos(latRad) * METERS_PER_LNG_DEGREE;
    const dyMeters = (lat - destLat) * METERS_PER_LAT_DEGREE;
    const distanceMeters = Math.sqrt(dxMeters * dxMeters + dyMeters * dyMeters);
    const bearing = normalizeBearing((Math.atan2(dxMeters, dyMeters) * 180) / Math.PI);

    let radius = (distanceMeters / maxMeters) * maxRadius;
    const clamped = radius > maxRadius;
    if (clamped) radius = maxRadius;
    if (radius < 0) radius = 0;

    const rad = (bearing * Math.PI) / 180;
    return {
      x: Math.sin(rad) * radius,
      y: -Math.cos(rad) * radius,
      radius: radius,
      bearing: bearing,
      distanceMeters: round1(distanceMeters),
      clamped: clamped
    };
  }

  /**
   * 把归一化坐标换算为 SVG 画布坐标。
   *
   * @param {{x:number, y:number}} point buildMapModel 生成的点
   * @param {{centerX?:number, centerY?:number, radius?:number}} layout
   */
  function toCanvasPoint(point, layout) {
    const l = layout || {};
    const centerX = toFiniteNumber(l.centerX, 210);
    const centerY = toFiniteNumber(l.centerY, 210);
    const radius = toFiniteNumber(l.radius, 150);
    return {
      cx: round1(centerX + toFiniteNumber(point && point.x, 0) * radius),
      cy: round1(centerY + toFiniteNumber(point && point.y, 0) * radius)
    };
  }

  function resolveLocation(item) {
    const area = item && item.area ? item.area : (item || {});
    return area.location || (item && item.location) || null;
  }

  /**
   * 把已评估的片区列表转换为地图点位模型。
   *
   * @param {Array} items evaluateArea / rankAreas 的结果列表（也兼容原始片区数据）
   * @param {Object} [options]
   * @param {boolean} [options.useGeo] 真实模式：优先使用经纬度投影
   * @param {{lng:number, lat:number}} [options.destination] 目的地坐标
   * @param {number} [options.maxDistanceMeters] 经纬度投影最大距离
   * @returns {{points:Array, positionSource:string}} points 按综合分升序（高分后绘制、显示在最上层）
   */
  function buildMapModel(items, options) {
    const opts = options || {};
    const useGeo = Boolean(opts.useGeo);
    const destination = opts.destination;
    const list = Array.isArray(items) ? items : [];

    let maxMeters = toFiniteNumber(opts.maxDistanceMeters, 0);
    if (useGeo && maxMeters <= 0) {
      let observedMax = 0;
      list.forEach(function (item) {
        const probe = projectLngLat(resolveLocation(item), destination);
        if (probe) observedMax = Math.max(observedMax, probe.distanceMeters);
      });
      maxMeters = Math.max(DEFAULT_GEO_MAX_METERS, observedMax * 1.1);
    }

    const points = list.map(function (item) {
      const area = item && item.area ? item.area : (item || {});
      const score = clamp(toFiniteNumber(item && item.score, toFiniteNumber(area.score, 0)), 0, 100);
      const style = scoreToStyle(score);

      let position = null;
      let positionSource = 'schematic';

      if (useGeo) {
        position = projectLngLat(resolveLocation(item), destination, {
          maxDistanceMeters: maxMeters > 0 ? maxMeters : DEFAULT_GEO_MAX_METERS
        });
        if (position) {
          positionSource = 'geo';
        }
      }

      if (!position) {
        const bearing = area.bearing !== undefined ? area.bearing : (item && item.bearing);
        const level = area.distanceLevel !== undefined ? area.distanceLevel : (item && item.distanceLevel);
        position = bearingToUnit(bearing, level);
        positionSource = 'schematic';
      }

      const commuteMinutes = item && item.commute
        ? toFiniteNumber(item.commute.minutes, 0)
        : toFiniteNumber(area.commuteMinutes, 0);

      return {
        id: (item && item.id) || area.id || 'unknown',
        name: (item && item.name) || area.name || '未命名片区',
        score: round1(score),
        rank: item && item.rank ? item.rank : null,
        overLimit: Boolean(item && item.overLimit),
        commuteMinutes: commuteMinutes,
        x: round2(position.x),
        y: round2(position.y),
        radiusUnit: round2(position.radius),
        bearing: round1(position.bearing),
        distanceLevel: position.distanceLevel !== undefined ? position.distanceLevel : null,
        distanceMeters: position.distanceMeters !== undefined ? position.distanceMeters : null,
        color: style.color,
        radiusPx: style.radius,
        band: style.band,
        bandLabel: style.bandLabel,
        positionSource: positionSource
      };
    });

    points.sort(function (a, b) {
      return a.score - b.score || a.name.localeCompare(b.name, 'zh-Hans-CN');
    });

    const hasGeo = points.some(function (p) { return p.positionSource === 'geo'; });
    let positionSource = 'schematic';
    if (useGeo && points.length && points.every(function (p) { return p.positionSource === 'geo'; })) {
      positionSource = 'geo';
    } else if (hasGeo) {
      positionSource = 'mixed';
    }

    return { points: points, positionSource: positionSource };
  }

  return {
    MIN_DISTANCE_LEVEL: MIN_DISTANCE_LEVEL,
    MAX_DISTANCE_LEVEL: MAX_DISTANCE_LEVEL,
    INNER_RADIUS: INNER_RADIUS,
    OUTER_RADIUS: OUTER_RADIUS,
    DEFAULT_GEO_MAX_METERS: DEFAULT_GEO_MAX_METERS,
    MAX_UNIT_RADIUS: MAX_UNIT_RADIUS,
    SCORE_BANDS: SCORE_BANDS,
    scoreToStyle: scoreToStyle,
    bearingToUnit: bearingToUnit,
    projectLngLat: projectLngLat,
    toCanvasPoint: toCanvasPoint,
    buildMapModel: buildMapModel
  };
});
