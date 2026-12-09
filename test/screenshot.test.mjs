/**
 * browser_screenshot 离线单测：只覆盖纯函数（clip 计算 / 参数归一化 / 文件名清洗），
 * 真正的 CDP 截图需要在 Chrome 里跑。
 *
 * 运行：node test/screenshot.test.mjs
 */
import {
  computeClip,
  normalizeFormat,
  resolveMaxWidth,
  sanitizeFileName,
} from '../src/tools/screenshot.js';

let failures = 0;
function check(name, condition, detail) {
  if (condition) {
    console.log(`  ✔ ${name}`);
  } else {
    failures += 1;
    console.error(`  ✘ ${name}${detail ? `：${detail}` : ''}`);
  }
}

console.log('format 归一化');
check('缺省返回 jpeg', normalizeFormat(undefined) === 'jpeg');
check('jpg 归一到 jpeg', normalizeFormat('JPG') === 'jpeg');
check('png 保留', normalizeFormat('png') === 'png');
check('非法格式返回 null', normalizeFormat('webp') === null);

console.log('maxWidth 归一化');
check('缺省 = 1280', resolveMaxWidth(undefined) === 1280);
check('0 = 不缩放', resolveMaxWidth(0) === 0);
check('负数回退默认值', resolveMaxWidth(-10) === 1280);
check('下限 64', resolveMaxWidth(10) === 64);
check('上限 4096', resolveMaxWidth(99999) === 4096);
check('取整', resolveMaxWidth(800.6) === 801);

console.log('clip 计算');
check('viewport 不带 clip', computeClip('viewport', {}).clip === null);
check(
  'fullPage 用 cssContentSize',
  JSON.stringify(computeClip('fullPage', { content: { width: 1280, height: 4096 } })) ===
    JSON.stringify({ clip: { x: 0, y: 0, width: 1280, height: 4096, scale: 1 }, truncated: false, empty: false }),
);
const trimmed = computeClip('fullPage', { content: { width: 1000, height: 9000 } }, 4000);
check('fullPage maxHeight 裁剪', trimmed.clip.height === 4000 && trimmed.truncated === true);
check('fullPage 尺寸缺失时兜底为 1', computeClip('fullPage', {}).clip.height === 1);
const element = computeClip('element', { rect: { x: 10.4, y: 20.6, width: 300.2, height: 200.8 } });
check(
  'element 用页面坐标并取整',
  JSON.stringify(element.clip) === JSON.stringify({ x: 10, y: 21, width: 300, height: 201, scale: 1 }),
);
check('element 负坐标归零', computeClip('element', { rect: { x: -30, y: -5, width: 50, height: 50 } }).clip.x === 0);
check('element 空盒子标记 empty', computeClip('element', { rect: { width: 0, height: 0 } }).empty === true);
check('element 未找到标记 empty', computeClip('element', { rect: null }).empty === true);

console.log('下载文件名清洗');
check('保留普通文件名', sanitizeFileName('shot.png') === 'shot.png');
check('去掉路径分隔符', sanitizeFileName('a/b:c*.png') === 'a_b_c_.png');
check('空值有兜底', /^screenshot_\d+\.png$/.test(sanitizeFileName('   ')));

if (failures > 0) {
  console.error(`\n${failures} 项校验失败。`);
  process.exit(1);
}
console.log('\n全部通过。');
