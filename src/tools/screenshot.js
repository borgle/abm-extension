/**
 * browser_screenshot：用 CDP 截图（视口 / 整页 / 单个元素）。
 *
 * 参数：
 *   mode        viewport(默认) | fullPage | element
 *   selector    mode=element 时必填，CSS 选择器
 *   format      jpeg(默认) | png
 *   quality     jpeg 质量 1~100，默认 70
 *   maxWidth    回传图片宽度上限，默认 1280；传 0 表示不缩放
 *   maxHeight   mode=fullPage 的裁剪上限，0(默认)表示不裁剪
 *   downloadAs  填了文件名就同时写进浏览器下载目录
 *   tabId       目标标签页，缺省用任务组活动标签
 *
 * 为什么走 CDP 而不是 chrome.tabs.captureVisibleTab：
 *   captureVisibleTab 只能拍“当前窗口的活动标签页”的可视区，拍不到整页和元素级裁剪，
 *   而且必须先激活目标标签、会打断用户正在看的页面。Page.captureScreenshot 支持
 *   captureBeyondViewport + clip，一次就能拍整页或单个元素。
 *
 * 返回的 content 第一项是 {type:'image', mimeType, data}（纯 base64，不带 data: 前缀），
 * 第二项是 JSON 元信息。服务端把 image 项转成 MCP ImageContent，模型才真的看得到图；
 * 若只当文本传，模型拿到的是一大段 base64。
 */
import { BaseTool } from './base.js';
import { sendCommand, withDebugger } from '../cdp.js';
import { sleep, uint8ArrayToBase64 } from '../utils.js';

/** 回传宽度默认上限（控制 base64 体积） */
const DEFAULT_MAX_WIDTH = 1280;
/** 图片宽度硬上限 */
const MAX_MAX_WIDTH = 4096;
/** 截图命令超时：整页大图比普通 CDP 命令慢，单独放宽 */
const CAPTURE_TIMEOUT_MS = 30000;
/** 浏览器内部页面无法截图 */
const UNCAPTURABLE_URL = /^(chrome|chrome-extension|edge|about|devtools|view-source):/i;

const MIME_TYPES = Object.freeze({ jpeg: 'image/jpeg', png: 'image/png' });
const MODES = Object.freeze(['viewport', 'fullPage', 'element']);

/** 统一 format 写法：jpg → jpeg；非法值返回 null */
export function normalizeFormat(value) {
  const format = String(value ?? 'jpeg')
    .trim()
    .toLowerCase();
  if (format === 'jpg') return 'jpeg';
  return format in MIME_TYPES ? format : null;
}

/** maxWidth 归一化：0 表示不缩放；缺省/非法值用默认上限 */
export function resolveMaxWidth(value) {
  if (value === 0) return 0;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return DEFAULT_MAX_WIDTH;
  return Math.min(MAX_MAX_WIDTH, Math.max(64, Math.round(numeric)));
}

/**
 * 计算 CDP clip（页面坐标，CSS px）。
 * @param {'viewport'|'fullPage'|'element'} mode
 * @param {{content?: {width?: number, height?: number}, rect?: {x?: number, y?: number, width?: number, height?: number}|null}} dims
 * @param {number} [maxHeight] fullPage 的裁剪上限，0 表示不裁剪
 * @returns {{clip: {x: number, y: number, width: number, height: number, scale: number} | null, truncated: boolean, empty: boolean}}
 */
export function computeClip(mode, dims = {}, maxHeight = 0) {
  if (mode === 'fullPage') {
    const width = Math.max(1, Math.round(Number(dims.content?.width) || 0));
    let height = Math.max(1, Math.round(Number(dims.content?.height) || 0));
    let truncated = false;
    if (maxHeight > 0 && height > maxHeight) {
      height = Math.max(1, Math.round(maxHeight));
      truncated = true;
    }
    return { clip: { x: 0, y: 0, width, height, scale: 1 }, truncated, empty: false };
  }
  if (mode === 'element') {
    const rect = dims.rect || null;
    if (!rect || !(Number(rect.width) >= 1) || !(Number(rect.height) >= 1)) {
      return { clip: null, truncated: false, empty: true };
    }
    return {
      clip: {
        x: Math.max(0, Math.round(Number(rect.x) || 0)),
        y: Math.max(0, Math.round(Number(rect.y) || 0)),
        width: Math.round(Number(rect.width)),
        height: Math.round(Number(rect.height)),
        scale: 1,
      },
      truncated: false,
      empty: false,
    };
  }
  return { clip: null, truncated: false, empty: false };
}

/** base64 → Uint8Array（Service Worker 里没有 Buffer，用 atob） */
function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** 下载文件名去掉路径前缀和控制字符，避免 chrome.downloads 拒绝 */
export function sanitizeFileName(value) {
  const name = String(value ?? '')
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return name || `screenshot_${Date.now()}.png`;
}

export class ScreenshotTool extends BaseTool {
  name = 'browser_screenshot';

  async execute(args) {
    const mode = args.mode ?? 'viewport';
    if (!MODES.includes(mode)) {
      return this.createErrorResult(`mode must be one of: ${MODES.join(', ')}`);
    }
    const format = normalizeFormat(args.format);
    if (!format) return this.createErrorResult('format must be jpeg (or jpg) or png');
    const quality = Number.isFinite(args.quality)
      ? Math.min(100, Math.max(1, Math.round(args.quality)))
      : 70;
    const maxWidth = resolveMaxWidth(args.maxWidth);
    const maxHeight = Number.isFinite(args.maxHeight)
      ? Math.max(0, Math.round(args.maxHeight))
      : 0;
    const selector = typeof args.selector === 'string' ? args.selector.trim() : '';
    if (mode === 'element' && !selector) {
      return this.createErrorResult('selector is required when mode is element');
    }

    try {
      const tab = await this.getTargetTab(args.tabId);
      if (!tab?.id) return this.createErrorResult('Could not find the target tab');
      if (UNCAPTURABLE_URL.test(tab.url || '')) {
        return this.createErrorResult(`Cannot capture this page: ${tab.url}`);
      }
      const tabId = tab.id;

      const dims = await this.measure(mode, tabId, selector);
      const { clip, truncated, empty } = computeClip(mode, dims, maxHeight);
      if (empty) return this.createErrorResult(`Element not found or has no visible box: ${selector}`);

      const params = { format, fromSurface: true };
      if (format === 'jpeg') params.quality = quality;
      if (clip) {
        params.clip = clip;
        // 整页/元素截图必须允许超出视口渲染，否则超出部分会被裁空白
        params.captureBeyondViewport = true;
      }

      const shot = await withDebugger(tabId, () =>
        sendCommand(tabId, 'Page.captureScreenshot', params, CAPTURE_TIMEOUT_MS),
      );
      if (!shot?.data) return this.createErrorResult('Page.captureScreenshot returned no data');

      const mimeType = MIME_TYPES[format];
      const image = await this.shrink(shot.data, format, quality, maxWidth);

      let downloadId;
      if (typeof args.downloadAs === 'string' && args.downloadAs.trim()) {
        downloadId = await chrome.downloads.download({
          url: `data:${mimeType};base64,${image.data}`,
          filename: sanitizeFileName(args.downloadAs),
          conflictAction: 'uniquify',
        });
      }

      const meta = {
        success: true,
        tabId,
        mode,
        format,
        width: image.width,
        height: image.height,
        scale: Number(image.scale.toFixed(3)),
        bytes: image.bytes,
        truncated,
      };
      if (downloadId !== undefined) meta.downloadId = downloadId;

      return {
        content: [
          { type: 'image', mimeType, data: image.data },
          { type: 'text', text: JSON.stringify(meta) },
        ],
        isError: false,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Screenshot failed';
      // 超长页面（>16384px）会被 Chrome 拒绝，给一条可执行的补救建议
      const hint = /captur|screenshot|too (large|big)|max/i.test(message)
        ? ' Try mode=viewport, or set maxHeight to trim very tall pages.'
        : '';
      return this.createErrorResult(`${message}${hint}`);
    }
  }

  /** 采集尺寸信息：整页用布局指标，元素用 getBoundingClientRect + 滚动偏移 */
  async measure(mode, tabId, selector) {
    if (mode === 'element') {
      const rect = await this.executeInTab(
        tabId,
        (sel) => {
          const element = document.querySelector(sel);
          if (!element) return null;
          element.scrollIntoView({ block: 'center', inline: 'center' });
          const box = element.getBoundingClientRect();
          if (box.width < 1 || box.height < 1) return { width: 0, height: 0 };
          return {
            x: box.left + window.scrollX,
            y: box.top + window.scrollY,
            width: box.width,
            height: box.height,
          };
        },
        [selector],
      );
      if (!rect) throw new Error(`Element not found: ${selector}`);
      // scrollIntoView 之后给页面一帧时间落位，避免拍到滚动中间态
      await sleep(80);
      return { rect };
    }
    if (mode === 'fullPage') {
      const metrics = await withDebugger(tabId, () => sendCommand(tabId, 'Page.getLayoutMetrics'));
      const size = metrics.cssContentSize || metrics.contentSize || {};
      return { content: { width: size.width, height: size.height } };
    }
    return {};
  }

  /**
   * 按 maxWidth 缩放（maxWidth=0 或原图更窄时原样返回，避免二次编码掉质量）。
   * Service Worker 里有 OffscreenCanvas + createImageBitmap，可直接解码/编码。
   */
  async shrink(base64Data, format, quality, maxWidth) {
    const mimeType = MIME_TYPES[format];
    const source = base64ToBytes(base64Data);
    let bitmap;
    try {
      bitmap = await createImageBitmap(new Blob([source], { type: mimeType }));
    } catch {
      // 解不出来就原样回传，至少不是彻底失败
      return { data: base64Data, width: 0, height: 0, scale: 1, bytes: source.length };
    }

    const { width, height } = bitmap;
    const scale = maxWidth > 0 ? Math.min(1, maxWidth / width) : 1;
    if (scale >= 0.999) {
      bitmap.close?.();
      return { data: base64Data, width, height, scale: 1, bytes: source.length };
    }

    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
    bitmap.close?.();

    const blob = await canvas.convertToBlob({ type: mimeType, quality: quality / 100 });
    const scaled = new Uint8Array(await blob.arrayBuffer());
    return {
      data: uint8ArrayToBase64(scaled),
      width: targetWidth,
      height: targetHeight,
      scale,
      bytes: scaled.length,
    };
  }
}
