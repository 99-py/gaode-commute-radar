/**
 * 实习/租房通勤雷达 - 高德数据适配层
 *
 * 对外暴露与高德 Web 服务 API 对应的三个接口：
 *   - geocode(address)                 -> 地理编码   /v3/geocode/geo
 *   - poiAround({ location, radius })  -> 周边 POI   /v3/place/around
 *   - transitRoute({ origin, destination, city }) -> 公交路径规划 /v3/direction/transit/integrated
 *
 * 运行模式由 Key 决定（sessionStorage 优先，config.js 兜底）：
 *   - Key 为空（默认）：返回内置示例数据，绝不发起网络请求；
 *   - Key 非空：调用真实高德 Web 服务，并把结果整理成与示例模式一致的结构。
 *
 * 说明：Key 只从页面会话（sessionStorage）或 config 读取，本文件不包含、不打印任何真实 Key。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.AmapAdapter = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : {}, function (root) {
  'use strict';

  const DEFAULT_CITY = '西安';
  const SAMPLE_DESTINATION = Object.freeze({
    name: '西安邮电大学长安校区',
    address: '陕西省西安市长安区西长安街 618 号',
    city: '西安',
    adcode: '610116',
    location: Object.freeze({ lng: 108.830, lat: 34.165 })
  });

  /**
   * 内置示例片区（8 个西安真实片区名）。
   * 注意：通勤时间、换乘、步行、地铁站距离、POI 密度分、租金区间仍全部是演示用示例数值，
   * 不是真实测量或真实市场数据。
   *
   * location：2026-12-18 用高德 Web 服务地理编码 / POI 搜索校准的片区代表点（高德校准值），
   * 不是行政边界中心点。来源：
   *   长安大学城 = POI「长安大学城」；郭杜 = 地理编码「郭杜街道」；韦曲 = 地理编码「韦曲街道」；
   *   航天城 = POI「西安航天基地」；电子城 = POI「赛格电子市场」（电子一路）；
   *   小寨 = 地理编码「小寨」；大雁塔 = 地理编码「大雁塔」；曲江 = POI「曲江池遗址公园」。
   *
   * 示意地图补充字段（仅示例模式 / 真实模式回退时使用）：
   *   - bearing: 以目的地为原点的方位角，0° = 正北，顺时针增加；
   *   - distanceLevel: 1-5 距离等级（1 最近、5 最远），仅用于示意地图的相对位置，
   *     不代表真实比例尺。真实模式优先使用经纬度投影（见 map-model.js projectLngLat）。
   */
  const SAMPLE_AREAS = Object.freeze([
    {
      id: 'changandaxuecheng',
      name: '长安大学城',
      city: '西安',
      location: { lng: 108.912953, lat: 34.158622 },
      bearing: 70,
      distanceLevel: 1,
      commuteMinutes: 12,
      transfers: 0,
      walkMeters: 420,
      subwayMeters: 760,
      poi: { food: 72, market: 65, hospital: 48, park: 70 },
      rentMin: 1050,
      rentMax: 1500
    },
    {
      id: 'guodu',
      name: '郭杜',
      city: '西安',
      location: { lng: 108.869025, lat: 34.160310 },
      bearing: 100,
      distanceLevel: 2,
      commuteMinutes: 16,
      transfers: 0,
      walkMeters: 560,
      subwayMeters: 980,
      poi: { food: 68, market: 62, hospital: 55, park: 52 },
      rentMin: 900,
      rentMax: 1350
    },
    {
      id: 'weiqu',
      name: '韦曲',
      city: '西安',
      location: { lng: 108.934632, lat: 34.158892 },
      bearing: 97,
      distanceLevel: 3,
      commuteMinutes: 22,
      transfers: 0,
      walkMeters: 480,
      subwayMeters: 420,
      poi: { food: 88, market: 85, hospital: 78, park: 60 },
      rentMin: 1100,
      rentMax: 1700
    },
    {
      id: 'hangtiancheng',
      name: '航天城',
      city: '西安',
      location: { lng: 108.974975, lat: 34.177975 },
      bearing: 84,
      distanceLevel: 3,
      commuteMinutes: 31,
      transfers: 1,
      walkMeters: 350,
      subwayMeters: 260,
      poi: { food: 78, market: 72, hospital: 58, park: 66 },
      rentMin: 1300,
      rentMax: 2000
    },
    {
      id: 'dianzicheng',
      name: '电子城',
      city: '西安',
      location: { lng: 108.914026, lat: 34.216299 },
      bearing: 64,
      distanceLevel: 3,
      commuteMinutes: 38,
      transfers: 1,
      walkMeters: 400,
      subwayMeters: 520,
      poi: { food: 82, market: 78, hospital: 65, park: 55 },
      rentMin: 1400,
      rentMax: 2100
    },
    {
      id: 'xiaozhai',
      name: '小寨',
      city: '西安',
      location: { lng: 108.946214, lat: 34.224873 },
      bearing: 55,
      distanceLevel: 4,
      commuteMinutes: 42,
      transfers: 1,
      walkMeters: 380,
      subwayMeters: 310,
      poi: { food: 96, market: 92, hospital: 88, park: 68 },
      rentMin: 1700,
      rentMax: 2600
    },
    {
      id: 'dayanta',
      name: '大雁塔',
      city: '西安',
      location: { lng: 108.964176, lat: 34.218229 },
      bearing: 64,
      distanceLevel: 4,
      commuteMinutes: 48,
      transfers: 1,
      walkMeters: 450,
      subwayMeters: 380,
      poi: { food: 92, market: 86, hospital: 80, park: 85 },
      rentMin: 1600,
      rentMax: 2500
    },
    {
      id: 'qujiang',
      name: '曲江',
      city: '西安',
      location: { lng: 108.984261, lat: 34.202160 },
      bearing: 73,
      distanceLevel: 5,
      commuteMinutes: 55,
      transfers: 1,
      walkMeters: 520,
      subwayMeters: 850,
      poi: { food: 84, market: 80, hospital: 62, park: 90 },
      rentMin: 1800,
      rentMax: 2800
    }
  ]);

  /** 真实模式：把高德周边搜索的 POI 数量映射为 0-100 密度分时使用的“满分数量”（1000 米半径） */
  const POI_CATEGORIES = Object.freeze([
    { key: 'food', label: '餐饮', types: '050000', fullCount: 120 },
    { key: 'market', label: '超市', types: '060400', fullCount: 25 },
    { key: 'hospital', label: '医院', types: '090100', fullCount: 8 },
    { key: 'park', label: '公园', types: '110100', fullCount: 5 }
  ]);

  function clone(value) {
    if (typeof structuredClone === 'function') {
      return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalizeText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  var SESSION_KEY_NAME = 'gaode-commute-radar:amap-key';

  /** 录屏/本地演示时临时填入的 Key 只存 sessionStorage，关标签页即消失，永不进仓库。 */
  function getSessionKey() {
    try {
      if (root && root.sessionStorage) {
        return normalizeText(root.sessionStorage.getItem(SESSION_KEY_NAME));
      }
    } catch (error) { /* file:// 等场景可能禁用 storage，静默回退到 config */ }
    return '';
  }

  function setSessionKey(key) {
    var value = normalizeText(key);
    if (!value) return false;
    try {
      root.sessionStorage.setItem(SESSION_KEY_NAME, value);
      return true;
    } catch (error) {
      return false;
    }
  }

  function clearSessionKey() {
    try {
      if (root && root.sessionStorage) root.sessionStorage.removeItem(SESSION_KEY_NAME);
    } catch (error) { /* 忽略 */ }
  }

  /** Key 优先取 sessionStorage 临时填入，其次 config.js；默认空 = 示例模式 */
  function getConfig() {
    const cfg = (root && root.RADAR_CONFIG && typeof root.RADAR_CONFIG === 'object')
      ? root.RADAR_CONFIG
      : {};
    return {
      amapKey: getSessionKey() || normalizeText(cfg.amapKey),
      city: normalizeText(cfg.city) || DEFAULT_CITY
    };
  }

  /** Key 来源：session（页面会话临时填入，优先）| config（config.js 兜底）| none（无 Key） */
  function getKeySource() {
    if (getSessionKey().length > 0) return 'session';
    const cfg = (root && root.RADAR_CONFIG && typeof root.RADAR_CONFIG === 'object')
      ? root.RADAR_CONFIG
      : {};
    return normalizeText(cfg.amapKey).length > 0 ? 'config' : 'none';
  }

  function getMode() {
    const hasKey = getConfig().amapKey.length > 0;
    return {
      mode: hasKey ? 'amap' : 'sample',
      hasKey: hasKey,
      label: hasKey ? '高德实时模式' : '示例数据模式'
    };
  }

  function isSampleMode() {
    return !getMode().hasKey;
  }

  function getCandidateAreas() {
    return clone(SAMPLE_AREAS);
  }

  function findSampleArea(areaId) {
    const area = SAMPLE_AREAS.find(function (item) { return item.id === areaId; });
    if (!area) {
      throw new Error('示例模式未找到片区：' + String(areaId || '（空）'));
    }
    return area;
  }

  function toLocationString(location) {
    if (typeof location === 'string') {
      const parts = location.split(',');
      if (parts.length === 2) {
        const lng = Number(parts[0].trim());
        const lat = Number(parts[1].trim());
        if (Number.isFinite(lng) && Number.isFinite(lat)) {
          return lng + ',' + lat;
        }
      }
      throw new Error('坐标格式应为 "lng,lat" 或 { lng, lat }');
    }
    if (location && Number.isFinite(Number(location.lng)) && Number.isFinite(Number(location.lat))) {
      return Number(location.lng) + ',' + Number(location.lat);
    }
    throw new Error('缺少有效坐标');
  }

  function buildUrl(path, params) {
    const search = new URLSearchParams();
    Object.keys(params).forEach(function (key) {
      const value = params[key];
      if (value !== undefined && value !== null && value !== '') {
        search.set(key, String(value));
      }
    });
    return 'https://restapi.amap.com' + path + '?' + search.toString();
  }

  /** 单次高德 Web 服务请求超时时间（毫秒）。超时会中止请求并抛错，避免请求悬挂卡死页面。 */
  const AMAP_REQUEST_TIMEOUT_MS = 10000;

  async function amapRequest(path, params) {
    const config = getConfig();
    if (!config.amapKey) {
      throw new Error('未配置高德 Key，无法调用高德 Web 服务');
    }
    const url = buildUrl(path, Object.assign({ key: config.amapKey, output: 'JSON' }, params));

    // 用 AbortController 给请求加 10 秒超时；老浏览器不支持 AbortController 时退化为不设超时。
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(function () { controller.abort(); }, AMAP_REQUEST_TIMEOUT_MS)
      : null;

    let response;
    try {
      response = await fetch(url, {
        method: 'GET',
        mode: 'cors',
        signal: controller ? controller.signal : undefined
      });
    } catch (error) {
      if (controller && error && error.name === 'AbortError') {
        throw new Error('高德接口请求超时（' + Math.round(AMAP_REQUEST_TIMEOUT_MS / 1000) + ' 秒未响应）');
      }
      throw new Error('无法连接高德 Web 服务（请检查网络或浏览器跨域限制）：' + (error && error.message ? error.message : '网络错误'));
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!response.ok) {
      throw new Error('高德接口 HTTP 错误：' + response.status);
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw new Error('高德接口返回内容无法解析为 JSON');
    }
    if (String(data.status) !== '1') {
      const info = data.info ? String(data.info) : '未知错误';
      const code = data.infocode ? '（' + data.infocode + '）' : '';
      throw new Error('高德接口返回错误：' + info + code);
    }
    return data;
  }

  /**
   * 地理编码。
   * 真实接口：GET https://restapi.amap.com/v3/geocode/geo?address=...&city=...
   * 返回统一结构：{ name, address, query, city, adcode, location: { lng, lat }, isSample, note }
   */
  async function geocode(address) {
    const query = normalizeText(address);
    const config = getConfig();

    if (isSampleMode()) {
      return {
        name: SAMPLE_DESTINATION.name,
        address: SAMPLE_DESTINATION.address,
        query: query,
        city: SAMPLE_DESTINATION.city,
        adcode: SAMPLE_DESTINATION.adcode,
        location: clone(SAMPLE_DESTINATION.location),
        isSample: true,
        note: '示例模式：使用内置目的地「' + SAMPLE_DESTINATION.name + '」的示例坐标，不解析真实地址'
      };
    }

    if (!query) {
      throw new Error('请输入学校或公司地址');
    }

    const data = await amapRequest('/v3/geocode/geo', { address: query, city: config.city });
    const geocodes = Array.isArray(data.geocodes) ? data.geocodes : [];
    if (!geocodes.length) {
      throw new Error('高德地理编码未找到该地址：' + query);
    }

    const geo = geocodes[0];
    const parts = String(geo.location || '').split(',');
    const lng = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
      throw new Error('高德地理编码返回的坐标无效');
    }

    // 高德在直辖市等场景下 city 可能返回空数组，这里统一回退到配置城市
    const geoCity = typeof geo.city === 'string' && geo.city.trim() ? geo.city.trim() : config.city;

    return {
      name: geo.formatted_address || query,
      address: geo.formatted_address || query,
      query: query,
      province: typeof geo.province === 'string' ? geo.province : '',
      city: geoCity,
      adcode: typeof geo.adcode === 'string' ? geo.adcode : '',
      location: { lng: lng, lat: lat },
      isSample: false,
      note: '高德地理编码结果'
    };
  }

  /**
   * 周边 POI 搜索，整理为餐饮/超市/医院/公园四项 0-100 密度分。
   * 真实接口：GET /v3/place/around?location=lng,lat&radius=1000&types=...
   * 真实模式下四项各发一次请求，用返回的 count 映射密度分；阈值见 POI_CATEGORIES。
   * 示例模式下直接返回内置示例密度分，不发请求。
   */
  async function poiAround(params) {
    const input = params || {};
    const radius = Math.max(100, Number(input.radius) || 1000);

    if (isSampleMode()) {
      const area = findSampleArea(input.areaId);
      return {
        isSample: true,
        areaId: area.id,
        radius: radius,
        density: clone(area.poi),
        counts: null,
        note: '示例密度分，非真实 POI 统计'
      };
    }

    const location = toLocationString(input.location);
    const counts = {};
    const density = {};
    const areaScale = Math.pow(radius / 1000, 2);

    await Promise.all(POI_CATEGORIES.map(async function (category) {
      const data = await amapRequest('/v3/place/around', {
        location: location,
        radius: Math.round(radius),
        types: category.types,
        offset: 1,
        page: 1,
        extensions: 'base'
      });
      const count = Number(data.count);
      const safeCount = Number.isFinite(count) ? count : (Array.isArray(data.pois) ? data.pois.length : 0);
      const expected = Math.max(1, category.fullCount * areaScale);
      counts[category.key] = safeCount;
      density[category.key] = Math.round(clamp((safeCount / expected) * 100, 0, 100));
    }));

    return {
      isSample: false,
      radius: radius,
      density: density,
      counts: counts,
      note: '按周边半径内高德 POI 数量映射为 0-100 密度分（阈值可在 amap-adapter.js 中校准）'
    };
  }

  /**
   * 查询片区周边 3 公里内最近地铁站。
   * 返回 { meters, estimated, reason }：查到时 estimated=false；
   * 无站、距离字段缺失或请求失败时按 3000 米估算（estimated=true），绝不静默回退。
   */
  async function nearestSubwayMeters(location) {
    try {
      const data = await amapRequest('/v3/place/around', {
        location: toLocationString(location),
        radius: 3000,
        types: '150500',
        offset: 1,
        page: 1,
        sortrule: 'distance'
      });
      const pois = Array.isArray(data.pois) ? data.pois : [];
      if (!pois.length) {
        return { meters: 3000, estimated: true, reason: 'no-station' };
      }
      const distance = Number(pois[0].distance);
      if (!Number.isFinite(distance)) {
        return { meters: 3000, estimated: true, reason: 'invalid-distance' };
      }
      return { meters: Math.round(distance), estimated: false, reason: 'found' };
    } catch (error) {
      return { meters: 3000, estimated: true, reason: 'error' };
    }
  }

  /**
   * 从公交路径规划结果中挑选耗时最短且有效的方案。
   * - duration 取 transit 顶层 duration（秒），缺失/为空时回退 transit.cost.duration；
   * - walking 取 transit 顶层 walking_distance（米），缺失/为空时回退 transit.cost.walking_distance，
   *   仍无则累加各步行段 seg.walking.distance；
   * - 耗时 <=0 或无法解析的方案直接跳过；全部无效时返回 null（由上层抛错）。
   */
  function parseTransit(data) {
    const transits = (data && data.route && Array.isArray(data.route.transits)) ? data.route.transits : [];
    if (!transits.length) {
      return null;
    }

    let best = null;
    transits.forEach(function (transit) {
      if (!transit || typeof transit !== 'object') return;

      // 2026-12-18 真实接口联调确认的字段结构：
      // duration / walking_distance 在 transit 顶层（秒 / 米），旧版可能在 cost 内；
      // cost 本身是票价数字（非耗时），乘车段在 seg.bus.buslines，seg.railway 无 name/id 时为空壳。
      const durationSeconds = Number(transit.duration ?? (transit.cost && transit.cost.duration));
      if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
        return; // 耗时 <=0 或无法解析：跳过该方案
      }

      const segments = Array.isArray(transit.segments) ? transit.segments : [];

      let walkMeters = Number(transit.walking_distance ?? (transit.cost && transit.cost.walking_distance));
      if (!Number.isFinite(walkMeters) || walkMeters < 0) {
        walkMeters = 0;
      }
      if (!walkMeters) {
        segments.forEach(function (seg) {
          if (seg && seg.walking && Number.isFinite(Number(seg.walking.distance))) {
            walkMeters += Number(seg.walking.distance) || 0;
          }
        });
      }

      let rideSegments = 0;
      segments.forEach(function (seg) {
        if (!seg) return;
        const buslines = (seg.bus && Array.isArray(seg.bus.buslines)) ? seg.bus.buslines : [];
        if (buslines.length) rideSegments += 1;
        if (seg.railway && (seg.railway.name || seg.railway.id)) rideSegments += 1;
      });

      const candidate = {
        durationSeconds: durationSeconds,
        transfers: Math.max(0, Math.round(rideSegments - 1)),
        walkMeters: Math.round(walkMeters)
      };
      if (!best || candidate.durationSeconds < best.durationSeconds) {
        best = candidate;
      }
    });
    return best;
  }

  /**
   * 公交路径规划（取耗时最短方案）。
   * 真实接口：GET /v3/direction/transit/integrated?origin=...&destination=...&city=...&cityd=...
   * 返回统一结构：{ durationMinutes, transfers, walkMeters, subwayMeters, subwayEstimated, isSample, note }
   * 示例模式直接返回内置示例数值，不发请求。
   */
  async function transitRoute(params) {
    const input = params || {};

    if (isSampleMode()) {
      const area = findSampleArea(input.areaId);
      return {
        isSample: true,
        areaId: area.id,
        durationMinutes: area.commuteMinutes,
        transfers: area.transfers,
        walkMeters: area.walkMeters,
        subwayMeters: area.subwayMeters,
        subwayEstimated: false,
        note: '示例通勤数据，非真实路径规划'
      };
    }

    const config = getConfig();
    const origin = toLocationString(input.origin);
    const destination = toLocationString(input.destination);
    // 跨城市：city 传片区所在城市（种子城市），cityd 传目的地城市
    const city = normalizeText(input.city) || config.city;
    const cityd = normalizeText(input.cityd) || city;

    const routePromise = amapRequest('/v3/direction/transit/integrated', {
      origin: origin,
      destination: destination,
      city: city,
      cityd: cityd,
      strategy: 0,
      nightflag: 0
    });
    const subwayPromise = nearestSubwayMeters(input.origin);

    const results = await Promise.all([routePromise, subwayPromise]);
    const routeData = results[0];
    const subwayResult = results[1];

    const best = parseTransit(routeData);
    if (!best) {
      throw new Error('高德未返回可用的公交通勤方案（无有效耗时方案）');
    }

    const subwayMeters = subwayResult.meters;
    const subwayEstimated = Boolean(subwayResult.estimated);
    const note = subwayEstimated
      ? '高德公交路径规划结果（取耗时最短方案；周边 3 公里内未查到地铁站或查询失败，地铁站距离按 3000 米估算）'
      : '高德公交路径规划结果（取耗时最短方案；地铁站距离为周边 3 公里内最近地铁站）';

    return {
      isSample: false,
      durationMinutes: Math.round(best.durationSeconds / 60),
      transfers: best.transfers,
      walkMeters: best.walkMeters,
      subwayMeters: subwayMeters,
      subwayEstimated: subwayEstimated,
      rawDurationSeconds: best.durationSeconds,
      note: note
    };
  }

  /** 实时加载候选片区时，最多同时在飞的片区请求数（并发池上限）。 */
  const MAX_CONCURRENT_AREAS = 6;

  /**
   * 并发池：以最多 limit 个任务同时在飞的方式处理 items，其余任务排队等待。
   * 单个任务失败不会中断其它任务；返回与 Promise.allSettled 一致的
   * { status: 'fulfilled', value } 或 { status: 'rejected', reason } 数组（顺序与 items 一致）。
   */
  async function runWithConcurrency(items, limit, worker) {
    const list = Array.isArray(items) ? items : [];
    const max = Math.max(1, Math.round(Number(limit) || 1));
    const results = new Array(list.length);
    let nextIndex = 0;

    async function runner() {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= list.length) return;
        try {
          results[index] = { status: 'fulfilled', value: await worker(list[index], index) };
        } catch (reason) {
          results[index] = { status: 'rejected', reason: reason };
        }
      }
    }

    const workerCount = Math.min(max, list.length);
    const workers = [];
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(runner());
    }
    await Promise.all(workers);
    return results;
  }

  /** 组装单个片区的通勤 + POI 数据，返回与 app.js 渲染结构一致的片区对象。 */
  async function loadAreaData(seed, destination) {
    const results = await Promise.all([
      transitRoute({
        areaId: seed.id,
        origin: seed.location,
        destination: destination.location,
        city: seed.city,
        cityd: destination.city
      }),
      poiAround({
        areaId: seed.id,
        location: seed.location,
        radius: 1000
      })
    ]);
    const transit = results[0];
    const poi = results[1];
    const isSample = Boolean(transit.isSample && poi.isSample);
    return Object.assign({}, seed, {
      commuteMinutes: transit.durationMinutes,
      transfers: transit.transfers,
      walkMeters: transit.walkMeters,
      subwayMeters: transit.subwayMeters,
      subwayEstimated: transit.subwayEstimated,
      poi: poi.density,
      dataSource: isSample ? 'sample' : 'amap'
    });
  }

  /**
   * 批量评估候选片区（供 app.js 调用）：并发池 + allSettled 语义。
   * 单个片区失败不影响其余片区；返回 { resolved, failures }，
   * failures 为 { id, name, error } 数组；resolved 为空表示全部失败，由上层进入整页错误态。
   */
  async function loadCandidateAreas(destination) {
    const seeds = getCandidateAreas();
    const settled = await runWithConcurrency(seeds, MAX_CONCURRENT_AREAS, function (seed) {
      return loadAreaData(seed, destination);
    });
    const resolved = [];
    const failures = [];
    settled.forEach(function (result, index) {
      if (result.status === 'fulfilled') {
        resolved.push(result.value);
      } else {
        failures.push({ id: seeds[index].id, name: seeds[index].name, error: result.reason });
      }
    });
    return { resolved: resolved, failures: failures };
  }

  return {
    DEFAULT_CITY: DEFAULT_CITY,
    DEFAULT_DESTINATION_NAME: SAMPLE_DESTINATION.name,
    DEFAULT_DESTINATION_ADDRESS: SAMPLE_DESTINATION.address,
    POI_CATEGORIES: POI_CATEGORIES,
    AMAP_REQUEST_TIMEOUT_MS: AMAP_REQUEST_TIMEOUT_MS,
    MAX_CONCURRENT_AREAS: MAX_CONCURRENT_AREAS,
    getConfig: getConfig,
    getKeySource: getKeySource,
    setSessionKey: setSessionKey,
    clearSessionKey: clearSessionKey,
    hasSessionKey: function () { return getSessionKey().length > 0; },
    getMode: getMode,
    isSampleMode: isSampleMode,
    getCandidateAreas: getCandidateAreas,
    parseTransit: parseTransit,
    geocode: geocode,
    poiAround: poiAround,
    transitRoute: transitRoute,
    runWithConcurrency: runWithConcurrency,
    loadAreaData: loadAreaData,
    loadCandidateAreas: loadCandidateAreas
  };
});
