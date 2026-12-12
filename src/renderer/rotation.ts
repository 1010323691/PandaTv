// 服务端版的 iPhone 浏览器不支持网页全屏和锁定方向：手机布局全屏时，如果屏幕还是竖的，
// 整个页面会被顺时针转 90° 铺成横屏（由 src/mobile/bridge.ts 给 <html> 打 data-force-landscape，样式见 mobile.css）。
// 触摸和 getBoundingClientRect 给的是屏幕坐标，这里换成页面自己（横过来）的坐标。没旋转时原样返回，App 与桌面端不受影响。

export function pageRotated(): boolean {
  return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-force-landscape')
}

export function localPoint(x: number, y: number): { x: number; y: number } {
  return pageRotated() ? { x: y, y: window.innerWidth - x } : { x, y }
}

export function localRect(el: Element): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
  const r = el.getBoundingClientRect()
  if (!pageRotated()) return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  const left = r.top
  const top = window.innerWidth - r.right
  return { left, top, right: left + r.height, bottom: top + r.width, width: r.height, height: r.width }
}
