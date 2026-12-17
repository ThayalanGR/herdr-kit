import { openOverlay, settings } from "herdr";

export function openFooterPopup(mod, size) {
  const zoom = settings().zoom || 1;
  const viewport = window.viewport_size();
  const pointer = window.mouse_position();
  const width = Math.max(2, Math.min(size.width, viewport.width / zoom - 16));
  const height = Math.max(2, Math.min(size.height, viewport.height / zoom - 44));
  const right = viewport.width - (width + 8) * zoom;
  const x = pointer.y >= viewport.height - 36 * zoom ? pointer.x - width * zoom / 2 : right;
  openOverlay({ mod, kind: "popup", width, height,
    at: { x: Math.max(0, Math.min(right, Math.max(8 * zoom, x))),
          y: Math.max(0, viewport.height - (height + 36) * zoom) } });
}
