/**
 * 实习/租房通勤雷达 - 评分纯函数
 *
 * 设计原则：
 * 1. 所有函数均为纯函数：相同输入必定得到相同输出，不读写 DOM、不联网、不依赖时间。
 * 2. 浏览器中通过 <script> 挂到 window.CommuteScoring；Node 中可直接 require。
 * 3. 分数统一落在 0-100 区间，便于 UI 展示与测试。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CommuteScoring = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : {}, function () {
  'use strict';

  /** 默认偏好权重（未归一化，页面滑杆原始值） */
  const DEFAULT_WEIGHTS = Object.freeze({ commute: 5, convenience: 3, rent: 2 });

  /** 生活 POI 四项密度分在生活便利分中的占比（合计 1） */
  const POI_WEIGHTS = Object.freeze({
    food: 0.35,
    market: 0.25,
    hospital: 0.15,
    park: 0.25
  });

  /** 租金友好分的映射区间（元/月，示例口径，并非真实市场统计） */
  const RENT_FLOOR = 800;
  const RENT_CEILING = 2800;

  /** 通勤超上限时的降权系数与分数封顶 */
  const OVER_LIMIT_PENALTY = 0.7;
  const OVER_LIMIT_CAP = 55;

  /** 排序支持的字段 */
  const SORT_KEYS = Object.freeze(['score', 'commute', 'convenience']);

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

  /**
   * 归一化偏好权重。
   * - 负数 / 非数字按 0 处理；
   * - 三项全为 0 时退化为等权（各 1/3）；
   * - 返回的权重之和恒为 1（浮点误差内）。
   */
  function normalizeWeights(weights) {
    const w = weights || {};
    const commute = Math.max(0, toFiniteNumber(w.commute, 0));
    const convenience = Math.max(0, toFiniteNumber(w.convenience, 0));
    const rent = Math.max(0, toFiniteNumber(w.rent, 0));
    const sum = commute + convenience + rent;

    if (sum <= 0) {
      return { commute: 1 / 3, convenience: 1 / 3, rent: 1 / 3 };
    }
    return {
      commute: commute / sum,
      convenience: convenience / sum,
      rent: rent / sum
    };
  }

  /**
   * 把权重换算成合计 100 的整数百分比（最大余数法），用于页面展示。
   */
  function weightPercentages(weights) {
    const normalized = normalizeWeights(weights);
    const keys = ['commute', 'convenience', 'rent'];
    const parts = keys.map(function (key, index) {
      const exact = normalized[key] * 100;
      const floor = Math.floor(exact);
      return { key: key, value: floor, frac: exact - floor, index: index };
    });

    let remaining = 100 - parts.reduce(function (sum, part) { return sum + part.value; }, 0);
    const byRemainder = parts.slice().sort(function (a, b) {
      return b.frac - a.frac || a.index - b.index;
    });
    for (let i = 0; i < remaining; i += 1) {
      byRemainder[i % byRemainder.length].value += 1;
    }

    const result = {};
    parts.forEach(function (part) {
      result[part.key] = part.value;
    });
    return result;
  }

  /**
   * 通勤时间分（0-100）：
   * - 上限内：0 分钟 = 100 分，恰好达到上限 = 30 分，线性递减；
   * - 超出上限：从 30 分开始，每多 1 分钟再扣 2 分，最低 0 分。
   */
  function commuteTimeScore(minutes, maxCommute) {
    const t = Math.max(0, toFiniteNumber(minutes, 0));
    const limit = Math.max(1, toFiniteNumber(maxCommute, 45));

    if (t <= limit) {
      return clamp(100 - 70 * (t / limit), 0, 100);
    }
    return clamp(30 - 2 * (t - limit), 0, 100);
  }

  /**
   * 通勤项评估：
   * 通勤分 = 时间分 - 换乘扣分 - 接驳扣分
   * - 换乘：每次 6 分，最多扣 18 分；
   * - 接驳：步行每米 0.004 分 + 地铁站距离每米 0.002 分，最多扣 8 分；
   * - 超过 maxCommute 时标记 overLimit，并记录超出分钟数。
   */
  function evaluateCommute(area, maxCommute) {
    const limit = Math.max(1, toFiniteNumber(maxCommute, 45));
    const minutes = Math.max(0, toFiniteNumber(area && area.commuteMinutes, 0));
    const transfers = Math.max(0, Math.round(toFiniteNumber(area && area.transfers, 0)));
    const walkMeters = Math.max(0, toFiniteNumber(area && area.walkMeters, 0));
    const subwayMeters = Math.max(0, toFiniteNumber(area && area.subwayMeters, 0));

    const timeScore = commuteTimeScore(minutes, limit);
    const transferPenalty = Math.min(transfers * 6, 18);
    const accessPenalty = Math.min(walkMeters * 0.004 + subwayMeters * 0.002, 8);
    const score = clamp(timeScore - transferPenalty - accessPenalty, 0, 100);
    const overLimit = minutes > limit;

    return {
      score: score,
      timeScore: timeScore,
      transferPenalty: transferPenalty,
      accessPenalty: accessPenalty,
      minutes: minutes,
      transfers: transfers,
      walkMeters: walkMeters,
      subwayMeters: subwayMeters,
      limit: limit,
      overLimit: overLimit,
      overBy: overLimit ? round1(minutes - limit) : 0
    };
  }

  /**
   * 生活便利分（0-100）：餐饮/超市/医院/公园四项密度分的加权平均。
   */
  function evaluateConvenience(poi) {
    const p = poi || {};
    const parts = {
      food: clamp(toFiniteNumber(p.food, 0), 0, 100),
      market: clamp(toFiniteNumber(p.market, 0), 0, 100),
      hospital: clamp(toFiniteNumber(p.hospital, 0), 0, 100),
      park: clamp(toFiniteNumber(p.park, 0), 0, 100)
    };
    const score = clamp(
      parts.food * POI_WEIGHTS.food +
      parts.market * POI_WEIGHTS.market +
      parts.hospital * POI_WEIGHTS.hospital +
      parts.park * POI_WEIGHTS.park,
      0,
      100
    );
    return { score: score, parts: parts, weights: POI_WEIGHTS };
  }

  /**
   * 租金友好分（0-100）：用租金区间中位数映射，800 元及以下 = 100 分，2800 元及以上 = 0 分。
   * 区间上下限写反时会自动纠正。
   * 缺少租金数据（rentMin/rentMax 任一未提供或非法）时不参与高分，返回中性 50 分并标记 missing。
   */
  function evaluateRent(rentMin, rentMax) {
    const hasMin = rentMin !== undefined && rentMin !== null && rentMin !== '' && Number.isFinite(Number(rentMin));
    const hasMax = rentMax !== undefined && rentMax !== null && rentMax !== '' && Number.isFinite(Number(rentMax));

    if (!hasMin || !hasMax) {
      return {
        score: 50,
        min: 0,
        max: 0,
        mid: 0,
        missing: true,
        floor: RENT_FLOOR,
        ceiling: RENT_CEILING
      };
    }

    let min = Math.max(0, Number(rentMin));
    let max = Math.max(0, Number(rentMax));
    if (min > max) {
      const tmp = min;
      min = max;
      max = tmp;
    }
    const mid = (min + max) / 2;
    const score = clamp(
      ((RENT_CEILING - mid) / (RENT_CEILING - RENT_FLOOR)) * 100,
      0,
      100
    );
    return {
      score: score,
      min: min,
      max: max,
      mid: mid,
      missing: false,
      floor: RENT_FLOOR,
      ceiling: RENT_CEILING
    };
  }

  /**
   * 根据评估结果生成一句推荐理由（纯函数；缺失租金时明确提示暂无数据）。
   */
  function buildReason(result) {
    const commute = result.commute;
    const convenience = result.convenience;
    const rent = result.rent;

    let commuteText;
    if (commute.overLimit) {
      commuteText = '通勤约 ' + commute.minutes + ' 分钟，超出上限 ' + result.overBy + ' 分钟，已降权';
    } else if (commute.minutes <= commute.limit * 0.6) {
      commuteText = '通勤约 ' + commute.minutes + ' 分钟、换乘 ' + commute.transfers + ' 次，通勤压力较小';
    } else {
      commuteText = '通勤约 ' + commute.minutes + ' 分钟、换乘 ' + commute.transfers + ' 次，在可接受范围内';
    }

    let lifeText;
    if (convenience.score >= 80) {
      lifeText = '餐饮商超密集、生活便利度高';
    } else if (convenience.score >= 65) {
      lifeText = '生活配套较均衡';
    } else {
      lifeText = '生活配套一般，建议实地看看';
    }

    const rentText = rent.missing
      ? '暂无租金数据'
      : '租金参考 ' + rentDisplay(rent) + '（示例）';
    return commuteText + '；' + lifeText + '；' + rentText + '。';
  }

  const POI_LABELS = Object.freeze({
    food: '餐饮',
    market: '超市',
    hospital: '医疗',
    park: '公园'
  });

  const POI_WEAK_HINTS = Object.freeze({
    food: '周边可选的餐馆不算多，想换口味可能要坐车出去',
    market: '日常买菜和采购要稍微走远一点',
    hospital: '医疗资源一般，看小病可能要跑一趟',
    park: '散步和运动的空间有限'
  });

  function numText(value) {
    const rounded = round1(toFiniteNumber(value, 0));
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  /** 租金区间展示文案；缺失租金时返回明确提示，避免把 null/0 当成真实区间。 */
  function rentDisplay(rent) {
    if (!rent || rent.missing) return '暂无租金数据';
    return rent.min + '–' + rent.max + ' 元/月';
  }

  /**
   * 为榜首（或指定名次）片区生成结构化推荐说明。
   * 全部由当前评分结果与权重规则生成，不调用网络，不依赖时间。
   *
   * @param {Object} result evaluateArea / rankAreas 返回的结果对象
   * @param {Object} [context] { total, rank } 可选：候选总数与当前名次
   * @returns {Object|null} { headline, sections:[{key,title,text}], caveat }，入参无效时返回 null
   */
  function buildRecommendation(result, context) {
    if (!result || typeof result !== 'object' ||
      !result.commute || !result.convenience || !result.rent) {
      return null;
    }

    const ctx = context || {};
    const name = result.name || '该片区';
    const c = result.commute;
    const conv = result.convenience;
    const rent = result.rent;
    const weights = normalizeWeights(result.weights || DEFAULT_WEIGHTS);
    const pct = weightPercentages(weights);
    const score = round1(toFiniteNumber(result.score, 0));
    const total = Math.max(1, Math.round(toFiniteNumber(ctx.total, 1)));
    const rank = Math.max(1, Math.round(toFiniteNumber(ctx.rank, 1)));

    const entries = [
      { key: 'commute', label: '通勤时间', pct: pct.commute, score: c.score },
      { key: 'convenience', label: '生活便利', pct: pct.convenience, score: conv.score },
      { key: 'rent', label: '租金友好', pct: pct.rent, score: rent.score }
    ];
    let dominant = entries[0];
    entries.forEach(function (entry) {
      if (entry.pct > dominant.pct) dominant = entry;
    });

    /* ---------- 为什么推荐 ---------- */
    const rankClause = total > 1
      ? '在 ' + total + ' 个候选片区里综合分第 ' + rank + ' 位'
      : '是当前条件下的推荐结果';

    let why = '按你给通勤 ' + pct.commute + '%、生活便利 ' + pct.convenience +
      '%、租金友好 ' + pct.rent + '% 的权重，' + name + '三项分别拿到 ' +
      numText(c.score) + ' 分、' + numText(conv.score) + ' 分、' + numText(rent.score) +
      ' 分，综合 ' + numText(score) + ' 分，' + rankClause + '。';

    if (c.overLimit) {
      why += '它的公交通勤约 ' + numText(c.minutes) + ' 分钟，已经超过你设定的 ' +
        numText(c.limit) + ' 分钟上限，综合分因此按 70% 降权并封顶，能排在这个位置主要靠另外两项把分数托住。';
    } else if (c.transfers === 0) {
      why += '公交通勤约 ' + numText(c.minutes) + ' 分钟、全程不用换乘，出站后步行约 ' +
        numText(c.walkMeters) + ' 米，最近地铁站约 ' + numText(c.subwayMeters) + ' 米，日常上下班的确定性比较高。';
    } else {
      why += '公交通勤约 ' + numText(c.minutes) + ' 分钟、需要换乘 ' + numText(c.transfers) +
        ' 次，步行约 ' + numText(c.walkMeters) + ' 米，最近地铁站约 ' + numText(c.subwayMeters) + ' 米。';
    }

    why += dominant.label + '在你这里权重最高（' + dominant.pct + '%），这一项它拿到 ' +
      numText(dominant.score) + ' 分，' +
      (dominant.score >= 75
        ? '正好对上你当前最看重的诉求。'
        : (dominant.score >= 55
          ? '不算拔尖但也没有拖后腿，总分更多靠三项均衡。'
          : '并不是它的强项，能排前面主要靠另外两项补位，建议结合下面的短板一起看。'));

    const whyText = why;

    /* ---------- 适合谁 ---------- */
    let suitable;
    if (dominant.key === 'commute') {
      if (c.transfers === 0 && c.subwayMeters <= 650) {
        suitable = '每天靠地铁通勤、希望出门不久就能上车且不想中途换乘的实习生或新入职同学。早高峰时间固定、经常掐点出门的人，会明显感到这里省心。';
      } else if (c.transfers === 0) {
        suitable = '主要靠地铁或公交通勤、能接受一小段步行接驳但不愿意换乘的人。对通勤时长敏感、又不喜欢在换乘通道里绕路的同学会更合适。';
      } else {
        suitable = '能接受一次换乘、但希望总通勤时长稳定可控的上班族和实习生。相比同价位但通勤更远的片区，它至少把每天花在路上的时间压在了可预期范围内。';
      }
    } else if (dominant.key === 'convenience') {
      suitable = conv.score >= 78
        ? '下班后不想为吃饭买菜再跑一趟、习惯在住处附近解决日常生活的人。合租时对周边配套比较挑剔的室友，也会更容易对这里满意。'
        : '看重日常买菜、吃饭方便，愿意在通勤上做一点让步的人。比起只有通勤近、周边却比较空的片区，这里更适合把生活半径放在住处附近。';
    } else {
      suitable = rent.score >= 60
        ? '预算比较紧、希望把房租压下来又不想住得太偏的实习新人。对租金敏感的学生党，通常会优先把这类片区放进看房清单。'
        : '对房租敏感、愿意用通勤换租金空间的人。不过它的租金友好分并不高，真要看房时得先把账算清楚，别只看综合分。';
    }

    if (dominant.key !== 'commute' && !c.overLimit && c.minutes <= c.limit * 0.6 && c.transfers === 0) {
      suitable += '另外它通勤 ' + numText(c.minutes) + ' 分钟且不换乘，适合上班时间早或经常加班、不想在路上耗太久的人。';
    } else if (dominant.key !== 'convenience' && !c.overLimit && conv.score >= 80) {
      suitable += '同时它的生活便利分有 ' + numText(conv.score) + '，餐饮、超市、医院、公园四项密度分都不低，周末也愿意在附近活动的人会过得比较舒服。';
    } else if (dominant.key !== 'rent' && rent.score >= 60) {
      suitable += '租金友好分 ' + numText(rent.score) + '，对预算敏感的人也比较友好（租金为示例口径）。';
    }

    /* ---------- 短板 ---------- */
    const weaknesses = [];
    if (c.overLimit) {
      weaknesses.push('通勤 ' + numText(c.minutes) + ' 分钟超过你设定的 ' + numText(c.limit) +
        ' 分钟上限，超出约 ' + numText(result.overBy) + ' 分钟，每天往返就是多花 ' +
        numText(result.overBy * 2) + ' 分钟，综合分也因此被降权并封顶。');
    }
    if (rent.score < 45) {
      weaknesses.push('租金参考 ' + rentDisplay(rent) +
        '（示例口径），在候选片区里偏贵，预算紧的话要先算清房租占实习工资的比例。');
    }
    if (!c.overLimit && c.transfers >= 1) {
      weaknesses.push('需要换乘 ' + c.transfers + ' 次，赶时间或遇到恶劣天气时，通勤的不确定性会比直达高。');
    }
    if (c.subwayMeters > 700) {
      weaknesses.push('离最近地铁站约 ' + c.subwayMeters + ' 米，接驳还要再走一段，夏天和冬天的体感会比较明显。');
    }
    const poiKeys = ['food', 'market', 'hospital', 'park'];
    let weakestPoiKey = poiKeys[0];
    poiKeys.forEach(function (key) {
      if (conv.parts[key] < conv.parts[weakestPoiKey]) weakestPoiKey = key;
    });
    if (conv.parts[weakestPoiKey] < 65) {
      weaknesses.push('生活配套里' + POI_LABELS[weakestPoiKey] + '是相对短板（密度分 ' +
        numText(conv.parts[weakestPoiKey]) + '），' + POI_WEAK_HINTS[weakestPoiKey] + '。');
    }
    if (!weaknesses.length) {
      weaknesses.push('各项指标没有明显硬伤，属于比较均衡的选择；不过租金区间和 POI 密度分目前都是示例口径，签约前仍要核实真实行情。');
    }
    const weaknessText = weaknesses.slice(0, 2).join('');

    /* ---------- 通勤与生活怎么平衡 ---------- */
    const share = Math.round((c.minutes / Math.max(1, c.limit)) * 100);
    let balance;
    if (c.overLimit) {
      balance = '通勤已经越过上限，继续硬扛不太划算：可以把上限调到 ' + numText(c.minutes) +
        ' 分钟以上重新算一遍，看它是否还能排在前面；如果不想放宽，就把它放进对比区当备选，优先看上限内通勤更短的片区。';
    } else if (c.minutes <= c.limit * 0.6 && conv.score >= 70) {
      balance = '通勤只占上限的 ' + share + '%，生活便利分还有 ' + numText(conv.score) +
        '，属于“两头都不亏”的组合：上下班不折腾，下班后吃饭买菜也方便。真正的代价更多体现在租金上（参考 ' +
        rentDisplay(rent) + '，示例），适合愿意为时间和便利多付一点房租的人。';
    } else if (c.minutes <= c.limit * 0.6 && conv.score < 65) {
      balance = '它更像用生活便利换通勤时间：通勤约 ' + numText(c.minutes) + ' 分钟确实省心，但生活便利分只有 ' +
        numText(conv.score) + '，周边配套一般。适合白天大部分时间在公司解决吃饭和生活需求、晚上回去只求离得近的人；如果你在意下班后的烟火气，要把它和便利分更高的片区放在一起对比。';
    } else if (c.minutes >= c.limit * 0.8 && conv.score >= 75) {
      balance = '通勤时间接近上限（约 ' + numText(c.minutes) + ' 分钟，占上限 ' + share +
        '%），但生活便利分有 ' + numText(conv.score) +
        '，是用每天多一点通勤换更成熟的生活配套。适合把“下班后的生活质量”和“通勤”放在同一档权重的人；如果以后换工作或加班变多，通勤压力会先暴露出来。';
    } else if (rent.score >= 75 && pct.rent >= 30) {
      balance = '它的核心交换是“用通勤换租金”：通勤 ' + numText(c.minutes) + ' 分钟在上限内，租金友好分 ' +
        numText(rent.score) + ' 说明参考区间（' + rentDisplay(rent) +
        '，示例）在候选里偏低，生活便利 ' + numText(conv.score) +
        ' 分属于够用水平。适合预算优先、能接受通勤时间稍长一点的实习生。';
    } else {
      balance = '三项没有明显偏科：通勤 ' + numText(c.minutes) + ' 分钟在上限内，生活便利 ' +
        numText(conv.score) + ' 分，租金参考 ' + rentDisplay(rent) +
        '（示例）。这种组合不靠单项突出取胜，好处是以后权重怎么调、排名都不容易大起大落，适合还没想清楚自己更在意什么的同学先放进候选清单。';
    }

    const headline = c.overLimit
      ? name + ' 综合分第 ' + rank + '，但通勤已超出上限，更适合当备选而不是直接定下来。'
      : name + ' 综合分 ' + numText(score) + '，在当前偏好下综合分第 ' + rank + '。下面把它的推荐理由、适住人群、短板和取舍讲清楚。';

    const caveat = (ctx.mode === 'amap')
      ? '说明：以上解读由当前权重与指标按规则自动生成。实时模式下通勤与 POI 数据来自高德（POI 为周边数量按未校准阈值映射），租金区间仍为示例、片区坐标为 2026-12-18 高德地理编码/POI 搜索校准的代表点（非行政边界中心），仅作看房前的筛选参考，不构成真实行情或通勤承诺。'
      : '说明：以上解读由当前权重与指标按规则自动生成，租金区间与 POI 密度分为示例口径，仅作看房前的筛选参考，不构成真实行情或通勤承诺。';

    return {
      id: result.id || '',
      name: name,
      score: score,
      rank: rank,
      headline: headline,
      sections: [
        { key: 'why', title: '为什么推荐', text: whyText },
        { key: 'suitable', title: '适合谁', text: suitable },
        { key: 'weakness', title: '短板是什么', text: weaknessText },
        { key: 'balance', title: '通勤与生活如何平衡', text: balance }
      ],
      caveat: caveat
    };
  }

  /**
   * 评估单个片区。返回可直接用于展示和排序的结果对象。
   *
   * @param {Object} area 片区原始数据
   * @param {Object} options { maxCommute, weights }
   */
  function evaluateArea(area, options) {
    const input = area || {};
    const opts = options || {};
    const weights = normalizeWeights(opts.weights || DEFAULT_WEIGHTS);
    const commute = evaluateCommute(input, opts.maxCommute);
    const convenience = evaluateConvenience(input.poi);
    const rent = evaluateRent(input.rentMin, input.rentMax);

    const baseScore = clamp(
      commute.score * weights.commute +
      convenience.score * weights.convenience +
      rent.score * weights.rent,
      0,
      100
    );

    let score = baseScore;
    let penaltyApplied = false;
    if (commute.overLimit) {
      penaltyApplied = true;
      score = Math.min(baseScore * OVER_LIMIT_PENALTY, OVER_LIMIT_CAP);
    }
    score = clamp(round1(score), 0, 100);

    const result = {
      id: input.id || input.name || 'unknown',
      name: input.name || '未命名片区',
      area: input,
      score: score,
      baseScore: round1(baseScore),
      overLimit: commute.overLimit,
      overBy: commute.overBy,
      penaltyApplied: penaltyApplied,
      weights: weights,
      commute: commute,
      convenience: convenience,
      rent: rent,
      reason: ''
    };
    result.reason = buildReason(result);
    return result;
  }

  function compareEvaluated(sortBy) {
    const tieBreak = function (a, b) {
      return b.score - a.score || a.name.localeCompare(b.name, 'zh-Hans-CN');
    };
    if (sortBy === 'commute') {
      return function (a, b) {
        return a.commute.minutes - b.commute.minutes || tieBreak(a, b);
      };
    }
    if (sortBy === 'convenience') {
      return function (a, b) {
        return b.convenience.score - a.convenience.score || tieBreak(a, b);
      };
    }
    return function (a, b) {
      return b.score - a.score || a.commute.minutes - b.commute.minutes ||
        a.name.localeCompare(b.name, 'zh-Hans-CN');
    };
  }

  /**
   * 评估并按指定方式排序，返回新数组（不改动入参）。
   * sortBy: 'score'（综合分降序）| 'commute'（通勤分钟升序）| 'convenience'（便利分降序）
   * 每项带 rank（从 1 开始）。
   */
  function rankAreas(areas, options) {
    const opts = options || {};
    const sortBy = SORT_KEYS.indexOf(opts.sortBy) >= 0 ? opts.sortBy : 'score';
    const evaluated = (Array.isArray(areas) ? areas : []).map(function (area) {
      return evaluateArea(area, opts);
    });
    evaluated.sort(compareEvaluated(sortBy));
    evaluated.forEach(function (item, index) {
      item.rank = index + 1;
    });
    return evaluated;
  }

  /**
   * 切换片区对比选中状态，最多 max 个。
   * 返回新数组与操作结果，不修改入参。
   */
  function toggleCompare(ids, id, max) {
    const limit = Math.max(1, Math.round(toFiniteNumber(max, 3)));
    const current = Array.isArray(ids) ? ids.slice() : [];
    const index = current.indexOf(id);

    if (index >= 0) {
      current.splice(index, 1);
      return { ids: current, added: false, removed: true, rejected: false, max: limit };
    }
    if (current.length >= limit) {
      return { ids: current, added: false, removed: false, rejected: true, max: limit };
    }
    current.push(id);
    return { ids: current, added: true, removed: false, rejected: false, max: limit };
  }

  return {
    DEFAULT_WEIGHTS: DEFAULT_WEIGHTS,
    POI_WEIGHTS: POI_WEIGHTS,
    RENT_FLOOR: RENT_FLOOR,
    RENT_CEILING: RENT_CEILING,
    OVER_LIMIT_PENALTY: OVER_LIMIT_PENALTY,
    OVER_LIMIT_CAP: OVER_LIMIT_CAP,
    SORT_KEYS: SORT_KEYS,
    clamp: clamp,
    round1: round1,
    round2: round2,
    normalizeWeights: normalizeWeights,
    weightPercentages: weightPercentages,
    commuteTimeScore: commuteTimeScore,
    evaluateCommute: evaluateCommute,
    evaluateConvenience: evaluateConvenience,
    evaluateRent: evaluateRent,
    buildReason: buildReason,
    buildRecommendation: buildRecommendation,
    evaluateArea: evaluateArea,
    rankAreas: rankAreas,
    toggleCompare: toggleCompare
  };
});
