/**
 * 运行时配置（默认值，被仓库跟踪，Key 保持为空）。
 *
 * 请勿把真实高德 Key 写入本文件并提交到代码仓库。
 * 需要接入真实高德 Web 服务时（优先级从高到低）：
 *   1. 优先用页面左栏「用自己的高德 Key 切真实数据」输入：Key 只存浏览器 sessionStorage，
 *      关标签页即清除，不进仓库；
 *   2. 或复制 config.js.example 为 config.local.js（已被 .gitignore 忽略）填入 Key；
 *   3. 不要在下面这个被跟踪的 config.js 里填真实 Key。
 *
 * amapKey 为空时，应用自动进入「示例数据模式」，所有数据来自 amap-adapter.js 内置示例。
 */
window.RADAR_CONFIG = {
  amapKey: '',
  city: '西安'
};
